export type PhotoFilterId =
  | 'original'
  | 'classic_bw'
  | 'silver_film'
  | 'warm_vintage'
  | 'golden_hour'
  | 'soft_matte';

export interface PhotoFilterPreset {
  id: PhotoFilterId;
  label: string;
  cssFilter: string;
  vignetteAlpha: number;
  matteLift: number;
}

export const PHOTO_FILTER_PRESETS: PhotoFilterPreset[] = [
  {
    id: 'original',
    label: 'Original',
    cssFilter: 'none',
    vignetteAlpha: 0,
    matteLift: 0,
  },
  {
    id: 'classic_bw',
    label: 'Classic B&W',
    cssFilter: 'grayscale(100%) contrast(114%) brightness(102%)',
    vignetteAlpha: 0.14,
    matteLift: 0,
  },
  {
    id: 'silver_film',
    label: 'Silver Film',
    cssFilter: 'grayscale(100%) contrast(130%) brightness(98%)',
    vignetteAlpha: 0.28,
    matteLift: 8,
  },
  {
    id: 'warm_vintage',
    label: 'Warm Vintage',
    cssFilter: 'sepia(32%) saturate(115%) contrast(95%) brightness(103%)',
    vignetteAlpha: 0.18,
    matteLift: 10,
  },
  {
    id: 'golden_hour',
    label: 'Golden Hour',
    cssFilter: 'sepia(16%) saturate(130%) contrast(106%) brightness(104%)',
    vignetteAlpha: 0.1,
    matteLift: 0,
  },
  {
    id: 'soft_matte',
    label: 'Soft Matte',
    cssFilter: 'contrast(88%) brightness(106%) saturate(90%)',
    vignetteAlpha: 0.08,
    matteLift: 16,
  },
];

export const PHOTO_FILTER_MAP: Record<PhotoFilterId, PhotoFilterPreset> = {
  original: PHOTO_FILTER_PRESETS[0],
  classic_bw: PHOTO_FILTER_PRESETS[1],
  silver_film: PHOTO_FILTER_PRESETS[2],
  warm_vintage: PHOTO_FILTER_PRESETS[3],
  golden_hour: PHOTO_FILTER_PRESETS[4],
  soft_matte: PHOTO_FILTER_PRESETS[5],
};

function applyManualPixelFallback(
  imageData: ImageData,
  filterId: PhotoFilterId
): void {
  const d = imageData.data;
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    if (filterId === 'classic_bw' || filterId === 'silver_film') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const contrast = filterId === 'silver_film' ? 1.28 : 1.14;
      const adj = Math.min(255, Math.max(0, (lum - 128) * contrast + 128));
      r = adj;
      g = adj;
      b = adj;
    } else if (filterId === 'warm_vintage') {
      r = Math.min(255, r * 1.08 + 10);
      g = Math.min(255, g * 1.02 + 4);
      b = Math.max(0, b * 0.86);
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

export function getOrientedSource(
  bitmap: ImageBitmap,
  rotation: PhotoRotationDeg = 0
): ImageBitmap | HTMLCanvasElement {
  if (rotation === 0) return bitmap;
  const { width, height } = getOrientedDimensions(bitmap.width, bitmap.height, rotation);
  const rotatedCanvas = document.createElement('canvas');
  rotatedCanvas.width = Math.max(1, width);
  rotatedCanvas.height = Math.max(1, height);
  const rCtx = rotatedCanvas.getContext('2d');
  if (!rCtx) return bitmap;
  rCtx.save();
  rCtx.translate(rotatedCanvas.width / 2, rotatedCanvas.height / 2);
  rCtx.rotate((rotation * Math.PI) / 180);
  rCtx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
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

export function drawFilteredSourceToCanvas(
  source: ImageBitmap | HTMLCanvasElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  filterId: PhotoFilterId,
  crop: PhotoCropState = DEFAULT_PHOTO_CROP
): void {
  const preset = PHOTO_FILTER_MAP[filterId] || PHOTO_FILTER_MAP.original;
  const supportsCanvasFilter = typeof ctx.filter === 'string';
  const { sx, sy, sw, sh } = computeCropRect(source.width, source.height, crop);

  ctx.save();
  if (supportsCanvasFilter && preset.cssFilter !== 'none') {
    ctx.filter = preset.cssFilter;
  }
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  ctx.restore();

  if (!supportsCanvasFilter && filterId !== 'original') {
    const fallbackCtx: CanvasRenderingContext2D = ctx;
    const imgData = fallbackCtx.getImageData(0, 0, canvas.width, canvas.height);
    applyManualPixelFallback(imgData, filterId);
    fallbackCtx.putImageData(imgData, 0, 0);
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

export function drawFilteredBitmapToCanvas(
  bitmap: ImageBitmap,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  filterId: PhotoFilterId,
  crop: PhotoCropState = DEFAULT_PHOTO_CROP
): void {
  const source = getOrientedSource(bitmap, crop.rotation || 0);
  drawFilteredSourceToCanvas(source, canvas, ctx, filterId, crop);
}
