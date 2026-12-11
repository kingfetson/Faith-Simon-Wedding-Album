import { useEffect, useState } from 'react';
import { BookOpen, Download, Feather, Film, Heart, MessageSquare, Printer, X } from 'lucide-react';
import {
  downloadPhotosAsZip,
  fetchCommentsForPhoto,
} from '../services/albumService';
import {
  CHAPTER_LABEL_MAP,
  getBestMediaUrl,
  type AlbumRecord,
  type CommentRecord,
  type GuestbookWishRecord,
  type PhotoRecord,
} from '../types/album';
import { MonogramCrest } from './MonogramCrest';
import { ResilientImage } from './ResilientImage';

interface GuestbookPrintModalProps {
  open: boolean;
  album: AlbumRecord;
  photos: PhotoRecord[];
  wishes?: GuestbookWishRecord[];
  isSignedIn: boolean;
  publicReadEnabled?: boolean;
  onClose: () => void;
}

export function GuestbookPrintModal({
  open,
  album,
  photos,
  wishes = [],
  isSignedIn,
  publicReadEnabled = false,
  onClose,
}: GuestbookPrintModalProps) {
  const [commentsByPhoto, setCommentsByPhoto] = useState<Record<string, CommentRecord[]>>({});
  const [loading, setLoading] = useState(false);
  const [zipProgress, setZipProgress] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const canReadComments = isSignedIn || Boolean(publicReadEnabled);

  useEffect(() => {
    if (!open || !canReadComments) {
      setCommentsByPhoto({});
      return;
    }

    let cancelled = false;
    const liveOnly = photos.filter((p) => !p.isPreviewOnly && p.commentCount > 0).slice(0, 25);
    if (liveOnly.length === 0) return;

    setLoading(true);
    Promise.allSettled(
      liveOnly.map(async (p) => {
        const list = await fetchCommentsForPhoto(p.id);
        return [p.id, list] as const;
      })
    )
      .then((results) => {
        if (cancelled) return;
        const next: Record<string, CommentRecord[]> = {};
        results.forEach((result) => {
          if (result.status === 'fulfilled') {
            const [id, list] = result.value;
            next[id] = list;
          }
        });
        setCommentsByPhoto(next);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, canReadComments, photos]);

  if (!open) return null;

  const handleDownloadZip = async () => {
    if (zipProgress || photos.length === 0) return;
    setZipProgress(`0 / ${photos.length}`);
    try {
      await downloadPhotosAsZip({
        photos,
        zipFilename: `${album.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-album.zip`,
        onProgress: (done, total) => setZipProgress(`${done} / ${total}`),
      });
    } finally {
      setZipProgress(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 print:bg-white print:p-0 print:static"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guestbook-export-title"
    >
      <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl print:max-h-none print:shadow-none print:border-0">
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-5 border-b border-[#E7E5E0] dark:border-[#27272A] print:hidden">
          <div>
            <h2
              id="guestbook-export-title"
              className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] flex items-center gap-2.5"
            >
              <BookOpen className="w-5 h-5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
              Keepsake Guestbook &amp; Archive
            </h2>
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
              Print as PDF or download all photographs and videos in a single ZIP archive
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDownloadZip()}
              disabled={Boolean(zipProgress) || photos.length === 0}
              className="h-9 px-3.5 text-xs font-medium bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] rounded-lg hover:border-[#1B4332] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              {zipProgress ? `Packing ${zipProgress}` : 'Download ZIP'}
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="h-9 px-3.5 text-xs font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              Print / PDF
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close guestbook export"
              className="w-9 h-9 rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 sm:p-10 space-y-10 bg-[#FAF9F6] dark:bg-[#0B0B0C] print:bg-white print:text-[#18181B]">
          <div className="text-center pb-8 border-b border-[#C9A96E]/45 dark:border-[#27272A] print:border-[#C9A96E]/60">
            <MonogramCrest
              title={album.title}
              variant="seal"
              size="lg"
              className="mx-auto mb-3.5"
            />
            <p className="text-xs uppercase tracking-[0.18em] text-[#9E7B3B] dark:text-[#D4B475] print:text-[#7A5E28] mb-2 font-medium">
              {album.subtitle}
            </p>
            <h3 className="font-serif text-4xl text-[#18181B] dark:text-[#F4F4F5] print:text-[#18181B]">
              {album.title} · Wedding Guestbook
            </h3>
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] print:text-[#52525B] mt-2 tabular-nums">
              {photos.length} Moments · {wishes.length} Guestbook Wishes Preserved
            </p>
          </div>

          {wishes.length > 0 && (
            <section className="space-y-4">
              <h4 className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5] print:text-[#18181B] flex items-center gap-2">
                <Feather className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] print:text-[#1B4332]" aria-hidden="true" />
                Written Wishes &amp; Toasts
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {wishes.map((wish) => (
                  <article
                    key={wish.id}
                    className="bg-white dark:bg-[#141416] print:bg-white border border-[#E7E5E0] dark:border-[#27272A] print:border-[#E7E5E0] rounded-xl p-5 break-inside-avoid flex flex-col justify-between gap-3"
                  >
                    <p className="font-serif text-base text-[#18181B] dark:text-[#F4F4F5] print:text-[#18181B] leading-relaxed">
                      “{wish.message}”
                    </p>
                    <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] print:text-[#52525B] font-medium">
                      — {wish.authorName}
                      {wish.relationship ? ` · ${wish.relationship}` : ''}
                    </p>
                  </article>
                ))}
              </div>
            </section>
          )}

          {loading ? (
            <p className="text-sm text-[#52525B] dark:text-[#A1A1AA] text-center py-8">
              Gathering guestbook notes for print...
            </p>
          ) : (
            <div className="space-y-10">
              {photos.map((photo) => {
                const notes = commentsByPhoto[photo.id] || [];
                return (
                  <article
                    key={photo.id}
                    className="bg-white dark:bg-[#141416] print:bg-white border border-[#E7E5E0] dark:border-[#27272A] print:border-[#E7E5E0] rounded-2xl p-6 grid grid-cols-1 md:grid-cols-12 gap-6 break-inside-avoid"
                  >
                    <div className="md:col-span-5 rounded-xl overflow-hidden bg-[#F2EFE9] dark:bg-[#1C1C20] print:bg-[#F2EFE9]">
                      {photo.mediaType === 'video' ? (
                        photo.thumbnailUrl ? (
                          <div className="relative h-full min-h-[11rem]">
                            <ResilientImage
                              src={photo.thumbnailUrl}
                              alt={photo.caption || 'Wedding video clip cover'}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded bg-black/75 text-white text-[11px] font-medium inline-flex items-center gap-1">
                              <Film className="w-3 h-3" aria-hidden="true" />
                              Video Clip
                            </span>
                          </div>
                        ) : (
                          <div className="h-44 md:h-full flex flex-col items-center justify-center p-6 text-center text-[#52525B] dark:text-[#A1A1AA] print:text-[#52525B]">
                            <Film className="w-7 h-7 mb-2 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
                            <span className="font-serif text-base text-[#18181B] dark:text-[#F4F4F5] print:text-[#18181B]">
                              Wedding Video Clip
                            </span>
                          </div>
                        )
                      ) : (
                        <ResilientImage
                          src={getBestMediaUrl(photo)}
                          alt={photo.caption || 'Wedding moment'}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </div>
                    <div className="md:col-span-7 flex flex-col justify-between space-y-4">
                      <div>
                        <div className="flex items-center justify-between gap-2 text-xs text-[#52525B] dark:text-[#A1A1AA] print:text-[#52525B]">
                          <span>
                            {CHAPTER_LABEL_MAP[photo.chapter]} · {photo.uploaderName}
                          </span>
                          <span className="inline-flex items-center gap-3 tabular-nums">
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
                        <p className="font-serif text-xl text-[#18181B] dark:text-[#F4F4F5] print:text-[#18181B] mt-2">
                          {photo.caption || 'Shared Wedding Moment'}
                        </p>
                      </div>

                      {notes.length > 0 ? (
                        <ul className="space-y-2 border-t border-[#E7E5E0] dark:border-[#27272A] print:border-[#E7E5E0] pt-3">
                          {notes.map((n) => (
                            <li key={n.id} className="text-xs text-[#27272A] dark:text-[#D4D4D8] print:text-[#27272A]">
                              <span className="font-semibold text-[#18181B] dark:text-[#F4F4F5] print:text-[#18181B]">
                                {n.authorName}:
                              </span>{' '}
                              {n.body}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] print:text-[#71717A] border-t border-[#E7E5E0] dark:border-[#27272A] print:border-[#E7E5E0] pt-3">
                          {photo.commentCount > 0 && !canReadComments
                            ? 'Sign in to include guestbook notes in print.'
                            : 'No guestbook notes on this photograph yet.'}
                        </p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
