import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Heart,
  Image as ImageIcon,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  Send,
  Sparkles,
  Star,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  adminDeleteComment,
  adminDeletePhotoDirect,
  approveRemovalRequest,
  declineRemovalRequest,
  downloadSinglePhoto,
  postPhotoComment,
  submitRemovalRequest,
  togglePhotoFeatured,
  updateAlbumHeroMedia,
  updatePhotoFocalPosition,
  updatePhotoTags,
  upscaleExistingMediaItem,
} from '../services/albumService';
import {
  CHAPTER_LABEL_MAP,
  FIELD_LIMITS,
  getBestMediaDimensions,
  getBestMediaUrl,
  getQualityBadgeLabel,
  type AlbumRecord,
  type CommentRecord,
  type FocalPosition,
  type PhotoRecord,
  type RemovalRequestRecord,
} from '../types/album';
import { ambientAudio } from '../utils/ambientAudio';
import { ResilientImage } from './ResilientImage';

interface LightboxModalProps {
  photo: PhotoRecord | null;
  photos: PhotoRecord[];
  album?: AlbumRecord;
  user: User | null;
  isAdmin: boolean;
  favoritedPhotoIds: Set<string>;
  matchingRequest?: RemovalRequestRecord;
  initialSlideshow?: boolean;
  onToggleFavorite: (photo: PhotoRecord) => void;
  onSelectPhoto: (photo: PhotoRecord) => void;
  onClose: () => void;
  onRequireSignIn: () => void;
}

const SLIDESHOW_INTERVALS: { label: string; ms: number }[] = [
  { label: '3.5s', ms: 3500 },
  { label: '5s', ms: 5000 },
  { label: '8s', ms: 8000 },
];

function formatTimestamp(ms: number): string {
  if (!ms) return 'Just now';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function LightboxModal({
  photo,
  photos,
  album,
  user,
  isAdmin,
  favoritedPhotoIds,
  matchingRequest,
  initialSlideshow = false,
  onToggleFavorite,
  onSelectPhoto,
  onClose,
  onRequireSignIn,
}: LightboxModalProps) {
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);

  const [showRequestForm, setShowRequestForm] = useState(false);
  const [removalReason, setRemovalReason] = useState('');
  const [submittingRemoval, setSubmittingRemoval] = useState(false);
  const [adminNote, setAdminNote] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [togglingFeatured, setTogglingFeatured] = useState(false);
  const [savingFocal, setSavingFocal] = useState(false);
  const [settingHero, setSettingHero] = useState(false);
  const [heroNotice, setHeroNotice] = useState('');
  const [upscaling, setUpscaling] = useState(false);
  const [upscaleProgress, setUpscaleProgress] = useState(0);
  const [qualityView, setQualityView] = useState<'best' | 'original'>('best');
  const [tagInput, setTagInput] = useState('');
  const [savingTags, setSavingTags] = useState(false);

  const [slideshowActive, setSlideshowActive] = useState(false);
  const [slideshowPaused, setSlideshowPaused] = useState(false);
  const [slideIntervalMs, setSlideIntervalMs] = useState<number>(5000);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(5);
  const [musicEnabled, setMusicEnabled] = useState(false);
  const [videoLooping, setVideoLooping] = useState(true);
  const [rotationDeg, setRotationDeg] = useState<0 | 90 | 180 | 270>(0);
  const [outgoingSlide, setOutgoingSlide] = useState<{ id: string; url: string; caption: string } | null>(null);
  const prevSlideRef = useRef<{ id: string; url: string; caption: string } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const enteredBrowserFullscreenRef = useRef(false);
  const onSelectPhotoRef = useRef(onSelectPhoto);
  const photosRef = useRef(photos);

  onSelectPhotoRef.current = onSelectPhoto;
  photosRef.current = photos;

  const photoId = photo?.id;
  const isPreviewOnly = photo?.isPreviewOnly === true;

  const exitSlideshow = useCallback(() => {
    setSlideshowActive(false);
    setSlideshowPaused(false);
    setMusicEnabled(false);
    ambientAudio.stop('lightbox');
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    enteredBrowserFullscreenRef.current = false;
  }, []);

  const enterSlideshow = useCallback(() => {
    setSlideshowActive(true);
    setSlideshowPaused(false);
    if (containerRef.current?.requestFullscreen && !document.fullscreenElement) {
      containerRef.current
        .requestFullscreen()
        .then(() => {
          enteredBrowserFullscreenRef.current = true;
        })
        .catch(() => {
          enteredBrowserFullscreenRef.current = false;
        });
    }
  }, []);

  const handleCloseModal = useCallback(() => {
    exitSlideshow();
    onClose();
  }, [exitSlideshow, onClose]);

  useEffect(() => {
    if (photo && initialSlideshow) {
      setSlideshowActive(true);
      setSlideshowPaused(false);
    } else if (!photo) {
      setSlideshowActive(false);
      setSlideshowPaused(false);
      setMusicEnabled(false);
      ambientAudio.stop('lightbox');
    }
  }, [Boolean(photo), initialSlideshow]);

  useEffect(() => {
    if (photo && slideshowActive && !slideshowPaused && musicEnabled) {
      ambientAudio.start('lightbox');
    } else {
      ambientAudio.stop('lightbox');
    }
    return () => {
      ambientAudio.stop('lightbox');
    };
  }, [Boolean(photo), slideshowActive, slideshowPaused, musicEnabled]);

  useEffect(() => {
    const isVideoOpen = Boolean(photo && photo.mediaType === 'video');
    ambientAudio.setSuppressed('lightbox-video', isVideoOpen);
    return () => {
      ambientAudio.setSuppressed('lightbox-video', false);
    };
  }, [photo?.id, photo?.mediaType]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement && enteredBrowserFullscreenRef.current) {
        enteredBrowserFullscreenRef.current = false;
        setSlideshowActive(false);
        setSlideshowPaused(false);
        setMusicEnabled(false);
        ambientAudio.stop('lightbox');
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  useEffect(() => {
    if (!photo || photo.mediaType === 'video' || !slideshowActive) {
      prevSlideRef.current =
        photo && photo.mediaType !== 'video'
          ? {
              id: photo.id,
              url: getBestMediaUrl(photo),
              caption: photo.caption || 'Wedding moment',
            }
          : null;
      setOutgoingSlide(null);
      return;
    }

    const prev = prevSlideRef.current;
    const nextUrl = getBestMediaUrl(photo);
    if (prev && prev.id !== photo.id) {
      setOutgoingSlide(prev);
      const timer = window.setTimeout(() => setOutgoingSlide(null), 880);
      prevSlideRef.current = {
        id: photo.id,
        url: nextUrl,
        caption: photo.caption || 'Wedding moment',
      };
      return () => window.clearTimeout(timer);
    }

    prevSlideRef.current = {
      id: photo.id,
      url: nextUrl,
      caption: photo.caption || 'Wedding moment',
    };
  }, [photo?.id, photo?.mediaType, slideshowActive]);

  useEffect(() => {
    setShowRequestForm(false);
    setRemovalReason('');
    setAdminNote('');
    setTagInput('');
    setActionError('');
    setHeroNotice('');
    setUpscaleProgress(0);
    setQualityView('best');
    setRotationDeg(0);
  }, [photoId]);

  useEffect(() => {
    if (!photo) return;
    const handleKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        if (slideshowActive) {
          exitSlideshow();
        } else {
          handleCloseModal();
        }
        return;
      }

      if (e.key === ' ' && slideshowActive && !isTyping) {
        e.preventDefault();
        setSlideshowPaused((prev) => !prev);
        return;
      }

      if ((e.key === 'r' || e.key === 'R') && photo.mediaType !== 'video' && !isTyping) {
        e.preventDefault();
        setRotationDeg((prev) =>
          e.shiftKey ? (((prev + 270) % 360) as 0 | 90 | 180 | 270) : (((prev + 90) % 360) as 0 | 90 | 180 | 270)
        );
        return;
      }

      const idx = photos.findIndex((p) => p.id === photo.id);
      if (idx === -1 || photos.length <= 1) return;
      if (e.key === 'ArrowRight') {
        onSelectPhoto(photos[(idx + 1) % photos.length]);
      } else if (e.key === 'ArrowLeft') {
        onSelectPhoto(photos[(idx - 1 + photos.length) % photos.length]);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [photo, photos, slideshowActive, exitSlideshow, handleCloseModal, onSelectPhoto]);

  useEffect(() => {
    if (!photoId || !slideshowActive || slideshowPaused || photos.length <= 1) {
      return;
    }

    setSecondsRemaining(Math.max(1, Math.ceil(slideIntervalMs / 1000)));

    const countdownInterval = window.setInterval(() => {
      setSecondsRemaining((prev) => (prev > 1 ? prev - 1 : 1));
    }, 1000);

    const timer = window.setTimeout(() => {
      const currentPhotos = photosRef.current;
      if (currentPhotos.length <= 1) return;
      const currentIdx = currentPhotos.findIndex((p) => p.id === photoId);
      if (currentIdx === -1) return;
      const nextIdx = (currentIdx + 1) % currentPhotos.length;
      onSelectPhotoRef.current(currentPhotos[nextIdx]);
    }, slideIntervalMs);

    return () => {
      window.clearInterval(countdownInterval);
      window.clearTimeout(timer);
    };
  }, [photoId, photos.length, slideshowActive, slideshowPaused, slideIntervalMs]);

  useEffect(() => {
    if (!photoId || !user || isPreviewOnly) {
      setComments([]);
      return;
    }

    const path = `photos/${photoId}/comments`;
    const commentsQuery = query(
      collection(db, 'photos', photoId, 'comments'),
      orderBy('createdAt', 'asc'),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      commentsQuery,
      (snapshot) => {
        const items: CommentRecord[] = snapshot.docs.map((docSnap) => {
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
        setComments(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [photoId, user, isPreviewOnly]);

  if (!photo) return null;

  const currentIndex = photos.findIndex((p) => p.id === photo.id);
  const hasPrev = photos.length > 1;
  const hasNext = photos.length > 1;
  const isUploader = Boolean(user && user.uid === photo.uploaderUid);
  const isFavorited = favoritedPhotoIds.has(photo.id);
  const hasUpscaled = Boolean(photo.upscaledUrl);
  const showingOriginal = qualityView === 'original' && hasUpscaled;
  const activeMediaUrl = showingOriginal ? photo.imageUrl : getBestMediaUrl(photo);
  const activeDims = showingOriginal
    ? { width: photo.width, height: photo.height }
    : getBestMediaDimensions(photo);
  const activeQualityLabel = showingOriginal ? 'Original' : getQualityBadgeLabel(photo);

  const rotateLeft = () =>
    setRotationDeg((prev) => ((prev + 270) % 360) as 0 | 90 | 180 | 270);
  const rotateRight = () =>
    setRotationDeg((prev) => ((prev + 90) % 360) as 0 | 90 | 180 | 270);

  const goPrev = () => {
    if (photos.length <= 1 || currentIndex === -1) return;
    onSelectPhoto(photos[(currentIndex - 1 + photos.length) % photos.length]);
  };

  const goNext = () => {
    if (photos.length <= 1 || currentIndex === -1) return;
    onSelectPhoto(photos[(currentIndex + 1) % photos.length]);
  };

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setActionError('');
    try {
      await downloadSinglePhoto(photo, showingOriginal);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to download photograph.');
    } finally {
      setDownloading(false);
    }
  };

  const handleUpscaleMedia = async () => {
    if (!user || isPreviewOnly || upscaling || (!isAdmin && !isUploader)) return;
    setUpscaling(true);
    setUpscaleProgress(photo.mediaType === 'video' ? 5 : 40);
    setActionError('');
    try {
      await upscaleExistingMediaItem({
        user,
        photo,
        targetPreset: 'uhd',
        onProgress: (pct) => setUpscaleProgress(pct),
      });
      setQualityView('best');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to upscale media to highest quality.'
      );
    } finally {
      setUpscaling(false);
    }
  };

  const handleToggleFeatured = async () => {
    if (!user || !isAdmin || isPreviewOnly || togglingFeatured) return;
    setTogglingFeatured(true);
    setActionError('');
    try {
      await togglePhotoFeatured({
        photoId: photo.id,
        isFeatured: !photo.isFeatured,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update Couple’s Pick.');
    } finally {
      setTogglingFeatured(false);
    }
  };

  const handleUpdateFocalPosition = async (focalPosition: FocalPosition) => {
    if (!user || isPreviewOnly || savingFocal || (!isAdmin && !isUploader)) return;
    setSavingFocal(true);
    setActionError('');
    try {
      await updatePhotoFocalPosition({
        photoId: photo.id,
        focalPosition,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to adjust grid framing.');
    } finally {
      setSavingFocal(false);
    }
  };

  const handleUseInHero = async () => {
    if (!user || !isAdmin || !album || settingHero) return;
    setSettingHero(true);
    setActionError('');
    setHeroNotice('');
    try {
      if (photo.mediaType === 'video') {
        await updateAlbumHeroMedia({
          album,
          heroMediaType: 'video',
          heroVideoUrl: activeMediaUrl,
          heroFocalPosition: photo.focalPosition || 'top',
        });
        setHeroNotice('Set as Hero Video');
      } else {
        await updateAlbumHeroMedia({
          album,
          heroMediaType: 'photo',
          coverImageUrl: activeMediaUrl,
          heroFocalPosition: photo.focalPosition || 'top',
        });
        setHeroNotice('Set as Hero Picture');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update hero showcase.');
    } finally {
      setSettingHero(false);
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tagInput.trim().slice(0, FIELD_LIMITS.TAG_MAX);
    if (!user || isPreviewOnly || !clean || savingTags) return;
    const currentTags = photo.taggedNames || [];
    if (currentTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTagInput('');
      return;
    }
    if (currentTags.length >= FIELD_LIMITS.MAX_TAGS) {
      setActionError(`Up to ${FIELD_LIMITS.MAX_TAGS} guests can be tagged per moment.`);
      return;
    }
    setSavingTags(true);
    setActionError('');
    try {
      await updatePhotoTags({
        photoId: photo.id,
        taggedNames: [...currentTags, clean],
      });
      setTagInput('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to add guest tag.');
    } finally {
      setSavingTags(false);
    }
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    if (!user || isPreviewOnly || savingTags) return;
    const currentTags = photo.taggedNames || [];
    setSavingTags(true);
    setActionError('');
    try {
      await updatePhotoTags({
        photoId: photo.id,
        taggedNames: currentTags.filter((t) => t !== tagToRemove),
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to remove guest tag.');
    } finally {
      setSavingTags(false);
    }
  };

  const handleCommentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || isPreviewOnly || !commentBody.trim() || postingComment) return;
    setPostingComment(true);
    setActionError('');
    try {
      await postPhotoComment({
        user,
        photoId: photo.id,
        body: commentBody,
      });
      setCommentBody('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to post comment.');
    } finally {
      setPostingComment(false);
    }
  };

  const handleRemovalRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || isPreviewOnly || submittingRemoval) return;
    setSubmittingRemoval(true);
    setActionError('');
    try {
      await submitRemovalRequest({
        user,
        photo,
        reason: removalReason,
      });
      setShowRequestForm(false);
      setRemovalReason('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not submit removal request.');
    } finally {
      setSubmittingRemoval(false);
    }
  };

  const handleAdminDirectDelete = async () => {
    if (!user || !isAdmin || isPreviewOnly || actionBusy) return;
    setActionBusy(true);
    setActionError('');
    try {
      if (matchingRequest && matchingRequest.status === 'pending') {
        await approveRemovalRequest({
          adminUser: user,
          request: matchingRequest,
          adminNote: adminNote || 'Approved by host',
        });
      } else {
        await adminDeletePhotoDirect({ adminUser: user, photo });
      }
      handleCloseModal();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not remove photograph.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAdminDecline = async () => {
    if (!user || !isAdmin || !matchingRequest || actionBusy) return;
    setActionBusy(true);
    setActionError('');
    try {
      await declineRemovalRequest({
        adminUser: user,
        request: matchingRequest,
        adminNote: adminNote || 'Kept in album by host',
      });
      setAdminNote('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not decline request.');
    } finally {
      setActionBusy(false);
    }
  };

  const activeIntervalLabel =
    SLIDESHOW_INTERVALS.find((i) => i.ms === slideIntervalMs)?.label || '5s';

  return (
    <div
      ref={containerRef}
      className={`fixed inset-0 z-50 flex items-center justify-center ${
        slideshowActive
          ? 'bg-[#050505] p-0'
          : 'bg-black/85 backdrop-blur-xs p-0 md:p-6'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={slideshowActive ? 'Full-screen wedding slideshow' : 'Photo details and guest comments'}
    >
      <div
        className={`w-full overflow-hidden flex flex-col lg:flex-row ${
          slideshowActive
            ? 'h-full bg-[#050505] rounded-none border-0'
            : 'bg-white dark:bg-[#141416] h-full md:h-[88vh] md:max-w-6xl md:rounded-2xl border border-[#27272A]'
        }`}
      >
        {/* Left / Full-screen Media Viewer */}
        <div
          className={`relative flex-1 bg-[#050505] flex items-center justify-center overflow-hidden ${
            slideshowActive ? 'h-full w-full p-4' : 'min-h-[38vh] lg:min-h-0 p-3'
          }`}
        >
          {photo.mediaType === 'video' ? (
            <video
              key={`${photo.id}-${showingOriginal ? 'orig' : 'best'}`}
              src={activeMediaUrl}
              poster={photo.thumbnailUrl || undefined}
              controls
              autoPlay
              loop={videoLooping}
              playsInline
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
              {slideshowActive && outgoingSlide && (
                <div
                  key={`outgoing-${outgoingSlide.id}`}
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-0 transition-opacity duration-700"
                >
                  <img
                    src={outgoingSlide.url}
                    alt=""
                    className="max-h-full max-w-full object-contain select-none"
                  />
                </div>
              )}
              <div
                key={`stage-${photo.id}-${showingOriginal ? 'orig' : 'best'}`}
                className={`relative w-full h-full flex items-center justify-center ${
                  slideshowActive ? 'animate-cinematic-fade' : ''
                }`}
              >
                <div
                  className={`w-full h-full flex items-center justify-center ${
                    slideshowActive && rotationDeg === 0
                      ? `${currentIndex % 2 === 0 ? 'animate-ken-burns-a' : 'animate-ken-burns-b'} ${
                          slideshowPaused ? 'animate-ken-burns-paused' : ''
                        }`
                      : ''
                  }`}
                >
                  <ResilientImage
                    src={activeMediaUrl}
                    alt={photo.caption || 'Wedding moment'}
                    fallbackTitle={photo.caption}
                    className={`object-contain select-none transition-transform duration-300 ease-out ${
                      rotationDeg === 90
                        ? slideshowActive
                          ? 'rotate-90 max-w-[78vh] max-h-[78vw]'
                          : 'rotate-90 max-w-[60vh] max-h-[68vw] lg:max-w-[64vh] lg:max-h-[44vw]'
                        : rotationDeg === 180
                          ? 'rotate-180 max-h-full max-w-full'
                          : rotationDeg === 270
                            ? slideshowActive
                              ? 'rotate-[270deg] max-w-[78vh] max-h-[78vw]'
                              : 'rotate-[270deg] max-w-[60vh] max-h-[68vw] lg:max-w-[64vh] lg:max-h-[44vw]'
                            : 'rotate-0 max-h-full max-w-full'
                    }`}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Top Bar inside Media Stage */}
          {slideshowActive ? (
            <div className="absolute top-0 inset-x-0 bg-gradient-to-b from-black/80 via-black/40 to-transparent px-4 sm:px-6 py-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-white/90 min-w-0">
                <span className="font-medium text-white tabular-nums">
                  {currentIndex + 1} / {photos.length}
                </span>
                <span aria-hidden="true">·</span>
                <span>{CHAPTER_LABEL_MAP[photo.chapter]}</span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{photo.uploaderName}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div
                  className="hidden sm:inline-flex items-center bg-white/10 rounded-lg p-0.5"
                  role="group"
                  aria-label="Slideshow speed"
                >
                  {SLIDESHOW_INTERVALS.map((opt) => (
                    <button
                      key={opt.ms}
                      type="button"
                      onClick={() => setSlideIntervalMs(opt.ms)}
                      className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors tabular-nums ${
                        slideIntervalMs === opt.ms
                          ? 'bg-white text-[#18181B]'
                          : 'text-white/80 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {photo.mediaType === 'video' && (
                  <button
                    type="button"
                    onClick={() => setVideoLooping((prev) => !prev)}
                    aria-pressed={videoLooping}
                    aria-label={videoLooping ? 'Disable video looping' : 'Enable video looping'}
                    className={`h-10 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      videoLooping
                        ? 'bg-[#2D6A4F] text-white'
                        : 'bg-white/15 text-white hover:bg-white/25'
                    }`}
                  >
                    <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden md:inline">{videoLooping ? 'Loop On' : 'Loop Off'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setMusicEnabled((prev) => !prev)}
                  aria-pressed={musicEnabled}
                  aria-label={musicEnabled ? 'Mute ambient soundtrack' : 'Play ambient soundtrack'}
                  className={`h-10 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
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
                  onClick={() => void handleDownload()}
                  disabled={downloading}
                  aria-label="Download high-resolution photo"
                  className="h-10 px-3 rounded-lg bg-white/15 text-white hover:bg-white/25 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden md:inline">{downloading ? 'Saving...' : 'Download'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onToggleFavorite(photo)}
                  aria-label={isFavorited ? 'Remove from favorites' : 'Bookmark as favorite'}
                  className={`h-10 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    isFavorited
                      ? 'bg-[#E11D48] text-white'
                      : 'bg-white/15 text-white hover:bg-white/25'
                  }`}
                >
                  <Heart
                    className={`w-3.5 h-3.5 ${isFavorited ? 'fill-current' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="tabular-nums">{photo.favoritesCount}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSlideshowPaused((prev) => !prev)}
                  aria-pressed={slideshowPaused}
                  aria-label={slideshowPaused ? 'Resume slideshow auto-play' : 'Pause slideshow auto-play'}
                  className={`h-10 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    slideshowPaused
                      ? 'bg-white text-[#18181B] hover:bg-white/90'
                      : 'bg-white/15 text-white hover:bg-white/25'
                  }`}
                >
                  {slideshowPaused ? (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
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
                  onClick={exitSlideshow}
                  className="h-10 px-3.5 rounded-lg bg-white/15 text-white hover:bg-white/25 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Exit Slideshow</span>
                </button>

                <button
                  type="button"
                  onClick={handleCloseModal}
                  aria-label="Close lightbox"
                  className="w-10 h-10 rounded-lg bg-white/15 text-white flex items-center justify-center hover:bg-white/25 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="absolute top-4 inset-x-4 flex items-center justify-between gap-3 pointer-events-none">
              <div className="pointer-events-auto flex items-center gap-2">
                {photo.mediaType === 'video' ? (
                  <button
                    type="button"
                    onClick={() => setVideoLooping((prev) => !prev)}
                    aria-pressed={videoLooping}
                    aria-label={videoLooping ? 'Disable video looping' : 'Enable video looping'}
                    className={`h-10 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      videoLooping
                        ? 'bg-[#1B4332] text-white hover:bg-[#143326]'
                        : 'bg-black/70 text-white hover:bg-black'
                    }`}
                  >
                    <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
                    {videoLooping ? 'Loop On' : 'Loop Off'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={enterSlideshow}
                      className="h-10 px-3.5 rounded-lg bg-black/70 text-white text-xs font-medium inline-flex items-center gap-1.5 hover:bg-black transition-colors whitespace-nowrap"
                    >
                      <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Slideshow
                    </button>
                    <div
                      className="inline-flex items-center rounded-lg bg-black/70 overflow-hidden"
                      role="group"
                      aria-label="Rotate photograph"
                    >
                      <button
                        type="button"
                        onClick={rotateLeft}
                        aria-label="Rotate photograph 90 degrees left"
                        title="Rotate left"
                        className="h-10 w-9 text-white flex items-center justify-center hover:bg-black transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={rotateRight}
                        aria-label="Rotate photograph 90 degrees right"
                        title="Rotate right (R)"
                        className="h-10 px-2.5 text-white text-xs font-medium inline-flex items-center gap-1 hover:bg-black transition-colors tabular-nums whitespace-nowrap"
                      >
                        <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                        {rotationDeg !== 0 && <span>{rotationDeg}°</span>}
                      </button>
                    </div>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  disabled={downloading}
                  aria-label={photo.mediaType === 'video' ? 'Download video' : 'Download photograph'}
                  className="h-10 px-3 rounded-lg bg-black/70 text-white text-xs font-medium inline-flex items-center gap-1.5 hover:bg-black transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{downloading ? 'Saving...' : 'Download'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleCloseModal}
                aria-label="Close lightbox"
                className="pointer-events-auto lg:hidden w-10 h-10 rounded-lg bg-black/70 text-white flex items-center justify-center hover:bg-black transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          )}

          {hasPrev && (
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous photograph"
              className="absolute left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg bg-black/60 text-white flex items-center justify-center hover:bg-black transition-colors"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}

          {hasNext && (
            <button
              type="button"
              onClick={goNext}
              aria-label="Next photograph"
              className="absolute right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg bg-black/60 text-white flex items-center justify-center hover:bg-black transition-colors"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}

          {/* Bottom Caption Overlay in Slideshow Mode */}
          {slideshowActive && (
            <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-6 pt-12 pb-6">
              <div className="max-w-3xl mx-auto text-center space-y-2">
                <p className="font-serif text-xl sm:text-2xl md:text-3xl text-white leading-snug text-balance">
                  {photo.caption || 'Shared Wedding Moment'}
                </p>
                {photo.taggedNames && photo.taggedNames.length > 0 && (
                  <p className="text-xs text-white/85">
                    Featuring {photo.taggedNames.join(', ')}
                  </p>
                )}
                <p className="text-xs text-white/75 tabular-nums">
                  {photos.length <= 1
                    ? 'Single moment in view'
                    : slideshowPaused
                      ? 'Slideshow paused · Press Space or click Resume'
                      : `Auto-playing every ${activeIntervalLabel} · Next in ${secondsRemaining}s · Press Space to pause`}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Right: Metadata, Real-time Comments, and Removal Consent (Hidden in Slideshow Mode) */}
        {!slideshowActive && (
          <div className="w-full lg:w-[420px] xl:w-[440px] flex flex-col bg-white dark:bg-[#141416] border-t lg:border-t-0 lg:border-l border-[#E7E5E0] dark:border-[#27272A] max-h-[58vh] lg:max-h-none">
            <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[#E7E5E0] dark:border-[#27272A]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                  {currentIndex >= 0 && photos.length > 0 && (
                    <>
                      <span className="font-medium text-[#18181B] dark:text-[#F4F4F5] tabular-nums">
                        {currentIndex + 1} / {photos.length}
                      </span>
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <span>{CHAPTER_LABEL_MAP[photo.chapter]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{photo.uploaderName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {activeDims.width}×{activeDims.height}
                  </span>
                  {activeQualityLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-[#1B4332] dark:text-[#74C69D]">
                        {activeQualityLabel}
                      </span>
                    </>
                  )}
                </div>
                <p className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5] mt-2 leading-snug">
                  {photo.caption || 'Shared Wedding Moment'}
                </p>
                <div className="flex flex-wrap items-center gap-2.5 mt-3">
                  <button
                    type="button"
                    onClick={() => onToggleFavorite(photo)}
                    aria-pressed={isFavorited}
                    className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                      isFavorited
                        ? 'bg-[#FFF1F2] dark:bg-[#4C0519]/50 border-[#FECDD3] dark:border-[#9F1239] text-[#BE123C] dark:text-[#FDA4AF]'
                        : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
                    }`}
                  >
                    <Heart
                      className={`w-3.5 h-3.5 ${isFavorited ? 'fill-[#E11D48] text-[#E11D48]' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="tabular-nums">
                      {photo.favoritesCount} {photo.favoritesCount === 1 ? 'Like' : 'Likes'}
                    </span>
                  </button>

                  {photo.mediaType === 'video' ? (
                    <button
                      type="button"
                      onClick={() => setVideoLooping((prev) => !prev)}
                      aria-pressed={videoLooping}
                      aria-label={videoLooping ? 'Disable video looping' : 'Enable video looping'}
                      className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                        videoLooping
                          ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/30 border-[#B7D7C4] dark:border-[#2D6A4F] text-[#1B4332] dark:text-[#74C69D]'
                          : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
                      }`}
                    >
                      <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
                      {videoLooping ? 'Loop On' : 'Loop Off'}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={enterSlideshow}
                        className="h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                        Slideshow
                      </button>
                      <button
                        type="button"
                        onClick={rotateRight}
                        aria-label="Rotate photograph 90 degrees"
                        className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                          rotationDeg !== 0
                            ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/30 border-[#B7D7C4] dark:border-[#2D6A4F] text-[#1B4332] dark:text-[#74C69D]'
                            : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
                        }`}
                      >
                        <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                        {rotationDeg !== 0 ? `Rotate (${rotationDeg}°)` : 'Rotate'}
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleDownload()}
                    disabled={downloading}
                    className="h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                    {downloading ? 'Saving...' : hasUpscaled && !showingOriginal ? 'Save 4K' : 'Save'}
                  </button>

                  {!isPreviewOnly && user && (isAdmin || isUploader) && !hasUpscaled && (
                    <button
                      type="button"
                      onClick={() => void handleUpscaleMedia()}
                      disabled={upscaling}
                      className="h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 tabular-nums"
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      {upscaling
                        ? photo.mediaType === 'video'
                          ? `Upscaling ${upscaleProgress}%...`
                          : 'Upscaling 4K...'
                        : 'Upscale Quality'}
                    </button>
                  )}

                  {hasUpscaled && (
                    <button
                      type="button"
                      onClick={() =>
                        setQualityView((prev) => (prev === 'best' ? 'original' : 'best'))
                      }
                      aria-pressed={!showingOriginal}
                      className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                        !showingOriginal
                          ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/30 border-[#B7D7C4] dark:border-[#2D6A4F] text-[#1B4332] dark:text-[#74C69D]'
                          : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5]'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      {showingOriginal ? 'Original (View 4K)' : '4K UHD (Compare)'}
                    </button>
                  )}

                  {isAdmin && !isPreviewOnly && (
                    <button
                      type="button"
                      onClick={() => void handleToggleFeatured()}
                      disabled={togglingFeatured}
                      aria-pressed={Boolean(photo.isFeatured)}
                      className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                        photo.isFeatured
                          ? 'bg-[#FEF3C7] dark:bg-[#451A03]/60 border-[#FDE68A] dark:border-[#92400E] text-[#92400E] dark:text-[#FCD34D]'
                          : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332]'
                      }`}
                    >
                      <Star
                        className={`w-3.5 h-3.5 ${photo.isFeatured ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                      {photo.isFeatured ? "Couple's Pick" : "Pin Pick"}
                    </button>
                  )}

                  {isAdmin && album && (
                    <button
                      type="button"
                      onClick={() => void handleUseInHero()}
                      disabled={settingHero}
                      className="h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                      {settingHero
                        ? 'Updating...'
                        : heroNotice || (photo.mediaType === 'video' ? 'Set Hero Video' : 'Set Hero Picture')}
                    </button>
                  )}

                  <span className="text-xs text-[#71717A] dark:text-[#A1A1AA]">
                    {isPreviewOnly ? 'Preview' : formatTimestamp(photo.createdAtMs)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                aria-label="Close lightbox"
                className="hidden lg:flex w-10 h-10 shrink-0 rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] items-center justify-center transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Real-Time Comments, Framing & Guest Tagging */}
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
              {!isPreviewOnly && (isAdmin || isUploader) && (
                <div className="pb-4 border-b border-[#F2EFE9] dark:border-[#27272A] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5]">
                      Home Grid Framing
                    </h3>
                    <span className="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                      Adjust visible body region
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'top', label: 'Upper Body' },
                        { id: 'center', label: 'Center' },
                        { id: 'bottom', label: 'Lower Body' },
                      ] as const
                    ).map((opt) => {
                      const activeFocal = (photo.focalPosition || 'top') === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={savingFocal}
                          onClick={() => void handleUpdateFocalPosition(opt.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                            activeFocal
                              ? 'bg-[#1B4332] dark:bg-[#2D6A4F] border-[#1B4332] dark:border-[#2D6A4F] text-white'
                              : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {!isPreviewOnly && (
                <div className="pb-4 border-b border-[#F2EFE9] dark:border-[#27272A] space-y-2.5">
                  <h3 className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] flex items-center gap-2">
                    <Users
                      className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                      aria-hidden="true"
                    />
                    Who’s in This Moment?
                  </h3>

                  {photo.taggedNames && photo.taggedNames.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#27272A] dark:text-[#D4D4D8]">
                      {photo.taggedNames.map((name) => (
                        <span key={name} className="inline-flex items-center gap-1">
                          <span>{name}</span>
                          {user && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveTag(name)}
                              disabled={savingTags}
                              aria-label={`Remove ${name} tag`}
                              className="text-[#71717A] hover:text-[#991B1B] dark:hover:text-[#FCA5A5] transition-colors"
                            >
                              <X className="w-3 h-3" aria-hidden="true" />
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#71717A] dark:text-[#A1A1AA]">
                      No guests tagged yet.
                    </p>
                  )}

                  {user && (photo.taggedNames?.length || 0) < FIELD_LIMITS.MAX_TAGS && (
                    <form onSubmit={handleAddTag} className="flex items-center gap-2">
                      <input
                        type="text"
                        value={tagInput}
                        onChange={(e) => setTagInput(e.target.value.slice(0, FIELD_LIMITS.TAG_MAX))}
                        placeholder="Tag a friend (e.g. Sophia)..."
                        aria-label="Tag a guest in this moment"
                        className="flex-1 min-w-0 h-8 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] px-2.5 text-xs text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
                      />
                      <button
                        type="submit"
                        disabled={!tagInput.trim() || savingTags}
                        className="h-8 px-3 rounded-lg bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                      >
                        {savingTags ? 'Saving...' : 'Tag'}
                      </button>
                    </form>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] flex items-center gap-2">
                  <MessageSquare
                    className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                    aria-hidden="true"
                  />
                  Guest Notes ({isPreviewOnly ? 0 : comments.length})
                </h3>
              </div>

              {!user ? (
                <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-4 text-xs text-[#52525B] dark:text-[#A1A1AA] space-y-3">
                  <p>
                    Sign in with Google to view live guest comments and leave your own note on
                    this photograph.
                  </p>
                  <button
                    type="button"
                    onClick={onRequireSignIn}
                    className="px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors"
                  >
                    Sign In to Comment
                  </button>
                </div>
              ) : isPreviewOnly ? (
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed py-2">
                  Official highlights are shown in preview mode. Once published to the live album by
                  the hosts, guests can favorite and comment in real time.
                </p>
              ) : comments.length === 0 ? (
                <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] py-4">
                  No guest notes yet. Share the first memory on this photograph.
                </p>
              ) : (
                <ul className="space-y-3">
                  {comments.map((c) => (
                    <li
                      key={c.id}
                      className="pb-3 border-b border-[#F2EFE9] dark:border-[#27272A] last:border-b-0 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-medium text-[#18181B] dark:text-[#F4F4F5]">
                            {c.authorName}
                          </span>
                          <span aria-hidden="true" className="text-[#A1A1AA]">
                            ·
                          </span>
                          <span className="text-[#71717A] dark:text-[#A1A1AA]">
                            {formatTimestamp(c.createdAtMs)}
                          </span>
                        </div>
                        <p className="text-sm text-[#27272A] dark:text-[#D4D4D8] mt-1 leading-relaxed break-words">
                          {c.body}
                        </p>
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() =>
                            void adminDeleteComment({ photoId: photo.id, commentId: c.id }).catch(
                              (err) => {
                                setActionError(
                                  err instanceof Error ? err.message : 'Could not remove comment.'
                                );
                              }
                            )
                          }
                          aria-label="Remove comment"
                          className="p-1.5 text-[#71717A] hover:text-[#991B1B] dark:hover:text-[#FCA5A5] rounded transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Comment Composer + Removal Consent Footer */}
            <div className="border-t border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] px-6 py-4 space-y-4">
              {user && !isPreviewOnly && (
                <form onSubmit={handleCommentSubmit} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value.slice(0, FIELD_LIMITS.COMMENT_MAX))}
                    placeholder="Add a guestbook note..."
                    aria-label="Add a guestbook note"
                    className="flex-1 min-w-0 h-10 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
                  />
                  <button
                    type="submit"
                    disabled={!commentBody.trim() || postingComment}
                    aria-label="Post note"
                    className="h-10 px-4 bg-[#1B4332] dark:bg-[#2D6A4F] text-white text-xs font-medium rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    Post
                  </button>
                </form>
              )}

              {/* Admin Consent & Removal Policy Block */}
              {!isPreviewOnly && (
                <div className="pt-2 border-t border-[#E7E5E0] dark:border-[#27272A] space-y-2.5">
                  {photo.status === 'removal_requested' && (
                    <div className="flex items-center gap-2 text-xs text-[#92400E] dark:text-[#FCD34D]">
                      <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Removal requested · Awaiting wedding host consent</span>
                    </div>
                  )}

                  {isAdmin ? (
                    <div className="space-y-2">
                      {photo.status === 'removal_requested' && matchingRequest && (
                        <div className="text-xs text-[#52525B] dark:text-[#A1A1AA] bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-lg p-3 space-y-2">
                          <p className="font-medium text-[#18181B] dark:text-[#F4F4F5]">
                            Removal Consent Requested by {matchingRequest.requestedByName}
                          </p>
                          <p className="text-[#52525B] dark:text-[#A1A1AA]">
                            Reason: “{matchingRequest.reason}”
                          </p>
                          <input
                            type="text"
                            value={adminNote}
                            onChange={(e) =>
                              setAdminNote(e.target.value.slice(0, FIELD_LIMITS.ADMIN_NOTE_MAX))
                            }
                            placeholder="Optional host note..."
                            className="w-full h-9 rounded-md border border-[#E7E5E0] dark:border-[#27272A] px-2.5 text-xs bg-[#FAF9F6] dark:bg-[#1C1C20] text-[#18181B] dark:text-[#F4F4F5]"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleAdminDirectDelete}
                              disabled={actionBusy}
                              className="px-3 py-1.5 text-xs font-medium bg-[#991B1B] text-white rounded-md hover:bg-[#7F1D1D] disabled:opacity-50 whitespace-nowrap"
                            >
                              Consent & Remove
                            </button>
                            <button
                              type="button"
                              onClick={handleAdminDecline}
                              disabled={actionBusy}
                              className="px-3 py-1.5 text-xs font-medium bg-[#F5F3EE] dark:bg-[#1C1C20] text-[#18181B] dark:text-[#F4F4F5] rounded-md hover:bg-[#E7E5E0] dark:hover:bg-[#27272A] disabled:opacity-50 whitespace-nowrap"
                            >
                              Decline & Keep
                            </button>
                          </div>
                        </div>
                      )}

                      {photo.status === 'active' && (
                        <button
                          type="button"
                          onClick={handleAdminDirectDelete}
                          disabled={actionBusy}
                          className="text-xs font-medium text-[#991B1B] dark:text-[#FCA5A5] hover:underline inline-flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          {photo.mediaType === 'video' ? 'Remove Video (Host Admin)' : 'Remove Photo (Host Admin)'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-[#52525B] dark:text-[#A1A1AA] inline-flex items-center gap-1.5">
                          <Lock
                            className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                            aria-hidden="true"
                          />
                          Removal requires host consent
                        </span>

                        {user && isUploader && photo.status === 'active' && !showRequestForm && (
                          <button
                            type="button"
                            onClick={() => setShowRequestForm(true)}
                            className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:underline whitespace-nowrap shrink-0"
                          >
                            Request Removal
                          </button>
                        )}
                      </div>

                      {showRequestForm && (
                        <form onSubmit={handleRemovalRequestSubmit} className="space-y-2 pt-1">
                          <input
                            type="text"
                            value={removalReason}
                            onChange={(e) =>
                              setRemovalReason(e.target.value.slice(0, FIELD_LIMITS.REASON_MAX))
                            }
                            placeholder="Reason for requesting removal (e.g. duplicate shot)..."
                            required
                            minLength={FIELD_LIMITS.REASON_MIN}
                            className="w-full h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setShowRequestForm(false)}
                              className="px-3 py-1.5 text-xs text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={
                                submittingRemoval || removalReason.trim().length < FIELD_LIMITS.REASON_MIN
                              }
                              className="px-3.5 py-1.5 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-md hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50"
                            >
                              {submittingRemoval ? 'Sending...' : 'Send Consent Request'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {actionError && (
                    <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5]">{actionError}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
