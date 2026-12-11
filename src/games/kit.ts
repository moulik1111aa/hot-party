// Helpers shared by the games: smooth motion between snapshots, touch input, a thumb joystick and the HUD.

import { TAU, clamp, type C2D } from '../render/draw.ts';
import { HEAD, SHAPES, UI, cut, ink, isDark } from '../render/theme.ts';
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
    // a flat paper ring with an ink outline, and a cut-out knob in the player's ink with a hard shadow
    c.save();
    c.globalAlpha = 0.92;
    c.beginPath();
    c.arc(this.ox, this.oy, this.radius, 0, TAU);
    c.fillStyle = 'rgba(243,238,228,.55)';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = SHAPES.ink;
    c.setLineDash([8, 7]);
    c.stroke();
    c.setLineDash([]);
    c.globalAlpha = 1;
    const kx = this.ox + this.x * this.radius, ky = this.oy + this.y * this.radius;
    c.fillStyle = SHAPES.ink;
    c.beginPath();
    c.arc(kx + 4, ky + 4, 20, 0, TAU);
    c.fill();
    c.beginPath();
    c.arc(kx, ky, 20, 0, TAU);
    c.fillStyle = ink(col);
    c.fill();
    c.lineWidth = 3.5;
    c.stroke();
    c.restore();
  }
}

/** Time bar along the top: k from 1 (full) to 0. A square flat bar with an ink rule under it. */
export function timeBar(c: C2D, w: number, k: number, col: string, y = 0): void {
  k = clamp(k, 0, 1);
  c.save();
  c.fillStyle = SHAPES.paper;
  c.fillRect(0, y, w, 7);
  c.fillStyle = k < 0.15 && Math.floor(performance.now() / 180) % 2 ? SHAPES.tomato : ink(col);
  c.fillRect(0, y, w * k, 7);
  c.fillStyle = SHAPES.ink;
  c.fillRect(0, y + 7, w, 2.5);
  if (k > 0 && k < 1) c.fillRect(w * k - 1.5, y, 3, 7);
  c.restore();
}

/** A row of score chips: everyone's colour and score, me highlighted (paper tags, ink outlines). */
export function scoreRow(c: C2D, ctx: ViewCtx, scores: Record<number, number> | Map<number, number>, y: number, w: number): void {
  const get = (id: number) => (scores instanceof Map ? scores.get(id) : scores[id]) ?? 0;
  const ps = ctx.players;
  c.save();
  const items = ps.map((p) => ({ p, label: `${p.name.slice(0, 7)} ${get(p.id)}` }));
  let size = 13, widths: number[] = [];
  for (; size >= 8; size--) {
    c.font = `700 ${size}px ${UI}`;
    widths = items.map((i) => c.measureText(i.label).width + size * 2.5);
    if (widths.reduce((a, b) => a + b, 0) + (items.length - 1) * 6 <= w - 14) break;
  }
  const total = widths.reduce((a, b) => a + b, 0) + (items.length - 1) * 6;
  let x = Math.max(6, (w - total) / 2);
  c.lineJoin = 'round';
  items.forEach((it, i) => {
    const bw = widths[i], h = size * 2, me = it.p.id === ctx.me, col = ink(it.p.color);
    const fill = me ? col : '#FFFFFF', txt = me && isDark(col) ? '#FFFFFF' : SHAPES.ink;
    if (me) {
      c.fillStyle = SHAPES.ink;
      c.beginPath();
      c.roundRect(x + 2.5, y + 2.5, bw, h, h / 2);
      c.fill();
    }
    c.beginPath();
    c.roundRect(x, y, bw, h, h / 2);
    c.fillStyle = fill;
    c.fill();
    c.lineWidth = me ? 2.5 : 1.8;
    c.strokeStyle = SHAPES.ink;
    c.stroke();
    c.beginPath();
    c.arc(x + h / 2, y + h / 2, size * 0.4, 0, TAU);
    c.fillStyle = me ? '#FFFFFF' : col;
    c.fill();
    c.lineWidth = 1.5;
    c.stroke();
    c.font = `700 ${size}px ${UI}`;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    c.fillStyle = txt;
    c.fillText(it.label, x + h * 0.88, y + h / 2 + 0.5);
    x += bw + 6;
  });
  c.restore();
}

/** A centred banner for big moments ("Lot 3", "Bloom!"): condensed capitals cut from paper, ink outline and a hard
 * shadow, so it reads on any game background. k is its age in 0..1. */
export function banner(c: C2D, w: number, h: number, s: string, k: number, col = '#fff', size = 44): void {
  if (k < 0 || k > 1) return;
  const inK = Math.min(1, k / 0.16), outK = k > 0.75 ? (k - 0.75) / 0.25 : 0;
  // arrive fast with a small overshoot, settle, then lift away
  const e = inK < 1 ? 1 + 2.2 * Math.pow(inK - 1, 3) + 1.2 * Math.pow(inK - 1, 2) : 1;
  const sc = 0.5 + 0.5 * e + outK * 0.12;
  const t = s.toUpperCase();
  size *= 1.12;
  c.font = `700 ${size}px ${HEAD}`;
  const tw = c.measureText(t).width * 1.12;
  if (tw > w * 0.88) size *= (w * 0.88) / tw;
  const plate = col.toLowerCase() === '#fff' || col.toLowerCase() === '#ffffff' ? SHAPES.sun : ink(col);
  const dark = isDark(plate);
  c.save();
  c.translate(w / 2, h / 2 - outK * 20);
  c.scale(sc, sc);
  c.globalAlpha = 1 - outK;
  c.font = `700 ${size}px ${HEAD}`;
  const bw = Math.min(w * 0.94, c.measureText(t).width + size * 0.9), bh = size * 1.25;
  // a flat colour bar wiped in from the left, outlined with a hard shadow, text in ink on top
  const wk = Math.min(1, inK * 1.4);
  c.save();
  c.translate(-bw / 2, -bh / 2);
  c.rotate(-0.025);
  c.beginPath();
  c.rect(0, 0, bw * wk, bh);
  cut(c, plate, { line: Math.max(3, size * 0.08), shadow: Math.max(4, size * 0.12) });
  c.restore();
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = dark ? SHAPES.paper : SHAPES.ink;
  c.rotate(-0.025);
  c.fillText(t, 0, size * 0.04);
  c.restore();
}

export function playerById(ctx: ViewCtx, id: number) {
  return ctx.players.find((p) => p.id === id) ?? { id, name: '?', color: '#888888' };
}
