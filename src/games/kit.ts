// Helpers shared by the games: smooth motion between snapshots, touch input, a thumb joystick and the HUD.

import { FONT, TAU, clamp, glow, rgba, rr, text, type C2D } from '../render/draw.ts';
import type { ViewCtx } from './api.ts';

/** How far behind the host clock screens draw, so there is always a later snapshot to blend toward. */
export const DELAY = 110;

/** Keeps recent snapshots and blends between them at a render time. */
export class Interp<S> {
  private buf: { at: number; s: S }[] = [];
  push(s: S, at: number): void {
    if (this.buf.length && at <= this.buf[this.buf.length - 1].at) return;
    this.buf.push({ at, s });
    if (this.buf.length > 12) this.buf.shift();
  }
  latest(): S | null {
    return this.buf.length ? this.buf[this.buf.length - 1].s : null;
  }
  /** The two snapshots around time t and how far between them (0..1, can go a little past 1 to extrapolate). */
  at(t: number): { a: S; b: S; k: number } | null {
    const b = this.buf;
    if (!b.length) return null;
    if (t <= b[0].at) return { a: b[0].s, b: b[0].s, k: 0 };
    for (let i = b.length - 1; i > 0; i--) {
      if (b[i - 1].at <= t) {
        const span = b[i].at - b[i - 1].at;
        if (t > b[i].at) {
          // past the newest: extrapolate a little, then hold
          const prev = b[i - 1], last = b[i];
          return { a: prev.s, b: last.s, k: Math.min(1.5, 1 + (t - last.at) / Math.max(1, last.at - prev.at)) };
        }
        return { a: b[i - 1].s, b: b[i].s, k: span > 0 ? (t - b[i - 1].at) / span : 1 };
      }
    }
    return { a: b[0].s, b: b[0].s, k: 0 };
  }
  clear(): void {
    this.buf = [];
  }
}

/** Blend two lists of things with ids, by id. */
export function lerpById<T extends { id: number }>(a: T[], b: T[], k: number, keys: (keyof T)[]): T[] {
  const prev = new Map(a.map((e) => [e.id, e]));
  return b.map((e) => {
    const p = prev.get(e.id);
    if (!p) return e;
    const o = { ...e };
    for (const key of keys) {
      const va = p[key] as unknown as number, vb = e[key] as unknown as number;
      if (typeof va === 'number' && typeof vb === 'number') (o as any)[key] = va + (vb - va) * k;
    }
    return o;
  });
}

export interface Pointer {
  down?(x: number, y: number, id: number): void;
  move?(x: number, y: number, id: number): void;
  up?(x: number, y: number, id: number): void;
}

/** Touch and mouse on the game canvas, in CSS pixels. Returns a function that removes the listeners. */
export function pointer(el: HTMLElement, p: Pointer): () => void {
  const pos = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const active = new Set<number>();
  const down = (e: PointerEvent) => {
    e.preventDefault();
    active.add(e.pointerId);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* fine */
    }
    const [x, y] = pos(e);
    p.down?.(x, y, e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!active.has(e.pointerId)) return;
    const [x, y] = pos(e);
    p.move?.(x, y, e.pointerId);
  };
  const up = (e: PointerEvent) => {
    if (!active.delete(e.pointerId)) return;
    const [x, y] = pos(e);
    p.up?.(x, y, e.pointerId);
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
  };
}

/** A thumb stick that appears where you touch. Sends {mx, my} (each -1..1) to the host, at most 20 times a second. */
export class Stick {
  x = 0;
  y = 0;
  ox = 0;
  oy = 0;
  on = false;
  private id = -1;
  private lastSent = 0;
  private sentX = 0;
  private sentY = 0;
  private off: () => void = () => {};
  /** skip: touches that start where it returns true (a button) do not move the stick. */
  constructor(private ctx: ViewCtx, private radius = 56, private skip: (x: number, y: number) => boolean = () => false) {}

  attach(el: HTMLElement): void {
    this.off = pointer(el, {
      down: (x, y, id) => {
        if (this.on || this.skip(x, y)) return;
        this.on = true;
        this.id = id;
        this.ox = x;
        this.oy = y;
        this.set(0, 0);
      },
      move: (x, y, id) => {
        if (id !== this.id) return;
        let dx = (x - this.ox) / this.radius, dy = (y - this.oy) / this.radius;
        const l = Math.hypot(dx, dy);
        if (l > 1) {
          // the stick follows the thumb so it never gets stuck at the edge
          this.ox += (dx / l) * (l - 1) * this.radius;
          this.oy += (dy / l) * (l - 1) * this.radius;
          dx /= l;
          dy /= l;
        }
        this.set(dx, dy);
      },
      up: (_x, _y, id) => {
        if (id !== this.id) return;
        this.on = false;
        this.set(0, 0, true);
      },
    });
  }
  detach(): void {
    this.off();
  }
  private set(x: number, y: number, force = false): void {
    this.x = x;
    this.y = y;
    const now = performance.now();
    const qx = Math.round(x * 50) / 50, qy = Math.round(y * 50) / 50;
    if (!force && (now - this.lastSent < 50 || (qx === this.sentX && qy === this.sentY))) return;
    this.lastSent = now;
    this.sentX = qx;
    this.sentY = qy;
    this.ctx.send({ mx: qx, my: qy });
  }
  /** Re-send the latest direction (call each frame so a throttled change is not lost). */
  flush(): void {
    const qx = Math.round(this.x * 50) / 50, qy = Math.round(this.y * 50) / 50;
    if ((qx !== this.sentX || qy !== this.sentY) && performance.now() - this.lastSent >= 50) this.set(this.x, this.y, true);
  }
  draw(c: C2D, col: string): void {
    if (!this.on) return;
    c.save();
    c.globalAlpha = 0.9;
    c.fillStyle = 'rgba(255,255,255,.08)';
    c.strokeStyle = 'rgba(255,255,255,.25)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(this.ox, this.oy, this.radius, 0, TAU);
    c.fill();
    c.stroke();
    glow(c, this.ox + this.x * this.radius, this.oy + this.y * this.radius, 40, col, 0.5);
    c.fillStyle = rgba('#ffffff', 0.85);
    c.beginPath();
    c.arc(this.ox + this.x * this.radius, this.oy + this.y * this.radius, 20, 0, TAU);
    c.fill();
    c.restore();
  }
}

/** Time bar along the top: k from 1 (full) to 0. */
export function timeBar(c: C2D, w: number, k: number, col: string, y = 0): void {
  k = clamp(k, 0, 1);
  c.save();
  c.fillStyle = 'rgba(0,0,0,.3)';
  c.fillRect(0, y, w, 5);
  const g = c.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, col);
  g.addColorStop(1, '#ffffff');
  c.fillStyle = k < 0.15 && Math.floor(performance.now() / 180) % 2 ? '#FF4D6D' : g;
  c.fillRect(0, y, w * k, 5);
  c.restore();
}

/** A row of score chips: everyone's colour and score, me highlighted. */
export function scoreRow(c: C2D, ctx: ViewCtx, scores: Record<number, number> | Map<number, number>, y: number, w: number): void {
  const get = (id: number) => (scores instanceof Map ? scores.get(id) : scores[id]) ?? 0;
  const ps = ctx.players;
  c.save();
  const items = ps.map((p) => ({ p, label: `${p.name.slice(0, 7)} ${get(p.id)}` }));
  let size = 13, widths: number[] = [];
  for (; size >= 8; size--) {
    c.font = `600 ${size}px ${FONT}`;
    widths = items.map((i) => c.measureText(i.label).width + size * 2.4);
    if (widths.reduce((a, b) => a + b, 0) + (items.length - 1) * 5 <= w - 12) break;
  }
  const total = widths.reduce((a, b) => a + b, 0) + (items.length - 1) * 5;
  let x = Math.max(6, (w - total) / 2);
  items.forEach((it, i) => {
    const bw = widths[i], h = size * 2;
    rr(c, x, y, bw, h, h / 2);
    c.fillStyle = it.p.id === ctx.me ? rgba(it.p.color, 0.45) : 'rgba(10,6,30,.55)';
    c.fill();
    if (it.p.id === ctx.me) {
      c.strokeStyle = it.p.color;
      c.lineWidth = 1.5;
      c.stroke();
    }
    c.fillStyle = it.p.color;
    c.beginPath();
    c.arc(x + h / 2, y + h / 2, size * 0.38, 0, TAU);
    c.fill();
    text(c, it.label, x + h * 0.85, y + h / 2 + 0.5, size, '#fff', { align: 'left' });
    x += bw + 5;
  });
  c.restore();
}

/** A centred banner for big moments ("Lot 3", "Bloom!"). k is its age in 0..1. */
export function banner(c: C2D, w: number, h: number, s: string, k: number, col = '#fff', size = 44): void {
  if (k < 0 || k > 1) return;
  const inK = Math.min(1, k / 0.18), outK = k > 0.75 ? (k - 0.75) / 0.25 : 0;
  const sc = 0.6 + 0.4 * (1 - Math.pow(1 - inK, 3)) + outK * 0.15;
  // shrink a long line so it fits the screen at its largest
  c.font = `700 ${size}px Fredoka, sans-serif`;
  const tw = c.measureText(s).width * 1.15;
  if (tw > w * 0.88) size *= (w * 0.88) / tw;
  c.save();
  c.translate(w / 2, h / 2);
  c.scale(sc, sc);
  text(c, s, 0, 0, size, col, { weight: 700, shadow: true, alpha: 1 - outK });
  c.restore();
}

export function playerById(ctx: ViewCtx, id: number) {
  return ctx.players.find((p) => p.id === id) ?? { id, name: '?', color: '#888888' };
}
