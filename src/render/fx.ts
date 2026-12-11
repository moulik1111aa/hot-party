// Effects layer shared by every game: particle bursts, ring shockwaves, floating score text,
// screen shake, flashes and short slow motion. Games add effects; the shell draws and ages them.

import { TAU, easeOut, glow, rgba, text, type C2D } from './draw.ts';

interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; r: number; col: string; g: number; spark: boolean }
interface Ring { x: number; y: number; r0: number; r1: number; life: number; max: number; col: string; w: number }
interface Float { s: string; x: number; y: number; life: number; max: number; col: string; size: number }
interface Flight { x0: number; y0: number; x1: number; y1: number; life: number; max: number; col: string; done?: () => void }

export class Fx {
  private ps: Particle[] = [];
  private rings: Ring[] = [];
  private floats: Float[] = [];
  private flights: Flight[] = [];
  private shakeAmt = 0;
  private flashCol = '#fff';
  private flashA = 0;
  private slowUntil = 0;
  private slowK = 1;
  private clock = 0;
  /** Fewer particles and no shake when the person prefers reduced motion. */
  reduced = false;

  burst(x: number, y: number, col: string, n = 18, speed = 220, o: { gravity?: number; size?: number; spark?: boolean } = {}): void {
    if (this.reduced) n = Math.ceil(n / 3);
    for (let i = 0; i < n && this.ps.length < 700; i++) {
      const a = Math.random() * TAU, v = speed * (0.35 + Math.random() * 0.75), life = 0.45 + Math.random() * 0.5;
      this.ps.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, r: (o.size ?? 3) * (0.6 + Math.random() * 0.8), col: i % 4 === 0 ? '#ffffff' : col, g: o.gravity ?? 260, spark: o.spark ?? true });
    }
  }
  /** Confetti from the top for wins. */
  confetti(w: number, n = 80, cols = ['#FF4D6D', '#FFD23F', '#3DDC97', '#4CC9F0', '#9B5DE5']): void {
    if (this.reduced) n = Math.ceil(n / 4);
    for (let i = 0; i < n && this.ps.length < 700; i++) {
      const life = 1.6 + Math.random() * 1.2;
      this.ps.push({ x: Math.random() * w, y: -10 - Math.random() * 60, vx: (Math.random() - 0.5) * 80, vy: 60 + Math.random() * 120, life, max: life, r: 3 + Math.random() * 3, col: cols[i % cols.length], g: 90, spark: false });
    }
  }
  ringAt(x: number, y: number, col: string, r1 = 70, o: { r0?: number; life?: number; width?: number } = {}): void {
    this.rings.push({ x, y, r0: o.r0 ?? 6, r1, life: o.life ?? 0.5, max: o.life ?? 0.5, col, w: o.width ?? 5 });
  }
  float(s: string, x: number, y: number, col = '#fff', size = 22): void {
    this.floats.push({ s, x, y, life: 1.1, max: 1.1, col, size });
  }
  /** A coin that flies from one point to another (score into a counter). */
  fly(x0: number, y0: number, x1: number, y1: number, col: string, done?: () => void): void {
    this.flights.push({ x0, y0, x1, y1, life: 0.6, max: 0.6, col, done });
  }
  shake(amount: number): void {
    if (!this.reduced) this.shakeAmt = Math.max(this.shakeAmt, amount);
  }
  flash(col = '#ffffff', a = 0.5): void {
    this.flashCol = col;
    this.flashA = Math.max(this.flashA, this.reduced ? a * 0.4 : a);
  }
  /** Slow the game's drawing time for a moment (0.3 = 30% speed). */
  slowmo(k = 0.3, ms = 450): void {
    if (this.reduced) return;
    this.slowK = k;
    this.slowUntil = this.clock + ms / 1000;
  }
  /** Scale for the game's own animation time this frame. */
  timeScale(): number {
    return this.clock < this.slowUntil ? this.slowK : 1;
  }

  update(dt: number): void {
    this.clock += dt;
    for (const p of this.ps) {
      p.life -= dt;
      p.vy += p.g * dt;
      p.vx *= Math.exp(-1.6 * dt);
      p.vy *= Math.exp(-0.6 * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.ps = this.ps.filter((p) => p.life > 0);
    for (const r of this.rings) r.life -= dt;
    this.rings = this.rings.filter((r) => r.life > 0);
    for (const f of this.floats) f.life -= dt;
    this.floats = this.floats.filter((f) => f.life > 0);
    for (const f of this.flights) {
      f.life -= dt;
      if (f.life <= 0) f.done?.();
    }
    this.flights = this.flights.filter((f) => f.life > 0);
    this.shakeAmt *= Math.exp(-9 * dt);
    if (this.shakeAmt < 0.3) this.shakeAmt = 0;
    this.flashA *= Math.exp(-7 * dt);
  }

  /** Offset to translate the game layer by, for screen shake. */
  offset(): [number, number] {
    if (!this.shakeAmt) return [0, 0];
    return [(Math.random() - 0.5) * 2 * this.shakeAmt, (Math.random() - 0.5) * 2 * this.shakeAmt];
  }

  draw(c: C2D, w: number, h: number): void {
    c.save();
    for (const r of this.rings) {
      const k = 1 - r.life / r.max, e = easeOut(k);
      c.globalAlpha = 1 - k;
      c.strokeStyle = r.col;
      c.lineWidth = r.w * (1 - k) + 0.5;
      c.beginPath();
      c.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * e, 0, TAU);
      c.stroke();
    }
    c.globalCompositeOperation = 'lighter';
    for (const p of this.ps) {
      const k = p.life / p.max;
      c.globalAlpha = Math.min(1, k * 1.5);
      c.fillStyle = p.col;
      if (p.spark) {
        c.beginPath();
        c.arc(p.x, p.y, p.r * (0.4 + 0.6 * k), 0, TAU);
        c.fill();
      } else {
        c.save();
        c.translate(p.x, p.y);
        c.rotate(p.life * 6);
        c.fillRect(-p.r, -p.r * 0.5, p.r * 2, p.r);
        c.restore();
      }
    }
    c.globalCompositeOperation = 'source-over';
    for (const f of this.flights) {
      const k = easeOut(1 - f.life / f.max), x = f.x0 + (f.x1 - f.x0) * k, y = f.y0 + (f.y1 - f.y0) * k - Math.sin(k * Math.PI) * 60;
      c.globalAlpha = 1;
      glow(c, x, y, 18, f.col, 0.8);
      c.fillStyle = '#fff';
      c.beginPath();
      c.arc(x, y, 4, 0, TAU);
      c.fill();
    }
    for (const f of this.floats) {
      const k = 1 - f.life / f.max;
      const pop = k < 0.15 ? 0.6 + (k / 0.15) * 0.5 : 1.1 - Math.min(0.1, (k - 0.15) * 0.4);
      text(c, f.s, f.x, f.y - easeOut(k) * 46, f.size * pop, f.col, { weight: 700, shadow: true, alpha: k > 0.7 ? (1 - k) / 0.3 : 1 });
    }
    c.restore();
    if (this.flashA > 0.01) {
      c.save();
      c.fillStyle = rgba(this.flashCol, this.flashA);
      c.fillRect(0, 0, w, h);
      c.restore();
    }
  }

  clear(): void {
    this.ps = [];
    this.rings = [];
    this.floats = [];
    this.flights = [];
    this.shakeAmt = 0;
    this.flashA = 0;
  }
}
