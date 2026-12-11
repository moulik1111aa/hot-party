// Every sound is made on the fly with Web Audio: no audio files, so nothing to license or download.

export interface Voice {
  set(freq: number, vol?: number): void;
  stop(): void;
}

export class Sound {
  private ac: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = false;

  /** Browsers only allow sound after a tap: call this from the first tap. */
  unlock(): void {
    if (typeof AudioContext === 'undefined' && typeof (globalThis as any).webkitAudioContext === 'undefined') return;
    if (!this.ac) {
      const AC: typeof AudioContext = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
      this.ac = new AC();
      this.master = this.ac.createGain();
      this.master.gain.value = 0.55;
      const comp = this.ac.createDynamicsCompressor();
      this.master.connect(comp).connect(this.ac.destination);
    }
    if (this.ac.state === 'suspended') void this.ac.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master && this.ac) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ac.currentTime, 0.02);
  }

  /** Seconds on the audio clock, for scheduling beats exactly. */
  now(): number {
    return this.ac?.currentTime ?? 0;
  }

  tone(freq: number, dur = 0.12, o: { type?: OscillatorType; vol?: number; to?: number; at?: number; attack?: number } = {}): void {
    const ac = this.ac;
    if (!ac || !this.master || this.muted) return;
    const t0 = o.at ?? ac.currentTime, osc = ac.createOscillator(), g = ac.createGain();
    osc.type = o.type ?? 'triangle';
    osc.frequency.setValueAtTime(freq, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
    const v = o.vol ?? 0.3, a = o.attack ?? 0.005;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  noise(dur = 0.2, o: { vol?: number; freq?: number; q?: number; at?: number; to?: number } = {}): void {
    const ac = this.ac;
    if (!ac || !this.master || this.muted) return;
    const t0 = o.at ?? ac.currentTime, len = Math.ceil(ac.sampleRate * dur), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    src.buffer = buf;
    f.type = 'bandpass';
    f.frequency.setValueAtTime(o.freq ?? 1200, t0);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
    f.Q.value = o.q ?? 0.8;
    g.gain.setValueAtTime(o.vol ?? 0.3, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t0);
  }

  // A small, consistent palette of game sounds.
  tap(): void { this.tone(660, 0.06, { type: 'sine', vol: 0.18, to: 880 }); }
  pop(pitch = 1): void { this.tone(520 * pitch, 0.1, { type: 'sine', vol: 0.3, to: 980 * pitch }); }
  coin(): void {
    this.tone(988, 0.08, { type: 'square', vol: 0.12 });
    this.tone(1319, 0.22, { type: 'square', vol: 0.12, at: this.now() + 0.07 });
  }
  hit(): void {
    this.noise(0.18, { vol: 0.45, freq: 500, to: 120 });
    this.tone(160, 0.18, { type: 'sine', vol: 0.4, to: 60 });
  }
  bounce(pitch = 1): void { this.tone(300 * pitch, 0.08, { type: 'triangle', vol: 0.25, to: 520 * pitch }); }
  whoosh(): void { this.noise(0.3, { vol: 0.25, freq: 400, to: 2400, q: 1.5 }); }
  tick(): void { this.tone(1500, 0.03, { type: 'square', vol: 0.08 }); }
  beat(at?: number, accent = false): void {
    this.tone(accent ? 110 : 90, 0.14, { type: 'sine', vol: 0.55, to: 45, at });
    this.noise(0.05, { vol: accent ? 0.2 : 0.12, freq: 4000, at });
  }
  bad(): void { this.tone(220, 0.25, { type: 'sawtooth', vol: 0.15, to: 110 }); }
  win(): void {
    const t = this.now();
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.25, { type: 'triangle', vol: 0.22, at: t + i * 0.09 }));
  }
  lose(): void {
    const t = this.now();
    [392, 330, 262].forEach((f, i) => this.tone(f, 0.28, { type: 'triangle', vol: 0.2, at: t + i * 0.12 }));
  }
  countdown(last = false): void { this.tone(last ? 880 : 440, last ? 0.35 : 0.12, { type: 'triangle', vol: 0.25 }); }

  /** A held note (Chord Hunt): slide its pitch, stop it at the end. */
  voice(freq: number): Voice {
    const ac = this.ac;
    if (!ac || !this.master) return { set() {}, stop() {} };
    const o1 = ac.createOscillator(), o2 = ac.createOscillator(), g = ac.createGain(), lp = ac.createBiquadFilter();
    o1.type = 'sawtooth';
    o2.type = 'triangle';
    o2.detune.value = 7;
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    o1.frequency.value = freq;
    o2.frequency.value = freq;
    g.gain.value = 0.0001;
    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g).connect(this.master);
    o1.start();
    o2.start();
    g.gain.setTargetAtTime(0.12, ac.currentTime, 0.05);
    let stopped = false;
    return {
      set: (f, vol) => {
        if (stopped) return;
        o1.frequency.setTargetAtTime(f, ac.currentTime, 0.03);
        o2.frequency.setTargetAtTime(f, ac.currentTime, 0.03);
        if (vol !== undefined) g.gain.setTargetAtTime(this.muted ? 0.0001 : Math.max(0.0001, vol), ac.currentTime, 0.05);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        g.gain.setTargetAtTime(0.0001, ac.currentTime, 0.08);
        o1.stop(ac.currentTime + 0.5);
        o2.stop(ac.currentTime + 0.5);
      },
    };
  }

  /** A little buzz on phones that support it. */
  buzz(ms = 20): void {
    try {
      (navigator as any).vibrate?.(ms);
    } catch {
      /* not supported */
    }
  }
}
