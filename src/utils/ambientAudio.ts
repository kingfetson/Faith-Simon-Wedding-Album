// Dual-engine romantic wedding soundtrack controller:
// plays host-uploaded full MP3 audio tracks via HTMLAudioElement OR
// built-in multi-track Web Audio wedding melodies with volume, mute, seek, and video auto-ducking.

import { isPersistentMediaUri, resolveMediaObjectUrl } from './mediaStore';

export type RomanticTrackId = 'golden_aisle' | 'candlelight_waltz' | 'moonlit_vows';
export type AudioSource = 'header' | 'lightbox' | 'wall' | 'slideshow';

export interface RomanticTrack {
  id: RomanticTrackId;
  title: string;
  subtitle: string;
  stepMs: number;
  stepsPerChord: number;
  chords: number[][];
  pattern: number[];
  cutoffHz: number;
}

export interface CustomAudioTrack {
  id: string;
  title: string;
  subtitle: string;
  audioUrl: string;
  durationSeconds: number;
}

export const ROMANTIC_TRACKS: RomanticTrack[] = [
  {
    id: 'golden_aisle',
    title: 'Golden Aisle',
    subtitle: 'Felt Piano & Strings · F Major',
    stepMs: 720,
    stepsPerChord: 6,
    chords: [
      [174.61, 261.63, 329.63, 440.0, 523.25], // Fmaj7
      [146.83, 220.0, 261.63, 349.23, 440.0],  // Dm7
      [116.54, 233.08, 293.66, 349.23, 440.0], // Bbmaj7
      [130.81, 261.63, 329.63, 392.0, 440.0],  // C6
    ],
    pattern: [0, 2, 3, 4, 3, 2],
    cutoffHz: 1150,
  },
  {
    id: 'candlelight_waltz',
    title: 'Candlelight Waltz',
    subtitle: '3/4 Harp & Celesta · C Major',
    stepMs: 640,
    stepsPerChord: 6,
    chords: [
      [130.81, 261.63, 329.63, 392.0, 493.88], // Cmaj7
      [110.0, 220.0, 261.63, 329.63, 392.0],   // Am7
      [174.61, 261.63, 349.23, 440.0, 523.25], // Fmaj7
      [196.0, 246.94, 293.66, 392.0, 493.88],  // G6
    ],
    pattern: [0, 1, 3, 2, 4, 3],
    cutoffHz: 1300,
  },
  {
    id: 'moonlit_vows',
    title: 'Moonlit Vows',
    subtitle: 'Warm Cello & Chimes · D Major',
    stepMs: 780,
    stepsPerChord: 4,
    chords: [
      [146.83, 220.0, 293.66, 369.99, 440.0], // Dmaj7
      [123.47, 246.94, 293.66, 369.99, 440.0], // Bm7
      [196.0, 246.94, 293.66, 369.99, 493.88], // Gmaj7
      [110.0, 220.0, 277.18, 329.63, 440.0],   // A6
    ],
    pattern: [0, 2, 4, 3],
    cutoffHz: 980,
  },
];

const TRACK_STORAGE_KEY = 'wedding-music-track';
const VOLUME_STORAGE_KEY = 'wedding-music-volume';

export interface AmbientAudioState {
  playing: boolean;
  headerPlaying: boolean;
  muted: boolean;
  volume: number;
  trackId: string;
  trackTitle: string;
  trackSubtitle: string;
  isCustomMp3: boolean;
  currentTimeSec: number;
  durationSec: number;
  customTracks: CustomAudioTrack[];
  audioError: string;
  suppressed: boolean;
}

function isBuiltInTrackId(id: string): id is RomanticTrackId {
  return id === 'golden_aisle' || id === 'candlelight_waltz' || id === 'moonlit_vows';
}

function loadSavedTrackId(): string {
  try {
    const saved = localStorage.getItem(TRACK_STORAGE_KEY);
    if (saved && /^[a-zA-Z0-9_-]{1,128}$/.test(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage failures
  }
  return 'golden_aisle';
}

function loadSavedVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOLUME_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) {
      return raw;
    }
  } catch {
    // Ignore storage failures
  }
  return 0.72;
}

class AmbientAudioPlayer {
  private ctx: AudioContext | null = null;
  private filter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private stepTimerId: number | null = null;
  private stepCount = 0;

  private htmlAudio: HTMLAudioElement | null = null;
  private loadedAudioUrl = '';
  private currentTimeSec = 0;
  private durationSec = 0;
  private audioError = '';

  private activeSources = new Set<AudioSource>();
  private suppressionKeys = new Set<string>();
  private muted = false;
  private volume = loadSavedVolume();
  private trackId: string = loadSavedTrackId();
  private customTracks: CustomAudioTrack[] = [];
  private defaultTrackId = '';
  private lastSeenDefaultTrackId = '';
  private hasUserManualChoice = false;

  private listeners = new Set<() => void>();
  private cachedSnapshot: AmbientAudioState;

  constructor() {
    this.cachedSnapshot = this.buildSnapshot();
  }

  private getCustomTrackById(id: string): CustomAudioTrack | null {
    return this.customTracks.find((t) => t.id === id) || null;
  }

  private getBuiltInTrackById(id: string): RomanticTrack {
    return ROMANTIC_TRACKS.find((t) => t.id === id) || ROMANTIC_TRACKS[0];
  }

  private isTrackAvailable(id: string): boolean {
    if (!id) return false;
    return isBuiltInTrackId(id) || Boolean(this.getCustomTrackById(id));
  }

  private resolveCurrentMetadata(): {
    title: string;
    subtitle: string;
    isCustomMp3: boolean;
    fallbackDuration: number;
  } {
    const custom = this.getCustomTrackById(this.trackId);
    if (custom) {
      return {
        title: custom.title,
        subtitle: custom.subtitle || 'Uploaded MP3 Audio',
        isCustomMp3: true,
        fallbackDuration: custom.durationSeconds || 0,
      };
    }
    const builtIn = this.getBuiltInTrackById(this.trackId);
    return {
      title: builtIn.title,
      subtitle: builtIn.subtitle,
      isCustomMp3: false,
      fallbackDuration: 0,
    };
  }

  private buildSnapshot(): AmbientAudioState {
    const meta = this.resolveCurrentMetadata();
    const resolvedDuration = meta.isCustomMp3
      ? this.durationSec || meta.fallbackDuration
      : 0;
    return {
      playing: this.activeSources.size > 0 && !this.muted && this.suppressionKeys.size === 0,
      headerPlaying: this.activeSources.has('header'),
      muted: this.muted,
      volume: this.volume,
      trackId: this.trackId,
      trackTitle: meta.title,
      trackSubtitle: meta.subtitle,
      isCustomMp3: meta.isCustomMp3,
      currentTimeSec: meta.isCustomMp3 ? this.currentTimeSec : 0,
      durationSec: resolvedDuration,
      customTracks: this.customTracks,
      audioError: this.audioError,
      suppressed: this.suppressionKeys.size > 0,
    };
  }

  private emit() {
    this.cachedSnapshot = this.buildSnapshot();
    this.listeners.forEach((listener) => listener());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): AmbientAudioState => {
    return this.cachedSnapshot;
  };

  getCurrentTrack(): RomanticTrack {
    return this.getBuiltInTrackById(this.trackId);
  }

  private ensureHtmlAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.htmlAudio) {
      const audio = new Audio();
      audio.preload = 'auto';

      audio.addEventListener('loadedmetadata', () => {
        const nextDur = Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0;
        this.durationSec = Math.max(0, nextDur);
        this.audioError = '';
        this.emit();
      });

      audio.addEventListener('timeupdate', () => {
        const nextTime = Math.max(0, Math.floor(audio.currentTime || 0));
        const nextDur = Number.isFinite(audio.duration) ? Math.round(audio.duration) : this.durationSec;
        if (nextTime !== this.currentTimeSec || nextDur !== this.durationSec) {
          this.currentTimeSec = nextTime;
          this.durationSec = Math.max(0, nextDur);
          this.emit();
        }
      });

      audio.addEventListener('ended', () => {
        if (this.customTracks.length > 1) {
          const idx = this.customTracks.findIndex((t) => t.id === this.trackId);
          const nextIdx = idx >= 0 ? (idx + 1) % this.customTracks.length : 0;
          const nextTrack = this.customTracks[nextIdx];
          if (nextTrack && nextTrack.id !== this.trackId) {
            this.trackId = nextTrack.id;
            this.currentTimeSec = 0;
            this.durationSec = nextTrack.durationSeconds || 0;
            this.syncPlayback();
            return;
          }
        }
        // Loop the single uploaded MP3 track cleanly
        audio.currentTime = 0;
        this.currentTimeSec = 0;
        const shouldPlay =
          this.activeSources.size > 0 && !this.muted && this.suppressionKeys.size === 0;
        if (shouldPlay) {
          void audio.play().catch(() => {});
        }
        this.emit();
      });

      audio.addEventListener('error', () => {
        if (this.getCustomTrackById(this.trackId)) {
          this.audioError = 'Could not load this MP3 audio file.';
          this.emit();
        }
      });

      this.htmlAudio = audio;
    }
    return this.htmlAudio;
  }

  private ensureAudioGraph(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;

      const ctx = new AudioCtx();
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = this.getCurrentTrack().cutoffHz;
      filter.Q.value = 0.7;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0.0001;

      filter.connect(masterGain);
      masterGain.connect(ctx.destination);

      this.ctx = ctx;
      this.filter = filter;
      this.masterGain = masterGain;
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private getTargetMasterGain(): number {
    if (
      this.muted ||
      this.activeSources.size === 0 ||
      this.suppressionKeys.size > 0 ||
      this.getCustomTrackById(this.trackId) !== null
    ) {
      return 0.0001;
    }
    // Warm perceptual curve capping at 0.16 so synth background music never clips
    return Math.max(0.0001, Math.pow(this.volume, 1.35) * 0.16);
  }

  private updateGainSmoothly() {
    if (this.htmlAudio) {
      this.htmlAudio.volume = this.muted ? 0 : Math.min(1, Math.max(0, Math.pow(this.volume, 1.1)));
    }
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.getTargetMasterGain();
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(target, now, 0.14);
  }

  private playWarmPad(chord: number[], durationSec: number) {
    if (!this.ctx || !this.filter) return;
    const now = this.ctx.currentTime;
    const padNotes = [chord[0], chord[1], chord[2], chord[4] ?? chord[3]];

    padNotes.forEach((freq, idx) => {
      if (!this.ctx || !this.filter) return;
      const osc = this.ctx.createOscillator();
      const noteGain = this.ctx.createGain();

      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now);

      const peak = idx === 0 ? 0.16 : 0.095;
      noteGain.gain.setValueAtTime(0.0001, now);
      noteGain.gain.exponentialRampToValueAtTime(peak, now + 0.9);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      osc.connect(noteGain);
      noteGain.connect(this.filter);
      osc.start(now);
      osc.stop(now + durationSec + 0.15);
    });
  }

  private playMelodicNote(freq: number, accent: boolean) {
    if (!this.ctx || !this.filter) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const harmonic = this.ctx.createOscillator();
    const noteGain = this.ctx.createGain();
    const harmonicGain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);

    harmonic.type = 'triangle';
    harmonic.frequency.setValueAtTime(freq * 2, now);

    const peak = accent ? 0.22 : 0.15;
    noteGain.gain.setValueAtTime(0.0001, now);
    noteGain.gain.linearRampToValueAtTime(peak, now + 0.035);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);

    harmonicGain.gain.setValueAtTime(0.0001, now);
    harmonicGain.gain.linearRampToValueAtTime(peak * 0.18, now + 0.025);
    harmonicGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);

    osc.connect(noteGain);
    harmonic.connect(harmonicGain);
    harmonicGain.connect(noteGain);
    noteGain.connect(this.filter);

    osc.start(now);
    harmonic.start(now);
    osc.stop(now + 2.5);
    harmonic.stop(now + 1.0);
  }

  private scheduleStep = () => {
    const shouldSound =
      this.activeSources.size > 0 &&
      !this.muted &&
      this.suppressionKeys.size === 0 &&
      this.getCustomTrackById(this.trackId) === null;
    if (!shouldSound) return;

    const ctx = this.ensureAudioGraph();
    if (!ctx) return;

    const track = this.getCurrentTrack();
    if (this.filter) {
      this.filter.frequency.setTargetAtTime(track.cutoffHz, ctx.currentTime, 0.2);
    }

    const chordIdx =
      Math.floor(this.stepCount / track.stepsPerChord) % track.chords.length;
    const stepInChord = this.stepCount % track.stepsPerChord;
    const chord = track.chords[chordIdx];

    if (stepInChord === 0) {
      const padDuration = (track.stepsPerChord * track.stepMs) / 1000 + 0.6;
      this.playWarmPad(chord, padDuration);
    }

    const noteIdx = track.pattern[stepInChord % track.pattern.length] % chord.length;
    const baseFreq = chord[noteIdx];
    const melodicFreq = noteIdx >= 2 ? baseFreq : baseFreq * 2;
    this.playMelodicNote(melodicFreq, stepInChord === 0);

    this.stepCount += 1;
  };

  private startScheduler() {
    this.stopScheduler();
    const track = this.getCurrentTrack();
    this.scheduleStep();
    this.stepTimerId = window.setInterval(this.scheduleStep, track.stepMs);
  }

  private stopScheduler() {
    if (this.stepTimerId !== null) {
      window.clearInterval(this.stepTimerId);
      this.stepTimerId = null;
    }
  }

  private syncPlayback() {
    const shouldPlay =
      this.activeSources.size > 0 && !this.muted && this.suppressionKeys.size === 0;
    const customTrack = this.getCustomTrackById(this.trackId);

    if (customTrack) {
      // Custom MP3 mode: ensure Web Audio synth is silent and HTMLAudioElement drives playback
      this.stopScheduler();
      this.updateGainSmoothly();

      const audio = this.ensureHtmlAudio();
      if (audio) {
        const trackUri = customTrack.audioUrl;
        if (this.loadedAudioUrl !== trackUri) {
          this.loadedAudioUrl = trackUri;
          this.currentTimeSec = 0;
          this.durationSec = customTrack.durationSeconds || 0;
          this.audioError = '';

          if (isPersistentMediaUri(trackUri)) {
            void resolveMediaObjectUrl(trackUri)
              .then((resolved) => {
                if (this.loadedAudioUrl !== trackUri || !this.htmlAudio) return;
                this.htmlAudio.src = resolved;
                this.htmlAudio.load();
                const stillPlay =
                  this.activeSources.size > 0 && !this.muted && this.suppressionKeys.size === 0;
                if (stillPlay) {
                  void this.htmlAudio.play().catch(() => {});
                }
              })
              .catch(() => {
                if (this.loadedAudioUrl !== trackUri) return;
                this.audioError = 'Could not load this MP3 audio file.';
                this.emit();
              });
          } else {
            audio.src = trackUri;
            audio.load();
          }
        }
        audio.volume = this.muted ? 0 : Math.min(1, Math.max(0, Math.pow(this.volume, 1.1)));
        if (!isPersistentMediaUri(trackUri) || audio.src) {
          if (shouldPlay) {
            void audio.play().catch((err: unknown) => {
              const name = (err as { name?: string } | null)?.name;
              if (name !== 'AbortError' && name !== 'NotAllowedError') {
                this.audioError = 'Could not start MP3 playback.';
                this.emit();
              }
            });
          } else {
            audio.pause();
          }
        }
      }
    } else {
      // Built-in Web Audio melody mode: pause any MP3 cleanly
      if (this.htmlAudio) {
        this.htmlAudio.pause();
      }
      this.audioError = '';

      if (shouldPlay) {
        this.ensureAudioGraph();
        this.updateGainSmoothly();
        if (this.stepTimerId === null) {
          this.startScheduler();
        }
      } else {
        this.stopScheduler();
        this.updateGainSmoothly();
      }
    }

    this.emit();
  }

  setCustomTracks(tracks: CustomAudioTrack[]) {
    this.customTracks = tracks;
    const currentIsCustom = this.trackId && !isBuiltInTrackId(this.trackId);
    const currentStillExists = !currentIsCustom || Boolean(this.getCustomTrackById(this.trackId));

    if (!currentStillExists) {
      if (this.defaultTrackId && this.isTrackAvailable(this.defaultTrackId)) {
        this.trackId = this.defaultTrackId;
      } else if (tracks.length > 0) {
        this.trackId = tracks[0].id;
      } else {
        this.trackId = 'golden_aisle';
      }
      this.currentTimeSec = 0;
      this.durationSec = 0;
      this.loadedAudioUrl = '';
      this.syncPlayback();
      return;
    }

    // If album default points to a custom MP3 that just loaded and user hasn't picked manually
    if (
      !this.hasUserManualChoice &&
      this.defaultTrackId &&
      this.getCustomTrackById(this.defaultTrackId) &&
      this.trackId !== this.defaultTrackId
    ) {
      this.trackId = this.defaultTrackId;
      this.currentTimeSec = 0;
      this.durationSec = 0;
      this.loadedAudioUrl = '';
      this.syncPlayback();
      return;
    }

    this.emit();
  }

  setDefaultTrackId(trackId: string) {
    const clean = (trackId || '').trim();
    const changedFromAlbum = clean !== this.lastSeenDefaultTrackId;
    this.defaultTrackId = clean;
    this.lastSeenDefaultTrackId = clean;

    if (clean && changedFromAlbum && this.isTrackAvailable(clean) && !this.hasUserManualChoice) {
      this.trackId = clean;
      this.currentTimeSec = 0;
      this.durationSec = 0;
      this.loadedAudioUrl = '';
      this.syncPlayback();
      return;
    }
    this.emit();
  }

  start(source: AudioSource = 'slideshow') {
    this.activeSources.add(source);
    if (this.muted && source === 'header') {
      this.muted = false;
    }
    this.syncPlayback();
  }

  stop(source?: AudioSource) {
    if (source) {
      this.activeSources.delete(source);
    } else {
      this.activeSources.clear();
    }
    this.syncPlayback();
  }

  toggleHeader() {
    if (this.activeSources.has('header')) {
      this.stop('header');
    } else {
      this.muted = false;
      this.start('header');
    }
  }

  setMuted(nextMuted: boolean) {
    this.muted = nextMuted;
    this.syncPlayback();
  }

  toggleMute() {
    this.setMuted(!this.muted);
  }

  setVolume(nextVolume: number) {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(nextVolume) ? nextVolume : 0.72));
    this.volume = clamped;
    if (clamped > 0.01 && this.muted) {
      this.muted = false;
    }
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage failures
    }
    this.updateGainSmoothly();
    this.emit();
  }

  seek(seconds: number) {
    const audio = this.htmlAudio;
    if (!audio || !this.getCustomTrackById(this.trackId)) return;
    const maxDur = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : this.durationSec;
    if (maxDur <= 0) return;
    const clamped = Math.min(maxDur, Math.max(0, seconds));
    audio.currentTime = clamped;
    this.currentTimeSec = Math.floor(clamped);
    this.emit();
  }

  setTrack(trackId: string, autoStartHeader = true, markManual = true) {
    if (!this.isTrackAvailable(trackId)) return;
    if (markManual) {
      this.hasUserManualChoice = true;
    }
    const alreadySelected = this.trackId === trackId;
    if (alreadySelected && (!autoStartHeader || this.activeSources.has('header'))) {
      return;
    }
    this.trackId = trackId;
    this.stepCount = 0;
    this.audioError = '';
    if (!alreadySelected) {
      this.currentTimeSec = 0;
      this.durationSec = 0;
      this.loadedAudioUrl = '';
    }
    try {
      localStorage.setItem(TRACK_STORAGE_KEY, trackId);
    } catch {
      // Ignore storage failures
    }
    if (autoStartHeader) {
      this.activeSources.add('header');
      this.muted = false;
    }
    this.stopScheduler();
    this.syncPlayback();
  }

  nextTrack() {
    const allTrackIds: string[] = [
      ...this.customTracks.map((t) => t.id),
      ...ROMANTIC_TRACKS.map((t) => t.id),
    ];
    if (allTrackIds.length === 0) return;
    const currentIdx = allTrackIds.indexOf(this.trackId);
    const nextIdx = (currentIdx + 1) % allTrackIds.length;
    this.setTrack(allTrackIds[nextIdx], this.activeSources.has('header'), true);
  }

  setSuppressed(key: string, suppressed: boolean) {
    const hadKey = this.suppressionKeys.has(key);
    if (suppressed && !hadKey) {
      this.suppressionKeys.add(key);
      this.syncPlayback();
    } else if (!suppressed && hadKey) {
      this.suppressionKeys.delete(key);
      this.syncPlayback();
    }
  }
}

export const ambientAudio = new AmbientAudioPlayer();
