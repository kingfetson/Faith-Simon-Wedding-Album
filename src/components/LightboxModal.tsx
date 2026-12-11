import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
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
  SlidersHorizontal,
  SmilePlus,
  Sparkles,
  Star,
  Trash2,
  Upload,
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
  formatFriendlyError,
  postPhotoComment,
  restorePhotoMediaInPlace,
  submitRemovalRequest,
  togglePhotoFeatured,
  togglePhotoReaction,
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
  PHOTO_COMMENT_REACTIONS,
  type AlbumRecord,
  type CommentReactionKey,
  type CommentRecord,
  type FocalPosition,
  type PhotoReactionRecord,
  type PhotoRecord,
  type RemovalRequestRecord,
} from '../types/album';
import { ambientAudio } from '../utils/ambientAudio';
import {
  getFilterOpacityClass,
  PHOTO_FILTER_MAP,
  PHOTO_FILTER_PRESETS,
  type PhotoFilterId,
} from '../utils/photoFilters';
import { ResilientImage } from './ResilientImage';
import { ResilientVideo } from './ResilientVideo';

interface LightboxModalProps {
  photo: PhotoRecord | null;
  photos: PhotoRecord[];
  album?: AlbumRecord;
  user: User | null;
  isAdmin: boolean;
  favoritedPhotoIds: Set<string>;
  matchingRequest?: RemovalRequestRecord;
  initialSlideshow?: boolean;
  initialFilterId?: PhotoFilterId;
  onToggleFavorite: (photo: PhotoRecord, origin?: { x: number; y: number }) => void;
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
  initialFilterId = 'original',
  onToggleFavorite,
  onSelectPhoto,
  onClose,
  onRequireSignIn,
}: LightboxModalProps) {
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [reactions, setReactions] = useState<PhotoReactionRecord[]>([]);
  const [togglingReactionKeys, setTogglingReactionKeys] = useState<Set<string>>(() => new Set());
  const [openReactionMenuCommentId, setOpenReactionMenuCommentId] = useState<string | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const commentInputRef = useRef<HTMLInputElement | null>(null);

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
  const [mediaFailed, setMediaFailed] = useState(false);
  const [restoringMedia, setRestoringMedia] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState(0);
  const [restoreStage, setRestoreStage] = useState('');
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [slideshowActive, setSlideshowActive] = useState(false);
  const [slideshowPaused, setSlideshowPaused] = useState(false);
  const [slideIntervalMs, setSlideIntervalMs] = useState<number>(5000);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(5);
  const [musicEnabled, setMusicEnabled] = useState(false);
  const [videoLooping, setVideoLooping] = useState(true);
  const [rotationDeg, setRotationDeg] = useState<0 | 90 | 180 | 270>(0);
  const [activeFilterId, setActiveFilterId] = useState<PhotoFilterId>('original');
  const [filterIntensity, setFilterIntensity] = useState<number>(1);
  const [showFiltersPanel, setShowFiltersPanel] = useState(false);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [outgoingSlide, setOutgoingSlide] = useState<{ id: string; url: string; caption: string } | null>(null);
  const prevSlideRef = useRef<{ id: string; url: string; caption: string } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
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
      setActiveFilterId('original');
      setFilterIntensity(1);
      setShowFiltersPanel(false);
      setComparingOriginal(false);
      ambientAudio.stop('lightbox');
    }
  }, [Boolean(photo), initialSlideshow]);

  useEffect(() => {
    if (photo && initialFilterId && initialFilterId !== 'original') {
      setActiveFilterId(initialFilterId);
      setFilterIntensity(1);
    }
  }, [Boolean(photo), initialFilterId]);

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
    setComparingOriginal(false);
    setOpenReactionMenuCommentId(null);
    setMediaFailed(false);
    setRestoringMedia(false);
    setRestoreProgress(0);
    setRestoreStage('');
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

  const isVideoSlide = photo?.mediaType === 'video';

  useEffect(() => {
    if (!slideshowActive || !isVideoSlide) return;
    const vid = videoRef.current;
    if (!vid) return;
    if (slideshowPaused) {
      vid.pause();
    } else {
      void vid.play().catch(() => {});
    }
  }, [slideshowActive, slideshowPaused, photoId, isVideoSlide]);

  useEffect(() => {
    if (!photoId || !slideshowActive || slideshowPaused || photos.length <= 1 || isVideoSlide) {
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
  }, [photoId, isVideoSlide, photos.length, slideshowActive, slideshowPaused, slideIntervalMs]);

  const canReadComments = Boolean(user || album?.publicReadEnabled);

  useEffect(() => {
    if (!photoId || !canReadComments || isPreviewOnly) {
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
        const code = (error as { code?: string } | null)?.code;
        if (!user && code === 'permission-denied') {
          setComments([]);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [photoId, user, canReadComments, isPreviewOnly]);

  useEffect(() => {
    if (!photoId || !canReadComments || isPreviewOnly) {
      setReactions([]);
      return;
    }

    const path = `photos/${photoId}/reactions`;
    const reactionsQuery = query(
      collection(db, 'photos', photoId, 'reactions'),
      limit(200)
    );

    const unsubscribe = onSnapshot(
      reactionsQuery,
      (snapshot) => {
        const items: PhotoReactionRecord[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            photoId: String(d.photoId || photoId),
            commentId: String(d.commentId || ''),
            emojiKey: (d.emojiKey || 'cheers') as CommentReactionKey,
            userUid: String(d.userUid || ''),
            userName: String(d.userName || 'Guest'),
            createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
          };
        });
        setReactions(items);
      },
      (error) => {
        const code = (error as { code?: string } | null)?.code;
        if (!user && code === 'permission-denied') {
          setReactions([]);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [photoId, user, canReadComments, isPreviewOnly]);

  const reactionsByTarget = useMemo(() => {
    const map = new Map<
      string,
      Record<CommentReactionKey, { count: number; reactedByMe: boolean; names: string[] }>
    >();

    const ensureBucket = (targetKey: string) => {
      let existing = map.get(targetKey);
      if (!existing) {
        existing = {
          cheers: { count: 0, reactedByMe: false, names: [] },
          clap: { count: 0, reactedByMe: false, names: [] },
          tears: { count: 0, reactedByMe: false, names: [] },
          heart: { count: 0, reactedByMe: false, names: [] },
          sparkle: { count: 0, reactedByMe: false, names: [] },
          party: { count: 0, reactedByMe: false, names: [] },
        };
        map.set(targetKey, existing);
      }
      return existing;
    };

    for (const r of reactions) {
      const targetKey = r.commentId || 'photo';
      const bucket = ensureBucket(targetKey);
      const entry = bucket[r.emojiKey];
      if (!entry) continue;
      entry.count += 1;
      if (r.userName) {
        entry.names.push(r.userName);
      }
      if (user && r.userUid === user.uid) {
        entry.reactedByMe = true;
      }
    }

    return map;
  }, [reactions, user]);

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
  const activeFilterPreset = PHOTO_FILTER_MAP[activeFilterId] || PHOTO_FILTER_MAP.original;
  const isFilterApplied =
    photo.mediaType !== 'video' &&
    activeFilterId !== 'original' &&
    filterIntensity > 0.01;
  const showFilteredLayer = isFilterApplied && !comparingOriginal;
  const filterOpacityClass = getFilterOpacityClass(filterIntensity);
  const imageOrientationClass =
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
          : 'rotate-0 max-h-full max-w-full';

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
      await downloadSinglePhoto(
        photo,
        showingOriginal,
        photo.mediaType === 'video'
          ? undefined
          : {
              filterId: activeFilterId,
              filterIntensity,
              rotationDeg,
            }
      );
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

  const handleRestoreFileSelected = async (file?: File) => {
    if (!file || !user || isPreviewOnly || restoringMedia || (!isAdmin && !isUploader)) return;
    setRestoringMedia(true);
    setRestoreProgress(5);
    setRestoreStage('Preparing media...');
    setActionError('');
    try {
      await restorePhotoMediaInPlace({
        user,
        photo,
        file,
        onProgress: (pct) => setRestoreProgress(pct),
        onStage: (stage) => setRestoreStage(stage),
      });
      setMediaFailed(false);
    } catch (err) {
      setActionError(formatFriendlyError(err, 'Unable to restore media file.'));
    } finally {
      setRestoringMedia(false);
      setRestoreProgress(0);
      setRestoreStage('');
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

  const handleToggleReaction = async (
    commentId: string,
    emojiKey: CommentReactionKey
  ) => {
    if (isPreviewOnly) return;
    if (!user) {
      onRequireSignIn();
      return;
    }
    const targetKey = commentId || 'photo';
    const stateKey = `${targetKey}_${emojiKey}`;
    if (togglingReactionKeys.has(stateKey)) return;

    const currentlyReacted = Boolean(
      reactionsByTarget.get(targetKey)?.[emojiKey]?.reactedByMe
    );

    setTogglingReactionKeys((prev) => new Set(prev).add(stateKey));
    setActionError('');
    try {
      await togglePhotoReaction({
        user,
        photoId: photo.id,
        commentId,
        emojiKey,
        currentlyReacted,
      });
      if (commentId) {
        setOpenReactionMenuCommentId((curr) => (curr === commentId ? null : curr));
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save reaction.');
    } finally {
      setTogglingReactionKeys((prev) => {
        const next = new Set(prev);
        next.delete(stateKey);
        return next;
      });
    }
  };

  const handleInsertEmojiIntoNote = (emoji: string) => {
    setCommentBody((prev) => {
      const next = prev && !/\s$/.test(prev) ? `${prev} ${emoji}` : `${prev}${emoji}`;
      return next.slice(0, FIELD_LIMITS.COMMENT_MAX);
    });
    commentInputRef.current?.focus();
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
          photo,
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
            <ResilientVideo
              ref={videoRef}
              key={`${photo.id}-${showingOriginal ? 'orig' : 'best'}-${activeMediaUrl}`}
              src={activeMediaUrl}
              poster={photo.thumbnailUrl || undefined}
              fallbackTitle={photo.caption}
              controls
              autoPlay
              loop={slideshowActive && photos.length > 1 ? false : videoLooping}
              onEnded={() => {
                if (slideshowActive && !slideshowPaused && photos.length > 1) {
                  goNext();
                }
              }}
              onErrorStateChange={setMediaFailed}
              playsInline
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
              {slideshowActive && outgoingSlide && (
                <div
                  key={`outgoing-${outgoingSlide.id}`}
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center pointer-events-none animate-cinematic-fade-out"
                >
                  <ResilientImage
                    src={outgoingSlide.url}
                    alt=""
                    silentError
                    className="max-h-full max-w-full object-contain select-none"
                  />
                  {showFilteredLayer && (
                    <ResilientImage
                      src={outgoingSlide.url}
                      alt=""
                      silentError
                      className={`pointer-events-none absolute inset-0 m-auto max-h-full max-w-full object-contain select-none ${activeFilterPreset.previewClass} ${filterOpacityClass}`}
                    />
                  )}
                </div>
              )}
              <div
                key={`stage-${photo.id}-${showingOriginal ? 'orig' : 'best'}`}
                className={`relative w-full h-full flex items-center justify-center ${
                  slideshowActive ? 'animate-cinematic-fade' : ''
                }`}
              >
                <div
                  className={`relative w-full h-full flex items-center justify-center ${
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
                    onErrorStateChange={setMediaFailed}
                    className={`object-contain select-none transition-transform duration-300 ease-out ${imageOrientationClass}`}
                  />
                  {showFilteredLayer && (
                    <ResilientImage
                      src={activeMediaUrl}
                      alt=""
                      silentError
                      className={`pointer-events-none absolute inset-0 m-auto object-contain select-none transition-all duration-300 ease-out ${imageOrientationClass} ${activeFilterPreset.previewClass} ${filterOpacityClass}`}
                    />
                  )}
                </div>
              </div>
              {showFilteredLayer && activeFilterPreset.vignetteClass && (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 ${activeFilterPreset.vignetteClass} ${filterOpacityClass}`}
                />
              )}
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

                {photo.mediaType === 'video' ? (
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
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowFiltersPanel((prev) => !prev)}
                    aria-pressed={showFiltersPanel || isFilterApplied}
                    aria-label="Toggle photo filters"
                    className={`h-10 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      showFiltersPanel || isFilterApplied
                        ? 'bg-[#2D6A4F] text-white'
                        : 'bg-white/15 text-white hover:bg-white/25'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden md:inline">
                      {isFilterApplied ? activeFilterPreset.label : 'Filters'}
                    </span>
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
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    onToggleFavorite(photo, {
                      x: rect.left + rect.width / 2,
                      y: rect.top + rect.height / 2,
                    });
                  }}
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
                    <button
                      type="button"
                      onClick={() => setShowFiltersPanel((prev) => !prev)}
                      aria-pressed={showFiltersPanel || isFilterApplied}
                      aria-label="Toggle Vintage, Sepia & film photo filters"
                      className={`h-10 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                        showFiltersPanel || isFilterApplied
                          ? 'bg-[#1B4332] text-white hover:bg-[#143326]'
                          : 'bg-black/70 text-white hover:bg-black'
                      }`}
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isFilterApplied ? activeFilterPreset.label : 'Filters'}</span>
                    </button>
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

          {/* Interactive Darkroom Filter Drawer (Vintage, Sepia & Film Tones) */}
          {photo.mediaType !== 'video' && showFiltersPanel && (
            <div
              className={
                slideshowActive
                  ? 'absolute top-[74px] inset-x-4 mx-auto max-w-2xl z-20 rounded-xl bg-black/85 backdrop-blur-md border border-white/15 px-4 py-3 shadow-2xl space-y-2.5'
                  : 'absolute bottom-3 inset-x-3 z-20 rounded-xl bg-black/85 backdrop-blur-md border border-white/15 px-3.5 py-3 shadow-2xl space-y-2.5'
              }
              role="region"
              aria-label="Lightbox photo filters"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-white">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#74C69D]" aria-hidden="true" />
                  <span className="font-medium">Photo Filters</span>
                  <span aria-hidden="true" className="text-white/40">
                    ·
                  </span>
                  <span className="text-white/85 tabular-nums">
                    {activeFilterPreset.label}
                    {isFilterApplied ? ` ${Math.round(filterIntensity * 100)}%` : ''}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {isFilterApplied && (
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
                          ? 'bg-white border-white text-[#18181B]'
                          : 'bg-white/10 border-white/20 text-white hover:bg-white/20'
                      }`}
                    >
                      <Eye className="w-3 h-3" aria-hidden="true" />
                      {comparingOriginal ? 'Showing Original' : 'Hold to Compare'}
                    </button>
                  )}

                  {activeFilterId !== 'original' && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveFilterId('original');
                        setFilterIntensity(1);
                        setComparingOriginal(false);
                      }}
                      className="px-2 py-1 text-[11px] font-medium text-white/80 hover:text-white whitespace-nowrap transition-colors"
                    >
                      Reset
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowFiltersPanel(false)}
                    aria-label="Hide photo filters"
                    className="w-7 h-7 rounded-md text-white/75 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div
                className="flex items-start gap-2.5 overflow-x-auto pb-1 pt-0.5"
                role="radiogroup"
                aria-label="Choose a photo filter"
              >
                {PHOTO_FILTER_PRESETS.map((preset) => {
                  const isActive = activeFilterId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      onClick={() => {
                        setActiveFilterId(preset.id);
                        if (preset.id === 'original') {
                          setFilterIntensity(1);
                        } else if (activeFilterId === 'original' || filterIntensity <= 0.05) {
                          setFilterIntensity(1);
                        }
                      }}
                      className="w-14 shrink-0 flex flex-col items-center gap-1 group focus:outline-none"
                    >
                      <span
                        className={`w-14 h-14 rounded-lg overflow-hidden bg-[#18181B] block transition-all ${
                          isActive
                            ? 'ring-2 ring-[#74C69D] ring-offset-2 ring-offset-black'
                            : 'border border-white/20 group-hover:border-white/60'
                        }`}
                      >
                        <ResilientImage
                          src={activeMediaUrl}
                          alt=""
                          silentError
                          className={`w-full h-full object-cover ${preset.previewClass}`}
                        />
                      </span>
                      <span
                        className={`text-[11px] leading-tight whitespace-nowrap transition-colors ${
                          isActive
                            ? 'font-semibold text-[#74C69D]'
                            : 'font-medium text-white/80 group-hover:text-white'
                        }`}
                      >
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>

              {activeFilterId !== 'original' && (
                <label className="flex items-center gap-2.5 text-xs text-white/85 pt-0.5">
                  <span className="text-[11px] font-medium whitespace-nowrap">
                    Filter Strength
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(filterIntensity * 100)}
                    onChange={(e) => setFilterIntensity(Number(e.target.value) / 100)}
                    aria-label="Lightbox filter strength percentage"
                    className="flex-1 max-w-xs accent-[#74C69D]"
                  />
                  <span className="w-10 text-right tabular-nums text-[11px] font-medium text-white">
                    {Math.round(filterIntensity * 100)}%
                  </span>
                </label>
              )}
            </div>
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
                      : photo.mediaType === 'video'
                        ? 'Playing video clip · Advances when finished · Press Space to pause'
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
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      onToggleFavorite(photo, {
                        x: rect.left + rect.width / 2,
                        y: rect.top + rect.height / 2,
                      });
                    }}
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
                      <button
                        type="button"
                        onClick={() => setShowFiltersPanel((prev) => !prev)}
                        aria-pressed={showFiltersPanel || isFilterApplied}
                        className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                          showFiltersPanel || isFilterApplied
                            ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/30 border-[#B7D7C4] dark:border-[#2D6A4F] text-[#1B4332] dark:text-[#74C69D]'
                            : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
                        }`}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                        {isFilterApplied ? `Filter: ${activeFilterPreset.label}` : 'Filters'}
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
                    {downloading
                      ? 'Saving...'
                      : isFilterApplied
                        ? `Save ${activeFilterPreset.label}`
                        : hasUpscaled && !showingOriginal
                          ? 'Save 4K'
                          : 'Save'}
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
              {mediaFailed && !isPreviewOnly && photo.imageUrl.startsWith('/api/uploads/') && (
                <div className="rounded-xl border border-[#F59E0B]/40 bg-[#FFFBEB] dark:bg-[#451A03]/40 p-4 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="w-4 h-4 text-[#B45309] dark:text-[#FCD34D] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 space-y-1">
                      <p className="text-xs font-semibold text-[#92400E] dark:text-[#FDE68A]">
                        Media file missing after republish
                      </p>
                      <p className="text-[11px] leading-relaxed text-[#78350F] dark:text-[#FDE68A]/85">
                        {photo.mediaType === 'video'
                          ? 'This video was uploaded before permanent cloud storage was enabled. Re-upload the clip here to restore playback while preserving its likes and comments.'
                          : 'This photograph was uploaded before permanent cloud storage was enabled. Re-upload the image here to restore it while preserving its likes and comments.'}
                      </p>
                    </div>
                  </div>

                  {user && (isAdmin || isUploader) ? (
                    <div className="pt-0.5">
                      <input
                        ref={restoreInputRef}
                        type="file"
                        accept={
                          photo.mediaType === 'video'
                            ? 'video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov'
                            : 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif'
                        }
                        onChange={(e) => {
                          void handleRestoreFileSelected(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={restoringMedia}
                        onClick={() => restoreInputRef.current?.click()}
                        className="h-9 px-3.5 rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors tabular-nums"
                      >
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        {restoringMedia
                          ? `${restoreStage || 'Restoring...'} ${restoreProgress > 0 ? `${restoreProgress}%` : ''}`
                          : photo.mediaType === 'video'
                            ? 'Restore Video File'
                            : 'Restore Photo File'}
                      </button>
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#78350F]/90 dark:text-[#FDE68A]/75">
                      Sign in as the uploader or host admin to restore this file in place.
                    </p>
                  )}
                </div>
              )}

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

              {canReadComments && !isPreviewOnly && (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick moment reactions">
                  {PHOTO_COMMENT_REACTIONS.map((preset) => {
                    const stat = reactionsByTarget.get('photo')?.[preset.key];
                    const count = stat?.count || 0;
                    const reacted = Boolean(stat?.reactedByMe);
                    const stateKey = `photo_${preset.key}`;
                    const busy = togglingReactionKeys.has(stateKey);
                    const tooltip =
                      stat && stat.names.length > 0
                        ? `${preset.label} · ${stat.names.slice(0, 6).join(', ')}${stat.names.length > 6 ? ` +${stat.names.length - 6}` : ''}`
                        : `React with ${preset.label}`;
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleReaction('', preset.key)}
                        aria-pressed={reacted}
                        aria-label={`${preset.label} reaction (${count})`}
                        title={tooltip}
                        className={`h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 tabular-nums disabled:opacity-60 ${
                          reacted
                            ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/40 border-[#1B4332]/40 dark:border-[#74C69D]/50 text-[#1B4332] dark:text-[#A7F3D0]'
                            : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#D4D4D8] hover:border-[#C9A96E] dark:hover:border-[#D4B475]'
                        }`}
                      >
                        <span aria-hidden="true" className="text-sm leading-none">
                          {preset.emoji}
                        </span>
                        {count > 0 && <span>{count}</span>}
                      </button>
                    );
                  })}
                </div>
              )}

              {!canReadComments ? (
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
                  No guest notes yet. {user ? 'Leave a quick reaction above or share the first memory below.' : 'Sign in to leave the first note.'}
                </p>
              ) : (
                <ul className="space-y-3">
                  {comments.map((c) => {
                    const commentBucket = reactionsByTarget.get(c.id);
                    const activePresets = PHOTO_COMMENT_REACTIONS.filter(
                      (p) => (commentBucket?.[p.key]?.count || 0) > 0
                    );
                    const pickerOpen = openReactionMenuCommentId === c.id;

                    return (
                      <li
                        key={c.id}
                        className="pb-3 border-b border-[#F2EFE9] dark:border-[#27272A] last:border-b-0 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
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

                          {(activePresets.length > 0 || user) && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              {activePresets.map((preset) => {
                                const stat = commentBucket?.[preset.key];
                                const count = stat?.count || 0;
                                const reacted = Boolean(stat?.reactedByMe);
                                const stateKey = `${c.id}_${preset.key}`;
                                const busy = togglingReactionKeys.has(stateKey);
                                const tooltip =
                                  stat && stat.names.length > 0
                                    ? `${preset.label} · ${stat.names.slice(0, 5).join(', ')}`
                                    : preset.label;
                                return (
                                  <button
                                    key={preset.key}
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleToggleReaction(c.id, preset.key)}
                                    aria-pressed={reacted}
                                    aria-label={`${preset.label} on comment (${count})`}
                                    title={tooltip}
                                    className={`h-6 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border transition-colors whitespace-nowrap shrink-0 tabular-nums disabled:opacity-60 ${
                                      reacted
                                        ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/40 border-[#1B4332]/40 dark:border-[#74C69D]/50 text-[#1B4332] dark:text-[#A7F3D0]'
                                        : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#D4D4D8] hover:border-[#C9A96E]'
                                    }`}
                                  >
                                    <span aria-hidden="true" className="text-xs leading-none">
                                      {preset.emoji}
                                    </span>
                                    <span>{count}</span>
                                  </button>
                                );
                              })}

                              {user && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenReactionMenuCommentId((curr) =>
                                      curr === c.id ? null : c.id
                                    )
                                  }
                                  aria-expanded={pickerOpen}
                                  aria-label={`React to ${c.authorName}'s comment`}
                                  className={`h-6 px-1.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border transition-colors whitespace-nowrap shrink-0 ${
                                    pickerOpen
                                      ? 'bg-[#C9A96E]/15 border-[#C9A96E] text-[#785923] dark:text-[#F3E5AB]'
                                      : 'bg-transparent border-transparent text-[#71717A] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#FAF9F6] dark:hover:bg-[#1C1C20]'
                                  }`}
                                >
                                  <SmilePlus className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          )}

                          {pickerOpen && user && (
                            <div
                              className="mt-1.5 inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A]"
                              role="group"
                              aria-label="Choose comment reaction"
                            >
                              {PHOTO_COMMENT_REACTIONS.map((preset) => {
                                const reacted = Boolean(commentBucket?.[preset.key]?.reactedByMe);
                                const stateKey = `${c.id}_${preset.key}`;
                                return (
                                  <button
                                    key={preset.key}
                                    type="button"
                                    disabled={togglingReactionKeys.has(stateKey)}
                                    onClick={() => void handleToggleReaction(c.id, preset.key)}
                                    aria-label={`${preset.label} reaction`}
                                    title={preset.label}
                                    className={`w-7 h-7 rounded-md flex items-center justify-center text-sm transition-colors ${
                                      reacted
                                        ? 'bg-[#EEF5F0] dark:bg-[#1B4332]/50'
                                        : 'hover:bg-white dark:hover:bg-[#27272A]'
                                    }`}
                                  >
                                    {preset.emoji}
                                  </button>
                                );
                              })}
                            </div>
                          )}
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
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Comment Composer + Removal Consent Footer */}
            <div className="border-t border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] px-6 py-4 space-y-4">
              {user && !isPreviewOnly ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#71717A] dark:text-[#A1A1AA] whitespace-nowrap">
                      Quick emoji:
                    </span>
                    <div className="flex items-center gap-1 overflow-x-auto" role="group" aria-label="Insert emoji into note">
                      {PHOTO_COMMENT_REACTIONS.map((preset) => (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => handleInsertEmojiIntoNote(preset.emoji)}
                          aria-label={`Insert ${preset.label} (${preset.emoji})`}
                          title={`Add ${preset.emoji} to note`}
                          className="w-7 h-7 rounded-md bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] hover:border-[#C9A96E] dark:hover:border-[#D4B475] flex items-center justify-center text-sm transition-colors shrink-0"
                        >
                          {preset.emoji}
                        </button>
                      ))}
                    </div>
                  </div>
                  <form onSubmit={handleCommentSubmit} className="flex items-center gap-2">
                    <input
                      ref={commentInputRef}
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
                </div>
              ) : !user && canReadComments && !isPreviewOnly ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                    Sign in to add your guestbook note
                  </span>
                  <button
                    type="button"
                    onClick={onRequireSignIn}
                    className="h-9 px-3.5 bg-[#1B4332] dark:bg-[#2D6A4F] text-white text-xs font-medium rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors whitespace-nowrap shrink-0"
                  >
                    Sign In
                  </button>
                </div>
              ) : null}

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
