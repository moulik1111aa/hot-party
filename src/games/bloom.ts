// Bloom Clash: a garden grid. Each wave everyone secretly plants up to three seeds; they all bloom at once
// and spread to the empty tiles next to them. Clashes go sun > leaf > rain > sun. Most tiles wins.
// Taking a rival's tile is a takeover: their linked patch of that type flips too. The leader plants one seed fewer.

import { TAU, clamp, easeBack, easeOut, mix, type C2D } from '../render/draw.ts';
import { HEAD, SHAPES, chap, circlePath, cut, ink, paper, rectPath, say } from '../render/theme.ts';
import { rankByScore, type GameDef, type HostApi, type HostGame, type View, type ViewCtx, tieLine } from './api.ts';
import { playerById, pointer, scoreRow } from './kit.ts';

const WAVES = 6, PLANT_MS = 9000, BLOOM_MS = 3200, MAX_SEEDS = 3, TAKEOVER_MAX = 6;
export const SUN = 0, LEAF = 1, RAIN = 2;
const TYPE_COL = [SHAPES.sun, SHAPES.mint, SHAPES.cobalt];
const TYPE_NAME = ['Sun', 'Leaf', 'Rain'];
/** Does type a beat type b? sun > leaf > rain > sun */
export const beats = (a: number, b: number) => (a === SUN && b === LEAF) || (a === LEAF && b === RAIN) || (a === RAIN && b === SUN);

type Claim = { pid: number; type: number };
/** Who wins a tile among claims: one type must beat every other type present, and only one player may hold it. */
export function settle(claims: Claim[]): Claim | null {
  if (!claims.length) return null;
  const types = [...new Set(claims.map((c) => c.type))];
  let win: number | null = null;
  if (types.length === 1) win = types[0];
  else if (types.length === 2) win = beats(types[0], types[1]) ? types[0] : types[1];
  if (win === null) return null;
  const owners = [...new Set(claims.filter((c) => c.type === win).map((c) => c.pid))];
  return owners.length === 1 ? { pid: owners[0], type: win } : null;
}

interface Snap { ph: 'plant' | 'bloom'; wave: number; ends: number; n: number; own: number[]; kind: number[]; mine: [number, number][]; ready: number[]; scores: Record<number, number>; cap: number; lead: number[] }

class BloomHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private n = 7;
  private own: number[] = [];
  private kind: number[] = [];
  private picks = new Map<number, [number, number][]>();
  private lead: number[] = []; // leaders this wave plant one seed fewer
  private ph: 'plant' | 'bloom' = 'plant';
  private wave = 0;
  private ends = 0;
  private finished = false;

  init(players: number[], _seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.n = players.length <= 3 ? 7 : players.length <= 5 ? 8 : 9;
    this.own = new Array(this.n * this.n).fill(-1);
    this.kind = new Array(this.n * this.n).fill(-1);
    this.ends = api.now() + PLANT_MS + 1500;
  }

  input(pid: number, d: unknown): void {
    if (this.ph !== 'plant') return;
    const sel = (d as { sel?: unknown })?.sel;
    if (!Array.isArray(sel)) return;
    const ok: [number, number][] = [];
    for (const it of sel.slice(0, this.cap(pid))) {
      if (!Array.isArray(it)) continue;
      const [i, t] = it as [number, number];
      if (Number.isInteger(i) && i >= 0 && i < this.own.length && [SUN, LEAF, RAIN].includes(t) && !ok.some((o) => o[0] === i)) ok.push([i, t]);
    }
    this.picks.set(pid, ok);
  }

  private cap(pid: number): number {
    return this.lead.includes(pid) ? MAX_SEEDS - 1 : MAX_SEEDS;
  }

  private neighbours(i: number): number[] {
    const n = this.n, x = i % n, y = (i / n) | 0, out: number[] = [];
    if (x > 0) out.push(i - 1);
    if (x < n - 1) out.push(i + 1);
    if (y > 0) out.push(i - n);
    if (y < n - 1) out.push(i + n);
    return out;
  }

  private bloom(): void {
    const plant: [number, number, number][] = [], clash: number[] = [], spread: [number, number, number][] = [];
    // 1. seeds land
    const byTile = new Map<number, Claim[]>();
    for (const [pid, sel] of this.picks) for (const [i, type] of sel) (byTile.get(i) ?? byTile.set(i, []).get(i)!).push({ pid, type });
    const bloomed: number[] = [], takes: [number, number, number][] = [], flips: [number, number, number][] = [];
    const before = this.own.slice(), beforeKind = this.kind.slice();
    for (const [i, claims] of byTile) {
      const w = settle(claims);
      const cur = this.own[i];
      if (!w || (cur >= 0 && cur !== w.pid && !beats(w.type, this.kind[i]))) {
        clash.push(i);
        continue;
      }
      if (cur >= 0 && cur !== w.pid) takes.push([i, w.pid, w.type]);
      this.own[i] = w.pid;
      this.kind[i] = w.type;
      plant.push([i, w.pid, w.type]);
      bloomed.push(i);
    }
    // takeovers: the rival's linked patch of the beaten type (as it stood before the wave) flips to the taker
    for (const [i, pid, type] of takes) {
      const victim = before[i], vk = beforeKind[i], seen = new Set([i]), queue = [i];
      let n = 0;
      while (queue.length && n < TAKEOVER_MAX) {
        const at = queue.shift()!;
        for (const j of this.neighbours(at)) {
          if (seen.has(j) || n >= TAKEOVER_MAX) continue;
          seen.add(j);
          if (before[j] !== victim || beforeKind[j] !== vk || this.own[j] !== victim) continue;
          this.own[j] = pid;
          this.kind[j] = type;
          flips.push([j, pid, type]);
          queue.push(j);
          n++;
        }
      }
    }
    // 2. each new bloom spreads into the empty tiles beside it
    const claimsOn = new Map<number, Claim[]>();
    for (const i of bloomed) for (const j of this.neighbours(i)) if (this.own[j] < 0) (claimsOn.get(j) ?? claimsOn.set(j, []).get(j)!).push({ pid: this.own[i], type: this.kind[i] });
    for (const [j, claims] of claimsOn) {
      const w = settle(claims);
      if (!w) {
        clash.push(j);
        continue;
      }
      this.own[j] = w.pid;
      this.kind[j] = w.type;
      spread.push([j, w.pid, w.type]);
    }
    this.picks.clear();
    this.api.emit({ e: 'bloom', plant, spread, clash, flips, takes: takes.length });
  }

  tick(_dt: number, now: number): void {
    if (this.finished || now < this.ends) return;
    if (this.ph === 'plant') {
      this.bloom();
      this.ph = 'bloom';
      this.ends = now + BLOOM_MS;
    } else {
      this.wave++;
      if (this.wave >= WAVES) this.finished = true;
      else {
        this.ph = 'plant';
        this.ends = now + PLANT_MS;
        this.setLead();
      }
    }
  }

  private setLead(): void {
    const sc = this.scores(), top = Math.max(...sc.values());
    const lead = [...sc].filter(([, v]) => v === top).map(([p]) => p);
    this.lead = top > 0 && lead.length < this.players.length ? lead : [];
  }

  private scores(): Map<number, number> {
    const m = new Map(this.players.map((p) => [p, 0]));
    for (const o of this.own) if (o >= 0) m.set(o, (m.get(o) ?? 0) + 1);
    return m;
  }

  snapshot(pid: number): Snap {
    return { ph: this.ph, wave: this.wave, ends: this.ends, n: this.n, own: this.own, kind: this.kind, mine: this.picks.get(pid) ?? [], ready: [...this.picks.keys()], scores: Object.fromEntries(this.scores()), cap: this.cap(pid), lead: this.lead };
  }

  done() {
    if (!this.finished) return null;
    const s = this.scores(), ranks = rankByScore(s);
    return { ranks, line: tieLine(ranks, this.api.name) ?? `${this.api.name(ranks[0].id)}'s garden won with ${s.get(ranks[0].id)} tiles` };
  }
}

/** A little flower of each type, drawn at (x, y) with size r and growth g (0..1). */
export function flower(c: C2D, x: number, y: number, r: number, type: number, g: number, t: number): void {
  if (g <= 0) return;
  const s = r * easeBack(g);
  const lw = Math.max(2, s * 0.09), sh = Math.max(2, s * 0.1);
  c.save();
  c.translate(x, y);
  c.rotate(Math.sin(t * 2 + x * 0.05) * 0.05);
  c.lineJoin = 'round';
  if (type === SUN) {
    // circle-sun: a disc with a ring of triangle rays that turns slowly
    c.save();
    c.rotate(t * 0.4);
    c.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU, b = a + TAU / 16;
      c.moveTo(Math.cos(a - 0.2) * s * 0.5, Math.sin(a - 0.2) * s * 0.5);
      c.lineTo(Math.cos(a) * s * 0.86, Math.sin(a) * s * 0.86);
      c.lineTo(Math.cos(a + 0.2) * s * 0.5, Math.sin(a + 0.2) * s * 0.5);
      void b;
    }
    cut(c, SHAPES.tomato, { line: lw, shadow: 0 });
    c.restore();
    circlePath(c, 0, 0, s * 0.5);
    cut(c, SHAPES.sun, { line: lw, shadow: sh });
  } else if (type === LEAF) {
    // half-circle leaf: a half disc set on the diagonal, a vein bar along its middle and a stub of stem
    c.rotate(-Math.PI / 4);
    c.translate(0, s * 0.14);
    rectPath(c, -s * 0.08, s * 0.02, s * 0.16, s * 0.4);
    cut(c, SHAPES.ink, { line: 0, shadow: 0 });
    c.beginPath();
    c.arc(0, s * 0.06, s * 0.74, Math.PI, 0);
    c.closePath();
    cut(c, SHAPES.mint, { line: lw, shadow: sh });
    c.beginPath();
    c.moveTo(0, s * 0.06);
    c.lineTo(0, -s * 0.52);
    c.lineWidth = lw;
    c.lineCap = 'round';
    c.strokeStyle = SHAPES.ink;
    c.stroke();
  } else {
    // triangle drop: a point-down triangle with a cobalt fill and a paper fleck
    const bob = Math.sin(t * 3 + x) * s * 0.04;
    c.beginPath();
    c.moveTo(-s * 0.62, -s * 0.48 + bob);
    c.lineTo(s * 0.62, -s * 0.48 + bob);
    c.lineTo(0, s * 0.72 + bob);
    c.closePath();
    cut(c, SHAPES.cobalt, { line: lw, shadow: sh });
    c.beginPath();
    c.moveTo(-s * 0.32, -s * 0.3 + bob);
    c.lineTo(-s * 0.12, -s * 0.3 + bob);
    c.lineTo(-s * 0.22, -s * 0.08 + bob);
    c.closePath();
    c.fillStyle = SHAPES.paper;
    c.fill();
  }
  c.restore();
}

/** Cached flat paper background with a few faint Bauhaus shapes in the margins. */
const bgCache = new Map<string, HTMLCanvasElement | null>();
function shapesBg(c: C2D, w: number, h: number): void {
  const key = `${w}x${h}`;
  let cv = bgCache.get(key);
  if (cv === undefined) {
    if (typeof document === 'undefined') cv = null;
    else {
      if (bgCache.size > 4) bgCache.clear();
      const el = document.createElement('canvas') as HTMLCanvasElement;
      el.width = Math.ceil(w * 2);
      el.height = Math.ceil(h * 2);
      const g = el.getContext('2d') as C2D | null;
      if (g) {
        g.scale(2, 2);
        paper(g, w, h, SHAPES.paper);
        g.globalAlpha = 0.12;
        g.fillStyle = SHAPES.mint;
        g.beginPath();
        g.arc(-20, h * 0.32, 90, 0, TAU);
        g.fill();
        g.fillStyle = SHAPES.sun;
        g.beginPath();
        g.arc(w + 10, h * 0.7, 80, Math.PI / 2, Math.PI * 1.5);
        g.fill();
        g.globalAlpha = 1;
      }
      cv = g ? el : null;
    }
    bgCache.set(key, cv);
  }
  if (cv) c.drawImage(cv, 0, 0, w, h);
  else {
    c.fillStyle = SHAPES.paper;
    c.fillRect(0, 0, w, h);
  }
}

/** Shapes banner: a colour bar wipes across, the words snap on it in condensed caps. k is age 0..1. */
export function wipeBanner(c: C2D, w: number, y: number, s: string, k: number, col: string, size = 42): void {
  if (k < 0 || k > 1 || !s) return;
  const inK = clamp(k / 0.25, 0, 1), outK = k > 0.8 ? (k - 0.8) / 0.2 : 0;
  c.font = `700 ${size}px ${HEAD}`;
  const tw0 = c.measureText(s.toUpperCase()).width;
  if (tw0 > w * 0.82) size *= (w * 0.82) / tw0;
  c.font = `700 ${size}px ${HEAD}`;
  const bw = Math.min(w - 16, c.measureText(s.toUpperCase()).width + size * 1.2), bh = size * 1.45;
  const wipe = easeOut(inK), gone = easeOut(outK);
  const x0 = w / 2 - bw / 2 + bw * gone, x1 = w / 2 - bw / 2 + bw * wipe;
  if (x1 <= x0) return;
  c.save();
  rectPath(c, x0, y - bh / 2, x1 - x0, bh);
  cut(c, col, { line: 4, shadow: 6 });
  c.beginPath();
  c.rect(x0, y - bh / 2 - 4, x1 - x0, bh + 8);
  c.clip();
  const sc = 0.8 + 0.2 * easeBack(clamp((k - 0.08) / 0.25, 0, 1));
  c.translate(w / 2, y);
  c.scale(sc, sc);
  say(c, s, 0, 2, size, SHAPES.paper, { shadow: SHAPES.ink, dx: 3 });
  c.restore();
}

class BloomView implements View {
  private ctx!: ViewCtx;
  private s: Snap | null = null;
  private sel: [number, number][] = [];
  private type = SUN;
  private off: () => void = () => {};
  private t = 0;
  private grow = new Map<number, number>(); // tile -> time it bloomed (for the pop)
  private clashAt = new Map<number, number>();
  private bannerAt = -9;
  private bannerText = '';
  private lastWave = -1;
  private geo = { x0: 0, y0: 0, cell: 0, w: 0, h: 0 };
  private flip = new Map<number, { from: number; at: number }>(); // tile -> its owner before it flipped

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, { down: (x, y) => this.tap(x, y) });
  }
  unmount(): void {
    this.off();
  }

  private tap(x: number, y: number): void {
    const s = this.s, g = this.geo;
    if (!s || s.ph !== 'plant') return;
    // seed type buttons
    const by = g.h - 118;
    if (y > by - 30 && y < by + 30) {
      const k = Math.floor((x / g.w) * 3);
      if (k >= 0 && k < 3) {
        this.type = k;
        this.ctx.sound.tap();
      }
      return;
    }
    const cx = Math.floor((x - g.x0) / g.cell), cy = Math.floor((y - g.y0) / g.cell);
    if (cx < 0 || cy < 0 || cx >= s.n || cy >= s.n) return;
    const i = cy * s.n + cx;
    const at = this.sel.findIndex((p) => p[0] === i);
    if (at >= 0) {
      if (this.sel[at][1] === this.type) this.sel.splice(at, 1);
      else this.sel[at][1] = this.type;
    } else if (s.own[i] === this.ctx.me) {
      this.ctx.sound.bad();
      return;
    } else {
      if (this.sel.length >= s.cap) this.sel.shift();
      this.sel.push([i, this.type]);
    }
    this.ctx.sound.pop(1 + this.sel.length * 0.15);
    this.ctx.sound.buzz(10);
    this.ctx.send({ sel: this.sel });
  }

  snap(d: unknown): void {
    const s = d as Snap;
    if (this.s && s.wave !== this.lastWave && s.ph === 'plant') {
      this.sel = [];
      this.bannerText = s.wave === WAVES - 1 ? 'Last wave!' : `Wave ${s.wave + 1}`;
      this.bannerAt = this.t;
    }
    if (s.ph === 'plant') this.lastWave = s.wave;
    if (this.s && this.s.own.length === s.own.length) {
      for (let i = 0; i < s.own.length; i++) if (s.own[i] !== this.s.own[i]) this.flip.set(i, { from: this.s.own[i], at: this.t });
    }
    if (!this.s) {
      this.bannerText = 'Plant your seeds';
      this.bannerAt = this.t;
    }
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; plant: [number, number, number][]; spread: [number, number, number][]; clash: number[]; flips?: [number, number, number][]; takes?: number };
    if (e.e !== 'bloom' || !this.s) return;
    const g = this.geo, n = this.s.n;
    const pos = (i: number) => [g.x0 + ((i % n) + 0.5) * g.cell, g.y0 + (((i / n) | 0) + 0.5) * g.cell];
    e.plant.forEach(([i, pid, type], k) => {
      this.grow.set(i, this.t + k * 0.05);
      const [x, y] = pos(i);
      setTimeout(() => this.ctx.fx.burst(x, y, TYPE_COL[type], 10, 140), k * 50);
      void pid;
    });
    e.spread.forEach(([i], k) => this.grow.set(i, this.t + 0.7 + k * 0.02));
    for (const i of e.clash) {
      this.clashAt.set(i, this.t);
      const [x, y] = pos(i);
      this.ctx.fx.burst(x, y, SHAPES.ink, 8, 180);
    }
    this.ctx.sound.whoosh();
    setTimeout(() => this.ctx.sound.pop(1.3), 700);
    const flips = e.flips ?? [];
    flips.forEach(([i, , type], k) => {
      this.grow.set(i, this.t + 0.45 + k * 0.06);
      const [x, y] = pos(i);
      setTimeout(() => this.ctx.fx.burst(x, y, TYPE_COL[type], 14, 200), 450 + k * 60);
    });
    this.ctx.fx.shake(flips.length ? 7 : 3);
    const mine = flips.filter(([, pid]) => pid === this.ctx.me).length;
    this.bannerText = flips.length ? (mine ? `Takeover! +${mine}` : `Takeover x${flips.length}!`) : e.takes ? 'Stolen!' : 'Bloom!';
    if (flips.length) setTimeout(() => this.ctx.sound.coin(), 500);
    this.bannerAt = this.t;
    this.sel = [];
  }

  frame(c: C2D, w: number, h: number, t: number): void {
    this.t = t;
    const ctx = this.ctx, s = this.s, me = playerById(ctx, ctx.me);
    shapesBg(c, w, h);
    if (!s) return;
    const n = s.n, cell = Math.floor(Math.min((w - 44) / n, (h - 260) / n)), gw = cell * n;
    const x0 = (w - gw) / 2, y0 = 70 + Math.max(0, (h - 260 - gw) / 2);
    this.geo = { x0, y0, cell, w, h };
    const now = ctx.clock();

    const leading = s.lead.includes(ctx.me);
    const head = s.ph === 'plant' ? (leading ? `Wave ${s.wave + 1}/${WAVES}: you lead, only ${s.cap} seeds` : `Wave ${s.wave + 1} of ${WAVES}: plant up to ${s.cap} seeds`) : 'Blooming…';
    if (leading && s.ph === 'plant') {
      c.font = `700 18px ${HEAD}`;
      const hw = Math.min(w - 12, c.measureText(head.toUpperCase()).width + 20);
      rectPath(c, w / 2 - hw / 2, 20, hw, 25);
      cut(c, SHAPES.sun, { line: 2.5, shadow: 3 });
    }
    c.font = `700 18px ${HEAD}`;
    say(c, head, w / 2, 33, Math.min(18, (18 * (w - 24)) / c.measureText(head.toUpperCase()).width), SHAPES.ink);
    if (s.ph === 'plant') {
      // time strip: a flat bar in my colour on an outlined track
      const k = clamp((s.ends - now) / PLANT_MS, 0, 1);
      c.fillStyle = SHAPES.ink;
      c.fillRect(0, 0, w, 8);
      c.fillStyle = k < 0.15 && Math.floor(t * 5) % 2 ? SHAPES.tomato : ink(me.color);
      c.fillRect(0, 0, w * k, 6);
    }

    // the garden: one big outlined plate with a hard shadow, then flat outlined tiles
    rectPath(c, x0 - 10, y0 - 10, gw + 20, gw + 20, 10);
    cut(c, '#CFC2A6', { line: 4, shadow: 8 });
    const pad = Math.max(2, cell * 0.06), tr = cell * 0.12, lw = Math.max(2, cell * 0.05);
    for (let i = 0; i < n * n; i++) {
      const x = x0 + (i % n) * cell, y = y0 + ((i / n) | 0) * cell, o = s.own[i];
      const pc = o >= 0 ? ink(playerById(ctx, o).color) : null;
      const picked = this.sel.some((p) => p[0] === i);
      // takeover / claim: the tile flips over on its vertical axis and shows its new colour on the back
      const fl = this.flip.get(i);
      let sx = 1, fill = pc ?? ((i + ((i / n) | 0)) % 2 ? SHAPES.paper : '#EAE2D2');
      let emblem = true;
      if (fl) {
        const st = Math.max(fl.at, this.grow.get(i) ?? 0), k = clamp((t - st) / 0.5, 0, 1);
        if (k < 1) {
          sx = Math.abs(Math.cos(k * Math.PI));
          if (k < 0.5) {
            fill = fl.from >= 0 ? ink(playerById(ctx, fl.from).color) : '#E7DFCF';
            emblem = false;
          }
          sx = Math.max(0.04, sx);
        } else this.flip.delete(i);
      }
      const lift = picked ? 3 : 0;
      c.save();
      c.translate(x + cell / 2, y + cell / 2 - lift);
      c.scale(sx, 1);
      rectPath(c, -cell / 2 + pad, -cell / 2 + pad, cell - pad * 2, cell - pad * 2, tr);
      cut(c, fill, { line: lw, shadow: pc || picked ? Math.max(2, cell * 0.07) + lift : Math.max(1, cell * 0.03) });
      if (!pc) {
        // bare soil: two short furrow bars
        c.fillStyle = 'rgba(20,20,20,0.13)';
        c.fillRect(-cell * 0.22, -cell * 0.1, cell * 0.44, cell * 0.06);
        c.fillRect(-cell * 0.22, cell * 0.08, cell * 0.44, cell * 0.06);
      }
      c.restore();
      const ca = this.clashAt.get(i);
      if (ca !== undefined && t - ca < 0.8) {
        // a clash: the tile is struck with a black X that shrinks away
        const k = 1 - (t - ca) / 0.8, cx = x + cell / 2, cy = y + cell / 2, r = cell * 0.36 * (0.6 + 0.4 * k);
        c.save();
        c.globalAlpha = k;
        c.lineWidth = lw * 1.6;
        c.lineCap = 'round';
        c.strokeStyle = SHAPES.ink;
        c.beginPath();
        c.moveTo(cx - r, cy - r);
        c.lineTo(cx + r, cy + r);
        c.moveTo(cx + r, cy - r);
        c.lineTo(cx - r, cy + r);
        c.stroke();
        c.restore();
      }
      if (o >= 0 && s.kind[i] >= 0 && emblem) {
        const g0 = this.grow.get(i);
        const gk = g0 === undefined ? 1 : clamp((t - g0) / 0.45, 0, 1);
        c.save();
        c.translate(x + cell / 2, y + cell / 2);
        c.scale(sx, 1);
        flower(c, 0, 0, cell * 0.4, s.kind[i], gk, t);
        c.restore();
      }
    }
    // my secret picks: marching outline plus a small emblem preview
    for (const [i, type] of this.sel) {
      const x = x0 + (i % n) * cell + cell / 2, y = y0 + ((i / n) | 0) * cell + cell / 2 - 3;
      c.save();
      c.setLineDash([5, 4]);
      c.lineDashOffset = -t * 20;
      c.strokeStyle = SHAPES.ink;
      c.lineWidth = 2.5;
      rectPath(c, x - cell / 2 + pad + 3, y - cell / 2 + pad + 3, cell - pad * 2 - 6, cell - pad * 2 - 6, tr * 0.7);
      c.stroke();
      c.restore();
      const pulse = 1 + 0.06 * Math.sin(t * 6);
      flower(c, x, y, cell * 0.3 * pulse, type, 1, t);
    }

    // seed buttons: three cut-out blocks; the chosen one sits lifted on its shadow
    const by = h - 118;
    for (let k = 0; k < 3; k++) {
      const bx = (w / 3) * (k + 0.5), on = this.type === k, bw = Math.min(96, w / 3 - 16), bh = 66;
      const lift = on ? 0 : 3;
      rectPath(c, bx - bw / 2 + lift, by - bh / 2 - 3 + lift, bw, bh, 10);
      cut(c, on ? TYPE_COL[k] : SHAPES.paper, { line: on ? 4 : 3, shadow: on ? 6 : 2 });
      flower(c, bx + lift, by - 13 + lift, on ? 19 : 17, k, 1, t);
      say(c, TYPE_NAME[k], bx + lift, by + 18 + lift, 14, k === RAIN && on ? SHAPES.paper : SHAPES.ink);
    }
    // the cycle as emblems: Sun > Leaf > Rain > Sun, then the rule
    const rule = 'Sun > Leaf > Rain > Sun · beat a rival tile to flip its patch';
    c.font = `700 14px ${HEAD}`;
    const rs = Math.min(14, (14 * (w - 20)) / c.measureText(rule.toUpperCase()).width);
    say(c, rule, w / 2, h - 66, rs, SHAPES.ink);

    // who has planted: small chaps, a crown on the leaders
    const ps = ctx.players;
    ps.forEach((p, i) => {
      const x = w / 2 + (i - (ps.length - 1) / 2) * 30, ready = s.ph === 'plant' && s.ready.includes(p.id);
      const y = 68 + (ready ? -2 + Math.sin(t * 6 + i) * 1 : 0);
      if (s.lead.includes(p.id)) {
        c.beginPath();
        c.moveTo(x - 7, y - 9);
        c.lineTo(x - 7, y - 17);
        c.lineTo(x - 3, y - 13);
        c.lineTo(x, y - 19);
        c.lineTo(x + 3, y - 13);
        c.lineTo(x + 7, y - 17);
        c.lineTo(x + 7, y - 9);
        c.closePath();
        cut(c, SHAPES.sun, { line: 2, shadow: 2 });
      }
      c.save();
      c.globalAlpha = ready || s.ph !== 'plant' ? 1 : 0.4;
      chap(c, x, y, 9, ink(p.color), t, { line: 2, shadow: 2 });
      c.restore();
    });
    scoreRow(c, ctx, s.scores, h - 34, w);
    wipeBanner(c, w, h * 0.45, this.bannerText, (t - this.bannerAt) / 1.3, ink(me.color));
    void mix;
  }
}

export const bloomClash: GameDef = {
  id: 'bloom',
  name: 'Bloom Clash',
  min: 2,
  max: 6,
  kind: 'Strategy',
  blurb: 'Plant secret seeds, bloom all at once, and flip rival patches. Most tiles wins.',
  how: ['Pick a seed type, tap up to 3 tiles. The leader gets 2', 'All bloom at once and spread. Sun > Leaf > Rain > Sun', 'Beat a rival tile and its whole patch of that type flips'],
  accent: '#3DDC97',
  host: () => new BloomHost(),
  view: () => new BloomView(),
};
