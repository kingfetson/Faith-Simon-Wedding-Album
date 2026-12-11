import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  QrCode,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  CHAPTER_LABEL_MAP,
  getBestMediaUrl,
  type AlbumRecord,
  type PhotoRecord,
} from '../types/album';
import { ambientAudio } from '../utils/ambientAudio';
import { MonogramCrest } from './MonogramCrest';
import { ResilientImage } from './ResilientImage';
import { ResilientVideo } from './ResilientVideo';

interface ReceptionWallModalProps {
  open: boolean;
  album: AlbumRecord;
  photos: PhotoRecord[];
  onClose: () => void;
}

const WALL_INTERVALS: { label: string; ms: number }[] = [
  { label: '5s', ms: 5000 },
  { label: '8s', ms: 8000 },
  { label: '12s', ms: 12000 },
];

export function ReceptionWallModal({
  open,
  album,
  photos,
  onClose,
}: ReceptionWallModalProps) {
  const wallItems = useMemo(() => photos, [photos]);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [intervalMs, setIntervalMs] = useState(8000);
  const [musicEnabled, setMusicEnabled] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [justArrivedId, setJustArrivedId] = useState<string | null>(null);
  const [outgoingItem, setOutgoingItem] = useState<PhotoRecord | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const wallVideoRef = useRef<HTMLVideoElement | null>(null);
  const seenPhotoIdsRef = useRef<Set<string>>(new Set());
  const prevWallItemRef = useRef<PhotoRecord | null>(null);

  const activeItem = wallItems[currentIndex] || wallItems[0] || null;
  const isActiveVideo = activeItem?.mediaType === 'video';

  const handleClose = useCallback(() => {
    setMusicEnabled(false);
    ambientAudio.stop('wall');
    ambientAudio.setSuppressed('wall-video', false);
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      setMusicEnabled(false);
      ambientAudio.stop('wall');
      ambientAudio.setSuppressed('wall-video', false);
      setJustArrivedId(null);
      return;
    }

    seenPhotoIdsRef.current = new Set(wallItems.map((p) => p.id));
    setCurrentIndex(0);
    setPaused(false);

    QRCode.toDataURL(window.location.origin, {
      width: 240,
      margin: 1,
      color: { dark: '#18181B', light: '#FFFFFF' },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [open]);

  // Automatically showcase newly uploaded live photos & videos as soon as they arrive
  useEffect(() => {
    if (!open || wallItems.length === 0) return;

    const currentKnown = seenPhotoIdsRef.current;
    const newestUnseen = wallItems.find(
      (p) => !p.isPreviewOnly && !currentKnown.has(p.id)
    );
    wallItems.forEach((p) => currentKnown.add(p.id));

    if (newestUnseen) {
      const idx = wallItems.findIndex((p) => p.id === newestUnseen.id);
      if (idx !== -1) {
        setCurrentIndex(idx);
        setJustArrivedId(newestUnseen.id);
      }
    } else if (currentIndex >= wallItems.length) {
      setCurrentIndex(0);
    }
  }, [open, wallItems, currentIndex]);

  useEffect(() => {
    if (!justArrivedId) return;
    const t = window.setTimeout(() => setJustArrivedId(null), 5000);
    return () => window.clearTimeout(t);
  }, [justArrivedId]);

  // Auto-advance photos on interval; let videos finish playing via onEnded
  useEffect(() => {
    if (!open || paused || wallItems.length <= 1 || isActiveVideo) return;
    const timer = window.setTimeout(() => {
      setCurrentIndex((prev) => (prev + 1) % wallItems.length);
    }, intervalMs);
    return () => window.clearTimeout(timer);
  }, [open, paused, wallItems.length, intervalMs, currentIndex, isActiveVideo]);

  useEffect(() => {
    if (!open || !isActiveVideo) return;
    const vid = wallVideoRef.current;
    if (!vid) return;
    if (paused) {
      vid.pause();
    } else {
      void vid.play().catch(() => {});
    }
  }, [open, isActiveVideo, paused, activeItem?.id]);

  useEffect(() => {
    const suppressForWallVideo = Boolean(open && isActiveVideo && !paused && musicEnabled);
    ambientAudio.setSuppressed('wall-video', suppressForWallVideo);
    return () => {
      ambientAudio.setSuppressed('wall-video', false);
    };
  }, [open, isActiveVideo, paused, musicEnabled]);

  useEffect(() => {
    if (open && musicEnabled && !paused) {
      ambientAudio.start('wall');
    } else {
      ambientAudio.stop('wall');
    }
    return () => ambientAudio.stop('wall');
  }, [open, musicEnabled, paused]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      } else if (e.key === ' ') {
        e.preventDefault();
        setPaused((p) => !p);
      } else if (e.key === 'ArrowRight' && wallItems.length > 0) {
        setCurrentIndex((prev) => (prev + 1) % wallItems.length);
      } else if (e.key === 'ArrowLeft' && wallItems.length > 0) {
        setCurrentIndex((prev) => (prev - 1 + wallItems.length) % wallItems.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, wallItems.length, handleClose]);

  useEffect(() => {
    if (!open || !activeItem) {
      prevWallItemRef.current = activeItem || null;
      setOutgoingItem(null);
      return;
    }
    const prev = prevWallItemRef.current;
    if (prev && prev.id !== activeItem.id) {
      setOutgoingItem(prev);
      const timer = window.setTimeout(() => setOutgoingItem(null), 900);
      prevWallItemRef.current = activeItem;
      return () => window.clearTimeout(timer);
    }
    prevWallItemRef.current = activeItem;
  }, [open, activeItem?.id]);

  if (!open) return null;

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      containerRef.current?.requestFullscreen?.().catch(() => {});
    }
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 bg-[#050505] text-white flex flex-col justify-between select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Live reception photo wall"
    >
      {/* Top Kiosk Header */}
      <div className="relative z-10 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-6 py-5 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex items-center gap-3">
          <MonogramCrest title={album.title} variant="seal" size="sm" className="hidden sm:inline-flex" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-white/80">
              <Tv className="w-3.5 h-3.5 text-[#74C69D] shrink-0" aria-hidden="true" />
              <span className="font-medium text-white">{album.title}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{album.subtitle}</span>
              {wallItems.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {currentIndex + 1} / {wallItems.length}
                  </span>
                </>
              )}
            </div>
            {justArrivedId && activeItem?.id === justArrivedId && (
              <p className="text-xs font-medium text-[#74C69D] mt-1">
                Just shared by {activeItem.uploaderName}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className="hidden sm:inline-flex items-center bg-white/10 rounded-lg p-0.5"
            role="group"
            aria-label="Photo wall slide interval"
          >
            {WALL_INTERVALS.map((opt) => (
              <button
                key={opt.ms}
                type="button"
                onClick={() => setIntervalMs(opt.ms)}
                className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors tabular-nums ${
                  intervalMs === opt.ms
                    ? 'bg-white text-[#18181B]'
                    : 'text-white/80 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setMusicEnabled((p) => !p)}
            aria-pressed={musicEnabled}
            className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              musicEnabled
                ? 'bg-[#2D6A4F] text-white'
                : 'bg-white/15 text-white hover:bg-white/25'
            }`}
          >
            {musicEnabled ? (
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span className="hidden md:inline">Sound</span>
          </button>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="h-9 px-3.5 rounded-lg bg-white/15 text-white hover:bg-white/25 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            {paused ? (
              <>
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                Resume
              </>
            ) : (
              <>
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                Pause
              </>
            )}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="h-9 px-3 rounded-lg bg-white/15 text-white hover:bg-white/25 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{isFullscreen ? 'Windowed' : 'Fullscreen'}</span>
          </button>

          <button
            type="button"
            onClick={handleClose}
            aria-label="Close reception photo wall"
            className="w-9 h-9 rounded-lg bg-white/15 text-white hover:bg-white/25 flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Centered Stage with Cinematic Crossfade, Video Support & Ken Burns Motion */}
      <div className="absolute inset-0 flex items-center justify-center p-4 sm:p-12 overflow-hidden">
        {activeItem ? (
          <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
            {outgoingItem && (outgoingItem.mediaType !== 'video' || outgoingItem.thumbnailUrl) && (
              <div
                key={`wall-out-${outgoingItem.id}`}
                aria-hidden="true"
                className="absolute inset-0 flex items-center justify-center pointer-events-none animate-cinematic-fade-out"
              >
                <ResilientImage
                  src={
                    outgoingItem.mediaType === 'video'
                      ? outgoingItem.thumbnailUrl || ''
                      : getBestMediaUrl(outgoingItem)
                  }
                  alt=""
                  silentError
                  className="max-h-full max-w-full object-contain rounded-lg"
                />
              </div>
            )}
            <div
              key={`wall-in-${activeItem.id}`}
              className="relative w-full h-full flex items-center justify-center animate-cinematic-fade"
            >
              {activeItem.mediaType === 'video' ? (
                <ResilientVideo
                  ref={wallVideoRef}
                  key={`wall-vid-${activeItem.id}`}
                  src={getBestMediaUrl(activeItem)}
                  poster={activeItem.thumbnailUrl || undefined}
                  fallbackTitle={activeItem.caption}
                  autoPlay
                  playsInline
                  muted={!musicEnabled}
                  loop={wallItems.length <= 1}
                  onEnded={() => {
                    if (!paused && wallItems.length > 1) {
                      setCurrentIndex((prev) => (prev + 1) % wallItems.length);
                    }
                  }}
                  className="max-h-full max-w-full object-contain rounded-lg shadow-2xl"
                />
              ) : (
                <div
                  className={`w-full h-full flex items-center justify-center ${
                    currentIndex % 2 === 0 ? 'animate-ken-burns-a' : 'animate-ken-burns-b'
                  } ${paused ? 'animate-ken-burns-paused' : ''}`}
                >
                  <ResilientImage
                    src={getBestMediaUrl(activeItem)}
                    alt={activeItem.caption || 'Reception photo wall moment'}
                    fallbackTitle={activeItem.caption}
                    className="max-h-full max-w-full object-contain rounded-lg shadow-2xl"
                  />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-center space-y-2">
            <p className="font-serif text-3xl text-white">Waiting for first reception photos</p>
            <p className="text-sm text-white/70">
              Scan the QR code in the corner to upload directly to this screen.
            </p>
          </div>
        )}
      </div>

      {/* Bottom Scrim + QR Scan Card */}
      <div className="relative z-10 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-6 pb-6 pt-14 flex flex-col sm:flex-row sm:items-end justify-between gap-6">
        <div className="max-w-2xl space-y-1.5">
          {activeItem && (
            <>
              <p className="text-xs text-white/80">
                {CHAPTER_LABEL_MAP[activeItem.chapter]} · Captured by {activeItem.uploaderName}
                {activeItem.taggedNames && activeItem.taggedNames.length > 0
                  ? ` · Featuring ${activeItem.taggedNames.join(', ')}`
                  : ''}
              </p>
              <p className="font-serif text-2xl sm:text-3xl text-white leading-snug text-balance">
                {activeItem.caption || 'Captured Live at the Celebration'}
              </p>
            </>
          )}
        </div>

        {/* Corner QR Card */}
        <div className="bg-white text-[#18181B] rounded-xl p-3 flex items-center gap-3.5 shadow-xl shrink-0 self-start sm:self-end">
          <div className="w-16 h-16 bg-white rounded-lg overflow-hidden flex items-center justify-center shrink-0">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="Scan to upload photo to reception wall"
                className="w-full h-full object-contain"
              />
            ) : (
              <QrCode className="w-10 h-10 text-[#18181B]" />
            )}
          </div>
          <div className="pr-1">
            <p className="font-serif text-base font-medium leading-tight text-[#18181B]">
              Scan to Share Live
            </p>
            <p className="text-[11px] text-[#52525B] mt-0.5 max-w-[140px] leading-snug">
              New guest photos appear here automatically
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
