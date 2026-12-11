// Fault Line: a hex island. Each turn everyone secretly picks where to step and which tile to crack.
// Everything happens at once. A cracked tile breaks the next time it is hit. Fall in, you're out,
// but you come back as a ghost who cracks any tile on the island each turn. The tide rises faster late on.

import { TAU, clamp, easeBack, easeOut, hexPath, mix, type C2D } from '../render/draw.ts';
import { HEAD, SHAPES, chap, circlePath, cut, ink, paper, rectPath, say } from '../render/theme.ts';
import { rankByScore, rng, tieLine, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { pointer } from './kit.ts';

const PLAN_MS = 6500, SHOW_MS = 2400, MAX_TURNS = 12, CRACK_RANGE = 3;
/** Does the sea wear the edge down at the end of this turn? Every third turn, then every other turn from turn 7. */
export const tideTurn = (turn: number) => (turn < 6 ? turn % 3 === 2 : turn % 2 === 1);

/** Hexes of an island of radius r, as axial coordinates. */
export function island(r: number): [number, number][] {
  const out: [number, number][] = [];
  for (let q = -r; q <= r; q++) for (let s = Math.max(-r, -q - r); s <= Math.min(r, -q + r); s++) out.push([q, s]);
  return out;
}
export const hexDist = (a: [number, number], b: [number, number]) => (Math.abs(a[0] - b[0]) + Math.abs(a[0] + a[1] - b[0] - b[1]) + Math.abs(a[1] - b[1])) / 2;

interface Snap { ph: 'plan' | 'show'; turn: number; ends: number; r: number; hp: number[]; pos: Record<number, number>; alive: number[]; plan: { mv: number; cr: number }; ready: number[]; brk: Record<number, number> }

class FaultHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private r = 3;
  private hexes: [number, number][] = [];
  private hp: number[] = [];
  private pos = new Map<number, number>();
  private alive = new Set<number>();
  private fellAt = new Map<number, number>();
  private breaks = new Map<number, number>(); // tiles each player broke: the tiebreak
  private plans = new Map<number, { mv: number; cr: number }>();
  private ph: 'plan' | 'show' = 'plan';
  private turn = 0;
  private ends = 0;
  private finished = false;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.r = players.length <= 4 ? 3 : 4;
    this.hexes = island(this.r);
    this.hp = this.hexes.map(() => 2);
    // start spread around the ring, one step in from the edge
    const ring = this.hexes.map((h, i) => [h, i] as const).filter(([h]) => hexDist(h, [0, 0]) === this.r - 1);
    const off = Math.floor(rng(seed)() * ring.length);
    players.forEach((p, k) => {
      this.pos.set(p, ring[(off + Math.floor((k * ring.length) / players.length)) % ring.length][1]);
      this.alive.add(p);
    });
    this.ends = api.now() + PLAN_MS + 1500;
  }

  private idx(q: number, s: number): number {
    return this.hexes.findIndex((h) => h[0] === q && h[1] === s);
  }

  input(pid: number, d: unknown): void {
    if (this.ph !== 'plan' || !this.pos.has(pid)) return;
    const o = d as { mv?: number; cr?: number };
    if (!this.alive.has(pid)) {
      // ghosts crack any tile still standing
      if (o.cr === -1) this.plans.set(pid, { mv: -1, cr: -1 });
      else if (Number.isInteger(o.cr) && o.cr! >= 0 && o.cr! < this.hexes.length && this.hp[o.cr!] > 0) this.plans.set(pid, { mv: -1, cr: o.cr! });
      return;
    }
    const cur = this.pos.get(pid)!, plan = this.plans.get(pid) ?? { mv: cur, cr: -1 };
    if (Number.isInteger(o.mv) && o.mv! >= 0 && o.mv! < this.hexes.length && this.hp[o.mv!] > 0 && hexDist(this.hexes[o.mv!], this.hexes[cur]) <= 1) plan.mv = o.mv!;
    if (o.cr === -1) plan.cr = -1;
    else if (Number.isInteger(o.cr) && o.cr! >= 0 && o.cr! < this.hexes.length && this.hp[o.cr!] > 0 && hexDist(this.hexes[o.cr!], this.hexes[cur]) <= CRACK_RANGE) plan.cr = o.cr!;
    this.plans.set(pid, plan);
  }

  left(pid: number): void {
    // a player who leaves stands still
    this.plans.delete(pid);
  }

  private resolve(): void {
    const moves: [number, number, number, number][] = [];
    const want = new Map<number, number>();
    for (const p of this.alive) want.set(p, this.plans.get(p)?.mv ?? this.pos.get(p)!);
    const count = new Map<number, number>();
    for (const h of want.values()) count.set(h, (count.get(h) ?? 0) + 1);
    for (const p of this.alive) {
      const from = this.pos.get(p)!, to = want.get(p)!;
      const bounced = count.get(to)! > 1 && to !== from;
      if (!bounced) this.pos.set(p, to);
      moves.push([p, from, to, bounced ? 1 : 0]);
    }
    const cracks: number[] = [], by: number[] = [];
    for (const [p, plan] of this.plans) {
      if (plan.cr >= 0) {
        cracks.push(plan.cr);
        by.push(p);
      }
    }
    // the sea wears the edge down
    if (tideTurn(this.turn)) {
      let edge = 0;
      for (let i = 0; i < this.hexes.length; i++) if (this.hp[i] > 0) edge = Math.max(edge, hexDist(this.hexes[i], [0, 0]));
      // the sea never eats the heart of the island (the middle seven tiles); only players and ghosts break those
      if (edge >= 2) for (let i = 0; i < this.hexes.length; i++) if (this.hp[i] > 0 && hexDist(this.hexes[i], [0, 0]) === edge) cracks.push(i);
    }
    const gone: number[] = [];
    cracks.forEach((i, k) => {
      if (this.hp[i] <= 0) return;
      this.hp[i]--;
      if (this.hp[i] > 0) return;
      gone.push(i);
      const p = by[k];
      if (p !== undefined) this.breaks.set(p, (this.breaks.get(p) ?? 0) + 1);
    });
    let fell = [...this.alive].filter((p) => this.hp[this.pos.get(p)!] <= 0);
    const ashore: number[] = [];
    if (fell.length >= 2 && fell.length === this.alive.size) {
      // sudden death: the last players never all drown together; the waves throw them onto the nearest free land
      const taken = new Set<number>();
      for (const p of fell) {
        const from = this.hexes[this.pos.get(p)!];
        let best = -1, bd = 1e9;
        this.hexes.forEach((h, i) => {
          const d = hexDist(h, from) + (taken.has(i) ? 100 : 0); // share a tile only when no other land is left
          if (this.hp[i] > 0 && d < bd) [best, bd] = [i, d];
        });
        if (best < 0) continue;
        taken.add(best);
        this.pos.set(p, best);
        ashore.push(p);
      }
      if (ashore.length < 2) ashore.length = 0;
      else fell = fell.filter((p) => !ashore.includes(p));
    }
    for (const p of fell) {
      this.alive.delete(p);
      this.fellAt.set(p, this.turn);
    }
    this.plans.clear();
    this.api.emit({ e: 'turn', moves, cracks, gone, fell, ashore });
  }

  tick(_dt: number, now: number): void {
    if (this.finished || now < this.ends) return;
    if (this.ph === 'plan') {
      this.resolve();
      this.ph = 'show';
      this.ends = now + SHOW_MS;
    } else {
      this.turn++;
      if (this.alive.size <= 1 || this.turn >= MAX_TURNS) this.finished = true;
      else {
        this.ph = 'plan';
        this.ends = now + PLAN_MS;
      }
    }
  }

  snapshot(pid: number): Snap {
    const cur = this.pos.get(pid) ?? -1;
    return { ph: this.ph, turn: this.turn, ends: this.ends, r: this.r, hp: this.hp, pos: Object.fromEntries(this.pos), alive: [...this.alive], plan: this.plans.get(pid) ?? { mv: cur, cr: -1 }, ready: [...this.plans.keys()], brk: Object.fromEntries(this.breaks) };
  }

  done() {
    if (!this.finished) return null;
    // survive longest; players who fell (or survived) together are split by tiles broken
    const score = new Map(this.players.map((p) => [p, (this.alive.has(p) ? 1000 : (this.fellAt.get(p) ?? 0) * 50) + (this.breaks.get(p) ?? 0)]));
    const ranks = rankByScore(score);
    const left = [...this.alive], tied = tieLine(ranks, this.api.name), top = tied ?? `${this.api.name(ranks[0].id)} broke the most tiles`;
    const lastFall = Math.max(...this.fellAt.values()), lasted = this.players.filter((p) => this.fellAt.get(p) === lastFall);
    const line = left.length === 1
      ? `${this.api.name(left[0])} is the last one standing`
      : left.length
        ? `${left.length} survived; ${top}`
        : lasted.length === 1
          ? `${this.api.name(lasted[0])} lasted longest`
          : `The last ones fell together; ${top}`;
    return { ranks, line };
  }
}

/** A hex seen at an angle: squashed vertically. */
function flatHex(c: C2D, x: number, y: number, r: number): void {
  c.save();
  c.translate(x, y);
  c.scale(1, SQ);
  hexPath(c, 0, 0, r);
  c.restore();
}
const SQ = 0.82;

/** Flat cobalt sea (cached) with simple paper wave bars that drift across. */
const seaCache = new Map<string, HTMLCanvasElement | null>();
function seaBg(c: C2D, w: number, h: number, t: number): void {
  const key = `${w}x${h}`;
  let cv = seaCache.get(key);
  if (cv === undefined) {
    if (typeof document === 'undefined') cv = null;
    else {
      if (seaCache.size > 4) seaCache.clear();
      const el = document.createElement('canvas') as HTMLCanvasElement;
      el.width = Math.ceil(w * 2);
      el.height = Math.ceil(h * 2);
      const g = el.getContext('2d') as C2D | null;
      if (g) {
        g.scale(2, 2);
        paper(g, w, h, SHAPES.cobalt);
      }
      cv = g ? el : null;
    }
    seaCache.set(key, cv);
  }
  if (cv) c.drawImage(cv, 0, 0, w, h);
  else {
    c.fillStyle = SHAPES.cobalt;
    c.fillRect(0, 0, w, h);
  }
  // wave bars: short rounded paper strokes in staggered rows, sliding and bobbing
  c.save();
  c.fillStyle = 'rgba(243,238,228,0.28)';
  for (let r = 0; r < 14; r++) {
    const y = 90 + r * ((h - 120) / 14) + Math.sin(t * 1.3 + r) * 3;
    const sp = (r % 2 ? 1 : -1) * (10 + (r % 3) * 4);
    for (let k = 0; k < 3; k++) {
      const bw = 26 + ((r * 7 + k * 13) % 3) * 10;
      const x = ((k * w) / 3 + r * 47 + t * sp) % (w + 80);
      const xx = x < -40 ? x + w + 80 : x - 40;
      c.beginPath();
      c.roundRect(xx, y, bw, 5, 2.5);
      c.fill();
    }
  }
  c.restore();
}

/** Shapes banner: a colour bar wipes across, the words snap on it in condensed caps. k is age 0..1. */
function wipeBanner(c: C2D, w: number, y: number, s: string, k: number, col: string, size = 40): void {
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
  say(c, s, 0, 2, size, SHAPES.ink);
  c.restore();
}

class FaultView implements View {
  private ctx!: ViewCtx;
  private s: Snap | null = null;
  private mode: 'move' | 'crack' = 'move';
  private off: () => void = () => {};
  private t = 0;
  private hexes: [number, number][] = [];
  private shown = new Map<number, [number, number]>(); // drawn player positions
  private fallAt = new Map<number, number>(); // hex -> time it broke
  private plunge = new Map<number, number>(); // player -> time they fell
  private crackAt = new Map<number, number>();
  private tilt = [0, 0];
  private bannerAt = -9;
  private bannerText = '';
  private geo = { cx: 0, cy: 0, size: 0, w: 0, h: 0 };
  private lastTurn = -1;

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, { down: (x, y) => this.tap(x, y) });
  }
  unmount(): void {
    this.off();
  }

  private hexXY(i: number): [number, number] {
    const [q, s] = this.hexes[i], g = this.geo;
    return [g.cx + g.size * Math.sqrt(3) * (q + s / 2), g.cy + g.size * 1.5 * s * SQ];
  }

  private tap(x: number, y: number): void {
    const s = this.s, g = this.geo;
    if (!s || s.ph !== 'plan' || s.pos[this.ctx.me] === undefined) return;
    const ghost = !s.alive.includes(this.ctx.me);
    if (ghost) this.mode = 'crack';
    else if (y > g.h - 90) {
      this.mode = x < g.w / 2 ? 'move' : 'crack';
      this.ctx.sound.tap();
      return;
    }
    let best = -1, bd = 1e9;
    for (let i = 0; i < this.hexes.length; i++) {
      if (s.hp[i] <= 0) continue;
      const [hx, hy] = this.hexXY(i), d = Math.hypot(hx - x, hy - y);
      if (d < bd) [best, bd] = [i, d];
    }
    if (best < 0 || bd > g.size * 1.1) return;
    const cur = s.pos[this.ctx.me], dist = ghost ? 0 : hexDist(this.hexes[best], this.hexes[cur]);
    if (this.mode === 'move') {
      if (dist > 1) {
        this.ctx.sound.bad();
        return;
      }
      s.plan.mv = best;
      this.ctx.send({ mv: best });
      this.ctx.sound.pop();
      this.mode = 'crack';
    } else {
      if (dist > CRACK_RANGE) {
        this.ctx.sound.bad();
        return;
      }
      const cr = s.plan.cr === best ? -1 : best;
      s.plan.cr = cr;
      this.ctx.send({ cr });
      this.ctx.sound.pop(0.8);
    }
    this.ctx.sound.buzz(10);
  }

  snap(d: unknown): void {
    const s = d as Snap;
    if (!this.hexes.length) this.hexes = island(s.r);
    if (s.ph === 'plan' && s.turn !== this.lastTurn) {
      this.lastTurn = s.turn;
      this.mode = 'move';
      this.bannerText = s.turn === MAX_TURNS - 1 ? 'Last turn!' : tideTurn(s.turn) ? 'The edge will crumble' : `Turn ${s.turn + 1}`;
      this.bannerAt = this.t;
    }
    // keep my own unsent choices while the host catches up
    if (this.s && s.ph === 'plan' && this.s.ph === 'plan' && this.s.turn === s.turn) s.plan = { ...s.plan, ...this.s.plan };
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; moves: [number, number, number, number][]; cracks: number[]; gone: number[]; fell: number[]; ashore?: number[] };
    if (e.e !== 'turn') return;
    for (const i of e.cracks) this.crackAt.set(i, this.t);
    for (const i of e.gone) this.fallAt.set(i, this.t + 0.35);
    for (const [, , to, b] of e.moves) if (b) {
      const [x, y] = this.hexXY(to);
      this.ctx.fx.ringAt(x, y, SHAPES.paper, 40);
    }
    setTimeout(() => {
      this.ctx.sound.hit();
      this.ctx.fx.shake(e.gone.length ? 9 : 4);
      for (const i of e.gone) {
        const [x, y] = this.hexXY(i);
        this.ctx.fx.burst(x, y, SHAPES.sun, 16, 200, { size: 4 });
      }
    }, 350);
    for (const p of e.fell) {
      this.plunge.set(p, this.t + 0.5);
      if (p === this.ctx.me) {
        this.bannerText = 'You fell! Now haunt them';
        this.bannerAt = this.t + 0.5;
        setTimeout(() => this.ctx.sound.lose(), 500);
      }
    }
    if (e.fell.length && !e.fell.includes(this.ctx.me)) setTimeout(() => this.ctx.sound.whoosh(), 500);
    if (e.ashore?.length) {
      this.bannerText = 'Washed ashore!';
      this.bannerAt = this.t + 0.6;
      setTimeout(() => {
        this.ctx.sound.whoosh();
        this.ctx.fx.flash(SHAPES.paper, 0.3);
      }, 600);
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    const ctx = this.ctx, s = this.s;
    seaBg(c, w, h, t);
    if (!s) return;
    const size = Math.min((w - 20) / (Math.sqrt(3) * (2 * s.r + 1)), (h - 260) / (1.5 * 0.82 * (2 * s.r + 1.5)));
    this.geo = { cx: w / 2, cy: h * 0.46, size, w, h };
    const now = ctx.clock();

    // tilt toward where the land is heavier (just for feel)
    let mx = 0, my = 0, m = 0;
    for (let i = 0; i < this.hexes.length; i++) if (s.hp[i] > 0) {
      const [x, y] = this.hexXY(i);
      mx += x - w / 2;
      my += y - h * 0.46;
      m++;
    }
    const tx = m ? clamp(mx / m / 80, -0.12, 0.12) : 0, ty = m ? clamp(my / m / 80, -0.12, 0.12) : 0;
    this.tilt[0] = mix(this.tilt[0], tx, 1 - Math.exp(-2 * dt));
    this.tilt[1] = mix(this.tilt[1], ty, 1 - Math.exp(-2 * dt));

    c.save();
    c.translate(w / 2, h * 0.46);
    c.rotate(this.tilt[0] * 0.5);
    c.translate(-w / 2, -h * 0.46);
    const depth = size * 0.32, lw = Math.max(2.5, size * 0.09);
    const order = this.hexes.map((_, i) => i).sort((a, b) => this.hexXY(a)[1] - this.hexXY(b)[1]);
    const cur = s.pos[ctx.me] ?? -1;
    const ghost = !s.alive.includes(ctx.me);
    // pass 1: the island's hard shadow, one flat ink slab under every standing tile
    c.fillStyle = SHAPES.ink;
    for (const i of order) {
      if (s.hp[i] <= 0) continue;
      const [x, y] = this.hexXY(i);
      flatHex(c, x + depth * 0.35, y + depth, size * 1.0);
      c.fill();
    }
    // pass 2: the tile tops
    for (const i of order) {
      let [x, y] = this.hexXY(i);
      const fa = this.fallAt.get(i);
      let alpha = 1, rot = 0;
      if (s.hp[i] <= 0) {
        if (fa === undefined || t - fa > 1.2) continue;
        const k = clamp((t - fa) / 1.2, 0, 1);
        y += k * k * 260;
        rot = k * 0.6 * (i % 2 ? 1 : -1);
        alpha = 1 - k;
        if (alpha <= 0) continue;
        // a falling tile carries its own shadow down with it
        c.save();
        c.globalAlpha = alpha;
        c.translate(x, y);
        c.rotate(rot);
        flatHex(c, depth * 0.35, depth, size * 0.96);
        c.fillStyle = SHAPES.ink;
        c.fill();
        c.restore();
      }
      const inRange = s.ph === 'plan' && cur >= 0 && (ghost ? i === s.plan.cr || Math.sin(t * 3 + i) > 0.6 : this.mode === 'move' ? hexDist(this.hexes[i], this.hexes[cur]) <= 1 : hexDist(this.hexes[i], this.hexes[cur]) <= CRACK_RANGE);
      const cracked = s.hp[i] === 1;
      c.save();
      c.globalAlpha = alpha;
      c.translate(x, y);
      if (rot) c.rotate(rot);
      flatHex(c, 0, 0, size * 0.96);
      c.fillStyle = cracked ? SHAPES.sun : SHAPES.mint;
      c.fill();
      c.lineJoin = 'round';
      c.lineWidth = lw;
      c.strokeStyle = SHAPES.ink;
      c.stroke();
      // a small paper bar on each top for a little texture
      if (!cracked) {
        c.fillStyle = 'rgba(243,238,228,0.35)';
        c.fillRect(-size * 0.42, -size * 0.36, size * 0.3, size * 0.09);
      }
      if (inRange) {
        // reachable tiles: an inner outline in the action's colour that breathes
        const pulse = 0.5 + 0.5 * Math.sin(t * 5);
        flatHex(c, 0, 0, size * (0.68 + pulse * 0.06));
        c.lineWidth = lw * 0.9;
        c.strokeStyle = this.mode === 'move' && !ghost ? SHAPES.paper : SHAPES.tomato;
        c.stroke();
      }
      if (cracked) {
        // a bold black zigzag that tears across as the crack lands
        const ca = this.crackAt.get(i) ?? 0, k = clamp((t - ca) / 0.3, 0, 1);
        const pts: [number, number][] = [[-0.62, -0.12], [-0.3, 0.16], [-0.06, -0.22], [0.16, 0.18], [0.36, -0.14], [0.62, 0.1]];
        const nShow = 1 + (pts.length - 1) * k;
        c.beginPath();
        c.moveTo(pts[0][0] * size, pts[0][1] * size * SQ);
        for (let j = 1; j < pts.length; j++) {
          if (j > nShow) {
            const f = nShow - (j - 1), a = pts[j - 1], b = pts[j];
            c.lineTo(mix(a[0], b[0], f) * size, mix(a[1], b[1], f) * size * SQ);
            break;
          }
          c.lineTo(pts[j][0] * size, pts[j][1] * size * SQ);
        }
        c.lineWidth = Math.max(3.5, size * 0.13);
        c.lineCap = 'round';
        c.strokeStyle = SHAPES.ink;
        c.stroke();
      }
      c.restore();
    }
    // my plan
    if (s.ph === 'plan' && cur >= 0) {
      if (s.alive.includes(ctx.me) && s.plan.mv !== cur) {
        const [ax, ay] = this.hexXY(cur), [bx, by] = this.hexXY(s.plan.mv);
        c.lineCap = 'round';
        c.setLineDash([8, 10]);
        c.lineDashOffset = -t * 30;
        c.strokeStyle = SHAPES.ink;
        c.lineWidth = 9;
        c.beginPath();
        c.moveTo(ax, ay);
        c.lineTo(bx, by);
        c.stroke();
        c.strokeStyle = SHAPES.paper;
        c.lineWidth = 4;
        c.stroke();
        c.setLineDash([]);
        // target ring on the step tile
        const pr = size * (0.34 + 0.04 * Math.sin(t * 6));
        c.save();
        c.translate(bx, by);
        c.scale(1, SQ);
        circlePath(c, 0, 0, pr);
        c.restore();
        c.lineWidth = 5;
        c.strokeStyle = SHAPES.ink;
        c.stroke();
        c.lineWidth = 2.5;
        c.strokeStyle = SHAPES.paper;
        c.stroke();
      }
      if (s.plan.cr >= 0) {
        // crack target: a fat tomato X with a black outline and a hard shadow
        const [x, y] = this.hexXY(s.plan.cr), r = size * (0.4 + 0.04 * Math.sin(t * 8));
        const X = (ox: number, oy: number) => {
          c.beginPath();
          c.moveTo(x - r + ox, y - r * SQ + oy);
          c.lineTo(x + r + ox, y + r * SQ + oy);
          c.moveTo(x + r + ox, y - r * SQ + oy);
          c.lineTo(x - r + ox, y + r * SQ + oy);
        };
        c.lineCap = 'round';
        X(3, 3);
        c.lineWidth = size * 0.3;
        c.strokeStyle = SHAPES.ink;
        c.stroke();
        X(0, 0);
        c.stroke();
        c.lineWidth = size * 0.3 - 7;
        c.strokeStyle = SHAPES.tomato;
        c.stroke();
      }
    }
    // players
    for (const p of ctx.players) {
      const hi = s.pos[p.id];
      if (hi === undefined) continue;
      const [tx2, ty2] = this.hexXY(hi);
      const sh = this.shown.get(p.id) ?? [tx2, ty2];
      const k = 1 - Math.exp(-8 * dt);
      sh[0] = mix(sh[0], tx2, k);
      sh[1] = mix(sh[1], ty2, k);
      this.shown.set(p.id, sh);
      let y = sh[1] - size * 0.45;
      let alpha = 1;
      const pl = this.plunge.get(p.id);
      const col = ink(p.color);
      if (pl !== undefined && !s.alive.includes(p.id)) {
        const kk = clamp((t - pl) / 1, 0, 1);
        if (kk < 1) {
          y += kk * kk * 300;
          alpha = 1 - kk;
        } else {
          // a ghost floating over the sea where they fell: an outlined pale blob, no fill colour
          const gy = sh[1] - size * 1.4 + Math.sin(t * 2 + p.id) * 6;
          c.save();
          c.globalAlpha = 0.75;
          chap(c, sh[0], gy, size * 0.45, '#DCE3FF', t, { line: Math.max(2, size * 0.07), shadow: 0 });
          // a wavy tail in the player's colour so you can tell whose ghost it is
          c.beginPath();
          c.arc(sh[0], gy + size * 0.55, size * 0.1, 0, TAU);
          c.fillStyle = col;
          c.fill();
          c.lineWidth = 2;
          c.strokeStyle = SHAPES.ink;
          c.stroke();
          c.restore();
          continue;
        }
      }
      const dist = Math.hypot(sh[0] - tx2, sh[1] - ty2);
      const hop = dist > 2 ? -Math.sin(Math.min(1, dist / size) * Math.PI) * 14 : 0;
      const squash = dist > 2 ? -0.08 * Math.sin(Math.min(1, dist / size) * Math.PI) : 0.03 * Math.sin(t * 4 + p.id);
      c.save();
      c.globalAlpha = alpha;
      chap(c, sh[0], y + hop, size * 0.5, col, t, { squash, look: (tx2 - sh[0]) / Math.max(1, size) });
      c.restore();
      if (p.id === ctx.me) {
        // a little paper tag with a pointer above my own chap
        const ty3 = y + hop - size * 0.95;
        rectPath(c, sh[0] - 19, ty3 - 11, 38, 20, 4);
        cut(c, SHAPES.paper, { line: 2.5, shadow: 2.5 });
        say(c, 'You', sh[0], ty3 + 0.5, 13, SHAPES.ink);
      }
    }
    c.restore();

    // header on the sea: paper caps with a hard ink shadow
    const meAlive = s.alive.includes(ctx.me);
    const head = !meAlive ? (s.ph === 'plan' ? 'Ghost: tap ANY tile to crack it' : 'You haunt the island…') : s.ph === 'plan' ? (this.mode === 'move' ? 'Tap a tile next to you to step (or stay)' : 'Tap a tile to crack it') : 'Everything happens at once…';
    c.font = `700 18px ${HEAD}`;
    say(c, head, w / 2, 34, Math.min(18, (18 * (w - 24)) / c.measureText(head.toUpperCase()).width), SHAPES.paper, { shadow: SHAPES.ink, dx: 2 });
    if (s.ph === 'plan') {
      const k = clamp((s.ends - now) / PLAN_MS, 0, 1);
      c.fillStyle = SHAPES.ink;
      c.fillRect(0, 0, w, 8);
      c.fillStyle = k < 0.15 && Math.floor(t * 5) % 2 ? SHAPES.tomato : SHAPES.mint;
      c.fillRect(0, 0, w * k, 6);
    }
    // who is ready: small chaps; the fallen are pale ghosts
    ctx.players.forEach((p, i) => {
      const x = w / 2 + (i - (ctx.players.length - 1) / 2) * 30, alive = s.alive.includes(p.id), ready = s.ready.includes(p.id);
      c.save();
      c.globalAlpha = alive ? (ready || s.ph !== 'plan' ? 1 : 0.45) : 0.55;
      chap(c, x, 66 + (alive && ready && s.ph === 'plan' ? -2 : 0), 9, alive ? ink(p.color) : '#DCE3FF', t, { line: 2, shadow: alive ? 2 : 0 });
      c.restore();
    });

    // mode buttons: cut-out blocks; the active one is lifted on its shadow
    if (meAlive && s.ph === 'plan') {
      for (const [k, label, col] of [[0, 'Step', SHAPES.paper], [1, 'Crack', SHAPES.tomato]] as const) {
        const bx = w * (0.27 + k * 0.46), by = h - 52, on = (this.mode === 'crack') === (k === 1);
        const lift = on ? 0 : 4;
        rectPath(c, bx - 70 + lift, by - 24 + lift, 140, 48, 10);
        cut(c, on ? col : '#9FB0FF', { line: on ? 4 : 3, shadow: on ? 6 : 2 });
        say(c, label, bx + lift, by + 1 + lift, 22, on && k === 1 ? SHAPES.paper : SHAPES.ink);
      }
    }
    wipeBanner(c, w, h * 0.46, this.bannerText, (t - this.bannerAt) / 1.3, SHAPES.sun);
  }
}

export const faultLine: GameDef = {
  id: 'fault',
  name: 'Fault Line',
  min: 2,
  max: 6,
  kind: 'Survival',
  blurb: 'Secretly step and crack tiles on a shrinking island. Fallen players haunt as ghosts.',
  how: ['Each turn, pick a tile to step to, then a tile to crack', 'All at once. A cracked tile breaks when hit again', 'Fall in? Your ghost cracks any tile. Last one standing wins'],
  accent: '#8fe08a',
  host: () => new FaultHost(),
  view: () => new FaultView(),
};
