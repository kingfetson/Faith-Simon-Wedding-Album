export type PhotoFilterId =
  | 'original'
  | 'vintage'
  | 'sepia'
  | 'vintage_warm'
  | 'golden_hour'
  | 'grayscale'
  | 'soft_matte'
  | 'vibrant';

export interface PhotoFilterPreset {
  id: PhotoFilterId;
  label: string;
  cssFilter: string;
  previewClass: string;
  vignetteClass: string;
  vignetteAlpha: number;
  matteLift: number;
}

export const PHOTO_FILTER_PRESETS: PhotoFilterPreset[] = [
  {
    id: 'original',
    label: 'Original',
    cssFilter: 'none',
    previewClass: '',
    vignetteClass: '',
    vignetteAlpha: 0,
    matteLift: 0,
  },
  {
    id: 'vintage',
    label: 'Vintage',
    cssFilter: 'sepia(46%) contrast(90%) brightness(105%) saturate(82%) hue-rotate(-6deg)',
    previewClass: 'photo-filter-vintage',
    vignetteClass: 'photo-vignette-medium',
    vignetteAlpha: 0.24,
    matteLift: 16,
  },
  {
    id: 'sepia',
    label: 'Sepia',
    cssFilter: 'sepia(92%) contrast(106%) brightness(101%) saturate(95%)',
    previewClass: 'photo-filter-sepia',
    vignetteClass: 'photo-vignette-medium',
    vignetteAlpha: 0.2,
    matteLift: 8,
  },
  {
    id: 'vintage_warm',
    label: 'Vintage Warm',
    cssFilter: 'sepia(36%) saturate(122%) contrast(95%) brightness(104%)',
    previewClass: 'photo-filter-vintage-warm',
    vignetteClass: 'photo-vignette-medium',
    vignetteAlpha: 0.2,
    matteLift: 12,
  },
  {
    id: 'golden_hour',
    label: 'Golden Hour',
    cssFilter: 'sepia(18%) saturate(132%) contrast(106%) brightness(104%)',
    previewClass: 'photo-filter-golden-hour',
    vignetteClass: 'photo-vignette-soft',
    vignetteAlpha: 0.1,
    matteLift: 0,
  },
  {
    id: 'grayscale',
    label: 'Grayscale',
    cssFilter: 'grayscale(100%) contrast(116%) brightness(102%)',
    previewClass: 'photo-filter-grayscale',
    vignetteClass: 'photo-vignette-soft',
    vignetteAlpha: 0.14,
    matteLift: 0,
  },
  {
    id: 'soft_matte',
    label: 'Soft Matte',
    cssFilter: 'contrast(88%) brightness(106%) saturate(90%)',
    previewClass: 'photo-filter-soft-matte',
    vignetteClass: 'photo-vignette-soft',
    vignetteAlpha: 0.08,
    matteLift: 16,
  },
  {
    id: 'vibrant',
    label: 'Vibrant',
    cssFilter: 'saturate(152%) contrast(110%) brightness(103%)',
    previewClass: 'photo-filter-vibrant',
    vignetteClass: '',
    vignetteAlpha: 0.04,
    matteLift: 0,
  },
];

export const PHOTO_FILTER_MAP: Record<PhotoFilterId, PhotoFilterPreset> = {
  original: PHOTO_FILTER_PRESETS[0],
  vintage: PHOTO_FILTER_PRESETS[1],
  sepia: PHOTO_FILTER_PRESETS[2],
  vintage_warm: PHOTO_FILTER_PRESETS[3],
  golden_hour: PHOTO_FILTER_PRESETS[4],
  grayscale: PHOTO_FILTER_PRESETS[5],
  soft_matte: PHOTO_FILTER_PRESETS[6],
  vibrant: PHOTO_FILTER_PRESETS[7],
};

export function getFilterOpacityClass(intensity: number): string {
  const pct = Math.round(Math.min(1, Math.max(0, intensity)) * 10) * 10;
  switch (pct) {
    case 0:
      return 'opacity-0';
    case 10:
      return 'opacity-10';
    case 20:
      return 'opacity-20';
    case 30:
      return 'opacity-30';
    case 40:
      return 'opacity-40';
    case 50:
      return 'opacity-50';
    case 60:
      return 'opacity-60';
    case 70:
      return 'opacity-70';
    case 80:
      return 'opacity-80';
    case 90:
      return 'opacity-90';
    default:
      return 'opacity-100';
  }
}

function applyManualPixelFallback(
  imageData: ImageData,
  filterId: PhotoFilterId
): void {
  const d = imageData.data;
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    if (filterId === 'grayscale') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const adj = Math.min(255, Math.max(0, (lum - 128) * 1.16 + 128));
      r = adj;
      g = adj;
      b = adj;
    } else if (filterId === 'sepia') {
      const nr = r * 0.393 + g * 0.769 + b * 0.189;
      const ng = r * 0.349 + g * 0.686 + b * 0.168;
      const nb = r * 0.272 + g * 0.534 + b * 0.131;
      r = Math.min(255, nr * 0.92 + r * 0.08);
      g = Math.min(255, ng * 0.92 + g * 0.08);
      b = Math.min(255, nb * 0.92 + b * 0.08);
    } else if (filterId === 'vintage') {
      const sr = r * 0.393 + g * 0.769 + b * 0.189;
      const sg = r * 0.349 + g * 0.686 + b * 0.168;
      const sb = r * 0.272 + g * 0.534 + b * 0.131;
      const mr = r * 0.54 + sr * 0.46;
      const mg = g * 0.54 + sg * 0.46;
      const mb = b * 0.54 + sb * 0.46;
      r = Math.min(255, Math.max(0, (mr - 128) * 0.9 + 128 + 14));
      g = Math.min(255, Math.max(0, (mg - 128) * 0.9 + 128 + 10));
      b = Math.min(255, Math.max(0, (mb - 128) * 0.9 + 128 + 3));
    } else if (filterId === 'vintage_warm') {
      r = Math.min(255, r * 1.1 + 12);
      g = Math.min(255, g * 1.03 + 5);
      b = Math.max(0, b * 0.84);
    } else if (filterId === 'vibrant') {
      const avg = (r + g + b) / 3;
      r = Math.min(255, Math.max(0, avg + (r - avg) * 1.48));
      g = Math.min(255, Math.max(0, avg + (g - avg) * 1.48));
      b = Math.min(255, Math.max(0, avg + (b - avg) * 1.48));
    } else if (filterId === 'golden_hour') {
      r = Math.min(255, r * 1.1 + 6);
      g = Math.min(255, g * 1.05 + 2);
      b = Math.max(0, b * 0.9);
    } else if (filterId === 'soft_matte') {
      r = Math.min(255, r * 0.92 + 18);
      g = Math.min(255, g * 0.92 + 18);
      b = Math.min(255, b * 0.9 + 16);
    }

    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
  }
}

export type CropAspectPreset = 'original' | '1:1' | '4:3' | '3:2' | '4:5' | '16:9';
export type PhotoRotationDeg = 0 | 90 | 180 | 270;

export interface PhotoCropState {
  aspect: CropAspectPreset;
  zoom: number;
  panX: number;
  panY: number;
  rotation: PhotoRotationDeg;
}

export const DEFAULT_PHOTO_CROP: PhotoCropState = {
  aspect: 'original',
  zoom: 1,
  panX: 0,
  panY: 0,
  rotation: 0,
};

export const CROP_ASPECT_PRESETS: {
  id: CropAspectPreset;
  label: string;
  ratio: number | null;
}[] = [
  { id: 'original', label: 'Original', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
];

export interface CropSourceRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  maxOffsetX: number;
  maxOffsetY: number;
  targetRatio: number;
}

export function normalizeRotation(deg: number): PhotoRotationDeg {
  const mod = ((Math.round(deg) % 360) + 360) % 360;
  if (mod === 90) return 90;
  if (mod === 180) return 180;
  if (mod === 270) return 270;
  return 0;
}

export function getOrientedDimensions(
  width: number,
  height: number,
  rotation: PhotoRotationDeg = 0
): { width: number; height: number } {
  if (rotation === 90 || rotation === 270) {
    return { width: height, height: width };
  }
  return { width, height };
}

export type DecodedImageSource = ImageBitmap | HTMLImageElement;

export function getSourceDimensions(
  source: DecodedImageSource | HTMLCanvasElement
): { width: number; height: number } {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return {
      width: Math.max(1, source.naturalWidth || source.width),
      height: Math.max(1, source.naturalHeight || source.height),
    };
  }
  return {
    width: Math.max(1, source.width),
    height: Math.max(1, source.height),
  };
}

export function closeDecodedSource(source: DecodedImageSource | null | undefined): void {
  if (source && typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    try {
      source.close();
    } catch {
      // Already closed
    }
  }
}

export async function decodeImageSource(file: File): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      // Fall back to standard Image element decoder below
    }
  }

  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Unable to read image file "${file.name}".`));
    };
    img.src = url;
  });
}

export function getOrientedSource(
  bitmap: DecodedImageSource,
  rotation: PhotoRotationDeg = 0
): DecodedImageSource | HTMLCanvasElement {
  if (rotation === 0) return bitmap;
  const dims = getSourceDimensions(bitmap);
  const { width, height } = getOrientedDimensions(dims.width, dims.height, rotation);
  const rotatedCanvas = document.createElement('canvas');
  rotatedCanvas.width = Math.max(1, width);
  rotatedCanvas.height = Math.max(1, height);
  const rCtx = rotatedCanvas.getContext('2d');
  if (!rCtx) return bitmap;
  rCtx.save();
  rCtx.translate(rotatedCanvas.width / 2, rotatedCanvas.height / 2);
  rCtx.rotate((rotation * Math.PI) / 180);
  rCtx.drawImage(bitmap, -dims.width / 2, -dims.height / 2);
  rCtx.restore();
  return rotatedCanvas;
}

export function isPhotoCropped(crop?: PhotoCropState): boolean {
  if (!crop) return false;
  return (
    crop.aspect !== 'original' ||
    (crop.rotation || 0) !== 0 ||
    Math.abs((crop.zoom || 1) - 1) > 0.01 ||
    Math.abs(crop.panX || 0) > 0.001 ||
    Math.abs(crop.panY || 0) > 0.001
  );
}

export function computeCropRect(
  srcWidth: number,
  srcHeight: number,
  crop: PhotoCropState = DEFAULT_PHOTO_CROP
): CropSourceRect {
  const safeW = Math.max(1, srcWidth);
  const safeH = Math.max(1, srcHeight);
  const preset = CROP_ASPECT_PRESETS.find((p) => p.id === crop.aspect);
  const targetRatio = preset?.ratio ?? safeW / safeH;
  const zoom = Math.min(3, Math.max(1, crop.zoom || 1));
  const panX = Math.min(1, Math.max(-1, crop.panX || 0));
  const panY = Math.min(1, Math.max(-1, crop.panY || 0));

  let baseW = safeW;
  let baseH = safeH;
  if (safeW / safeH > targetRatio) {
    baseH = safeH;
    baseW = safeH * targetRatio;
  } else {
    baseW = safeW;
    baseH = safeW / targetRatio;
  }

  const sw = Math.min(safeW, Math.max(1, baseW / zoom));
  const sh = Math.min(safeH, Math.max(1, baseH / zoom));
  const maxOffsetX = Math.max(0, (safeW - sw) / 2);
  const maxOffsetY = Math.max(0, (safeH - sh) / 2);

  const sx = Math.max(0, Math.min(safeW - sw, maxOffsetX + panX * maxOffsetX));
  const sy = Math.max(0, Math.min(safeH - sh, maxOffsetY + panY * maxOffsetY));

  return { sx, sy, sw, sh, maxOffsetX, maxOffsetY, targetRatio };
}

function renderFilteredPass(
  source: DecodedImageSource | HTMLCanvasElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  preset: PhotoFilterPreset,
  filterId: PhotoFilterId,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): void {
  const supportsCanvasFilter = typeof ctx.filter === 'string';

  ctx.save();
  if (supportsCanvasFilter && preset.cssFilter !== 'none') {
    ctx.filter = preset.cssFilter;
  }
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  ctx.restore();

  if (!supportsCanvasFilter && filterId !== 'original') {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyManualPixelFallback(imgData, filterId);
    ctx.putImageData(imgData, 0, 0);
  }

  // Subtle shadow-lift / matte tone overlay
  if (preset.matteLift > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighten';
    ctx.fillStyle = `rgb(${preset.matteLift}, ${preset.matteLift}, ${Math.max(
      0,
      preset.matteLift - 2
    )})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  // Subtle editorial radial vignette
  if (preset.vignetteAlpha > 0) {
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const outerRadius = Math.hypot(cx, cy);
    const gradient = ctx.createRadialGradient(
      cx,
      cy,
      outerRadius * 0.42,
      cx,
      cy,
      outerRadius
    );
    gradient.addColorStop(0, 'rgba(0,0,0,0)');
    gradient.addColorStop(1, `rgba(10,10,10,${preset.vignetteAlpha})`);
    ctx.save();
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
}

export function drawFilteredSourceToCanvas(
  source: DecodedImageSource | HTMLCanvasElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  filterId: PhotoFilterId,
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  intensity = 1
): void {
  const preset = PHOTO_FILTER_MAP[filterId] || PHOTO_FILTER_MAP.original;
  const clampedIntensity = Math.min(
    1,
    Math.max(0, Number.isFinite(intensity) ? intensity : 1)
  );
  const dims = getSourceDimensions(source);
  const { sx, sy, sw, sh } = computeCropRect(dims.width, dims.height, crop);

  if (filterId === 'original' || clampedIntensity <= 0.01) {
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return;
  }

  if (clampedIntensity >= 0.99) {
    renderFilteredPass(source, canvas, ctx, preset, filterId, sx, sy, sw, sh);
    return;
  }

  // Draw unfiltered base, then blend the filtered pass at requested intensity
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = canvas.width;
  tempCanvas.height = canvas.height;
  const tempCtx = tempCanvas.getContext('2d');
  if (!tempCtx) {
    renderFilteredPass(source, canvas, ctx, preset, filterId, sx, sy, sw, sh);
    return;
  }

  renderFilteredPass(source, tempCanvas, tempCtx, preset, filterId, sx, sy, sw, sh);
  ctx.save();
  ctx.globalAlpha = clampedIntensity;
  ctx.drawImage(tempCanvas, 0, 0);
  ctx.restore();
}

export function drawFilteredBitmapToCanvas(
  bitmap: DecodedImageSource,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  filterId: PhotoFilterId,
  crop: PhotoCropState = DEFAULT_PHOTO_CROP,
  intensity = 1
): void {
  const source = getOrientedSource(bitmap, crop.rotation || 0);
  drawFilteredSourceToCanvas(source, canvas, ctx, filterId, crop, intensity);
}

export async function renderFilteredImageBlob(
  sourceUrl: string,
  filterId: PhotoFilterId,
  intensity = 1,
  rotation: PhotoRotationDeg = 0
): Promise<Blob | null> {
  if ((filterId === 'original' || intensity <= 0.01) && rotation === 0) {
    return null;
  }

  return await new Promise<Blob | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const source = getOrientedSource(img, rotation);
        const dims = getSourceDimensions(source);
        const canvas = document.createElement('canvas');
        canvas.width = dims.width;
        canvas.height = dims.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        drawFilteredSourceToCanvas(
          source,
          canvas,
          ctx,
          filterId,
          DEFAULT_PHOTO_CROP,
          intensity
        );
        canvas.toBlob(
          (blob) => resolve(blob),
          'image/jpeg',
          0.93
        );
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = sourceUrl;
  });
}

