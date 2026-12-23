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
  type AudioTrackRecord,
  type CommentReactionKey,
  type CommentRecord,
  type ConfettiIntensity,
  type FocalPosition,
  type HeroMediaType,
  type PhotoRecord,
  type QualityTier,
  type RemovalRequestRecord,
  type WeddingChapter,
} from '../types/album';
import {
  closeDecodedSource,
  computeCropRect,
  decodeImageSource,
  DEFAULT_PHOTO_CROP,
  drawFilteredSourceToCanvas,
  getOrientedDimensions,
  getOrientedSource,
  getSourceDimensions,
  renderFilteredImageBlob,
  type PhotoCropState,
  type PhotoFilterId,
  type PhotoRotationDeg,
} from '../utils/photoFilters';
import {
  deletePersistentMedia,
  isPersistentMediaUri,
  MAX_PERSISTENT_MEDIA_BYTES,
  resolveMediaBlob,
  saveBlobToFirestoreMedia,
} from '../utils/mediaStore';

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

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function formatFriendlyError(err: unknown, fallback = 'Upload failed.'): string {
  if (!(err instanceof Error)) return fallback;
  let message = err.message || fallback;
  try {
    const parsed = JSON.parse(message) as { error?: string };
    if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
      message = parsed.error.trim();
    }
  } catch {
    // Plain error message
  }
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return 'Connection interrupted. Please check your internet and tap retry.';
  }
  if (/aborted|timeout/i.test(message)) {
    return 'Request timed out on a slow connection. Tap retry to finish uploading.';
  }
  return message;
}

async function fetchWithRetry(
  url: string,
  makeInit: (idToken: string) => RequestInit,
  user: User,
  options: { maxAttempts?: number; timeoutMs?: number } = {}
): Promise<Response> {
  const maxAttempts = options.maxAttempts ?? 4;
  const timeoutMs = options.timeoutMs ?? 60_000;
  let forceRefresh = false;
  let refreshedOnce = false;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const idToken = await user.getIdToken(forceRefresh);
    forceRefresh = false;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const init = makeInit(idToken);
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      window.clearTimeout(timeoutId);

      if (response.status === 401 && !refreshedOnce) {
        refreshedOnce = true;
        forceRefresh = true;
        continue;
      }

      if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < maxAttempts - 1) {
        const retryAfterHeader = response.headers.get('retry-after');
        const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
        const backoff =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(10_000, retryAfterSec * 1000)
            : Math.min(7000, 650 * 2 ** attempt) + Math.round(Math.random() * 250);
        await waitMs(backoff);
        continue;
      }

      return response;
    } catch (err) {
      window.clearTimeout(timeoutId);
      lastError =
        err instanceof Error
          ? err
          : new Error('Temporary network error during upload.');
      if (attempt < maxAttempts - 1) {
        const backoff = Math.min(7000, 650 * 2 ** attempt) + Math.round(Math.random() * 250);
        await waitMs(backoff);
        continue;
      }
    }
  }

  throw lastError || new Error('Network request failed after retries.');
}

let receptionPasscodeToken = '';

export function setReceptionPasscodeToken(token: string): void {
  receptionPasscodeToken = token.trim();
}

export function getReceptionPasscodeToken(): string {
  return receptionPasscodeToken;
}

export async function fetchServerPasscodeStatus(): Promise<{
  enabled: boolean;
  configured: boolean;
}> {
  try {
    const res = await fetch('/api/passcode/status');
    if (!res.ok) return { enabled: false, configured: false };
    const data = (await res.json()) as { enabled?: unknown; configured?: unknown };
    return {
      enabled: Boolean(data?.enabled),
      configured: Boolean(data?.configured),
    };
  } catch {
    return { enabled: false, configured: false };
  }
}

export async function configureServerPasscode(params: {
  adminUser: User;
  enabled: boolean;
  passcode?: string;
}): Promise<{ enabled: boolean; configured: boolean }> {
  const { adminUser, enabled, passcode = '' } = params;
  const res = await fetchWithRetry(
    '/api/passcode/configure',
    (idToken) => ({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ enabled, passcode }),
    }),
    adminUser,
    { maxAttempts: 3, timeoutMs: 20_000 }
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not save reception passcode settings.');
  }
  const data = (await res.json()) as { enabled?: unknown; configured?: unknown };
  return {
    enabled: Boolean(data?.enabled),
    configured: Boolean(data?.configured),
  };
}

export async function verifyServerPasscode(params: {
  user: User;
  passcode: string;
}): Promise<string> {
  const { user, passcode } = params;
  const res = await fetchWithRetry(
    '/api/passcode/verify',
    (idToken) => ({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ passcode }),
    }),
    user,
    { maxAttempts: 2, timeoutMs: 20_000 }
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Incorrect reception passcode.');
  }
  const data = (await res.json()) as { valid?: boolean; token?: string };
  if (!data?.valid || !data?.token) {
    throw new Error('Could not verify reception passcode.');
  }
  setReceptionPasscodeToken(data.token);
  return data.token;
}

export function isHeicImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'image/heic-sequence' ||
    mime === 'image/heif-sequence'
  ) {
    return true;
  }
  return /\.(heic|heif)$/i.test(file.name);
}

export async function normalizePhotoFileForBrowser(file: File, user: User): Promise<File> {
  if (!isHeicImageFile(file)) return file;
  const res = await fetchWithRetry(
    '/api/convert/heic',
    (idToken) => ({
      method: 'POST',
      headers: {
        'Content-Type': file.type && file.type.startsWith('image/') ? file.type : 'image/heic',
        Authorization: `Bearer ${idToken}`,
      },
      body: file,
    }),
    user,
    { maxAttempts: 3, timeoutMs: 60_000 }
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not convert iPhone HEIC photograph.');
  }
  const jpegBlob = await res.blob();
  const baseName = file.name.replace(/\.(heic|heif)$/i, '') || 'photo';
  return new File([jpegBlob], `${baseName}.jpg`, {
    type: 'image/jpeg',
    lastModified: file.lastModified || Date.now(),
  });
}

async function runFirestoreWithRetry<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code =
        typeof (err as { code?: unknown })?.code === 'string'
          ? (err as { code: string }).code
          : '';
      const msg = err instanceof Error ? err.message : '';
      const isTransient =
        /unavailable|deadline-exceeded|aborted|resource-exhausted|internal/i.test(
          `${code} ${msg}`
        );
      if (!isTransient || attempt >= maxAttempts - 1) {
        throw err;
      }
      await waitMs(Math.min(5000, 500 * 2 ** attempt) + Math.round(Math.random() * 200));
    }
  }
  throw lastErr;
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob && blob.size > 0) {
          resolve(blob);
        } else {
          reject(new Error('Unable to encode photograph.'));
        }
      },
      'image/jpeg',
      quality
    );
  });
}

export async function compressWeddingImageBlob(
  file: File,
  filterId: PhotoFilterId = 'original',
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  highQualityMode = false,
  filterIntensity = 1
): Promise<{ blob: Blob; width: number; height: number }> {
  const sourceImage = await decodeImageSource(file);
  try {
    const srcDims = getSourceDimensions(sourceImage);
    const oriented = getOrientedDimensions(srcDims.width, srcDims.height, crop.rotation || 0);
    const { sw, sh } = computeCropRect(oriented.width, oriented.height, crop);
    const maxDimension = highQualityMode ? 3200 : 2048;
    const maxTargetBytes = highQualityMode ? 7 * 1024 * 1024 : 3.8 * 1024 * 1024;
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
    canvas.width = Math.min(20000, Math.max(1, targetWidth));
    canvas.height = Math.min(20000, Math.max(1, targetHeight));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize image processor.');
    }

    const orientedSource = getOrientedSource(sourceImage, crop.rotation || 0);
    drawFilteredSourceToCanvas(orientedSource, canvas, ctx, filterId, crop, filterIntensity);

    const qualities = highQualityMode ? [0.92, 0.85, 0.78, 0.7] : [0.88, 0.8, 0.72];
    let blob = await canvasToJpegBlob(canvas, qualities[0]);
    for (let i = 1; i < qualities.length && blob.size > maxTargetBytes; i += 1) {
      blob = await canvasToJpegBlob(canvas, qualities[i]);
    }

    return {
      blob,
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    closeDecodedSource(sourceImage);
  }
}

export async function compressWeddingImage(
  file: File,
  filterId: PhotoFilterId = 'original',
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  highQualityMode = false,
  filterIntensity = 1
): Promise<{ dataUrl: string; width: number; height: number }> {
  const { blob, width, height } = await compressWeddingImageBlob(
    file,
    filterId,
    crop,
    highQualityMode,
    filterIntensity
  );
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Failed to serialize compressed photograph.'));
    reader.readAsDataURL(blob);
  });
  return { dataUrl, width, height };
}

export async function renderGridThumbnailBlob(
  file: File,
  filterId: PhotoFilterId = 'original',
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  filterIntensity = 1
): Promise<Blob> {
  const sourceImage = await decodeImageSource(file);
  try {
    const srcDims = getSourceDimensions(sourceImage);
    const oriented = getOrientedDimensions(srcDims.width, srcDims.height, crop.rotation || 0);
    const { sw, sh } = computeCropRect(oriented.width, oriented.height, crop);
    const maxDimension = 900;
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
      throw new Error('Could not initialize thumbnail processor.');
    }

    const orientedSource = getOrientedSource(sourceImage, crop.rotation || 0);
    drawFilteredSourceToCanvas(orientedSource, canvas, ctx, filterId, crop, filterIntensity);
    return await canvasToJpegBlob(canvas, 0.82);
  } finally {
    closeDecodedSource(sourceImage);
  }
}

async function uploadImageBlob(user: User, blob: Blob, fallbackError: string): Promise<string> {
  const response = await fetchWithRetry(
    '/api/uploads/binary',
    (idToken) => ({
      method: 'POST',
      headers: {
        'Content-Type': blob.type || 'image/jpeg',
        Authorization: `Bearer ${idToken}`,
        ...(receptionPasscodeToken
          ? { 'X-Reception-Passcode-Token': receptionPasscodeToken }
          : {}),
      },
      body: blob,
    }),
    user,
    { maxAttempts: 4, timeoutMs: 75_000 }
  );

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || fallbackError);
  }

  const body = (await response.json()) as { url?: string };
  if (!body.url) {
    throw new Error(fallbackError);
  }
  return clampString(body.url, 512);
}

async function renderCaptionAnalysisDataUrl(
  file: File,
  filterId: PhotoFilterId = 'original',
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  filterIntensity = 1
): Promise<string> {
  const sourceImage = await decodeImageSource(file);
  try {
    const srcDims = getSourceDimensions(sourceImage);
    const oriented = getOrientedDimensions(srcDims.width, srcDims.height, crop.rotation || 0);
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
      throw new Error('Could not prepare photograph for caption analysis.');
    }

    const source = getOrientedSource(sourceImage, crop.rotation || 0);
    drawFilteredSourceToCanvas(source, canvas, ctx, filterId, crop, filterIntensity);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    closeDecodedSource(sourceImage);
  }
}

export type CaptionAssistantTone = 'witty' | 'romantic' | 'candid';

export interface PhotoSuggestionResult {
  caption: string;
  captions: string[];
  tone: CaptionAssistantTone;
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
  tone?: CaptionAssistantTone;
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
    tone = 'witty',
  } = params;
  const dataUrl = await renderCaptionAnalysisDataUrl(
    file,
    filterId,
    crop,
    filterIntensity
  );
  const response = await fetchWithRetry(
    '/api/caption',
    (idToken) => ({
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
        tone,
      }),
    }),
    user,
    { maxAttempts: 3, timeoutMs: 45_000 }
  );

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Could not suggest details for this photograph.');
  }

  const result = (await response.json()) as {
    caption?: string;
    captions?: unknown;
    tone?: string;
    chapter?: string;
    tags?: unknown;
  };
  const captionsRaw = Array.isArray(result.captions)
    ? result.captions
        .filter((c): c is string => typeof c === 'string' && Boolean(c.trim()))
        .map((c) => c.trim().slice(0, FIELD_LIMITS.CAPTION_MAX))
    : [];
  const primaryCaption = (result.caption || captionsRaw[0] || '').trim().slice(0, FIELD_LIMITS.CAPTION_MAX);
  if (!primaryCaption) {
    throw new Error('No caption suggestion was returned.');
  }
  const captions = captionsRaw.length > 0 ? captionsRaw.slice(0, 3) : [primaryCaption];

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
    caption: primaryCaption,
    captions,
    tone: result.tone === 'romantic' || result.tone === 'candid' ? result.tone : 'witty',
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
  let serverSourceUrl = sourceUrl;
  let uploadedTempSource = false;

  if (isPersistentMediaUri(sourceUrl)) {
    onProgress?.(2);
    const sourceBlob = await resolveMediaBlob(sourceUrl);
    if (mediaType === 'video') {
      const ext = sourceBlob.type.includes('webm')
        ? 'webm'
        : sourceBlob.type.includes('quicktime')
          ? 'mov'
          : 'mp4';
      const tempFile = new File([sourceBlob], `upscale-source.${ext}`, {
        type: sourceBlob.type || 'video/mp4',
      });
      serverSourceUrl = await uploadVideoBinaryFile(user, tempFile);
    } else {
      serverSourceUrl = await uploadImageBlob(
        user,
        sourceBlob,
        'Could not prepare photograph for quality upscaling.'
      );
    }
    uploadedTempSource = true;
  }

  let job: ServerUpscaleJobResponse;
  try {
    const res = await fetchWithRetry(
      '/api/upscale',
      (startToken) => ({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${startToken}`,
        },
        body: JSON.stringify({
          sourceUrl: serverSourceUrl,
          mediaType,
          targetPreset,
        }),
      }),
      user,
      { maxAttempts: 3, timeoutMs: 120_000 }
    );

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Could not start quality upscaling.');
    }

    job = (await res.json()) as ServerUpscaleJobResponse;
    onProgress?.(Math.max(5, job.progress || 5));

    const maxAttempts = 360; // up to ~5 minutes for long wedding videos
    for (let attempt = 0; attempt < maxAttempts && job.status === 'processing'; attempt += 1) {
      await waitMs(850);
      const pollRes = await fetchWithRetry(
        `/api/upscale/status/${encodeURIComponent(job.id)}`,
        (pollToken) => ({
          headers: { Authorization: `Bearer ${pollToken}` },
        }),
        user,
        { maxAttempts: 3, timeoutMs: 30_000 }
      );
      if (!pollRes.ok) {
        const errBody = (await pollRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Lost connection while upscaling media.');
      }
      job = (await pollRes.json()) as ServerUpscaleJobResponse;
      onProgress?.(Math.min(95, Math.max(5, job.progress || 5)));
    }
  } finally {
    if (uploadedTempSource) {
      void cleanupServerUpload(user, serverSourceUrl);
    }
  }

  if (job.status === 'error') {
    throw new Error(job.error || 'Upscaling failed during processing.');
  }
  if (job.status !== 'done' || !job.url || !job.width || !job.height) {
    throw new Error('Upscaling timed out before finishing.');
  }

  let finalUrl = clampString(job.url, 512);
  let finalWidth = Math.round(job.width);
  let finalHeight = Math.round(job.height);

  try {
    const upscaledRes = await fetch(job.url);
    if (upscaledRes.ok) {
      let upscaledBlob = await upscaledRes.blob();
      if (upscaledBlob.size > MAX_PERSISTENT_MEDIA_BYTES && mediaType === 'video') {
        const optRes = await fetchWithRetry(
          '/api/optimize-video',
          (token) => ({
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              sourceUrl: job.url,
              maxBytes: 20 * 1024 * 1024,
            }),
          }),
          user,
          { maxAttempts: 2, timeoutMs: 180_000 }
        );
        if (optRes.ok) {
          const optBody = (await optRes.json()) as {
            url?: string;
            width?: number;
            height?: number;
          };
          if (optBody.url) {
            const optFetch = await fetch(optBody.url);
            if (optFetch.ok) {
              upscaledBlob = await optFetch.blob();
              if (optBody.width && optBody.height) {
                finalWidth = Math.round(optBody.width);
                finalHeight = Math.round(optBody.height);
              }
            }
            void cleanupServerUpload(user, optBody.url);
          }
        }
      }
      if (upscaledBlob.size > 0 && upscaledBlob.size <= MAX_PERSISTENT_MEDIA_BYTES) {
        finalUrl = await saveBlobToFirestoreMedia({
          user,
          blob: upscaledBlob,
          mimeType:
            upscaledBlob.type || (mediaType === 'video' ? 'video/mp4' : 'image/jpeg'),
        });
      }
    }
  } finally {
    void cleanupServerUpload(user, job.url);
  }

  onProgress?.(100);
  return {
    url: finalUrl,
    width: finalWidth,
    height: finalHeight,
    originalWidth: Math.round(job.originalWidth || finalWidth),
    originalHeight: Math.round(job.originalHeight || finalHeight),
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
  onStage?.(upscaleQuality ? 'Preparing 4K frame...' : 'Optimizing photo...');
  const { blob, width, height } = await compressWeddingImageBlob(
    file,
    filterId,
    crop,
    upscaleQuality,
    filterIntensity
  );

  onStage?.('Saving photograph...');
  const url = await saveBlobToFirestoreMedia({
    user,
    blob,
    mimeType: 'image/jpeg',
  });

  let thumbnailUrl = '';
  try {
    const thumbBlob = await renderGridThumbnailBlob(file, filterId, crop, filterIntensity);
    if (thumbBlob.size < blob.size * 0.85) {
      thumbnailUrl = await saveBlobToFirestoreMedia({
        user,
        blob: thumbBlob,
        mimeType: 'image/jpeg',
      });
    }
  } catch {
    thumbnailUrl = '';
  }

  let upscaledFields: {
    upscaledUrl?: string;
    upscaledWidth?: number;
    upscaledHeight?: number;
    qualityTier?: QualityTier;
  } = {};

  if (upscaleQuality) {
    onStage?.('Upscaling to 4K...');
    try {
      const upscaled = await requestServerUpscale({
        user,
        sourceUrl: url,
        mediaType: 'photo',
        targetPreset: 'uhd',
      });
      upscaledFields = {
        upscaledUrl: upscaled.url,
        upscaledWidth: Math.min(20000, Math.max(1, Math.round(upscaled.width))),
        upscaledHeight: Math.min(20000, Math.max(1, Math.round(upscaled.height))),
        qualityTier: upscaled.qualityTier,
      };
    } catch {
      // Preserve uploaded high-resolution photograph if optional 4K upscale times out
      upscaledFields = {};
    }
  }

  onStage?.('Publishing to album...');
  const photoId = generateSafeId('photo');
  const path = `photos/${photoId}`;
  const cleanTags = sanitizeTaggedNames(taggedNames);
  const safeW = Math.min(20000, Math.max(1, Math.round(width)));
  const safeH = Math.min(20000, Math.max(1, Math.round(height)));

  try {
    await runFirestoreWithRetry(() =>
      setDoc(doc(db, 'photos', photoId), {
        albumId: ALBUM_ID,
        imageUrl: url,
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        caption: clampString(caption, FIELD_LIMITS.CAPTION_MAX),
        chapter,
        uploaderUid: user.uid,
        uploaderName: clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) || 'Wedding Guest',
        uploaderAvatar: clampString(user.photoURL || '', 512),
        width: safeW,
        height: safeH,
        isFeatured: false,
        focalPosition,
        mediaType: 'photo',
        filterId,
        ...upscaledFields,
        taggedNames: cleanTags,
        status: 'active',
        commentCount: 0,
        favoritesCount: 0,
        lastCommentId: '',
        activeRemovalRequestId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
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

const VIDEO_CHUNK_SIZE = 2 * 1024 * 1024;

async function uploadVideoBinaryFile(
  user: User,
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  if (file.size <= 0) {
    throw new Error('The selected video file is empty.');
  }
  const contentType = inferVideoContentType(file);
  if (file.size <= VIDEO_CHUNK_SIZE) {
    const uploadResponse = await fetchWithRetry(
      '/api/uploads/video',
      (idToken) => ({
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          Authorization: `Bearer ${idToken}`,
          ...(receptionPasscodeToken
            ? { 'X-Reception-Passcode-Token': receptionPasscodeToken }
            : {}),
        },
        body: file,
      }),
      user,
      { maxAttempts: 4, timeoutMs: 90_000 }
    );

    if (!uploadResponse.ok) {
      const errBody = (await uploadResponse.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Failed to upload video.');
    }

    const body = (await uploadResponse.json()) as { url: string };
    onProgress?.(100);
    return body.url;
  }

  for (let sessionAttempt = 0; sessionAttempt < 2; sessionAttempt += 1) {
    const initRes = await fetchWithRetry(
      '/api/uploads/video/init',
      (initToken) => ({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${initToken}`,
          ...(receptionPasscodeToken
            ? { 'X-Reception-Passcode-Token': receptionPasscodeToken }
            : {}),
        },
        body: JSON.stringify({
          contentType,
          totalBytes: file.size,
        }),
      }),
      user,
      { maxAttempts: 4, timeoutMs: 45_000 }
    );

    if (!initRes.ok) {
      const errBody = (await initRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Could not start video upload.');
    }

    const { uploadId } = (await initRes.json()) as { uploadId: string };
    const totalChunks = Math.ceil(file.size / VIDEO_CHUNK_SIZE);
    let sessionLost = false;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const start = chunkIndex * VIDEO_CHUNK_SIZE;
      const end = Math.min(file.size, start + VIDEO_CHUNK_SIZE);
      const slice = file.slice(start, end);

      const chunkRes = await fetchWithRetry(
        '/api/uploads/video/chunk',
        (token) => ({
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': uploadId,
            'X-Chunk-Index': String(chunkIndex),
            'X-Chunk-Offset': String(start),
            Authorization: `Bearer ${token}`,
          },
          body: slice,
        }),
        user,
        { maxAttempts: 5, timeoutMs: 90_000 }
      );

      if (chunkRes.status === 404 && sessionAttempt === 0) {
        sessionLost = true;
        break;
      }

      if (!chunkRes.ok) {
        const errBody = (await chunkRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Video chunk upload failed.');
      }

      onProgress?.(Math.min(99, Math.round((end / file.size) * 100)));
    }

    if (sessionLost) {
      onProgress?.(0);
      continue;
    }

    const completeRes = await fetchWithRetry(
      '/api/uploads/video/complete',
      (completeToken) => ({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${completeToken}`,
        },
        body: JSON.stringify({ uploadId }),
      }),
      user,
      { maxAttempts: 4, timeoutMs: 60_000 }
    );

    if (completeRes.status === 404 && sessionAttempt === 0) {
      onProgress?.(0);
      continue;
    }

    if (!completeRes.ok) {
      const errBody = (await completeRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Could not finalize video upload.');
    }

    const body = (await completeRes.json()) as { url: string };
    onProgress?.(100);
    return body.url;
  }

  throw new Error('Could not complete video upload.');
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
    if (!match) return null;
    const binary = atob(match[2]);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: match[1] || 'image/jpeg' });
  } catch {
    return null;
  }
}

export async function captureVideoThumbnailBlob(file: File): Promise<Blob | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
      resolve(blob);
    };

    const timer = window.setTimeout(() => finish(null), 5000);

    const captureFrame = () => {
      try {
        const vw = video.videoWidth || 1280;
        const vh = video.videoHeight || 720;
        const maxDim = 960;
        const scale = Math.max(vw, vh) > maxDim ? maxDim / Math.max(vw, vh) : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vw * scale));
        canvas.height = Math.max(1, Math.round(vh * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => finish(blob && blob.size > 0 ? blob : null), 'image/jpeg', 0.84);
      } catch {
        finish(null);
      }
    };

    video.onloadeddata = () => {
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0.6
          ? Math.min(1.2, video.duration * 0.25)
          : 0;
      if (targetTime > 0.05) {
        video.onseeked = captureFrame;
        try {
          video.currentTime = targetTime;
        } catch {
          captureFrame();
        }
      } else {
        captureFrame();
      }
    };

    video.onerror = () => finish(null);
    video.src = objectUrl;
  });
}

async function persistVideoFile(
  user: User,
  file: File,
  onProgress?: (percent: number) => void
): Promise<{
  url: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
}> {
  const contentType = inferVideoContentType(file);
  const needsTranscode = contentType === 'video/quicktime';
  const DIRECT_PERSIST_LIMIT = 16 * 1024 * 1024;

  if (!needsTranscode && file.size <= DIRECT_PERSIST_LIMIT) {
    const uri = await saveBlobToFirestoreMedia({
      user,
      blob: file,
      mimeType: contentType,
      onProgress,
    });
    return { url: uri };
  }

  const tempUrl = await uploadVideoBinaryFile(user, file, (pct) =>
    onProgress?.(Math.round(pct * 0.45))
  );

  try {
    const optRes = await fetchWithRetry(
      '/api/optimize-video',
      (idToken) => ({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          sourceUrl: tempUrl,
          maxBytes: 18 * 1024 * 1024,
        }),
      }),
      user,
      { maxAttempts: 2, timeoutMs: 180_000 }
    );

    if (optRes.ok) {
      const optBody = (await optRes.json()) as {
        url?: string;
        width?: number;
        height?: number;
        durationSeconds?: number;
      };
      onProgress?.(65);
      if (optBody.url) {
        const fetched = await fetch(optBody.url);
        if (fetched.ok) {
          const optBlob = await fetched.blob();
          if (optBlob.size > 0 && optBlob.size <= MAX_PERSISTENT_MEDIA_BYTES) {
            const persistentUri = await saveBlobToFirestoreMedia({
              user,
              blob: optBlob,
              mimeType: 'video/mp4',
              onProgress: (pct) => onProgress?.(65 + Math.round(pct * 0.35)),
            });
            void cleanupServerUpload(user, optBody.url);
            void cleanupServerUpload(user, tempUrl);
            return {
              url: persistentUri,
              width: optBody.width,
              height: optBody.height,
              durationSeconds: optBody.durationSeconds,
            };
          }
        }
        void cleanupServerUpload(user, optBody.url);
      }
    }
  } catch {
    // Fall back cleanly below if within 24 MB persistent limit
  }

  if (file.size <= MAX_PERSISTENT_MEDIA_BYTES) {
    const persistentUri = await saveBlobToFirestoreMedia({
      user,
      blob: file,
      mimeType: needsTranscode ? 'video/mp4' : contentType,
      onProgress: (pct) => onProgress?.(50 + Math.round(pct * 0.5)),
    });
    void cleanupServerUpload(user, tempUrl);
    return { url: persistentUri };
  }

  onProgress?.(100);
  return { url: clampString(tempUrl, 512) };
}

export async function uploadHeroImageFile(user: User, file: File): Promise<string> {
  const { blob } = await compressWeddingImageBlob(file, 'original', DEFAULT_PHOTO_CROP, true);
  return await saveBlobToFirestoreMedia({
    user,
    blob,
    mimeType: 'image/jpeg',
  });
}

export async function uploadHeroVideoFile(
  user: User,
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  const result = await persistVideoFile(user, file, onProgress);
  return clampString(result.url, 512);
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
  const meta = await extractVideoMetadata(file);
  let width = Math.min(20000, Math.max(1, Math.round(meta.width || 1280)));
  let height = Math.min(20000, Math.max(1, Math.round(meta.height || 720)));
  let durationSeconds = Number.isFinite(meta.durationSeconds)
    ? Math.min(3600, Math.max(0, Math.round(meta.durationSeconds)))
    : 0;

  const persistedVideo = await persistVideoFile(user, file, onProgress);
  const url = persistedVideo.url;
  if (persistedVideo.width && persistedVideo.height) {
    width = Math.min(20000, Math.max(1, Math.round(persistedVideo.width)));
    height = Math.min(20000, Math.max(1, Math.round(persistedVideo.height)));
  }
  if (typeof persistedVideo.durationSeconds === 'number' && persistedVideo.durationSeconds > 0) {
    durationSeconds = Math.min(3600, Math.max(0, Math.round(persistedVideo.durationSeconds)));
  }

  let thumbnailUrl = '';
  try {
    const thumbBlob =
      (thumbnailDataUrl && thumbnailDataUrl.startsWith('data:image/')
        ? dataUrlToBlob(thumbnailDataUrl)
        : null) || (await captureVideoThumbnailBlob(file));
    if (thumbBlob) {
      thumbnailUrl = await saveBlobToFirestoreMedia({
        user,
        blob: thumbBlob,
        mimeType: 'image/jpeg',
      });
    }
  } catch {
    // Non-fatal: continue saving video even if cover frame capture fails
  }

  let upscaledFields: {
    upscaledUrl?: string;
    upscaledWidth?: number;
    upscaledHeight?: number;
    qualityTier?: QualityTier;
  } = {};

  if (upscaleQuality) {
    onUpscaleProgress?.(5);
    try {
      const upscaled = await requestServerUpscale({
        user,
        sourceUrl: url,
        mediaType: 'video',
        targetPreset: 'uhd',
        onProgress: onUpscaleProgress,
      });
      upscaledFields = {
        upscaledUrl: upscaled.url,
        upscaledWidth: Math.min(20000, Math.max(1, Math.round(upscaled.width))),
        upscaledHeight: Math.min(20000, Math.max(1, Math.round(upscaled.height))),
        qualityTier: upscaled.qualityTier,
      };
    } catch {
      // Preserve uploaded video if optional post-upload upscaling fails or times out
      upscaledFields = {};
    }
  }

  const videoId = generateSafeId('video');
  const path = `photos/${videoId}`;
  const cleanTags = sanitizeTaggedNames(taggedNames);

  try {
    await runFirestoreWithRetry(() =>
      setDoc(doc(db, 'photos', videoId), {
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
      })
    );
    return videoId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function restorePhotoMediaInPlace(params: {
  user: User;
  photo: PhotoRecord;
  file: File;
  onProgress?: (percent: number) => void;
  onStage?: (stageLabel: string) => void;
}): Promise<void> {
  const { user, photo, file, onProgress, onStage } = params;
  const isVideoTarget = photo.mediaType === 'video';
  const fileIsVideo =
    file.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(file.name);

  if (isVideoTarget && !fileIsVideo) {
    throw new Error('Please choose a wedding video file (MP4, WebM, or MOV) to restore this clip.');
  }
  if (!isVideoTarget && fileIsVideo) {
    throw new Error('Please choose a photograph (JPEG, PNG, WebP, or HEIC) to restore this photo.');
  }

  const path = `photos/${photo.id}`;

  if (isVideoTarget) {
    onStage?.('Preparing wedding video...');
    const meta = await extractVideoMetadata(file);
    let width = Math.min(20000, Math.max(1, Math.round(meta.width || photo.width || 1280)));
    let height = Math.min(20000, Math.max(1, Math.round(meta.height || photo.height || 720)));
    let durationSeconds = Number.isFinite(meta.durationSeconds)
      ? Math.min(3600, Math.max(0, Math.round(meta.durationSeconds)))
      : photo.durationSeconds || 0;

    onStage?.('Saving video permanently...');
    const persisted = await persistVideoFile(user, file, onProgress);
    if (persisted.width && persisted.height) {
      width = Math.min(20000, Math.max(1, Math.round(persisted.width)));
      height = Math.min(20000, Math.max(1, Math.round(persisted.height)));
    }
    if (typeof persisted.durationSeconds === 'number' && persisted.durationSeconds > 0) {
      durationSeconds = Math.min(3600, Math.max(0, Math.round(persisted.durationSeconds)));
    }

    let thumbnailUrl = '';
    try {
      const thumbBlob = await captureVideoThumbnailBlob(file);
      if (thumbBlob) {
        thumbnailUrl = await saveBlobToFirestoreMedia({
          user,
          blob: thumbBlob,
          mimeType: 'image/jpeg',
        });
      }
    } catch {
      thumbnailUrl = '';
    }

    try {
      await runFirestoreWithRetry(() =>
        updateDoc(doc(db, 'photos', photo.id), {
          imageUrl: clampString(persisted.url, 512),
          thumbnailUrl: thumbnailUrl || '',
          width,
          height,
          durationSeconds,
          ...(photo.upscaledUrl ? { upscaledUrl: '', qualityTier: 'standard' } : {}),
          updatedAt: serverTimestamp(),
        })
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
    return;
  }

  onStage?.('Preparing photograph...');
  const normalized = await normalizePhotoFileForBrowser(file, user);
  const { blob, width, height } = await compressWeddingImageBlob(
    normalized,
    'original',
    DEFAULT_PHOTO_CROP,
    false,
    1
  );

  onStage?.('Saving photograph permanently...');
  onProgress?.(40);
  const imageUrl = await saveBlobToFirestoreMedia({
    user,
    blob,
    mimeType: 'image/jpeg',
  });

  let thumbnailUrl = '';
  try {
    const thumbBlob = await renderGridThumbnailBlob(normalized, 'original', DEFAULT_PHOTO_CROP, 1);
    if (thumbBlob.size < blob.size * 0.85) {
      thumbnailUrl = await saveBlobToFirestoreMedia({
        user,
        blob: thumbBlob,
        mimeType: 'image/jpeg',
      });
    }
  } catch {
    thumbnailUrl = '';
  }

  onProgress?.(95);
  try {
    await runFirestoreWithRetry(() =>
      updateDoc(doc(db, 'photos', photo.id), {
        imageUrl,
        thumbnailUrl,
        width: Math.min(20000, Math.max(1, Math.round(width))),
        height: Math.min(20000, Math.max(1, Math.round(height))),
        ...(photo.upscaledUrl ? { upscaledUrl: '', qualityTier: 'standard' } : {}),
        updatedAt: serverTimestamp(),
      })
    );
    onProgress?.(100);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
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

export async function togglePhotoReaction(params: {
  user: User;
  photoId: string;
  commentId?: string;
  emojiKey: CommentReactionKey;
  currentlyReacted: boolean;
}): Promise<void> {
  const { user, photoId, commentId = '', emojiKey, currentlyReacted } = params;
  const targetKey = commentId || 'photo';
  const reactionId = `${user.uid}_${targetKey}_${emojiKey}`;
  const path = `photos/${photoId}/reactions/${reactionId}`;

  try {
    const ref = doc(db, 'photos', photoId, 'reactions', reactionId);
    if (currentlyReacted) {
      await deleteDoc(ref);
    } else {
      await setDoc(ref, {
        photoId,
        commentId,
        emojiKey,
        userUid: user.uid,
        userName:
          clampString(user.displayName || 'Wedding Guest', FIELD_LIMITS.NAME_MAX) ||
          'Wedding Guest',
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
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
  passcodePlaintext?: string;
  existingPasscodeSha256?: string;
  publicReadEnabled?: boolean;
  activeTrackId?: string;
  confettiIntensity?: ConfettiIntensity;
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
    passcodePlaintext = '',
    existingPasscodeSha256 = '',
    publicReadEnabled = false,
    activeTrackId = '',
    confettiIntensity = 'vibrant',
    seededHighlights,
  } = params;

  const cleanTitle = clampString(title, FIELD_LIMITS.TITLE_MAX) || 'Faith & Simon';
  const cleanSubtitle =
    clampString(subtitle, FIELD_LIMITS.SUBTITLE_MAX) || 'Villa Cortona · September 19, 2026';

  // Server-side scrypt passcode verification replaces storing SHA-256 hashes in Firestore
  const nextHash = passcodeEnabled && !passcodePlaintext.trim() ? existingPasscodeSha256 : '';

  const cleanActiveTrackId = /^[a-zA-Z0-9_-]{1,128}$/.test(activeTrackId.trim())
    ? activeTrackId.trim()
    : '';

  const cleanConfettiIntensity: ConfettiIntensity =
    confettiIntensity === 'gentle' || confettiIntensity === 'off'
      ? confettiIntensity
      : 'vibrant';

  const path = `albums/${ALBUM_ID}`;
  try {
    await runFirestoreWithRetry(() =>
      setDoc(doc(db, 'albums', ALBUM_ID), {
        title: cleanTitle,
        subtitle: cleanSubtitle,
        coverImageUrl: clampString(coverImageUrl || HERO_COVER_IMAGE, 512),
        heroMediaType,
        heroVideoUrl: clampString(heroVideoUrl || '', 512),
        heroFocalPosition,
        passcodeEnabled,
        passcodeSha256: nextHash,
        publicReadEnabled: Boolean(publicReadEnabled),
        activeTrackId: cleanActiveTrackId,
        confettiIntensity: cleanConfettiIntensity,
        seededHighlights,
        updatedAt: serverTimestamp(),
      })
    );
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
    publicReadEnabled: Boolean(album.publicReadEnabled),
    activeTrackId: album.activeTrackId || '',
    confettiIntensity: album.confettiIntensity || 'vibrant',
    seededHighlights: album.seededHighlights,
  });
}

export async function setAlbumActiveTrack(params: {
  album: AlbumRecord;
  trackId: string;
}): Promise<void> {
  const { album, trackId } = params;
  await updateAlbumSettings({
    title: album.title,
    subtitle: album.subtitle,
    coverImageUrl: album.coverImageUrl,
    heroMediaType: album.heroMediaType || 'photo',
    heroVideoUrl: album.heroVideoUrl || '',
    heroFocalPosition: album.heroFocalPosition || 'top',
    passcodeEnabled: album.passcodeEnabled,
    passcodePlaintext: '',
    existingPasscodeSha256: album.passcodeSha256,
    publicReadEnabled: Boolean(album.publicReadEnabled),
    activeTrackId: trackId,
    confettiIntensity: album.confettiIntensity || 'vibrant',
    seededHighlights: album.seededHighlights,
  });
}

function inferAudioContentType(file: File): string {
  const raw = (file.type || '').split(';')[0].trim().toLowerCase();
  if (
    raw === 'audio/mpeg' ||
    raw === 'audio/mp3' ||
    raw === 'audio/mp4' ||
    raw === 'audio/x-m4a' ||
    raw === 'audio/wav' ||
    raw === 'audio/x-wav' ||
    raw === 'audio/ogg' ||
    raw === 'audio/aac'
  ) {
    return raw === 'audio/mp3' ? 'audio/mpeg' : raw;
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.aac')) return 'audio/aac';
  return 'audio/mpeg';
}

export function extractAudioDurationSeconds(file: File): Promise<number> {
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    const objectUrl = URL.createObjectURL(file);
    audio.preload = 'metadata';

    const cleanup = () => {
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      URL.revokeObjectURL(objectUrl);
    };

    const timeout = window.setTimeout(() => {
      cleanup();
      resolve(0);
    }, 5000);

    audio.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const raw = Number.isFinite(audio.duration) ? audio.duration : 0;
      const clamped = Math.min(7200, Math.max(0, Math.round(raw)));
      cleanup();
      resolve(clamped);
    };

    audio.onerror = () => {
      window.clearTimeout(timeout);
      cleanup();
      resolve(0);
    };

    audio.src = objectUrl;
  });
}

export async function uploadSiteAudioTrack(params: {
  adminUser: User;
  file: File;
  title?: string;
  artist?: string;
  album: AlbumRecord;
}): Promise<AudioTrackRecord> {
  const { adminUser, file, title, artist, album } = params;
  if (file.size <= 0) {
    throw new Error('The selected audio file is empty.');
  }
  if (file.size > MAX_PERSISTENT_MEDIA_BYTES) {
    throw new Error('Audio files must be 24 MB or smaller for permanent album storage.');
  }

  const contentType = inferAudioContentType(file);
  const durationSeconds = await extractAudioDurationSeconds(file);

  const audioUrl = await saveBlobToFirestoreMedia({
    user: adminUser,
    blob: file,
    mimeType: contentType,
  });

  const fallbackTitle = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim();
  const cleanTitle = clampString(title || fallbackTitle || 'Wedding Song', FIELD_LIMITS.TITLE_MAX) || 'Wedding Song';
  const cleanArtist = clampString(artist ?? 'Wedding Soundtrack', FIELD_LIMITS.NAME_MAX);
  const trackId = generateSafeId('trk');
  const trackPath = `albums/${ALBUM_ID}/tracks/${trackId}`;

  try {
    await runFirestoreWithRetry(() =>
      setDoc(doc(db, 'albums', ALBUM_ID, 'tracks', trackId), {
        albumId: ALBUM_ID,
        title: cleanTitle,
        artist: cleanArtist,
        audioUrl,
        durationSeconds,
        uploadedByUid: adminUser.uid,
        createdAt: serverTimestamp(),
      })
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, trackPath);
  }

  try {
    await setAlbumActiveTrack({ album, trackId });
  } catch {
    // Non-fatal: track is already stored and selectable locally
  }

  return {
    id: trackId,
    albumId: ALBUM_ID,
    title: cleanTitle,
    artist: cleanArtist,
    audioUrl,
    durationSeconds,
    uploadedByUid: adminUser.uid,
    createdAtMs: Date.now(),
  };
}

export async function deleteSiteAudioTrack(params: {
  adminUser: User;
  track: AudioTrackRecord;
  album: AlbumRecord;
}): Promise<void> {
  const { adminUser, track, album } = params;
  const trackPath = `albums/${ALBUM_ID}/tracks/${track.id}`;
  try {
    await deleteDoc(doc(db, 'albums', ALBUM_ID, 'tracks', track.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, trackPath);
  }

  if (album.activeTrackId === track.id) {
    try {
      await setAlbumActiveTrack({ album, trackId: '' });
    } catch {
      // Non-fatal
    }
  }

  await cleanupServerUpload(adminUser, track.audioUrl);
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
  preferOriginal = false,
  filterOptions?: {
    filterId?: PhotoFilterId;
    filterIntensity?: number;
    rotationDeg?: PhotoRotationDeg;
  }
): Promise<void> {
  const sourceUrl = preferOriginal ? photo.imageUrl : photo.upscaledUrl || photo.imageUrl;
  let fetchedBlob: Blob;
  if (isPersistentMediaUri(sourceUrl)) {
    fetchedBlob = await resolveMediaBlob(sourceUrl);
  } else {
    const url = sourceUrl.startsWith('/api/uploads/')
      ? `${sourceUrl}?download=1`
      : sourceUrl;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Could not download media file.');
    }
    fetchedBlob = await response.blob();
  }
  const filterId = filterOptions?.filterId || 'original';
  const filterIntensity = filterOptions?.filterIntensity ?? 1;
  const rotationDeg = filterOptions?.rotationDeg || 0;
  const hasFilterEdit =
    photo.mediaType !== 'video' &&
    ((filterId !== 'original' && filterIntensity > 0.01) || rotationDeg !== 0);

  let outputBlob = fetchedBlob;
  let filterSuffix = '';
  if (hasFilterEdit) {
    const localObjUrl = URL.createObjectURL(fetchedBlob);
    try {
      const rendered = await renderFilteredImageBlob(
        localObjUrl,
        filterId,
        filterIntensity,
        rotationDeg
      );
      if (rendered) {
        outputBlob = rendered;
        if (filterId !== 'original' && filterIntensity > 0.01) {
          filterSuffix = `-${filterId.replace(/_/g, '-')}`;
        }
      }
    } finally {
      URL.revokeObjectURL(localObjUrl);
    }
  }

  const objectUrl = URL.createObjectURL(outputBlob);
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
      ? (outputBlob.type.includes('webm')
          ? 'webm'
          : outputBlob.type.includes('quicktime')
            ? 'mov'
            : urlExtMatch?.[1] || 'mp4')
      : 'jpg';
  const qualitySuffix = !preferOriginal && photo.upscaledUrl ? '-uhd' : '';
  link.download = `${safeSlug || 'wedding-moment'}${qualitySuffix}${filterSuffix}.${ext}`;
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
      let blob: Blob | null = null;
      if (isPersistentMediaUri(sourceUrl)) {
        blob = await resolveMediaBlob(sourceUrl);
      } else {
        const res = await fetch(sourceUrl);
        if (res.ok) {
          blob = await res.blob();
        }
      }
      if (blob) {
        const slug = (photo.caption || photo.chapter || 'moment')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 32);
        const indexLabel = String(i + 1).padStart(2, '0');
        const urlExtMatch = /\.([a-z0-9]+)(?:\?|$)/i.exec(sourceUrl);
        const ext =
          photo.mediaType === 'video'
            ? (blob.type.includes('webm')
                ? 'webm'
                : blob.type.includes('quicktime')
                  ? 'mov'
                  : urlExtMatch?.[1] || 'mp4')
            : 'jpg';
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
  if (isPersistentMediaUri(imageUrl)) {
    await deletePersistentMedia(imageUrl);
    return;
  }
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
  photo?: PhotoRecord;
}): Promise<void> {
  const { adminUser, request, adminNote, photo } = params;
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
  if (photo?.thumbnailUrl) {
    await cleanupServerUpload(adminUser, photo.thumbnailUrl);
  }
  if (photo?.upscaledUrl) {
    await cleanupServerUpload(adminUser, photo.upscaledUrl);
  }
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
      publicReadEnabled: Boolean(existingData?.publicReadEnabled || false),
      activeTrackId: String(existingData?.activeTrackId || ''),
      confettiIntensity:
        existingData?.confettiIntensity === 'gentle' || existingData?.confettiIntensity === 'off'
          ? existingData.confettiIntensity
          : 'vibrant',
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
