import { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Clock,
  Download,
  Heart,
  MessageSquare,
  Plus,
  User as UserIcon,
  X,
} from 'lucide-react';
import { downloadPhotosAsZip } from '../services/albumService';
import { CHAPTER_LABEL_MAP, type PhotoRecord } from '../types/album';
import { ResilientImage } from './ResilientImage';

export interface ProfileTarget {
  uid: string;
  name: string;
  avatar: string;
}

interface GuestProfileModalProps {
  open: boolean;
  target: ProfileTarget | null;
  isOwnProfile: boolean;
  isAdminProfile: boolean;
  allPhotos: PhotoRecord[];
  favoritedPhotoIds: Set<string>;
  onSelectPhoto: (photo: PhotoRecord) => void;
  onOpenUpload: () => void;
  onClose: () => void;
}

export function GuestProfileModal({
  open,
  target,
  isOwnProfile,
  isAdminProfile,
  allPhotos,
  favoritedPhotoIds,
  onSelectPhoto,
  onOpenUpload,
  onClose,
}: GuestProfileModalProps) {
  const [activeTab, setActiveTab] = useState<'uploaded' | 'favorites'>('uploaded');
  const [zipStatus, setZipStatus] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab('uploaded');
  }, [target?.uid, open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const uploadedPhotos = useMemo(() => {
    if (!target) return [];
    return allPhotos.filter(
      (p) => !p.isPreviewOnly && p.uploaderUid === target.uid
    );
  }, [allPhotos, target]);

  const favoritedPhotos = useMemo(() => {
    if (!isOwnProfile) return [];
    return allPhotos.filter((p) => favoritedPhotoIds.has(p.id));
  }, [allPhotos, favoritedPhotoIds, isOwnProfile]);

  const totalLikesReceived = useMemo(
    () => uploadedPhotos.reduce((sum, p) => sum + p.favoritesCount, 0),
    [uploadedPhotos]
  );

  if (!open || !target) return null;

  const displayedPhotos =
    activeTab === 'favorites' && isOwnProfile ? favoritedPhotos : uploadedPhotos;

  const handleDownloadCollection = async () => {
    if (zipStatus || displayedPhotos.length === 0) return;
    setZipStatus(`0 / ${displayedPhotos.length}`);
    try {
      const label = activeTab === 'favorites' ? 'favorites' : 'uploads';
      await downloadPhotosAsZip({
        photos: displayedPhotos,
        zipFilename: `${target.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${label}.zip`,
        onProgress: (done, total) => setZipStatus(`${done} / ${total}`),
      });
    } finally {
      setZipStatus(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guest-profile-title"
    >
      <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Profile Header */}
        <div className="px-6 py-6 border-b border-[#E7E5E0] dark:border-[#27272A] flex items-start justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            {target.avatar ? (
              <img
                src={target.avatar}
                alt={target.name}
                referrerPolicy="no-referrer"
                className="w-14 h-14 rounded-full object-cover border border-[#E7E5E0] dark:border-[#27272A] shrink-0"
              />
            ) : (
              <div className="w-14 h-14 rounded-full bg-[#F2EFE9] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] flex items-center justify-center text-[#1B4332] dark:text-[#74C69D] shrink-0">
                <UserIcon className="w-6 h-6" aria-hidden="true" />
              </div>
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                <span>{isAdminProfile ? 'Host Admin' : 'Wedding Guest'}</span>
                {isOwnProfile && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Your Profile</span>
                  </>
                )}
              </div>
              <h2
                id="guest-profile-title"
                className="font-serif text-3xl text-[#18181B] dark:text-[#F4F4F5] truncate mt-0.5"
              >
                {target.name}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close guest profile"
            className="w-10 h-10 rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] flex items-center justify-center transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary Strip */}
        <div
          className={`grid ${
            isOwnProfile ? 'grid-cols-3' : 'grid-cols-2'
          } divide-x divide-[#E7E5E0] dark:divide-[#27272A] border-b border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C]`}
        >
          <div className="px-6 py-4">
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Photos Uploaded</p>
            <p className="font-serif text-2xl sm:text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-0.5 tabular-nums">
              {uploadedPhotos.length}
            </p>
          </div>

          {isOwnProfile && (
            <div className="px-6 py-4">
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Favorited Shots</p>
              <p className="font-serif text-2xl sm:text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-0.5 tabular-nums">
                {favoritedPhotoIds.size}
              </p>
            </div>
          )}

          <div className="px-6 py-4">
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">Likes Received</p>
            <p className="font-serif text-2xl sm:text-3xl text-[#18181B] dark:text-[#F4F4F5] mt-0.5 tabular-nums">
              {totalLikesReceived}
            </p>
          </div>
        </div>

        {/* Tabs & Actions */}
        <div className="px-6 pt-4 pb-2 border-b border-[#E7E5E0] dark:border-[#27272A] flex flex-wrap items-center justify-between gap-3">
          {isOwnProfile ? (
            <div
              className="flex items-center gap-1.5 bg-[#F2EFE9] dark:bg-[#1C1C20] p-1 rounded-xl"
              role="tablist"
              aria-label="Profile photo views"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'uploaded'}
                onClick={() => setActiveTab('uploaded')}
                className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  activeTab === 'uploaded'
                    ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                    : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                }`}
              >
                Uploaded Photos ({uploadedPhotos.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'favorites'}
                onClick={() => setActiveTab('favorites')}
                className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  activeTab === 'favorites'
                    ? 'bg-white dark:bg-[#141416] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                    : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                }`}
              >
                Favorited Shots ({favoritedPhotoIds.size})
              </button>
            </div>
          ) : (
            <span className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
              Shared Photographs ({uploadedPhotos.length})
            </span>
          )}

          <div className="flex items-center gap-2">
            {displayedPhotos.length > 0 && (
              <button
                type="button"
                onClick={() => void handleDownloadCollection()}
                disabled={Boolean(zipStatus)}
                className="px-3.5 py-2 text-xs font-medium bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:border-[#1B4332] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {zipStatus ? `Packing ${zipStatus}` : 'Download ZIP'}
              </button>
            )}

            {isOwnProfile && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenUpload();
                }}
                className="px-3.5 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Upload Moment
              </button>
            )}
          </div>
        </div>

        {/* Photos Grid */}
        <div className="flex-1 overflow-y-auto p-6">
          {displayedPhotos.length === 0 ? (
            <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-10 text-center space-y-3">
              <Camera className="w-7 h-7 mx-auto text-[#1B4332]/60 dark:text-[#74C69D]/70" aria-hidden="true" />
              <p className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5]">
                {activeTab === 'favorites'
                  ? 'No favorited shots yet'
                  : 'No uploaded photographs yet'}
              </p>
              <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] max-w-md mx-auto">
                {activeTab === 'favorites'
                  ? 'Click the heart icon on any wedding photograph to bookmark your favorite shots here.'
                  : isOwnProfile
                    ? 'Share a captured moment from the celebration and it will appear here in your gallery.'
                    : 'This guest has not uploaded any live photographs yet.'}
              </p>
              {isOwnProfile && activeTab === 'uploaded' && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenUpload();
                  }}
                  className="mt-2 px-4 py-2 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Share Your First Photo
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-5">
              {displayedPhotos.map((photo) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectPhoto(photo);
                  }}
                  className="group text-left flex flex-col focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B4332]"
                >
                  <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden bg-[#F2EFE9] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A]">
                    <ResilientImage
                      src={photo.imageUrl}
                      alt={photo.caption || 'Uploaded wedding moment'}
                      fallbackTitle={photo.caption}
                      className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                    />
                  </div>
                  <div className="pt-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA]">
                      <span className="font-medium text-[#18181B] dark:text-[#F4F4F5]">
                        {CHAPTER_LABEL_MAP[photo.chapter]}
                      </span>
                      <span className="inline-flex items-center gap-2.5 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Heart className="w-3 h-3" aria-hidden="true" />
                          {photo.favoritesCount}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="w-3 h-3" aria-hidden="true" />
                          {photo.commentCount}
                        </span>
                      </span>
                    </div>
                    <p className="text-xs text-[#18181B] dark:text-[#F4F4F5] line-clamp-1">
                      {photo.caption || 'Shared wedding moment'}
                    </p>
                    {photo.status === 'removal_requested' && (
                      <p className="text-xs text-[#92400E] dark:text-[#FCD34D] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                        Pending host consent
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
