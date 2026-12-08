import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Check, KeyRound, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { sha256Hex, uploadPhotoToAlbum } from '../services/albumService';
import {
  CHAPTER_OPTIONS,
  FIELD_LIMITS,
  type WeddingChapter,
} from '../types/album';

interface UploadModalProps {
  open: boolean;
  user: User | null;
  passcodeRequired: boolean;
  passcodeSha256: string;
  passcodeUnlocked: boolean;
  onUnlockPasscode: () => void;
  onClose: () => void;
  onUploaded: (photoId: string) => void;
}

interface QueuedFile {
  id: string;
  file: File;
  previewUrl: string;
  caption: string;
  chapter: WeddingChapter;
  status: 'ready' | 'uploading' | 'done' | 'error';
  errorMsg?: string;
}

const MAX_BATCH_FILES = 10;

export function UploadModal({
  open,
  user,
  passcodeRequired,
  passcodeSha256,
  passcodeUnlocked,
  onUnlockPasscode,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [defaultChapter, setDefaultChapter] = useState<WeddingChapter>('ceremony');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [checkingPasscode, setCheckingPasscode] = useState(false);
  const [passcodeError, setPasscodeError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  useEffect(() => {
    return () => {
      queue.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, [queue]);

  if (!open) return null;

  const isLocked = passcodeRequired && !passcodeUnlocked;

  const handleAddFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files);
    const valid = incoming.filter((f) =>
      ['image/jpeg', 'image/png', 'image/webp'].includes(f.type)
    );
    if (valid.length === 0) {
      setError('Please choose JPEG, PNG, or WebP photographs.');
      return;
    }

    setError('');
    setQueue((prev) => {
      const remainingSlots = Math.max(0, MAX_BATCH_FILES - prev.length);
      const sliced = valid.slice(0, remainingSlots);
      if (valid.length > remainingSlots) {
        setError(`Up to ${MAX_BATCH_FILES} photographs can be queued per batch.`);
      }
      const nextItems: QueuedFile[] = sliced.map((file, idx) => ({
        id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        caption: '',
        chapter: defaultChapter,
        status: 'ready',
      }));
      return [...prev, ...nextItems];
    });
  };

  const removeQueueItem = (id: string) => {
    setQueue((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  };

  const updateQueueItem = (id: string, patch: Partial<QueuedFile>) => {
    setQueue((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  };

  const applyChapterToAll = (chapter: WeddingChapter) => {
    setDefaultChapter(chapter);
    setQueue((prev) => prev.map((i) => (i.status === 'ready' ? { ...i, chapter } : i)));
  };

  const resetAndClose = () => {
    queue.forEach((i) => URL.revokeObjectURL(i.previewUrl));
    setQueue([]);
    setDefaultChapter('ceremony');
    setError('');
    setPasscodeInput('');
    setPasscodeError('');
    onClose();
  };

  const handleVerifyPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim() || checkingPasscode) return;
    setCheckingPasscode(true);
    setPasscodeError('');
    try {
      const hash = await sha256Hex(passcodeInput);
      if (hash && hash === passcodeSha256) {
        setPasscodeInput('');
        onUnlockPasscode();
      } else {
        setPasscodeError('Incorrect reception passcode. Check your table card and try again.');
      }
    } finally {
      setCheckingPasscode(false);
    }
  };

  const handleSubmitBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || queue.length === 0 || submitting) return;

    setSubmitting(true);
    setError('');
    let firstUploadedId = '';
    let failedCount = 0;

    for (const item of queue) {
      if (item.status === 'done') continue;
      updateQueueItem(item.id, { status: 'uploading', errorMsg: undefined });
      try {
        const photoId = await uploadPhotoToAlbum({
          user,
          file: item.file,
          caption: item.caption,
          chapter: item.chapter,
        });
        if (!firstUploadedId) firstUploadedId = photoId;
        updateQueueItem(item.id, { status: 'done' });
      } catch (err) {
        failedCount += 1;
        updateQueueItem(item.id, {
          status: 'error',
          errorMsg: err instanceof Error ? err.message : 'Upload failed',
        });
      }
    }

    setSubmitting(false);
    if (failedCount === 0 && firstUploadedId) {
      resetAndClose();
      onUploaded(firstUploadedId);
    } else if (failedCount > 0) {
      setError(`${failedCount} photograph(s) failed to upload. You can retry or remove them.`);
    }
  };

  const readyCount = queue.filter((i) => i.status !== 'done').length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-6 py-5 border-b border-[#E7E5E0] dark:border-[#27272A]">
          <div>
            <h2
              id="upload-modal-title"
              className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5]"
            >
              Share Captured Moments
            </h2>
            <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
              Select up to {MAX_BATCH_FILES} photographs at once · Appears live for all guests
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            disabled={submitting}
            aria-label="Close upload dialog"
            className="w-10 h-10 flex items-center justify-center rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isLocked ? (
          <form onSubmit={handleVerifyPasscode} className="p-6 space-y-5">
            <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-5 flex items-start gap-3">
              <KeyRound className="w-5 h-5 text-[#1B4332] dark:text-[#74C69D] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                  Reception Passcode Required
                </p>
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed">
                  The hosts enabled an event passcode for guest uploads. Enter the code printed on your wedding table card to unlock uploading.
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="guest-passcode-input"
                className="block text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] mb-2"
              >
                Wedding Passcode
              </label>
              <input
                id="guest-passcode-input"
                type="password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="Enter event passcode..."
                autoFocus
                className="w-full h-11 rounded-xl border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#0B0B0C] px-3.5 text-sm text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
              />
            </div>

            {passcodeError && (
              <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-3.5 py-2.5">
                {passcodeError}
              </p>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={resetAndClose}
                className="px-4 py-2.5 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!passcodeInput.trim() || checkingPasscode}
                className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50"
              >
                {checkingPasscode ? 'Verifying...' : 'Unlock Uploads'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSubmitBatch} className="flex-1 overflow-y-auto p-6 space-y-5">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                handleAddFiles(e.dataTransfer.files);
              }}
              onClick={() => !submitting && inputRef.current?.click()}
              className={`border border-dashed rounded-xl p-7 text-center cursor-pointer transition-colors ${
                dragActive
                  ? 'border-[#1B4332] bg-[#1B4332]/5 dark:border-[#74C69D] dark:bg-[#2D6A4F]/15'
                  : 'border-[#D6D3CD] dark:border-[#3F3F46] bg-[#FAF9F6] dark:bg-[#1C1C20] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
              }`}
            >
              <Upload className="w-6 h-6 mx-auto mb-2.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
              <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                Drop photographs here or click to browse
              </p>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-1">
                JPEG, PNG, or WebP · Multi-select supported ({queue.length}/{MAX_BATCH_FILES} queued)
              </p>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  if (e.target.files) handleAddFiles(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>

            {queue.length > 0 && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#18181B] dark:text-[#F4F4F5]">
                    Default Chapter for Batch
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {CHAPTER_OPTIONS.filter((c) => c.id !== 'all').map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={submitting}
                        onClick={() => applyChapterToAll(opt.id as WeddingChapter)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          defaultChapter === opt.id
                            ? 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white'
                            : 'bg-[#F2EFE9] dark:bg-[#1C1C20] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  {queue.map((item, idx) => (
                    <div
                      key={item.id}
                      className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-3.5 flex flex-col sm:flex-row gap-3.5"
                    >
                      <div className="w-full sm:w-24 h-24 rounded-lg overflow-hidden bg-[#18181B] shrink-0">
                        <img
                          src={item.previewUrl}
                          alt={`Selected photograph ${idx + 1}`}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <select
                            aria-label={`Chapter for photo ${idx + 1}`}
                            value={item.chapter}
                            disabled={submitting || item.status === 'done'}
                            onChange={(e) =>
                              updateQueueItem(item.id, {
                                chapter: e.target.value as WeddingChapter,
                              })
                            }
                            className="h-8 rounded-md border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-2.5 text-xs text-[#18181B] dark:text-[#F4F4F5]"
                          >
                            {CHAPTER_OPTIONS.filter((c) => c.id !== 'all').map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                          </select>

                          <div className="flex items-center gap-2 text-xs">
                            {item.status === 'uploading' && (
                              <span className="text-[#1B4332] dark:text-[#74C69D] font-medium">
                                Uploading...
                              </span>
                            )}
                            {item.status === 'done' && (
                              <span className="text-[#1B4332] dark:text-[#74C69D] font-medium inline-flex items-center gap-1">
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                Published
                              </span>
                            )}
                            {item.status === 'error' && (
                              <span className="text-[#991B1B] dark:text-[#FCA5A5]">
                                Failed
                              </span>
                            )}
                            {!submitting && item.status !== 'done' && (
                              <button
                                type="button"
                                onClick={() => removeQueueItem(item.id)}
                                aria-label="Remove from queue"
                                className="p-1.5 text-[#71717A] hover:text-[#991B1B] dark:hover:text-[#FCA5A5] rounded transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>

                        <input
                          type="text"
                          value={item.caption}
                          disabled={submitting || item.status === 'done'}
                          onChange={(e) =>
                            updateQueueItem(item.id, {
                              caption: e.target.value.slice(0, FIELD_LIMITS.CAPTION_MAX),
                            })
                          }
                          placeholder="Add a caption or memory for this shot..."
                          className="w-full h-9 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-white dark:bg-[#141416] px-3 text-xs text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none focus:border-[#1B4332] dark:focus:border-[#74C69D]"
                        />
                        {item.errorMsg && (
                          <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5]">
                            {item.errorMsg}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-start gap-2.5 text-xs text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-3.5">
              <ShieldCheck className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                Shared photographs are preserved in the wedding album. Once uploaded,
                photos cannot be removed without wedding host consent.
              </p>
            </div>

            {error && (
              <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-3.5 py-2.5">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={resetAndClose}
                disabled={submitting}
                className="px-4 py-2.5 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={readyCount === 0 || submitting || !user}
                className="px-5 py-2.5 text-sm font-medium bg-[#1B4332] dark:bg-[#2D6A4F] text-white rounded-lg hover:bg-[#143326] dark:hover:bg-[#245740] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                {submitting
                  ? 'Publishing Batch...'
                  : readyCount > 1
                    ? `Publish ${readyCount} Photos`
                    : 'Publish to Album'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
