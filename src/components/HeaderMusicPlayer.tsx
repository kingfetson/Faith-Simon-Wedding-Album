import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Check,
  ChevronDown,
  Music,
  Pause,
  Play,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ambientAudio, ROMANTIC_TRACKS } from '../utils/ambientAudio';

export function HeaderMusicPlayer() {
  const audioState = useSyncExternalStore(
    ambientAudio.subscribe,
    ambientAudio.getSnapshot,
    ambientAudio.getSnapshot
  );
  const [panelOpen, setPanelOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const currentTrack =
    ROMANTIC_TRACKS.find((t) => t.id === audioState.trackId) || ROMANTIC_TRACKS[0];
  const isHeaderActive = audioState.headerPlaying;
  const isAudible = isHeaderActive && !audioState.muted && !audioState.suppressed;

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
              ? `Pause romantic music (${currentTrack.title})`
              : `Play romantic music (${currentTrack.title})`
          }
          title={
            isHeaderActive
              ? `Pause "${currentTrack.title}"`
              : `Play "${currentTrack.title}"`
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

          <span className="hidden sm:inline max-w-[108px] truncate">
            {isHeaderActive ? currentTrack.title : 'Music'}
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
          aria-label="Choose romantic melody and volume"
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
          className="absolute right-0 top-[calc(100%+8px)] w-72 sm:w-80 bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] rounded-2xl shadow-2xl p-4 z-50 space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5]">
                Romantic Soundtrack
              </p>
              <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA]">
                {audioState.suppressed
                  ? 'Paused while video plays'
                  : audioState.muted
                    ? 'Muted'
                    : isHeaderActive
                      ? `Now playing · ${currentTrack.title}`
                      : 'Tap play for soft wedding melodies'}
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

          <div className="space-y-1.5" role="radiogroup" aria-label="Wedding melody selection">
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
              title="Next melody"
              aria-label="Next melody"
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
