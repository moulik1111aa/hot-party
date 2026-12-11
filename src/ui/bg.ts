// The living backdrop behind the menus, in the screen's theme:
//  shapes:    flat Bauhaus paper with slow drifting, morphing cut shapes (outlined, hard shadows)
//  print:     riso cream with grain and a few overprinted halftone shapes
//  precision: plain white with a quiet 1 px grid
// Also the colour-bar wipe that sweeps between big moments.

import { Fx } from '../render/fx.ts';
import { TAU, easeInOut, hash } from '../render/draw.ts';
import { PREC, PRINT, SHAPES, cut, flat, halftone, paper } from '../render/theme.ts';

export type Look = 'shapes' | 'print' | 'precision';

const ACC = [SHAPES.cobalt, SHAPES.tomato, SHAPES.sun, SHAPES.mint, SHAPES.pink];

/** A shape that morphs: kind is fractional and blends between circle, half-circle, bar, triangle and quarter. */
function shapePath(c: CanvasRenderingContext2D, kind: number, r: number): void {
  const N = 48, a = Math.floor(kind) % 5, b = (a + 1) % 5, k = easeInOut(Math.min(1, Math.max(0, (kind - Math.floor(kind) - 0.7) / 0.3)));
  c.beginPath();
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const [ax, ay] = form(a, t, r), [bx, by] = form(b, t, r);
    const x = ax + (bx - ax) * k, y = ay + (by - ay) * k;
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  }
  c.closePath();
}
/** A point at t (0..1 around the outline) of form f. */
function form(f: number, t: number, r: number): [number, number] {
  const a = t * TAU - Math.PI / 2;
  if (f === 0) return [Math.cos(a) * r, Math.sin(a) * r]; // circle
  if (f === 1) {
    // half-circle, flat side down
    if (t < 0.5) {
      const aa = Math.PI + t * 2 * Math.PI;
      return [Math.cos(aa) * r, Math.sin(aa) * r + r * 0.3];
    }
    return [r - (t - 0.5) * 4 * r, r * 0.3];
  }
  if (f === 2) return polyPt([[-r * 1.3, -r * 0.42], [r * 1.3, -r * 0.42], [r * 1.3, r * 0.42], [-r * 1.3, r * 0.42]], t); // bar
  if (f === 3) return polyPt([[0, -r * 1.05], [r * 1.05, r * 0.75], [-r * 1.05, r * 0.75]], t); // triangle
  // quarter circle
  if (t < 0.6) {
    const aa = -Math.PI / 2 + (t / 0.6) * (Math.PI / 2);
    return [-r * 0.6 + Math.cos(aa) * r * 1.5, r * 0.75 + Math.sin(aa) * r * 1.5];
  }
  return polyPt([[r * 0.9, r * 0.75], [-r * 0.6, r * 0.75], [-r * 0.6, -r * 0.75]], ((t - 0.6) / 0.4) * 0.667);
}
function polyPt(pts: [number, number][], t: number): [number, number] {
  const n = pts.length, s = (t % 1) * n, i = Math.floor(s), k = s - i;
  const p = pts[i % n], q = pts[(i + 1) % n];
  return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
}

export class Backdrop {
  private c: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private t = 0;
  private last = 0;
  private raf = 0;
  private base: HTMLCanvasElement | null = null;
  private baseKey = '';
  /** The colour one of the shapes takes (a game's accent). */
  accent = SHAPES.tomato;
  /** Which theme the backdrop draws; app.ts sets it when the screen changes. */
  look: Look = 'shapes';
  /** Show the drifting shapes (false = a quieter page, e.g. under the busy lobby). */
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
    this.baseKey = '';
  }

  /** The static page (paper and grain, riso halftones, or a quiet grid), cached offscreen per look and size. */
  private page(): HTMLCanvasElement {
    const key = `${this.look}|${this.w}|${this.h}|${this.dpr}`;
    if (this.base && this.baseKey === key) return this.base;
    const cv = this.base ?? document.createElement('canvas');
    cv.width = Math.round(this.w * this.dpr);
    cv.height = Math.round(this.h * this.dpr);
    const g = cv.getContext('2d')!;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const { w, h } = this;
    if (this.look === 'precision') {
      g.fillStyle = PREC.white;
      g.fillRect(0, 0, w, h);
      g.strokeStyle = '#F1F2F4';
      g.lineWidth = 1;
      g.beginPath();
      for (let x = 24.5; x < w; x += 24) (g.moveTo(x, 0), g.lineTo(x, h));
      for (let y = 24.5; y < h; y += 24) (g.moveTo(0, y), g.lineTo(w, y));
      g.stroke();
    } else if (this.look === 'print') {
      paper(g, w, h, PRINT.paper, true);
      g.save();
      g.globalCompositeOperation = 'multiply';
      const spots: [number, number, number, string][] = [[w * 0.08, h * 0.1, w * 0.4, PRINT.yellow], [w * 1.0, h * 0.52, w * 0.34, PRINT.pink], [w * 0.15, h * 0.97, w * 0.36, PRINT.blue]];
      for (const [x, y, r, col] of spots) {
        const p = halftone(g, col, 8, 0.3);
        if (!p) continue;
        g.fillStyle = p;
        g.beginPath();
        g.arc(x, y, r, 0, TAU);
        g.fill();
      }
      g.restore();
    } else {
      paper(g, w, h, SHAPES.paper, true);
    }
    this.base = cv;
    this.baseKey = key;
    return cv;
  }

  private draw(dt: number): void {
    const { c, w, h, t } = this;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(this.page(), 0, 0);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.look === 'shapes' && this.hotties) {
      // seven big cut shapes drifting up slowly, each morphing into the next form every few seconds
      const a = flat(this.accent), cols = [a, ...ACC.filter((x) => x !== a)];
      for (let i = 0; i < 7; i++) {
        const sp = 0.012 + hash(i) * 0.012, r = Math.min(24 + hash(i + 9) * 30, w * 0.075);
        const y = h + 90 - (((t * sp + hash(i + 3)) % 1) * (h + 180));
        // the shapes keep to the two side margins, so they never sit behind the logo or a line of text
        const side = i % 2 === 0 ? 0.02 + 0.12 * hash(i + 5) : 0.86 + 0.12 * hash(i + 5);
        const x = w * side + Math.sin(t * 0.25 + i) * 10;
        const kind = i + t * 0.22 + hash(i + 11) * 5;
        c.save();
        c.translate(x, y);
        c.rotate(Math.sin(t * 0.15 + i * 2) * 0.5 + i);
        shapePath(c, kind, r);
        cut(c, cols[i % cols.length], { line: 4, shadow: 7 });
        c.restore();
      }
    } else if (this.look === 'print') {
      // two overprinted shapes slowly drifting, each with a plate-slip copy in a second ink
      c.save();
      c.globalCompositeOperation = 'multiply';
      for (let i = 0; i < 2; i++) {
        const x = w * (i ? 0.86 : 0.12) + Math.sin(t * 0.2 + i * 3) * 14, y = h * (i ? 0.18 : 0.74) + Math.cos(t * 0.17 + i) * 16;
        const r = 40 + i * 10;
        for (const [col, dx] of [[i ? PRINT.teal : PRINT.pink, 7], [i ? PRINT.yellow : PRINT.blue, 0]] as [string, number][]) {
          c.save();
          c.translate(x + dx, y + dx * 0.7);
          c.rotate(t * 0.05 + i);
          shapePath(c, i * 3 + t * 0.15, r);
          c.globalAlpha = 0.7;
          c.fillStyle = col;
          c.fill();
          c.restore();
        }
      }
      c.restore();
    }
    this.fx.update(dt);
    this.fx.draw(c, w, h);
  }
}

/** A colour-bar wipe: an ink bar and a second-colour stripe lead a flat colour block across on a slant, mid() runs
 * while the screen is covered, then the block slides on off the far side. No gradient. */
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
    const fill = flat(col), second = fill === SHAPES.sun ? SHAPES.cobalt : SHAPES.sun;
    const t0 = performance.now(), IN = 360, HOLD = 110, OUT = 380;
    const slant = h * 0.35, span = w + slant + 60;
    let midDone = false;
    // a slanted band between two bottom-edge x positions
    const band = (x0: number, x1: number, colr: string) => {
      c.beginPath();
      c.moveTo(x0 - slant, h);
      c.lineTo(x0, 0);
      c.lineTo(x1, 0);
      c.lineTo(x1 - slant, h);
      c.closePath();
      c.fillStyle = colr;
      c.fill();
    };
    const step = () => {
      const e = performance.now() - t0;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, w, h);
      if (e < IN) {
        const k = easeInOut(e / IN), lead = k * (span + 40);
        band(-20, lead - 34, fill);
        band(lead - 34, lead - 14, SHAPES.ink);
        band(lead - 14, lead + 12, second);
        band(lead + 12, lead + 18, SHAPES.ink);
      } else if (e < IN + HOLD) {
        c.fillStyle = fill;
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
        const k = easeInOut((e - IN - HOLD) / OUT), tail = k * (span + 40);
        band(tail - 6, tail, SHAPES.ink);
        band(tail, tail + 20, second);
        band(tail + 20, tail + 28, SHAPES.ink);
        band(tail + 28, w + slant + 20, fill);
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
