// Beat Thieves: a risograph-printed dance floor (Print theme). Move one tile per beat, on the beat, to paint tiles your colour.
// Miss the beat (or skip two) and your streak drops. A streak of 8 gives a wide brush that paints three tiles.
// Land on a rival on the beat to steal half their streak and repaint their tile. The last 24 beats are Fever:
// faster, everyone paints wide, and a steal takes the whole streak.

import { TAU, clamp, mix, rr, type C2D } from '../render/draw.ts';
import { PRINT, ROUND, circlePath, halftone, ink, paper, riso, say } from '../render/theme.ts';
import { rankByScore, type GameDef, type HostApi, type HostGame, type View, type ViewCtx, tieLine } from './api.ts';
import { banner, playerById, pointer, scoreRow } from './kit.ts';

const BEATS = 128, WINDOW = 150, LEAD = 2400, WIDE = 8;
/** Tempo changes: from beat k on, the period in ms. The last stage is Fever. */
const TEMPO: [number, number][] = [[56, 470], [104, 400]];
export const FEVER = 104;
const DIRS: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

interface Snap { start: number; period: number; beats: number; fever: number; wide: number; n: number; tiles: number[]; pos: Record<number, number>; streak: Record<number, number>; best: Record<number, number>; beat: number; scores: Record<number, number> }

class BeatHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private n = 7;
  private tiles: number[] = [];
  private pos = new Map<number, number>();
  private streak = new Map<number, number>();
  private best = new Map<number, number>();
  private queued = new Map<number, Map<number, number>>(); // beat -> player -> dir
  private start = 0;
  private period = 560;
  private resolved = -1;
  private finished = false;
  private lastBeat = new Map<number, number>(); // the last beat each player tapped on time

  init(players: number[], _seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.n = players.length <= 4 ? 7 : 8;
    this.tiles = new Array(this.n * this.n).fill(-1);
    const n = this.n, spots = [0, n * n - 1, n - 1, n * (n - 1), Math.floor(n / 2), n * n - 1 - Math.floor(n / 2)];
    players.forEach((p, i) => {
      this.pos.set(p, spots[i % spots.length]);
      this.tiles[spots[i % spots.length]] = p;
      this.streak.set(p, 0);
      this.best.set(p, 0);
      this.lastBeat.set(p, 0);
    });
    this.start = api.now() + LEAD;
  }

  private beatTime(k: number): number {
    return this.start + k * this.period;
  }

  input(pid: number, d: unknown): void {
    const o = d as { dir?: number; at?: number };
    if (!Number.isInteger(o?.dir) || o.dir! < 0 || o.dir! > 3 || typeof o.at !== 'number') return;
    // the tap's time on the host clock, as the phone measured it (trusted: it's a party game)
    const at = Math.min(o.at, this.api.now() + 50);
    const k = Math.round((at - this.start) / this.period);
    if (k < 0 || k >= BEATS) return;
    const off = Math.abs(at - this.beatTime(k));
    if (off > WINDOW) {
      if ((this.streak.get(pid) ?? 0) > 0) this.api.emit({ e: 'miss', id: pid });
      this.streak.set(pid, 0);
      return;
    }
    this.lastBeat.set(pid, Math.max(this.lastBeat.get(pid) ?? 0, k));
    if (k <= this.resolved) {
      // arrived after its beat was settled: apply on the spot
      this.move(pid, o.dir!, k);
      return;
    }
    const q = this.queued.get(k) ?? this.queued.set(k, new Map()).get(k)!;
    if (!q.has(pid)) q.set(pid, o.dir!);
  }

  /** The tile a step lands on, or -1 off the floor. */
  private target(pid: number, dir: number): number {
    const n = this.n, from = this.pos.get(pid)!, nx = (from % n) + DIRS[dir][0], ny = ((from / n) | 0) + DIRS[dir][1];
    return nx < 0 || ny < 0 || nx >= n || ny >= n ? -1 : ny * n + nx;
  }

  /** Settle one beat's steps all at once, from where everyone stood, so tapping first gives no edge. */
  private settle(q: Map<number, number>, k: number): void {
    const plan = new Map<number, number>();
    for (const [p, dir] of q) {
      const to = this.target(p, dir);
      if (to >= 0) plan.set(p, to);
    }
    // two dancers stepping onto one tile: the bigger streak takes it, the other is blocked (a tie blocks both)
    const byTo = new Map<number, number[]>();
    for (const [p, to] of plan) (byTo.get(to) ?? byTo.set(to, []).get(to)!).push(p);
    for (const [, ps] of byTo) {
      if (ps.length < 2) continue;
      const top = Math.max(...ps.map((p) => this.streak.get(p) ?? 0)), win = ps.filter((p) => (this.streak.get(p) ?? 0) === top);
      for (const p of ps) {
        if (win.length === 1 && p === win[0]) continue;
        plan.delete(p);
        const st = (this.streak.get(p) ?? 0) + 1;
        this.streak.set(p, st);
        this.best.set(p, Math.max(this.best.get(p) ?? 0, st));
        this.api.emit({ e: 'block', id: p, at: this.pos.get(p) });
      }
    }
    // stepping onto someone who stays put robs them; someone who stepped away on the same beat dodged
    for (const [p] of plan) this.move(p, q.get(p)!, k, plan);
  }

  private move(pid: number, dir: number, k: number, plan?: Map<number, number>): void {
    const n = this.n, from = this.pos.get(pid)!;
    const to = this.target(pid, dir);
    if (to < 0) return;
    const nx = to % n, ny = (to / n) | 0;
    const victim = [...this.pos.entries()].find(([p, at]) => p !== pid && at === to && !plan?.has(p))?.[0];
    const fever = k >= FEVER;
    let st = (this.streak.get(pid) ?? 0) + 1;
    this.streak.set(pid, st);
    if (victim !== undefined) {
      // in Fever a steal takes the whole streak
      const vs = this.streak.get(victim) ?? 0, take = fever ? vs : Math.ceil(vs / 2);
      this.streak.set(victim, vs - take);
      st += take;
      this.streak.set(pid, st);
      // the victim is knocked to a free tile next door, or stays put if boxed in
      const vx = to % n, vy = (to / n) | 0;
      const taken = new Set([...this.pos.values(), ...(plan?.values() ?? [])]);
      const free = DIRS.map(([dx, dy]) => [vx + dx, vy + dy]).filter(([a, b]) => a >= 0 && b >= 0 && a < n && b < n && !taken.has(b * n + a) && b * n + a !== from);
      const spot = free.length ? free[0][1] * n + free[0][0] : from;
      this.pos.set(victim, spot);
      this.api.emit({ e: 'steal', id: pid, from: victim, take, to: spot });
    }
    this.best.set(pid, Math.max(this.best.get(pid) ?? 0, st));
    this.pos.set(pid, to);
    this.tiles[to] = pid;
    // a wide brush also paints the two tiles beside the step
    const wide = fever || st >= WIDE;
    if (wide) {
      const [px, py] = DIRS[(dir + 1) % 4];
      for (const sgn of [-1, 1]) {
        const ax = nx + px * sgn, ay = ny + py * sgn;
        if (ax >= 0 && ay >= 0 && ax < n && ay < n) this.tiles[ay * n + ax] = pid;
      }
    }
    this.api.emit({ e: 'step', id: pid, k, at: to, dir, wide: wide ? 1 : 0 });
  }

  tick(_dt: number, now: number): void {
    if (this.finished) return;
    // settle each beat a moment after it, once on-time taps have arrived
    while (this.resolved + 1 < BEATS && now >= this.beatTime(this.resolved + 1) + WINDOW + 30) {
      const k = ++this.resolved, q = this.queued.get(k);
      if (q) this.settle(q, k);
      this.queued.delete(k);
      // standing still for two beats drops your streak
      for (const p of this.players) {
        if (k - (this.lastBeat.get(p) ?? 0) >= 2 && (this.streak.get(p) ?? 0) > 0) {
          this.streak.set(p, 0);
          this.api.emit({ e: 'miss', id: p });
        }
      }
      // the tempo picks up, then Fever
      const step = TEMPO.find(([at]) => at === k + 1);
      if (step) {
        const t = this.beatTime(k + 1);
        this.period = step[1];
        this.start = t - (k + 1) * this.period;
        this.api.emit({ e: k + 1 === FEVER ? 'fever' : 'faster' });
      }
    }
    if (now > this.beatTime(BEATS) + 600) this.finished = true;
  }

  /** Tiles owned, plus a quarter of your best streak (at most 10). */
  private scores(): Map<number, number> {
    const m = new Map(this.players.map((p) => [p, Math.min(10, Math.floor((this.best.get(p) ?? 0) / 4))]));
    for (const o of this.tiles) if (o >= 0) m.set(o, (m.get(o) ?? 0) + 1);
    return m;
  }

  snapshot(): Snap {
    return { start: this.start, period: this.period, beats: BEATS, fever: FEVER, wide: WIDE, n: this.n, tiles: this.tiles, pos: Object.fromEntries(this.pos), streak: Object.fromEntries(this.streak), best: Object.fromEntries(this.best), beat: this.resolved, scores: Object.fromEntries(this.scores()) };
  }

  done() {
    if (!this.finished) return null;
    const s = this.scores(), ranks = rankByScore(s);
    return { ranks, line: tieLine(ranks, this.api.name) ?? `${this.api.name(ranks[0].id)} owned the floor` };
  }
}

/** A flat riso cut-out dancer: ink disc, halftone shade on one side, slipped outline plate, round eyes. */
function risoDancer(c: C2D, x: number, y: number, r: number, col: string, t: number, seed: number, squash: number, open: boolean): void {
  c.save();
  c.translate(x, y);
  c.scale(1 + squash, 1 - squash);
  // the slipped key plate: the outline prints a few px off the colour
  circlePath(c, 0, 0, r);
  c.fillStyle = col;
  c.fill();
  c.save();
  c.clip();
  const p = halftone(c, PRINT.ink, 5, 0.3);
  if (p) {
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = p;
    c.beginPath();
    c.arc(r * 0.55, r * 0.6, r * 1.05, 0, TAU);
    c.fill();
  }
  c.restore();
  circlePath(c, r * 0.07, r * 0.05, r);
  c.lineWidth = Math.max(2, r * 0.11);
  c.strokeStyle = PRINT.ink;
  c.stroke();
  const blink = Math.sin(t * 1.7 + seed * 3.1) > 0.985;
  for (const s of [-1, 1]) {
    const ex = s * r * 0.3, ey = -r * 0.1;
    c.fillStyle = PRINT.paper;
    c.beginPath();
    c.ellipse(ex, ey, r * 0.19, blink ? r * 0.04 : r * 0.24, 0, 0, TAU);
    c.fill();
    if (!blink) {
      c.fillStyle = PRINT.ink;
      c.beginPath();
      c.arc(ex, ey + r * 0.05, r * 0.1, 0, TAU);
      c.fill();
    }
  }
  c.strokeStyle = PRINT.ink;
  c.lineWidth = Math.max(1.5, r * 0.08);
  c.beginPath();
  if (open) c.ellipse(0, r * 0.4, r * 0.13, r * 0.11, 0, 0, TAU);
  else c.arc(0, r * 0.28, r * 0.2, 0.2 * Math.PI, 0.8 * Math.PI);
  c.stroke();
  c.restore();
}

/** A stamped ring: lands big and thick, settles to size and thins out; pink copy slipped behind the key ink. */
function stampRing(c: C2D, x: number, y: number, r: number, k: number, col: string, width: number): void {
  if (k >= 1) return;
  const land = Math.min(1, k / 0.22), over = 1 + 0.28 * Math.pow(1 - land, 3) - 0.05 * Math.sin(land * Math.PI);
  const lw = width * (1 - k * 0.85);
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.lineWidth = lw;
  c.strokeStyle = PRINT.pink;
  c.beginPath();
  c.arc(x + 3, y + 2, r * over, 0, TAU);
  c.stroke();
  c.strokeStyle = col;
  c.beginPath();
  c.arc(x, y, r * over, 0, TAU);
  c.stroke();
  c.restore();
}

class BeatView implements View {
  private ctx!: ViewCtx;
  private s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private shown = new Map<number, [number, number]>();
  private hopAt = new Map<number, number>();
  private paintAt = new Map<number, number>();
  private scheduled = -1;
  private tapFeedback: { at: number; ok: boolean } | null = null;
  private bannerAt = -9;
  private bannerText = '';
  private posterAt = -9;
  private posterText = '';
  private posterBoth = false;
  private geo = { x0: 0, y0: 0, cell: 0, w: 0, h: 0, pad: 0 };
  private swipe: [number, number, number] | null = null;
  private lastSentBeat = -1;
  private floor: HTMLCanvasElement | null = null;
  private floorKey = '';

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, {
      down: (x, y) => {
        const at = ctx.clock(), g = this.geo;
        // the pad: four arrows round a centre
        if (y > g.pad - 80) {
          const dx = x - g.w / 2, dy = y - g.pad;
          const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
          this.go(dir, at);
        } else this.swipe = [x, y, at];
      },
      up: (x, y) => {
        if (!this.swipe) return;
        const [sx, sy, at] = this.swipe;
        this.swipe = null;
        const dx = x - sx, dy = y - sy;
        if (Math.hypot(dx, dy) < 18) return;
        this.go(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0, at);
      },
    });
  }
  unmount(): void {
    this.off();
  }

  private go(dir: number, at: number): void {
    const s = this.s;
    if (!s) return;
    const k = Math.round((at - s.start) / s.period), ok = Math.abs(at - (s.start + k * s.period)) <= WINDOW;
    if (ok && k === this.lastSentBeat) return; // one move per beat
    if (ok) this.lastSentBeat = k;
    this.ctx.send({ dir, at: Math.round(at) });
    this.tapFeedback = { at: this.t, ok };
    this.ctx.sound.buzz(ok ? 12 : 40);
    if (!ok) this.ctx.sound.bad();
  }

  snap(d: unknown): void {
    if (!this.s) {
      this.bannerText = 'move on the beat!';
      this.bannerAt = this.t;
    }
    this.s = d as Snap;
  }

  private col(id: number): string {
    return ink(playerById(this.ctx, id).color);
  }

  ev(d: unknown): void {
    const e = d as { e: string; id: number; from: number; take: number; at: number; to: number; dir: number; wide: number };
    const g = this.geo, n = this.s?.n ?? 7;
    const xy = (i: number) => [g.x0 + ((i % n) + 0.5) * g.cell, g.y0 + (((i / n) | 0) + 0.5) * g.cell];
    if (e.e === 'step') {
      this.hopAt.set(e.id, this.t);
      this.paintAt.set(e.at, this.t);
      if (e.wide) {
        const [px, py] = DIRS[(e.dir + 1) % 4], x = e.at % n, y = (e.at / n) | 0;
        for (const sgn of [-1, 1]) {
          const ax = x + px * sgn, ay = y + py * sgn;
          if (ax >= 0 && ay >= 0 && ax < n && ay < n) this.paintAt.set(ay * n + ax, this.t);
        }
      }
      if (e.id === this.ctx.me) {
        const [x, y] = xy(e.at);
        this.ctx.fx.burst(x, y, this.col(e.id), 8, 120);
      }
    } else if (e.e === 'steal') {
      const [x, y] = xy(e.to);
      this.ctx.fx.ringAt(x, y, PRINT.ink, 60);
      this.ctx.fx.float(`+${e.take}`, x, y - 20, this.col(e.id));
      if (e.id === this.ctx.me || e.from === this.ctx.me) {
        this.ctx.sound.hit();
        this.ctx.fx.shake(6);
        this.bannerText = e.id === this.ctx.me ? `stole ×${e.take}!` : `robbed of ×${e.take}!`;
        this.bannerAt = this.t;
      }
    } else if (e.e === 'block') {
      this.hopAt.set(e.id, this.t);
      if (e.id === this.ctx.me) {
        this.bannerText = 'blocked: bigger streak wins';
        this.bannerAt = this.t;
        this.ctx.fx.shake(3);
      }
    } else if (e.e === 'miss' && e.id === this.ctx.me) {
      this.bannerText = 'streak lost';
      this.bannerAt = this.t;
    } else if (e.e === 'fever') {
      this.posterText = 'fever!';
      this.posterBoth = true;
      this.posterAt = this.t;
      this.bannerText = 'everyone paints wide';
      this.bannerAt = this.t + 0.7;
      this.ctx.fx.shake(8);
      this.ctx.sound.win();
    } else if (e.e === 'faster') {
      this.posterText = 'faster!';
      this.posterBoth = false;
      this.posterAt = this.t;
    }
  }

  /** The printed floor, redrawn only when a tile changes hands: riso tiles that bleed and overprint where colours meet. */
  private paintFloor(s: Snap, cell: number): HTMLCanvasElement | null {
    const n = s.n, key = `${cell}:${s.tiles.join(',')}`;
    if (key === this.floorKey) return this.floor;
    if (typeof document === 'undefined') return null;
    const m = 12, gw = cell * n, d = 2;
    const cv = this.floor ?? document.createElement('canvas');
    cv.width = Math.round((gw + m * 2) * d);
    cv.height = Math.round((gw + m * 2) * d);
    const c = cv.getContext('2d') as unknown as C2D | null;
    if (!c) return null;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, gw + m * 2, gw + m * 2);
    c.translate(m, m);
    // the floor's printed bed: cream, a faint blue halftone on every other tile
    const dots = halftone(c, PRINT.blue, 6, 0.16);
    for (let i = 0; i < n * n; i++) {
      const x = (i % n) * cell, y = ((i / n) | 0) * cell;
      c.fillStyle = PRINT.paper;
      c.fillRect(x, y, cell, cell);
      if (dots && (i + ((i / n) | 0)) % 2 === 0 && s.tiles[i] < 0) {
        c.fillStyle = dots;
        c.fillRect(x + 3, y + 3, cell - 6, cell - 6);
      }
    }
    // owned tiles: flat ink, multiplied; each bleeds a little toward a rival's tile so the seam overprints
    const b = Math.max(3, cell * 0.08);
    c.save();
    c.globalCompositeOperation = 'multiply';
    for (let i = 0; i < n * n; i++) {
      const o = s.tiles[i];
      if (o < 0) continue;
      const tx = i % n, ty = (i / n) | 0, x = tx * cell, y = ty * cell;
      const other = (ax: number, ay: number) => ax >= 0 && ay >= 0 && ax < n && ay < n && s.tiles[ay * n + ax] >= 0 && s.tiles[ay * n + ax] !== o;
      const l = other(tx - 1, ty) ? b : 0, r = other(tx + 1, ty) ? b : 0, u = other(tx, ty - 1) ? b : 0, dn = other(tx, ty + 1) ? b : 0;
      const col = this.col(o);
      c.fillStyle = col;
      c.fillRect(x + 1 - l, y + 1 - u, cell - 2 + l + r, cell - 2 + u + dn);
      // halftone shade in the lower corner, its plate slipped a touch
      const p = halftone(c, PRINT.ink, 5, 0.22);
      if (p) {
        c.fillStyle = p;
        c.beginPath();
        c.moveTo(x + cell + 1, y + cell * 0.45 + 2);
        c.lineTo(x + cell + 1, y + cell + 1);
        c.lineTo(x + cell * 0.45 + 2, y + cell + 1);
        c.closePath();
        c.fill();
      }
    }
    c.restore();
    // a printed key line round each tile and a heavy frame with its pink copy slipped
    c.strokeStyle = PRINT.ink;
    c.lineWidth = 1;
    c.globalAlpha = 0.25;
    c.beginPath();
    for (let k = 1; k < n; k++) {
      c.moveTo(k * cell + 0.5, 0);
      c.lineTo(k * cell + 0.5, gw);
      c.moveTo(0, k * cell + 0.5);
      c.lineTo(gw, k * cell + 0.5);
    }
    c.stroke();
    c.globalAlpha = 1;
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.lineWidth = 4;
    c.strokeStyle = PRINT.pink;
    c.strokeRect(-2 + 5, -2 + 4, gw + 4, gw + 4);
    c.restore();
    c.lineWidth = 4;
    c.strokeStyle = PRINT.ink;
    c.strokeRect(-2, -2, gw + 4, gw + 4);
    this.floor = cv;
    this.floorKey = key;
    return cv;
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    const ctx = this.ctx, s = this.s;
    const now = ctx.clock();
    const beatF = s ? (now - s.start) / s.period : 0, ph = ((beatF % 1) + 1) % 1, on = !!s && now >= s.start - 50;
    const pulse = on ? Math.pow(1 - ph, 3) : 0;
    const fever = !!s && s.beat + 1 >= s.fever;
    paper(c, w, h, PRINT.paper);
    if (!s) return;
    // schedule beat sounds a little ahead on the audio clock
    const next = Math.ceil((now - s.start) / s.period);
    if (next > this.scheduled && next < s.beats && next >= 0) {
      const due = s.start + next * s.period - now;
      if (due < 120) {
        this.ctx.sound.beat(this.ctx.sound.now() + Math.max(0, due) / 1000, next % 4 === 0);
        this.scheduled = next;
      }
    }
    const n = s.n, cell = Math.floor(Math.min((w - 28) / n, (h - 300) / n)), gw = cell * n;
    const x0 = (w - gw) / 2, y0 = 84;
    this.geo = { x0, y0, cell, w, h, pad: Math.min(h - 95, y0 + gw + 120) };

    // Fever: the bed behind the floor turns into a pink and yellow overprinted poster band
    if (fever) {
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = PRINT.yellow;
      c.fillRect(0, y0 - 18, w, gw + 36);
      c.fillStyle = PRINT.pink;
      c.beginPath();
      c.moveTo(0, y0 + gw * 0.55 + 18);
      c.lineTo(w, y0 + gw * 0.25);
      c.lineTo(w, y0 + gw + 18);
      c.lineTo(0, y0 + gw + 18);
      c.closePath();
      c.fill();
      c.restore();
    }
    // a big stamped ring behind the floor on every downbeat of the bar
    const bar = Math.floor(beatF);
    if (on && bar % 4 === 0 && ph < 0.6) {
      // the downbeat stamps a frame round the floor: lands wide, settles in and thins away
      const k = ph / 0.6, land = Math.min(1, k / 0.25), g = 4 + 8 * Math.pow(1 - land, 3) + 4 * land;
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.lineWidth = 8 * (1 - k) + 1;
      c.strokeStyle = PRINT.pink;
      c.strokeRect(x0 - g + 4, y0 - g + 3, gw + g * 2, gw + g * 2);
      c.strokeStyle = PRINT.blue;
      c.strokeRect(x0 - g, y0 - g, gw + g * 2, gw + g * 2);
      c.restore();
    }

    // the floor (cached), then fresh paint stamping in
    const fl = this.paintFloor(s, cell);
    if (fl) c.drawImage(fl, x0 - 12, y0 - 12, gw + 24, gw + 24);
    for (const [i, at] of this.paintAt) {
      const k = (t - at) / 0.35;
      if (k >= 1) {
        this.paintAt.delete(i);
        continue;
      }
      const o = s.tiles[i];
      if (o < 0) continue;
      // the stamp coming down: the tile's own ink lands oversized and settles onto the floor
      const sc = 1 + 0.3 * Math.pow(1 - k, 3), x = x0 + ((i % n) + 0.5) * cell, y = y0 + (((i / n) | 0) + 0.5) * cell, hs = (cell / 2 - 2) * sc;
      c.save();
      c.globalAlpha = 1 - k;
      c.fillStyle = this.col(o);
      c.fillRect(x - hs, y - hs, hs * 2, hs * 2);
      c.globalAlpha = 1;
      c.lineWidth = 2 * (1 - k);
      c.strokeStyle = PRINT.ink;
      c.strokeRect(x - hs, y - hs, hs * 2, hs * 2);
      c.restore();
    }
    // dancers
    for (const p of ctx.players) {
      const i = s.pos[p.id];
      if (i === undefined) continue;
      const col = ink(p.color);
      const tx = x0 + ((i % n) + 0.5) * cell, ty = y0 + (((i / n) | 0) + 0.5) * cell;
      const sh = this.shown.get(p.id) ?? [tx, ty];
      const k = 1 - Math.exp(-22 * dt);
      sh[0] = mix(sh[0], tx, k);
      sh[1] = mix(sh[1], ty, k);
      this.shown.set(p.id, sh);
      const hop = this.hopAt.has(p.id) ? Math.max(0, Math.sin(clamp((t - this.hopAt.get(p.id)!) / 0.18, 0, 1) * Math.PI)) : 0;
      const stw = s.streak[p.id] ?? 0;
      // the floor shadow: a flat ink ellipse that shrinks as the dancer hops
      c.fillStyle = PRINT.ink;
      c.beginPath();
      c.ellipse(sh[0] + 2, sh[1] + cell * 0.32, cell * 0.3 * (1 - hop * 0.3), cell * 0.08, 0, 0, TAU);
      c.fill();
      if (stw >= s.wide || fever) {
        // wide brush: a printed bar under the dancer; a yellow halftone halo if it came from a streak
        if (stw >= s.wide) {
          circlePath(c, sh[0], sh[1] - cell * 0.05, cell * (0.5 + 0.05 * pulse));
          riso(c, PRINT.yellow, PRINT.pink, 2);
        }
        c.save();
        c.globalCompositeOperation = 'multiply';
        c.fillStyle = col;
        rr(c, sh[0] - cell * 0.85, sh[1] + cell * 0.28, cell * 1.7, cell * 0.14, 3);
        c.fill();
        c.restore();
      }
      if (p.id === ctx.me) {
        // me: a stamped ring that kicks on each beat
        c.lineWidth = 3;
        c.strokeStyle = PRINT.ink;
        c.beginPath();
        c.arc(sh[0], sh[1] - cell * 0.05, cell * (0.47 + 0.06 * pulse), 0, TAU);
        c.stroke();
      }
      risoDancer(c, sh[0], sh[1] - hop * cell * 0.3 - cell * 0.05, cell * 0.36, col, t, p.id, -0.12 * pulse + hop * 0.1, stw > 4);
      if (stw > 1) {
        const tx2 = sh[0], ty2 = sh[1] - cell * 0.66;
        c.font = `700 12px ${ROUND}`;
        const tw = c.measureText(`×${stw}`).width + 10;
        c.fillStyle = PRINT.ink;
        rr(c, tx2 - tw / 2, ty2 - 8, tw, 16, 3);
        c.fill();
        say(c, `×${stw}`, tx2, ty2 + 0.5, 12, PRINT.paper, { font: ROUND, caps: false });
      }
    }

    // top: my streak, stamped, and the beat count
    const my = s.streak[ctx.me] ?? 0, me = ink(playerById(ctx, ctx.me).color);
    const left = Math.max(0, s.beats - 1 - s.beat);
    const head = now < s.start ? 'get ready…' : my >= s.wide && !fever ? `streak ×${my}  wide` : `streak ×${my}`;
    const hsz = 26 * (1 + 0.06 * pulse);
    if (my >= s.wide) {
      c.font = `700 ${hsz}px ${ROUND}`;
      const tw = c.measureText(head).width;
      highlightBar(c, w / 2 - tw / 2 - 8, 20, tw + 16, 30, PRINT.yellow);
    }
    say(c, head, w / 2 + 3, 36, hsz, PRINT.pink, { font: ROUND, caps: false });
    say(c, head, w / 2, 34, hsz, PRINT.ink, { font: ROUND, caps: false });
    const toFever = s.fever - 1 - s.beat;
    const sub = fever ? `fever: steals take it all · ${left} beats left` : toFever <= 16 ? `fever in ${toFever}` : `${left} beats left · ×${s.wide} = wide brush`;
    if (fever || toFever <= 16) {
      c.font = `700 13px ${ROUND}`;
      const tw = c.measureText(sub).width;
      highlightBar(c, w / 2 - tw / 2 - 6, 54, tw + 12, 18, PRINT.pink);
    }
    say(c, sub, w / 2, 63, 13, PRINT.ink, { font: ROUND, caps: false });

    // the pad: printed buttons, a stamped ring in my ink on every beat
    const pcx = w / 2, pcy = this.geo.pad;
    circlePath(c, pcx, pcy, 22);
    c.fillStyle = me;
    c.fill();
    c.lineWidth = 2.5;
    c.strokeStyle = PRINT.ink;
    c.stroke();
    if (on) stampRing(c, pcx, pcy, 32, ph / 0.7, me, 8);
    // four beat ticks under the ring: which beat of the bar
    for (let b2 = 0; b2 < 4; b2++) {
      const bx = pcx - 18 + b2 * 12, cur = on && ((bar % 4) + 4) % 4 === b2;
      c.fillStyle = cur ? PRINT.pink : PRINT.ink;
      c.beginPath();
      c.arc(bx, pcy + 104, cur ? 4.5 : 2.5, 0, TAU);
      c.fill();
    }
    const fb = this.tapFeedback, fk = fb ? clamp((t - fb.at) / 0.35, 0, 1) : 1;
    for (let d = 0; d < 4; d++) {
      const ax = pcx + DIRS[d][0] * 62, ay = pcy + DIRS[d][1] * 62;
      c.save();
      c.translate(ax, ay);
      c.fillStyle = PRINT.ink;
      c.beginPath();
      c.arc(3, 3, 30, 0, TAU);
      c.fill();
      c.fillStyle = PRINT.paper;
      c.beginPath();
      c.arc(0, 0, 30, 0, TAU);
      c.fill();
      c.lineWidth = 2.5;
      c.strokeStyle = PRINT.ink;
      c.stroke();
      c.rotate((d * Math.PI) / 2);
      c.fillStyle = PRINT.ink;
      c.beginPath();
      c.moveTo(0, -14);
      c.lineTo(12, 6);
      c.lineTo(-12, 6);
      c.closePath();
      c.fill();
      c.restore();
    }
    if (fb && fk < 1) {
      const lab = fb.ok ? 'on beat' : 'off';
      c.font = `700 14px ${ROUND}`;
      const tw = c.measureText(lab).width + 12, sc = 1 + 0.3 * Math.pow(1 - Math.min(1, fk / 0.3), 3);
      c.save();
      c.translate(pcx, pcy);
      c.scale(sc, sc);
      c.fillStyle = fb.ok ? PRINT.teal : PRINT.pink;
      rr(c, -tw / 2, -10, tw, 20, 3);
      c.fill();
      say(c, lab, 0, 0.5, 14, PRINT.ink, { font: ROUND, caps: false });
      c.restore();
    }
    scoreRow(c, ctx, s.scores, h - 34, w);
    this.poster(c, w, h);
    banner(c, w, h * 0.8, this.bannerText, (t - this.bannerAt) / 1.2, PRINT.ink, 40);
  }

  /** Fever / faster: an overprinted poster flash. Yellow and pink plates slam in from opposite sides, the word stamps on top. */
  private poster(c: C2D, w: number, h: number): void {
    const k = (this.t - this.posterAt) / 0.9;
    if (k < 0 || k >= 1) return;
    const inK = Math.min(1, k / 0.18), outK = k > 0.72 ? (k - 0.72) / 0.28 : 0;
    const e = 1 - Math.pow(1 - inK, 3), band = h * 0.3, cy = h * 0.42;
    c.save();
    c.globalCompositeOperation = 'multiply';
    const slide = (dir: number) => (1 - e) * dir * w + outK * -dir * w * 1.1;
    if (this.posterBoth) {
      c.fillStyle = PRINT.yellow;
      c.fillRect(slide(-1) - 10, cy - band / 2 - 14, w + 20, band);
    }
    c.fillStyle = PRINT.pink;
    c.fillRect(slide(1) - 10, cy - band / 2 + 14, w + 20, band);
    const p = halftone(c, PRINT.ink, 7, 0.18);
    if (p) {
      c.fillStyle = p;
      c.fillRect(slide(1) - 10, cy + band * 0.1, w + 20, band * 0.4 + 14);
    }
    c.restore();
    const land = Math.min(1, Math.max(0, (k - 0.08) / 0.2)), sc = 1 + 0.5 * Math.pow(1 - land, 3);
    if (land > 0 && outK < 1) {
      c.save();
      c.translate(w / 2, cy + 6);
      c.scale(sc, sc);
      say(c, this.posterText, 6, 5, 84, PRINT.pink, { font: ROUND, caps: false });
      say(c, this.posterText, 0, 0, 84, PRINT.ink, { font: ROUND, caps: false });
      c.restore();
    }
  }
}

/** A flat printed swipe of colour behind a word, multiplied into the paper. */
function highlightBar(c: C2D, x: number, y: number, w: number, h: number, col: string): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(x, y + 2);
  c.lineTo(x + w, y);
  c.lineTo(x + w - 3, y + h);
  c.lineTo(x + 2, y + h - 1);
  c.closePath();
  c.fill();
  c.restore();
}

export const beatThieves: GameDef = {
  id: 'beat',
  name: 'Beat Thieves',
  min: 3,
  max: 6,
  kind: 'Rhythm',
  blurb: 'Dance on the beat to paint the floor. Big streaks paint wide, so rob them.',
  how: ['Tap an arrow or swipe on the beat to step and paint', 'A ×8 streak paints three tiles wide. Stop or miss: it drops', 'Land on a rival to steal half their streak. Fever at the end!'],
  accent: '#F15BB5',
  host: () => new BeatHost(),
  view: () => new BeatView(),
};
