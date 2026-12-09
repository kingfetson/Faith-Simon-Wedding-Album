// Romantic Web Audio wedding soundtrack synthesizer with multi-track support,
// volume/mute controls, and source-aware coordination across header & slideshow modes.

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
  trackId: RomanticTrackId;
  suppressed: boolean;
}

function loadSavedTrackId(): RomanticTrackId {
  try {
    const saved = localStorage.getItem(TRACK_STORAGE_KEY);
    if (
      saved === 'golden_aisle' ||
      saved === 'candlelight_waltz' ||
      saved === 'moonlit_vows'
    ) {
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
  return 0.65;
}

class AmbientAudioPlayer {
  private ctx: AudioContext | null = null;
  private filter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private stepTimerId: number | null = null;
  private stepCount = 0;

  private activeSources = new Set<AudioSource>();
  private suppressionKeys = new Set<string>();
  private muted = false;
  private volume = loadSavedVolume();
  private trackId: RomanticTrackId = loadSavedTrackId();

  private listeners = new Set<() => void>();
  private cachedSnapshot: AmbientAudioState;

  constructor() {
    this.cachedSnapshot = this.buildSnapshot();
  }

  private buildSnapshot(): AmbientAudioState {
    return {
      playing: this.activeSources.size > 0 && !this.muted && this.suppressionKeys.size === 0,
      headerPlaying: this.activeSources.has('header'),
      muted: this.muted,
      volume: this.volume,
      trackId: this.trackId,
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
    return ROMANTIC_TRACKS.find((t) => t.id === this.trackId) || ROMANTIC_TRACKS[0];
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
    if (this.muted || this.activeSources.size === 0 || this.suppressionKeys.size > 0) {
      return 0.0001;
    }
    // Warm perceptual curve capping at 0.16 so background music never clips
    return Math.max(0.0001, Math.pow(this.volume, 1.35) * 0.16);
  }

  private updateGainSmoothly() {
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
      this.activeSources.size > 0 && !this.muted && this.suppressionKeys.size === 0;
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
    const clamped = Math.min(1, Math.max(0, Number.isFinite(nextVolume) ? nextVolume : 0.65));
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

  setTrack(trackId: RomanticTrackId, autoStartHeader = true) {
    if (this.trackId === trackId && this.activeSources.has('header')) return;
    this.trackId = trackId;
    this.stepCount = 0;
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
    const currentIdx = ROMANTIC_TRACKS.findIndex((t) => t.id === this.trackId);
    const nextIdx = (currentIdx + 1) % ROMANTIC_TRACKS.length;
    this.setTrack(ROMANTIC_TRACKS[nextIdx].id, this.activeSources.has('header'));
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
