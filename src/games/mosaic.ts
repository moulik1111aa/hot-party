// Mosaic Rush (table mode): one picture spans every phone in the row, cut into tiles and scrambled
// across all of them. Drag tiles to swap them on your phone, or drag one off your screen's edge to slide
// it onto your neighbour's. Tiles lock and glow when they're home. Finish before the clock does.

import { TAU, clamp, easeOut, glow, hash, mix, rgba, rr, stars, text, vignette, type C2D } from '../render/draw.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { banner, pointer, timeBar } from './kit.ts';

export const TC = 3, TR = 4, PER = TC * TR;
/** Game length grows a little with the row: 76 s for two phones, 108 s for six. */
export const durFor = (n: number) => 60000 + n * 8000;
const HOME = 2, GOLD = 6, ASSIST = 1, FINISH = 3, PAUSE = 2600;
/** Sky, ridges and lake for each picture in turn, so every new picture looks different. */
const PALETTES = [
  { sky: ['#FF7E5F', '#F15BB5', '#4361EE', '#240046'], ridge: ['#6A4C93', '#3D2C5E'], lake: ['#5E60CE', '#14143A'] },
  { sky: ['#FFD6A5', '#7AE7C7', '#2EC4B6', '#0B3C49'], ridge: ['#1B6F6A', '#0F4C4A'], lake: ['#3DCCC7', '#0A2F35'] },
  { sky: ['#FFE066', '#FF8C42', '#D7263D', '#3B0918'], ridge: ['#7A1E2C', '#4A0E1A'], lake: ['#E85D75', '#2A0610'] },
  { sky: ['#B8F2E6', '#5EEAD4', '#3A86FF', '#0B0033'], ridge: ['#264653', '#1D3557'], lake: ['#4CC9F0', '#0B132B'] },
];

/** Which phone, column and row a slot is. */
export const slotOf = (s: number) => ({ p: Math.floor(s / PER), c: (s % PER) % TC, r: Math.floor((s % PER) / TC) });
export const slotAt = (p: number, c: number, r: number) => p * PER + r * TC + c;

/** The whole picture in tile units (width n*3, height 4): a sky that shifts from dusk to night along the row. */
export function picture(c: C2D, n: number, seed: number, wave = 0): void {
  const W = n * TC, r = rng(seed ^ 0x77 ^ (wave * 7919)), pal = PALETTES[wave % PALETTES.length];
  seed += wave * 31;
  const sky = c.createLinearGradient(0, 0, W, 0);
  const hues = pal.sky;
  hues.forEach((a, i) => sky.addColorStop(i / (hues.length - 1), a));
  c.fillStyle = sky;
  c.fillRect(0, 0, W, TR);
  const glowY = c.createLinearGradient(0, 0, 0, TR);
  glowY.addColorStop(0, 'rgba(255,255,255,0)');
  glowY.addColorStop(0.6, 'rgba(255,220,180,.25)');
  glowY.addColorStop(1, 'rgba(255,220,180,0)');
  c.fillStyle = glowY;
  c.fillRect(0, 0, W, TR);
  // stars, more toward the night end
  for (let i = 0; i < W * 14; i++) {
    const x = hash(i * 3 + seed) * W, y = hash(i * 7 + 1) * TR * 0.6;
    if (hash(i * 11) > x / W + 0.15) continue;
    c.fillStyle = `rgba(255,255,255,${0.3 + hash(i) * 0.7})`;
    c.fillRect(x, y, 0.03, 0.03);
  }
  // sun and moon
  const sx = W * 0.12 + r() * W * 0.1;
  c.fillStyle = 'rgba(255,240,200,.35)';
  c.beginPath();
  c.arc(sx, 1.3, 0.9, 0, TAU);
  c.fill();
  c.fillStyle = '#FFF3C4';
  c.beginPath();
  c.arc(sx, 1.3, 0.55, 0, TAU);
  c.fill();
  const mx = W * 0.8 + r() * W * 0.1;
  c.fillStyle = '#F6F1FF';
  c.beginPath();
  c.arc(mx, 0.8, 0.35, 0, TAU);
  c.fill();
  c.fillStyle = hues[3];
  c.beginPath();
  c.arc(mx + 0.14, 0.72, 0.3, 0, TAU);
  c.fill();
  // clouds
  for (let i = 0; i < W * 0.6; i++) {
    const x = r() * W, y = 0.5 + r() * 1.3, s = 0.25 + r() * 0.3;
    c.fillStyle = `rgba(255,255,255,${0.25 + r() * 0.25})`;
    for (let k = 0; k < 4; k++) {
      c.beginPath();
      c.ellipse(x + k * s * 0.7, y + Math.sin(k * 2) * s * 0.15, s * 0.7, s * 0.35, 0, 0, TAU);
      c.fill();
    }
  }
  // three mountain ridges
  const ridge = (base: number, amp: number, col: string, f: number) => {
    c.fillStyle = col;
    c.beginPath();
    c.moveTo(0, TR);
    for (let x = 0; x <= W; x += 0.1) c.lineTo(x, base - amp * (0.5 + 0.5 * Math.sin(x * f + seed)) - amp * 0.4 * Math.sin(x * f * 2.7 + 1));
    c.lineTo(W, TR);
    c.fill();
  };
  ridge(2.6, 0.9, pal.ridge[0], 0.9);
  ridge(3.0, 0.6, pal.ridge[1], 1.4);
  // lake with reflections
  const lake = c.createLinearGradient(0, 3.25, 0, TR);
  lake.addColorStop(0, pal.lake[0]);
  lake.addColorStop(1, pal.lake[1]);
  c.fillStyle = lake;
  c.fillRect(0, 3.25, W, 0.75);
  for (let i = 0; i < W * 5; i++) {
    c.fillStyle = 'rgba(255,255,255,.2)';
    c.fillRect(hash(i + 5) * W, 3.3 + hash(i * 3) * 0.6, 0.2 + hash(i) * 0.3, 0.02);
  }
  // pine trees on the shore, each a little different
  for (let i = 0; i < W * 2.2; i++) {
    const x = hash(i * 13 + seed) * W, h = 0.35 + hash(i * 5) * 0.5, y = 3.28;
    c.fillStyle = i % 3 ? '#1B1035' : '#26154A';
    c.beginPath();
    c.moveTo(x, y - h);
    c.lineTo(x + h * 0.28, y);
    c.lineTo(x - h * 0.28, y);
    c.fill();
  }
  // a few lit windows of a little village, so night tiles aren't all alike
  for (let i = 0; i < W; i++) {
    const x = (i + 0.5) + (hash(i * 9) - 0.5) * 0.6;
    c.fillStyle = '#20123d';
    c.fillRect(x - 0.12, 3.02, 0.24, 0.24);
    c.fillStyle = '#FFD23F';
    c.fillRect(x - 0.05, 3.08, 0.06, 0.06);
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
        ctx.fx.burst((c + 0.5) * this.ts, this.gy + (r + 0.5) * this.ts, '#FFD23F', gold ? 40 : 16, gold ? 300 : 180);
        ctx.sound.coin();
        ctx.sound.buzz(gold ? 80 : 20);
        if (e.by === seat) this.pops.push({ x: (c + 0.5) * this.ts, y: this.gy + (r + 0.3) * this.ts, txt: `+${gold ? GOLD : HOME}`, col: '#FFD23F', at: this.t });
      }
      if (e.gold) {
        this.bannerText = e.by === seat ? 'Gold tile! +6' : `${name(e.by)} locked the gold tile`;
        this.bannerAt = this.t;
        if (e.by === seat) ctx.sound.win();
      }
      if (e.as?.includes(seat)) this.pops.push({ x: this.w / 2, y: this.gy - 20, txt: `+${ASSIST} assist`, col: '#7AE7C7', at: this.t });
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

  /** The gold tile shimmers wherever it is, so everyone can see who is about to bank it. */
  private goldMark(c: C2D, x: number, y: number, ts: number, t: number, home: boolean): void {
    const k = 0.5 + 0.5 * Math.sin(t * 6);
    glow(c, x + ts / 2, y + ts / 2, ts * 0.7, '#FFD23F', home ? 0.25 : 0.35 + 0.25 * k);
    c.strokeStyle = rgba('#FFD23F', home ? 0.9 : 0.6 + 0.4 * k);
    c.lineWidth = 4;
    c.strokeRect(x + 3, y + 3, ts - 6, ts - 6);
    text(c, '★', x + ts - 14, y + 16, 16, '#FFD23F', { weight: 700, shadow: true });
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
      picture(g, n, this.ctx.seed, wave);
      this.pic = cv;
      this.picScale = k;
    } catch {
      this.pic = null;
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s, n = ctx.players.length, seat = ctx.seat, now = ctx.clock();
    this.ensurePic(n);
    const g0 = c.createLinearGradient(0, 0, 0, h);
    g0.addColorStop(0, '#1d1038');
    g0.addColorStop(1, '#0b0618');
    c.fillStyle = g0;
    c.fillRect(0, 0, w, h);
    glow(c, w * 0.5, h * 0.18, w * 0.7, '#9B5DE5', 0.25);
    stars(c, w, h * 0.5, 30, t, 11);
    this.ts = Math.min(w / TC, (h - 190) / TR);
    this.gy = Math.max(150, h - 40 - this.ts * TR);
    if (!s) return;
    const ts = this.ts, gy = this.gy, gx = (w - ts * TC) / 2;
    // the preview strip: the whole picture, with my part outlined
    const ph = clamp(gy - 58 - 58, 46, 190), pw = ph * ((n * TC) / TR), px = (w - Math.min(pw, w - 28)) / 2, pk = Math.min(pw, w - 28) / (n * TC);
    const done = s.tiles.length ? s.done / s.tiles.length : 0;
    glow(c, w / 2, 61 + (pk * TR) / 2, pk * n * TC * 0.6, '#FFD23F', 0.15 + done * 0.35);
    c.save();
    c.shadowColor = 'rgba(0,0,0,.5)';
    c.shadowBlur = 18;
    c.shadowOffsetY = 6;
    rr(c, px - 6, 55, pk * n * TC + 12, pk * TR + 12, 12);
    c.fillStyle = '#2a1a4a';
    c.fill();
    c.restore();
    rr(c, px - 6, 55, pk * n * TC + 12, pk * TR + 12, 12);
    c.strokeStyle = 'rgba(255,210,63,.6)';
    c.lineWidth = 2;
    c.stroke();
    c.save();
    c.beginPath();
    c.rect(px, 61, pk * n * TC, pk * TR);
    c.clip();
    if (this.pic) c.drawImage(this.pic, px, 61, pk * n * TC, pk * TR);
    else {
      c.translate(px, 61);
      c.scale(pk, pk);
      picture(c, n, ctx.seed, s.wave);
    }
    c.restore();
    // everyone else's part dims a little, mine is outlined and pulses
    for (let i = 0; i < n; i++) {
      if (i === seat) continue;
      c.fillStyle = 'rgba(10,6,24,.35)';
      c.fillRect(px + i * TC * pk, 61, TC * pk, TR * pk);
    }
    c.strokeStyle = '#fff';
    c.lineWidth = 2.5 + Math.sin(t * 4) * 0.8;
    c.strokeRect(px + seat * TC * pk, 61, TC * pk, TR * pk);
    // progress toward the whole picture
    const by = 61 + pk * TR + 30, bw = Math.min(220, w - 80);
    rr(c, w / 2 - bw / 2, by, bw, 6, 3);
    c.fillStyle = 'rgba(255,255,255,.12)';
    c.fill();
    if (done > 0) {
      rr(c, w / 2 - bw / 2, by, Math.max(6, bw * done), 6, 3);
      c.fillStyle = '#FFD23F';
      c.fill();
    }
    timeBar(c, w, (s.ends - now) / durFor(n), '#FFD23F');
    const total = s.tiles.length, mySc = s.sc[seat] ?? 0, place = 1 + s.sc.filter((v) => v > mySc).length;
    text(c, `Picture ${s.wave + 1} · ${s.done} of ${total} home`, w / 2, 30, 15, '#fff', { weight: 700 });
    text(c, `${mySc}`, 14, 30, 18, '#FFD23F', { align: 'left', weight: 700 });
    text(c, place === 1 ? 'MVP' : `#${place}`, w - 14, 30, 13, place === 1 ? '#FFD23F' : 'rgba(255,255,255,.6)', { align: 'right', weight: 700 });
    text(c, 'Lock tiles home to score. Find the gold one', w / 2, 61 + pk * TR + 18, 11, 'rgba(255,255,255,.6)');
    // tiles
    for (let k = 0; k < PER; k++) {
      const slot = seat * PER + k, tile = s.tiles[slot], { c: cc, r } = slotOf(slot);
      let x = gx + cc * ts, y = gy + r * ts;
      if (this.drag?.slot === slot) {
        c.fillStyle = 'rgba(255,255,255,.05)';
        c.fillRect(x, y, ts, ts);
        continue;
      }
      const mv = this.moved.get(slot);
      if (mv) {
        const k2 = easeOut((t - mv.at) / 0.25);
        if (k2 >= 1) this.moved.delete(slot);
        x = mix(mv.from[0], x, k2);
        y = mix(mv.from[1], y, k2);
      }
      this.tile(c, tile, x + 1, y + 1, ts - 2, n);
      if (tile === s.gold) this.goldMark(c, x, y, ts, t, tile === slot);
      const home = tile === slot;
      if (home) {
        const hk = clamp(1 - (t - (this.homeAt.get(slot) ?? -9)) / 0.6, 0, 1);
        c.strokeStyle = rgba('#FFD23F', 0.35 + hk * 0.65);
        c.lineWidth = 2 + hk * 4;
        c.strokeRect(x + 2, y + 2, ts - 4, ts - 4);
      } else {
        c.fillStyle = 'rgba(10,5,25,.18)';
        c.fillRect(x + 1, y + 1, ts - 2, ts - 2);
        // a tiny hint: which way this tile belongs
        const tp = slotOf(tile).p;
        if (tp !== seat) {
          const dir = tp < seat ? -1 : 1, ax = x + ts / 2 + dir * ts * 0.36, ay = y + ts - 14;
          c.fillStyle = 'rgba(255,255,255,.75)';
          c.beginPath();
          c.moveTo(ax + dir * 7, ay);
          c.lineTo(ax - dir * 4, ay - 6);
          c.lineTo(ax - dir * 4, ay + 6);
          c.fill();
        }
      }
    }
    // edges: drop zones toward the neighbours
    for (const [side, ok] of [[-1, seat > 0], [1, seat < n - 1]] as const) {
      if (!ok) continue;
      const ex = side < 0 ? 0 : w - 6, hot = this.drag && (side < 0 ? this.drag.x < 40 : this.drag.x > w - 40);
      c.fillStyle = hot ? 'rgba(255,210,63,.6)' : 'rgba(255,255,255,.12)';
      c.fillRect(ex, gy, 6, ts * TR);
      if (hot) glow(c, side < 0 ? 0 : w, this.drag!.y, 80, '#FFD23F', 0.6);
    }
    if (this.drag) {
      const d = this.drag, x = d.x - d.dx, y = d.y - d.dy;
      c.save();
      c.shadowColor = 'rgba(0,0,0,.5)';
      c.shadowBlur = 20;
      c.shadowOffsetY = 8;
      this.tile(c, s.tiles[d.slot], x - 4, y - 4, ts + 8, n);
      c.restore();
      if (s.tiles[d.slot] === s.gold) this.goldMark(c, x - 4, y - 4, ts + 8, t, false);
      c.strokeStyle = '#fff';
      c.lineWidth = 3;
      c.strokeRect(x - 4, y - 4, ts + 8, ts + 8);
      if (d.x < 40 && seat > 0) text(c, '‹ slide to next phone', 12, gy - 14, 12, '#FFD23F', { align: 'left', weight: 600 });
      if (d.x > w - 40 && seat < n - 1) text(c, 'slide to next phone ›', w - 12, gy - 14, 12, '#FFD23F', { align: 'right', weight: 600 });
    }
    this.pops = this.pops.filter((p) => t - p.at < 1);
    for (const p of this.pops) {
      const k = t - p.at;
      text(c, p.txt, p.x, p.y - k * 40, 22, rgba(p.col, 1 - k), { weight: 700, shadow: true });
    }
    if (s.pause) text(c, 'Next picture coming…', w / 2, gy + (ts * TR) / 2, 20, '#fff', { weight: 700, shadow: true });
    vignette(c, w, h, 0.25);
    banner(c, w, h * 0.9, this.bannerText, (t - this.bannerAt) / 1.6, '#fff', 30);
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
