// The living background behind the menus: a slow colour wash, drifting glows, twinkling stars and a
// few floating Hotties. Also the liquid wipe that sweeps between big moments.

import { Fx } from '../render/fx.ts';
import { TAU, bg, blob, easeInOut, glow, hash, stars, vignette } from '../render/draw.ts';

const HUES = ['#FF4D6D', '#FF9F1C', '#FFD23F', '#3DDC97', '#4CC9F0', '#9B5DE5', '#F15BB5', '#00F5D4'];

export class Backdrop {
  private c: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private t = 0;
  private last = 0;
  private raf = 0;
  /** The colour the wash leans toward (a game's accent, or hot pink). */
  accent = '#FF4D6D';
  private shown = '#FF4D6D';
  hotties = true;
  /** Confetti and bursts over the menus. */
  readonly fx = new Fx();
  paused = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.c = canvas.getContext('2d')!;
    addEventListener('resize', () => this.size());
    this.size();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - (this.last || now)) / 1000);
      this.last = now;
      if (this.paused) return;
      this.t += dt;
      this.draw(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private size(): void {
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.w = innerWidth;
    this.h = innerHeight;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  private draw(dt: number): void {
    const { c, w, h, t } = this;
    this.shown = this.accent;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    bg(c, w, h, '#3a1670', '#1d0b3d', '#0c0420');
    // three big slow glows, one in the accent colour
    const cols = [this.shown, '#9B5DE5', '#4CC9F0'];
    for (let i = 0; i < 3; i++) {
      const x = w * (0.5 + 0.42 * Math.sin(t * 0.13 + i * 2.1)), y = h * (0.45 + 0.4 * Math.cos(t * 0.11 + i * 1.7));
      glow(c, x, y, Math.max(w, h) * (0.55 + 0.08 * Math.sin(t * 0.4 + i)), cols[i], 0.32);
    }
    stars(c, w, h, 60, t, 11);
    if (this.hotties) {
      for (let i = 0; i < 6; i++) {
        const sp = 0.03 + hash(i) * 0.03, r = 12 + hash(i + 9) * 16;
        const y = h + 60 - (((t * sp + hash(i + 3)) % 1) * (h + 140));
        const x = w * (0.08 + 0.84 * hash(i + 5)) + Math.sin(t * 0.7 + i) * 18;
        blob(c, x, y, r, HUES[i % HUES.length], t + i, { alpha: 0.5, shadow: false, seed: i, mouth: i % 3 ? 'smile' : 'o' });
      }
    }
    vignette(c, w, h, 0.5);
    this.fx.update(dt);
    this.fx.draw(c, w, h);
  }
}

/** A liquid wipe: a wobbly colour edge sweeps up over the screen, mid() runs while it is covered, then it leaves. */
export function wipe(col: string, mid: () => void, reduced = false): Promise<void> {
  return new Promise((done) => {
    if (reduced) {
      mid();
      return done();
    }
    let cv = document.getElementById('wipe') as HTMLCanvasElement | null;
    if (!cv) {
      cv = document.createElement('canvas');
      cv.id = 'wipe';
      document.body.appendChild(cv);
    }
    const dpr = Math.min(2, devicePixelRatio || 1), w = innerWidth, h = innerHeight;
    cv.width = w * dpr;
    cv.height = h * dpr;
    const c = cv.getContext('2d')!;
    const t0 = performance.now(), IN = 380, HOLD = 90, OUT = 420;
    let midDone = false;
    const edge = (k: number, phase: number, from: 'bottom' | 'top') => {
      c.beginPath();
      const y0 = from === 'bottom' ? h * (1 - k) : h * k;
      c.moveTo(0, from === 'bottom' ? h : 0);
      for (let x = 0; x <= w + 10; x += 10) {
        const wob = Math.sin(x * 0.018 + phase * 9) * 26 * Math.sin(Math.PI * k) + Math.sin(x * 0.041 - phase * 13) * 12 * Math.sin(Math.PI * k);
        c.lineTo(x, y0 + (from === 'bottom' ? -wob - 40 * Math.sin(Math.PI * k) : wob + 40 * Math.sin(Math.PI * k)));
      }
      c.lineTo(w, from === 'bottom' ? h : 0);
      c.closePath();
    };
    const step = () => {
      const e = performance.now() - t0;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, w, h);
      const g = c.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, col);
      g.addColorStop(1, '#1d0b3d');
      c.fillStyle = g;
      if (e < IN) {
        edge(easeInOut(e / IN) * 1.15, e / 1000, 'bottom');
        c.fill();
      } else if (e < IN + HOLD) {
        c.fillRect(0, 0, w, h);
        if (!midDone) {
          midDone = true;
          mid();
        }
      } else if (e < IN + HOLD + OUT) {
        if (!midDone) {
          midDone = true;
          mid();
        }
        const k = easeInOut((e - IN - HOLD) / OUT);
        c.save();
        c.translate(0, 0);
        edge(1.15 - k * 1.15, e / 1000, 'bottom');
        c.fill();
        c.restore();
        // little bubbles riding the edge
        for (let i = 0; i < 9; i++) {
          const x = w * hash(i + 31), y = h * (1 - k) * (1 - hash(i) * 0.15);
          c.fillStyle = 'rgba(255,255,255,.25)';
          c.beginPath();
          c.arc(x, y - 20 - 30 * hash(i + 7), 4 + 6 * hash(i + 2), 0, TAU);
          c.fill();
        }
      } else {
        c.clearRect(0, 0, w, h);
        cv!.remove();
        return done();
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
