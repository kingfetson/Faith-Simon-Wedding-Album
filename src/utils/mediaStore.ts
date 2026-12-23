import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { ALBUM_ID } from '../types/album';

export const MEDIA_URI_PREFIX = 'media://';
const MEDIA_CACHE_NAME = 'wedding-persistent-media-v1';
const INLINE_THRESHOLD_BYTES = 460 * 1024;
const CHUNK_SIZE_BYTES = 512 * 1024;
export const MAX_PERSISTENT_MEDIA_BYTES = 24 * 1024 * 1024;

const objectUrlCache = new Map<string, string>();
const pendingUrlCache = new Map<string, Promise<string>>();

export function isPersistentMediaUri(url?: string | null): boolean {
  return Boolean(url && url.startsWith(MEDIA_URI_PREFIX));
}

export function extractMediaBlobId(url: string): string {
  if (!url.startsWith(MEDIA_URI_PREFIX)) return '';
  const id = url.slice(MEDIA_URI_PREFIX.length).split('?')[0].trim();
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : '';
}

export function getCachedResolvedMediaUrl(url?: string | null): string | undefined {
  if (!url) return '';
  if (!isPersistentMediaUri(url)) return url;
  return objectUrlCache.get(url);
}

function generateMediaId(): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 14);
  return `mb_${Date.now()}_${rand}`;
}

function normalizeMimeType(rawMime: string, fallback = 'application/octet-stream'): string {
  const clean = (rawMime || fallback).split(';')[0].trim().toLowerCase().slice(0, 64);
  if (/^(image|video|audio)\/[a-zA-Z0-9.+\-]+$/.test(clean)) {
    return clean;
  }
  return fallback;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x2000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

async function retryTransientFirestore<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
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
        /unavailable|deadline-exceeded|aborted|resource-exhausted|internal|network/i.test(
          `${code} ${msg}`
        );
      if (!isTransient || attempt >= maxAttempts - 1) {
        throw err;
      }
      const backoff = Math.min(5000, 500 * 2 ** attempt) + Math.round(Math.random() * 200);
      await new Promise((resolve) => window.setTimeout(resolve, backoff));
    }
  }
  throw lastErr;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function cacheRequestKey(mediaId: string): string {
  return `/__persistent_media__/${encodeURIComponent(mediaId)}`;
}

async function readBlobFromBrowserCache(mediaId: string): Promise<Blob | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    const cache = await window.caches.open(MEDIA_CACHE_NAME);
    const match = await cache.match(cacheRequestKey(mediaId));
    if (!match) return null;
    const blob = await match.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

async function writeBlobToBrowserCache(mediaId: string, blob: Blob, mimeType: string): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const cache = await window.caches.open(MEDIA_CACHE_NAME);
    const response = new Response(blob, {
      headers: {
        'Content-Type': mimeType || blob.type || 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
    await cache.put(cacheRequestKey(mediaId), response);
  } catch {
    // Non-fatal in private browsing or quota-constrained contexts
  }
}

export async function saveBlobToFirestoreMedia(params: {
  user: User;
  blob: Blob;
  mimeType?: string;
  onProgress?: (percent: number) => void;
}): Promise<string> {
  const { user, blob, mimeType: explicitMime, onProgress } = params;
  if (blob.size <= 0) {
    throw new Error('Cannot store an empty media file.');
  }
  if (blob.size > MAX_PERSISTENT_MEDIA_BYTES) {
    throw new Error('Media file exceeds the 24 MB persistent storage limit.');
  }

  const mimeType = normalizeMimeType(explicitMime || blob.type, 'image/jpeg');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mediaId = generateMediaId();
  const uri = `${MEDIA_URI_PREFIX}${mediaId}`;

  if (bytes.length <= INLINE_THRESHOLD_BYTES) {
    const inlineData = uint8ArrayToBase64(bytes);
    await retryTransientFirestore(() =>
      setDoc(doc(db, 'mediaBlobs', mediaId), {
        albumId: ALBUM_ID,
        uploaderUid: user.uid,
        mimeType,
        byteSize: bytes.length,
        chunkCount: 0,
        inlineData,
        createdAt: serverTimestamp(),
      })
    );
    onProgress?.(100);
  } else {
    const chunkCount = Math.ceil(bytes.length / CHUNK_SIZE_BYTES);
    await retryTransientFirestore(() =>
      setDoc(doc(db, 'mediaBlobs', mediaId), {
        albumId: ALBUM_ID,
        uploaderUid: user.uid,
        mimeType,
        byteSize: bytes.length,
        chunkCount,
        inlineData: '',
        createdAt: serverTimestamp(),
      })
    );

    const BATCH_SIZE = 4;
    for (let startIdx = 0; startIdx < chunkCount; startIdx += BATCH_SIZE) {
      const endIdx = Math.min(chunkCount, startIdx + BATCH_SIZE);
      await retryTransientFirestore(async () => {
        const batch = writeBatch(db);
        for (let idx = startIdx; idx < endIdx; idx += 1) {
          const sliceStart = idx * CHUNK_SIZE_BYTES;
          const sliceEnd = Math.min(bytes.length, sliceStart + CHUNK_SIZE_BYTES);
          const b64Chunk = uint8ArrayToBase64(bytes.subarray(sliceStart, sliceEnd));
          batch.set(doc(db, 'mediaBlobs', mediaId, 'chunks', `c_${idx}`), {
            mediaId,
            uploaderUid: user.uid,
            index: idx,
            data: b64Chunk,
            createdAt: serverTimestamp(),
          });
        }
        await batch.commit();
      });
      onProgress?.(Math.min(100, Math.round((endIdx / chunkCount) * 100)));
    }
  }

  const normalizedBlob = blob.type === mimeType ? blob : new Blob([bytes], { type: mimeType });
  const objectUrl = URL.createObjectURL(normalizedBlob);
  objectUrlCache.set(uri, objectUrl);
  void writeBlobToBrowserCache(mediaId, normalizedBlob, mimeType);
  return uri;
}

export async function resolveMediaBlob(url: string): Promise<Blob> {
  if (!url) {
    throw new Error('Missing media URL.');
  }

  if (!isPersistentMediaUri(url)) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Media file not found.');
    }
    return await response.blob();
  }

  const mediaId = extractMediaBlobId(url);
  if (!mediaId) {
    throw new Error('Invalid media identifier.');
  }

  const cachedBlob = await readBlobFromBrowserCache(mediaId);
  if (cachedBlob) {
    return cachedBlob;
  }

  const manifestSnap = await retryTransientFirestore(() =>
    getDoc(doc(db, 'mediaBlobs', mediaId))
  );
  if (!manifestSnap.exists()) {
    throw new Error('Media file not found.');
  }

  const d = manifestSnap.data();
  const mimeType = normalizeMimeType(String(d.mimeType || 'image/jpeg'), 'image/jpeg');
  const chunkCount = typeof d.chunkCount === 'number' ? d.chunkCount : 0;
  const inlineData = typeof d.inlineData === 'string' ? d.inlineData : '';

  let blob: Blob;
  if (chunkCount === 0 && inlineData) {
    const decoded = base64ToUint8Array(inlineData);
    blob = new Blob([decoded], { type: mimeType });
  } else {
    const chunksSnap = await retryTransientFirestore(() =>
      getDocs(query(collection(db, 'mediaBlobs', mediaId, 'chunks'), orderBy('index', 'asc')))
    );
    const parts: BlobPart[] = [];
    chunksSnap.docs.forEach((docSnap) => {
      const chunkStr = docSnap.data()?.data;
      if (typeof chunkStr === 'string' && chunkStr) {
        parts.push(base64ToUint8Array(chunkStr));
      }
    });
    if (parts.length === 0 || (chunkCount > 0 && parts.length < chunkCount)) {
      throw new Error('Media chunks could not be loaded.');
    }
    blob = new Blob(parts, { type: mimeType });
  }

  if (blob.size > 0) {
    void writeBlobToBrowserCache(mediaId, blob, mimeType);
  }
  return blob;
}

export async function resolveMediaObjectUrl(url?: string | null): Promise<string> {
  if (!url) return '';
  if (!isPersistentMediaUri(url)) return url;

  const cached = objectUrlCache.get(url);
  if (cached) return cached;

  const pending = pendingUrlCache.get(url);
  if (pending) return pending;

  const promise = resolveMediaBlob(url)
    .then((blob) => {
      const objectUrl = URL.createObjectURL(blob);
      objectUrlCache.set(url, objectUrl);
      pendingUrlCache.delete(url);
      return objectUrl;
    })
    .catch((err) => {
      pendingUrlCache.delete(url);
      throw err;
    });

  pendingUrlCache.set(url, promise);
  return promise;
}

export async function deletePersistentMedia(url?: string | null): Promise<void> {
  if (!url || !isPersistentMediaUri(url)) return;
  const mediaId = extractMediaBlobId(url);
  if (!mediaId) return;

  objectUrlCache.delete(url);
  pendingUrlCache.delete(url);

  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(MEDIA_CACHE_NAME);
      await cache.delete(cacheRequestKey(mediaId));
    } catch {
      // Non-fatal
    }
  }

  try {
    const chunksSnap = await getDocs(collection(db, 'mediaBlobs', mediaId, 'chunks'));
    for (let i = 0; i < chunksSnap.docs.length; i += 20) {
      const batch = writeBatch(db);
      chunksSnap.docs.slice(i, i + 20).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await deleteDoc(doc(db, 'mediaBlobs', mediaId));
  } catch {
    // Non-fatal cleanup
  }
}
