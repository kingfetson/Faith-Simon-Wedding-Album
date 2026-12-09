import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import JSZip from 'jszip';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  ALBUM_ID,
  CURATED_HIGHLIGHTS,
  FIELD_LIMITS,
  HERO_COVER_IMAGE,
  type AlbumRecord,
  type CommentRecord,
  type FocalPosition,
  type HeroMediaType,
  type PhotoRecord,
  type QualityTier,
  type RemovalRequestRecord,
  type WeddingChapter,
} from '../types/album';
import {
  computeCropRect,
  DEFAULT_PHOTO_CROP,
  drawFilteredSourceToCanvas,
  getOrientedDimensions,
  getOrientedSource,
  type PhotoCropState,
  type PhotoFilterId,
} from '../utils/photoFilters';

function generateSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now()}_${rand}`;
}

function clampString(value: string, max: number): string {
  return value.trim().slice(0, max);
}

export function sanitizeTaggedNames(names?: string[]): string[] {
  if (!names || names.length === 0) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of names) {
    const trimmed = clampString(raw, FIELD_LIMITS.TAG_MAX);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
    if (clean.length >= FIELD_LIMITS.MAX_TAGS) break;
  }
  return clean;
}

export async function sha256Hex(value: string): Promise<string> {
  const normalized = value.trim();
  if (!normalized) return '';
  const data = new TextEncoder().encode(normalized);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function compressWeddingImage(
  file: File,
  filterId: PhotoFilterId = 'original',
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  highQualityMode = false,
  filterIntensity = 1
): Promise<{ dataUrl: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const oriented = getOrientedDimensions(bitmap.width, bitmap.height, crop.rotation || 0);
  const { sw, sh } = computeCropRect(oriented.width, oriented.height, crop);
  const maxDimension = highQualityMode ? 3840 : 1800;
  const jpegQuality = highQualityMode ? 0.95 : 0.86;
  let targetWidth = Math.round(sw);
  let targetHeight = Math.round(sh);

  if (targetWidth > maxDimension || targetHeight > maxDimension) {
    if (targetWidth >= targetHeight) {
      targetHeight = Math.round((targetHeight * maxDimension) / targetWidth);
      targetWidth = maxDimension;
    } else {
      targetWidth = Math.round((targetWidth * maxDimension) / targetHeight);
      targetHeight = maxDimension;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, targetWidth);
  canvas.height = Math.max(1, targetHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not initialize image processor.');
  }

  const source = getOrientedSource(bitmap, crop.rotation || 0);
  drawFilteredSourceToCanvas(source, canvas, ctx, filterId, crop, filterIntensity);
  bitmap.close();

  const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
  return {
    dataUrl,
    width: canvas.width,
    height: canvas.height,
  };
}

async function renderCaptionAnalysisDataUrl(
  file: File,
  filterId: PhotoFilterId = 'original',
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  filterIntensity = 1
): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const oriented = getOrientedDimensions(bitmap.width, bitmap.height, crop.rotation || 0);
  const { sw, sh } = computeCropRect(oriented.width, oriented.height, crop);
  const maxDimension = 1024;
  let targetWidth = Math.round(sw);
  let targetHeight = Math.round(sh);

  if (targetWidth > maxDimension || targetHeight > maxDimension) {
    if (targetWidth >= targetHeight) {
      targetHeight = Math.round((targetHeight * maxDimension) / targetWidth);
      targetWidth = maxDimension;
    } else {
      targetWidth = Math.round((targetWidth * maxDimension) / targetHeight);
      targetHeight = maxDimension;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, targetWidth);
  canvas.height = Math.max(1, targetHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not prepare photograph for caption analysis.');
  }

  const source = getOrientedSource(bitmap, crop.rotation || 0);
  drawFilteredSourceToCanvas(source, canvas, ctx, filterId, crop, filterIntensity);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

export interface PhotoSuggestionResult {
  caption: string;
  chapter: WeddingChapter;
  tags: string[];
}

export async function suggestPhotoCaption(params: {
  user: User;
  file: File;
  filterId?: PhotoFilterId;
  filterIntensity?: number;
  crop?: PhotoCropState;
  chapter: WeddingChapter;
  albumTitle?: string;
  albumSubtitle?: string;
}): Promise<PhotoSuggestionResult> {
  const {
    user,
    file,
    filterId = 'original',
    filterIntensity = 1,
    crop = DEFAULT_PHOTO_CROP,
    chapter,
    albumTitle,
    albumSubtitle,
  } = params;
  const dataUrl = await renderCaptionAnalysisDataUrl(
    file,
    filterId,
    crop,
    filterIntensity
  );
  const idToken = await user.getIdToken();

  const response = await fetch('/api/caption', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      dataUrl,
      chapter,
      albumTitle,
      albumSubtitle,
    }),
  });

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not suggest details for this photograph.');
  }

  const result = (await response.json()) as {
    caption?: string;
    chapter?: string;
    tags?: unknown;
  };
  if (!result.caption) {
    throw new Error('No caption suggestion was returned.');
  }

  const validChapters: WeddingChapter[] = [
    'ceremony',
    'cocktail',
    'dinner',
    'dancing',
    'portraits',
  ];
  const detectedChapter = validChapters.includes(result.chapter as WeddingChapter)
    ? (result.chapter as WeddingChapter)
    : chapter;
  const tags = Array.isArray(result.tags)
    ? sanitizeTaggedNames(result.tags.filter((t): t is string => typeof t === 'string')).slice(0, 3)
    : [];

  return {
    caption: result.caption.slice(0, FIELD_LIMITS.CAPTION_MAX),
    chapter: detectedChapter,
    tags,
  };
}

export async function extractVideoMetadata(
  file: File
): Promise<{ width: number; height: number; durationSeconds: number }> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute('src');
      video.load();
    };

    const timeout = window.setTimeout(() => {
      cleanup();
      resolve({ width: 1280, height: 720, durationSeconds: 0 });
    }, 4000);

    video.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const width = video.videoWidth || 1280;
      const height = video.videoHeight || 720;
      const durationSeconds = Number.isFinite(video.duration)
        ? Math.min(3600, Math.max(0, Math.round(video.duration)))
        : 0;
      cleanup();
      resolve({ width, height, durationSeconds });
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      cleanup();
      resolve({ width: 1280, height: 720, durationSeconds: 0 });
    };

    video.src = objectUrl;
  });
}

export async function checkIsUserAdmin(user: User): Promise<boolean> {
  if (user.email === 'jubileefestus@gmail.com' && user.emailVerified) {
    return true;
  }
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function claimPendingCohostInvite(user: User): Promise<boolean> {
  const email = user.email?.trim().toLowerCase();
  if (!email || !user.emailVerified) return false;

  const existingAdmin = await checkIsUserAdmin(user).catch(() => false);
  if (existingAdmin) return true;

  const emailHash = await sha256Hex(email);
  const inviteId = `inv_${emailHash.slice(0, 40)}`;
  const invitePath = `cohostInvites/${inviteId}`;

  try {
    const inviteSnap = await getDoc(doc(db, 'cohostInvites', inviteId));
    if (!inviteSnap.exists()) return false;
    const data = inviteSnap.data();
    if (data.status !== 'pending' || String(data.email || '').toLowerCase() !== email) {
      return false;
    }

    const batch = writeBatch(db);
    batch.set(doc(db, 'admins', user.uid), {
      uid: user.uid,
      email,
      roleLabel: clampString(String(data.roleLabel || 'Co-Host'), FIELD_LIMITS.ROLE_LABEL_MAX) || 'Co-Host',
      inviteId,
      grantedBy: String(data.invitedByUid || user.uid),
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'cohostInvites', inviteId), {
      status: 'accepted',
      acceptedUid: user.uid,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return true;
  } catch (error) {
    // Non-fatal if user has no invite or rules reject stale invite
    if (error instanceof Error && error.message.includes('Missing or insufficient permissions')) {
      return false;
    }
    handleFirestoreError(error, OperationType.WRITE, invitePath);
  }
}

export async function createCohostInvite(params: {
  adminUser: User;
  email: string;
  roleLabel: string;
}): Promise<string> {
  const { adminUser, email, roleLabel } = params;
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('Please enter a valid email address.');
  }

  const emailHash = await sha256Hex(normalizedEmail);
  const inviteId = `inv_${emailHash.slice(0, 40)}`;
  const path = `cohostInvites/${inviteId}`;

  try {
    await setDoc(doc(db, 'cohostInvites', inviteId), {
      email: normalizedEmail.slice(0, 254),
      roleLabel: clampString(roleLabel || 'Co-Host', FIELD_LIMITS.ROLE_LABEL_MAX) || 'Co-Host',
      invitedByUid: adminUser.uid,
      invitedByName:
        clampString(adminUser.displayName || adminUser.email || 'Host', FIELD_LIMITS.NAME_MAX) ||
        'Host',
      status: 'pending',
      acceptedUid: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return inviteId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function cancelCohostInvite(inviteId: string): Promise<void> {
  const path = `cohostInvites/${inviteId}`;
  try {
    await deleteDoc(doc(db, 'cohostInvites', inviteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function grantAdminByUid(params: {
  adminUser: User;
  targetUid: string;
  targetEmail: string;
  roleLabel: string;
}): Promise<void> {
  const { adminUser, targetUid, targetEmail, roleLabel } = params;
  const cleanUid = targetUid.trim();
  const cleanEmail = targetEmail.trim().toLowerCase();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
    throw new Error('Please enter a valid Firebase user ID.');
  }
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  const path = `admins/${cleanUid}`;
  try {
    await setDoc(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: cleanEmail.slice(0, 254),
      roleLabel: clampString(roleLabel || 'Co-Host', FIELD_LIMITS.ROLE_LABEL_MAX) || 'Co-Host',
      grantedBy: adminUser.uid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function revokeAdminRole(params: {
  adminUser: User;
  targetUid: string;
}): Promise<void> {
  const { adminUser, targetUid } = params;
  if (targetUid === adminUser.uid) {
    throw new Error('You cannot revoke your own active host role.');
  }
  const path = `admins/${targetUid}`;
  try {
    await deleteDoc(doc(db, 'admins', targetUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface UpscaleResult {
  url: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  qualityTier: QualityTier;
}

interface ServerUpscaleJobResponse {
  id: string;
  status: 'processing' | 'done' | 'error';
  progress: number;
  url?: string;
  width?: number;
  height?: number;
  originalWidth?: number;
  originalHeight?: number;
  qualityTier?: 'hd_upscaled' | 'uhd_4k';
  error?: string;
}

export async function requestServerUpscale(params: {
  user: User;
  sourceUrl: string;
  mediaType: 'photo' | 'video';
  targetPreset?: 'hd' | 'uhd';
  onProgress?: (percent: number) => void;
}): Promise<UpscaleResult> {
  const { user, sourceUrl, mediaType, targetPreset = 'uhd', onProgress } = params;
  const startToken = await user.getIdToken();
  const res = await fetch('/api/upscale', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${startToken}`,
    },
    body: JSON.stringify({
      sourceUrl,
      mediaType,
      targetPreset,
    }),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not start quality upscaling.');
  }

  let job = (await res.json()) as ServerUpscaleJobResponse;
  onProgress?.(Math.max(5, job.progress || 5));

  const maxAttempts = 360; // up to ~5 minutes for long wedding videos
  for (let attempt = 0; attempt < maxAttempts && job.status === 'processing'; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 850));
    const pollToken = await user.getIdToken();
    const pollRes = await fetch(`/api/upscale/status/${encodeURIComponent(job.id)}`, {
      headers: { Authorization: `Bearer ${pollToken}` },
    });
    if (!pollRes.ok) {
      const errBody = (await pollRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Lost connection while upscaling media.');
    }
    job = (await pollRes.json()) as ServerUpscaleJobResponse;
    onProgress?.(Math.min(99, Math.max(5, job.progress || 5)));
  }

  if (job.status === 'error') {
    throw new Error(job.error || 'Upscaling failed during processing.');
  }
  if (job.status !== 'done' || !job.url || !job.width || !job.height) {
    throw new Error('Upscaling timed out before finishing.');
  }

  onProgress?.(100);
  return {
    url: clampString(job.url, 512),
    width: Math.round(job.width),
    height: Math.round(job.height),
    originalWidth: Math.round(job.originalWidth || job.width),
    originalHeight: Math.round(job.originalHeight || job.height),
    qualityTier: job.qualityTier || 'uhd_4k',
  };
}

export async function upscaleExistingMediaItem(params: {
  user: User;
  photo: PhotoRecord;
  targetPreset?: 'hd' | 'uhd';
  onProgress?: (percent: number) => void;
}): Promise<UpscaleResult> {
  const { user, photo, targetPreset = 'uhd', onProgress } = params;
  const mediaType = photo.mediaType === 'video' ? 'video' : 'photo';
  const result = await requestServerUpscale({
    user,
    sourceUrl: photo.imageUrl,
    mediaType,
    targetPreset,
    onProgress,
  });

  if (!photo.isPreviewOnly) {
    const path = `photos/${photo.id}`;
    try {
      await updateDoc(doc(db, 'photos', photo.id), {
        upscaledUrl: result.url,
        upscaledWidth: result.width,
        upscaledHeight: result.height,
        qualityTier: result.qualityTier,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  return result;
}

export async function uploadPhotoToAlbum(params: {
  user: User;
  file: File;
  caption: string;
  chapter: WeddingChapter;
  filterId?: PhotoFilterId;
  filterIntensity?: number;
  crop?: PhotoCropState;
  taggedNames?: string[];
  focalPosition?: FocalPosition;
  upscaleQuality?: boolean;
  onStage?: (stageLabel: string) => void;
}): Promise<string> {
  const {
    user,
    file,
    caption,
    chapter,
    filterId = 'original',
    filterIntensity = 1,
    crop = DEFAULT_PHOTO_CROP,
    taggedNames,
    focalPosition = 'top',
    upscaleQuality = false,
    onStage,
  } = params;
  onStage?.(upscaleQuality ? 'Preparing 4K frame...' : 'Uploading...');
  const { dataUrl, width, height } = await compressWeddingImage(
    file,
    filterId,
    crop,
    upscaleQuality,
    filterIntensity
  );
  const idToken = await user.getIdToken();

  const uploadResponse = await fetch('/api/uploads', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ dataUrl }),
  });

  if (!uploadResponse.ok) {
    const errBody = (await uploadResponse.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Failed to upload photograph.');
  }

  const { url } = (await uploadResponse.json()) as { url: string };
  let upscaledFields: {
    upscaledUrl?: string;
    upscaledWidth?: number;
    upscaledHeight?: number;
    qualityTier?: QualityTier;
  } = {};

  if (upscaleQuality) {
    onStage?.('Upscaling to 4K...');
    const upscaled = await requestServerUpscale({
      user,
      sourceUrl: url,
      mediaType: 'photo',
      targetPreset: 'uhd',
    });
    upscaledFields = {
      upscaledUrl: upscaled.url,
      upscaledWidth: upscaled.width,
      upscaledHeight: upscaled.height,
      qualityTier: upscaled.qualityTier,
    };
  }

  const photoId = generateSafeId('photo');
  const path = `photos/${photoId}`;
  const cleanTags = sanitizeTaggedNames(taggedNames);

  try {
    await setDoc(doc(db, 'photos', photoId), {
      albumId: ALBUM_ID,
      imageUrl: clampString(url, 512),
      caption: clampString(caption, FIELD_LIMITS.CAPTION_MAX),
      chapter,
      uploaderUid: user.uid,
      uploaderName: clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) || 'Wedding Guest',
      uploaderAvatar: clampString(user.photoURL || '', 512),
      width,
      height,
      isFeatured: false,
      focalPosition,
      mediaType: 'photo',
      ...upscaledFields,
      taggedNames: cleanTags,
      status: 'active',
      commentCount: 0,
      favoritesCount: 0,
      lastCommentId: '',
      activeRemovalRequestId: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return photoId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

function inferVideoContentType(file: File): string {
  const raw = (file.type || '').split(';')[0].trim().toLowerCase();
  if (raw === 'video/mp4' || raw === 'video/webm' || raw === 'video/quicktime') {
    return raw;
  }
  const name = file.name.toLowerCase();
  if (name.endsWith('.webm')) return 'video/webm';
  if (name.endsWith('.mov')) return 'video/quicktime';
  return 'video/mp4';
}

const VIDEO_CHUNK_SIZE = 4 * 1024 * 1024;

async function uploadVideoBinaryFile(
  user: User,
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  const contentType = inferVideoContentType(file);
  if (file.size <= VIDEO_CHUNK_SIZE) {
    const idToken = await user.getIdToken();
    const uploadResponse = await fetch('/api/uploads/video', {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        Authorization: `Bearer ${idToken}`,
      },
      body: file,
    });

    if (!uploadResponse.ok) {
      const errBody = (await uploadResponse.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Failed to upload video.');
    }

    const body = (await uploadResponse.json()) as { url: string };
    onProgress?.(100);
    return body.url;
  }

  const initToken = await user.getIdToken();
  const initRes = await fetch('/api/uploads/video/init', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${initToken}`,
    },
    body: JSON.stringify({
      contentType,
      totalBytes: file.size,
    }),
  });

  if (!initRes.ok) {
    const errBody = (await initRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not start video upload.');
  }

  const { uploadId } = (await initRes.json()) as { uploadId: string };
  const totalChunks = Math.ceil(file.size / VIDEO_CHUNK_SIZE);

  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
    const start = chunkIndex * VIDEO_CHUNK_SIZE;
    const end = Math.min(file.size, start + VIDEO_CHUNK_SIZE);
    const slice = file.slice(start, end);
    const token = await user.getIdToken();

    const chunkRes = await fetch('/api/uploads/video/chunk', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-Chunk-Index': String(chunkIndex),
        Authorization: `Bearer ${token}`,
      },
      body: slice,
    });

    if (!chunkRes.ok) {
      const errBody = (await chunkRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Video chunk upload failed.');
    }

    onProgress?.(Math.min(99, Math.round((end / file.size) * 100)));
  }

  const completeToken = await user.getIdToken();
  const completeRes = await fetch('/api/uploads/video/complete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${completeToken}`,
    },
    body: JSON.stringify({ uploadId }),
  });

  if (!completeRes.ok) {
    const errBody = (await completeRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not finalize video upload.');
  }

  const body = (await completeRes.json()) as { url: string };
  onProgress?.(100);
  return body.url;
}

export async function uploadHeroImageFile(user: User, file: File): Promise<string> {
  const { dataUrl } = await compressWeddingImage(file, 'original', DEFAULT_PHOTO_CROP);
  const idToken = await user.getIdToken();
  const uploadResponse = await fetch('/api/uploads', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ dataUrl }),
  });

  if (!uploadResponse.ok) {
    const errBody = (await uploadResponse.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Failed to upload hero image.');
  }

  const { url } = (await uploadResponse.json()) as { url: string };
  return clampString(url, 512);
}

export async function uploadHeroVideoFile(
  user: User,
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  const url = await uploadVideoBinaryFile(user, file, onProgress);
  return clampString(url, 512);
}

export async function uploadVideoToAlbum(params: {
  user: User;
  file: File;
  caption: string;
  chapter: WeddingChapter;
  thumbnailDataUrl?: string;
  taggedNames?: string[];
  focalPosition?: FocalPosition;
  upscaleQuality?: boolean;
  onProgress?: (percent: number) => void;
  onUpscaleProgress?: (percent: number) => void;
}): Promise<string> {
  const {
    user,
    file,
    caption,
    chapter,
    thumbnailDataUrl,
    taggedNames,
    focalPosition = 'top',
    upscaleQuality = false,
    onProgress,
    onUpscaleProgress,
  } = params;
  const { width, height, durationSeconds } = await extractVideoMetadata(file);
  const url = await uploadVideoBinaryFile(user, file, onProgress);

  const idToken = await user.getIdToken();

  let thumbnailUrl = '';
  if (thumbnailDataUrl && thumbnailDataUrl.startsWith('data:image/')) {
    try {
      const thumbRes = await fetch('/api/uploads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ dataUrl: thumbnailDataUrl }),
      });
      if (thumbRes.ok) {
        const thumbBody = (await thumbRes.json()) as { url?: string };
        if (typeof thumbBody.url === 'string') {
          thumbnailUrl = clampString(thumbBody.url, 512);
        }
      }
    } catch {
      // Non-fatal: continue saving video even if cover frame upload fails
    }
  }

  let upscaledFields: {
    upscaledUrl?: string;
    upscaledWidth?: number;
    upscaledHeight?: number;
    qualityTier?: QualityTier;
  } = {};

  if (upscaleQuality) {
    onUpscaleProgress?.(5);
    const upscaled = await requestServerUpscale({
      user,
      sourceUrl: url,
      mediaType: 'video',
      targetPreset: 'uhd',
      onProgress: onUpscaleProgress,
    });
    upscaledFields = {
      upscaledUrl: upscaled.url,
      upscaledWidth: upscaled.width,
      upscaledHeight: upscaled.height,
      qualityTier: upscaled.qualityTier,
    };
  }

  const videoId = generateSafeId('video');
  const path = `photos/${videoId}`;
  const cleanTags = sanitizeTaggedNames(taggedNames);

  try {
    await setDoc(doc(db, 'photos', videoId), {
      albumId: ALBUM_ID,
      imageUrl: clampString(url, 512),
      caption: clampString(caption, FIELD_LIMITS.CAPTION_MAX),
      chapter,
      uploaderUid: user.uid,
      uploaderName: clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) || 'Wedding Guest',
      uploaderAvatar: clampString(user.photoURL || '', 512),
      width,
      height,
      isFeatured: false,
      focalPosition,
      mediaType: 'video',
      durationSeconds,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      ...upscaledFields,
      taggedNames: cleanTags,
      status: 'active',
      commentCount: 0,
      favoritesCount: 0,
      lastCommentId: '',
      activeRemovalRequestId: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return videoId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updatePhotoFocalPosition(params: {
  photoId: string;
  focalPosition: FocalPosition;
}): Promise<void> {
  const { photoId, focalPosition } = params;
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      focalPosition,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePhotoTags(params: {
  photoId: string;
  taggedNames: string[];
}): Promise<void> {
  const { photoId, taggedNames } = params;
  const cleanTags = sanitizeTaggedNames(taggedNames);
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      taggedNames: cleanTags,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function submitGuestbookWish(params: {
  user: User;
  relationship: string;
  message: string;
}): Promise<string> {
  const { user, relationship, message } = params;
  const cleanMessage = clampString(message, FIELD_LIMITS.WISH_MAX);
  if (cleanMessage.length < FIELD_LIMITS.WISH_MIN) {
    throw new Error('Please write a wish of at least 3 characters.');
  }
  const wishId = generateSafeId('wish');
  const path = `wishes/${wishId}`;
  try {
    await setDoc(doc(db, 'wishes', wishId), {
      albumId: ALBUM_ID,
      authorUid: user.uid,
      authorName:
        clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) || 'Wedding Guest',
      authorAvatar: clampString(user.photoURL || '', 512),
      relationship: clampString(relationship, FIELD_LIMITS.RELATIONSHIP_MAX),
      message: cleanMessage,
      createdAt: serverTimestamp(),
    });
    return wishId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function adminDeleteWish(wishId: string): Promise<void> {
  const path = `wishes/${wishId}`;
  try {
    await deleteDoc(doc(db, 'wishes', wishId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function postPhotoComment(params: {
  user: User;
  photoId: string;
  body: string;
}): Promise<void> {
  const { user, photoId, body } = params;
  const trimmedBody = clampString(body, FIELD_LIMITS.COMMENT_MAX);
  if (!trimmedBody) return;

  const commentId = generateSafeId('note');
  const commentPath = `photos/${photoId}/comments/${commentId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'photos', photoId, 'comments', commentId), {
      photoId,
      authorUid: user.uid,
      authorName: clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) || 'Wedding Guest',
      authorAvatar: clampString(user.photoURL || '', 512),
      body: trimmedBody,
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'photos', photoId), {
      commentCount: increment(1),
      lastCommentId: commentId,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, commentPath);
  }
}

export async function togglePhotoFavorite(params: {
  user: User;
  photoId: string;
  currentlyFavorited: boolean;
}): Promise<void> {
  const { user, photoId, currentlyFavorited } = params;
  const favoriteId = `${user.uid}_${photoId}`;
  const path = `favorites/${favoriteId}`;

  try {
    const batch = writeBatch(db);
    const favRef = doc(db, 'favorites', favoriteId);
    const photoRef = doc(db, 'photos', photoId);

    if (currentlyFavorited) {
      batch.delete(favRef);
      batch.update(photoRef, {
        favoritesCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(favRef, {
        photoId,
        userUid: user.uid,
        createdAt: serverTimestamp(),
      });
      batch.update(photoRef, {
        favoritesCount: increment(1),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function togglePhotoFeatured(params: {
  photoId: string;
  isFeatured: boolean;
}): Promise<void> {
  const { photoId, isFeatured } = params;
  const path = `photos/${photoId}`;
  try {
    await updateDoc(doc(db, 'photos', photoId), {
      isFeatured,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateAlbumSettings(params: {
  title: string;
  subtitle: string;
  coverImageUrl: string;
  heroMediaType?: HeroMediaType;
  heroVideoUrl?: string;
  heroFocalPosition?: FocalPosition;
  passcodeEnabled: boolean;
  passcodePlaintext: string;
  existingPasscodeSha256: string;
  seededHighlights: boolean;
}): Promise<void> {
  const {
    title,
    subtitle,
    coverImageUrl,
    heroMediaType = 'photo',
    heroVideoUrl = '',
    heroFocalPosition = 'top',
    passcodeEnabled,
    passcodePlaintext,
    existingPasscodeSha256,
    seededHighlights,
  } = params;

  const cleanTitle = clampString(title, FIELD_LIMITS.TITLE_MAX) || 'Faith & Simon';
  const cleanSubtitle =
    clampString(subtitle, FIELD_LIMITS.SUBTITLE_MAX) || 'Villa Cortona · September 19, 2026';

  let nextHash = existingPasscodeSha256;
  if (!passcodeEnabled) {
    nextHash = '';
  } else if (passcodePlaintext.trim()) {
    nextHash = await sha256Hex(passcodePlaintext);
  }

  if (passcodeEnabled && !nextHash) {
    throw new Error('Please enter a reception passcode to enable passcode protection.');
  }

  const path = `albums/${ALBUM_ID}`;
  try {
    await setDoc(doc(db, 'albums', ALBUM_ID), {
      title: cleanTitle,
      subtitle: cleanSubtitle,
      coverImageUrl: clampString(coverImageUrl || HERO_COVER_IMAGE, 512),
      heroMediaType,
      heroVideoUrl: clampString(heroVideoUrl || '', 512),
      heroFocalPosition,
      passcodeEnabled,
      passcodeSha256: nextHash,
      seededHighlights,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateAlbumHeroMedia(params: {
  album: AlbumRecord;
  heroMediaType: HeroMediaType;
  coverImageUrl?: string;
  heroVideoUrl?: string;
  heroFocalPosition?: FocalPosition;
}): Promise<void> {
  const { album, heroMediaType, coverImageUrl, heroVideoUrl, heroFocalPosition } = params;
  await updateAlbumSettings({
    title: album.title,
    subtitle: album.subtitle,
    coverImageUrl: coverImageUrl !== undefined ? coverImageUrl : album.coverImageUrl,
    heroMediaType,
    heroVideoUrl: heroVideoUrl !== undefined ? heroVideoUrl : album.heroVideoUrl || '',
    heroFocalPosition: heroFocalPosition || album.heroFocalPosition || 'top',
    passcodeEnabled: album.passcodeEnabled,
    passcodePlaintext: '',
    existingPasscodeSha256: album.passcodeSha256,
    seededHighlights: album.seededHighlights,
  });
}

export async function fetchCommentsForPhoto(photoId: string): Promise<CommentRecord[]> {
  const path = `photos/${photoId}/comments`;
  try {
    const q = query(
      collection(db, 'photos', photoId, 'comments'),
      orderBy('createdAt', 'asc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: docSnap.id,
        photoId: String(d.photoId || photoId),
        authorUid: String(d.authorUid || ''),
        authorName: String(d.authorName || 'Guest'),
        authorAvatar: String(d.authorAvatar || ''),
        body: String(d.body || ''),
        createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function downloadSinglePhoto(
  photo: PhotoRecord,
  preferOriginal = false
): Promise<void> {
  const sourceUrl = preferOriginal ? photo.imageUrl : photo.upscaledUrl || photo.imageUrl;
  const url = sourceUrl.startsWith('/api/uploads/')
    ? `${sourceUrl}?download=1`
    : sourceUrl;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Could not download media file.');
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  const safeSlug = (photo.caption || photo.chapter || 'wedding-moment')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const urlExtMatch = /\.([a-z0-9]+)(?:\?|$)/i.exec(sourceUrl);
  const ext =
    photo.mediaType === 'video'
      ? urlExtMatch?.[1] || 'mp4'
      : 'jpg';
  const qualitySuffix = !preferOriginal && photo.upscaledUrl ? '-uhd' : '';
  link.download = `${safeSlug || 'wedding-moment'}${qualitySuffix}.${ext}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(objectUrl);
}

export async function downloadPhotosAsZip(params: {
  photos: PhotoRecord[];
  zipFilename: string;
  onProgress?: (completed: number, total: number) => void;
}): Promise<void> {
  const { photos, zipFilename, onProgress } = params;
  if (photos.length === 0) return;

  const zip = new JSZip();
  for (let i = 0; i < photos.length; i += 1) {
    const photo = photos[i];
    try {
      const sourceUrl = photo.upscaledUrl || photo.imageUrl;
      const res = await fetch(sourceUrl);
      if (res.ok) {
        const blob = await res.blob();
        const slug = (photo.caption || photo.chapter || 'moment')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 32);
        const indexLabel = String(i + 1).padStart(2, '0');
        const urlExtMatch = /\.([a-z0-9]+)(?:\?|$)/i.exec(sourceUrl);
        const ext = photo.mediaType === 'video' ? urlExtMatch?.[1] || 'mp4' : 'jpg';
        zip.file(`${indexLabel}-${slug || 'moment'}.${ext}`, blob);
      }
    } catch {
      // Skip unreachable asset cleanly
    }
    onProgress?.(i + 1, photos.length);
  }

  const archiveBlob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(archiveBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = zipFilename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function submitRemovalRequest(params: {
  user: User;
  photo: PhotoRecord;
  reason: string;
}): Promise<void> {
  const { user, photo, reason } = params;
  const cleanReason = clampString(reason, FIELD_LIMITS.REASON_MAX);
  if (cleanReason.length < FIELD_LIMITS.REASON_MIN) {
    throw new Error('Please provide a short reason (at least 3 characters).');
  }

  const requestId = generateSafeId('req');
  const path = `removalRequests/${requestId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'removalRequests', requestId), {
      photoId: photo.id,
      photoCaption: clampString(photo.caption, FIELD_LIMITS.CAPTION_MAX),
      photoImageUrl: clampString(photo.imageUrl, 512),
      requestedByUid: user.uid,
      requestedByName: clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) || 'Wedding Guest',
      reason: cleanReason,
      status: 'pending',
      adminNote: '',
      resolvedByUid: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'photos', photo.id), {
      status: 'removal_requested',
      activeRemovalRequestId: requestId,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function cleanupServerUpload(user: User, imageUrl: string): Promise<void> {
  if (!imageUrl.startsWith('/api/uploads/')) return;
  try {
    const token = await user.getIdToken();
    await fetch(imageUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Non-fatal media cleanup
  }
}

export async function approveRemovalRequest(params: {
  adminUser: User;
  request: RemovalRequestRecord;
  adminNote: string;
}): Promise<void> {
  const { adminUser, request, adminNote } = params;
  const path = `removalRequests/${request.id}`;

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'removalRequests', request.id), {
      status: 'approved',
      adminNote: clampString(adminNote, FIELD_LIMITS.ADMIN_NOTE_MAX),
      resolvedByUid: adminUser.uid,
      updatedAt: serverTimestamp(),
    });
    batch.delete(doc(db, 'photos', request.photoId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }

  await cleanupServerUpload(adminUser, request.photoImageUrl);
}

export async function declineRemovalRequest(params: {
  adminUser: User;
  request: RemovalRequestRecord;
  adminNote: string;
}): Promise<void> {
  const { adminUser, request, adminNote } = params;
  const path = `removalRequests/${request.id}`;

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'removalRequests', request.id), {
      status: 'declined',
      adminNote: clampString(adminNote, FIELD_LIMITS.ADMIN_NOTE_MAX),
      resolvedByUid: adminUser.uid,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'photos', request.photoId), {
      status: 'active',
      activeRemovalRequestId: '',
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function adminDeletePhotoDirect(params: {
  adminUser: User;
  photo: PhotoRecord;
}): Promise<void> {
  const { adminUser, photo } = params;
  const path = `photos/${photo.id}`;
  try {
    await deleteDoc(doc(db, 'photos', photo.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
  await cleanupServerUpload(adminUser, photo.imageUrl);
  if (photo.thumbnailUrl) {
    await cleanupServerUpload(adminUser, photo.thumbnailUrl);
  }
  if (photo.upscaledUrl) {
    await cleanupServerUpload(adminUser, photo.upscaledUrl);
  }
}

export async function adminDeleteComment(params: {
  photoId: string;
  commentId: string;
}): Promise<void> {
  const { photoId, commentId } = params;
  const path = `photos/${photoId}/comments/${commentId}`;
  try {
    await deleteDoc(doc(db, 'photos', photoId, 'comments', commentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function publishOfficialHighlights(adminUser: User): Promise<void> {
  const albumRef = doc(db, 'albums', ALBUM_ID);
  try {
    const existingAlbum = await getDoc(albumRef);
    if (existingAlbum.exists() && existingAlbum.data()?.seededHighlights === true) {
      return;
    }

    const existingData = existingAlbum.exists() ? existingAlbum.data() : undefined;
    const batch = writeBatch(db);
    batch.set(albumRef, {
      title: String(existingData?.title || 'Faith & Simon'),
      subtitle: String(existingData?.subtitle || 'Villa Cortona · September 19, 2026'),
      coverImageUrl: String(existingData?.coverImageUrl || HERO_COVER_IMAGE),
      heroMediaType:
        existingData?.heroMediaType === 'video' || existingData?.heroMediaType === 'none'
          ? existingData.heroMediaType
          : 'photo',
      heroVideoUrl: String(existingData?.heroVideoUrl || ''),
      heroFocalPosition:
        existingData?.heroFocalPosition === 'center' || existingData?.heroFocalPosition === 'bottom'
          ? existingData.heroFocalPosition
          : 'top',
      passcodeEnabled: Boolean(existingData?.passcodeEnabled || false),
      passcodeSha256: String(existingData?.passcodeSha256 || ''),
      seededHighlights: true,
      updatedAt: serverTimestamp(),
    });

    for (const item of CURATED_HIGHLIGHTS) {
      batch.set(doc(db, 'photos', item.id), {
        albumId: item.albumId,
        imageUrl: item.imageUrl,
        caption: item.caption,
        chapter: item.chapter,
        uploaderUid: adminUser.uid,
        uploaderName: item.uploaderName,
        uploaderAvatar: '',
        width: item.width,
        height: item.height,
        isFeatured:
          item.id === 'highlight-ceremony-aisle' ||
          item.id === 'highlight-first-dance',
        status: 'active',
        commentCount: 0,
        favoritesCount: 0,
        lastCommentId: '',
        activeRemovalRequestId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `albums/${ALBUM_ID}`);
  }
}
