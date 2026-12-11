// Bloom Clash: a garden grid. Each wave everyone secretly plants up to three seeds; they all bloom at once
// and spread to the empty tiles next to them. Clashes go sun > leaf > rain > sun. Most tiles wins.
// Taking a rival's tile is a takeover: their linked patch of that type flips too. The leader plants one seed fewer.

import { TAU, bg, blob, clamp, easeBack, glow, hash, mix, rgba, rr, shade, stars, text, vignette, type C2D } from '../render/draw.ts';
import { rankByScore, type GameDef, type HostApi, type HostGame, type View, type ViewCtx, tieLine } from './api.ts';
import { banner, playerById, pointer, scoreRow, timeBar } from './kit.ts';

const WAVES = 6, PLANT_MS = 9000, BLOOM_MS = 3200, MAX_SEEDS = 3, TAKEOVER_MAX = 6;
export const SUN = 0, LEAF = 1, RAIN = 2;
const TYPE_COL = ['#FFD23F', '#3DDC97', '#4CC9F0'];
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
  c.save();
  c.translate(x, y);
  const sway = Math.sin(t * 2 + x * 0.05) * 0.08;
  c.rotate(sway);
  if (type === SUN) {
    for (let i = 0; i < 10; i++) {
      c.save();
      c.rotate((i / 10) * TAU + t * 0.3);
      c.fillStyle = i % 2 ? '#FFD23F' : '#FF9F1C';
      c.beginPath();
      c.ellipse(0, -s * 0.55, s * 0.18, s * 0.38, 0, 0, TAU);
      c.fill();
      c.restore();
    }
    const g2 = c.createRadialGradient(-s * 0.1, -s * 0.1, 1, 0, 0, s * 0.35);
    g2.addColorStop(0, '#a0522d');
    g2.addColorStop(1, '#5a2a10');
    c.fillStyle = g2;
    c.beginPath();
    c.arc(0, 0, s * 0.33, 0, TAU);
    c.fill();
  } else if (type === LEAF) {
    for (const k of [-1, 1]) {
      c.save();
      c.rotate(k * 0.7);
      const lg = c.createLinearGradient(0, 0, 0, -s);
      lg.addColorStop(0, '#1e8a5a');
      lg.addColorStop(1, '#7dffb8');
      c.fillStyle = lg;
      c.beginPath();
      c.moveTo(0, s * 0.2);
      c.quadraticCurveTo(s * 0.5, -s * 0.4, 0, -s * 0.85);
      c.quadraticCurveTo(-s * 0.5, -s * 0.4, 0, s * 0.2);
      c.fill();
      c.strokeStyle = 'rgba(255,255,255,.4)';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(0, s * 0.1);
      c.lineTo(0, -s * 0.7);
      c.stroke();
      c.restore();
    }
  } else {
    for (let i = 0; i < 5; i++) {
      c.save();
      c.rotate((i / 5) * TAU);
      const dg = c.createLinearGradient(0, 0, 0, -s * 0.7);
      dg.addColorStop(0, '#2a7fd4');
      dg.addColorStop(1, '#9be7ff');
      c.fillStyle = dg;
      c.beginPath();
      c.moveTo(0, 0);
      c.bezierCurveTo(s * 0.35, -s * 0.3, s * 0.2, -s * 0.6, 0, -s * 0.72);
      c.bezierCurveTo(-s * 0.2, -s * 0.6, -s * 0.35, -s * 0.3, 0, 0);
      c.fill();
      c.restore();
    }
    c.fillStyle = '#fff';
    c.beginPath();
    c.arc(0, 0, s * 0.14, 0, TAU);
    c.fill();
  }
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
      this.ctx.fx.burst(x, y, '#ffffff', 8, 180);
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
    bg(c, w, h, '#2f6b4a', '#173d2c', '#08160f');
    stars(c, w, h, 14, t, 9);
    if (!s) return;
    const n = s.n, cell = Math.floor(Math.min((w - 44) / n, (h - 260) / n)), gw = cell * n;
    const x0 = (w - gw) / 2, y0 = 70 + Math.max(0, (h - 260 - gw) / 2);
    this.geo = { x0, y0, cell, w, h };
    const now = ctx.clock();

    const leading = s.lead.includes(ctx.me);
    text(c, s.ph === 'plant' ? (leading ? `Wave ${s.wave + 1}/${WAVES}: you lead, only ${s.cap} seeds` : `Wave ${s.wave + 1} of ${WAVES}: plant up to ${s.cap} seeds`) : 'Blooming…', w / 2, 38, 16, leading && s.ph === 'plant' ? '#FFD23F' : '#fff', { weight: 600, shadow: true });
    if (s.ph === 'plant') timeBar(c, w, (s.ends - now) / PLANT_MS, me.color);

    // soil
    // a wooden planter with grass growing around its rim
    c.save();
    c.shadowColor = 'rgba(0,0,0,.45)';
    c.shadowBlur = 22;
    c.shadowOffsetY = 10;
    rr(c, x0 - 12, y0 - 12, gw + 24, gw + 24, 20);
    c.fillStyle = '#7a4a24';
    c.fill();
    c.restore();
    rr(c, x0 - 12, y0 - 12, gw + 24, gw + 24, 20);
    c.strokeStyle = '#a8703c';
    c.lineWidth = 2;
    c.stroke();
    rr(c, x0 - 6, y0 - 6, gw + 12, gw + 12, 16);
    c.fillStyle = '#3b2416';
    c.fill();
    for (let k = 0; k < 46; k++) {
      const side = k % 4, f = hash(k * 5 + 1), sway = Math.sin(t * 2 + k) * 2;
      const gx = side < 2 ? x0 - 12 + f * (gw + 24) : side === 2 ? x0 - 12 : x0 + gw + 12;
      const gy = side === 0 ? y0 - 12 : side === 1 ? y0 + gw + 12 : y0 - 12 + f * (gw + 24);
      const len = 7 + hash(k * 3) * 8;
      c.strokeStyle = k % 3 ? '#5fd38a' : '#3fae6a';
      c.lineWidth = 2.2;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(gx, gy);
      c.quadraticCurveTo(gx + sway, gy - len * 0.6, gx + sway * 1.8 + (hash(k) - 0.5) * 6, gy - len);
      c.stroke();
    }
    for (let i = 0; i < n * n; i++) {
      const x = x0 + (i % n) * cell, y = y0 + ((i / n) | 0) * cell, o = s.own[i];
      const pc = o >= 0 ? playerById(ctx, o).color : null;
      const lift = this.sel.some((p) => p[0] === i) ? 2 : 0;
      rr(c, x + 2, y + 2 - lift, cell - 4, cell - 4, cell * 0.22);
      const tg = c.createLinearGradient(0, y, 0, y + cell);
      tg.addColorStop(0, pc ? shade(pc, -0.05) : (i + ((i / n) | 0)) % 2 ? '#6b4a2e' : '#634329');
      tg.addColorStop(1, pc ? shade(pc, -0.45) : '#4a3120');
      c.fillStyle = tg;
      c.fill();
      if (!pc) {
        // furrows and a pebble in bare soil
        c.strokeStyle = 'rgba(30,16,8,.45)';
        c.lineWidth = 1.5;
        for (const fy of [0.38, 0.62]) {
          c.beginPath();
          c.moveTo(x + cell * 0.22, y + cell * fy);
          c.quadraticCurveTo(x + cell * 0.5, y + cell * (fy + 0.06), x + cell * 0.78, y + cell * fy);
          c.stroke();
        }
        if (hash(i + 3) > 0.6) {
          c.fillStyle = 'rgba(200,180,150,.35)';
          c.beginPath();
          c.ellipse(x + cell * (0.25 + hash(i) * 0.5), y + cell * 0.8, cell * 0.06, cell * 0.04, 0, 0, TAU);
          c.fill();
        }
      }
      if (pc) {
        c.strokeStyle = rgba('#ffffff', 0.25);
        c.lineWidth = 1;
        c.stroke();
      }
      const ca = this.clashAt.get(i);
      if (ca !== undefined && t - ca < 0.8) {
        c.strokeStyle = rgba('#ffffff', 1 - (t - ca) / 0.8);
        c.lineWidth = 3;
        rr(c, x + 2, y + 2, cell - 4, cell - 4, cell * 0.22);
        c.stroke();
      }
      if (o >= 0 && s.kind[i] >= 0) {
        const g0 = this.grow.get(i);
        const gk = g0 === undefined ? 1 : clamp((t - g0) / 0.45, 0, 1);
        flower(c, x + cell / 2, y + cell / 2, cell * 0.42, s.kind[i], gk, t);
      }
    }
    // my secret picks
    for (const [i, type] of this.sel) {
      const x = x0 + (i % n) * cell + cell / 2, y = y0 + ((i / n) | 0) * cell + cell / 2;
      glow(c, x, y, cell * 0.9, TYPE_COL[type], 0.6 + 0.2 * Math.sin(t * 6));
      c.save();
      c.globalAlpha = 0.85;
      c.setLineDash([4, 4]);
      c.lineDashOffset = -t * 20;
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      rr(c, x - cell / 2 + 4, y - cell / 2 + 4, cell - 8, cell - 8, cell * 0.2);
      c.stroke();
      c.restore();
      c.fillStyle = TYPE_COL[type];
      c.beginPath();
      c.arc(x, y, cell * 0.14, 0, TAU);
      c.fill();
    }

    // seed buttons
    const by = h - 118;
    for (let k = 0; k < 3; k++) {
      const bx = (w / 3) * (k + 0.5), on = this.type === k, r = on ? 26 : 22;
      if (on) glow(c, bx, by, 60, TYPE_COL[k], 0.7);
      c.fillStyle = on ? rgba(TYPE_COL[k], 0.35) : 'rgba(0,0,0,.3)';
      c.beginPath();
      c.arc(bx, by, r + 6, 0, TAU);
      c.fill();
      flower(c, bx, by, r, k, 1, t);
      text(c, TYPE_NAME[k], bx, by + 40, 13, on ? '#fff' : 'rgba(255,255,255,.6)', { weight: 600 });
    }
    text(c, 'Sun > Leaf > Rain > Sun · beat a rival tile to flip its patch', w / 2, h - 56, 12, 'rgba(255,255,255,.6)');

    // who has planted
    const ps = ctx.players;
    ps.forEach((p, i) => {
      const x = w / 2 + (i - (ps.length - 1) / 2) * 30, ready = s.ph === 'plant' && s.ready.includes(p.id);
      if (s.lead.includes(p.id)) {
        glow(c, x, 64, 22, '#FFD23F', 0.7);
        c.fillStyle = '#FFD23F';
        c.beginPath();
        c.moveTo(x - 6, 52);
        c.lineTo(x - 6, 47);
        c.lineTo(x - 3, 50);
        c.lineTo(x, 45);
        c.lineTo(x + 3, 50);
        c.lineTo(x + 6, 47);
        c.lineTo(x + 6, 52);
        c.fill();
      }
      blob(c, x, 64 + (ready ? -2 : 0), 9, p.color, t, { seed: i, eyes: true, shadow: false, alpha: ready ? 1 : 0.4 });
    });
    scoreRow(c, ctx, s.scores, h - 34, w);
    vignette(c, w, h, 0.35);
    banner(c, w, h * 0.45, this.bannerText, (t - this.bannerAt) / 1.3, '#fff', 42);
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
