// Mosaic Rush (table mode): one picture spans every phone in the row, cut into tiles and scrambled
// across all of them. Drag tiles to swap them on your phone, or drag one off your screen's edge to slide
// it onto your neighbour's. Tiles lock and glow when they're home. Finish before the clock does.

import { TAU, clamp, easeOut, hash, mix, type C2D } from '../render/draw.ts';
import { PRINT, ROUND, paper, say } from '../render/theme.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { banner, pointer, timeBar } from './kit.ts';

export const TC = 3, TR = 4, PER = TC * TR;
/** Game length grows a little with the row: 76 s for two phones, 108 s for six. */
export const durFor = (n: number) => 60000 + n * 8000;
const HOME = 2, GOLD = 6, ASSIST = 1, FINISH = 3, PAUSE = 2600;

/** Which phone, column and row a slot is. */
export const slotOf = (s: number) => ({ p: Math.floor(s / PER), c: (s % PER) % TC, r: Math.floor((s % PER) / TC) });
export const slotAt = (p: number, c: number, r: number) => p * PER + r * TC + c;

/** Ink sets for each picture in turn (Print colours), so every new picture looks different. */
const PALETTES = [
  { sky: PRINT.yellow, far: PRINT.pink, near: PRINT.blue, sun: PRINT.pink, lake: PRINT.teal },
  { sky: PRINT.pink, far: PRINT.yellow, near: PRINT.teal, sun: PRINT.yellow, lake: PRINT.blue },
  { sky: PRINT.teal, far: PRINT.blue, near: PRINT.pink, sun: PRINT.yellow, lake: PRINT.pink },
  { sky: PRINT.blue, far: PRINT.teal, near: PRINT.yellow, sun: PRINT.pink, lake: PRINT.teal },
];

/** Halftone dots that stay one printed size whatever scale the picture is drawn at. */
const dotCache = new Map<string, CanvasPattern | null>();
function dots(c: C2D, col: string, px = 6, dot = 0.36): CanvasPattern | null {
  if (typeof document === 'undefined') return null;
  const sc = Math.abs(c.getTransform?.().a ?? 1) || 1, key = `${col}|${px}|${dot}|${sc.toFixed(3)}`;
  if (dotCache.has(key)) return dotCache.get(key)!;
  const cv = document.createElement('canvas') as HTMLCanvasElement;
  cv.width = cv.height = px * 2;
  const g = cv.getContext('2d');
  if (!g) return null;
  g.fillStyle = col;
  for (const [x, y] of [[px / 2, px / 2], [px * 1.5, px * 1.5], [px * 1.5, px / 2], [px / 2, px * 1.5]]) {
    g.beginPath();
    g.arc(x, y, px * dot, 0, TAU);
    g.fill();
  }
  const p = c.createPattern(cv as unknown as CanvasImageSource, 'repeat');
  try {
    p?.setTransform(new DOMMatrix().scale(1 / sc).rotate(30));
  } catch {
    /* unrotated dots are fine */
  }
  dotCache.set(key, p);
  return p;
}

/** Print one plate: flat colour multiplied onto the paper, then its halftone dots a hair out of register.
 *  The dots are drawn in picture units on a 30 degree screen, so they print the same at any scale. */
function plate(c: C2D, path: () => void, col: string, tone: string | null, slip = 0.05, box: [number, number, number, number] = [0, 0, 99, TR]): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  path();
  c.fillStyle = col;
  c.fill();
  if (tone) {
    path();
    c.clip();
    c.translate(slip, slip * 0.6);
    const st = 0.065, ca = Math.cos(0.52), sa = Math.sin(0.52), [x0, y0, x1, y1] = box;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rad = Math.hypot(x1 - x0, y1 - y0) / 2 + st;
    c.fillStyle = tone;
    c.beginPath();
    for (let u = -rad; u <= rad; u += st)
      for (let v = -rad; v <= rad; v += st) {
        const x = cx + u * ca - v * sa, y = cy + u * sa + v * ca;
        if (x < x0 - st || x > x1 + st || y < y0 - st || y > y1 + st) continue;
        c.moveTo(x + st * 0.26, y);
        c.arc(x, y, st * 0.26, 0, TAU);
      }
    c.fill();
  }
  c.restore();
}

/** The whole picture in tile units (width n*3, height 4): a riso landscape poster, a new ink set each picture. */
export function picture(c: C2D, n: number, seed: number, wave = 0): void {
  const W = n * TC, r = rng(seed ^ 0x77 ^ (wave * 7919)), pal = PALETTES[wave % PALETTES.length];
  seed += wave * 31;
  c.fillStyle = PRINT.paper;
  c.fillRect(0, 0, W, TR);
  // sky plate: flat ink across the top, with halftone bands that thicken toward the right-hand end
  plate(c, () => { c.beginPath(); c.rect(0, 0, W, 3.3); }, pal.sky, null);
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) continue;
    plate(c, () => { c.beginPath(); c.rect(i * TC, 0, TC, 3.3); }, 'rgba(0,0,0,0)', 'rgba(28,26,51,.18)', 0, [i * TC, 0, i * TC + TC, 3.3]);
  }
  // printed sky stripes, each phone's strip at its own height, so tiles tell apart
  for (let i = 0; i < W; i++) {
    const y = 0.25 + hash(i * 5 + seed) * 1.6, len = 0.4 + hash(i * 3) * 0.9;
    c.fillStyle = PRINT.paper;
    c.fillRect(i + hash(i) * 0.3, y, len, 0.09);
  }
  // sun: big disc in one ink, its second plate slipped off register; rays as a ring of triangles
  const sx = W * 0.14 + r() * W * 0.12, sy = 1.25;
  plate(c, () => { c.beginPath(); c.arc(sx, sy, 0.62, 0, TAU); }, pal.sun, 'rgba(28,26,51,.35)', 0.05, [sx - 0.7, sy - 0.7, sx + 0.7, sy + 0.7]);
  plate(c, () => { c.beginPath(); c.arc(sx + 0.1, sy + 0.07, 0.62, 0, TAU); }, PRINT.yellow === pal.sun ? PRINT.pink : PRINT.yellow, null);
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU;
    plate(c, () => {
      c.beginPath();
      c.moveTo(sx + Math.cos(a - 0.08) * 0.78, sy + Math.sin(a - 0.08) * 0.78);
      c.lineTo(sx + Math.cos(a) * 1.05, sy + Math.sin(a) * 1.05);
      c.lineTo(sx + Math.cos(a + 0.08) * 0.78, sy + Math.sin(a + 0.08) * 0.78);
    }, pal.sun, null);
  }
  // moon at the far end: a crescent cut from paper
  const mx = W * 0.82 + r() * W * 0.08;
  c.fillStyle = PRINT.paper;
  c.beginPath();
  c.arc(mx, 0.85, 0.42, 0, TAU);
  c.fill();
  plate(c, () => { c.beginPath(); c.arc(mx + 0.16, 0.76, 0.36, 0, TAU); }, pal.sky, null);
  // birds: small ink chevrons
  for (let i = 0; i < W * 0.8; i++) {
    const x = r() * W, y = 0.3 + r() * 1.4, s = 0.08 + r() * 0.06;
    c.strokeStyle = PRINT.ink;
    c.lineWidth = 0.035;
    c.beginPath();
    c.moveTo(x - s, y - s * 0.5);
    c.lineTo(x, y);
    c.lineTo(x + s, y - s * 0.5);
    c.stroke();
  }
  // two ridges printed in two inks that overprint where they cross
  const ridge = (base: number, amp: number, col: string, f: number, ph: number) =>
    plate(c, () => {
      c.beginPath();
      c.moveTo(0, TR);
      for (let x = 0; x <= W + 0.01; x += 0.25) c.lineTo(x, base - amp * (0.5 + 0.5 * Math.sin(x * f + seed + ph)) - amp * 0.4 * Math.sin(x * f * 2.7 + 1 + ph));
      c.lineTo(W, TR);
      c.closePath();
    }, col, 'rgba(28,26,51,.4)', 0.06, [0, base - amp * 1.5, W, TR]);
  ridge(2.5, 1.0, pal.far, 0.9, 0);
  // the near ridge and the lake are knocked out of the plates behind, so they print in their own clean ink
  c.fillStyle = PRINT.paper;
  c.beginPath();
  c.moveTo(0, TR);
  for (let x = 0; x <= W + 0.01; x += 0.25) c.lineTo(x, 3.0 - 0.6 * (0.5 + 0.5 * Math.sin(x * 1.4 + seed + 2)) - 0.6 * 0.4 * Math.sin(x * 1.4 * 2.7 + 1 + 2));
  c.lineTo(W, TR);
  c.closePath();
  c.fill();
  ridge(3.0, 0.6, pal.near, 1.4, 2);
  c.fillStyle = PRINT.paper;
  c.fillRect(0, 3.28, W, 0.72);
  // lake: a flat teal band with printed ripple bars
  plate(c, () => { c.beginPath(); c.rect(0, 3.28, W, 0.72); }, pal.lake, null);
  for (let i = 0; i < W * 4; i++) {
    c.fillStyle = PRINT.paper;
    c.fillRect(hash(i + 5) * W, 3.36 + hash(i * 3) * 0.58, 0.18 + hash(i) * 0.4, 0.04);
  }
  // pines on the shore in dark ink, each a little different
  for (let i = 0; i < W * 2; i++) {
    const x = hash(i * 13 + seed) * W, h = 0.3 + hash(i * 5) * 0.5, y = 3.3;
    c.fillStyle = PRINT.ink;
    c.beginPath();
    c.moveTo(x, y - h);
    c.lineTo(x + h * 0.26, y);
    c.lineTo(x - h * 0.26, y);
    c.fill();
  }
  // one little house per tile column, with a yellow window
  for (let i = 0; i < W; i++) {
    const x = i + 0.5 + (hash(i * 9) - 0.5) * 0.5;
    c.fillStyle = PRINT.ink;
    c.fillRect(x - 0.13, 3.04, 0.26, 0.24);
    c.beginPath();
    c.moveTo(x - 0.17, 3.05);
    c.lineTo(x, 2.9);
    c.lineTo(x + 0.17, 3.05);
    c.fill();
    c.fillStyle = PRINT.yellow;
    c.fillRect(x - 0.05, 3.1, 0.08, 0.08);
  }
}

interface Snap { ends: number; tiles: number[]; done: number; wave: number; gold: number; sc: number[]; pics: number; pause: number }

/** Scrambles a fresh picture so every tile starts on its own phone or one or two phones away, never at home. */
export function scramble(n: number, r: () => number): number[] {
  const N = n * PER, t = Array.from({ length: N }, (_, i) => i);
  const shuffle = (from: number, to: number) => {
    for (let i = to - 1; i > from; i--) {
      const j = from + Math.floor(r() * (i - from + 1));
      [t[i], t[j]] = [t[j], t[i]];
    }
  };
  // shuffle within pairs of phones, then trade a few tiles across each pair's border
  for (let p = 0; p < n; p += 2) shuffle(p * PER, Math.min(n, p + 2) * PER);
  for (let p = 2; p < n; p += 2)
    for (let k = 0; k < 4; k++) {
      const a = (p - 1) * PER + Math.floor(r() * PER), b = p * PER + Math.floor(r() * PER);
      [t[a], t[b]] = [t[b], t[a]];
    }
  // nothing may start at home: swap any home tile with another on its phone
  for (let i = 0; i < N; i++) {
    if (t[i] !== i) continue;
    const p = Math.floor(i / PER);
    let j = p * PER + Math.floor(r() * PER);
    if (j === i) j = p * PER + ((i - p * PER + 1) % PER);
    [t[i], t[j]] = [t[j], t[i]];
  }
  return t;
}

class MosaicHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private n = 0;
  private tiles: number[] = [];
  private ends = 0;
  private finishedAt = 0;
  private finished = false;
  private r: () => number = Math.random;
  private sc: number[] = [];
  private homes: number[] = [];
  private pics = 0;
  private wave = 0;
  private gold = -1;
  private pauseUntil = 0;
  private passer = new Map<number, number>(); // tile -> seat that last slid it across an edge

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.n = players.length;
    this.r = rng(seed);
    this.sc = players.map(() => 0);
    this.homes = players.map(() => 0);
    this.newPicture();
    this.ends = api.now() + durFor(this.n);
  }

  private newPicture(): void {
    this.tiles = scramble(this.n, this.r);
    this.gold = Math.floor(this.r() * this.tiles.length);
    this.passer.clear();
  }

  input(pid: number, d: unknown): void {
    const seat = this.players.indexOf(pid), m = d as { swap?: [number, number]; give?: [number, number, number] };
    if (seat < 0 || !m || this.finishedAt || this.pauseUntil) return;
    let a = -1, b = -1;
    if (Array.isArray(m.swap)) [a, b] = m.swap;
    else if (Array.isArray(m.give)) {
      // passed off the edge: it lands straight home if its home is on that phone, otherwise it trades
      // places with a tile heading back this way (nearest to where it crossed). It slides on through
      // any phone that is already finished.
      const [slot, dir, row] = m.give, step = dir > 0 ? 1 : -1;
      if (!Number.isInteger(row) || !Number.isInteger(slot) || slot < 0 || slot >= this.tiles.length) return;
      a = slot;
      const moving = this.tiles[a];
      for (let to = seat + step; to >= 0 && to < this.n && b < 0; to += step) {
        let best = Infinity;
        for (let k = 0; k < PER; k++) {
          const sl = to * PER + k, { c, r } = slotOf(sl), tp = slotOf(this.tiles[sl]).p;
          if (this.tiles[sl] === sl) continue;
          const cat = sl === moving ? 0 : (tp - to) * step < 0 ? 1 : tp === to ? 3 : 2;
          const score = cat * 1000 + (dir > 0 ? c : TC - 1 - c) * 10 + Math.abs(r - row);
          if (score < best) {
            best = score;
            b = sl;
          }
        }
      }
      if (b < 0) return;
    }
    if (![a, b].every((x) => Number.isInteger(x) && x >= 0 && x < this.tiles.length) || a === b) return;
    const sa = slotOf(a), sb = slotOf(b);
    if (sa.p !== seat || (sb.p !== seat && !m.give)) return;
    if (this.tiles[a] === a || this.tiles[b] === b) return; // home tiles are locked
    [this.tiles[a], this.tiles[b]] = [this.tiles[b], this.tiles[a]];
    const cross = sa.p !== sb.p;
    if (cross) this.passer.set(this.tiles[b], seat);
    // tiles that land home score for whoever moved them; whoever slid one over gets an assist
    const homes = [a, b].filter((s) => this.tiles[s] === s);
    let pts = 0;
    const assists: number[] = [];
    for (const h of homes) {
      pts += h === this.gold ? GOLD : HOME;
      this.homes[seat]++;
      const by = this.passer.get(h);
      if (by !== undefined && by !== seat) {
        this.sc[by] += ASSIST;
        assists.push(by);
      }
    }
    this.sc[seat] += pts;
    this.api.emit({ e: 'swap', a, b, home: homes, by: seat, cross, pts, gold: homes.includes(this.gold) ? 1 : 0, as: assists });
    if (this.tiles.every((t, i) => t === i)) {
      this.sc[seat] += FINISH;
      this.pics++;
      this.pauseUntil = this.api.now() + PAUSE;
      this.api.emit({ e: 'done', by: seat, pics: this.pics });
    }
  }

  tick(_dt: number, now: number): void {
    if (this.finished) return;
    if (this.finishedAt) {
      if (now - this.finishedAt > 3500) this.finished = true;
      return;
    }
    if (now >= this.ends) {
      this.finishedAt = now;
      this.api.emit({ e: 'time' });
      return;
    }
    if (this.pauseUntil && now >= this.pauseUntil) {
      // the next picture scrambles in for as long as the clock runs
      this.pauseUntil = 0;
      this.wave++;
      this.newPicture();
      this.api.emit({ e: 'wave', wave: this.wave });
    }
  }

  snapshot(): Snap {
    const done = this.tiles.filter((t, i) => t === i).length;
    return { ends: this.ends, tiles: this.tiles, done, wave: this.wave, gold: this.gold, sc: this.sc, pics: this.pics, pause: this.pauseUntil ? 1 : 0 };
  }

  done() {
    if (!this.finished) return null;
    const ranks = rankByScore(new Map(this.players.map((id, i) => [id, this.sc[i]])));
    // finishing pictures together earns everyone a little extra on top of their place
    for (const rk of ranks) rk.points += Math.min(3, this.pics);
    const top = ranks.filter((r) => r.place === 1).map((r) => this.api.name(r.id)), done = this.tiles.filter((t, i) => t === i).length;
    const pics = this.pics ? `${this.pics} picture${this.pics > 1 ? 's' : ''} done` : `${done} of ${this.tiles.length} tiles home`;
    return { ranks, line: `${pics}. ${top.length > 1 ? `${top.join(' and ')} shared MVP` : `MVP: ${top[0]}`} with ${Math.max(...this.sc)} pts` };
  }
}

interface Fly { tile: number; from: [number, number]; to: number; at: number }

class MosaicView implements View {
  private ctx!: ViewCtx;
  s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private w = 360;
  private h = 720;
  private ts = 120;
  private gy = 150;
  private drag: { slot: number; x: number; y: number; dx: number; dy: number } | null = null;
  private pic: HTMLCanvasElement | null = null;
  private picScale = 0;
  private flies: Fly[] = [];
  private homeAt = new Map<number, number>();
  private bannerText = '';
  private bannerAt = -9;
  private shown = new Map<number, number>(); // slot -> tile drawn, for animating changes
  private moved = new Map<number, { from: [number, number]; at: number }>();
  private picWave = -1;
  private pops: { x: number; y: number; txt: string; col: string; at: number }[] = [];

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.bannerText = `You are phone ${ctx.seat + 1}`;
    this.bannerAt = 0;
    this.off = pointer(canvas, {
      down: (x, y) => {
        const s = this.s, slot = this.slotAtXY(x, y);
        if (!s || slot < 0 || s.tiles[slot] === slot) return;
        const { c, r } = slotOf(slot);
        this.drag = { slot, x, y, dx: x - c * this.ts, dy: y - (this.gy + r * this.ts) };
        ctx.sound.tap();
        ctx.sound.buzz(10);
      },
      move: (x, y) => {
        if (this.drag) {
          this.drag.x = x;
          this.drag.y = y;
        }
      },
      up: (x, y) => {
        const d = this.drag, s = this.s;
        this.drag = null;
        if (!d || !s) return;
        const seat = ctx.seat, n = ctx.players.length, row = clamp(Math.floor((y - this.gy) / this.ts), 0, TR - 1);
        if ((x < 6 && seat > 0) || (x > this.w - 6 && seat < n - 1)) {
          ctx.send({ give: [d.slot, x < 6 ? -1 : 1, row] });
          return;
        }
        const target = this.slotAtXY(x, y);
        if (target < 0 || target === d.slot) return;
        if (s.tiles[target] === target) {
          ctx.sound.bad();
          return;
        }
        ctx.send({ swap: [d.slot, target] });
      },
    });
  }
  unmount(): void {
    this.off();
  }

  private slotAtXY(x: number, y: number): number {
    const c = Math.floor(x / this.ts), r = Math.floor((y - this.gy) / this.ts);
    if (c < 0 || c >= TC || r < 0 || r >= TR) return -1;
    return slotAt(this.ctx.seat, c, r);
  }

  snap(d: unknown): void {
    const s = d as Snap;
    const seat = this.ctx.seat;
    for (let k = 0; k < PER; k++) {
      const slot = seat * PER + k, tile = s.tiles[slot], was = this.shown.get(slot);
      if (was !== undefined && was !== tile) {
        // where did the new tile come from? if it was on my phone, slide from there; otherwise from the edge
        const fromSlot = this.s ? this.s.tiles.indexOf(tile) : -1, f = fromSlot >= 0 ? slotOf(fromSlot) : null;
        const { c, r } = slotOf(slot);
        const from: [number, number] = f && f.p === seat ? [f.c * this.ts, this.gy + f.r * this.ts] : f ? [f.p < seat ? -this.ts : this.w, this.gy + r * this.ts] : [c * this.ts, this.gy + r * this.ts];
        this.moved.set(slot, { from, at: this.t });
      }
      this.shown.set(slot, tile);
    }
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; a: number; b: number; home: number[]; by: number; cross: boolean; pts: number; gold: number; as: number[]; pics: number; wave: number };
    const { ctx } = this, seat = ctx.seat, name = (p: number) => ctx.players[p]?.name ?? '';
    if (e.e === 'swap') {
      const mineA = slotOf(e.a).p === seat, mineB = slotOf(e.b).p === seat;
      if (mineA || mineB) e.cross ? ctx.sound.whoosh() : ctx.sound.pop();
      for (const h of e.home) {
        if (slotOf(h).p !== seat) continue;
        this.homeAt.set(h, this.t);
        const { c, r } = slotOf(h), gold = e.gold && h === this.s?.gold;
        ctx.fx.burst((c + 0.5) * this.ts, this.gy + (r + 0.5) * this.ts, PRINT.yellow, gold ? 40 : 16, gold ? 300 : 180);
        ctx.sound.coin();
        ctx.sound.buzz(gold ? 80 : 20);
        if (e.by === seat) this.pops.push({ x: (c + 0.5) * this.ts, y: this.gy + (r + 0.3) * this.ts, txt: `+${gold ? GOLD : HOME}`, col: PRINT.pink, at: this.t });
      }
      if (e.gold) {
        this.bannerText = e.by === seat ? 'Gold tile! +6' : `${name(e.by)} locked the gold tile`;
        this.bannerAt = this.t;
        if (e.by === seat) ctx.sound.win();
      }
      if (e.as?.includes(seat)) this.pops.push({ x: this.w / 2, y: this.gy - 20, txt: `+${ASSIST} assist`, col: PRINT.teal, at: this.t });
      if (e.cross && slotOf(e.b).p === seat && !mineA) ctx.sound.buzz(30);
    } else if (e.e === 'done') {
      this.bannerText = e.by === seat ? `You finished it! +${FINISH}` : `Picture ${e.pics} done! ${name(e.by)} +${FINISH}`;
      this.bannerAt = this.t;
      ctx.fx.confetti(this.w, 100);
      ctx.sound.win();
    } else if (e.e === 'wave') {
      this.bannerText = 'New picture!';
      this.bannerAt = this.t;
      ctx.sound.whoosh();
    } else if (e.e === 'time') {
      this.bannerText = 'Time!';
      this.bannerAt = this.t;
      ctx.sound.lose();
    }
  }

  private tile(c: C2D, tile: number, x: number, y: number, size: number, n: number): void {
    const { p, c: tc, r: tr } = slotOf(tile), wx = p * TC + tc;
    c.save();
    c.beginPath();
    c.rect(x, y, size, size);
    c.clip();
    if (this.pic) {
      const k = this.picScale;
      c.drawImage(this.pic, wx * k, tr * k, k, k, x, y, size, size);
    } else {
      c.translate(x - wx * size, y - tr * size);
      c.scale(size, size);
      picture(c, n, this.ctx.seed, this.s?.wave ?? 0);
    }
    c.restore();
  }

  /** The gold tile carries a printed yellow frame and star wherever it is, so everyone can see who is about to bank it. */
  private goldMark(c: C2D, x: number, y: number, ts: number, t: number, home: boolean): void {
    const k = home ? 1 : 0.5 + 0.5 * Math.sin(t * 6);
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.strokeStyle = PRINT.yellow;
    c.lineWidth = 7 + k * 3;
    c.strokeRect(x + 5, y + 5, ts - 10, ts - 10);
    c.restore();
    c.strokeStyle = PRINT.ink;
    c.lineWidth = 2;
    c.strokeRect(x + 3, y + 3, ts - 6, ts - 6);
    const cx = x + ts - 17, cy = y + 17, R = 11 + k * 2;
    const star = (ox: number, oy: number) => {
      c.beginPath();
      for (let j = 0; j < 10; j++) {
        const rad = (j % 2 ? 0.45 : 1) * R, a = -Math.PI / 2 + (j / 10) * TAU;
        c.lineTo(ox + Math.cos(a) * rad, oy + Math.sin(a) * rad);
      }
      c.closePath();
    };
    star(cx + 3, cy + 2);
    c.fillStyle = PRINT.pink;
    c.fill();
    star(cx, cy);
    c.fillStyle = PRINT.yellow;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = PRINT.ink;
    c.stroke();
  }

  private ensurePic(n: number): void {
    const wave = this.s?.wave ?? 0;
    if (this.picWave !== wave) {
      this.pic = null;
      this.picWave = wave;
    }
    if (this.pic || typeof document === 'undefined') return;
    try {
      const k = 160, cv = document.createElement('canvas');
      cv.width = n * TC * k;
      cv.height = TR * k;
      const g = cv.getContext('2d');
      if (!g) return;
      g.scale(k, k);
      picture(g as unknown as C2D, n, this.ctx.seed, wave);
      this.pic = cv;
      this.picScale = k;
    } catch {
      this.pic = null;
    }
  }

  private bgArt: HTMLCanvasElement | null = null;
  private bgKey = '';
  private screen: HTMLCanvasElement | null = null;
  private screenKey = '';
  /** Cream paper with its grain, drawn once per size. */
  private ground(w: number, h: number): HTMLCanvasElement | null {
    const key = `${w}x${h}`;
    if (this.bgKey === key) return this.bgArt;
    this.bgKey = key;
    if (typeof document === 'undefined') return (this.bgArt = null);
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * 1.5);
    cv.height = Math.round(h * 1.5);
    const g = cv.getContext('2d') as unknown as C2D | null;
    if (!g) return (this.bgArt = null);
    g.scale(1.5, 1.5);
    paper(g, w, h, PRINT.paper);
    return (this.bgArt = cv);
  }
  /** A light halftone screen laid over tiles that are not home yet, drawn once per tile size. */
  private screenFor(ts: number): HTMLCanvasElement | null {
    const key = `${Math.round(ts)}`;
    if (this.screenKey === key) return this.screen;
    this.screenKey = key;
    if (typeof document === 'undefined') return (this.screen = null);
    const sz = Math.round(ts * 1.2) + 4, cv = document.createElement('canvas');
    cv.width = cv.height = sz * 2;
    const g = cv.getContext('2d') as unknown as C2D | null;
    if (!g) return (this.screen = null);
    g.scale(2, 2);
    const p = dots(g, 'rgba(28,26,51,.14)', 6, 0.3);
    if (p) {
      g.fillStyle = p;
      g.fillRect(0, 0, sz, sz);
    }
    return (this.screen = cv);
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s, n = ctx.players.length, seat = ctx.seat, now = ctx.clock(), K = PRINT.ink;
    this.ensurePic(n);
    const ground = this.ground(w, h);
    if (ground) c.drawImage(ground as unknown as CanvasImageSource, 0, 0, w, h);
    else paper(c, w, h, PRINT.paper, false);
    this.ts = Math.min(w / TC, (h - 190) / TR);
    this.gy = Math.max(150, h - 40 - this.ts * TR);
    if (!s) return;
    const ts = this.ts, gy = this.gy, gx = (w - ts * TC) / 2;
    // the preview strip: the whole picture as a little print, pink plate slipped behind, my part outlined
    const ph = clamp(gy - 58 - 58, 46, 190), pw = ph * ((n * TC) / TR), px = (w - Math.min(pw, w - 28)) / 2, pk = Math.min(pw, w - 28) / (n * TC);
    const done = s.tiles.length ? s.done / s.tiles.length : 0, PW = pk * n * TC, PH = pk * TR;
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = PRINT.pink;
    c.fillRect(px + 2, 65, PW + 8, PH + 8);
    c.restore();
    c.save();
    c.beginPath();
    c.rect(px - 4, 57, PW + 8, PH + 8);
    c.fillStyle = PRINT.paper;
    c.fill();
    c.rect(px, 61, PW, PH);
    c.restore();
    c.save();
    c.beginPath();
    c.rect(px, 61, PW, PH);
    c.clip();
    if (this.pic) c.drawImage(this.pic, px, 61, PW, PH);
    else {
      c.translate(px, 61);
      c.scale(pk, pk);
      picture(c, n, ctx.seed, s.wave);
    }
    c.restore();
    // everyone else's part is screened back with paper, mine is ringed in ink
    for (let i = 0; i < n; i++) {
      if (i === seat) continue;
      c.fillStyle = 'rgba(244,238,226,.45)';
      c.fillRect(px + i * TC * pk, 61, TC * pk, PH);
    }
    c.strokeStyle = K;
    c.lineWidth = 1.5;
    c.strokeRect(px - 4, 57, PW + 8, PH + 8);
    c.lineWidth = 3.5 + Math.sin(t * 4) * 0.8;
    c.strokeRect(px + seat * TC * pk, 61, TC * pk, PH);
    // progress toward the whole picture: an ink outline filling with blue, halftone over it
    const by = 61 + PH + 30, bw = Math.min(220, w - 80);
    c.lineWidth = 1.5;
    c.strokeStyle = K;
    c.strokeRect(w / 2 - bw / 2, by, bw, 8);
    if (done > 0) {
      const fill = () => { c.beginPath(); c.rect(w / 2 - bw / 2, by, Math.max(4, bw * done), 8); };
      c.save();
      c.globalCompositeOperation = 'multiply';
      fill();
      c.fillStyle = PRINT.blue;
      c.fill();
      c.translate(2, 2);
      fill();
      c.fillStyle = PRINT.pink;
      c.globalAlpha = 0.6;
      c.fill();
      c.restore();
    }
    timeBar(c, w, (s.ends - now) / durFor(n), PRINT.blue);
    const total = s.tiles.length, mySc = s.sc[seat] ?? 0, place = 1 + s.sc.filter((v) => v > mySc).length;
    say(c, `picture ${s.wave + 1} · ${s.done} of ${total} home`, w / 2, 30, 16, K, { font: ROUND, caps: false });
    say(c, `${mySc}`, 14, 31, 24, PRINT.pink, { font: ROUND, align: 'left', shadow: PRINT.blue, dx: 2 });
    say(c, place === 1 ? 'mvp' : `#${place}`, w - 14, 30, 15, place === 1 ? PRINT.blue : K, { font: ROUND, align: 'right', caps: false });
    say(c, 'lock tiles home to score. find the gold one', w / 2, 61 + PH + 18, 12, K, { font: ROUND, caps: false });
    // tiles: printed squares on the paper with a cream gutter
    c.strokeStyle = K;
    c.lineWidth = 2;
    c.strokeRect(gx - 2, gy - 2, ts * TC + 4, ts * TR + 4);
    for (let k = 0; k < PER; k++) {
      const slot = seat * PER + k, tile = s.tiles[slot], { c: cc, r } = slotOf(slot);
      let x = gx + cc * ts, y = gy + r * ts;
      if (this.drag?.slot === slot) {
        c.fillStyle = PRINT.paper;
        c.fillRect(x + 2, y + 2, ts - 4, ts - 4);
        c.strokeStyle = PRINT.ink;
        c.setLineDash([5, 5]);
        c.lineWidth = 2;
        c.strokeRect(x + 6, y + 6, ts - 12, ts - 12);
        c.setLineDash([]);
        continue;
      }
      const mv = this.moved.get(slot);
      let pop = 1;
      if (mv) {
        const k2 = clamp((t - mv.at) / 0.3, 0, 1), e = easeOut(k2);
        if (k2 >= 1) this.moved.delete(slot);
        x = mix(mv.from[0], x, e);
        y = mix(mv.from[1], y, e);
        pop = 1 + 0.08 * Math.sin(k2 * Math.PI);
      }
      const home = tile === slot, hk = home ? clamp(1 - (t - (this.homeAt.get(slot) ?? -9)) / 0.5, 0, 1) : 0;
      const sz = (ts - 3) * (pop + hk * 0.06), ox = x + (ts - sz) / 2, oy = y + (ts - sz) / 2;
      this.tile(c, tile, ox, oy, sz, n);
      if (tile === s.gold) this.goldMark(c, x, y, ts, t, home);
      if (home) {
        // locked home: a stamped pink frame with its blue plate slipped
        c.save();
        c.globalCompositeOperation = 'multiply';
        c.lineWidth = 2;
        c.strokeStyle = PRINT.blue;
        c.strokeRect(x + 9, y + 9, ts - 14, ts - 14);
        c.lineWidth = 5 + hk * 5;
        c.strokeStyle = PRINT.pink;
        c.strokeRect(x + 5, y + 5, ts - 10, ts - 10);
        c.restore();
        // a little printed tick in the corner
        c.strokeStyle = K;
        c.lineWidth = 3;
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(x + 11, y + 19);
        c.lineTo(x + 16, y + 24);
        c.lineTo(x + 26, y + 12);
        c.stroke();
      } else {
        const scr = this.screenFor(ts);
        if (scr) c.drawImage(scr as unknown as CanvasImageSource, 0, 0, sz * 2, sz * 2, ox, oy, sz, sz);
        // a hint: which way this tile belongs, as an ink arrow on a paper disc
        const tp = slotOf(tile).p;
        if (tp !== seat) {
          const dir = tp < seat ? -1 : 1, ax = x + ts / 2 + dir * ts * 0.34, ay = y + ts - 16;
          c.fillStyle = PRINT.paper;
          c.beginPath();
          c.arc(ax, ay, 10, 0, TAU);
          c.fill();
          c.fillStyle = K;
          c.beginPath();
          c.moveTo(ax + dir * 7, ay);
          c.lineTo(ax - dir * 4, ay - 6);
          c.lineTo(ax - dir * 4, ay + 6);
          c.fill();
        }
      }
    }
    // edges: drop zones toward the neighbours, a printed bar that thickens and turns pink when you hold a tile there
    for (const [side, ok] of [[-1, seat > 0], [1, seat < n - 1]] as const) {
      if (!ok) continue;
      const hot = this.drag && (side < 0 ? this.drag.x < 40 : this.drag.x > w - 40), bw2 = hot ? 14 : 6;
      const ex = side < 0 ? 0 : w - bw2;
      c.fillStyle = hot ? PRINT.pink : K;
      c.fillRect(ex, gy, bw2, ts * TR);
      if (hot) {
        c.fillStyle = PRINT.yellow;
        c.fillRect(side < 0 ? bw2 : w - bw2 - 6, this.drag!.y - 30, 6, 60);
      }
    }
    if (this.drag) {
      const d = this.drag, x = d.x - d.dx, y = d.y - d.dy;
      // lifted tile: a hard pink plate shadow, no blur
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = PRINT.pink;
      c.fillRect(x + 6, y + 8, ts + 8, ts + 8);
      c.restore();
      this.tile(c, s.tiles[d.slot], x - 4, y - 4, ts + 8, n);
      if (s.tiles[d.slot] === s.gold) this.goldMark(c, x - 4, y - 4, ts + 8, t, false);
      c.strokeStyle = K;
      c.lineWidth = 3;
      c.strokeRect(x - 4, y - 4, ts + 8, ts + 8);
      if (d.x < 40 && seat > 0) say(c, '‹ slide to next phone', 12, gy - 14, 13, PRINT.pink, { font: ROUND, align: 'left', caps: false });
      if (d.x > w - 40 && seat < n - 1) say(c, 'slide to next phone ›', w - 12, gy - 14, 13, PRINT.pink, { font: ROUND, align: 'right', caps: false });
    }
    this.pops = this.pops.filter((p) => t - p.at < 1);
    for (const p of this.pops) {
      const k = t - p.at, land = k < 0.15 ? 1.5 - (k / 0.15) * 0.5 : 1, a = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
      c.save();
      c.globalAlpha = a;
      c.translate(p.x, p.y - k * 30);
      c.scale(land, land);
      say(c, p.txt, 0, 0, 24, p.col, { font: ROUND, caps: false, shadow: PRINT.ink, dx: 2 });
      c.restore();
    }
    if (s.pause) {
      const cy = gy + (ts * TR) / 2;
      c.fillStyle = PRINT.paper;
      c.fillRect(w / 2 - 120, cy - 24, 240, 48);
      c.strokeStyle = K;
      c.lineWidth = 2;
      c.strokeRect(w / 2 - 120, cy - 24, 240, 48);
      say(c, 'next picture coming…', w / 2, cy, 20, PRINT.pink, { font: ROUND, caps: false, shadow: PRINT.blue, dx: 2 });
    }
    banner(c, w, h * 0.9, this.bannerText, (t - this.bannerAt) / 1.6, K, 30);
    void dt;
  }
}

export const mosaicRush: GameDef = {
  id: 'mosaic',
  name: 'Mosaic Rush',
  min: 2,
  max: 6,
  kind: 'Table race',
  blurb: 'One picture over every phone. Fix it together, but tiles you lock home score for you.',
  how: ['Phones in a row. Drag to swap, drag off the edge to pass one over', 'Lock a tile home: +2 (gold tile +6). Passed it over? +1 assist', 'Last tile of a picture +3, then a new picture. Top score is MVP'],
  accent: '#F15BB5',
  table: true,
  host: () => new MosaicHost(),
  view: () => new MosaicView(),
};
