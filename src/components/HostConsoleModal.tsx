import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  Check,
  Copy,
  Disc3,
  EyeOff,
  Film,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Mail,
  Music,
  Play,
  Printer,
  QrCode,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  approveRemovalRequest,
  cancelCohostInvite,
  configureServerPasscode,
  createCohostInvite,
  declineRemovalRequest,
  deleteSiteAudioTrack,
  fetchServerPasscodeStatus,
  formatFriendlyError,
  grantAdminByUid,
  isHeicImageFile,
  normalizePhotoFileForBrowser,
  revokeAdminRole,
  setAlbumActiveTrack,
  updateAlbumSettings,
  uploadHeroImageFile,
  uploadHeroVideoFile,
  uploadSiteAudioTrack,
} from '../services/albumService';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  FIELD_LIMITS,
  getBestMediaUrl,
  getFocalObjectClass,
  HERO_COVER_IMAGE,
  type AdminRoleRecord,
  type AlbumRecord,
  type AudioTrackRecord,
  type CohostInviteRecord,
  type ConfettiIntensity,
  type FocalPosition,
  type HeroMediaType,
  type PhotoRecord,
  type RemovalRequestRecord,
} from '../types/album';
import { ambientAudio } from '../utils/ambientAudio';
import { ResilientImage } from './ResilientImage';
import { ResilientVideo } from './ResilientVideo';

export type HostConsoleTab = 'consent' | 'cohosts' | 'settings' | 'qr';

interface HostConsoleModalProps {
  open: boolean;
  initialTab?: HostConsoleTab;
  adminUser: User | null;
  album: AlbumRecord;
  photos: PhotoRecord[];
  tracks?: AudioTrackRecord[];
  requests: RemovalRequestRecord[];
  onClose: () => void;
}

const ROLE_PRESETS = ['Co-Host', 'Photographer', 'Wedding Planner', 'Family Host'];

const FOCAL_OPTIONS: { id: FocalPosition; label: string }[] = [
  { id: 'top', label: 'Upper Body (Top)' },
  { id: 'center', label: 'Center' },
  { id: 'bottom', label: 'Lower Body' },
];

export function HostConsoleModal({
  open,
  initialTab = 'consent',
  adminUser,
  album,
  photos,
  tracks = [],
  requests,
  onClose,
}: HostConsoleModalProps) {
  const [activeTab, setActiveTab] = useState<HostConsoleTab>(initialTab);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Co-hosts & invites state
  const [adminsList, setAdminsList] = useState<AdminRoleRecord[]>([]);
  const [invitesList, setInvitesList] = useState<CohostInviteRecord[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('Co-Host');
  const [inviting, setInviting] = useState(false);
  const [inviteSuccess, setInviteSuccess] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [showUidForm, setShowUidForm] = useState(false);
  const [directUid, setDirectUid] = useState('');
  const [directEmail, setDirectEmail] = useState('');
  const [directRole, setDirectRole] = useState('Photographer');
  const [grantingUid, setGrantingUid] = useState(false);

  // Settings & Hero Studio form state
  const [title, setTitle] = useState(album.title);
  const [subtitle, setSubtitle] = useState(album.subtitle);
  const [coverImageUrl, setCoverImageUrl] = useState(album.coverImageUrl || HERO_COVER_IMAGE);
  const [heroMediaType, setHeroMediaType] = useState<HeroMediaType>(album.heroMediaType || 'photo');
  const [heroVideoUrl, setHeroVideoUrl] = useState(album.heroVideoUrl || '');
  const [heroFocalPosition, setHeroFocalPosition] = useState<FocalPosition>(
    album.heroFocalPosition || 'top'
  );
  const [passcodeEnabled, setPasscodeEnabled] = useState(album.passcodeEnabled);
  const [passcodePlaintext, setPasscodePlaintext] = useState('');
  const [serverPasscodeConfigured, setServerPasscodeConfigured] = useState(false);
  const [publicReadEnabled, setPublicReadEnabled] = useState(Boolean(album.publicReadEnabled));
  const [confettiIntensity, setConfettiIntensity] = useState<ConfettiIntensity>(
    album.confettiIntensity || 'vibrant'
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [uploadingHeroKind, setUploadingHeroKind] = useState<'photo' | 'video' | null>(null);
  const [heroUploadPct, setHeroUploadPct] = useState(0);

  // Full MP3 wedding soundtrack upload state
  const [mp3Title, setMp3Title] = useState('');
  const [mp3Artist, setMp3Artist] = useState('');
  const [uploadingMp3, setUploadingMp3] = useState(false);

  const heroPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const heroVideoInputRef = useRef<HTMLInputElement | null>(null);
  const mp3AudioInputRef = useRef<HTMLInputElement | null>(null);

  // Printable QR Code Data URL
  const [qrDataUrl, setQrDataUrl] = useState('');

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    setTitle(album.title);
    setSubtitle(album.subtitle);
    setCoverImageUrl(album.coverImageUrl || HERO_COVER_IMAGE);
    setHeroMediaType(album.heroMediaType || 'photo');
    setHeroVideoUrl(album.heroVideoUrl || '');
    setHeroFocalPosition(album.heroFocalPosition || 'top');
    setPasscodeEnabled(album.passcodeEnabled);
    setPasscodePlaintext('');
    setPublicReadEnabled(Boolean(album.publicReadEnabled));
    setConfettiIntensity(album.confettiIntensity || 'vibrant');
    setSettingsSaved(false);
    setInviteSuccess('');
    setError('');
    void fetchServerPasscodeStatus().then((status) => {
      setServerPasscodeConfigured(status.configured);
    });
  }, [open, album]);

  useEffect(() => {
    if (!open || !adminUser || activeTab !== 'cohosts') return;

    const adminsQuery = query(
      collection(db, 'admins'),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const unsubAdmins = onSnapshot(
      adminsQuery,
      (snap) => {
        setAdminsList(
          snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              uid: String(d.uid || docSnap.id),
              email: String(d.email || ''),
              roleLabel: String(d.roleLabel || 'Co-Host'),
              grantedBy: String(d.grantedBy || ''),
              createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
            };
          })
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'admins')
    );

    const invitesQuery = query(
      collection(db, 'cohostInvites'),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const unsubInvites = onSnapshot(
      invitesQuery,
      (snap) => {
        setInvitesList(
          snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              email: String(d.email || ''),
              roleLabel: String(d.roleLabel || 'Co-Host'),
              invitedByUid: String(d.invitedByUid || ''),
              invitedByName: String(d.invitedByName || 'Host'),
              status: d.status === 'accepted' ? 'accepted' : 'pending',
              acceptedUid: String(d.acceptedUid || ''),
              createdAtMs: d.createdAt?.toMillis ? d.createdAt.toMillis() : Date.now(),
            };
          })
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'cohostInvites')
    );

    return () => {
      unsubAdmins();
      unsubInvites();
    };
  }, [open, adminUser, activeTab]);

  useEffect(() => {
    if (!open) return;
    const shareUrl = window.location.origin;
    QRCode.toDataURL(shareUrl, {
      width: 440,
      margin: 2,
      color: { dark: '#18181B', light: '#FFFFFF' },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !adminUser) return null;

  const pending = requests.filter((r) => r.status === 'pending');
  const resolved = requests.filter((r) => r.status !== 'pending');
  const pendingInvites = invitesList.filter((inv) => inv.status === 'pending');

  const handleApprove = async (req: RemovalRequestRecord) => {
    if (busyId) return;
    setBusyId(req.id);
    setError('');
    try {
      await approveRemovalRequest({
        adminUser,
        request: req,
        adminNote: notes[req.id] || 'Removal consented by wedding host',
        photo: photos.find((p) => p.id === req.photoId),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve removal.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async (req: RemovalRequestRecord) => {
    if (busyId) return;
    setBusyId(req.id);
    setError('');
    try {
      await declineRemovalRequest({
        adminUser,
        request: req,
        adminNote: notes[req.id] || 'Kept in wedding album',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not decline request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviting) return;
    setInviting(true);
    setError('');
    setInviteSuccess('');
    try {
      const normalized = inviteEmail.trim().toLowerCase();
      await createCohostInvite({
        adminUser,
        email: normalized,
        roleLabel: inviteRole,
      });
      setInviteSuccess(
        `Invitation saved for ${normalized}. Ask them to open this album and sign in with that Google email to activate ${inviteRole} access.`
      );
      setInviteEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send co-host invitation.');
    } finally {
      setInviting(false);
    }
  };

  const handleGrantDirectUid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (grantingUid) return;
    setGrantingUid(true);
    setError('');
    setInviteSuccess('');
    try {
      await grantAdminByUid({
        adminUser,
        targetUid: directUid,
        targetEmail: directEmail,
        roleLabel: directRole,
      });
      setInviteSuccess(`Host access granted directly for ${directEmail.trim().toLowerCase()}.`);
      setDirectUid('');
      setDirectEmail('');
      setShowUidForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not grant access by user ID.');
    } finally {
      setGrantingUid(false);
    }
  };

  const handleCancelInvite = async (inviteId: string) => {
    if (busyId) return;
    setBusyId(inviteId);
    setError('');
    try {
      await cancelCohostInvite(inviteId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel invitation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeAdmin = async (targetUid: string) => {
    if (busyId) return;
    setBusyId(targetUid);
    setError('');
    try {
      await revokeAdminRole({ adminUser, targetUid });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke host role.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyInviteLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings || uploadingHeroKind) return;
    if (heroMediaType === 'video' && !heroVideoUrl.trim()) {
      setError('Please upload a hero video or choose an uploaded album video first.');
      return;
    }
    setSavingSettings(true);
    setSettingsSaved(false);
    setError('');
    try {
      const serverStatus = await configureServerPasscode({
        adminUser,
        enabled: passcodeEnabled,
        passcode: passcodePlaintext,
      });
      setServerPasscodeConfigured(serverStatus.configured);
      await updateAlbumSettings({
        title,
        subtitle,
        coverImageUrl,
        heroMediaType,
        heroVideoUrl,
        heroFocalPosition,
        passcodeEnabled,
        passcodePlaintext,
        existingPasscodeSha256: album.passcodeSha256,
        publicReadEnabled,
        activeTrackId: album.activeTrackId || '',
        confettiIntensity,
        seededHighlights: album.seededHighlights,
      });
      setPasscodePlaintext('');
      setSettingsSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save album settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleUploadHeroPhoto = async (file: File | undefined) => {
    if (!file || !adminUser || uploadingHeroKind) return;
    const isValidPhoto =
      [
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
        'image/heic',
        'image/heif',
        'image/heic-sequence',
        'image/heif-sequence',
      ].includes((file.type || '').toLowerCase()) ||
      /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
    if (!isValidPhoto) {
      setError('Please select a JPEG, PNG, WebP, or HEIC photograph for the hero cover.');
      return;
    }
    setUploadingHeroKind('photo');
    setSettingsSaved(false);
    setError('');
    try {
      const normalizedFile = isHeicImageFile(file)
        ? await normalizePhotoFileForBrowser(file, adminUser)
        : file;
      const uploadedUrl = await uploadHeroImageFile(adminUser, normalizedFile);
      setCoverImageUrl(uploadedUrl);
      setHeroMediaType('photo');
      await updateAlbumSettings({
        title,
        subtitle,
        coverImageUrl: uploadedUrl,
        heroMediaType: 'photo',
        heroVideoUrl,
        heroFocalPosition,
        passcodeEnabled,
        passcodePlaintext: '',
        existingPasscodeSha256: album.passcodeSha256,
        publicReadEnabled,
        activeTrackId: album.activeTrackId || '',
        confettiIntensity,
        seededHighlights: album.seededHighlights,
      });
      setSettingsSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload hero photograph.');
    } finally {
      setUploadingHeroKind(null);
    }
  };

  const handleUploadHeroVideo = async (file: File | undefined) => {
    if (!file || !adminUser || uploadingHeroKind) return;
    const isValidVideo =
      ['video/mp4', 'video/webm', 'video/quicktime'].includes(file.type) ||
      /\.(mp4|m4v|webm|mov)$/i.test(file.name);
    if (!isValidVideo) {
      setError('Please choose an MP4, WebM, or MOV video file for the hero section.');
      return;
    }
    setUploadingHeroKind('video');
    setHeroUploadPct(0);
    setSettingsSaved(false);
    setError('');
    try {
      const uploadedUrl = await uploadHeroVideoFile(adminUser, file, (pct) => {
        setHeroUploadPct(pct);
      });
      setHeroVideoUrl(uploadedUrl);
      setHeroMediaType('video');
      await updateAlbumSettings({
        title,
        subtitle,
        coverImageUrl,
        heroMediaType: 'video',
        heroVideoUrl: uploadedUrl,
        heroFocalPosition,
        passcodeEnabled,
        passcodePlaintext: '',
        existingPasscodeSha256: album.passcodeSha256,
        publicReadEnabled,
        activeTrackId: album.activeTrackId || '',
        confettiIntensity,
        seededHighlights: album.seededHighlights,
      });
      setSettingsSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload hero video.');
    } finally {
      setUploadingHeroKind(null);
      setHeroUploadPct(0);
    }
  };

  const handleUploadSiteMp3 = async (file: File | undefined) => {
    if (!file || !adminUser || uploadingMp3) return;
    const isAudio =
      /^audio\//i.test(file.type || '') ||
      /\.(mp3|m4a|wav|ogg|aac)$/i.test(file.name);
    if (!isAudio) {
      setError('Please choose an MP3, M4A, WAV, or OGG audio file.');
      return;
    }
    setUploadingMp3(true);
    setError('');
    try {
      const created = await uploadSiteAudioTrack({
        adminUser,
        file,
        title: mp3Title.trim() || undefined,
        artist: mp3Artist.trim() || undefined,
        album,
      });
      setMp3Title('');
      setMp3Artist('');
      ambientAudio.setCustomTracks([
        {
          id: created.id,
          title: created.title,
          subtitle: created.artist || 'Uploaded MP3 Audio',
          audioUrl: created.audioUrl,
          durationSeconds: created.durationSeconds,
        },
        ...tracks
          .filter((t) => t.id !== created.id)
          .map((t) => ({
            id: t.id,
            title: t.title,
            subtitle: t.artist || 'Wedding Soundtrack',
            audioUrl: t.audioUrl,
            durationSeconds: t.durationSeconds,
          })),
      ]);
      ambientAudio.setTrack(created.id, true, false);
    } catch (err) {
      setError(formatFriendlyError(err, 'Unable to upload MP3 audio track.'));
    } finally {
      setUploadingMp3(false);
    }
  };

  const handleSetDefaultTrack = async (trackId: string) => {
    if (busyId) return;
    setBusyId(`default-${trackId}`);
    setError('');
    try {
      await setAlbumActiveTrack({ album, trackId });
      ambientAudio.setTrack(trackId, true, false);
    } catch (err) {
      setError(formatFriendlyError(err, 'Unable to set default site song.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteSiteTrack = async (track: AudioTrackRecord) => {
    if (!adminUser || busyId) return;
    setBusyId(track.id);
    setError('');
    try {
      await deleteSiteAudioTrack({ adminUser, track, album });
    } catch (err) {
      setError(formatFriendlyError(err, 'Unable to delete MP3 track.'));
    } finally {
      setBusyId(null);
    }
  };

  const albumPhotoChoices = [
    { id: 'default-hero', url: HERO_COVER_IMAGE, label: 'Default Courtyard Portrait' },
    ...photos
      .filter((p) => p.mediaType !== 'video')
      .map((p) => ({
        id: p.id,
        url: getBestMediaUrl(p),
        label: p.caption ? p.caption.slice(0, 42) : p.uploaderName,
      })),
  ];

  const albumVideoChoices = photos.filter((p) => p.mediaType === 'video');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 print:bg-white print:p-0 print:static"
      role="dialog"
      aria-modal="true"
      aria-labelledby="host-console-title"
    >
      <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl print:max-h-none print:shadow-none print:border-0">
        <div className="flex items-center justify-between px-6 py-5 border-b border-[#E7E5E0] dark:border-[#27272A] print:hidden">
          <div>
            <h2
              id="host-console-title"
              className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] flex items-center gap-2.5"
            >
              <ShieldCheck className="w-5 h-5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
              Host Console
            </h2>
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
              Manage removal consent, invite co-hosts or photographers, customize album details, and print QR cards
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close host console"
            className="w-10 h-10 rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Console Tabs */}
        <div className="px-6 py-3 border-b border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] print:hidden">
          <div className="inline-flex flex-wrap gap-1.5 bg-[#F2EFE9] dark:bg-[#1C1C20] p-1 rounded-xl" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'consent'}
              onClick={() => setActiveTab('consent')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums ${
                activeTab === 'consent'
                  ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Removal Consent ({pending.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'cohosts'}
              onClick={() => setActiveTab('cohosts')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums ${
                activeTab === 'cohosts'
                  ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
              }`}
            >
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              Co-Hosts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'settings'}
              onClick={() => setActiveTab('settings')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'settings'
                  ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
              }`}
            >
              <Settings className="w-3.5 h-3.5" aria-hidden="true" />
              Hero &amp; Album
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'qr'}
              onClick={() => setActiveTab('qr')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'qr'
                  ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
              }`}
            >
              <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
              Table QR Card
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-4 py-3 print:hidden">
              {error}
            </p>
          )}

          {activeTab === 'consent' && (
            <div className="space-y-8">
              <section>
                <h3 className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] mb-4">
                  Pending Requests ({pending.length})
                </h3>
                {pending.length === 0 ? (
                  <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-6 text-sm text-[#52525B] dark:text-[#A1A1AA]">
                    No pending removal requests right now. All shared moments remain protected in the album.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {pending.map((req) => (
                      <div
                        key={req.id}
                        className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-4 flex flex-col sm:flex-row gap-4"
                      >
                        <div className="w-full sm:w-28 h-28 rounded-lg overflow-hidden bg-[#18181B] shrink-0">
                          {photos.find((p) => p.id === req.photoId)?.mediaType === 'video' ||
                          /\.(mp4|webm|mov)$/i.test(req.photoImageUrl) ? (
                            <ResilientVideo
                              src={req.photoImageUrl}
                              poster={photos.find((p) => p.id === req.photoId)?.thumbnailUrl || undefined}
                              fallbackTitle={req.photoCaption || 'Requested video'}
                              preload="metadata"
                              muted
                              playsInline
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <ResilientImage
                              src={req.photoImageUrl}
                              alt={req.photoCaption || 'Requested photo'}
                              className="w-full h-full object-cover"
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0 space-y-2.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                            <span className="font-medium text-[#18181B] dark:text-[#F4F4F5]">
                              {req.requestedByName}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>Pending Host Consent</span>
                          </div>
                          <p className="text-sm text-[#18181B] dark:text-[#F4F4F5]">
                            Reason: “{req.reason}”
                          </p>
                          {req.photoCaption && (
                            <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] truncate">
                              Photo caption: {req.photoCaption}
                            </p>
                          )}
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                            <input
                              type="text"
                              value={notes[req.id] || ''}
                              onChange={(e) =>
                                setNotes((prev) => ({
                                  ...prev,
                                  [req.id]: e.target.value.slice(0, FIELD_LIMITS.ADMIN_NOTE_MAX),
                                }))
                              }
                              placeholder="Optional note for guest..."
                              className="flex-1 h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                            />
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleApprove(req)}
                                disabled={busyId === req.id}
                                className="h-9 px-3.5 text-xs font-medium bg-[#991B1B] text-white rounded-lg hover:bg-[#7F1D1D] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                Consent & Remove
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDecline(req)}
                                disabled={busyId === req.id}
                                className="h-9 px-3.5 text-xs font-medium bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:bg-[#F5F3EE] dark:hover:bg-[#27272A] disabled:opacity-50 whitespace-nowrap"
                              >
                                Decline
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {resolved.length > 0 && (
                <section className="pt-4 border-t border-[#E7E5E0] dark:border-[#27272A]">
                  <h3 className="text-xs font-semibold text-[#52525B] dark:text-[#A1A1AA] mb-3">
                    Recent Decisions ({resolved.length})
                  </h3>
                  <ul className="divide-y divide-[#F2EFE9] dark:divide-[#27272A]">
                    {resolved.slice(0, 10).map((req) => (
                      <li key={req.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                        <div className="min-w-0">
                          <span className="font-medium text-[#18181B] dark:text-[#F4F4F5]">
                            {req.requestedByName}
                          </span>
                          <span aria-hidden="true" className="mx-1.5 text-[#A1A1AA]">·</span>
                          <span className="text-[#52525B] dark:text-[#A1A1AA]">{req.reason}</span>
                        </div>
                        <span
                          className={`font-medium shrink-0 ${
                            req.status === 'approved'
                              ? 'text-[#991B1B] dark:text-[#FCA5A5]'
                              : 'text-[#1B4332] dark:text-[#74C69D]'
                          }`}
                        >
                          {req.status === 'approved' ? 'Removed with Consent' : 'Declined · Kept'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          {activeTab === 'cohosts' && (
            <div className="space-y-8 max-w-3xl">
              {inviteSuccess && (
                <div className="bg-[#ECFDF5] dark:bg-[#064E3B]/30 border border-[#A7F3D0] dark:border-[#065F46] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs text-[#065F46] dark:text-[#6EE7B7] leading-relaxed">
                    {inviteSuccess}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopyInviteLink()}
                    className="h-8 px-3 text-xs font-medium bg-white dark:bg-[#141416] border border-[#A7F3D0] dark:border-[#065F46] text-[#065F46] dark:text-[#6EE7B7] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedLink ? 'Link Copied' : 'Copy Album Link'}
                  </button>
                </div>
              )}

              {/* Invite by Email */}
              <section className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[#18181B] dark:text-[#F4F4F5] flex items-center gap-2">
                    <Mail className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                    Invite Co-Host, Photographer, or Planner
                  </h3>
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-1">
                    Invited collaborators automatically receive host permissions the moment they sign in with their matching Google email.
                  </p>
                </div>

                <form onSubmit={handleCreateInvite} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-6">
                    <label htmlFor="cohost-email-input" className="sr-only">
                      Collaborator Google email
                    </label>
                    <input
                      id="cohost-email-input"
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="photographer@studio.com"
                      className="w-full h-10 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label htmlFor="cohost-role-select" className="sr-only">
                      Collaborator role
                    </label>
                    <select
                      id="cohost-role-select"
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value)}
                      className="w-full h-10 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    >
                      {ROLE_PRESETS.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <button
                      type="submit"
                      disabled={inviting}
                      className="w-full h-10 px-4 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                      {inviting ? 'Saving...' : 'Send Invite'}
                    </button>
                  </div>
                </form>

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowUidForm((prev) => !prev)}
                    className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] underline underline-offset-2"
                  >
                    {showUidForm ? 'Hide direct user ID form' : 'Or grant host access directly by User ID'}
                  </button>

                  {showUidForm && (
                    <form
                      onSubmit={handleGrantDirectUid}
                      className="mt-3 pt-3 border-t border-[#E7E5E0] dark:border-[#27272A] grid grid-cols-1 sm:grid-cols-12 gap-2.5"
                    >
                      <input
                        type="text"
                        required
                        value={directUid}
                        onChange={(e) => setDirectUid(e.target.value)}
                        placeholder="Firebase UID"
                        aria-label="Firebase user ID"
                        className="sm:col-span-4 h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                      />
                      <input
                        type="email"
                        required
                        value={directEmail}
                        onChange={(e) => setDirectEmail(e.target.value)}
                        placeholder="Email address"
                        aria-label="Collaborator email"
                        className="sm:col-span-4 h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                      />
                      <select
                        value={directRole}
                        onChange={(e) => setDirectRole(e.target.value)}
                        aria-label="Direct role label"
                        className="sm:col-span-2 h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-2.5 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                      >
                        {ROLE_PRESETS.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                      <button
                        type="submit"
                        disabled={grantingUid}
                        className="sm:col-span-2 h-9 px-3 text-xs font-medium bg-[#18181B] dark:bg-[#F4F4F5] text-white dark:text-[#18181B] rounded-lg hover:bg-[#27272A] dark:hover:bg-white disabled:opacity-50"
                      >
                        {grantingUid ? 'Adding...' : 'Grant'}
                      </button>
                    </form>
                  )}
                </div>
              </section>

              {/* Pending Invites */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] tabular-nums">
                  Pending Email Invitations ({pendingInvites.length})
                </h3>
                {pendingInvites.length === 0 ? (
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                    No pending invitations right now.
                  </p>
                ) : (
                  <ul className="divide-y divide-[#E7E5E0] dark:divide-[#27272A] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl bg-white dark:bg-[#141416] px-4">
                    {pendingInvites.map((inv) => (
                      <li key={inv.id} className="py-3.5 flex items-center justify-between gap-4 text-xs">
                        <div className="min-w-0">
                          <p className="font-medium text-[#18181B] dark:text-[#F4F4F5] truncate">
                            {inv.email}
                          </p>
                          <p className="text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                            {inv.roleLabel} · Waiting for first Google Sign-In
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCancelInvite(inv.id)}
                          disabled={busyId === inv.id}
                          className="h-8 px-3 text-xs font-medium text-[#991B1B] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/40 rounded-lg disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Cancel
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Active Hosts & Co-Hosts */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] tabular-nums">
                  Active Hosts &amp; Collaborators ({adminsList.length + 1})
                </h3>
                <ul className="divide-y divide-[#E7E5E0] dark:divide-[#27272A] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl bg-white dark:bg-[#141416] px-4">
                  <li className="py-3.5 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium text-[#18181B] dark:text-[#F4F4F5] truncate">
                        {BOOTSTRAPPED_ADMIN_EMAIL}
                      </p>
                      <p className="text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                        Primary Host · Album Owner
                      </p>
                    </div>
                    <span className="text-[#1B4332] dark:text-[#74C69D] font-medium shrink-0">
                      Permanent
                    </span>
                  </li>
                  {adminsList
                    .filter((a) => a.email.toLowerCase() !== BOOTSTRAPPED_ADMIN_EMAIL)
                    .map((adminItem) => {
                      const isSelf = adminItem.uid === adminUser.uid;
                      return (
                        <li
                          key={adminItem.uid}
                          className="py-3.5 flex items-center justify-between gap-4 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-[#18181B] dark:text-[#F4F4F5] truncate">
                              {adminItem.email || adminItem.uid}
                            </p>
                            <p className="text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                              {adminItem.roleLabel}
                              {isSelf ? ' · You' : ''}
                            </p>
                          </div>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeAdmin(adminItem.uid)}
                              disabled={busyId === adminItem.uid}
                              className="h-8 px-3 text-xs font-medium text-[#991B1B] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/40 rounded-lg disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Revoke
                            </button>
                          )}
                        </li>
                      );
                    })}
                </ul>
              </section>
            </div>
          )}

          {activeTab === 'settings' && (
            <form onSubmit={handleSaveSettings} className="space-y-6 max-w-2xl">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="album-title-input"
                    className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-2"
                  >
                    Couple / Album Title
                  </label>
                  <input
                    id="album-title-input"
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value.slice(0, FIELD_LIMITS.TITLE_MAX))}
                    className="w-full h-10 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="album-subtitle-input"
                    className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-2"
                  >
                    Venue &amp; Date Subtitle
                  </label>
                  <input
                    id="album-subtitle-input"
                    type="text"
                    required
                    value={subtitle}
                    onChange={(e) => setSubtitle(e.target.value.slice(0, FIELD_LIMITS.SUBTITLE_MAX))}
                    className="w-full h-10 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              {/* Hero Section Media Studio */}
              <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-4 sm:p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#18181B] dark:text-[#F4F4F5]">
                      Hero Showcase Media
                    </h3>
                    <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                      Choose any uploaded photo, upload a hero video with playback buttons, or remove hero media
                    </p>
                  </div>
                </div>

                {/* 3-Way Hero Mode Switcher */}
                <div
                  className="inline-flex flex-wrap gap-1.5 bg-[#F2EFE9] dark:bg-[#141416] p-1 rounded-xl"
                  role="radiogroup"
                  aria-label="Hero showcase display mode"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={heroMediaType === 'photo'}
                    onClick={() => setHeroMediaType('photo')}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                      heroMediaType === 'photo'
                        ? 'bg-white dark:bg-[#1C1C20] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                        : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                    Hero Photo
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={heroMediaType === 'video'}
                    onClick={() => setHeroMediaType('video')}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                      heroMediaType === 'video'
                        ? 'bg-white dark:bg-[#1C1C20] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                        : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                    }`}
                  >
                    <Film className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                    Hero Video
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={heroMediaType === 'none'}
                    onClick={() => setHeroMediaType('none')}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                      heroMediaType === 'none'
                        ? 'bg-white dark:bg-[#1C1C20] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                        : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                    }`}
                  >
                    <EyeOff className="w-3.5 h-3.5 text-[#991B1B] dark:text-[#FCA5A5]" aria-hidden="true" />
                    Remove Hero Picture
                  </button>
                </div>

                {/* Vertical Framing Control */}
                {heroMediaType !== 'none' && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <span className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
                      Hero Vertical Framing
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {FOCAL_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setHeroFocalPosition(opt.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                            heroFocalPosition === opt.id
                              ? 'bg-[#18181B] dark:bg-[#F4F4F5] border-[#18181B] dark:border-[#F4F4F5] text-white dark:text-[#18181B]'
                              : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {heroMediaType === 'photo' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
                        Select Any Uploaded Photo ({albumPhotoChoices.length})
                      </p>
                      <div>
                        <input
                          ref={heroPhotoInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
                          onChange={(e) => {
                            void handleUploadHeroPhoto(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                          className="hidden"
                        />
                        <button
                          type="button"
                          disabled={uploadingHeroKind !== null}
                          onClick={() => heroPhotoInputRef.current?.click()}
                          className="h-8 px-3 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] text-xs font-medium text-[#1B4332] dark:text-[#74C69D] hover:border-[#1B4332] dark:hover:border-[#74C69D] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                          {uploadingHeroKind === 'photo'
                            ? 'Uploading Photo...'
                            : 'Upload New Hero Photo'}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5 max-h-60 overflow-y-auto pr-1">
                      {albumPhotoChoices.map((choice) => {
                        const selected = coverImageUrl === choice.url;
                        return (
                          <button
                            key={choice.id}
                            type="button"
                            onClick={() => setCoverImageUrl(choice.url)}
                            title={choice.label}
                            className={`relative aspect-[4/3] rounded-lg overflow-hidden border-2 transition-colors ${
                              selected
                                ? 'border-[#1B4332] dark:border-[#74C69D] opacity-100'
                                : 'border-transparent opacity-75 hover:opacity-100'
                            }`}
                          >
                            <ResilientImage
                              src={choice.url}
                              alt={choice.label}
                              className={`w-full h-full object-cover ${getFocalObjectClass(heroFocalPosition)}`}
                            />
                            {selected && (
                              <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#1B4332] text-white flex items-center justify-center shadow-xs">
                                <Check className="w-3 h-3" aria-hidden="true" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {heroMediaType === 'video' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <p className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
                          Upload or Pick a Hero Video
                        </p>
                        <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA]">
                          Supports MP4, WebM, or MOV (including large HD videos &gt;50 MB)
                        </p>
                      </div>
                      <div>
                        <input
                          ref={heroVideoInputRef}
                          type="file"
                          accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov"
                          onChange={(e) => {
                            void handleUploadHeroVideo(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                          className="hidden"
                        />
                        <button
                          type="button"
                          disabled={uploadingHeroKind !== null}
                          onClick={() => heroVideoInputRef.current?.click()}
                          className="h-9 px-3.5 rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums"
                        >
                          <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                          {uploadingHeroKind === 'video'
                            ? `Uploading Video ${heroUploadPct}%...`
                            : 'Upload Hero Video'}
                        </button>
                      </div>
                    </div>

                    {heroVideoUrl && (
                      <div className="rounded-xl overflow-hidden bg-black border border-[#E7E5E0] dark:border-[#27272A] h-48">
                        <ResilientVideo
                          key={heroVideoUrl}
                          src={heroVideoUrl}
                          poster={coverImageUrl || undefined}
                          fallbackTitle={title || 'Hero Wedding Video'}
                          controls
                          muted
                          loop
                          playsInline
                          className={`w-full h-full object-cover ${getFocalObjectClass(heroFocalPosition)}`}
                        />
                      </div>
                    )}

                    {albumVideoChoices.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
                          Or Choose From Uploaded Wedding Videos ({albumVideoChoices.length})
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-48 overflow-y-auto pr-1">
                          {albumVideoChoices.map((vid) => {
                            const bestVidUrl = getBestMediaUrl(vid);
                            const selected = heroVideoUrl === bestVidUrl;
                            return (
                              <button
                                key={vid.id}
                                type="button"
                                onClick={() => setHeroVideoUrl(bestVidUrl)}
                                className={`relative aspect-video rounded-lg overflow-hidden bg-black border-2 text-left transition-colors ${
                                  selected
                                    ? 'border-[#1B4332] dark:border-[#74C69D]'
                                    : 'border-transparent opacity-80 hover:opacity-100'
                                }`}
                              >
                                <ResilientVideo
                                  src={bestVidUrl}
                                  poster={vid.thumbnailUrl || undefined}
                                  fallbackTitle={vid.caption}
                                  preload="metadata"
                                  muted
                                  playsInline
                                  className={`w-full h-full object-cover ${getFocalObjectClass(heroFocalPosition)}`}
                                />
                                <span className="absolute inset-0 bg-black/30 flex items-center justify-center">
                                  <Play className="w-5 h-5 text-white fill-current" aria-hidden="true" />
                                </span>
                                {selected && (
                                  <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#1B4332] text-white flex items-center justify-center shadow-xs">
                                    <Check className="w-3 h-3" aria-hidden="true" />
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {heroMediaType === 'none' && (
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-lg px-4 py-3 leading-relaxed">
                    Hero picture and video will be hidden on the home page, leaving a clean typography welcome header. Click “Save Hero &amp; Album Settings” below to apply.
                  </p>
                )}
              </div>

              {/* Wedding Soundtrack (Full MP3 Music) */}
              <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <Music className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                      <h3 className="text-sm font-semibold text-[#18181B] dark:text-[#F4F4F5]">
                        Wedding Soundtrack (Full MP3 Music)
                      </h3>
                      <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                        Upload full MP3 songs (up to 24 MB) to play across the site header, slideshows, and reception wall
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <div className="sm:col-span-5">
                    <label
                      htmlFor="mp3-title-input"
                      className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1"
                    >
                      Song Title (optional)
                    </label>
                    <input
                      id="mp3-title-input"
                      type="text"
                      value={mp3Title}
                      onChange={(e) => setMp3Title(e.target.value.slice(0, FIELD_LIMITS.TITLE_MAX))}
                      placeholder="e.g. First Dance Song"
                      className="w-full h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label
                      htmlFor="mp3-artist-input"
                      className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1"
                    >
                      Artist (optional)
                    </label>
                    <input
                      id="mp3-artist-input"
                      type="text"
                      value={mp3Artist}
                      onChange={(e) => setMp3Artist(e.target.value.slice(0, FIELD_LIMITS.NAME_MAX))}
                      placeholder="Artist or Trio"
                      className="w-full h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      ref={mp3AudioInputRef}
                      type="file"
                      accept=".mp3,audio/mpeg,audio/mp3,audio/mp4,audio/x-m4a,audio/wav,audio/ogg,audio/aac"
                      onChange={(e) => {
                        void handleUploadSiteMp3(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingMp3}
                      onClick={() => mp3AudioInputRef.current?.click()}
                      className="w-full h-9 px-3 rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] text-xs font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      {uploadingMp3 ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {uploadingMp3 ? 'Uploading...' : 'Insert MP3'}
                    </button>
                  </div>
                </div>

                {tracks.length === 0 ? (
                  <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] bg-white dark:bg-[#141416] border border-dashed border-[#E7E5E0] dark:border-[#27272A] rounded-lg px-3.5 py-2.5">
                    No MP3 songs uploaded yet. Guests currently hear the built-in felt piano &amp; harp melodies until you insert an MP3 track.
                  </p>
                ) : (
                  <ul className="divide-y divide-[#E7E5E0] dark:divide-[#27272A] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl bg-white dark:bg-[#141416] px-3.5">
                    {tracks.map((trk) => {
                      const isDefault = album.activeTrackId === trk.id;
                      const mins = Math.floor((trk.durationSeconds || 0) / 60);
                      const secs = Math.round((trk.durationSeconds || 0) % 60);
                      const durationLabel =
                        trk.durationSeconds > 0
                          ? `${mins}:${String(secs).padStart(2, '0')}`
                          : 'MP3 Audio';
                      return (
                        <li
                          key={trk.id}
                          className="py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs"
                        >
                          <div className="min-w-0 flex items-center gap-2.5">
                            <Disc3
                              className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] shrink-0"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="font-medium text-[#18181B] dark:text-[#F4F4F5] truncate">
                                {trk.title}
                              </p>
                              <p className="text-[11px] text-[#71717A] dark:text-[#A1A1AA] truncate tabular-nums">
                                {trk.artist || 'Wedding Soundtrack'} · {durationLabel}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => ambientAudio.setTrack(trk.id, true)}
                              className="h-7 px-2.5 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] inline-flex items-center gap-1"
                            >
                              <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                              Play
                            </button>

                            <button
                              type="button"
                              disabled={isDefault || busyId === `default-${trk.id}`}
                              onClick={() => void handleSetDefaultTrack(trk.id)}
                              className={`h-7 px-2.5 rounded-lg text-[11px] font-medium transition-colors ${
                                isDefault
                                  ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white'
                                  : 'border border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                              }`}
                            >
                              {isDefault ? 'Default Song' : 'Set Default'}
                            </button>

                            <button
                              type="button"
                              disabled={busyId === trk.id}
                              onClick={() => void handleDeleteSiteTrack(trk)}
                              aria-label={`Delete ${trk.title}`}
                              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#991B1B] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/40 disabled:opacity-40"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-4 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <KeyRound className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                    <div>
                      <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                        Event Upload Passcode
                      </p>
                      <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                        Require guests to enter a shared wedding passcode before uploading photos or videos
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={passcodeEnabled}
                    onClick={() => setPasscodeEnabled((p) => !p)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      passcodeEnabled
                        ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white'
                        : 'bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA]'
                    }`}
                  >
                    {passcodeEnabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                {passcodeEnabled && (
                  <div>
                    <label
                      htmlFor="host-passcode-input"
                      className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-1.5"
                    >
                      {serverPasscodeConfigured || album.passcodeSha256
                        ? 'Set New Passcode (leave blank to keep current)'
                        : 'Set Reception Passcode'}
                    </label>
                    <input
                      id="host-passcode-input"
                      type="text"
                      value={passcodePlaintext}
                      onChange={(e) => setPasscodePlaintext(e.target.value.slice(0, 40))}
                      placeholder="e.g. CORTONA26"
                      className="w-full sm:w-72 h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-sm text-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#1B4332]"
                    />
                  </div>
                )}

                <div className="pt-3 border-t border-[#E7E5E0] dark:border-[#27272A] flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                      Public Guest &amp; TV Browse Mode
                    </p>
                    <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                      Let guests and reception TVs view live photos, wishes, and music in read-only mode before signing in
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={publicReadEnabled}
                    onClick={() => setPublicReadEnabled((p) => !p)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      publicReadEnabled
                        ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white'
                        : 'bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#52525B] dark:text-[#A1A1AA]'
                    }`}
                  >
                    {publicReadEnabled ? 'Public Read On' : 'Sign-In Required'}
                  </button>
                </div>

                <div className="pt-3 border-t border-[#E7E5E0] dark:border-[#27272A] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <Sparkles
                      className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                        Celebration Heart Bursts
                      </p>
                      <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                        Adjust or disable golden heart confetti bursts for a calmer guest browsing experience
                      </p>
                    </div>
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="Celebration heart burst intensity"
                    className="inline-flex items-center gap-1 rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] p-1 self-start sm:self-auto shrink-0"
                  >
                    {(
                      [
                        { id: 'off', label: 'Off' },
                        { id: 'gentle', label: 'Gentle' },
                        { id: 'vibrant', label: 'Vibrant' },
                      ] as const
                    ).map((option) => {
                      const active = confettiIntensity === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setConfettiIntensity(option.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white'
                              : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-4">
                <button
                  type="submit"
                  disabled={savingSettings || uploadingHeroKind !== null}
                  className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 transition-colors"
                >
                  {savingSettings ? 'Saving...' : 'Save Hero & Album Settings'}
                </button>
                {settingsSaved && (
                  <span className="text-xs font-medium text-[#1B4332] dark:text-[#74C69D] inline-flex items-center gap-1">
                    <Check className="w-4 h-4" aria-hidden="true" />
                    Hero &amp; settings updated live
                  </span>
                )}
              </div>
            </form>
          )}

          {activeTab === 'qr' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 print:hidden">
                <p className="text-sm text-[#52525B] dark:text-[#A1A1AA]">
                  Print this card for dinner tables so guests can scan and upload candid shots in seconds.
                </p>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Printer className="w-4 h-4" aria-hidden="true" />
                  Print Table Card
                </button>
              </div>

              {/* Printable Card Frame */}
              <div className="max-w-md mx-auto bg-[#FAF9F6] text-[#18181B] border border-[#D6D3CD] rounded-2xl p-10 text-center space-y-6 print:border-2 print:border-[#18181B]">
                <div className="space-y-2">
                  <p className="text-xs font-medium tracking-wide text-[#52525B]">
                    {subtitle}
                  </p>
                  <h3 className="font-serif text-4xl text-[#18181B]">
                    {title}
                  </h3>
                </div>

                <div className="w-52 h-52 mx-auto bg-white p-3 rounded-xl border border-[#E7E5E0] flex items-center justify-center">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt="Wedding album QR code"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <QrCode className="w-16 h-16 text-[#18181B]" />
                  )}
                </div>

                <div className="space-y-1.5">
                  <p className="font-serif text-xl text-[#18181B]">
                    Capture &amp; Share Your Moments
                  </p>
                  <p className="text-xs text-[#52525B] leading-relaxed">
                    Point your phone camera at the QR code to browse the live wedding album,
                    leave guestbook notes, and upload your favorite photographs.
                  </p>
                  {passcodeEnabled && (
                    <p className="text-xs font-medium text-[#1B4332] pt-2">
                      Event upload passcode protection is enabled
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
