import { useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import {
  BookOpen,
  Clock,
  Heart,
  Lock,
  MessageSquare,
  Moon,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Star,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import { GuestbookPrintModal } from './components/GuestbookPrintModal';
import {
  GuestProfileModal,
  type ProfileTarget,
} from './components/GuestProfileModal';
import { HostConsoleModal } from './components/HostConsoleModal';
import { LightboxModal } from './components/LightboxModal';
import { ResilientImage } from './components/ResilientImage';
import { UploadModal } from './components/UploadModal';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  checkIsUserAdmin,
  publishOfficialHighlights,
  togglePhotoFavorite,
} from './services/albumService';
import {
  ALBUM_ID,
  CHAPTER_LABEL_MAP,
  CHAPTER_OPTIONS,
  CURATED_HIGHLIGHTS,
  HERO_COVER_IMAGE,
  type AlbumRecord,
  type PhotoRecord,
  type RemovalRequestRecord,
  type WeddingChapter,
} from './types/album';

const THEME_STORAGE_KEY = 'wedding-album-theme';
const PASSCODE_STORAGE_KEY = 'wedding-passcode-hash';

const DEFAULT_ALBUM: AlbumRecord = {
  id: ALBUM_ID,
  title: 'Elena & Marcus',
  subtitle: 'Villa Cortona · September 19, 2026',
  coverImageUrl: HERO_COVER_IMAGE,
  passcodeEnabled: false,
  passcodeSha256: '',
  seededHighlights: false,
};

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authError, setAuthError] = useState('');

  const [album, setAlbum] = useState<AlbumRecord>(DEFAULT_ALBUM);
  const [livePhotos, setLivePhotos] = useState<PhotoRecord[]>([]);
  const [publishingHighlights, setPublishingHighlights] = useState(false);
  const [removalRequests, setRemovalRequests] = useState<RemovalRequestRecord[]>([]);

  const [activeChapter, setActiveChapter] = useState<WeddingChapter | 'all'>('all');
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [favoritedPhotoIds, setFavoritedPhotoIds] = useState<Set<string>>(() => new Set());
  const [togglingFavoriteIds, setTogglingFavoriteIds] = useState<Set<string>>(() => new Set());

  const [unlockedPasscodeHash, setUnlockedPasscodeHash] = useState<string>(() => {
    try {
      return localStorage.getItem(PASSCODE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showHostConsole, setShowHostConsole] = useState(false);
  const [showGuestbookModal, setShowGuestbookModal] = useState(false);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [launchSlideshow, setLaunchSlideshow] = useState(false);
  const [profileTarget, setProfileTarget] = useState<ProfileTarget | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures
    }
  }, [theme]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setIsAdmin(false);
        setAlbum(DEFAULT_ALBUM);
        setLivePhotos([]);
        setRemovalRequests([]);
        setFavoritedPhotoIds(new Set());
        setShowFavoritesOnly(false);
        return;
      }
      void checkIsUserAdmin(currentUser)
        .then((adminFlag) => setIsAdmin(adminFlag))
        .catch(() => setIsAdmin(false));
    });
    return unsubscribe;
  }, []);

  // Subscribe to live album metadata (title, subtitle, cover, passcode, highlight sentinel)
  useEffect(() => {
    if (!authReady || !user) return;
    const path = `albums/${ALBUM_ID}`;
    const unsubscribe = onSnapshot(
      doc(db, 'albums', ALBUM_ID),
      (snap) => {
        if (!snap.exists()) {
          setAlbum(DEFAULT_ALBUM);
          return;
        }
        const d = snap.data();
        setAlbum({
          id: snap.id,
          title: String(d.title || DEFAULT_ALBUM.title),
          subtitle: String(d.subtitle || DEFAULT_ALBUM.subtitle),
          coverImageUrl: String(d.coverImageUrl || HERO_COVER_IMAGE),
          passcodeEnabled: Boolean(d.passcodeEnabled),
          passcodeSha256: String(d.passcodeSha256 || ''),
          seededHighlights: Boolean(d.seededHighlights),
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, path);
      }
    );
    return unsubscribe;
  }, [authReady, user]);

  // Real-time photo gallery subscription
  useEffect(() => {
    if (!authReady || !user) return;
    const path = 'photos';
    const photosQuery = query(
      collection(db, 'photos'),
      where('albumId', '==', ALBUM_ID),
      limit(100)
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
            uploaderName: String(d.uploaderName || 'Wedding Guest'),
            uploaderAvatar: String(d.uploaderAvatar || ''),
            width: Number(d.width || 1200),
            height: Number(d.height || 900),
            isFeatured: Boolean(d.isFeatured),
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
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    return unsubscribe;
  }, [authReady, user]);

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
    if (!user) return previewPhotos;
    if (album.seededHighlights) return livePhotos;
    const liveIds = new Set(livePhotos.map((p) => p.id));
    const remainingPreviews = previewPhotos.filter((p) => !liveIds.has(p.id));
    return [...livePhotos, ...remainingPreviews];
  }, [user, album.seededHighlights, livePhotos, previewPhotos]);

  const featuredPhotos = useMemo(
    () => allPhotos.filter((p) => p.isFeatured),
    [allPhotos]
  );

  const filteredPhotos = useMemo(() => {
    return allPhotos.filter((p) => {
      if (activeChapter !== 'all' && p.chapter !== activeChapter) return false;
      if (showFavoritesOnly && !favoritedPhotoIds.has(p.id)) return false;
      return true;
    });
  }, [allPhotos, activeChapter, showFavoritesOnly, favoritedPhotoIds]);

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
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to sign in with Google.'
      );
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setSelectedPhotoId(null);
    setShowUploadModal(false);
    setShowHostConsole(false);
    setShowGuestbookModal(false);
    setProfileTarget(null);
  };

  const handlePublishHighlights = async () => {
    if (!user || !isAdmin || publishingHighlights) return;
    setPublishingHighlights(true);
    try {
      await publishOfficialHighlights(user);
    } finally {
      setPublishingHighlights(false);
    }
  };

  const handleToggleFavorite = async (photo: PhotoRecord) => {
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

    setTogglingFavoriteIds((prev) => new Set(prev).add(photo.id));
    try {
      await togglePhotoFavorite({
        user,
        photoId: photo.id,
        currentlyFavorited: favoritedPhotoIds.has(photo.id),
      });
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

  const handleUnlockPasscode = () => {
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

  const printModalActive = showHostConsole || showGuestbookModal;
  const passcodeRequired = Boolean(album.passcodeEnabled && album.passcodeSha256 && !isAdmin);
  const passcodeUnlocked =
    !passcodeRequired || unlockedPasscodeHash === album.passcodeSha256;

  return (
    <div className="min-h-screen bg-[#FAF9F6] dark:bg-[#0B0B0C] text-[#18181B] dark:text-[#F4F4F5] transition-colors">
      {/* Strict 3-Zone Top Bar Contract */}
      <header
        className={`sticky top-0 z-30 bg-[#FAF9F6]/95 dark:bg-[#0B0B0C]/95 backdrop-blur-xs border-b border-[#E7E5E0] dark:border-[#27272A] ${
          printModalActive ? 'print:hidden' : ''
        }`}
      >
        <div className="max-w-[1280px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-serif text-2xl font-medium tracking-tight text-[#18181B] dark:text-[#F4F4F5] whitespace-nowrap shrink-0"
          >
            {album.title}
          </a>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA]"
          >
            <a
              href="#gallery"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Gallery
            </a>
            <a
              href="#chapters"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Chapters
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

          <div className="shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => setShowUploadModal(true)}
                className="px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Upload Moment
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors whitespace-nowrap shrink-0"
              >
                Sign In to Share
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="top" className={printModalActive ? 'print:hidden' : ''}>
        {/* Editorial Split Hero */}
        <section className="max-w-[1280px] mx-auto px-6 pt-10 pb-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-5 flex flex-col justify-between py-2 lg:py-6">
              <div>
                <p className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] mb-4">
                  {album.subtitle}
                </p>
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
                      onClick={() => setShowUploadModal(true)}
                      className="px-6 py-3 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-4 h-4" aria-hidden="true" />
                      Share Photographs
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSignIn}
                      className="px-6 py-3 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors whitespace-nowrap shrink-0"
                    >
                      Join Album with Google
                    </button>
                  )}

                  <a
                    href="#gallery"
                    className="px-4 py-3 text-sm font-medium text-[#18181B] dark:text-[#F4F4F5] hover:text-[#1B4332] dark:hover:text-[#74C69D] transition-colors whitespace-nowrap shrink-0"
                  >
                    Browse Gallery →
                  </a>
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

            <div className="lg:col-span-7">
              <div className="h-[360px] sm:h-[440px] lg:h-[520px] rounded-2xl overflow-hidden border border-[#E7E5E0] dark:border-[#27272A] bg-[#E6E2D8] dark:bg-[#1C1C20]">
                <ResilientImage
                  src={album.coverImageUrl || HERO_COVER_IMAGE}
                  alt={`${album.title} wedding hero portrait`}
                  fallbackTitle={album.title}
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>

          {/* 4-Column Summary Strip below Hero Split */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-6 py-6 border-y border-[#E7E5E0] dark:border-[#27272A]">
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Moments Captured</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1 tabular-nums">
                {allPhotos.length}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Real-Time Notes</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1 tabular-nums">
                {totalComments}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Album Chapters</p>
              <p className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-1 tabular-nums">
                5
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

              <button
                type="button"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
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
                    onClick={() => setShowHostConsole(true)}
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
                Viewing editorial preview · Sign in with Google to upload and comment live
              </p>
            )}
          </div>
        </section>

        {/* Couple's Picks Featured Spotlight */}
        {featuredPhotos.length > 0 && activeChapter === 'all' && !showFavoritesOnly && (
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
              {featuredPhotos.slice(0, 3).map((photo) => (
                <button
                  key={`featured-${photo.id}`}
                  type="button"
                  onClick={() => {
                    setLaunchSlideshow(false);
                    setSelectedPhotoId(photo.id);
                  }}
                  className="group relative h-[280px] rounded-2xl overflow-hidden bg-[#F2EFE9] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B4332]"
                >
                  <ResilientImage
                    src={photo.imageUrl}
                    alt={photo.caption || 'Featured wedding highlight'}
                    fallbackTitle={photo.caption}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent flex flex-col justify-end p-5">
                    <span className="text-xs font-medium text-white/80">
                      {CHAPTER_LABEL_MAP[photo.chapter]} · {photo.uploaderName}
                    </span>
                    <p className="font-serif text-xl text-white leading-snug mt-1 line-clamp-2">
                      {photo.caption || 'Featured Wedding Moment'}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Natural Masonry Photo Gallery */}
        <section id="gallery" className="max-w-[1280px] mx-auto px-6 pb-16">
          {filteredPhotos.length === 0 ? (
            <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl p-12 text-center">
              <p className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] mb-2">
                No photographs in this chapter yet
              </p>
              <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] mb-6">
                Be the first guest to upload a moment from this part of the celebration.
              </p>
              <button
                type="button"
                onClick={() => (user ? setShowUploadModal(true) : void handleSignIn())}
                className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors"
              >
                {user ? 'Upload Moments' : 'Sign In to Upload'}
              </button>
            </div>
          ) : (
            <div className="columns-1 md:columns-2 lg:columns-3 gap-6">
              {filteredPhotos.map((photo) => {
                const isFavorited = favoritedPhotoIds.has(photo.id);
                const isToggling = togglingFavoriteIds.has(photo.id);
                return (
                  <article
                    key={photo.id}
                    className="group break-inside-avoid mb-8 flex flex-col"
                  >
                    <div className="relative w-full rounded-2xl overflow-hidden bg-[#F2EFE9] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A]">
                      <button
                        type="button"
                        onClick={() => {
                          setLaunchSlideshow(false);
                          setSelectedPhotoId(photo.id);
                        }}
                        className="w-full block text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B4332]"
                      >
                        <ResilientImage
                          src={photo.imageUrl}
                          alt={photo.caption || 'Wedding album moment'}
                          fallbackTitle={photo.caption}
                          className="w-full h-auto block object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-end justify-between p-4">
                          <span className="text-xs font-medium text-white">
                            Open &amp; Comment
                          </span>
                          <span className="text-xs text-white/90 inline-flex items-center gap-3 tabular-nums">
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
                        onClick={() => void handleToggleFavorite(photo)}
                        disabled={isToggling}
                        aria-pressed={isFavorited}
                        aria-label={isFavorited ? 'Remove favorite bookmark' : 'Bookmark as favorite'}
                        className={`absolute top-3 right-3 z-10 w-10 h-10 rounded-full flex items-center justify-center transition-colors shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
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

                    <div className="pt-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-3 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                        <div className="flex items-center gap-2 min-w-0">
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
                        <div className="flex items-center gap-3 shrink-0 tabular-nums">
                          <button
                            type="button"
                            onClick={() => void handleToggleFavorite(photo)}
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

                      {photo.status === 'removal_requested' && (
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
                      onClick={() => setShowHostConsole(true)}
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
        className={`border-t border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] py-8 ${
          printModalActive ? 'print:hidden' : ''
        }`}
      >
        <div className="max-w-[1280px] mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#52525B] dark:text-[#A1A1AA]">
          <span>{album.title} · {album.subtitle}</span>
          <span>Collaborative Wedding Album · Protected Archive</span>
        </div>
      </footer>

      <UploadModal
        open={showUploadModal}
        user={user}
        passcodeRequired={passcodeRequired}
        passcodeSha256={album.passcodeSha256}
        passcodeUnlocked={passcodeUnlocked}
        onUnlockPasscode={handleUnlockPasscode}
        onClose={() => setShowUploadModal(false)}
        onUploaded={(newId) => setSelectedPhotoId(newId)}
      />

      <LightboxModal
        photo={selectedPhoto}
        photos={filteredPhotos}
        user={user}
        isAdmin={isAdmin}
        favoritedPhotoIds={favoritedPhotoIds}
        matchingRequest={matchingRequestForSelected}
        initialSlideshow={launchSlideshow}
        onToggleFavorite={(p) => void handleToggleFavorite(p)}
        onSelectPhoto={(p) => setSelectedPhotoId(p.id)}
        onClose={() => {
          setLaunchSlideshow(false);
          setSelectedPhotoId(null);
        }}
        onRequireSignIn={() => void handleSignIn()}
      />

      <HostConsoleModal
        open={showHostConsole}
        adminUser={user}
        album={album}
        photos={livePhotos}
        requests={removalRequests}
        onClose={() => setShowHostConsole(false)}
      />

      <GuestbookPrintModal
        open={showGuestbookModal}
        album={album}
        photos={allPhotos}
        isSignedIn={Boolean(user)}
        onClose={() => setShowGuestbookModal(false)}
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
        onOpenUpload={() => setShowUploadModal(true)}
        onClose={() => setProfileTarget(null)}
      />
    </div>
  );
}
