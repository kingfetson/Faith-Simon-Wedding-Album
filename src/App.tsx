import { useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getCountFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import {
  ArrowUpDown,
  BookOpen,
  Clock,
  Eye,
  Feather,
  Film,
  Frame,
  Heart,
  Lock,
  MessageSquare,
  Moon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Tv,
  User as UserIcon,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { GuestbookPrintModal } from './components/GuestbookPrintModal';
import {
  GuestProfileModal,
  type ProfileTarget,
} from './components/GuestProfileModal';
import { HeaderMusicPlayer } from './components/HeaderMusicPlayer';
import {
  HostConsoleModal,
  type HostConsoleTab,
} from './components/HostConsoleModal';
import { LightboxModal } from './components/LightboxModal';
import { MonogramCrest } from './components/MonogramCrest';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ReceptionWallModal } from './components/ReceptionWallModal';
import { ResilientImage } from './components/ResilientImage';
import { ResilientVideo } from './components/ResilientVideo';
import {
  RomanticConfetti,
  type CelebrationBurst,
} from './components/RomanticConfetti';
import { UploadModal } from './components/UploadModal';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  adminDeleteWish,
  checkIsUserAdmin,
  claimPendingCohostInvite,
  fetchServerPasscodeStatus,
  publishOfficialHighlights,
  setReceptionPasscodeToken,
  submitGuestbookWish,
  togglePhotoFavorite,
  updateAlbumSettings,
} from './services/albumService';
import {
  ALBUM_ID,
  CHAPTER_LABEL_MAP,
  CHAPTER_OPTIONS,
  CURATED_HIGHLIGHTS,
  FIELD_LIMITS,
  getBestMediaDimensions,
  getBestMediaUrl,
  getFocalObjectClass,
  getGridThumbnailUrl,
  getQualityBadgeLabel,
  HERO_COVER_IMAGE,
  STORYBOOK_CHAPTER_META,
  STORYBOOK_CHAPTER_ORDER,
  type AlbumRecord,
  type AudioTrackRecord,
  type ConfettiIntensity,
  type FocalPosition,
  type GalleryFrameStyle,
  type GuestbookWishRecord,
  type HeroMediaType,
  type MediaSortOption,
  type PhotoRecord,
  type QualityTier,
  type RemovalRequestRecord,
  type WeddingChapter,
} from './types/album';
import { ambientAudio } from './utils/ambientAudio';
import {
  PHOTO_FILTER_MAP,
  PHOTO_FILTER_PRESETS,
  type PhotoFilterId,
} from './utils/photoFilters';

const THEME_STORAGE_KEY = 'wedding-album-theme';
const PASSCODE_STORAGE_KEY = 'wedding-passcode-hash';
const FRAME_STYLE_STORAGE_KEY = 'wedding-gallery-frame-style';

const FRAME_STYLE_OPTIONS: { id: GalleryFrameStyle; label: string }[] = [
  { id: 'champagne', label: 'Champagne Gold' },
  { id: 'passe_partout', label: 'Cream Linen Mat' },
  { id: 'polaroid', label: 'Classic Polaroid' },
  { id: 'colorful', label: 'Vibrant Border' },
];

const DEFAULT_ALBUM: AlbumRecord = {
  id: ALBUM_ID,
  title: 'Faith & Simon',
  subtitle: 'Villa Cortona · September 19, 2026',
  coverImageUrl: HERO_COVER_IMAGE,
  heroMediaType: 'photo',
  heroVideoUrl: '',
  heroFocalPosition: 'top',
  passcodeEnabled: false,
  passcodeSha256: '',
  publicReadEnabled: false,
  activeTrackId: '',
  confettiIntensity: 'vibrant',
  seededHighlights: false,
};

const PHOTO_FRAME_PALETTE = [
  'bg-gradient-to-br from-[#10B981] via-[#34D399] to-[#059669]',
  'bg-gradient-to-br from-[#F43F5E] via-[#FB7185] to-[#E11D48]',
  'bg-gradient-to-br from-[#F59E0B] via-[#FBBF24] to-[#D97706]',
  'bg-gradient-to-br from-[#3B82F6] via-[#60A5FA] to-[#2563EB]',
  'bg-gradient-to-br from-[#A855F7] via-[#C084FC] to-[#7E22CE]',
  'bg-gradient-to-br from-[#F97316] via-[#FB923C] to-[#EA580C]',
] as const;

function getPhotoFrameClass(photoId: string, index: number): string {
  let hash = index;
  for (let i = 0; i < photoId.length; i += 1) {
    hash = (hash + photoId.charCodeAt(i)) % PHOTO_FRAME_PALETTE.length;
  }
  return PHOTO_FRAME_PALETTE[Math.abs(hash) % PHOTO_FRAME_PALETTE.length];
}

function formatDuration(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return 'Clip';
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function sortMediaItems(items: PhotoRecord[], sortBy: MediaSortOption): PhotoRecord[] {
  const copy = [...items];
  if (sortBy === 'most_favorited') {
    copy.sort((a, b) => (b.favoritesCount - a.favoritesCount) || (b.createdAtMs - a.createdAtMs));
  } else if (sortBy === 'most_discussed') {
    copy.sort((a, b) => (b.commentCount - a.commentCount) || (b.createdAtMs - a.createdAtMs));
  } else {
    copy.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }
  return copy;
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const signingInRef = useRef(false);
  const migratedLegacyTitleRef = useRef(false);
  const [authError, setAuthError] = useState('');

  const [album, setAlbum] = useState<AlbumRecord>(DEFAULT_ALBUM);
  const [audioTracks, setAudioTracks] = useState<AudioTrackRecord[]>([]);
  const [livePhotos, setLivePhotos] = useState<PhotoRecord[]>([]);
  const [photoLimit, setPhotoLimit] = useState(500);
  const [totalPhotoCount, setTotalPhotoCount] = useState<number | null>(null);
  const [publishingHighlights, setPublishingHighlights] = useState(false);
  const [removalRequests, setRemovalRequests] = useState<RemovalRequestRecord[]>([]);
  const [wishes, setWishes] = useState<GuestbookWishRecord[]>([]);
  const [wishLimit, setWishLimit] = useState(300);
  const [totalWishCount, setTotalWishCount] = useState<number | null>(null);
  const [syncNonce, setSyncNonce] = useState(0);
  const [syncingGallery, setSyncingGallery] = useState(false);

  const [activeChapter, setActiveChapter] = useState<WeddingChapter | 'all'>('all');
  const [activeEffectFilter, setActiveEffectFilter] = useState<'all' | PhotoFilterId>('all');
  const [previewEffectOnGallery, setPreviewEffectOnGallery] = useState(false);
  const [sortBy, setSortBy] = useState<MediaSortOption>('newest');
  const [frameStyle, setFrameStyle] = useState<GalleryFrameStyle>(() => {
    try {
      const saved = localStorage.getItem(FRAME_STYLE_STORAGE_KEY);
      if (
        saved === 'champagne' ||
        saved === 'passe_partout' ||
        saved === 'polaroid' ||
        saved === 'colorful'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'champagne';
  });
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [photoSearchQuery, setPhotoSearchQuery] = useState('');
  const [videoSearchQuery, setVideoSearchQuery] = useState('');
  const [favoritedPhotoIds, setFavoritedPhotoIds] = useState<Set<string>>(() => new Set());
  const [togglingFavoriteIds, setTogglingFavoriteIds] = useState<Set<string>>(() => new Set());

  const [unlockedPasscodeHash, setUnlockedPasscodeHash] = useState<string>(() => {
    try {
      return localStorage.getItem(PASSCODE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [passcodeToken, setPasscodeToken] = useState('');
  const [serverPasscodeStatus, setServerPasscodeStatus] = useState<{
    enabled: boolean;
    configured: boolean;
  }>({ enabled: false, configured: false });

  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadInitialMode, setUploadInitialMode] = useState<'photo' | 'video'>('photo');
  const [uploadInitialFilter, setUploadInitialFilter] = useState<PhotoFilterId>('original');
  const [showHostConsole, setShowHostConsole] = useState(false);
  const [hostConsoleTab, setHostConsoleTab] = useState<HostConsoleTab>('consent');
  const [showGuestbookModal, setShowGuestbookModal] = useState(false);
  const [showReceptionWall, setShowReceptionWall] = useState(false);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [launchSlideshow, setLaunchSlideshow] = useState(false);
  const [profileTarget, setProfileTarget] = useState<ProfileTarget | null>(null);

  // Hero video playback state
  const heroVideoRef = useRef<HTMLVideoElement | null>(null);
  const [heroVideoPlaying, setHeroVideoPlaying] = useState(true);
  const [heroVideoMuted, setHeroVideoMuted] = useState(true);
  const [heroVideoLoop, setHeroVideoLoop] = useState(true);
  const [heroVideoFailed, setHeroVideoFailed] = useState(false);
  const [brokenVideoIds, setBrokenVideoIds] = useState<Set<string>>(() => new Set());

  // Guestbook Wish composer state
  const [wishRelationship, setWishRelationship] = useState('');
  const [wishMessage, setWishMessage] = useState('');
  const [submittingWish, setSubmittingWish] = useState(false);
  const [wishError, setWishError] = useState('');
  const [deletingWishId, setDeletingWishId] = useState<string | null>(null);
  const [celebrationBurst, setCelebrationBurst] = useState<CelebrationBurst | null>(null);

  const triggerCelebration = (
    kind: CelebrationBurst['kind'],
    message: string,
    origin?: { x: number; y: number }
  ) => {
    setCelebrationBurst({
      id: Date.now() + Math.floor(Math.random() * 1000),
      kind,
      message,
      origin,
    });
  };

  const openUploadModal = (
    mode: 'photo' | 'video' = 'photo',
    initialFilter: PhotoFilterId = 'original'
  ) => {
    setUploadInitialMode(mode);
    setUploadInitialFilter(initialFilter);
    setShowUploadModal(true);
  };

  const openHostConsole = (tab: HostConsoleTab = 'consent') => {
    setHostConsoleTab(tab);
    setShowHostConsole(true);
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // Pause background soundtrack automatically while the hero video plays with sound
  useEffect(() => {
    const heroSoundActive =
      album.heroMediaType === 'video' &&
      Boolean(album.heroVideoUrl) &&
      heroVideoPlaying &&
      !heroVideoMuted;
    ambientAudio.setSuppressed('hero-video', heroSoundActive);
    return () => {
      ambientAudio.setSuppressed('hero-video', false);
    };
  }, [album.heroMediaType, album.heroVideoUrl, heroVideoPlaying, heroVideoMuted]);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  };

  const handleSelectFrameStyle = (next: GalleryFrameStyle) => {
    setFrameStyle(next);
    try {
      localStorage.setItem(FRAME_STYLE_STORAGE_KEY, next);
    } catch {
      // Ignore storage failures
    }
  };

  useEffect(() => {
    let cancelled = false;
    void fetchServerPasscodeStatus().then((status) => {
      if (!cancelled) setServerPasscodeStatus(status);
    });
    return () => {
      cancelled = true;
    };
  }, [showUploadModal, showHostConsole]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setIsAdmin(false);
        setRemovalRequests([]);
        setFavoritedPhotoIds(new Set());
        setShowFavoritesOnly(false);
        setPasscodeToken('');
        setReceptionPasscodeToken('');
        return;
      }
      void claimPendingCohostInvite(currentUser)
        .then((isNowAdmin) => {
          if (isNowAdmin) {
            setIsAdmin(true);
            return;
          }
          return checkIsUserAdmin(currentUser).then((adminFlag) => setIsAdmin(adminFlag));
        })
        .catch(() => setIsAdmin(false));
    });
    return unsubscribe;
  }, []);

  // Subscribe to live album metadata (allows public read when hosts enable guest browsing)
  useEffect(() => {
    if (!authReady) return;
    const path = `albums/${ALBUM_ID}`;
    const unsubscribe = onSnapshot(
      doc(db, 'albums', ALBUM_ID),
      (snap) => {
        if (!snap.exists()) {
          setAlbum(DEFAULT_ALBUM);
          return;
        }
        const d = snap.data();
        const rawTitle = String(d.title || DEFAULT_ALBUM.title);
        const nextTitle =
          rawTitle === 'Elena & Marcus' ? DEFAULT_ALBUM.title : rawTitle;
        const nextSubtitle = String(d.subtitle || DEFAULT_ALBUM.subtitle);
        const nextCover = String(d.coverImageUrl || HERO_COVER_IMAGE);
        const nextHeroMediaType: HeroMediaType =
          d.heroMediaType === 'video' || d.heroMediaType === 'none' ? d.heroMediaType : 'photo';
        const nextHeroVideoUrl = String(d.heroVideoUrl || '');
        const nextHeroFocal: FocalPosition =
          d.heroFocalPosition === 'center' || d.heroFocalPosition === 'bottom'
            ? d.heroFocalPosition
            : 'top';
        const nextPasscodeEnabled = Boolean(d.passcodeEnabled);
        const nextPasscodeSha = String(d.passcodeSha256 || '');
        const nextPublicReadEnabled = Boolean(d.publicReadEnabled);
        const nextActiveTrackId = String(d.activeTrackId || '');
        const nextConfettiIntensity: ConfettiIntensity =
          d.confettiIntensity === 'gentle' || d.confettiIntensity === 'off'
            ? d.confettiIntensity
            : 'vibrant';
        const nextSeeded = Boolean(d.seededHighlights);

        setAlbum({
          id: snap.id,
          title: nextTitle,
          subtitle: nextSubtitle,
          coverImageUrl: nextCover,
          heroMediaType: nextHeroMediaType,
          heroVideoUrl: nextHeroVideoUrl,
          heroFocalPosition: nextHeroFocal,
          passcodeEnabled: nextPasscodeEnabled,
          passcodeSha256: nextPasscodeSha,
          publicReadEnabled: nextPublicReadEnabled,
          activeTrackId: nextActiveTrackId,
          confettiIntensity: nextConfettiIntensity,
          seededHighlights: nextSeeded,
        });

        if (
          isAdmin &&
          rawTitle === 'Elena & Marcus' &&
          !migratedLegacyTitleRef.current
        ) {
          migratedLegacyTitleRef.current = true;
          void updateAlbumSettings({
            title: DEFAULT_ALBUM.title,
            subtitle: nextSubtitle,
            coverImageUrl: nextCover,
            heroMediaType: nextHeroMediaType,
            heroVideoUrl: nextHeroVideoUrl,
            heroFocalPosition: nextHeroFocal,
            passcodeEnabled: nextPasscodeEnabled,
            passcodePlaintext: '',
            existingPasscodeSha256: nextPasscodeSha,
            publicReadEnabled: nextPublicReadEnabled,
            activeTrackId: nextActiveTrackId,
            confettiIntensity: nextConfettiIntensity,
            seededHighlights: nextSeeded,
          }).catch(() => {
            migratedLegacyTitleRef.current = false;
          });
        }
      },
      (error) => {
        const code = (error as { code?: string } | null)?.code;
        if (!user && code === 'permission-denied') {
          setAlbum(DEFAULT_ALBUM);
          return;
        }
        handleFirestoreError(error, OperationType.GET, path);
      }
    );
    return unsubscribe;
  }, [authReady, user, isAdmin, syncNonce]);

  const canReadAlbumData = Boolean(authReady && (user || album.publicReadEnabled));

  // Subscribe to host-uploaded MP3 site audio tracks and sync with soundtrack player
  useEffect(() => {
    if (!canReadAlbumData) {
      setAudioTracks([]);
      return;
    }
    const path = `albums/${ALBUM_ID}/tracks`;
    const tracksQuery = query(
      collection(db, 'albums', ALBUM_ID, 'tracks'),
      orderBy('createdAt', 'desc'),
      limit(20)
    );
    const unsubscribe = onSnapshot(
      tracksQuery,
      (snapshot) => {
        const items: AudioTrackRecord[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            albumId: String(d.albumId || ALBUM_ID),
            title: String(d.title || 'Wedding Song'),
            artist: String(d.artist || ''),
            audioUrl: String(d.audioUrl || ''),
            durationSeconds: typeof d.durationSeconds === 'number' ? d.durationSeconds : 0,
            uploadedByUid: String(d.uploadedByUid || ''),
            createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
          };
        });
        setAudioTracks(items);
      },
      (error) => {
        const code = (error as { code?: string } | null)?.code;
        if (!user && code === 'permission-denied') {
          setAudioTracks([]);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );
    return unsubscribe;
  }, [canReadAlbumData, user, syncNonce]);

  useEffect(() => {
    ambientAudio.setCustomTracks(
      audioTracks.map((t) => ({
        id: t.id,
        title: t.title,
        subtitle: t.artist || 'Wedding Soundtrack',
        audioUrl: t.audioUrl,
        durationSeconds: t.durationSeconds,
      }))
    );
  }, [audioTracks]);

  useEffect(() => {
    ambientAudio.setDefaultTrackId(album.activeTrackId || '');
  }, [album.activeTrackId]);

  // Real-time photo gallery subscription (expandable via Load More past 100 items)
  useEffect(() => {
    if (!canReadAlbumData) {
      setLivePhotos([]);
      return;
    }
    const path = 'photos';
    const photosQuery = query(
      collection(db, 'photos'),
      where('albumId', '==', ALBUM_ID),
      limit(photoLimit)
    );

    const unsubscribe = onSnapshot(
      photosQuery,
      (snapshot) => {
        const items: PhotoRecord[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            albumId: String(d.albumId || ALBUM_ID),
            imageUrl: String(d.imageUrl || ''),
            caption: String(d.caption || ''),
            chapter: (d.chapter || 'ceremony') as WeddingChapter,
            uploaderUid: String(d.uploaderUid || ''),
            uploaderName:
              String(d.uploaderName || 'Wedding Guest') === 'Elena & Marcus (Hosts)'
                ? 'Faith & Simon (Hosts)'
                : String(d.uploaderName || 'Wedding Guest'),
            uploaderAvatar: String(d.uploaderAvatar || ''),
            width: Number(d.width || 1200),
            height: Number(d.height || 900),
            isFeatured: Boolean(d.isFeatured),
            focalPosition:
              d.focalPosition === 'center' || d.focalPosition === 'bottom'
                ? d.focalPosition
                : 'top',
            mediaType: d.mediaType === 'video' ? 'video' : 'photo',
            filterId:
              typeof d.filterId === 'string' && d.filterId in PHOTO_FILTER_MAP
                ? (d.filterId as PhotoFilterId)
                : undefined,
            durationSeconds:
              typeof d.durationSeconds === 'number' ? d.durationSeconds : undefined,
            thumbnailUrl: String(d.thumbnailUrl || ''),
            upscaledUrl: typeof d.upscaledUrl === 'string' && d.upscaledUrl ? d.upscaledUrl : undefined,
            upscaledWidth: typeof d.upscaledWidth === 'number' ? Number(d.upscaledWidth) : undefined,
            upscaledHeight: typeof d.upscaledHeight === 'number' ? Number(d.upscaledHeight) : undefined,
            qualityTier:
              d.qualityTier === 'uhd_4k' || d.qualityTier === 'hd_upscaled' || d.qualityTier === 'standard'
                ? (d.qualityTier as QualityTier)
                : undefined,
            taggedNames: Array.isArray(d.taggedNames)
              ? d.taggedNames.filter((t): t is string => typeof t === 'string')
              : [],
            status: d.status === 'removal_requested' ? 'removal_requested' : 'active',
            commentCount: Number(d.commentCount || 0),
            favoritesCount: Number(d.favoritesCount || 0),
            lastCommentId: String(d.lastCommentId || ''),
            activeRemovalRequestId: String(d.activeRemovalRequestId || ''),
            createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
          };
        });
        items.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setLivePhotos(items);
        setSyncingGallery(false);
      },
      (error) => {
        setSyncingGallery(false);
        const code = (error as { code?: string } | null)?.code;
        if (!user && code === 'permission-denied') {
          setLivePhotos([]);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [canReadAlbumData, user, photoLimit, syncNonce]);

  // Real-time written guestbook wishes subscription (expandable via Load More past 100 items)
  useEffect(() => {
    if (!canReadAlbumData) {
      setWishes([]);
      return;
    }
    const path = 'wishes';
    const wishesQuery = query(
      collection(db, 'wishes'),
      where('albumId', '==', ALBUM_ID),
      limit(wishLimit)
    );

    const unsubscribe = onSnapshot(
      wishesQuery,
      (snapshot) => {
        const items: GuestbookWishRecord[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            albumId: String(d.albumId || ALBUM_ID),
            authorUid: String(d.authorUid || ''),
            authorName: String(d.authorName || 'Wedding Guest'),
            authorAvatar: String(d.authorAvatar || ''),
            relationship: String(d.relationship || ''),
            message: String(d.message || ''),
            createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
          };
        });
        items.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setWishes(items);
      },
      (error) => {
        const code = (error as { code?: string } | null)?.code;
        if (!user && code === 'permission-denied') {
          setWishes([]);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [canReadAlbumData, user, wishLimit, syncNonce]);

  // Fetch exact collection totals for Load More pagination
  useEffect(() => {
    if (!canReadAlbumData) {
      setTotalPhotoCount(null);
      setTotalWishCount(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      getCountFromServer(query(collection(db, 'photos'), where('albumId', '==', ALBUM_ID))).catch(
        () => null
      ),
      getCountFromServer(query(collection(db, 'wishes'), where('albumId', '==', ALBUM_ID))).catch(
        () => null
      ),
    ]).then(([photoSnap, wishSnap]) => {
      if (cancelled) return;
      if (photoSnap) setTotalPhotoCount(photoSnap.data().count);
      if (wishSnap) setTotalWishCount(wishSnap.data().count);
    });
    return () => {
      cancelled = true;
    };
  }, [canReadAlbumData, livePhotos.length, wishes.length]);

  // Real-time removal consent requests subscription (Admin sees all; Guest sees own)
  useEffect(() => {
    if (!authReady || !user) return;
    const path = 'removalRequests';
    const requestsQuery = isAdmin
      ? query(collection(db, 'removalRequests'), orderBy('createdAt', 'desc'), limit(50))
      : query(
          collection(db, 'removalRequests'),
          where('requestedByUid', '==', user.uid),
          limit(50)
        );

    const unsubscribe = onSnapshot(
      requestsQuery,
      (snapshot) => {
        const items: RemovalRequestRecord[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            photoId: String(d.photoId || ''),
            photoCaption: String(d.photoCaption || ''),
            photoImageUrl: String(d.photoImageUrl || ''),
            requestedByUid: String(d.requestedByUid || ''),
            requestedByName: String(d.requestedByName || 'Guest'),
            reason: String(d.reason || ''),
            status: (d.status || 'pending') as RemovalRequestRecord['status'],
            adminNote: String(d.adminNote || ''),
            resolvedByUid: String(d.resolvedByUid || ''),
            createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
          };
        });
        items.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setRemovalRequests(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [authReady, user, isAdmin]);

  // Real-time guest favorites subscription (scoped to current user)
  useEffect(() => {
    if (!authReady || !user) return;
    const path = 'favorites';
    const favoritesQuery = query(
      collection(db, 'favorites'),
      where('userUid', '==', user.uid),
      limit(150)
    );

    const unsubscribe = onSnapshot(
      favoritesQuery,
      (snapshot) => {
        const nextSet = new Set<string>();
        snapshot.docs.forEach((docSnap) => {
          const photoId = docSnap.data()?.photoId;
          if (typeof photoId === 'string' && photoId) {
            nextSet.add(photoId);
          }
        });
        setFavoritedPhotoIds(nextSet);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [authReady, user]);

  const previewPhotos: PhotoRecord[] = useMemo(
    () =>
      CURATED_HIGHLIGHTS.map((item, idx) => ({
        ...item,
        uploaderUid: 'hosts',
        isFeatured:
          item.id === 'highlight-ceremony-aisle' || item.id === 'highlight-first-dance',
        createdAtMs: 1790000000000 - idx * 60000,
        isPreviewOnly: true,
      })),
    []
  );

  // Merge live Firestore photos with editorial preview cards if highlights haven't been published yet
  const allPhotos: PhotoRecord[] = useMemo(() => {
    const canViewLive = Boolean(user || album.publicReadEnabled);
    if (!canViewLive) return previewPhotos;
    if (album.seededHighlights) return livePhotos;
    const liveIds = new Set(livePhotos.map((p) => p.id));
    const remainingPreviews = previewPhotos.filter((p) => !liveIds.has(p.id));
    return [...livePhotos, ...remainingPreviews];
  }, [user, album.publicReadEnabled, album.seededHighlights, livePhotos, previewPhotos]);

  const featuredPhotos = useMemo(
    () => allPhotos.filter((p) => p.isFeatured && p.mediaType !== 'video'),
    [allPhotos]
  );

  const filteredAllMedia = useMemo(() => {
    return allPhotos.filter((p) => {
      if (activeChapter !== 'all' && p.chapter !== activeChapter) return false;
      if (showFavoritesOnly && !favoritedPhotoIds.has(p.id)) return false;
      return true;
    });
  }, [allPhotos, activeChapter, showFavoritesOnly, favoritedPhotoIds]);

  const trimmedPhotoSearch = photoSearchQuery.trim().toLowerCase();
  const trimmedVideoSearch = videoSearchQuery.trim().toLowerCase();

  const chapterPhotos = useMemo(
    () => filteredAllMedia.filter((p) => p.mediaType !== 'video'),
    [filteredAllMedia]
  );

  const chapterVideos = useMemo(
    () => filteredAllMedia.filter((p) => p.mediaType === 'video'),
    [filteredAllMedia]
  );

  const effectCounts = useMemo(() => {
    const counts: Record<PhotoFilterId, number> = {
      original: 0,
      vintage: 0,
      sepia: 0,
      vintage_warm: 0,
      golden_hour: 0,
      grayscale: 0,
      soft_matte: 0,
      vibrant: 0,
    };
    chapterPhotos.forEach((p) => {
      const fid = p.filterId || 'original';
      if (fid in counts) {
        counts[fid] += 1;
      }
    });
    return counts;
  }, [chapterPhotos]);

  const filteredPhotos = useMemo(() => {
    const effectMatched =
      activeEffectFilter === 'all' || previewEffectOnGallery
        ? chapterPhotos
        : chapterPhotos.filter((p) => (p.filterId || 'original') === activeEffectFilter);
    const matched = !trimmedPhotoSearch
      ? effectMatched
      : effectMatched.filter(
          (p) =>
            p.uploaderName.toLowerCase().includes(trimmedPhotoSearch) ||
            p.caption.toLowerCase().includes(trimmedPhotoSearch) ||
            (p.taggedNames || []).some((t) => t.toLowerCase().includes(trimmedPhotoSearch))
        );
    return sortMediaItems(matched, sortBy);
  }, [
    chapterPhotos,
    activeEffectFilter,
    previewEffectOnGallery,
    trimmedPhotoSearch,
    sortBy,
  ]);

  const activeGalleryPreviewPreset =
    previewEffectOnGallery && activeEffectFilter !== 'all'
      ? PHOTO_FILTER_MAP[activeEffectFilter]
      : null;

  const showStorybookSections =
    activeChapter === 'all' &&
    activeEffectFilter === 'all' &&
    sortBy === 'newest' &&
    !trimmedPhotoSearch &&
    !showFavoritesOnly;

  const storybookPhotoChapters = useMemo(() => {
    if (!showStorybookSections) return [];
    return STORYBOOK_CHAPTER_ORDER.map((ch) => ({
      chapter: ch,
      meta: STORYBOOK_CHAPTER_META[ch],
      items: filteredPhotos.filter((p) => p.chapter === ch),
    })).filter((group) => group.items.length > 0);
  }, [showStorybookSections, filteredPhotos]);

  const filteredVideos = useMemo(() => {
    const matched = !trimmedVideoSearch
      ? chapterVideos
      : chapterVideos.filter(
          (v) =>
            v.uploaderName.toLowerCase().includes(trimmedVideoSearch) ||
            v.caption.toLowerCase().includes(trimmedVideoSearch) ||
            (v.taggedNames || []).some((t) => t.toLowerCase().includes(trimmedVideoSearch))
        );
    return sortMediaItems(matched, sortBy);
  }, [chapterVideos, trimmedVideoSearch, sortBy]);

  const photoCount = useMemo(
    () => allPhotos.filter((p) => p.mediaType !== 'video').length,
    [allPhotos]
  );

  const videoCount = useMemo(
    () => allPhotos.filter((p) => p.mediaType === 'video').length,
    [allPhotos]
  );

  const selectedPhoto = useMemo(
    () => allPhotos.find((p) => p.id === selectedPhotoId) ?? null,
    [allPhotos, selectedPhotoId]
  );

  const pendingRequests = useMemo(
    () => removalRequests.filter((r) => r.status === 'pending'),
    [removalRequests]
  );

  const totalComments = useMemo(
    () => livePhotos.reduce((sum, p) => sum + p.commentCount, 0),
    [livePhotos]
  );

  const handleSignIn = async () => {
    if (signingInRef.current) return;
    signingInRef.current = true;
    setSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'auth/cancelled-popup-request' || code === 'auth/popup-closed-by-user') {
        return;
      }
      if (code === 'auth/popup-blocked') {
        setAuthError('Pop-up blocked by your browser. Please allow pop-ups for this site and try again.');
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        setAuthError('This domain is not authorized for Google Sign-In in Firebase Authentication.');
        return;
      }
      if (code === 'auth/network-request-failed') {
        setAuthError('Network error during sign-in. Please check your connection and try again.');
        return;
      }
      setAuthError(
        err instanceof Error ? err.message : 'Unable to sign in with Google.'
      );
    } finally {
      signingInRef.current = false;
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
      setSelectedPhotoId(null);
      setShowUploadModal(false);
      setShowHostConsole(false);
      setShowGuestbookModal(false);
      setShowReceptionWall(false);
      setProfileTarget(null);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to sign out right now.'
      );
    }
  };

  const handleSubmitWish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || submittingWish) return;
    const rect = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.();
    const origin = rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.65 }
      : undefined;
    setSubmittingWish(true);
    setWishError('');
    try {
      await submitGuestbookWish({
        user,
        relationship: wishRelationship,
        message: wishMessage,
      });
      setWishRelationship('');
      setWishMessage('');
      triggerCelebration(
        'wish',
        `Thank you! Your wish was added to ${album.title}’s guestbook.`,
        origin
      );
    } catch (err) {
      setWishError(err instanceof Error ? err.message : 'Could not post guestbook wish.');
    } finally {
      setSubmittingWish(false);
    }
  };

  const handleDeleteWish = async (wishId: string) => {
    if (!isAdmin || deletingWishId) return;
    setDeletingWishId(wishId);
    setWishError('');
    try {
      await adminDeleteWish(wishId);
    } catch (err) {
      setWishError(err instanceof Error ? err.message : 'Could not remove wish.');
    } finally {
      setDeletingWishId(null);
    }
  };

  const handlePublishHighlights = async () => {
    if (!user || !isAdmin || publishingHighlights) return;
    setPublishingHighlights(true);
    setAuthError('');
    try {
      await publishOfficialHighlights(user);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Could not publish official highlights.'
      );
    } finally {
      setPublishingHighlights(false);
    }
  };

  const handleToggleFavorite = async (
    photo: PhotoRecord,
    origin?: { x: number; y: number }
  ) => {
    if (!user) {
      await handleSignIn();
      return;
    }
    if (photo.isPreviewOnly) {
      setLaunchSlideshow(false);
      setSelectedPhotoId(photo.id);
      return;
    }
    if (togglingFavoriteIds.has(photo.id)) return;

    const wasFavorited = favoritedPhotoIds.has(photo.id);
    setTogglingFavoriteIds((prev) => new Set(prev).add(photo.id));
    try {
      await togglePhotoFavorite({
        user,
        photoId: photo.id,
        currentlyFavorited: wasFavorited,
      });
      if (!wasFavorited) {
        triggerCelebration(
          'favorite',
          photo.mediaType === 'video'
            ? 'Video reel saved to your favorites!'
            : 'Photograph saved to your favorites!',
          origin
        );
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Could not update favorite status.'
      );
    } finally {
      setTogglingFavoriteIds((prev) => {
        const next = new Set(prev);
        next.delete(photo.id);
        return next;
      });
    }
  };

  const handleStartSlideshow = () => {
    if (filteredPhotos.length === 0) return;
    setLaunchSlideshow(true);
    setSelectedPhotoId(filteredPhotos[0].id);
  };

  const handleUnlockPasscode = (token?: string) => {
    if (token) {
      setReceptionPasscodeToken(token);
      setPasscodeToken(token);
    }
    if (!album.passcodeSha256) return;
    setUnlockedPasscodeHash(album.passcodeSha256);
    try {
      localStorage.setItem(PASSCODE_STORAGE_KEY, album.passcodeSha256);
    } catch {
      // Ignore storage errors
    }
  };

  const matchingRequestForSelected = useMemo(() => {
    if (!selectedPhoto) return undefined;
    return removalRequests.find(
      (r) => r.photoId === selectedPhoto.id && r.status === 'pending'
    );
  }, [selectedPhoto, removalRequests]);

  const printModalActive = showHostConsole || showGuestbookModal || showReceptionWall;
  const passcodeRequired = Boolean(
    (album.passcodeEnabled || serverPasscodeStatus.enabled) && !isAdmin
  );
  const passcodeUnlocked =
    !passcodeRequired ||
    (serverPasscodeStatus.configured
      ? Boolean(passcodeToken)
      : Boolean(album.passcodeSha256 && unlockedPasscodeHash === album.passcodeSha256));

  return (
    <div className="min-h-screen bg-[#FAF9F6] dark:bg-[#0B0B0C] text-[#18181B] dark:text-[#F4F4F5] transition-colors">
      {/* Strict 3-Zone Top Bar Contract */}
      <header
        className={`sticky top-0 z-30 bg-[#FAF9F6]/95 dark:bg-[#0B0B0C]/95 backdrop-blur-xs border-b border-[#E7E5E0] dark:border-[#27272A] ${
          printModalActive ? 'print:hidden' : ''
        }`}
      >
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-6">
          <a
            href="#top"
            className="font-serif text-xl sm:text-2xl font-medium tracking-tight text-[#18181B] dark:text-[#F4F4F5] whitespace-nowrap shrink-0"
          >
            {album.title}
          </a>

          <nav
            aria-label="Primary"
            className="hidden lg:flex items-center gap-6 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA]"
          >
            <a
              href="#gallery"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Photos
            </a>
            <a
              href="#videos"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Videos
            </a>
            <a
              href="#wishes"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Wishes
            </a>
            <a
              href="#policy"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Guest Policy
            </a>
            <a
              href="#requests"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Removal Consent
            </a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <HeaderMusicPlayer
              user={user}
              isAdmin={isAdmin}
              album={album}
              tracks={audioTracks}
            />

            {user ? (
              <button
                type="button"
                onClick={() => openUploadModal('photo')}
                className="h-9 px-3.5 sm:px-4 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Upload Moment</span>
                <span className="sm:hidden">Upload</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                disabled={signingIn}
                className="h-9 px-3.5 sm:px-4 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {signingIn ? 'Signing In...' : 'Sign In to Share'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="top" className={printModalActive ? 'print:hidden' : ''}>
        {/* Editorial Split Hero */}
        {(() => {
          const heroMode: HeroMediaType = album.heroMediaType || 'photo';
          const showHeroVideo = heroMode === 'video' && Boolean(album.heroVideoUrl);
          const showHeroMedia = heroMode !== 'none';
          const heroFocalClass = getFocalObjectClass(album.heroFocalPosition);

          const toggleHeroPlay = () => {
            const vid = heroVideoRef.current;
            if (!vid) return;
            if (vid.paused) {
              void vid.play().catch(() => {});
            } else {
              vid.pause();
            }
          };

          const toggleHeroMute = () => {
            const vid = heroVideoRef.current;
            setHeroVideoMuted((prev) => {
              const next = !prev;
              if (vid) vid.muted = next;
              return next;
            });
          };

          const restartHeroVideo = () => {
            const vid = heroVideoRef.current;
            if (!vid) return;
            vid.currentTime = 0;
            void vid.play().catch(() => {});
          };

          const toggleHeroLoop = () => {
            const vid = heroVideoRef.current;
            setHeroVideoLoop((prev) => {
              const next = !prev;
              if (vid) vid.loop = next;
              return next;
            });
          };

          return (
            <section className="max-w-[1280px] mx-auto px-6 pt-10 pb-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
                <div
                  className={`${
                    showHeroMedia ? 'lg:col-span-5' : 'lg:col-span-12 max-w-3xl'
                  } flex flex-col justify-between py-2 lg:py-6`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-3 mb-5">
                      <div className="flex items-center gap-3 min-w-0">
                        <MonogramCrest
                          title={album.title}
                          variant="seal"
                          size="md"
                          className="shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="text-[11px] uppercase tracking-[0.18em] font-medium text-[#9E7B3B] dark:text-[#D4B475]">
                            Wedding Keepsake
                          </p>
                          <p className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] truncate">
                            {album.subtitle}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={toggleTheme}
                        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {theme === 'dark' ? (
                          <>
                            <Sun className="w-3.5 h-3.5 text-[#FCD34D]" aria-hidden="true" />
                            Light Mode
                          </>
                        ) : (
                          <>
                            <Moon className="w-3.5 h-3.5 text-[#52525B]" aria-hidden="true" />
                            Dark Mode
                          </>
                        )}
                      </button>
                    </div>
                    <h1 className="font-serif text-[clamp(2.5rem,4.4vw,4rem)] leading-[1.06] tracking-tight text-[#18181B] dark:text-[#F4F4F5] text-balance mb-6">
                      Every candid moment, gathered in one living album.
                    </h1>
                    <p className="text-base text-[#52525B] dark:text-[#A1A1AA] leading-relaxed max-w-md mb-8">
                      Upload photographs from your camera roll, browse frames across every
                      chapter of the day, and share guestbook notes in real time. Every
                      shared photograph remains preserved unless the wedding hosts grant
                      consent for removal.
                    </p>

                    <div className="flex flex-wrap items-center gap-4">
                      {user ? (
                        <button
                          type="button"
                          onClick={() => openUploadModal('photo')}
                          className="px-6 py-3 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                        >
                          <Plus className="w-4 h-4" aria-hidden="true" />
                          Share Photographs
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleSignIn}
                          disabled={signingIn}
                          className="px-6 py-3 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                        >
                          {signingIn ? 'Opening Google Sign-In...' : 'Join Album with Google'}
                        </button>
                      )}

                      <a
                        href="#gallery"
                        className="px-4 py-3 text-sm font-medium text-[#18181B] dark:text-[#F4F4F5] hover:text-[#1B4332] dark:hover:text-[#74C69D] transition-colors whitespace-nowrap shrink-0"
                      >
                        Browse Gallery →
                      </a>

                      {isAdmin && !showHeroMedia && (
                        <button
                          type="button"
                          onClick={() => openHostConsole('settings')}
                          className="px-4 py-2.5 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <Settings className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                          Add Hero Photo or Video
                        </button>
                      )}
                    </div>

                    {authError && (
                      <p className="mt-4 text-xs text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-3.5 py-2.5">
                        {authError}
                      </p>
                    )}
                  </div>

                  <div className="pt-8 mt-8 border-t border-[#E7E5E0] dark:border-[#27272A] text-xs text-[#52525B] dark:text-[#A1A1AA] flex items-center gap-2">
                    <ShieldCheck
                      className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] shrink-0"
                      aria-hidden="true"
                    />
                    <span>Protected archive · Direct photo deletion disabled for guests</span>
                  </div>
                </div>

                {showHeroMedia && (
                  <div className="lg:col-span-7">
                    <div className="relative h-[360px] sm:h-[440px] lg:h-[520px] rounded-2xl overflow-hidden border border-[#E7E5E0] dark:border-[#27272A] bg-[#E6E2D8] dark:bg-[#1C1C20]">
                      {showHeroVideo ? (
                        <>
                          <ResilientVideo
                            ref={heroVideoRef}
                            key={album.heroVideoUrl}
                            src={album.heroVideoUrl}
                            poster={album.coverImageUrl || undefined}
                            fallbackTitle={album.title}
                            autoPlay
                            muted={heroVideoMuted}
                            loop={heroVideoLoop}
                            playsInline
                            onPlay={() => setHeroVideoPlaying(true)}
                            onPause={() => setHeroVideoPlaying(false)}
                            onEnded={() => setHeroVideoPlaying(false)}
                            onErrorStateChange={setHeroVideoFailed}
                            className={`w-full h-full object-cover ${heroFocalClass}`}
                          />

                          {/* Hero Video Playback Controls */}
                          {!heroVideoFailed && (
                          <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-4 py-4 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={toggleHeroPlay}
                                aria-label={heroVideoPlaying ? 'Pause hero video' : 'Play hero video'}
                                className="h-9 px-3.5 rounded-lg bg-white text-[#18181B] hover:bg-white/90 text-xs font-medium inline-flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap shrink-0"
                              >
                                {heroVideoPlaying ? (
                                  <>
                                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                                    Pause
                                  </>
                                ) : (
                                  <>
                                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                                    Play
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={toggleHeroMute}
                                aria-pressed={!heroVideoMuted}
                                aria-label={heroVideoMuted ? 'Unmute hero video' : 'Mute hero video'}
                                className="h-9 px-3 rounded-lg bg-black/70 text-white hover:bg-black text-xs font-medium inline-flex items-center gap-1.5 backdrop-blur-xs transition-colors whitespace-nowrap shrink-0"
                              >
                                {heroVideoMuted ? (
                                  <>
                                    <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
                                    Unmute
                                  </>
                                ) : (
                                  <>
                                    <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                                    Sound On
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={restartHeroVideo}
                                aria-label="Replay hero video from start"
                                className="h-9 px-3 rounded-lg bg-black/70 text-white hover:bg-black text-xs font-medium inline-flex items-center gap-1.5 backdrop-blur-xs transition-colors whitespace-nowrap shrink-0"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                Replay
                              </button>

                              <button
                                type="button"
                                onClick={toggleHeroLoop}
                                aria-pressed={heroVideoLoop}
                                aria-label={heroVideoLoop ? 'Disable hero video loop' : 'Enable hero video loop'}
                                className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 backdrop-blur-xs transition-colors whitespace-nowrap shrink-0 ${
                                  heroVideoLoop
                                    ? 'bg-[#1B4332] text-white hover:bg-[#143326]'
                                    : 'bg-black/70 text-white hover:bg-black'
                                }`}
                              >
                                <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
                                {heroVideoLoop ? 'Loop On' : 'Loop Off'}
                              </button>
                            </div>
                          </div>
                          )}
                        </>
                      ) : (
                        <ResilientImage
                          src={album.coverImageUrl || HERO_COVER_IMAGE}
                          alt={`${album.title} wedding hero portrait`}
                          fallbackTitle={album.title}
                          eager
                          className={`w-full h-full object-cover ${heroFocalClass}`}
                        />
                      )}

                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => openHostConsole('settings')}
                          className="absolute top-3.5 right-3.5 z-10 h-9 px-3.5 rounded-lg bg-black/70 hover:bg-black text-white text-xs font-medium inline-flex items-center gap-1.5 backdrop-blur-xs transition-colors whitespace-nowrap shrink-0"
                        >
                          <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                          Change / Remove Hero
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

          {/* 4-Column Summary Strip below Hero Split */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-6 py-6 border-y border-[#E7E5E0] dark:border-[#27272A]">
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Photos Shared</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1 tabular-nums">
                {photoCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Wedding Videos</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1 tabular-nums">
                {videoCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Real-Time Notes</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1 tabular-nums">
                {totalComments}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Removal Policy</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1">
                Host Consent
              </p>
            </div>
          </div>
        </section>
          );
        })()}

        {/* Workspace Filter & Role Toolbar */}
        <section id="chapters" className="max-w-[1280px] mx-auto px-6 pb-8">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-6 border-b border-[#E7E5E0] dark:border-[#27272A]">
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                className="flex flex-wrap items-center gap-1.5 bg-[#F2EFE9] dark:bg-[#1C1C20] p-1 rounded-xl"
                role="tablist"
                aria-label="Filter album by wedding chapter"
              >
                {CHAPTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={activeChapter === opt.id}
                    onClick={() => setActiveChapter(opt.id)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      activeChapter === opt.id
                        ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                        : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {user && (
                <button
                  type="button"
                  aria-pressed={showFavoritesOnly}
                  onClick={() => setShowFavoritesOnly((prev) => !prev)}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums ${
                    showFavoritesOnly
                      ? 'bg-[#FFF1F2] dark:bg-[#4C0519]/50 border-[#FECDD3] dark:border-[#9F1239] text-[#BE123C] dark:text-[#FDA4AF]'
                      : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                  }`}
                >
                  <Heart
                    className={`w-3.5 h-3.5 ${showFavoritesOnly ? 'fill-[#E11D48] text-[#E11D48]' : ''}`}
                    aria-hidden="true"
                  />
                  Favorites ({favoritedPhotoIds.size})
                </button>
              )}

              {filteredPhotos.length > 0 && (
                <button
                  type="button"
                  onClick={handleStartSlideshow}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Play
                    className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                    aria-hidden="true"
                  />
                  Slideshow
                </button>
              )}

              {allPhotos.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowReceptionWall(true)}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Tv
                    className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                    aria-hidden="true"
                  />
                  Reception Wall
                </button>
              )}

              <div className="relative inline-flex items-center">
                <ArrowUpDown
                  className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D] absolute left-3 pointer-events-none"
                  aria-hidden="true"
                />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as MediaSortOption)}
                  aria-label="Sort photos and videos"
                  className="pl-8 pr-3 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D] transition-colors"
                >
                  <option value="newest">Newest First</option>
                  <option value="most_favorited">Most Favorited</option>
                  <option value="most_discussed">Most Discussed</option>
                </select>
              </div>

              <button
                type="button"
                onClick={() => setShowGuestbookModal(true)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <BookOpen
                  className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                  aria-hidden="true"
                />
                Guestbook &amp; ZIP
              </button>

              <PWAInstallButton />

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                className="px-3 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {theme === 'dark' ? (
                  <>
                    <Sun className="w-3.5 h-3.5 text-[#FCD34D]" aria-hidden="true" />
                    Light
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5 text-[#52525B]" aria-hidden="true" />
                    Dark
                  </>
                )}
              </button>
            </div>

            {user ? (
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setProfileTarget({
                      uid: user.uid,
                      name: user.displayName || user.email || 'Wedding Guest',
                      avatar: user.photoURL || '',
                    })
                  }
                  className="px-3.5 py-2 font-medium bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <UserIcon
                    className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                    aria-hidden="true"
                  />
                  <span>{user.displayName || 'My Profile'}</span>
                  <span aria-hidden="true" className="text-[#A1A1AA]">
                    ·
                  </span>
                  <span className="text-[#52525B] dark:text-[#A1A1AA]">
                    {isAdmin ? 'Host Admin' : 'Guest'}
                  </span>
                </button>

                {isAdmin && !album.seededHighlights && (
                  <button
                    type="button"
                    onClick={handlePublishHighlights}
                    disabled={publishingHighlights}
                    className="px-3.5 py-2 font-medium bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Sparkles
                      className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]"
                      aria-hidden="true"
                    />
                    {publishingHighlights ? 'Publishing...' : 'Publish 5 Highlights'}
                  </button>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => openHostConsole('consent')}
                    className="px-3.5 py-2 font-medium bg-[#18181B] dark:bg-[#F4F4F5] text-white dark:text-[#18181B] rounded-lg hover:bg-[#27272A] dark:hover:bg-white transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                    Host Console ({pendingRequests.length})
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-3 py-2 font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                {album.publicReadEnabled
                  ? 'Browsing live wedding album · Sign in with Google to upload or comment'
                  : 'Viewing editorial preview · Sign in with Google to upload and comment live'}
              </p>
            )}
          </div>
        </section>

        {/* Couple's Picks Featured Spotlight */}
        {featuredPhotos.length > 0 &&
          activeChapter === 'all' &&
          activeEffectFilter === 'all' &&
          !showFavoritesOnly && (
          <section className="max-w-[1280px] mx-auto px-6 pb-12">
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2">
                <Star
                  className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] fill-current"
                  aria-hidden="true"
                />
                <h2 className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5]">
                  Couple’s Picks
                </h2>
              </div>
              <span className="text-xs text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
                {featuredPhotos.length} curated {featuredPhotos.length === 1 ? 'frame' : 'frames'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {featuredPhotos.slice(0, 3).map((photo, idx) => {
                const spotlightOuter =
                  frameStyle === 'colorful'
                    ? `p-[3px] rounded-[18px] ${getPhotoFrameClass(photo.id, idx)}`
                    : frameStyle === 'passe_partout'
                      ? 'p-3 rounded-lg bg-[#F7F4EC] dark:bg-[#1C1B18] border border-[#DDD6C7] dark:border-[#2F2D28]'
                      : 'p-[2px] rounded-[18px] bg-gradient-to-br from-[#F3E5AB] via-[#C9A96E] to-[#9E7B3B]';
                return (
                  <button
                    key={`featured-${photo.id}`}
                    type="button"
                    onClick={() => {
                      setLaunchSlideshow(false);
                      setSelectedPhotoId(photo.id);
                    }}
                    className={`group relative h-[284px] ${spotlightOuter} shadow-[0_10px_28px_-14px_rgba(24,24,27,0.28)] text-left transition-transform duration-200 ease-out hover:-translate-y-2 hover:scale-[1.02] hover:shadow-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B4332]`}
                  >
                    <div
                      className={`relative w-full h-full ${
                        frameStyle === 'passe_partout'
                          ? 'p-[1px] rounded-[3px] bg-[#D6CEBE] dark:bg-[#3A3731]'
                          : 'p-[3px] rounded-[16px] bg-[#FAF8F3] dark:bg-[#141416]'
                      }`}
                    >
                      <div
                        className={`relative w-full h-full ${
                          frameStyle === 'passe_partout' ? 'rounded-[2px]' : 'rounded-[13px]'
                        } overflow-hidden bg-[#F2EFE9] dark:bg-[#1C1C20]`}
                      >
                        <ResilientImage
                          src={getGridThumbnailUrl(photo)}
                          alt={photo.caption || 'Featured wedding highlight'}
                          fallbackTitle={photo.caption}
                          eager={idx < 3}
                          className={`w-full h-full object-cover ${getFocalObjectClass(photo.focalPosition)} transition-transform duration-300 group-hover:scale-[1.04]`}
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent flex flex-col justify-end p-5">
                          <span className="text-xs font-medium text-white/85">
                            {CHAPTER_LABEL_MAP[photo.chapter]} · {photo.uploaderName}
                            {getQualityBadgeLabel(photo) ? ` · ${getQualityBadgeLabel(photo)}` : ''}
                          </span>
                          <p className="font-serif text-xl text-white leading-snug mt-1 line-clamp-2">
                            {photo.caption || 'Featured Wedding Moment'}
                          </p>
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Photographs Masonry Gallery (#gallery) */}
        <section id="gallery" className="max-w-[1280px] mx-auto px-6 pb-14">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
            <div>
              <h2 className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5]">
                Photographs
              </h2>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5 tabular-nums">
                {trimmedPhotoSearch
                  ? `${filteredPhotos.length} of ${chapterPhotos.length} photographs matching`
                  : `${filteredPhotos.length} ${
                      filteredPhotos.length === 1 ? 'photograph' : 'photographs'
                    } in ${showStorybookSections ? 'storybook timeline' : 'view'}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
              <div className="relative inline-flex items-center">
                <Frame
                  className="w-3.5 h-3.5 text-[#9E7B3B] dark:text-[#D4B475] absolute left-3 pointer-events-none"
                  aria-hidden="true"
                />
                <select
                  value={frameStyle}
                  onChange={(e) =>
                    handleSelectFrameStyle(e.target.value as GalleryFrameStyle)
                  }
                  aria-label="Gallery picture frame style"
                  className="h-9 pl-8 pr-3 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#C9A96E] dark:hover:border-[#D4B475] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D] transition-colors"
                >
                  {FRAME_STYLE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      Frame: {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative flex-1 sm:w-60 sm:flex-initial">
                <Search
                  className="w-3.5 h-3.5 text-[#71717A] dark:text-[#A1A1AA] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={photoSearchQuery}
                  onChange={(e) => setPhotoSearchQuery(e.target.value)}
                  placeholder="Search name, tag, or caption..."
                  aria-label="Search photographs by uploader, tagged guest, or caption"
                  className="w-full h-9 pl-8 pr-8 text-xs rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D] transition-colors"
                />
                {photoSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setPhotoSearchQuery('')}
                    aria-label="Clear photograph search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#71717A] hover:text-[#18181B] dark:hover:text-[#F4F4F5] transition-colors"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={!user && signingIn}
                onClick={() => (user ? openUploadModal('photo') : void handleSignIn())}
                className="h-9 px-3.5 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                {user ? 'Add Photos' : signingIn ? 'Signing In...' : 'Sign In to Add'}
              </button>

              {canReadAlbumData && (
                <button
                  type="button"
                  disabled={syncingGallery}
                  onClick={() => {
                    setSyncingGallery(true);
                    setSyncNonce((n) => n + 1);
                  }}
                  aria-label="Sync latest uploads from all devices"
                  className="h-9 px-3 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D] ${syncingGallery ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {syncingGallery ? 'Syncing...' : 'Sync'}
                </button>
              )}
            </div>
          </div>

          {authReady && !user && !album.publicReadEnabled && (
            <div className="mb-6 bg-[#FAF8F3] dark:bg-[#141416] border border-[#C9A96E]/60 dark:border-[#9E7B3B]/50 rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Lock
                  className="w-4 h-4 text-[#9E7B3B] dark:text-[#D4B475] shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <p className="text-xs text-[#27272A] dark:text-[#D4D4D8] leading-relaxed">
                  Showing the 5 editorial highlights only. Photos and videos uploaded from your phone or other guests remain private until you sign in with Google (or a host enables{' '}
                  <span className="font-medium">Public Guest Browse Mode</span> in Host Console).
                </p>
              </div>
              <button
                type="button"
                disabled={signingIn}
                onClick={() => void handleSignIn()}
                className="h-9 px-4 text-xs font-medium rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {signingIn ? 'Opening Google Sign-In...' : 'Sign In to See Live Uploads'}
              </button>
            </div>
          )}

          {canReadAlbumData && totalPhotoCount !== null && livePhotos.length < totalPhotoCount && (
            <div className="mb-6 bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
                Loaded {livePhotos.length} of {totalPhotoCount} shared moments. Load the rest to ensure the newest uploads from other devices are shown.
              </p>
              <button
                type="button"
                onClick={() => setPhotoLimit(Math.max(photoLimit + 500, totalPhotoCount))}
                className="h-8 px-3.5 text-xs font-medium rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors whitespace-nowrap shrink-0"
              >
                Load All {totalPhotoCount} Moments
              </button>
            </div>
          )}

          {/* Quick-Filter Bar for Photo Effects */}
          <div className="mb-6 bg-white/90 dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter gallery by photo effect">
              <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.14em] font-medium text-[#9E7B3B] dark:text-[#D4B475] mr-1.5 whitespace-nowrap">
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                Effects
              </span>

              <button
                type="button"
                role="tab"
                aria-selected={activeEffectFilter === 'all'}
                onClick={() => {
                  setActiveEffectFilter('all');
                  setPreviewEffectOnGallery(false);
                }}
                className={`h-8 px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  activeEffectFilter === 'all'
                    ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white shadow-xs'
                    : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#E4E4E7] hover:border-[#C9A96E] dark:hover:border-[#D4B475]'
                }`}
              >
                All ({chapterPhotos.length})
              </button>

              {PHOTO_FILTER_PRESETS.filter((preset) => preset.id !== 'original').map((preset) => {
                const count = effectCounts[preset.id] || 0;
                const isSelected = activeEffectFilter === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setActiveEffectFilter(preset.id)}
                    className={`h-8 px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                      isSelected
                        ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white shadow-xs'
                        : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#E4E4E7] hover:border-[#C9A96E] dark:hover:border-[#D4B475]'
                    }`}
                  >
                    {preset.label}
                    {count > 0 ? ` (${count})` : ''}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                aria-pressed={previewEffectOnGallery}
                onClick={() => {
                  if (activeEffectFilter === 'all') {
                    setActiveEffectFilter('vintage');
                    setPreviewEffectOnGallery(true);
                  } else {
                    setPreviewEffectOnGallery((prev) => !prev);
                  }
                }}
                className={`h-8 px-3 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                  previewEffectOnGallery && activeEffectFilter !== 'all'
                    ? 'bg-[#C9A96E]/20 dark:bg-[#D4B475]/20 border-[#C9A96E] dark:border-[#D4B475] text-[#785923] dark:text-[#F3E5AB]'
                    : 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:border-[#C9A96E] dark:hover:border-[#D4B475]'
                }`}
              >
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                {previewEffectOnGallery && activeEffectFilter !== 'all'
                  ? `Previewing ${PHOTO_FILTER_MAP[activeEffectFilter].label} on All`
                  : 'Preview Look on All'}
              </button>

              {activeEffectFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveEffectFilter('all');
                    setPreviewEffectOnGallery(false);
                  }}
                  className="h-8 px-2.5 text-xs font-medium rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F2EFE9] dark:hover:bg-[#1C1C20] transition-colors inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  Clear
                </button>
              )}
            </div>
          </div>

          {filteredPhotos.length === 0 ? (
            trimmedPhotoSearch ? (
              <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-12 text-center">
                <p className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] mb-2">
                  No matching photographs
                </p>
                <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] mb-6">
                  No photographs matched “{photoSearchQuery.trim()}” in this view.
                </p>
                <button
                  type="button"
                  onClick={() => setPhotoSearchQuery('')}
                  className="px-5 py-2.5 text-sm font-medium bg-white dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors"
                >
                  Clear Search
                </button>
              </div>
            ) : activeEffectFilter !== 'all' ? (
              <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-12 text-center">
                <p className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] mb-2">
                  No {PHOTO_FILTER_MAP[activeEffectFilter].label} photographs uploaded yet
                </p>
                <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] mb-6 max-w-lg mx-auto">
                  Upload a moment with the {PHOTO_FILTER_MAP[activeEffectFilter].label} preset or preview the entire gallery in {PHOTO_FILTER_MAP[activeEffectFilter].label} tones right now.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setPreviewEffectOnGallery(true)}
                    className="px-5 py-2.5 text-sm font-medium bg-white dark:bg-[#1C1C20] border border-[#C9A96E] dark:border-[#D4B475] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:bg-[#FAF8F3] dark:hover:bg-[#232328] transition-colors inline-flex items-center gap-2"
                  >
                    <Eye className="w-4 h-4 text-[#9E7B3B] dark:text-[#D4B475]" aria-hidden="true" />
                    Preview Gallery in {PHOTO_FILTER_MAP[activeEffectFilter].label}
                  </button>
                  <button
                    type="button"
                    disabled={!user && signingIn}
                    onClick={() =>
                      user
                        ? openUploadModal('photo', activeEffectFilter)
                        : void handleSignIn()
                    }
                    className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors"
                  >
                    {user
                      ? `Upload with ${PHOTO_FILTER_MAP[activeEffectFilter].label}`
                      : signingIn
                        ? 'Signing In...'
                        : 'Sign In to Upload'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-12 text-center">
                <p className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] mb-2">
                  No photographs in this chapter yet
                </p>
                <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] mb-6">
                  Be the first guest to upload a filtered moment from this part of the celebration.
                </p>
                <button
                  type="button"
                  disabled={!user && signingIn}
                  onClick={() => (user ? openUploadModal('photo') : void handleSignIn())}
                  className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors"
                >
                  {user ? 'Upload Photos' : signingIn ? 'Signing In...' : 'Sign In to Upload'}
                </button>
              </div>
            )
          ) : (
            (() => {
              const renderPhotoCard = (photo: PhotoRecord, idx: number) => {
                const isFavorited = favoritedPhotoIds.has(photo.id);
                const isToggling = togglingFavoriteIds.has(photo.id);
                const dims = getBestMediaDimensions(photo);

                const outerFrameClass =
                  frameStyle === 'colorful'
                    ? `p-[3px] rounded-[18px] ${getPhotoFrameClass(photo.id, idx)} shadow-sm`
                    : frameStyle === 'passe_partout'
                      ? 'p-3.5 sm:p-4 rounded-lg bg-[#F7F4EC] dark:bg-[#1C1B18] border border-[#DDD6C7] dark:border-[#2F2D28] shadow-[0_12px_30px_-14px_rgba(24,24,27,0.24)]'
                      : frameStyle === 'polaroid'
                        ? 'p-2.5 pb-3.5 rounded-sm bg-[#FFFDF9] dark:bg-[#1D1C1A] border border-[#E6E0D4] dark:border-[#2F2C27] shadow-[0_12px_28px_-12px_rgba(0,0,0,0.28)]'
                        : 'p-[2px] rounded-2xl bg-gradient-to-br from-[#F3E5AB] via-[#C9A96E] to-[#9E7B3B] shadow-[0_10px_28px_-14px_rgba(158,123,59,0.45)]';

                const innerBezelClass =
                  frameStyle === 'colorful'
                    ? 'p-[2px] rounded-[15px] bg-white dark:bg-[#141416]'
                    : frameStyle === 'passe_partout'
                      ? 'p-[1px] rounded-[3px] bg-[#D6CEBE] dark:bg-[#3A3731] shadow-inner'
                      : frameStyle === 'polaroid'
                        ? ''
                        : 'p-[5px] rounded-[14px] bg-[#FAF8F3] dark:bg-[#141416]';

                const imageRadiusClass =
                  frameStyle === 'colorful'
                    ? 'rounded-[13px]'
                    : frameStyle === 'passe_partout'
                      ? 'rounded-[2px]'
                      : frameStyle === 'polaroid'
                        ? 'rounded-[2px] border border-[#ECE6DA] dark:border-[#2B2824]'
                        : 'rounded-[10px]';

                return (
                  <article key={photo.id} className="group flex flex-col break-inside-avoid mb-6">
                    <div
                      className={`relative ${outerFrameClass} transition-transform duration-200 ease-out group-hover:-translate-y-2 group-hover:scale-[1.02] group-hover:shadow-xl`}
                    >
                      <div className={`relative w-full ${innerBezelClass}`}>
                        <div
                          className={`relative w-full ${imageRadiusClass} overflow-hidden bg-[#F2EFE9] dark:bg-[#1C1C20]`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setLaunchSlideshow(false);
                              setSelectedPhotoId(photo.id);
                            }}
                            className="relative w-full block text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B4332]"
                          >
                            <ResilientImage
                              src={getGridThumbnailUrl(photo)}
                              alt={photo.caption || 'Wedding album moment'}
                              fallbackTitle={photo.caption}
                              width={dims.width}
                              height={dims.height}
                              eager={idx < 4}
                              className={`w-full h-auto block object-cover ${getFocalObjectClass(photo.focalPosition)} transition-transform duration-300 group-hover:scale-[1.03]`}
                            />
                            {activeGalleryPreviewPreset && activeGalleryPreviewPreset.previewClass && (
                              <>
                                <ResilientImage
                                  src={getGridThumbnailUrl(photo)}
                                  alt=""
                                  silentError
                                  eager={idx < 4}
                                  className={`pointer-events-none absolute inset-0 w-full h-full object-cover ${getFocalObjectClass(photo.focalPosition)} transition-transform duration-300 group-hover:scale-[1.03] ${activeGalleryPreviewPreset.previewClass}`}
                                />
                                {activeGalleryPreviewPreset.vignetteClass && (
                                  <div
                                    aria-hidden="true"
                                    className={`pointer-events-none absolute inset-0 ${activeGalleryPreviewPreset.vignetteClass}`}
                                  />
                                )}
                              </>
                            )}
                            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-end justify-between p-3.5">
                              <span className="text-xs font-medium text-white">
                                {getQualityBadgeLabel(photo)
                                  ? `${getQualityBadgeLabel(photo)} · View`
                                  : 'View & Rotate'}
                              </span>
                              <span className="text-xs text-white/90 inline-flex items-center gap-2.5 tabular-nums">
                                <span className="inline-flex items-center gap-1">
                                  <Heart className="w-3.5 h-3.5" aria-hidden="true" />
                                  {photo.favoritesCount}
                                </span>
                                <span className="inline-flex items-center gap-1">
                                  <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                                  {photo.commentCount}
                                </span>
                              </span>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              void handleToggleFavorite(photo, {
                                x: rect.left + rect.width / 2,
                                y: rect.top + rect.height / 2,
                              });
                            }}
                            disabled={isToggling}
                            aria-pressed={isFavorited}
                            aria-label={
                              isFavorited ? 'Remove favorite bookmark' : 'Bookmark as favorite'
                            }
                            className={`absolute top-2.5 right-2.5 z-10 w-9 h-9 rounded-full flex items-center justify-center transition-colors shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                              isFavorited
                                ? 'bg-white text-[#E11D48]'
                                : 'bg-black/55 text-white hover:bg-black/75'
                            }`}
                          >
                            <Heart
                              className={`w-4 h-4 ${isFavorited ? 'fill-current' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                        </div>

                        {frameStyle === 'polaroid' && (
                          <div className="pt-3 px-1 space-y-1.5">
                            <p className="font-serif italic text-[15px] text-[#27272A] dark:text-[#E4E4E7] leading-snug line-clamp-2">
                              {photo.caption || 'Shared wedding moment'}
                            </p>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                              <span className="truncate">
                                {CHAPTER_LABEL_MAP[photo.chapter]} · {photo.uploaderName}
                              </span>
                              <span className="inline-flex items-center gap-2 shrink-0 tabular-nums">
                                <span className="inline-flex items-center gap-0.5">
                                  <Heart
                                    className={`w-3 h-3 ${isFavorited ? 'fill-[#E11D48] text-[#E11D48]' : ''}`}
                                    aria-hidden="true"
                                  />
                                  {photo.favoritesCount}
                                </span>
                                <span className="inline-flex items-center gap-0.5">
                                  <MessageSquare className="w-3 h-3" aria-hidden="true" />
                                  {photo.commentCount}
                                </span>
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {frameStyle !== 'polaroid' && (
                      <div className="pt-3 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-medium text-[#18181B] dark:text-[#F4F4F5] shrink-0">
                              {CHAPTER_LABEL_MAP[photo.chapter]}
                            </span>
                            <span aria-hidden="true">·</span>
                            {!photo.isPreviewOnly ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setProfileTarget({
                                    uid: photo.uploaderUid,
                                    name: photo.uploaderName,
                                    avatar: photo.uploaderAvatar,
                                  })
                                }
                                className="truncate hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-2 text-left"
                              >
                                {photo.uploaderName}
                              </button>
                            ) : (
                              <span className="truncate">{photo.uploaderName}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                            <button
                              type="button"
                              onClick={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                void handleToggleFavorite(photo, {
                                  x: rect.left + rect.width / 2,
                                  y: rect.top + rect.height / 2,
                                });
                              }}
                              disabled={isToggling}
                              aria-label={`${photo.favoritesCount} likes — toggle favorite`}
                              className={`inline-flex items-center gap-1 transition-colors ${
                                isFavorited
                                  ? 'text-[#BE123C] dark:text-[#FDA4AF] font-medium'
                                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                              }`}
                            >
                              <Heart
                                className={`w-3 h-3 ${isFavorited ? 'fill-[#E11D48] text-[#E11D48]' : ''}`}
                                aria-hidden="true"
                              />
                              {photo.favoritesCount}
                            </button>
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="w-3 h-3" aria-hidden="true" />
                              {photo.commentCount}
                            </span>
                          </div>
                        </div>

                        <p className="text-sm text-[#18181B] dark:text-[#F4F4F5] leading-snug line-clamp-2">
                          {photo.caption || 'Shared wedding moment'}
                        </p>

                        {photo.taggedNames && photo.taggedNames.length > 0 && (
                          <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] inline-flex items-center gap-1.5 pt-0.5 truncate">
                            <Users
                              className="w-3 h-3 text-[#1B4332] dark:text-[#74C69D] shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              Featuring {photo.taggedNames.join(', ')}
                            </span>
                          </p>
                        )}

                        {photo.status === 'removal_requested' && (
                          <p className="text-xs text-[#92400E] dark:text-[#FCD34D] inline-flex items-center gap-1.5 pt-0.5">
                            <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            Removal pending host consent
                          </p>
                        )}
                      </div>
                    )}
                  </article>
                );
              };

              if (showStorybookSections && storybookPhotoChapters.length > 0) {
                return (
                  <div className="space-y-12">
                    {storybookPhotoChapters.map((group) => (
                      <div key={group.chapter} className="space-y-5">
                        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-3 border-b border-[#C9A96E]/35 dark:border-[#27272A]">
                          <div>
                            <p className="text-[11px] uppercase tracking-[0.18em] font-medium text-[#9E7B3B] dark:text-[#D4B475]">
                              {group.meta.roman} · {group.meta.timeLabel}
                            </p>
                            <h3 className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] mt-0.5">
                              {group.meta.title}
                            </h3>
                            <p className="font-serif italic text-sm text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                              “{group.meta.quote}”
                            </p>
                          </div>
                          <span className="text-xs text-[#71717A] dark:text-[#A1A1AA] tabular-nums shrink-0">
                            {group.items.length}{' '}
                            {group.items.length === 1 ? 'photograph' : 'photographs'}
                          </span>
                        </div>

                        <div className="columns-1 sm:columns-2 md:columns-3 lg:columns-4 gap-6">
                          {group.items.map((photo, idx) => renderPhotoCard(photo, idx))}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              }

              return (
                <div className="space-y-5">
                  {activeChapter !== 'all' && STORYBOOK_CHAPTER_META[activeChapter] && (
                    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-3 border-b border-[#C9A96E]/35 dark:border-[#27272A]">
                      <div>
                        <p className="text-[11px] uppercase tracking-[0.18em] font-medium text-[#9E7B3B] dark:text-[#D4B475]">
                          {STORYBOOK_CHAPTER_META[activeChapter].roman} ·{' '}
                          {STORYBOOK_CHAPTER_META[activeChapter].timeLabel}
                        </p>
                        <h3 className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5] mt-0.5">
                          {STORYBOOK_CHAPTER_META[activeChapter].title}
                        </h3>
                        <p className="font-serif italic text-sm text-[#52525B] dark:text-[#A1A1AA]">
                          “{STORYBOOK_CHAPTER_META[activeChapter].quote}”
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="columns-1 sm:columns-2 md:columns-3 lg:columns-4 gap-6">
                    {filteredPhotos.map((photo, idx) => renderPhotoCard(photo, idx))}
                  </div>
                </div>
              );
            })()
          )}

          {((totalPhotoCount !== null && livePhotos.length < totalPhotoCount) ||
            livePhotos.length >= photoLimit) && (
            <div className="mt-10 flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => setPhotoLimit((prev) => prev + 500)}
                className="px-6 py-2.5 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors shadow-xs tabular-nums"
              >
                {totalPhotoCount !== null && totalPhotoCount > livePhotos.length
                  ? `Load More Moments (Showing ${livePhotos.length} of ${totalPhotoCount})`
                  : 'Load More Moments'}
              </button>
            </div>
          )}
        </section>

        {/* Wedding Videos Row Grid (#videos) */}
        <section
          id="videos"
          className="max-w-[1280px] mx-auto px-6 pt-12 pb-16 border-t border-[#E7E5E0] dark:border-[#27272A]"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
            <div>
              <h2 className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] inline-flex items-center gap-2">
                <Film
                  className="w-5 h-5 text-[#1B4332] dark:text-[#74C69D]"
                  aria-hidden="true"
                />
                Wedding Videos
              </h2>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5 tabular-nums">
                {trimmedVideoSearch
                  ? `${filteredVideos.length} of ${chapterVideos.length} clips matching`
                  : `${filteredVideos.length} ${
                      filteredVideos.length === 1 ? 'video clip' : 'video clips'
                    } in view`}
              </p>
            </div>

            <div className="flex items-center gap-2.5 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-64">
                <Search
                  className="w-3.5 h-3.5 text-[#71717A] dark:text-[#A1A1AA] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={videoSearchQuery}
                  onChange={(e) => setVideoSearchQuery(e.target.value)}
                  placeholder="Search name, tag, or caption..."
                  aria-label="Search wedding videos by uploader, tagged guest, or caption"
                  className="w-full pl-8 pr-8 py-2 text-xs rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D] transition-colors"
                />
                {videoSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setVideoSearchQuery('')}
                    aria-label="Clear video search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#71717A] hover:text-[#18181B] dark:hover:text-[#F4F4F5] transition-colors"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={!user && signingIn}
                onClick={() => (user ? openUploadModal('video') : void handleSignIn())}
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Video className="w-3.5 h-3.5" aria-hidden="true" />
                {user ? 'Upload Video' : signingIn ? 'Signing In...' : 'Sign In'}
              </button>
            </div>
          </div>

          {filteredVideos.length === 0 ? (
            trimmedVideoSearch ? (
              <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-10 text-center">
                <p className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5] mb-1.5">
                  No matching videos
                </p>
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed mb-5">
                  No video clips matched “{videoSearchQuery.trim()}”.
                </p>
                <button
                  type="button"
                  onClick={() => setVideoSearchQuery('')}
                  className="px-4 py-2 text-xs font-medium bg-white dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors"
                >
                  Clear Search
                </button>
              </div>
            ) : (
              <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-10 text-center">
                <div className="w-11 h-11 rounded-full bg-[#F2EFE9] dark:bg-[#1C1C20] flex items-center justify-center mx-auto mb-3">
                  <Film
                    className="w-5 h-5 text-[#1B4332] dark:text-[#74C69D]"
                    aria-hidden="true"
                  />
                </div>
                <p className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5] mb-1.5">
                  No wedding videos yet
                </p>
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed mb-5">
                  Share toasts, vows, and first-dance clips (MP4, WebM, or MOV — large HD videos supported).
                </p>
                <button
                  type="button"
                  disabled={!user && signingIn}
                  onClick={() => (user ? openUploadModal('video') : void handleSignIn())}
                  className="px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors"
                >
                  {user ? 'Add First Video' : signingIn ? 'Signing In...' : 'Sign In to Upload'}
                </button>
              </div>
            )
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredVideos.map((video) => {
                const isFavorited = favoritedPhotoIds.has(video.id);
                const isToggling = togglingFavoriteIds.has(video.id);
                return (
                  <article key={video.id} className="group flex flex-col">
                    <div className="relative aspect-video w-full rounded-2xl overflow-hidden bg-black border border-[#E7E5E0] dark:border-[#27272A]">
                      <button
                        type="button"
                        onClick={() => {
                          setLaunchSlideshow(false);
                          setSelectedPhotoId(video.id);
                        }}
                        className="w-full h-full block text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B4332]"
                      >
                        <ResilientVideo
                          src={getBestMediaUrl(video)}
                          poster={video.thumbnailUrl || undefined}
                          fallbackTitle={video.caption}
                          preload="metadata"
                          muted
                          playsInline
                          onErrorStateChange={(failed) => {
                            setBrokenVideoIds((prev) => {
                              const already = prev.has(video.id);
                              if (failed === already) return prev;
                              const next = new Set(prev);
                              if (failed) next.add(video.id);
                              else next.delete(video.id);
                              return next;
                            });
                          }}
                          className={`w-full h-full object-cover ${getFocalObjectClass(video.focalPosition)}`}
                        />
                        {!brokenVideoIds.has(video.id) && (
                          <div className="absolute inset-0 bg-black/25 group-hover:bg-black/40 transition-colors flex items-center justify-center">
                            <span className="w-12 h-12 rounded-full bg-white/95 text-[#18181B] flex items-center justify-center shadow-md group-hover:scale-105 transition-transform">
                              <Play className="w-5 h-5 fill-current ml-0.5" aria-hidden="true" />
                            </span>
                          </div>
                        )}
                        <span className="absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded bg-black/75 text-white text-[11px] font-medium tabular-nums">
                          {formatDuration(video.durationSeconds)}
                          {getQualityBadgeLabel(video) ? ` · ${getQualityBadgeLabel(video)}` : ''}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          void handleToggleFavorite(video, {
                            x: rect.left + rect.width / 2,
                            y: rect.top + rect.height / 2,
                          });
                        }}
                        disabled={isToggling}
                        aria-pressed={isFavorited}
                        aria-label={
                          isFavorited ? 'Remove favorite bookmark' : 'Bookmark video as favorite'
                        }
                        className={`absolute top-2.5 right-2.5 z-10 w-9 h-9 rounded-full flex items-center justify-center transition-colors shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                          isFavorited
                            ? 'bg-white text-[#E11D48]'
                            : 'bg-black/60 text-white hover:bg-black/80'
                        }`}
                      >
                        <Heart
                          className={`w-4 h-4 ${isFavorited ? 'fill-current' : ''}`}
                          aria-hidden="true"
                        />
                      </button>
                    </div>

                    <div className="pt-3 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-medium text-[#18181B] dark:text-[#F4F4F5] shrink-0">
                            {CHAPTER_LABEL_MAP[video.chapter]}
                          </span>
                          <span aria-hidden="true">·</span>
                          {!video.isPreviewOnly ? (
                            <button
                              type="button"
                              onClick={() =>
                                setProfileTarget({
                                  uid: video.uploaderUid,
                                  name: video.uploaderName,
                                  avatar: video.uploaderAvatar,
                                })
                              }
                              className="truncate hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-2 text-left"
                            >
                              {video.uploaderName}
                            </button>
                          ) : (
                            <span className="truncate">{video.uploaderName}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              void handleToggleFavorite(video, {
                                x: rect.left + rect.width / 2,
                                y: rect.top + rect.height / 2,
                              });
                            }}
                            disabled={isToggling}
                            aria-label={`${video.favoritesCount} likes — toggle favorite`}
                            className={`inline-flex items-center gap-1 transition-colors ${
                              isFavorited
                                ? 'text-[#BE123C] dark:text-[#FDA4AF] font-medium'
                                : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                            }`}
                          >
                            <Heart
                              className={`w-3 h-3 ${isFavorited ? 'fill-[#E11D48] text-[#E11D48]' : ''}`}
                              aria-hidden="true"
                            />
                            {video.favoritesCount}
                          </button>
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="w-3 h-3" aria-hidden="true" />
                            {video.commentCount}
                          </span>
                        </div>
                      </div>

                      <p className="text-sm text-[#18181B] dark:text-[#F4F4F5] leading-snug line-clamp-2">
                        {video.caption || 'Shared wedding video'}
                      </p>

                      {video.taggedNames && video.taggedNames.length > 0 && (
                        <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] inline-flex items-center gap-1.5 pt-0.5 truncate">
                          <Users
                            className="w-3 h-3 text-[#1B4332] dark:text-[#74C69D] shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">Featuring {video.taggedNames.join(', ')}</span>
                        </p>
                      )}

                      {video.status === 'removal_requested' && (
                        <p className="text-xs text-[#92400E] dark:text-[#FCD34D] inline-flex items-center gap-1.5 pt-0.5">
                          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          Removal pending host consent
                        </p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Written Guestbook Wishes & Toasts (#wishes) */}
        <section
          id="wishes"
          className="border-t border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] py-16"
        >
          <div className="max-w-[1280px] mx-auto px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5 space-y-5">
              <div className="space-y-2.5">
                <p className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] inline-flex items-center gap-1.5">
                  <Feather className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                  Written Guestbook
                </p>
                <h2 className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] text-balance">
                  Leave a heartfelt wish or toast for {album.title}
                </h2>
                <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] leading-relaxed">
                  Share blessings, marriage advice, or a favorite memory from the celebration. Every note is preserved alongside the photographs in the printable Keepsake Guestbook.
                </p>
              </div>

              {user ? (
                <form
                  onSubmit={(e) => void handleSubmitWish(e)}
                  className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-5 space-y-4"
                >
                  <div>
                    <label
                      htmlFor="wish-relationship-input"
                      className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-1.5"
                    >
                      How you know the couple (optional)
                    </label>
                    <input
                      id="wish-relationship-input"
                      type="text"
                      value={wishRelationship}
                      onChange={(e) =>
                        setWishRelationship(e.target.value.slice(0, FIELD_LIMITS.RELATIONSHIP_MAX))
                      }
                      placeholder="e.g. College Friends · Table 4"
                      className="w-full h-10 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="wish-message-input"
                      className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-1.5"
                    >
                      Your Wedding Wish
                    </label>
                    <textarea
                      id="wish-message-input"
                      rows={3}
                      required
                      minLength={FIELD_LIMITS.WISH_MIN}
                      value={wishMessage}
                      onChange={(e) =>
                        setWishMessage(e.target.value.slice(0, FIELD_LIMITS.WISH_MAX))
                      }
                      placeholder="Wishing you decades of Tuscan sunshine, late-night laughter, and effortless grace..."
                      className="w-full rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] p-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    />
                  </div>
                  {wishError && (
                    <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5]">{wishError}</p>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-[#71717A] dark:text-[#A1A1AA] tabular-nums">
                      {wishMessage.length}/{FIELD_LIMITS.WISH_MAX}
                    </span>
                    <button
                      type="submit"
                      disabled={submittingWish || wishMessage.trim().length < FIELD_LIMITS.WISH_MIN}
                      className="px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 transition-colors"
                    >
                      {submittingWish ? 'Signing Guestbook...' : 'Sign Guestbook'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-6 space-y-4">
                  <p className="text-sm text-[#52525B] dark:text-[#A1A1AA]">
                    {album.publicReadEnabled
                      ? 'Browsing guestbook wishes live · Sign in with Google to add your own blessing or toast.'
                      : 'Sign in with Google to sign the wedding guestbook and view every guest’s written wishes in real time.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleSignIn()}
                    disabled={signingIn}
                    className="px-4 py-2.5 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-60 transition-colors"
                  >
                    {signingIn ? 'Opening Google Sign-In...' : 'Sign In to Write a Wish'}
                  </button>
                </div>
              )}
            </div>

            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
                  {wishes.length} {wishes.length === 1 ? 'Wish' : 'Wishes'} Recorded
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGuestbookModal(true)}
                  className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:underline"
                >
                  Open Printable Keepsake →
                </button>
              </div>

              {wishes.length === 0 ? (
                <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-8 text-center">
                  <p className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5] mb-1.5">
                    {user || album.publicReadEnabled
                      ? 'Be the first to sign the guestbook'
                      : 'Guestbook wishes appear after sign-in'}
                  </p>
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                    Write a warm note for {album.title} to start the keepsake collection.
                  </p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {wishes.map((wish) => (
                      <article
                        key={wish.id}
                        className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-5 flex flex-col justify-between gap-4"
                      >
                        <p className="font-serif text-lg text-[#18181B] dark:text-[#F4F4F5] leading-relaxed">
                          “{wish.message}”
                        </p>
                        <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#F2EFE9] dark:border-[#27272A] text-xs">
                          <div className="min-w-0">
                            <p className="font-medium text-[#18181B] dark:text-[#F4F4F5] truncate">
                              {wish.authorName}
                            </p>
                            {wish.relationship && (
                              <p className="text-[#52525B] dark:text-[#A1A1AA] truncate">
                                {wish.relationship}
                              </p>
                            )}
                          </div>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteWish(wish.id)}
                              disabled={deletingWishId === wish.id}
                              aria-label="Remove guestbook wish"
                              className="p-1.5 rounded-lg text-[#991B1B] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/40 disabled:opacity-50 shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                  {((totalWishCount !== null && wishes.length < totalWishCount) ||
                    wishes.length >= wishLimit) && (
                    <div className="pt-2 flex justify-center">
                      <button
                        type="button"
                        onClick={() => setWishLimit((prev) => prev + 300)}
                        className="px-5 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors tabular-nums"
                      >
                        {totalWishCount !== null && totalWishCount > wishes.length
                          ? `Load More Wishes (Showing ${wishes.length} of ${totalWishCount})`
                          : 'Load More Wishes'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </section>

        {/* Guest Removal Consent Policy & Personal Request Tracker */}
        <section
          id="policy"
          className="border-t border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] py-16"
        >
          <div className="max-w-[1280px] mx-auto px-6 grid grid-cols-1 lg:grid-cols-12 gap-10">
            <div className="lg:col-span-5 space-y-3">
              <p className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA]">
                Album Stewardship
              </p>
              <h2 className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] text-balance">
                Shared freely, removed only with host consent
              </h2>
              <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] leading-relaxed">
                Every photograph uploaded by a guest is immediately visible to everyone at
                the wedding, along with live guestbook notes. To prevent accidental
                deletion of shared memories, guests cannot delete photographs directly.
                If you uploaded a frame by mistake, you can send a removal request for
                the hosts to review and approve.
              </p>
            </div>

            <div id="requests" className="lg:col-span-7">
              <div className="bg-[#FAF9F6] dark:bg-[#0B0B0C] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <h3 className="text-sm font-semibold text-[#18181B] dark:text-[#F4F4F5] flex items-center gap-2">
                    <Lock
                      className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D]"
                      aria-hidden="true"
                    />
                    {isAdmin ? 'Host Consent Overview' : 'Your Removal Requests'}
                  </h3>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => openHostConsole('consent')}
                      className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:underline whitespace-nowrap"
                    >
                      Open Host Console →
                    </button>
                  )}
                </div>

                {!user ? (
                  <p className="text-sm text-[#52525B] dark:text-[#A1A1AA]">
                    Sign in with Google to upload photographs, post comments, or check the
                    status of any removal consent requests you submit.
                  </p>
                ) : removalRequests.length === 0 ? (
                  <p className="text-sm text-[#52525B] dark:text-[#A1A1AA]">
                    {isAdmin
                      ? 'No removal consent requests have been submitted yet.'
                      : 'You have not submitted any removal requests. Open any photo you uploaded to request host consent.'}
                  </p>
                ) : (
                  <ul className="divide-y divide-[#E7E5E0] dark:divide-[#27272A]">
                    {removalRequests.slice(0, 6).map((req) => (
                      <li
                        key={req.id}
                        className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-4 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[#18181B] dark:text-[#F4F4F5] truncate">
                            {req.reason}
                          </p>
                          <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                            Requested by {req.requestedByName}
                            {req.adminNote ? ` · Host note: ${req.adminNote}` : ''}
                          </p>
                        </div>
                        <span
                          className={`text-xs font-medium shrink-0 ${
                            req.status === 'pending'
                              ? 'text-[#92400E] dark:text-[#FCD34D]'
                              : req.status === 'approved'
                                ? 'text-[#991B1B] dark:text-[#FCA5A5]'
                                : 'text-[#1B4332] dark:text-[#74C69D]'
                          }`}
                        >
                          {req.status === 'pending'
                            ? 'Awaiting Consent'
                            : req.status === 'approved'
                              ? 'Approved & Removed'
                              : 'Declined · Kept'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer
        className={`border-t border-[#C9A96E]/35 dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] py-9 ${
          printModalActive ? 'print:hidden' : ''
        }`}
      >
        <div className="max-w-[1280px] mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#52525B] dark:text-[#A1A1AA]">
          <div className="flex items-center gap-3">
            <MonogramCrest title={album.title} variant="seal" size="sm" />
            <span>
              {album.title} · Wedding Album · {album.subtitle}
            </span>
          </div>
          <span>Collaborative Wedding Keepsake · Protected Archive</span>
        </div>
      </footer>

      <UploadModal
        open={showUploadModal}
        user={user}
        initialMode={uploadInitialMode}
        initialFilter={uploadInitialFilter}
        albumTitle={album.title}
        albumSubtitle={album.subtitle}
        passcodeRequired={passcodeRequired}
        passcodeSha256={album.passcodeSha256}
        passcodeUnlocked={passcodeUnlocked}
        serverPasscodeConfigured={serverPasscodeStatus.configured}
        onUnlockPasscode={handleUnlockPasscode}
        onClose={() => setShowUploadModal(false)}
        onUploaded={(newId) => {
          setActiveChapter('all');
          setActiveEffectFilter('all');
          setPreviewEffectOnGallery(false);
          setShowFavoritesOnly(false);
          setPhotoSearchQuery('');
          setVideoSearchQuery('');
          setSelectedPhotoId(newId);
          triggerCelebration('photo', `Moment shared to ${album.title}’s wedding album!`);
        }}
      />

      <LightboxModal
        photo={selectedPhoto}
        photos={selectedPhoto?.mediaType === 'video' ? filteredVideos : filteredPhotos}
        album={album}
        user={user}
        isAdmin={isAdmin}
        favoritedPhotoIds={favoritedPhotoIds}
        matchingRequest={matchingRequestForSelected}
        initialSlideshow={launchSlideshow}
        initialFilterId={
          previewEffectOnGallery && activeEffectFilter !== 'all'
            ? activeEffectFilter
            : 'original'
        }
        onToggleFavorite={(p, origin) => void handleToggleFavorite(p, origin)}
        onSelectPhoto={(p) => setSelectedPhotoId(p.id)}
        onClose={() => {
          setLaunchSlideshow(false);
          setSelectedPhotoId(null);
        }}
        onRequireSignIn={() => void handleSignIn()}
      />

      <HostConsoleModal
        open={showHostConsole}
        initialTab={hostConsoleTab}
        adminUser={user}
        album={album}
        photos={allPhotos}
        tracks={audioTracks}
        requests={removalRequests}
        onClose={() => setShowHostConsole(false)}
      />

      <GuestbookPrintModal
        open={showGuestbookModal}
        album={album}
        photos={allPhotos}
        wishes={wishes}
        isSignedIn={Boolean(user)}
        publicReadEnabled={Boolean(album.publicReadEnabled)}
        onClose={() => setShowGuestbookModal(false)}
      />

      <ReceptionWallModal
        open={showReceptionWall}
        album={album}
        photos={allPhotos}
        onClose={() => setShowReceptionWall(false)}
      />

      <GuestProfileModal
        open={Boolean(profileTarget)}
        target={profileTarget}
        isOwnProfile={Boolean(user && profileTarget && user.uid === profileTarget.uid)}
        isAdminProfile={Boolean(
          isAdmin && user && profileTarget && user.uid === profileTarget.uid
        )}
        allPhotos={allPhotos}
        favoritedPhotoIds={favoritedPhotoIds}
        onSelectPhoto={(p) => {
          setLaunchSlideshow(false);
          setSelectedPhotoId(p.id);
        }}
        onOpenUpload={() => openUploadModal('photo')}
        onClose={() => setProfileTarget(null)}
      />

      <OfflineIndicator />
      <RomanticConfetti
        burst={celebrationBurst}
        intensity={album.confettiIntensity || 'vibrant'}
      />
    </div>
  );
}
