// Self-contained gentle ambient chord synthesizer for slideshow mode

const CHORD_FREQUENCIES: number[][] = [
  [261.63, 329.63, 392.0, 493.88], // Cmaj7
  [220.0, 261.63, 329.63, 392.0],  // Am7
  [174.61, 220.0, 261.63, 329.63], // Fmaj7
  [196.0, 246.94, 293.66, 392.0],  // G6
];

class AmbientAudioPlayer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private intervalId: number | null = null;
  private chordIndex = 0;

  start() {
    if (this.intervalId !== null) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.08;

    filter.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.ctx = ctx;
    this.masterGain = masterGain;
    this.chordIndex = 0;

    const playChord = () => {
      if (!this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      const chord = CHORD_FREQUENCIES[this.chordIndex % CHORD_FREQUENCIES.length];
      this.chordIndex += 1;

      chord.forEach((freq, i) => {
        if (!this.ctx) return;
        const osc = this.ctx.createOscillator();
        const noteGain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.08);

        noteGain.gain.setValueAtTime(0.0001, now + i * 0.08);
        noteGain.gain.exponentialRampToValueAtTime(0.18 / chord.length, now + i * 0.08 + 0.9);
        noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 4.4);

        osc.connect(noteGain);
        noteGain.connect(filter);
        osc.start(now + i * 0.08);
        osc.stop(now + 4.6);
      });
    };

    playChord();
    this.intervalId = window.setInterval(playChord, 4200);
  }

  stop() {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.masterGain && this.ctx) {
      try {
        this.masterGain.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + 0.25);
      } catch {
        // Ignore ramp errors on closed ctx
      }
    }
    if (this.ctx) {
      const closingCtx = this.ctx;
      this.ctx = null;
      this.masterGain = null;
      window.setTimeout(() => {
        closingCtx.close().catch(() => {});
      }, 300);
    }
  }
}

export const ambientAudio = new AmbientAudioPlayer();
