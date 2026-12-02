/* =====================================================================
 *  Every sound is synthesized with the Web Audio API (no sound files).
 *  To add a sound, add an entry to `sounds`; the server's events name them.
 * ===================================================================== */
type ToneOpts = { type?: OscillatorType; vol?: number; to?: number | null; delay?: number };

const VOLUME = 0.35;

export class GameAudio {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private engineNodes: { osc: OscillatorNode; lfo: OscillatorNode; level: GainNode } | null = null;
  private engineMode: 'off' | 'idle' | 'move' = 'off';
  muted = false;

  private sounds: Record<string, () => void> = {
    fire: () => { this.tone(760, 0.07, { vol: 0.1, to: 380 }); this.noise(0.05, { vol: 0.08, freq: 3200 }); },
    brick: () => this.noise(0.13, { vol: 0.25, freq: 1800, to: 260 }),
    steel: () => { this.tone(1500, 0.08, { type: 'triangle', vol: 0.2, to: 950 }); this.tone(2250, 0.05, { vol: 0.05 }); },
    hit: () => this.tone(320, 0.08, { vol: 0.12, to: 200 }),
    boom: () => { this.noise(0.45, { vol: 0.5, freq: 900, to: 60 }); this.tone(130, 0.35, { type: 'sawtooth', vol: 0.16, to: 40 }); },
    baseBoom: () => { this.noise(0.9, { vol: 0.7, freq: 700, to: 40 }); this.tone(95, 0.8, { type: 'sawtooth', vol: 0.22, to: 28 }); },
    start: () => this.melody([523, 659, 784, 1047, 784, 1047], 0.1, 'square', 0.1),
    clear: () => this.melody([659, 784, 988, 1319], 0.11, 'square', 0.1),
    life: () => this.melody([784, 988, 1175, 1568], 0.07, 'square', 0.09),
    gameover: () => this.melody([392, 330, 262, 196], 0.22, 'triangle', 0.25),
    select: () => this.tone(880, 0.05, { vol: 0.07 }),
    bonus: () => this.melody([988, 1319, 988, 1319, 1760], 0.045, 'square', 0.08),
    powerup: () => this.melody([523, 659, 784, 1047, 1319, 1568], 0.045, 'square', 0.1),
    freeze: () => { this.tone(2093, 0.5, { type: 'triangle', vol: 0.12, to: 523 }); this.tone(1568, 0.35, { type: 'triangle', vol: 0.06, delay: 0.08, to: 784 }); },
    shovel: () => { this.melody([392, 523, 392, 523, 659], 0.06, 'square', 0.09); this.noise(0.12, { vol: 0.1, freq: 2400, delay: 0.3 }); },
    grenade: () => { this.noise(1.0, { vol: 0.75, freq: 1600, to: 50 }); this.tone(70, 0.9, { type: 'sawtooth', vol: 0.25, to: 25 }); },
    armor: () => { this.tone(620, 0.09, { type: 'triangle', vol: 0.2, to: 410 }); this.noise(0.04, { vol: 0.08, freq: 4000 }); },
    hiscore: () => this.melody([523, 659, 784, 659, 784, 1047, 1319], 0.09, 'square', 0.1),
    intro: () => this.melody([262, 330, 392, 523], 0.07, 'triangle', 0.15),
    join: () => this.melody([660, 880], 0.06, 'square', 0.07),
    emote: () => this.tone(1200, 0.06, { type: 'triangle', vol: 0.08, to: 1600 }),
  };

  /** Browsers only allow sound after a tap or key press, so this runs on the first one. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.out = this.ctx.createGain();
      this.out.gain.value = this.muted ? 0 : VOLUME;
      this.out.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.out) this.out.gain.value = this.muted ? 0 : VOLUME;
    return this.muted;
  }

  play(name: string) {
    if (!this.ctx || this.muted) return;
    this.sounds[name]?.();
  }

  /** Own tank's engine hum: 'off' | 'idle' | 'move'. Cheap to call every frame. */
  engine(mode: 'off' | 'idle' | 'move') {
    if (!this.ctx || !this.out || mode === this.engineMode) return;
    this.engineMode = mode;
    if (!this.engineNodes) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 340;
      const am = ctx.createGain();
      am.gain.value = 0.65;
      const lfo = ctx.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 11;
      const depth = ctx.createGain();
      depth.gain.value = 0.35;
      lfo.connect(depth).connect(am.gain);
      const level = ctx.createGain();
      level.gain.value = 0;
      osc.connect(filter).connect(am).connect(level).connect(this.out);
      osc.start();
      lfo.start();
      this.engineNodes = { osc, lfo, level };
    }
    const { osc, lfo, level } = this.engineNodes;
    const t = this.ctx.currentTime;
    level.gain.setTargetAtTime(mode === 'move' ? 0.07 : mode === 'idle' ? 0.035 : 0, t, 0.04);
    osc.frequency.setTargetAtTime(mode === 'move' ? 74 : 48, t, 0.06);
    lfo.frequency.setTargetAtTime(mode === 'move' ? 16 : 9, t, 0.06);
  }

  private tone(freq: number, dur: number, { type = 'square', vol = 0.2, to = null, delay = 0 }: ToneOpts = {}) {
    const ctx = this.ctx!, t = ctx.currentTime + delay;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(this.out!);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private noise(dur: number, { vol = 0.3, freq = 1200, to = null as number | null, delay = 0 } = {}) {
    const ctx = this.ctx!, t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(freq, t);
    if (to) filter.frequency.exponentialRampToValueAtTime(to, t + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(gain).connect(this.out!);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  private melody(freqs: number[], step: number, type: OscillatorType, vol: number) {
    freqs.forEach((f, i) => this.tone(f, step * 1.1, { type, vol, delay: i * step }));
  }
}

export const audio = new GameAudio();
