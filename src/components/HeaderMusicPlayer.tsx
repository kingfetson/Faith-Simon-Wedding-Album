import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  ChevronDown,
  Disc3,
  Loader2,
  Music,
  Pause,
  Play,
  SkipForward,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  deleteSiteAudioTrack,
  formatFriendlyError,
  uploadSiteAudioTrack,
} from '../services/albumService';
import type { AlbumRecord, AudioTrackRecord } from '../types/album';
import { ambientAudio, ROMANTIC_TRACKS } from '../utils/ambientAudio';

interface HeaderMusicPlayerProps {
  user?: User | null;
  isAdmin?: boolean;
  album?: AlbumRecord;
  tracks?: AudioTrackRecord[];
}

function formatAudioSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function HeaderMusicPlayer({
  user = null,
  isAdmin = false,
  album,
  tracks = [],
}: HeaderMusicPlayerProps) {
  const audioState = useSyncExternalStore(
    ambientAudio.subscribe,
    ambientAudio.getSnapshot,
    ambientAudio.getSnapshot
  );
  const [panelOpen, setPanelOpen] = useState(false);
  const [uploadingMp3, setUploadingMp3] = useState(false);
  const [deletingTrackId, setDeletingTrackId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mp3InputRef = useRef<HTMLInputElement | null>(null);

  const isHeaderActive = audioState.headerPlaying;
  const isAudible = isHeaderActive && !audioState.muted && !audioState.suppressed;
  const canManageAudio = Boolean(isAdmin && user && album);

  useEffect(() => {
    if (!panelOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPanelOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPanelOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [panelOpen]);

  const handleInsertMp3 = async (file: File | undefined) => {
    if (!file || !user || !album || uploadingMp3) return;
    const isAudio =
      /^audio\//i.test(file.type || '') ||
      /\.(mp3|m4a|wav|ogg|aac)$/i.test(file.name);
    if (!isAudio) {
      setUploadError('Please select an MP3, M4A, WAV, or OGG audio file.');
      return;
    }

    setUploadingMp3(true);
    setUploadError('');
    try {
      const created = await uploadSiteAudioTrack({
        adminUser: user,
        file,
        album,
      });
      ambientAudio.setCustomTracks([
        {
          id: created.id,
          title: created.title,
          subtitle: created.artist || 'Uploaded MP3 Audio',
          audioUrl: created.audioUrl,
          durationSeconds: created.durationSeconds,
        },
        ...audioState.customTracks.filter((t) => t.id !== created.id),
      ]);
      ambientAudio.setTrack(created.id, true, false);
    } catch (err) {
      setUploadError(formatFriendlyError(err, 'Could not upload MP3 audio file.'));
    } finally {
      setUploadingMp3(false);
    }
  };

  const handleDeleteTrack = async (trackId: string) => {
    if (!user || !album || deletingTrackId) return;
    const target = tracks.find((t) => t.id === trackId);
    if (!target) return;

    setDeletingTrackId(trackId);
    setUploadError('');
    try {
      await deleteSiteAudioTrack({ adminUser: user, track: target, album });
    } catch (err) {
      setUploadError(formatFriendlyError(err, 'Unable to remove audio track.'));
    } finally {
      setDeletingTrackId(null);
    }
  };

  const maxDuration = Math.max(1, audioState.durationSec || 0);
  const clampedTime = Math.min(audioState.currentTimeSec, maxDuration);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <div
        className={`inline-flex items-center h-9 rounded-lg border transition-colors ${
          isHeaderActive
            ? 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#1B4332]/40 dark:border-[#74C69D]/40'
            : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] hover:border-[#1B4332] dark:hover:border-[#74C69D]'
        }`}
      >
        <button
          type="button"
          onClick={() => ambientAudio.toggleHeader()}
          aria-pressed={isHeaderActive}
          aria-label={
            isHeaderActive
              ? `Pause wedding music (${audioState.trackTitle})`
              : `Play wedding music (${audioState.trackTitle})`
          }
          title={
            isHeaderActive
              ? `Pause "${audioState.trackTitle}"`
              : `Play "${audioState.trackTitle}"`
          }
          className="h-full pl-2.5 pr-2 text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] inline-flex items-center gap-1.5 whitespace-nowrap rounded-l-lg hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] transition-colors"
        >
          {isAudible ? (
            <Pause
              className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D] shrink-0"
              aria-hidden="true"
            />
          ) : isHeaderActive ? (
            <Play
              className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D] fill-current shrink-0"
              aria-hidden="true"
            />
          ) : (
            <Music
              className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D] shrink-0"
              aria-hidden="true"
            />
          )}

          <span className="hidden sm:inline max-w-[116px] truncate">
            {isHeaderActive ? audioState.trackTitle : 'Music'}
          </span>

          {isAudible && (
            <span
              className="hidden md:inline-flex items-end gap-[2px] h-2.5 ml-0.5"
              aria-hidden="true"
            >
              <span className="w-[2px] h-1.5 bg-[#1B4332] dark:bg-[#74C69D] rounded-full animate-pulse" />
              <span className="w-[2px] h-2.5 bg-[#1B4332] dark:bg-[#74C69D] rounded-full animate-pulse" />
              <span className="w-[2px] h-2 bg-[#1B4332] dark:bg-[#74C69D] rounded-full animate-pulse" />
            </span>
          )}
        </button>

        <span
          className="w-px h-4 bg-[#E7E5E0] dark:bg-[#27272A] shrink-0"
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={() => ambientAudio.toggleMute()}
          aria-pressed={audioState.muted}
          aria-label={audioState.muted ? 'Unmute background music' : 'Mute background music'}
          title={audioState.muted ? 'Unmute' : 'Mute'}
          className="h-full w-8 flex items-center justify-center text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] transition-colors"
        >
          {audioState.muted || audioState.volume <= 0.01 ? (
            <VolumeX className="w-3.5 h-3.5 text-[#991B1B] dark:text-[#FCA5A5]" aria-hidden="true" />
          ) : (
            <Volume2 className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
          )}
        </button>

        <span
          className="w-px h-4 bg-[#E7E5E0] dark:bg-[#27272A] shrink-0"
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={() => setPanelOpen((prev) => !prev)}
          aria-expanded={panelOpen}
          aria-label="Choose romantic melody, MP3 song, and volume"
          title="Soundtrack options"
          className="h-full w-7 flex items-center justify-center text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F5F3EE] dark:hover:bg-[#1C1C20] rounded-r-lg transition-colors"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${panelOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {panelOpen && (
        <div
          role="dialog"
          aria-label="Wedding soundtrack controls"
          className="absolute right-0 top-[calc(100%+8px)] w-80 sm:w-96 bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl shadow-2xl p-4 z-50 space-y-3.5 max-h-[80vh] overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5]">
                Wedding Soundtrack
              </p>
              <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] truncate">
                {audioState.suppressed
                  ? 'Paused while video plays'
                  : audioState.muted
                    ? 'Muted'
                    : isHeaderActive
                      ? `Now playing · ${audioState.trackTitle}`
                      : 'Tap play for music across the album'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => ambientAudio.toggleHeader()}
              className={`h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                isHeaderActive
                  ? 'bg-[#18181B] dark:bg-[#F4F4F5] text-white dark:text-[#18181B]'
                  : 'bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740]'
              }`}
            >
              {isHeaderActive ? (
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
          </div>

          {audioState.isCustomMp3 && (
            <div className="bg-[#FAF9F6] dark:bg-[#1C1C20] border border-[#E7E5E0] dark:border-[#27272A] rounded-xl p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[#1B4332] dark:text-[#74C69D] inline-flex items-center gap-1 truncate">
                  <Disc3 className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {audioState.trackTitle}
                </span>
                <span className="text-[#52525B] dark:text-[#A1A1AA] tabular-nums shrink-0">
                  {formatAudioSeconds(audioState.currentTimeSec)} /{' '}
                  {audioState.durationSec > 0
                    ? formatAudioSeconds(audioState.durationSec)
                    : '--:--'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={maxDuration}
                step={1}
                value={clampedTime}
                disabled={audioState.durationSec <= 0}
                onChange={(e) => ambientAudio.seek(Number(e.target.value))}
                aria-label="Seek MP3 playback position"
                className="w-full accent-[#1B4332] dark:accent-[#74C69D] disabled:opacity-40"
              />
            </div>
          )}

          {(uploadError || audioState.audioError) && (
            <p
              role="alert"
              className="text-[11px] text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#7F1D1D] rounded-lg px-2.5 py-1.5"
            >
              {uploadError || audioState.audioError}
            </p>
          )}

          {(audioState.customTracks.length > 0 || canManageAudio) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold tracking-wide text-[#52525B] dark:text-[#A1A1AA] uppercase">
                  Custom MP3 Music
                </p>
                {canManageAudio && (
                  <>
                    <input
                      ref={mp3InputRef}
                      type="file"
                      accept=".mp3,audio/mpeg,audio/mp3,audio/mp4,audio/x-m4a,audio/wav,audio/ogg,audio/aac"
                      onChange={(e) => {
                        void handleInsertMp3(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingMp3}
                      onClick={() => mp3InputRef.current?.click()}
                      className="h-7 px-2.5 rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white hover:bg-[#143326] dark:hover:bg-[#245740] text-[11px] font-medium disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      {uploadingMp3 ? (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Upload className="w-3 h-3" aria-hidden="true" />
                      )}
                      {uploadingMp3 ? 'Uploading...' : 'Insert MP3'}
                    </button>
                  </>
                )}
              </div>

              {audioState.customTracks.length === 0 ? (
                <p className="text-[11px] text-[#71717A] dark:text-[#A1A1AA] bg-[#FAF9F6] dark:bg-[#1C1C20] border border-dashed border-[#E7E5E0] dark:border-[#27272A] rounded-xl px-3 py-2.5">
                  Insert a full MP3 song above to play your custom wedding soundtrack across the gallery and slideshows.
                </p>
              ) : (
                <div className="space-y-1.5" role="radiogroup" aria-label="Uploaded MP3 tracks">
                  {audioState.customTracks.map((track) => {
                    const selected = audioState.trackId === track.id;
                    const busyDeleting = deletingTrackId === track.id;
                    return (
                      <div
                        key={track.id}
                        className={`w-full rounded-xl border flex items-center gap-1.5 pr-1.5 transition-colors ${
                          selected
                            ? 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#1B4332] dark:border-[#74C69D]'
                            : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] hover:border-[#1B4332]/60 dark:hover:border-[#74C69D]/60'
                        }`}
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => ambientAudio.setTrack(track.id, true)}
                          className="flex-1 min-w-0 text-left px-3 py-2 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p
                              className={`text-xs font-medium truncate ${
                                selected
                                  ? 'text-[#1B4332] dark:text-[#74C69D]'
                                  : 'text-[#18181B] dark:text-[#F4F4F5]'
                              }`}
                            >
                              {track.title}
                            </p>
                            <p className="text-[11px] text-[#71717A] dark:text-[#A1A1AA] truncate tabular-nums">
                              {track.subtitle}
                              {track.durationSeconds > 0
                                ? ` · ${formatAudioSeconds(track.durationSeconds)}`
                                : ' · MP3'}
                            </p>
                          </div>
                          {selected && (
                            <Check
                              className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </button>

                        {canManageAudio && (
                          <button
                            type="button"
                            disabled={busyDeleting}
                            onClick={() => void handleDeleteTrack(track.id)}
                            aria-label={`Remove ${track.title}`}
                            title="Delete MP3 track"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#991B1B] dark:hover:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/40 disabled:opacity-40 shrink-0 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5" role="radiogroup" aria-label="Built-in wedding melodies">
            <p className="text-[11px] font-semibold tracking-wide text-[#52525B] dark:text-[#A1A1AA] uppercase">
              Instrumental Melodies
            </p>
            {ROMANTIC_TRACKS.map((track) => {
              const selected = audioState.trackId === track.id;
              return (
                <button
                  key={track.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => ambientAudio.setTrack(track.id, true)}
                  className={`w-full text-left px-3 py-2 rounded-xl border flex items-center justify-between gap-2 transition-colors ${
                    selected
                      ? 'bg-[#FAF9F6] dark:bg-[#1C1C20] border-[#1B4332] dark:border-[#74C69D]'
                      : 'bg-white dark:bg-[#141416] border-[#E7E5E0] dark:border-[#27272A] hover:border-[#1B4332]/60 dark:hover:border-[#74C69D]/60'
                  }`}
                >
                  <div className="min-w-0">
                    <p
                      className={`text-xs font-medium truncate ${
                        selected
                          ? 'text-[#1B4332] dark:text-[#74C69D]'
                          : 'text-[#18181B] dark:text-[#F4F4F5]'
                      }`}
                    >
                      {track.title}
                    </p>
                    <p className="text-[11px] text-[#71717A] dark:text-[#A1A1AA] truncate">
                      {track.subtitle}
                    </p>
                  </div>
                  {selected && (
                    <Check
                      className="w-4 h-4 text-[#1B4332] dark:text-[#74C69D] shrink-0"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="pt-2.5 border-t border-[#E7E5E0] dark:border-[#27272A] flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => ambientAudio.nextTrack()}
              title="Next track"
              aria-label="Next track"
              className="w-8 h-8 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] flex items-center justify-center text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] shrink-0 transition-colors"
            >
              <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => ambientAudio.toggleMute()}
              aria-pressed={audioState.muted}
              aria-label={audioState.muted ? 'Unmute volume' : 'Mute volume'}
              className="w-8 h-8 rounded-lg border border-[#E7E5E0] dark:border-[#27272A] bg-[#FAF9F6] dark:bg-[#1C1C20] flex items-center justify-center text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] shrink-0 transition-colors"
            >
              {audioState.muted || audioState.volume <= 0.01 ? (
                <VolumeX className="w-3.5 h-3.5 text-[#991B1B] dark:text-[#FCA5A5]" aria-hidden="true" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={audioState.muted ? 0 : Math.round(audioState.volume * 100)}
              onChange={(e) => ambientAudio.setVolume(Number(e.target.value) / 100)}
              aria-label="Background music volume"
              className="flex-1 min-w-0 accent-[#1B4332] dark:accent-[#74C69D]"
            />

            <span className="w-9 text-right text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
              {audioState.muted ? '0%' : `${Math.round(audioState.volume * 100)}%`}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
