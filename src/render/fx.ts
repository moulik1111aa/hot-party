// Effects layer shared by every game: particle bursts, ring shockwaves, floating score text,
// screen shake, flashes and short slow motion. Games add effects; the shell draws and ages them.
// Drawn as flat cut paper (Shapes look): outlined bits of card, ink-edged rings, stamped capitals. No glow.

import { TAU, easeOut, rgba, type C2D } from './draw.ts';
import { HEAD, SHAPES, ink } from './theme.ts';

interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; r: number; col: string; g: number; spark: boolean; form: number; spin: number }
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
      this.ps.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, r: (o.size ?? 3) * (0.7 + Math.random() * 0.8), col: i % 4 === 0 ? SHAPES.paper : ink(col), g: o.gravity ?? 260, spark: o.spark ?? true, form: i % 3, spin: (Math.random() - 0.5) * 12 });
    }
  }
  /** Confetti from the top for wins. */
  confetti(w: number, n = 80, cols = [SHAPES.tomato, SHAPES.sun, SHAPES.mint, SHAPES.cobalt, SHAPES.pink]): void {
    if (this.reduced) n = Math.ceil(n / 4);
    for (let i = 0; i < n && this.ps.length < 700; i++) {
      const life = 1.6 + Math.random() * 1.2;
      this.ps.push({ x: Math.random() * w, y: -10 - Math.random() * 60, vx: (Math.random() - 0.5) * 80, vy: 60 + Math.random() * 120, life, max: life, r: 4 + Math.random() * 4, col: ink(cols[i % cols.length]), g: 90, spark: false, form: i % 4, spin: (Math.random() - 0.5) * 8 });
    }
  }
  ringAt(x: number, y: number, col: string, r1 = 70, o: { r0?: number; life?: number; width?: number } = {}): void {
    this.rings.push({ x, y, r0: o.r0 ?? 6, r1, life: o.life ?? 0.5, max: o.life ?? 0.5, col: ink(col), w: o.width ?? 5 });
  }
  float(s: string, x: number, y: number, col = '#fff', size = 22): void {
    this.floats.push({ s, x, y, life: 1.1, max: 1.1, col: col.toLowerCase() === '#fff' || col.toLowerCase() === '#ffffff' ? SHAPES.paper : ink(col), size });
  }
  /** A coin that flies from one point to another (score into a counter). */
  fly(x0: number, y0: number, x1: number, y1: number, col: string, done?: () => void): void {
    this.flights.push({ x0, y0, x1, y1, life: 0.6, max: 0.6, col: ink(col), done });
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
    c.lineJoin = 'round';
    for (const r of this.rings) {
      // an ink ring with the colour ring on top, thinning as it grows
      const k = 1 - r.life / r.max, e = easeOut(k), rad = r.r0 + (r.r1 - r.r0) * e, lw = r.w * (1 - k) + 1;
      c.globalAlpha = Math.min(1, (1 - k) * 2);
      c.beginPath();
      c.arc(r.x, r.y, rad, 0, TAU);
      c.strokeStyle = SHAPES.ink;
      c.lineWidth = lw + 3;
      c.stroke();
      c.strokeStyle = r.col;
      c.lineWidth = lw;
      c.stroke();
    }
    c.strokeStyle = SHAPES.ink;
    for (const p of this.ps) {
      const k = p.life / p.max;
      c.globalAlpha = Math.min(1, k * 2.5);
      const r = p.spark ? p.r * (0.5 + 0.5 * k) : p.r;
      c.save();
      c.translate(p.x, p.y);
      c.rotate(p.spin * (p.max - p.life));
      c.beginPath();
      if (p.form === 0 || r < 2) c.arc(0, 0, r, 0, TAU);
      else if (p.form === 1) {
        c.moveTo(0, -r * 1.1);
        c.lineTo(r, r * 0.8);
        c.lineTo(-r, r * 0.8);
        c.closePath();
      } else if (p.form === 2) c.rect(-r, -r * 0.5, r * 2, r);
      else c.arc(0, 0, r, 0, Math.PI);
      c.fillStyle = p.col;
      c.fill();
      if (r >= 2) {
        c.lineWidth = Math.min(2, r * 0.4);
        c.stroke();
      }
      c.restore();
    }
    c.globalAlpha = 1;
    for (const f of this.flights) {
      const k = easeOut(1 - f.life / f.max), x = f.x0 + (f.x1 - f.x0) * k, y = f.y0 + (f.y1 - f.y0) * k - Math.sin(k * Math.PI) * 60;
      c.fillStyle = SHAPES.ink;
      c.beginPath();
      c.arc(x + 2.5, y + 2.5, 8, 0, TAU);
      c.fill();
      c.beginPath();
      c.arc(x, y, 8, 0, TAU);
      c.fillStyle = f.col;
      c.fill();
      c.lineWidth = 2.5;
      c.stroke();
    }
    for (const f of this.floats) {
      const k = 1 - f.life / f.max;
      const pop = k < 0.15 ? 0.6 + (k / 0.15) * 0.5 : 1.1 - Math.min(0.1, (k - 0.15) * 0.4);
      const size = f.size * pop * 1.1, y = f.y - easeOut(k) * 46;
      c.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1;
      c.font = `700 ${size}px ${HEAD}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const s = f.s.toUpperCase(), off = Math.max(2, size * 0.09);
      c.lineWidth = Math.max(3, size * 0.16);
      c.strokeStyle = SHAPES.ink;
      c.fillStyle = SHAPES.ink;
      c.strokeText(s, f.x + off, y + off);
      c.fillText(s, f.x + off, y + off);
      c.strokeText(s, f.x, y);
      c.fillStyle = f.col;
      c.fillText(s, f.x, y);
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
