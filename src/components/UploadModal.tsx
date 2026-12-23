import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Camera,
  Check,
  Crop,
  Eye,
  Film,
  KeyRound,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  type CaptionAssistantTone,
  formatFriendlyError,
  isHeicImageFile,
  normalizePhotoFileForBrowser,
  sha256Hex,
  suggestPhotoCaption,
  uploadPhotoToAlbum,
  uploadVideoToAlbum,
  verifyServerPasscode,
} from '../services/albumService';
import {
  CHAPTER_LABEL_MAP,
  CHAPTER_OPTIONS,
  FIELD_LIMITS,
  type FocalPosition,
  type WeddingChapter,
} from '../types/album';
import {
  closeDecodedSource,
  computeCropRect,
  CROP_ASPECT_PRESETS,
  type DecodedImageSource,
  decodeImageSource,
  DEFAULT_PHOTO_CROP,
  drawFilteredSourceToCanvas,
  getOrientedDimensions,
  getOrientedSource,
  getSourceDimensions,
  isPhotoCropped,
  normalizeRotation,
  PHOTO_FILTER_PRESETS,
  type CropAspectPreset,
  type PhotoCropState,
  type PhotoFilterId,
  type PhotoRotationDeg,
} from '../utils/photoFilters';

interface UploadModalProps {
  open: boolean;
  user: User | null;
  initialMode?: 'photo' | 'video';
  initialFilter?: PhotoFilterId;
  albumTitle?: string;
  albumSubtitle?: string;
  passcodeRequired: boolean;
  passcodeSha256: string;
  passcodeUnlocked: boolean;
  serverPasscodeConfigured?: boolean;
  onUnlockPasscode: (token?: string) => void;
  onClose: () => void;
  onUploaded: (photoId: string) => void;
}

interface QueuedPhoto {
  id: string;
  kind: 'photo';
  file: File;
  originalUrl: string;
  previewUrl: string;
  filterId: PhotoFilterId;
  filterIntensity: number;
  crop: PhotoCropState;
  focalPosition: FocalPosition;
  upscaleQuality: boolean;
  stageLabel?: string;
  caption: string;
  suggestedCaptions?: string[];
  aiTone?: CaptionAssistantTone;
  tagsText: string;
  aiHint?: string;
  chapter: WeddingChapter;
  status: 'ready' | 'uploading' | 'done' | 'error';
  errorMsg?: string;
}

interface QueuedVideo {
  id: string;
  kind: 'video';
  file: File;
  previewUrl: string;
  coverTimeSeconds: number;
  durationSeconds: number;
  thumbnailDataUrl: string;
  focalPosition: FocalPosition;
  upscaleQuality: boolean;
  stageLabel?: string;
  progressPct?: number;
  caption: string;
  tagsText: string;
  chapter: WeddingChapter;
  status: 'ready' | 'uploading' | 'done' | 'error';
  errorMsg?: string;
}

type QueuedItem = QueuedPhoto | QueuedVideo;

const MAX_PHOTO_BATCH = 20;
const MAX_VIDEO_BATCH = 20;

function formatVideoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

async function renderCanvasPreview(
  file: File,
  filterId: PhotoFilterId,
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  filterIntensity = 1
): Promise<string> {
  if ((filterId === 'original' || filterIntensity <= 0.01) && !isPhotoCropped(crop)) {
    return '';
  }
  const sourceImage = await decodeImageSource(file);
  try {
    const srcDims = getSourceDimensions(sourceImage);
    const oriented = getOrientedDimensions(srcDims.width, srcDims.height, crop.rotation || 0);
    const { sw, sh } = computeCropRect(oriented.width, oriented.height, crop);
    const maxDim = 280;
    let width = Math.round(sw);
    let height = Math.round(sh);
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return '';
    }
    const source = getOrientedSource(sourceImage, crop.rotation || 0);
    drawFilteredSourceToCanvas(source, canvas, ctx, filterId, crop, filterIntensity);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    closeDecodedSource(sourceImage);
  }
}

export function UploadModal({
  open,
  user,
  initialMode = 'photo',
  initialFilter = 'original',
  albumTitle,
  albumSubtitle,
  passcodeRequired,
  passcodeSha256,
  passcodeUnlocked,
  serverPasscodeConfigured = false,
  onUnlockPasscode,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const [uploadMode, setUploadMode] = useState<'photo' | 'video'>(initialMode);
  const [queue, setQueue] = useState<QueuedItem[]>([]);
  const [activePhotoEditorId, setActivePhotoEditorId] = useState<string | null>(null);
  const [activeVideoEditorId, setActiveVideoEditorId] = useState<string | null>(null);
  const [defaultChapter, setDefaultChapter] = useState<WeddingChapter>('ceremony');
  const [defaultFilter, setDefaultFilter] = useState<PhotoFilterId>('original');
  const [defaultFilterIntensity, setDefaultFilterIntensity] = useState(1);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [suggestingIds, setSuggestingIds] = useState<Record<string, boolean>>({});
  const [autoCaptionEnabled, setAutoCaptionEnabled] = useState(true);
  const [captionTone, setCaptionTone] = useState<CaptionAssistantTone>('witty');
  const [batchCaptioning, setBatchCaptioning] = useState(false);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [checkingPasscode, setCheckingPasscode] = useState(false);
  const [passcodeError, setPasscodeError] = useState('');

  const inputRef = useRef<HTMLInputElement | null>(null);
  const studioCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const coverVideoRef = useRef<HTMLVideoElement | null>(null);
  const queueRef = useRef<QueuedItem[]>([]);
  const autoCaptionSessionRef = useRef(0);
  const bitmapCacheRef = useRef<Record<string, DecodedImageSource>>({});
  const orientedCacheRef = useRef<
    Record<string, { rotation: PhotoRotationDeg; source: DecodedImageSource | HTMLCanvasElement }>
  >({});
  const thumbnailTimerRef = useRef<number | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    photoId: string;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    scaleX: number;
    scaleY: number;
    maxOffsetX: number;
    maxOffsetY: number;
  } | null>(null);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    if (open) {
      setUploadMode(initialMode);
      setDefaultFilter(initialFilter);
      setDefaultFilterIntensity(1);
    }
  }, [open, initialMode, initialFilter]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  useEffect(() => {
    return () => {
      queueRef.current.forEach((item) => {
        URL.revokeObjectURL(item.kind === 'photo' ? item.originalUrl : item.previewUrl);
      });
      Object.values(bitmapCacheRef.current).forEach((bmp) => closeDecodedSource(bmp));
      bitmapCacheRef.current = {};
      orientedCacheRef.current = {};
      if (thumbnailTimerRef.current !== null) {
        window.clearTimeout(thumbnailTimerRef.current);
      }
    };
  }, []);

  const visibleQueue = queue.filter((item) => item.kind === uploadMode);
  const maxForMode = uploadMode === 'photo' ? MAX_PHOTO_BATCH : MAX_VIDEO_BATCH;

  const activePhotoItem =
    visibleQueue.find(
      (i): i is QueuedPhoto => i.kind === 'photo' && i.id === activePhotoEditorId
    ) ||
    visibleQueue.find((i): i is QueuedPhoto => i.kind === 'photo') ||
    null;

  const activeVideoItem =
    visibleQueue.find(
      (i): i is QueuedVideo => i.kind === 'video' && i.id === activeVideoEditorId
    ) ||
    visibleQueue.find((i): i is QueuedVideo => i.kind === 'video') ||
    null;

  // Render live interactive crop, rotation & filter canvas for activePhotoItem
  useEffect(() => {
    if (!open || uploadMode !== 'photo' || !activePhotoItem) return;
    let cancelled = false;

    const drawStudio = async () => {
      // Keep only the active photo bitmap in GPU memory so 20-item batches stay light
      for (const cachedId of Object.keys(bitmapCacheRef.current)) {
        if (cachedId !== activePhotoItem.id) {
          closeDecodedSource(bitmapCacheRef.current[cachedId]);
          delete bitmapCacheRef.current[cachedId];
          delete orientedCacheRef.current[cachedId];
        }
      }

      let bitmap = bitmapCacheRef.current[activePhotoItem.id];
      if (!bitmap) {
        try {
          bitmap = await decodeImageSource(activePhotoItem.file);
          if (cancelled) {
            closeDecodedSource(bitmap);
            return;
          }
          bitmapCacheRef.current[activePhotoItem.id] = bitmap;
        } catch {
          return;
        }
      }

      const rotation = activePhotoItem.crop.rotation || 0;
      const cachedOriented = orientedCacheRef.current[activePhotoItem.id];
      const orientedSource =
        cachedOriented && cachedOriented.rotation === rotation
          ? cachedOriented.source
          : getOrientedSource(bitmap, rotation);
      orientedCacheRef.current[activePhotoItem.id] = {
        rotation,
        source: orientedSource,
      };

      const canvas = studioCanvasRef.current;
      if (!canvas || cancelled) return;

      const orientedDims = getSourceDimensions(orientedSource);
      const { targetRatio } = computeCropRect(
        orientedDims.width,
        orientedDims.height,
        activePhotoItem.crop
      );

      const maxBoxW = 460;
      const maxBoxH = 240;
      let drawW = maxBoxW;
      let drawH = drawW / targetRatio;
      if (drawH > maxBoxH) {
        drawH = maxBoxH;
        drawW = drawH * targetRatio;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(drawW * dpr));
      canvas.height = Math.max(1, Math.round(drawH * dpr));

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      drawFilteredSourceToCanvas(
        orientedSource,
        canvas,
        ctx,
        comparingOriginal ? 'original' : activePhotoItem.filterId,
        activePhotoItem.crop,
        comparingOriginal ? 1 : activePhotoItem.filterIntensity
      );

      // Subtle rule-of-thirds composition guide overlay
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      const w = canvas.width;
      const h = canvas.height;
      for (const frac of [1 / 3, 2 / 3]) {
        const x = Math.round(w * frac) + 0.5;
        const y = Math.round(h * frac) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.restore();
    };

    void drawStudio();
    return () => {
      cancelled = true;
    };
  }, [
    open,
    uploadMode,
    activePhotoItem?.id,
    activePhotoItem?.file,
    activePhotoItem?.filterId,
    activePhotoItem?.filterIntensity,
    activePhotoItem?.crop,
    comparingOriginal,
  ]);

  if (!open) return null;

  const isLocked = passcodeRequired && !passcodeUnlocked;

  const handleAddFiles = async (files: FileList | File[]) => {
    if (submitting) return;
    const incoming = Array.from(files);
    setError('');

    if (uploadMode === 'photo') {
      const valid = incoming.filter(
        (f) =>
          [
            'image/jpeg',
            'image/jpg',
            'image/png',
            'image/webp',
            'image/heic',
            'image/heif',
            'image/x-heic',
            'image/x-heif',
            'image/heic-sequence',
            'image/heif-sequence',
          ].includes((f.type || '').toLowerCase()) ||
          /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name)
      );
      if (valid.length === 0) {
        setError('Please choose JPEG, PNG, WebP, or iPhone HEIC photographs.');
        return;
      }

      const existingCount = queue.filter((i) => i.kind === 'photo').length;
      const remainingSlots = Math.max(0, MAX_PHOTO_BATCH - existingCount);
      const sliced = valid.slice(0, remainingSlots);
      if (valid.length > remainingSlots) {
        setError(`Up to ${MAX_PHOTO_BATCH} photographs can be queued per batch.`);
      }

      const nextItems: QueuedPhoto[] = [];
      let heicErrors = 0;
      for (let idx = 0; idx < sliced.length; idx += 1) {
        let file = sliced[idx];
        if (isHeicImageFile(file)) {
          let converted = false;
          if (user) {
            try {
              file = await normalizePhotoFileForBrowser(file, user);
              converted = true;
            } catch {
              converted = false;
            }
          }
          if (!converted) {
            // Safari on iOS/macOS can decode HEIC natively via createImageBitmap/<img>
            try {
              const decoded = await decodeImageSource(file);
              try {
                const dims = getSourceDimensions(decoded);
                const maxEdge = 2400;
                const scale =
                  Math.max(dims.width, dims.height) > maxEdge
                    ? maxEdge / Math.max(dims.width, dims.height)
                    : 1;
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(dims.width * scale));
                canvas.height = Math.max(1, Math.round(dims.height * scale));
                const ctx = canvas.getContext('2d');
                if (!ctx) throw new Error('Canvas unavailable');
                ctx.drawImage(decoded, 0, 0, canvas.width, canvas.height);
                const jpegBlob = await new Promise<Blob | null>((resolve) =>
                  canvas.toBlob(resolve, 'image/jpeg', 0.92)
                );
                if (!jpegBlob || jpegBlob.size === 0) throw new Error('Empty JPEG');
                const baseName = file.name.replace(/\.(heic|heif)$/i, '') || 'photo';
                file = new File([jpegBlob], `${baseName}.jpg`, {
                  type: 'image/jpeg',
                  lastModified: file.lastModified || Date.now(),
                });
                converted = true;
              } finally {
                closeDecodedSource(decoded);
              }
            } catch {
              converted = false;
            }
          }
          if (!converted) {
            heicErrors += 1;
            continue;
          }
        }
        const originalUrl = URL.createObjectURL(file);
        const filtered =
          defaultFilter === 'original'
            ? ''
            : await renderCanvasPreview(
                file,
                defaultFilter,
                DEFAULT_PHOTO_CROP,
                defaultFilterIntensity
              ).catch(() => '');
        nextItems.push({
          id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'photo',
          file,
          originalUrl,
          previewUrl: filtered || originalUrl,
          filterId: defaultFilter,
          filterIntensity: defaultFilterIntensity,
          crop: { ...DEFAULT_PHOTO_CROP },
          focalPosition: 'top',
          upscaleQuality: false,
          caption: '',
          tagsText: '',
          chapter: defaultChapter,
          status: 'ready',
        });
      }

      if (heicErrors > 0) {
        setError(
          `${heicErrors} HEIC photograph(s) could not be converted. Other selected images were queued.`
        );
      }

      setQueue((prev) => [...prev, ...nextItems]);
      if (nextItems.length > 0) {
        setActivePhotoEditorId((curr) => curr || nextItems[0].id);
        if (autoCaptionEnabled && user) {
          void runAutoCaptionBatch(nextItems, captionTone, false);
        }
      }
      return;
    }

    // Video mode — accept all sizes without skipping (uploads via 2 MB resilient chunks)
    const validVideos = incoming.filter(
      (f) =>
        ['video/mp4', 'video/webm', 'video/quicktime'].includes((f.type || '').toLowerCase()) ||
        /\.(mp4|m4v|webm|mov)$/i.test(f.name)
    );
    if (validVideos.length === 0) {
      setError('Please choose MP4, WebM, or MOV video files.');
      return;
    }

    const existingVideoCount = queue.filter((i) => i.kind === 'video').length;
    const remainingVideoSlots = Math.max(0, MAX_VIDEO_BATCH - existingVideoCount);
    const slicedVideos = validVideos.slice(0, remainingVideoSlots);
    if (validVideos.length > remainingVideoSlots) {
      setError(`Up to ${MAX_VIDEO_BATCH} video clips can be queued per batch.`);
    }

    const nextVideos: QueuedVideo[] = slicedVideos.map((file, idx) => ({
      id: `vid_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
      kind: 'video',
      file,
      previewUrl: URL.createObjectURL(file),
      coverTimeSeconds: 0,
      durationSeconds: 0,
      thumbnailDataUrl: '',
      focalPosition: 'top',
      upscaleQuality: false,
      caption: '',
      tagsText: '',
      chapter: defaultChapter,
      status: 'ready',
    }));

    setQueue((prev) => [...prev, ...nextVideos]);
    if (nextVideos.length > 0) {
      setActiveVideoEditorId((curr) => curr || nextVideos[0].id);
    }
  };

  const removeQueueItem = (id: string) => {
    const cachedBmp = bitmapCacheRef.current[id];
    if (cachedBmp) {
      closeDecodedSource(cachedBmp);
      delete bitmapCacheRef.current[id];
    }
    delete orientedCacheRef.current[id];
    setQueue((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) {
        URL.revokeObjectURL(
          target.kind === 'photo' ? target.originalUrl : target.previewUrl
        );
      }
      return prev.filter((i) => i.id !== id);
    });
    if (activePhotoEditorId === id) {
      setActivePhotoEditorId(null);
    }
    if (activeVideoEditorId === id) {
      setActiveVideoEditorId(null);
    }
  };

  const updateQueueItem = (id: string, patch: Partial<QueuedItem>) => {
    setQueue((prev) =>
      prev.map((i) => (i.id === id ? ({ ...i, ...patch } as QueuedItem) : i))
    );
  };

  const scheduleThumbnailRefresh = (
    photoId: string,
    file: File,
    filterId: PhotoFilterId,
    crop: PhotoCropState,
    originalUrl: string,
    filterIntensity = 1
  ) => {
    if (thumbnailTimerRef.current !== null) {
      window.clearTimeout(thumbnailTimerRef.current);
    }
    thumbnailTimerRef.current = window.setTimeout(() => {
      void renderCanvasPreview(file, filterId, crop, filterIntensity)
        .then((previewDataUrl) => {
          updateQueueItem(photoId, { previewUrl: previewDataUrl || originalUrl });
        })
        .catch(() => {
          updateQueueItem(photoId, { previewUrl: originalUrl });
        });
    }, 100);
  };

  const handleSelectPhotoFilter = async (photoId: string, filterId: PhotoFilterId) => {
    const target = queue.find(
      (i): i is QueuedPhoto => i.kind === 'photo' && i.id === photoId
    );
    if (!target || submitting || target.status === 'done') return;

    const nextIntensity =
      filterId === 'original'
        ? 1
        : target.filterId === 'original' || target.filterIntensity <= 0.05
          ? 1
          : target.filterIntensity;

    const previewDataUrl =
      (await renderCanvasPreview(
        target.file,
        filterId,
        target.crop,
        nextIntensity
      ).catch(() => '')) || target.originalUrl;

    updateQueueItem(photoId, {
      filterId,
      filterIntensity: nextIntensity,
      previewUrl: previewDataUrl,
    });
  };

  const handleFilterIntensityChange = (photo: QueuedPhoto, nextIntensity: number) => {
    if (submitting || photo.status === 'done') return;
    const clamped = Math.min(1, Math.max(0, nextIntensity));
    updateQueueItem(photo.id, { filterIntensity: clamped });
    scheduleThumbnailRefresh(
      photo.id,
      photo.file,
      photo.filterId,
      photo.crop,
      photo.originalUrl,
      clamped
    );
  };

  const handleUpdateCrop = (
    photo: QueuedPhoto,
    nextCropPatch: Partial<PhotoCropState>,
    refreshThumbnailNow = false
  ) => {
    if (submitting || photo.status === 'done') return;
    const nextCrop: PhotoCropState = {
      ...photo.crop,
      ...nextCropPatch,
    };
    updateQueueItem(photo.id, { crop: nextCrop });
    if (refreshThumbnailNow) {
      scheduleThumbnailRefresh(
        photo.id,
        photo.file,
        photo.filterId,
        nextCrop,
        photo.originalUrl,
        photo.filterIntensity
      );
    }
  };

  const handleRotatePhoto = (photo: QueuedPhoto, deltaDeg: -90 | 90) => {
    if (submitting || photo.status === 'done') return;
    const nextRotation = normalizeRotation((photo.crop.rotation || 0) + deltaDeg);
    handleUpdateCrop(
      photo,
      { rotation: nextRotation, panX: 0, panY: 0 },
      true
    );
  };

  const captureVideoCoverFrame = (videoEl: HTMLVideoElement, videoId: string) => {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return;
    const maxDim = 960;
    let w = videoEl.videoWidth;
    let h = videoEl.videoHeight;
    if (w > maxDim || h > maxDim) {
      if (w >= h) {
        h = Math.round((h * maxDim) / w);
        w = maxDim;
      } else {
        w = Math.round((w * maxDim) / h);
        h = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    updateQueueItem(videoId, {
      thumbnailDataUrl: dataUrl,
      coverTimeSeconds: videoEl.currentTime || 0,
    });
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activePhotoItem || submitting || activePhotoItem.status === 'done') return;
    const bitmap = bitmapCacheRef.current[activePhotoItem.id];
    if (!bitmap) return;
    const canvas = studioCanvasRef.current;
    if (!canvas) return;
    const canvasRect = canvas.getBoundingClientRect();
    if (canvasRect.width <= 0 || canvasRect.height <= 0) return;

    const bitmapDims = getSourceDimensions(bitmap);
    const oriented = getOrientedDimensions(
      bitmapDims.width,
      bitmapDims.height,
      activePhotoItem.crop.rotation || 0
    );
    const rect = computeCropRect(oriented.width, oriented.height, activePhotoItem.crop);
    if (rect.maxOffsetX <= 0.5 && rect.maxOffsetY <= 0.5) return;

    canvas.setPointerCapture(e.pointerId);
    setIsPanning(true);
    panDragRef.current = {
      pointerId: e.pointerId,
      photoId: activePhotoItem.id,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: activePhotoItem.crop.panX,
      startPanY: activePhotoItem.crop.panY,
      scaleX: canvasRect.width / rect.sw,
      scaleY: canvasRect.height / rect.sh,
      maxOffsetX: rect.maxOffsetX,
      maxOffsetY: rect.maxOffsetY,
    };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !activePhotoItem) return;
    if (activePhotoItem.id !== drag.photoId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const nextPanX =
      drag.maxOffsetX > 0.5
        ? Math.min(1, Math.max(-1, drag.startPanX - dx / (drag.scaleX * drag.maxOffsetX)))
        : drag.startPanX;
    const nextPanY =
      drag.maxOffsetY > 0.5
        ? Math.min(1, Math.max(-1, drag.startPanY - dy / (drag.scaleY * drag.maxOffsetY)))
        : drag.startPanY;

    handleUpdateCrop(activePhotoItem, { panX: nextPanX, panY: nextPanY }, false);
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    panDragRef.current = null;
    setIsPanning(false);

    if (activePhotoItem && activePhotoItem.id === drag.photoId) {
      scheduleThumbnailRefresh(
        activePhotoItem.id,
        activePhotoItem.file,
        activePhotoItem.filterId,
        activePhotoItem.crop,
        activePhotoItem.originalUrl,
        activePhotoItem.filterIntensity
      );
    }
  };

  const applyFilterToAllPhotos = async (
    filterId: PhotoFilterId,
    filterIntensity = 1
  ) => {
    setDefaultFilter(filterId);
    setDefaultFilterIntensity(filterIntensity);
    const photoTargets = queue.filter(
      (i): i is QueuedPhoto => i.kind === 'photo' && i.status === 'ready'
    );
    for (const item of photoTargets) {
      const previewDataUrl =
        (await renderCanvasPreview(
          item.file,
          filterId,
          item.crop,
          filterIntensity
        ).catch(() => '')) || item.originalUrl;
      updateQueueItem(item.id, {
        filterId,
        filterIntensity,
        previewUrl: previewDataUrl,
      });
    }
  };

  const applyChapterToAll = (chapter: WeddingChapter) => {
    setDefaultChapter(chapter);
    setQueue((prev) =>
      prev.map((i) => (i.status === 'ready' ? { ...i, chapter } : i))
    );
  };

  const applySuggestionToQueuedPhoto = (
    itemId: string,
    suggestion: Awaited<ReturnType<typeof suggestPhotoCaption>>,
    overwriteTypedCaption: boolean
  ) => {
    setQueue((prev) =>
      prev.map((q) => {
        if (q.kind !== 'photo' || q.id !== itemId || q.status !== 'ready') return q;
        const shouldSetCaption = overwriteTypedCaption || !q.caption.trim();
        const shouldFillTags = !q.tagsText.trim() && suggestion.tags.length > 0;
        const chapterLabel = CHAPTER_LABEL_MAP[suggestion.chapter];
        const toneLabel =
          suggestion.tone === 'romantic'
            ? 'Romantic'
            : suggestion.tone === 'candid'
              ? 'Candid'
              : 'Witty';
        return {
          ...q,
          ...(shouldSetCaption ? { caption: suggestion.caption } : {}),
          suggestedCaptions: suggestion.captions,
          aiTone: suggestion.tone,
          chapter: suggestion.chapter,
          ...(shouldFillTags ? { tagsText: suggestion.tags.join(', ') } : {}),
          aiHint: `${toneLabel} AI · ${suggestion.captions.length} ideas · Matched “${chapterLabel}”${
            shouldFillTags ? ` & ${suggestion.tags.length} scene keywords` : ''
          }`,
        };
      })
    );
  };

  const handleSuggestCaption = async (
    item: QueuedPhoto,
    toneOverride?: CaptionAssistantTone
  ) => {
    if (!user || submitting || item.status === 'done' || suggestingIds[item.id]) return;
    const sessionId = autoCaptionSessionRef.current;
    const targetTone = toneOverride || captionTone;
    setSuggestingIds((prev) => ({ ...prev, [item.id]: true }));
    updateQueueItem(item.id, { errorMsg: undefined, aiHint: undefined });
    setError('');
    try {
      const suggestion = await suggestPhotoCaption({
        user,
        file: item.file,
        filterId: item.filterId,
        filterIntensity: item.filterIntensity,
        crop: item.crop,
        chapter: item.chapter,
        albumTitle,
        albumSubtitle,
        tone: targetTone,
      });
      if (autoCaptionSessionRef.current !== sessionId) return;
      applySuggestionToQueuedPhoto(item.id, suggestion, true);
    } catch (err) {
      if (autoCaptionSessionRef.current !== sessionId) return;
      updateQueueItem(item.id, {
        errorMsg:
          err instanceof Error ? err.message : 'Unable to suggest captions right now.',
      });
    } finally {
      if (autoCaptionSessionRef.current === sessionId) {
        setSuggestingIds((prev) => ({ ...prev, [item.id]: false }));
      }
    }
  };

  const runAutoCaptionBatch = async (
    targets: QueuedPhoto[],
    targetTone: CaptionAssistantTone,
    overwriteExisting: boolean
  ) => {
    if (!user || targets.length === 0) return;
    const sessionId = autoCaptionSessionRef.current;
    setBatchCaptioning(true);

    let nextIdx = 0;
    const concurrency = Math.min(2, targets.length);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (nextIdx < targets.length) {
          if (autoCaptionSessionRef.current !== sessionId) return;
          const item = targets[nextIdx];
          nextIdx += 1;

          const latest = queueRef.current.find(
            (q): q is QueuedPhoto => q.kind === 'photo' && q.id === item.id
          );
          if (!latest || latest.status !== 'ready') continue;
          if (!overwriteExisting && latest.caption.trim()) continue;

          setSuggestingIds((prev) => ({ ...prev, [item.id]: true }));
          try {
            const suggestion = await suggestPhotoCaption({
              user,
              file: latest.file,
              filterId: latest.filterId,
              filterIntensity: latest.filterIntensity,
              crop: latest.crop,
              chapter: latest.chapter,
              albumTitle,
              albumSubtitle,
              tone: targetTone,
            });
            if (autoCaptionSessionRef.current !== sessionId) return;
            applySuggestionToQueuedPhoto(item.id, suggestion, overwriteExisting);
          } catch (err) {
            if (autoCaptionSessionRef.current !== sessionId) return;
            updateQueueItem(item.id, {
              errorMsg:
                err instanceof Error ? err.message : 'Unable to auto-caption this photo.',
            });
          } finally {
            if (autoCaptionSessionRef.current === sessionId) {
              setSuggestingIds((prev) => ({ ...prev, [item.id]: false }));
            }
          }
        }
      })
    );

    if (autoCaptionSessionRef.current === sessionId) {
      setBatchCaptioning(false);
    }
  };

  const resetAndClose = () => {
    autoCaptionSessionRef.current += 1;
    Object.values(bitmapCacheRef.current).forEach((bmp) => closeDecodedSource(bmp));
    bitmapCacheRef.current = {};
    orientedCacheRef.current = {};
    queue.forEach((i) => {
      URL.revokeObjectURL(i.kind === 'photo' ? i.originalUrl : i.previewUrl);
    });
    setQueue([]);
    setBatchProgress(null);
    setBatchCaptioning(false);
    setActivePhotoEditorId(null);
    setActiveVideoEditorId(null);
    setSuggestingIds({});
    setDefaultChapter('ceremony');
    setDefaultFilter('original');
    setDefaultFilterIntensity(1);
    setComparingOriginal(false);
    setError('');
    setPasscodeInput('');
    setPasscodeError('');
    onClose();
  };

  const handleVerifyPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim() || checkingPasscode) return;
    setCheckingPasscode(true);
    setPasscodeError('');
    try {
      if (user && serverPasscodeConfigured) {
        const token = await verifyServerPasscode({
          user,
          passcode: passcodeInput,
        });
        setPasscodeInput('');
        onUnlockPasscode(token);
      } else {
        const hash = await sha256Hex(passcodeInput);
        if (hash && hash === passcodeSha256) {
          setPasscodeInput('');
          onUnlockPasscode();
        } else {
          setPasscodeError('Incorrect reception passcode. Check your table card and try again.');
        }
      }
    } catch (err) {
      setPasscodeError(
        formatFriendlyError(
          err,
          'Incorrect reception passcode. Check your table card and try again.'
        )
      );
    } finally {
      setCheckingPasscode(false);
    }
  };

  const handleSubmitBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const pendingItems = queue.filter((i) => i.status !== 'done');
    if (!user || pendingItems.length === 0 || submitting) return;

    setSubmitting(true);
    setError('');
    let firstUploadedId = '';
    let completedCount = 0;
    let failedCount = 0;
    const totalPending = pendingItems.length;
    setBatchProgress({ done: 0, total: totalPending });

    const uploadSingleItem = async (item: QueuedItem) => {
      updateQueueItem(item.id, {
        status: 'uploading',
        stageLabel: item.kind === 'video' ? 'Preparing clip...' : 'Optimizing photo...',
        progressPct: item.kind === 'video' ? 0 : undefined,
        errorMsg: undefined,
      });
      try {
        const parsedTags = item.tagsText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const uploadedId =
          item.kind === 'photo'
            ? await uploadPhotoToAlbum({
                user,
                file: item.file,
                caption: item.caption,
                chapter: item.chapter,
                filterId: item.filterId,
                filterIntensity: item.filterIntensity,
                crop: item.crop,
                focalPosition: item.focalPosition,
                upscaleQuality: item.upscaleQuality,
                taggedNames: parsedTags,
                onStage: (stageLabel) => {
                  updateQueueItem(item.id, { stageLabel });
                },
              })
            : await uploadVideoToAlbum({
                user,
                file: item.file,
                caption: item.caption,
                chapter: item.chapter,
                thumbnailDataUrl: item.thumbnailDataUrl || undefined,
                focalPosition: item.focalPosition,
                upscaleQuality: item.upscaleQuality,
                taggedNames: parsedTags,
                onProgress: (pct) => {
                  updateQueueItem(item.id, { stageLabel: 'Uploading', progressPct: pct });
                },
                onUpscaleProgress: (pct) => {
                  updateQueueItem(item.id, { stageLabel: 'Upscaling HD/4K', progressPct: pct });
                },
              });
        if (!firstUploadedId) firstUploadedId = uploadedId;
        updateQueueItem(item.id, { status: 'done', stageLabel: undefined });
      } catch (err) {
        failedCount += 1;
        updateQueueItem(item.id, {
          status: 'error',
          stageLabel: undefined,
          errorMsg: formatFriendlyError(err, 'Upload failed.'),
        });
      } finally {
        completedCount += 1;
        setBatchProgress({ done: completedCount, total: totalPending });
      }
    };

    const pendingPhotos = pendingItems.filter((i): i is QueuedPhoto => i.kind === 'photo');
    const pendingVideos = pendingItems.filter((i): i is QueuedVideo => i.kind === 'video');

    // Upload photos in bounded parallel lanes (3 at a time) so 20-photo batches finish rapidly without choking proxies
    if (pendingPhotos.length > 0) {
      let nextIdx = 0;
      const concurrency = Math.min(3, pendingPhotos.length);
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (nextIdx < pendingPhotos.length) {
            const current = pendingPhotos[nextIdx];
            nextIdx += 1;
            await uploadSingleItem(current);
          }
        })
      );
    }

    // Upload videos sequentially with chunked streaming + automatic chunk retries
    for (const videoItem of pendingVideos) {
      await uploadSingleItem(videoItem);
    }

    setSubmitting(false);
    setBatchProgress(null);

    if (failedCount === 0 && firstUploadedId) {
      resetAndClose();
      onUploaded(firstUploadedId);
    } else if (failedCount > 0) {
      setError(
        `${failedCount} item(s) could not finish uploading. Published moments are already saved—click Retry Failed below.`
      );
    }
  };

  const readyTotalCount = queue.filter((i) => i.status !== 'done').length;
  const failedTotalCount = queue.filter((i) => i.status === 'error').length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-6 py-5 border-b border-[#E7E5E0] dark:border-[#27272A]">
          <div>
            <h2
              id="upload-modal-title"
              className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5]"
            >
              Share Captured Moments
            </h2>
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
              Style moments with Vintage, Sepia, Golden Hour &amp; Grayscale filters, or share wedding videos
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            disabled={submitting}
            aria-label="Close upload dialog"
            className="w-10 h-10 flex items-center justify-center rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isLocked ? (
          <form onSubmit={handleVerifyPasscode} className="p-6 space-y-5">
            <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-5 flex items-start gap-3">
              <KeyRound className="w-5 h-5 text-[#1B4332] dark:text-[#74C69D] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                  Reception Passcode Required
                </p>
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed">
                  The hosts enabled an event passcode for guest uploads. Enter the code printed on your wedding table card to unlock uploading.
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="guest-passcode-input"
                className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-2"
              >
                Wedding Passcode
              </label>
              <input
                id="guest-passcode-input"
                type="password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="Enter event passcode..."
                autoFocus
                className="w-full h-11 rounded-xl border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] px-3.5 text-sm text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
              />
            </div>

            {passcodeError && (
              <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-3.5 py-2.5">
                {passcodeError}
              </p>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={resetAndClose}
                className="px-4 py-2.5 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!passcodeInput.trim() || checkingPasscode}
                className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50"
              >
                {checkingPasscode ? 'Verifying...' : 'Unlock Uploads'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSubmitBatch} className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* Photos / Videos Mode Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                className="inline-flex items-center gap-1.5 bg-[#F2EFE9] dark:bg-[#1C1C20] p-1 rounded-xl"
                role="tablist"
                aria-label="Upload media type"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={uploadMode === 'photo'}
                  onClick={() => setUploadMode('photo')}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    uploadMode === 'photo'
                      ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                      : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                  Photos ({queue.filter((i) => i.kind === 'photo').length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={uploadMode === 'video'}
                  onClick={() => setUploadMode('video')}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    uploadMode === 'video'
                      ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                      : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                  }`}
                >
                  <Film className="w-3.5 h-3.5" aria-hidden="true" />
                  Videos ({queue.filter((i) => i.kind === 'video').length})
                </button>
              </div>

              <span className="text-xs text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
                {visibleQueue.length}/{maxForMode} queued
              </span>
            </div>

            {/* File Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                void handleAddFiles(e.dataTransfer.files);
              }}
              onClick={() => !submitting && inputRef.current?.click()}
              className={`border border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors ${
                dragActive
                  ? 'border-[#1B4332] bg-[#1B4332]/5 dark:border-[#74C69D] dark:bg-[#2D6A4F]/15'
                  : 'border-[#D6D3CD] dark:border-[#3F3F46] bg-[#FAF9F6] dark:bg-[#1C1C20] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
              }`}
            >
              <Upload
                className="w-6 h-6 mx-auto mb-2 text-[#1B4332] dark:text-[#74C69D]"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                {uploadMode === 'photo'
                  ? 'Drop wedding photographs here or click to browse'
                  : 'Drop wedding video clips here or click to browse'}
              </p>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-1">
                {uploadMode === 'photo'
                  ? `JPEG, PNG, WebP, or iPhone HEIC · Up to ${MAX_PHOTO_BATCH} photos with Darkroom filters`
                  : `MP4, WebM, or MOV · Up to ${MAX_VIDEO_BATCH} clips (large HD videos supported)`}
              </p>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={
                  uploadMode === 'photo'
                    ? 'image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif'
                    : 'video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov'
                }
                onChange={(e) => {
                  if (e.target.files) void handleAddFiles(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>

            {/* AI Auto-Caption Assistant Toolbar (Photo Mode) */}
            {uploadMode === 'photo' && (
              <div className="bg-[#FAF9F6] dark:bg-[#0B0B0C] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 min-w-0">
                  <span className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Sparkles
                      className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                      aria-hidden="true"
                    />
                    AI Auto-Caption Assistant
                  </span>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoCaptionEnabled}
                    disabled={submitting}
                    onClick={() => setAutoCaptionEnabled((prev) => !prev)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                      autoCaptionEnabled
                        ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/30 border-[#B7D7C4] dark:border-[#2D6A4F] text-[#1B4332] dark:text-[#74C69D]'
                        : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA]'
                    }`}
                  >
                    {autoCaptionEnabled ? 'Auto-Caption On Upload: On' : 'Auto-Caption On Upload: Off'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div
                    className="inline-flex items-center gap-1 bg-[#F2EFE9] dark:bg-[#1C1C20] p-0.5 rounded-lg"
                    role="radiogroup"
                    aria-label="Caption tone"
                  >
                    {(
                      [
                        { id: 'witty', label: 'Witty' },
                        { id: 'romantic', label: 'Romantic' },
                        { id: 'candid', label: 'Candid' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={captionTone === opt.id}
                        disabled={submitting}
                        onClick={() => setCaptionTone(opt.id)}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                          captionTone === opt.id
                            ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                            : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {visibleQueue.some((i) => i.kind === 'photo' && i.status !== 'done') && (
                    <button
                      type="button"
                      disabled={!user || submitting || batchCaptioning}
                      onClick={() => {
                        const readyPhotos = visibleQueue.filter(
                          (i): i is QueuedPhoto => i.kind === 'photo' && i.status !== 'done'
                        );
                        const emptyPhotos = readyPhotos.filter((p) => !p.caption.trim());
                        const targets = emptyPhotos.length > 0 ? emptyPhotos : readyPhotos;
                        void runAutoCaptionBatch(targets, captionTone, emptyPhotos.length === 0);
                      }}
                      className="h-8 px-3 rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white text-[11px] font-medium hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <Sparkles className="w-3 h-3" aria-hidden="true" />
                      {batchCaptioning
                        ? 'Writing Captions...'
                        : visibleQueue.some(
                              (i) => i.kind === 'photo' && i.status !== 'done' && !i.caption.trim()
                            )
                          ? `Auto-Caption Empty (${
                              visibleQueue.filter(
                                (i) =>
                                  i.kind === 'photo' && i.status !== 'done' && !i.caption.trim()
                              ).length
                            })`
                          : `Refresh ${
                              captionTone === 'romantic'
                                ? 'Romantic'
                                : captionTone === 'candid'
                                  ? 'Candid'
                                  : 'Witty'
                            } Ideas`}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Canvas Photo Crop & Filter Studio for Active Photo */}
            {uploadMode === 'photo' && activePhotoItem && (
              <div className="bg-[#FAF9F6] dark:bg-[#0B0B0C] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] inline-flex items-center gap-1.5">
                    <SlidersHorizontal
                      className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                      aria-hidden="true"
                    />
                    Darkroom Filter &amp; Framing Studio
                  </span>
                  <div className="flex flex-wrap items-center gap-3">
                    {activePhotoItem.filterId !== 'original' &&
                      activePhotoItem.filterIntensity > 0.01 && (
                        <button
                          type="button"
                          onPointerDown={() => setComparingOriginal(true)}
                          onPointerUp={() => setComparingOriginal(false)}
                          onPointerLeave={() => setComparingOriginal(false)}
                          onPointerCancel={() => setComparingOriginal(false)}
                          onKeyDown={(e) => {
                            if (e.key === ' ' || e.key === 'Enter') {
                              setComparingOriginal(true);
                            }
                          }}
                          onKeyUp={() => setComparingOriginal(false)}
                          onBlur={() => setComparingOriginal(false)}
                          aria-pressed={comparingOriginal}
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md border inline-flex items-center gap-1 whitespace-nowrap select-none transition-colors ${
                            comparingOriginal
                              ? 'bg-[#18181B] dark:bg-[#F4F4F5] border-[#18181B] dark:border-[#F4F4F5] text-white dark:text-[#18181B]'
                              : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
                          }`}
                        >
                          <Eye className="w-3 h-3 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                          {comparingOriginal ? 'Showing Original' : 'Hold to Compare'}
                        </button>
                      )}
                    {isPhotoCropped(activePhotoItem.crop) && (
                      <button
                        type="button"
                        disabled={submitting || activePhotoItem.status === 'done'}
                        onClick={() =>
                          handleUpdateCrop(activePhotoItem, { ...DEFAULT_PHOTO_CROP }, true)
                        }
                        className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        Reset Frame
                      </button>
                    )}
                    {visibleQueue.length > 1 && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() =>
                          void applyFilterToAllPhotos(
                            activePhotoItem.filterId,
                            activePhotoItem.filterIntensity
                          )
                        }
                        className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:underline whitespace-nowrap"
                      >
                        Apply “
                        {
                          PHOTO_FILTER_PRESETS.find((p) => p.id === activePhotoItem.filterId)
                            ?.label
                        }
                        {activePhotoItem.filterId !== 'original' &&
                        Math.round(activePhotoItem.filterIntensity * 100) < 100
                          ? ` ${Math.round(activePhotoItem.filterIntensity * 100)}%`
                          : ''}
                        ” to all photos
                      </button>
                    )}
                  </div>
                </div>

                <div className="rounded-xl overflow-hidden bg-[#18181B] border border-[#E7E5E0] dark:border-[#27272A] h-64 sm:h-72 p-3 flex flex-col items-center justify-center gap-2 select-none">
                  <canvas
                    ref={studioCanvasRef}
                    onPointerDown={handleCanvasPointerDown}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerUp={handleCanvasPointerUp}
                    onPointerCancel={handleCanvasPointerUp}
                    aria-label="Interactive photo crop preview — drag to frame"
                    className={`max-w-full max-h-[228px] w-auto h-auto rounded-lg shadow-lg touch-none ${
                      isPanning ? 'cursor-grabbing' : 'cursor-grab'
                    }`}
                  />
                  <span className="text-[11px] text-white/70 tabular-nums">
                    {comparingOriginal
                      ? 'Showing unfiltered original'
                      : isPhotoCropped(activePhotoItem.crop)
                        ? `Drag inside frame to reposition · ${activePhotoItem.crop.zoom.toFixed(2)}× zoom`
                        : 'Choose a filter below or zoom in to drag & frame'}
                  </span>
                </div>

                {/* Aspect Ratio, 90-Degree Rotation & Zoom Framing Row */}
                <div className="flex flex-col gap-3 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] inline-flex items-center gap-1 mr-1">
                        <Crop className="w-3 h-3 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                        Frame
                      </span>
                      {CROP_ASPECT_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={submitting || activePhotoItem.status === 'done'}
                          onClick={() =>
                            handleUpdateCrop(
                              activePhotoItem,
                              {
                                aspect: preset.id as CropAspectPreset,
                                panX: 0,
                                panY: 0,
                              },
                              true
                            )
                          }
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                            activePhotoItem.crop.aspect === preset.id
                              ? 'bg-[#18181B] dark:bg-[#F4F4F5] border-[#18181B] dark:border-[#F4F4F5] text-white dark:text-[#18181B]'
                              : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={submitting || activePhotoItem.status === 'done'}
                        onClick={() => handleRotatePhoto(activePhotoItem, -90)}
                        aria-label="Rotate photo 90 degrees left"
                        className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                      >
                        <RotateCcw className="w-3 h-3 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                        90° Left
                      </button>
                      <button
                        type="button"
                        disabled={submitting || activePhotoItem.status === 'done'}
                        onClick={() => handleRotatePhoto(activePhotoItem, 90)}
                        aria-label="Rotate photo 90 degrees right"
                        className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                      >
                        <RotateCw className="w-3 h-3 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                        90° Right
                      </button>
                      {(activePhotoItem.crop.rotation || 0) !== 0 && (
                        <span className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] tabular-nums ml-1">
                          {activePhotoItem.crop.rotation}°
                        </span>
                      )}
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                    <ZoomIn className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D] shrink-0" aria-hidden="true" />
                    <span className="text-[11px] font-medium">Zoom</span>
                    <input
                      type="range"
                      min={1}
                      max={3}
                      step={0.05}
                      disabled={submitting || activePhotoItem.status === 'done'}
                      value={activePhotoItem.crop.zoom}
                      onChange={(e) =>
                        handleUpdateCrop(
                          activePhotoItem,
                          { zoom: Number(e.target.value) },
                          true
                        )
                      }
                      aria-label="Photo crop zoom"
                      className="flex-1 max-w-xs accent-[#1B4332] dark:accent-[#74C69D]"
                    />
                    <span className="w-10 text-right tabular-nums text-[11px] font-medium text-[#18181B] dark:text-[#F4F4F5]">
                      {activePhotoItem.crop.zoom.toFixed(1)}×
                    </span>
                  </label>
                </div>

                {/* Instagram-Style Visual Photo Filter Carousel & Intensity */}
                <div className="pt-3 border-t border-[#E7E5E0] dark:border-[#27272A] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#52525B] dark:text-[#A1A1AA]">
                      Photo Filters
                    </span>
                    <span className="text-[11px] font-medium text-[#1B4332] dark:text-[#74C69D] tabular-nums">
                      {
                        PHOTO_FILTER_PRESETS.find((p) => p.id === activePhotoItem.filterId)
                          ?.label
                      }
                      {activePhotoItem.filterId !== 'original'
                        ? ` · ${Math.round(activePhotoItem.filterIntensity * 100)}%`
                        : ''}
                    </span>
                  </div>

                  <div
                    className="flex items-start gap-2.5 overflow-x-auto pb-1 pt-0.5"
                    role="radiogroup"
                    aria-label="Photo filter presets"
                  >
                    {PHOTO_FILTER_PRESETS.map((preset) => {
                      const isActive = activePhotoItem.filterId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="radio"
                          aria-checked={isActive}
                          disabled={submitting || activePhotoItem.status === 'done'}
                          onClick={() =>
                            void handleSelectPhotoFilter(activePhotoItem.id, preset.id)
                          }
                          className="w-16 shrink-0 flex flex-col items-center gap-1.5 group focus:outline-none disabled:opacity-50"
                        >
                          <span
                            className={`w-16 h-16 rounded-xl overflow-hidden bg-[#18181B] block transition-all ${
                              isActive
                                ? 'ring-2 ring-[#1B4332] dark:ring-[#74C69D] ring-offset-2 ring-offset-[#FAF9F6] dark:ring-offset-[#0B0B0C]'
                                : 'border border-[#E7E5E0] dark:border-[#27272A] group-hover:border-[#1B4332] dark:group-hover:border-[#74C69D]'
                            }`}
                          >
                            <img
                              src={activePhotoItem.originalUrl}
                              alt=""
                              className={`w-full h-full object-cover ${preset.previewClass}`}
                            />
                          </span>
                          <span
                            className={`text-[11px] leading-tight whitespace-nowrap transition-colors ${
                              isActive
                                ? 'font-semibold text-[#1B4332] dark:text-[#74C69D]'
                                : 'font-medium text-[#52525B] dark:text-[#A1A1AA] group-hover:text-[#18181B] dark:group-hover:text-[#F4F4F5]'
                            }`}
                          >
                            {preset.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activePhotoItem.filterId !== 'original' && (
                    <label className="flex items-center gap-2.5 text-xs text-[#52525B] dark:text-[#A1A1AA] pt-0.5">
                      <span className="text-[11px] font-medium whitespace-nowrap">
                        Filter Strength
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        disabled={submitting || activePhotoItem.status === 'done'}
                        value={Math.round(activePhotoItem.filterIntensity * 100)}
                        onChange={(e) =>
                          handleFilterIntensityChange(
                            activePhotoItem,
                            Number(e.target.value) / 100
                          )
                        }
                        aria-label="Filter strength percentage"
                        className="flex-1 max-w-xs accent-[#1B4332] dark:accent-[#74C69D]"
                      />
                      <span className="w-10 text-right tabular-nums text-[11px] font-medium text-[#18181B] dark:text-[#F4F4F5]">
                        {Math.round(activePhotoItem.filterIntensity * 100)}%
                      </span>
                    </label>
                  )}
                </div>

                {/* Home Grid Vertical Alignment & 4K Upscale Quality */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E7E5E0] dark:border-[#27272A]">
                  <span className="text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                    Home Grid Framing (Prevents cutting off faces)
                  </span>
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: 'top', label: 'Upper Body' },
                        { id: 'center', label: 'Center' },
                        { id: 'bottom', label: 'Lower Body' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={submitting || activePhotoItem.status === 'done'}
                        onClick={() =>
                          updateQueueItem(activePhotoItem.id, { focalPosition: opt.id })
                        }
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                          activePhotoItem.focalPosition === opt.id
                            ? 'bg-[#18181B] dark:bg-[#F4F4F5] border-[#18181B] dark:border-[#F4F4F5] text-white dark:text-[#18181B]'
                            : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E7E5E0] dark:border-[#27272A]">
                  <div>
                    <span className="text-[11px] font-medium text-[#18181B] dark:text-[#F4F4F5] block">
                      4K UHD Optical Upscale
                    </span>
                    <span className="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                      Upscales to crisp 4K detail without altering faces
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={submitting || activePhotoItem.status === 'done'}
                    aria-pressed={activePhotoItem.upscaleQuality}
                    onClick={() =>
                      updateQueueItem(activePhotoItem.id, {
                        upscaleQuality: !activePhotoItem.upscaleQuality,
                      })
                    }
                    className={`px-3 py-1.5 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      activePhotoItem.upscaleQuality
                        ? 'bg-[#1B4332] dark:bg-[#2D6A4F] border-[#1B4332] dark:border-[#2D6A4F] text-white'
                        : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA]'
                    }`}
                  >
                    {activePhotoItem.upscaleQuality ? '4K Upscale On' : 'Standard Quality'}
                  </button>
                </div>
              </div>
            )}

            {/* Video Cover Frame Picker for Active Video */}
            {uploadMode === 'video' && activeVideoItem && (
              <div className="bg-[#FAF9F6] dark:bg-[#0B0B0C] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] inline-flex items-center gap-1.5">
                    <Film
                      className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                      aria-hidden="true"
                    />
                    Video Cover Frame Scrubber
                  </span>
                  {activeVideoItem.thumbnailDataUrl && (
                    <button
                      type="button"
                      disabled={submitting || activeVideoItem.status === 'done'}
                      onClick={() =>
                        updateQueueItem(activeVideoItem.id, { thumbnailDataUrl: '' })
                      }
                      className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] whitespace-nowrap"
                    >
                      Clear Custom Cover
                    </button>
                  )}
                </div>

                <div className="rounded-xl overflow-hidden bg-[#050505] border border-[#E7E5E0] dark:border-[#27272A] h-52 sm:h-60 flex items-center justify-center">
                  <video
                    key={activeVideoItem.id}
                    ref={coverVideoRef}
                    src={activeVideoItem.previewUrl}
                    controls
                    muted
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      const dur = Number.isFinite(el.duration) ? el.duration : 0;
                      updateQueueItem(activeVideoItem.id, { durationSeconds: dur });
                      if (!activeVideoItem.thumbnailDataUrl && dur > 0) {
                        el.currentTime = Math.min(0.4, dur * 0.15);
                      }
                    }}
                    onSeeked={(e) => {
                      captureVideoCoverFrame(e.currentTarget, activeVideoItem.id);
                    }}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <label className="flex-1 flex items-center gap-2.5 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                    <span className="text-[11px] font-medium whitespace-nowrap">Scrub Frame</span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0.1, activeVideoItem.durationSeconds || 1)}
                      step={0.1}
                      disabled={
                        submitting ||
                        activeVideoItem.status === 'done' ||
                        activeVideoItem.durationSeconds <= 0
                      }
                      value={activeVideoItem.coverTimeSeconds}
                      onChange={(e) => {
                        const nextSec = Number(e.target.value);
                        updateQueueItem(activeVideoItem.id, { coverTimeSeconds: nextSec });
                        if (coverVideoRef.current) {
                          coverVideoRef.current.currentTime = nextSec;
                        }
                      }}
                      aria-label="Scrub video timestamp for cover frame"
                      className="flex-1 accent-[#1B4332] dark:accent-[#74C69D]"
                    />
                    <span className="text-[11px] font-medium text-[#18181B] dark:text-[#F4F4F5] tabular-nums whitespace-nowrap">
                      {formatVideoTime(activeVideoItem.coverTimeSeconds)} /{' '}
                      {formatVideoTime(activeVideoItem.durationSeconds)}
                    </span>
                  </label>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {activeVideoItem.thumbnailDataUrl && (
                      <img
                        src={activeVideoItem.thumbnailDataUrl}
                        alt="Chosen video cover frame"
                        className="w-16 h-9 rounded-md object-cover border border-[#E7E5E0] dark:border-[#27272A]"
                      />
                    )}
                    <button
                      type="button"
                      disabled={submitting || activeVideoItem.status === 'done'}
                      onClick={() => {
                        if (coverVideoRef.current) {
                          captureVideoCoverFrame(coverVideoRef.current, activeVideoItem.id);
                        }
                      }}
                      className="h-8 px-3 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 whitespace-nowrap transition-colors"
                    >
                      Set Cover Frame
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E7E5E0] dark:border-[#27272A]">
                  <div>
                    <span className="text-[11px] font-medium text-[#18181B] dark:text-[#F4F4F5] block">
                      HD / 4K Video Upscale
                    </span>
                    <span className="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                      Denoises &amp; upscales clip clarity after upload (or upscale anytime in viewer)
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={submitting || activeVideoItem.status === 'done'}
                    aria-pressed={activeVideoItem.upscaleQuality}
                    onClick={() =>
                      updateQueueItem(activeVideoItem.id, {
                        upscaleQuality: !activeVideoItem.upscaleQuality,
                      })
                    }
                    className={`px-3 py-1.5 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      activeVideoItem.upscaleQuality
                        ? 'bg-[#1B4332] dark:bg-[#2D6A4F] border-[#1B4332] dark:border-[#2D6A4F] text-white'
                        : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA]'
                    }`}
                  >
                    {activeVideoItem.upscaleQuality ? '4K / HD+ Upscale On' : 'Original Quality'}
                  </button>
                </div>
              </div>
            )}

            {/* Shared Batch Chapter & Queued Items */}
            {queue.length > 0 && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
                    Default Chapter for Batch
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {CHAPTER_OPTIONS.filter((c) => c.id !== 'all').map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={submitting}
                        onClick={() => applyChapterToAll(opt.id as WeddingChapter)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          defaultChapter === opt.id
                            ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white'
                            : 'bg-[#F2EFE9] dark:bg-[#1C1C20] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  {visibleQueue.map((item, idx) => (
                    <div
                      key={item.id}
                      className={`bg-[#FAF9F6] dark:bg-[#1C1C20] border rounded-xl p-3.5 flex flex-col sm:flex-row gap-3.5 transition-colors ${
                        (item.kind === 'photo' && activePhotoItem?.id === item.id) ||
                        (item.kind === 'video' && activeVideoItem?.id === item.id)
                          ? 'border-[#1B4332] dark:border-[#74C69D]'
                          : 'border-[#E7E5E0] dark:border-[#27272A]'
                      }`}
                    >
                      {item.kind === 'photo' ? (
                        <button
                          type="button"
                          onClick={() => setActivePhotoEditorId(item.id)}
                          aria-label={`Select photo ${idx + 1} for filter and crop editing`}
                          className="w-full sm:w-24 h-24 rounded-lg overflow-hidden bg-[#18181B] shrink-0 focus-visible:outline-2 focus-visible:outline-[#1B4332]"
                        >
                          <img
                            src={item.previewUrl}
                            alt={`Selected photograph ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveVideoEditorId(item.id)}
                          aria-label={`Select video ${idx + 1} to pick cover frame`}
                          className="w-full sm:w-36 h-24 rounded-lg overflow-hidden bg-[#050505] shrink-0 focus-visible:outline-2 focus-visible:outline-[#1B4332]"
                        >
                          {item.thumbnailDataUrl ? (
                            <img
                              src={item.thumbnailDataUrl}
                              alt={`Video ${idx + 1} cover frame`}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <video
                              src={item.previewUrl}
                              preload="metadata"
                              muted
                              playsInline
                              className="w-full h-full object-cover"
                            />
                          )}
                        </button>
                      )}

                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <select
                              aria-label={`Chapter for item ${idx + 1}`}
                              value={item.chapter}
                              disabled={submitting || item.status === 'done'}
                              onChange={(e) =>
                                updateQueueItem(item.id, {
                                  chapter: e.target.value as WeddingChapter,
                                })
                              }
                              className="h-8 rounded-md border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-2.5 text-xs text-[#18181B] dark:text-[#F4F4F5]"
                            >
                              {CHAPTER_OPTIONS.filter((c) => c.id !== 'all').map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.label}
                                </option>
                              ))}
                            </select>

                            {item.kind === 'photo' ? (
                              <button
                                type="button"
                                onClick={() => setActivePhotoEditorId(item.id)}
                                className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:underline whitespace-nowrap"
                              >
                                {
                                  PHOTO_FILTER_PRESETS.find((p) => p.id === item.filterId)
                                    ?.label
                                }
                                {item.filterId !== 'original' &&
                                Math.round(item.filterIntensity * 100) < 100
                                  ? ` ${Math.round(item.filterIntensity * 100)}%`
                                  : ''}
                                {(item.crop.rotation || 0) !== 0
                                  ? ` · ${item.crop.rotation}°`
                                  : ''}
                                {item.crop.aspect !== 'original' || Math.abs(item.crop.zoom - 1) > 0.01
                                  ? ` · ${item.crop.aspect === 'original' ? `${item.crop.zoom.toFixed(1)}×` : item.crop.aspect}`
                                  : ''}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setActiveVideoEditorId(item.id)}
                                className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:underline whitespace-nowrap"
                              >
                                {item.thumbnailDataUrl
                                  ? `Cover at ${formatVideoTime(item.coverTimeSeconds)}`
                                  : 'Choose Cover Frame'}
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-2 text-xs">
                            {item.status === 'uploading' && (
                              <span className="text-[#1B4332] dark:text-[#74C69D] font-medium tabular-nums">
                                {item.kind === 'video' && typeof item.progressPct === 'number'
                                  ? `${item.stageLabel || 'Uploading'} ${item.progressPct}%...`
                                  : item.stageLabel || 'Uploading...'}
                              </span>
                            )}
                            {item.status !== 'uploading' && item.status !== 'done' && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  updateQueueItem(item.id, {
                                    upscaleQuality: !item.upscaleQuality,
                                  })
                                }
                                className={`text-[11px] font-medium transition-colors whitespace-nowrap ${
                                  item.upscaleQuality
                                    ? 'text-[#1B4332] dark:text-[#74C69D]'
                                    : 'text-[#71717A] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                                }`}
                              >
                                {item.upscaleQuality ? '4K Upscale On' : 'Standard'}
                              </button>
                            )}
                            {item.status === 'done' && (
                              <span className="text-[#1B4332] dark:text-[#74C69D] font-medium inline-flex items-center gap-1">
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                Published
                              </span>
                            )}
                            {item.status === 'error' && (
                              <span className="text-[#991B1B] dark:text-[#FCA5A5]">
                                Failed
                              </span>
                            )}
                            {!submitting && item.status !== 'done' && (
                              <button
                                type="button"
                                onClick={() => removeQueueItem(item.id)}
                                aria-label="Remove from queue"
                                className="p-1.5 text-[#71717A] hover:text-[#991B1B] dark:hover:text-[#FCA5A5] rounded transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={item.caption}
                            disabled={
                              submitting || item.status === 'done' || Boolean(suggestingIds[item.id])
                            }
                            onChange={(e) =>
                              updateQueueItem(item.id, {
                                caption: e.target.value.slice(0, FIELD_LIMITS.CAPTION_MAX),
                              })
                            }
                            placeholder={
                              item.kind === 'photo'
                                ? 'Add a caption or memory for this photograph...'
                                : 'Describe this wedding video moment...'
                            }
                            className="flex-1 min-w-0 h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
                          />
                          {item.kind === 'photo' && (
                            <button
                              type="button"
                              onClick={() => void handleSuggestCaption(item)}
                              disabled={
                                !user ||
                                submitting ||
                                item.status === 'done' ||
                                Boolean(suggestingIds[item.id])
                              }
                              title="Analyze photo with AI to suggest 3 witty wedding captions, chapter, and scene keywords"
                              className="h-9 px-3 text-xs font-medium rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] text-[#1B4332] dark:text-[#74C69D] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                            >
                              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                              {suggestingIds[item.id]
                                ? 'Analyzing...'
                                : item.suggestedCaptions?.length
                                  ? 'New Ideas'
                                  : captionTone === 'romantic'
                                    ? 'Romantic Caption'
                                    : captionTone === 'candid'
                                      ? 'Candid Caption'
                                      : 'Witty Caption'}
                            </button>
                          )}
                        </div>
                        {item.kind === 'photo' &&
                          item.suggestedCaptions &&
                          item.suggestedCaptions.length > 0 && (
                            <div
                              className="space-y-1.5 pt-0.5"
                              role="group"
                              aria-label="AI caption suggestions"
                            >
                              <span className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                                Pick a{' '}
                                {item.aiTone === 'romantic'
                                  ? 'romantic'
                                  : item.aiTone === 'candid'
                                    ? 'candid'
                                    : 'witty'}{' '}
                                caption idea or edit above:
                              </span>
                              <div className="flex flex-col gap-1.5">
                                {item.suggestedCaptions.map((idea, ideaIdx) => {
                                  const isPicked = item.caption.trim() === idea.trim();
                                  return (
                                    <button
                                      key={`${item.id}-idea-${ideaIdx}`}
                                      type="button"
                                      disabled={submitting || item.status === 'done'}
                                      onClick={() => updateQueueItem(item.id, { caption: idea })}
                                      className={`w-full text-left px-2.5 py-1.5 rounded-lg border text-[11px] leading-snug transition-colors ${
                                        isPicked
                                          ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/30 border-[#1B4332] dark:border-[#74C69D] text-[#18181B] dark:text-[#F4F4F5] font-medium'
                                          : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#D4D4D8] hover:border-[#1B4332]/60 dark:hover:border-[#74C69D]/60'
                                      }`}
                                    >
                                      <span className="text-[#1B4332] dark:text-[#74C69D] font-semibold mr-1.5 tabular-nums">
                                        {ideaIdx + 1}.
                                      </span>
                                      {idea}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        <input
                          type="text"
                          value={item.tagsText}
                          disabled={submitting || item.status === 'done'}
                          onChange={(e) =>
                            updateQueueItem(item.id, {
                              tagsText: e.target.value.slice(0, 220),
                            })
                          }
                          placeholder="Who or what's in this moment? (comma-separated)"
                          className="w-full h-8 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-[11px] text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
                        />
                        {item.kind === 'photo' && item.aiHint && (
                          <p className="text-[11px] text-[#1B4332] dark:text-[#74C69D]">
                            {item.aiHint}
                          </p>
                        )}
                        {item.errorMsg && (
                          <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5]">
                            {item.errorMsg}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-start gap-2.5 text-xs text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-3.5">
              <ShieldCheck
                className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <p className="leading-relaxed">
                Shared photographs and videos are preserved in the wedding album. Once uploaded,
                items cannot be removed without wedding host consent.
              </p>
            </div>

            {error && (
              <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-3.5 py-2.5">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={resetAndClose}
                disabled={submitting}
                className="px-4 py-2.5 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={readyTotalCount === 0 || submitting || !user}
                className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                {submitting
                  ? batchProgress
                    ? `Publishing ${batchProgress.done}/${batchProgress.total}...`
                    : 'Publishing Batch...'
                  : failedTotalCount > 0 && failedTotalCount === readyTotalCount
                    ? `Retry ${failedTotalCount} Failed`
                    : readyTotalCount > 1
                      ? `Publish ${readyTotalCount} Items`
                      : 'Publish to Album'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
