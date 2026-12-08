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
  type CommentRecord,
  type PhotoRecord,
  type RemovalRequestRecord,
  type WeddingChapter,
} from '../types/album';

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

export async function sha256Hex(value: string): Promise<string> {
  const normalized = value.trim();
  if (!normalized) return '';
  const data = new TextEncoder().encode(normalized);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function compressWeddingImage(
  file: File
): Promise<{ dataUrl: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const maxDimension = 1800;
  let targetWidth = bitmap.width;
  let targetHeight = bitmap.height;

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

  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
  return {
    dataUrl,
    width: canvas.width,
    height: canvas.height,
  };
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

export async function uploadPhotoToAlbum(params: {
  user: User;
  file: File;
  caption: string;
  chapter: WeddingChapter;
}): Promise<string> {
  const { user, file, caption, chapter } = params;
  const { dataUrl, width, height } = await compressWeddingImage(file);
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
  const photoId = generateSafeId('photo');
  const path = `photos/${photoId}`;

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
  passcodeEnabled: boolean;
  passcodePlaintext: string;
  existingPasscodeSha256: string;
  seededHighlights: boolean;
}): Promise<void> {
  const {
    title,
    subtitle,
    coverImageUrl,
    passcodeEnabled,
    passcodePlaintext,
    existingPasscodeSha256,
    seededHighlights,
  } = params;

  const cleanTitle = clampString(title, FIELD_LIMITS.TITLE_MAX) || 'Elena & Marcus';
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
      passcodeEnabled,
      passcodeSha256: nextHash,
      seededHighlights,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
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

export async function downloadSinglePhoto(photo: PhotoRecord): Promise<void> {
  const url = photo.imageUrl.startsWith('/api/uploads/')
    ? `${photo.imageUrl}?download=1`
    : photo.imageUrl;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Could not download photograph.');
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
  link.download = `${safeSlug || 'wedding-moment'}.jpg`;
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
      const res = await fetch(photo.imageUrl);
      if (res.ok) {
        const blob = await res.blob();
        const slug = (photo.caption || photo.chapter || 'moment')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 32);
        const indexLabel = String(i + 1).padStart(2, '0');
        zip.file(`${indexLabel}-${slug || 'moment'}.jpg`, blob);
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
      title: String(existingData?.title || 'Elena & Marcus'),
      subtitle: String(existingData?.subtitle || 'Villa Cortona · September 19, 2026'),
      coverImageUrl: String(existingData?.coverImageUrl || HERO_COVER_IMAGE),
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
