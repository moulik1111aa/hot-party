// Rune Duel: one on one, in a bracket. The attacker draws the rune shown; the defender gets the
// attacker's own stroke, mirrored, and must trace it to block. A sloppy cast is easy to block.

import { TAU, bg, blob, clamp, easeBack, easeOut, glow, mix, rgba, rr, stars, text, vignette, type C2D } from '../render/draw.ts';
import { rng, type GameDef, type HostApi, type HostGame, type Rank, type View, type ViewCtx } from './api.ts';
import { banner, playerById, pointer, timeBar } from './kit.ts';

const hash = (i: number) => {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const CAST_MS = 4000, BLOCK_MS = 4000, CLASH_MS = 2100, HEARTS = 3, N = 32;
/** A near-perfect cast hits for two; a near-perfect block that beats the cast reflects one heart back. */
const CRIT = 0.85, REFLECT = 0.8;
type Pt = [number, number];

// Rune shapes, drawn in a unit square.
function circle(): Pt[] {
  return Array.from({ length: 40 }, (_, i) => [0.5 + 0.45 * Math.cos(-Math.PI / 2 + (i / 39) * TAU), 0.5 + 0.45 * Math.sin(-Math.PI / 2 + (i / 39) * TAU)] as Pt);
}
function spiral(): Pt[] {
  return Array.from({ length: 50 }, (_, i) => {
    const k = i / 49, a = k * TAU * 2.2, r = 0.05 + 0.42 * k;
    return [0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)] as Pt;
  });
}
function wave(): Pt[] {
  return Array.from({ length: 40 }, (_, i) => [0.05 + (i / 39) * 0.9, 0.5 + 0.3 * Math.sin((i / 39) * TAU * 1.5)] as Pt);
}
export const RUNES: { name: string; col: string; pts: Pt[] }[] = [
  { name: 'Flame', col: '#FF6A3D', pts: [[0.5, 0.05], [0.92, 0.9], [0.08, 0.9], [0.5, 0.05]] },
  { name: 'Bolt', col: '#FFD23F', pts: [[0.65, 0.02], [0.25, 0.5], [0.75, 0.5], [0.35, 0.98]] },
  { name: 'Orb', col: '#4CC9F0', pts: circle() },
  { name: 'Wave', col: '#00F5D4', pts: wave() },
  { name: 'Vortex', col: '#9B5DE5', pts: spiral() },
  { name: 'Crown', col: '#F15BB5', pts: [[0.05, 0.85], [0.15, 0.2], [0.35, 0.6], [0.5, 0.1], [0.65, 0.6], [0.85, 0.2], [0.95, 0.85]] },
];

/** Evenly spaced points along a stroke. */
export function resample(pts: Pt[], n = N): Pt[] {
  if (pts.length < 2) return pts.length ? Array(n).fill(pts[0]) : [];
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const step = len / (n - 1), out: Pt[] = [pts[0]];
  let acc = 0, prev = pts[0];
  for (let i = 1; i < pts.length && out.length < n; i++) {
    let cur = pts[i], d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    while (acc + d >= step && out.length < n && d > 0) {
      const k = (step - acc) / d, p: Pt = [prev[0] + (cur[0] - prev[0]) * k, prev[1] + (cur[1] - prev[1]) * k];
      out.push(p);
      prev = p;
      d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
      acc = 0;
    }
    acc += d;
    prev = cur;
  }
  while (out.length < n) out.push(pts[pts.length - 1]);
  return out;
}
function normalize(pts: Pt[]): Pt[] {
  let cx = 0, cy = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
  }
  cx /= pts.length;
  cy /= pts.length;
  let s = 0;
  for (const p of pts) s = Math.max(s, Math.abs(p[0] - cx), Math.abs(p[1] - cy));
  s = s || 1;
  return pts.map((p) => [(p[0] - cx) / s, (p[1] - cy) / s] as Pt);
}
/** How alike two strokes are, 0..1, either drawing direction. */
export function likeness(a: Pt[], b: Pt[]): number {
  if (a.length < 2 || b.length < 2) return 0;
  const A = normalize(resample(a)), B = normalize(resample(b)), R = [...B].reverse();
  const dist = (X: Pt[], Y: Pt[]) => X.reduce((s, p, i) => s + Math.hypot(p[0] - Y[i][0], p[1] - Y[i][1]), 0) / X.length;
  const d = Math.min(dist(A, B), dist(A, R));
  return clamp(1 - (d - 0.12) / 0.45, 0, 1);
}
export const mirror = (pts: Pt[]): Pt[] => pts.map(([x, y]) => [1 - x, y] as Pt);

interface Match { a: number; b: number; max: number; maxEx: number; hearts: Record<number, number>; atk: number; rune: number; stroke: Pt[]; trace: Pt[]; acc: number; blk: number; ex: number; total: Record<number, number>; winner: number; last: { hit: number; acc: number; blk: number; atk: number; dmg: number; ref: number } | null }
interface Snap { ph: 'cast' | 'block' | 'clash'; ends: number; round: number; mine: Omit<Match, 'trace'> | null; watch: Omit<Match, 'trace' | 'stroke'> | null; role: 'attack' | 'block' | 'watch' | 'wait' | 'out'; bracket: { a: number; b: number; w: number }[]; bet: number; ins: number }

class RuneHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private r!: () => number;
  private matches: Match[] = [];
  private round = 0;
  private ph: 'cast' | 'block' | 'clash' = 'cast';
  private ends = 0;
  private outAt = new Map<number, number>(); // player -> round they lost
  private champion = -1;
  private bets = new Map<string, Map<number, number>>(); // match key -> watcher -> who they backed
  private insight = new Map<number, number>(); // right calls made while watching

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.r = rng(seed);
    this.pair([...players].sort(() => this.r() - 0.5));
    this.ends = api.now() + CAST_MS + 1000;
  }

  private pair(left: number[]): void {
    this.matches = [];
    // early rounds of a big bracket are short (2 hearts); the final always gets full hearts
    const final = left.length <= 2, solo = this.players.length === 2, max = solo ? HEARTS + 1 : final || this.players.length <= 3 ? HEARTS : 2;
    for (let i = 0; i + 1 < left.length; i += 2) {
      const a = left[i], b = left[i + 1];
      this.matches.push({ a, b, max, maxEx: solo ? 8 : final ? 6 : 4, hearts: { [a]: max, [b]: max }, atk: a, rune: Math.floor(this.r() * RUNES.length), stroke: [], trace: [], acc: 0, blk: 0, ex: 0, total: { [a]: 0, [b]: 0 }, winner: -1, last: null });
    }
    if (left.length % 2) this.bye = left[left.length - 1];
    else this.bye = -1;
  }
  private bye = -1;

  private watched(pid: number): Match | undefined {
    const m = this.matchOf(pid);
    if (m && m.winner < 0) return undefined;
    return this.matches.find((x) => x.winner < 0 && x !== m);
  }
  private matchOf(pid: number): Match | undefined {
    return this.matches.find((m) => m.a === pid || m.b === pid);
  }

  input(pid: number, d: unknown): void {
    const bet = (d as { bet?: unknown })?.bet;
    if (typeof bet === 'number') {
      // anyone not duelling backs one side of the duel they watch, once per duel
      const w = this.watched(pid);
      if (!w || (bet !== w.a && bet !== w.b)) return;
      const k = `${w.a}-${w.b}`, book = this.bets.get(k) ?? new Map<number, number>();
      if (!book.has(pid)) book.set(pid, bet);
      this.bets.set(k, book);
      return;
    }
    const pts = (d as { stroke?: unknown })?.stroke;
    if (!Array.isArray(pts)) return;
    const stroke = pts.slice(0, 80).filter((p): p is Pt => Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number').map(([x, y]) => [clamp(x, 0, 1), clamp(y, 0, 1)] as Pt);
    const m = this.matchOf(pid);
    if (!m || m.winner >= 0) return;
    if (this.ph === 'cast' && pid === m.atk) m.stroke = stroke;
    if (this.ph === 'block' && pid !== m.atk) m.trace = stroke;
  }

  left(pid: number): void {
    const m = this.matchOf(pid);
    if (m && m.winner < 0) m.hearts[pid] = 0;
  }

  tick(_dt: number, now: number): void {
    if (this.champion >= 0 || now < this.ends) return;
    const live = this.matches.filter((m) => m.winner < 0);
    if (this.ph === 'cast') {
      for (const m of live) m.acc = likeness(m.stroke, RUNES[m.rune].pts);
      this.ph = 'block';
      this.ends = now + BLOCK_MS;
    } else if (this.ph === 'block') {
      for (const m of live) {
        const def = m.atk === m.a ? m.b : m.a;
        m.blk = m.stroke.length > 1 ? likeness(m.trace, mirror(m.stroke)) : 1;
        const hit = m.acc >= 0.4 && m.blk < m.acc ? 1 : 0;
        const dmg = hit ? (m.acc >= CRIT ? 2 : 1) : 0;
        const ref = !hit && m.stroke.length > 1 && m.blk >= REFLECT && m.blk >= m.acc + 0.08 ? 1 : 0;
        if (dmg) m.hearts[def] = Math.max(0, m.hearts[def] - dmg);
        if (ref) m.hearts[m.atk] = Math.max(0, m.hearts[m.atk] - 1);
        m.total[m.atk] += m.acc;
        m.total[def] += m.blk;
        m.last = { hit, acc: m.acc, blk: m.blk, atk: m.atk, dmg, ref };
        m.ex++;
        this.api.emit({ e: 'clash', a: m.a, b: m.b, atk: m.atk, hit, dmg, ref, acc: Math.round(m.acc * 100), blk: Math.round(m.blk * 100) });
      }
      this.ph = 'clash';
      this.ends = now + CLASH_MS;
    } else {
      for (const m of live) {
        const out = [m.a, m.b].find((p) => m.hearts[p] <= 0);
        if (out !== undefined) m.winner = out === m.a ? m.b : m.a;
        else if (m.ex >= m.maxEx) m.winner = m.hearts[m.a] !== m.hearts[m.b] ? (m.hearts[m.a] > m.hearts[m.b] ? m.a : m.b) : m.total[m.a] >= m.total[m.b] ? m.a : m.b;
        if (m.winner >= 0) {
          const loser = m.winner === m.a ? m.b : m.a;
          this.outAt.set(loser, this.round);
          for (const [p, pick] of this.bets.get(`${m.a}-${m.b}`) ?? []) if (pick === m.winner) this.insight.set(p, (this.insight.get(p) ?? 0) + 1);
          this.api.emit({ e: 'won', id: m.winner, over: loser });
          continue;
        }
        m.atk = m.atk === m.a ? m.b : m.a;
        m.rune = Math.floor(this.r() * RUNES.length);
        m.stroke = [];
        m.trace = [];
      }
      if (this.matches.every((m) => m.winner >= 0)) {
        const next = this.matches.map((m) => m.winner);
        if (this.bye >= 0) next.push(this.bye);
        if (next.length <= 1) {
          this.champion = next[0] ?? this.players[0];
          return;
        }
        this.round++;
        this.pair(next);
        this.api.emit({ e: 'round', round: this.round });
      }
      this.ph = 'cast';
      this.ends = now + CAST_MS;
    }
  }

  snapshot(pid: number): Snap {
    const m = this.matchOf(pid), live = this.matches.find((x) => x.winner < 0);
    const strip = (x: Match) => ({ ...x, trace: undefined, stroke: undefined });
    let role: Snap['role'] = 'watch';
    if (this.outAt.has(pid)) role = 'out';
    else if (m && m.winner < 0) role = m.atk === pid ? 'attack' : 'block';
    else if (m || pid === this.bye) role = 'wait';
    // the defender sees the attacker's stroke only once casting is over
    const mine = m ? { ...m, trace: undefined, stroke: this.ph !== 'cast' || m.atk === pid ? m.stroke : [] } : null;
    const w = this.watched(pid);
    return {
      ph: this.ph, ends: this.ends, round: this.round, mine: mine as Snap['mine'], watch: live && live !== m ? (strip(live) as Snap['watch']) : null, role, bracket: this.matches.map((x) => ({ a: x.a, b: x.b, w: x.winner })),
      bet: w ? this.bets.get(`${w.a}-${w.b}`)?.get(pid) ?? -1 : -1, ins: this.insight.get(pid) ?? 0,
    };
  }

  done() {
    if (this.champion < 0) return null;
    // later knockout ranks higher; among players out in the same round, right calls from the stands break the tie
    const score = new Map(this.players.map((p) => [p, p === this.champion ? 1000 : (this.outAt.get(p) ?? 0) * 10 + (this.insight.get(p) ?? 0)]));
    const pts = [10, 7, 5, 3, 2, 1];
    const sorted = [...score.entries()].sort((a, b) => b[1] - a[1]);
    const ranks: Rank[] = [];
    let place = 0, last = NaN;
    sorted.forEach(([id, s], i) => {
      if (s !== last) place = i + 1;
      last = s;
      ranks.push({ id, place, points: pts[place - 1] ?? 1 });
    });
    return { ranks, line: `${this.api.name(this.champion)} is the rune champion` };
  }
}

function strokePath(c: C2D, pts: Pt[], x: number, y: number, s: number, upto = 1): void {
  const n = Math.max(2, Math.floor(pts.length * upto));
  c.beginPath();
  for (let i = 0; i < n && i < pts.length; i++) {
    const px = x + pts[i][0] * s, py = y + pts[i][1] * s;
    i ? c.lineTo(px, py) : c.moveTo(px, py);
  }
}

class RuneView implements View {
  private ctx!: ViewCtx;
  private s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private drawing: Pt[] = [];
  private inked: Pt[] = []; // last finished stroke this phase
  private pad = { x: 0, y: 0, s: 1 };
  private lastPh = '';
  private clash: { at: number; hit: number; atk: number; acc: number; blk: number; dmg: number; ref: number; mine: boolean } | null = null;
  private bannerAt = -9;
  private bannerText = '';
  private shown = new Map<number, number>(); // displayed hearts
  private hgt = 720;

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    const local = (x: number, y: number): Pt => [(x - this.pad.x) / this.pad.s, (y - this.pad.y) / this.pad.s];
    this.off = pointer(canvas, {
      down: (x, y) => {
        const s = this.s;
        if (s && s.watch && s.role !== 'attack' && s.role !== 'block' && s.bet < 0) {
          // from the stands: tap a duelist to back them
          ctx.send({ bet: y < this.hgt / 2 ? s.watch.a : s.watch.b });
          ctx.sound.tap();
          ctx.sound.buzz(15);
          return;
        }
        if (!this.canDraw()) return;
        this.drawing = [local(x, y)];
      },
      move: (x, y) => {
        if (!this.drawing.length) return;
        const p = local(x, y), l = this.drawing[this.drawing.length - 1];
        if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.012) this.drawing.push(p);
        if (Math.random() < 0.5) this.ctx.fx.burst(x, y, this.inkCol(), 1, 40, { gravity: -40, size: 2 });
      },
      up: () => {
        if (this.drawing.length < 3) {
          this.drawing = [];
          return;
        }
        const pts = resample(this.drawing, 48).map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000] as Pt);
        this.inked = this.drawing;
        this.drawing = [];
        this.ctx.send({ stroke: pts });
        this.ctx.sound.whoosh();
      },
    });
  }
  unmount(): void {
    this.off();
  }
  private canDraw(): boolean {
    const s = this.s;
    return !!s && ((s.ph === 'cast' && s.role === 'attack') || (s.ph === 'block' && s.role === 'block'));
  }
  private inkCol(): string {
    const m = this.s?.mine;
    return m ? RUNES[m.rune].col : '#fff';
  }

  snap(d: unknown): void {
    const s = d as Snap;
    if (s.ph !== this.lastPh) {
      this.inked = [];
      this.drawing = [];
      if (s.ph === 'cast' && s.role === 'attack') this.say(`Cast ${RUNES[s.mine!.rune].name}!`);
      else if (s.ph === 'block' && s.role === 'block') this.say('Trace to block!');
      else if (s.ph === 'cast' && s.role === 'block') this.say('Brace yourself');
      this.lastPh = s.ph;
    }
    this.s = s;
  }
  private say(x: string): void {
    this.bannerText = x;
    this.bannerAt = this.t;
  }

  ev(d: unknown): void {
    const e = d as { e: string; a: number; b: number; atk: number; hit: number; dmg: number; ref: number; acc: number; blk: number; id: number; over: number; round: number };
    const me = this.ctx.me;
    if (e.e === 'clash' && (e.a === me || e.b === me || (this.s?.watch && this.s.watch.a === e.a))) {
      this.clash = { at: this.t, hit: e.hit, atk: e.atk, acc: e.acc, blk: e.blk, dmg: e.dmg ?? e.hit, ref: e.ref ?? 0, mine: e.a === me || e.b === me };
      setTimeout(() => {
        if (e.ref) {
          this.ctx.sound.bounce(2.2);
          this.ctx.sound.hit();
          this.ctx.fx.shake(e.atk === me ? 10 : 4);
          if (e.atk === me) this.ctx.fx.flash('#4CC9F0', 0.35);
        } else if (e.hit) {
          this.ctx.sound.hit();
          if (e.dmg > 1) this.ctx.sound.hit();
          this.ctx.fx.shake(e.atk === me ? 4 : e.dmg > 1 ? 16 : 10);
          if (e.atk !== me && (e.a === me || e.b === me)) this.ctx.fx.flash('#FF4D6D', 0.35);
        } else {
          this.ctx.sound.bounce(1.5);
        }
      }, 600);
    } else if (e.e === 'won') {
      if (e.id === me) {
        this.say('You win the duel!');
        this.ctx.sound.win();
        this.ctx.fx.confetti(360, 60);
      } else if (e.over === me) {
        this.say('Knocked out');
        this.ctx.sound.lose();
      }
    } else if (e.e === 'round') this.say(`Round ${e.round + 1}`);
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.hgt = h;
    const ctx = this.ctx, s = this.s;
    bg(c, w, h, '#3a1a6e', '#1a0b3a', '#07031a');
    stars(c, w, h, 40, t, 7);
    if (!s) return;
    const now = ctx.clock();
    const m = s.role === 'out' || s.role === 'wait' || s.role === 'watch' ? (s.watch as Snap['mine']) ?? s.mine : s.mine;
    if (!m) return;
    const meIn = m.a === ctx.me || m.b === ctx.me;
    const top = meIn ? (m.a === ctx.me ? m.b : m.a) : m.a, bot = meIn ? ctx.me : m.b;
    const tp = playerById(ctx, top), bp = playerById(ctx, bot);

    // the two duelists
    const drawSide = (p: { id: number; name: string; color: string }, y: number, flip: boolean) => {
      const hearts = m.hearts[p.id] ?? 0, sh = this.shown.get(p.id) ?? hearts;
      this.shown.set(p.id, mix(sh, hearts, 1 - Math.exp(-6 * dt)));
      const isAtk = m.atk === p.id && m.winner < 0;
      if (isAtk) glow(c, w / 2, y, 70, RUNES[m.rune].col, 0.6 + 0.2 * Math.sin(t * 5));
      if (s.bet === p.id && !meIn) {
        // my pick from the stands
        c.strokeStyle = '#FFD23F';
        c.lineWidth = 3;
        c.beginPath();
        c.arc(w / 2, y, 36 + Math.sin(t * 4) * 2, 0, TAU);
        c.stroke();
      }
      blob(c, w / 2, y, 26, p.color, t, { seed: p.id, ly: flip ? -0.6 : 0.6, mouth: isAtk ? 'smile' : 'flat' });
      text(c, p.id === ctx.me ? 'You' : p.name, w / 2, y + (flip ? -42 : 42), 14, '#fff', { weight: 700, shadow: true });
      for (let i = 0; i < (m.max ?? HEARTS); i++) {
        const hx = w / 2 + 52 + i * 22, full = i < hearts;
        c.save();
        c.globalAlpha = full ? 1 : 0.25;
        c.fillStyle = '#FF4D6D';
        c.translate(hx, y);
        c.beginPath();
        c.moveTo(0, 6);
        c.bezierCurveTo(-12, -3, -6, -12, 0, -5);
        c.bezierCurveTo(6, -12, 12, -3, 0, 6);
        c.fill();
        c.restore();
      }
    };
    drawSide(tp, 70, true);
    drawSide(bp, h - 70, false);

    // the pad
    const ps = Math.min(w - 40, h - 260), px = (w - ps) / 2, py = (h - ps) / 2;
    this.pad = { x: px, y: py, s: ps };
    c.save();
    const pg = c.createRadialGradient(w / 2, h / 2, ps * 0.1, w / 2, h / 2, ps * 0.7);
    pg.addColorStop(0, 'rgba(155,93,229,.18)');
    pg.addColorStop(1, 'rgba(0,0,0,.25)');
    c.fillStyle = pg;
    c.beginPath();
    c.arc(w / 2, h / 2, ps * 0.56, 0, TAU);
    c.fill();
    c.strokeStyle = rgba('#ffffff', 0.15);
    c.lineWidth = 1.5;
    c.setLineDash([3, 9]);
    c.lineDashOffset = t * 8;
    c.beginPath();
    c.arc(w / 2, h / 2, ps * 0.56, 0, TAU);
    c.stroke();
    // a slow ring of small rune marks round the circle
    c.setLineDash([]);
    c.lineCap = 'round';
    c.lineWidth = 2;
    const rr0 = ps * 0.62;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU + t * 0.08, gx = w / 2 + Math.cos(a) * rr0, gy = h / 2 + Math.sin(a) * rr0;
      const pulse = 0.18 + 0.14 * Math.max(0, Math.sin(t * 1.4 - i * 0.6));
      c.strokeStyle = rgba(RUNES[m.rune].col, pulse);
      c.save();
      c.translate(gx, gy);
      c.rotate(a + Math.PI / 2);
      c.beginPath();
      const v = i % 4;
      c.moveTo(-5, 6);
      c.lineTo(0, -7);
      c.lineTo(5, 6);
      if (v === 1) (c.moveTo(-3, 1), c.lineTo(3, 1));
      if (v === 2) (c.moveTo(0, -7), c.lineTo(0, 8));
      if (v === 3) (c.moveTo(-6, -2), c.lineTo(6, -2));
      c.stroke();
      c.restore();
    }
    c.restore();

    const rune = RUNES[m.rune];
    // a faint sigil in the circle, turning slowly, so the pad is never an empty disc
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-t * 0.05);
    c.strokeStyle = rgba(rune.col, 0.1);
    c.lineWidth = 2;
    c.beginPath();
    c.arc(0, 0, ps * 0.42, 0, TAU);
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i <= 3; i++) {
        const a = (i / 3) * TAU + (k * Math.PI) / 3 - Math.PI / 2;
        const x = Math.cos(a) * ps * 0.42, y = Math.sin(a) * ps * 0.42;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
    }
    c.stroke();
    c.restore();
    // waiting for the other side: sparks gather in the circle
    if ((s.ph === 'cast' && s.role === 'block') || (s.ph === 'block' && s.role === 'attack')) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 26; i++) {
        const a = hash(i) * TAU + t * (0.6 + hash(i + 9) * 1.2) * (i % 2 ? 1 : -1);
        const rad = ps * (0.08 + 0.34 * ((hash(i + 3) + t * 0.15) % 1));
        const x = w / 2 + Math.cos(a) * rad, y = h / 2 + Math.sin(a) * rad;
        glow(c, x, y, 10, rune.col, 0.5);
        c.fillStyle = '#fff';
        c.fillRect(x - 1, y - 1, 2, 2);
      }
      glow(c, w / 2, h / 2, ps * 0.22 * (1 + 0.08 * Math.sin(t * 5)), rune.col, 0.25);
      c.restore();
    }
    const ghost = (pts: Pt[], a: number, col: string, width = 10) => {
      c.save();
      c.globalAlpha = a;
      c.strokeStyle = col;
      c.lineWidth = width;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      strokePath(c, pts, px, py, ps);
      c.stroke();
      c.restore();
    };
    const ink = (pts: Pt[], col: string, upto = 1) => {
      if (pts.length < 2) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      c.lineJoin = 'round';
      for (const [wid, a] of [[16, 0.15], [8, 0.4], [3, 1]] as const) {
        c.strokeStyle = wid === 3 ? '#ffffff' : col;
        c.globalAlpha = a;
        c.lineWidth = wid;
        strokePath(c, pts, px, py, ps, upto);
        c.stroke();
      }
      c.restore();
    };

    let line = '';
    if (s.ph === 'cast') {
      if (s.role === 'attack') {
        ghost(rune.pts, 0.18 + 0.06 * Math.sin(t * 4), rune.col, 14);
        line = `Draw ${rune.name} in one stroke`;
      } else if (s.role === 'block') line = `${tp.name} is casting…`;
      else line = s.bet < 0 ? 'Tap a duelist to back them' : s.role === 'out' ? 'You are out. Watching a duel' : s.role === 'wait' ? 'Waiting for the other duels' : 'Watching a duel';
    } else if (s.ph === 'block') {
      const stroke = s.mine?.stroke ?? [];
      if (s.role === 'block') {
        // show the incoming spell, mirrored, to trace over
        if (stroke.length > 1) ghost(mirror(stroke), 0.25 + 0.1 * Math.sin(t * 6), rune.col, 16);
        else line = 'They did not cast!';
        line ||= 'Trace their spell to block';
      } else if (s.role === 'attack') {
        if (stroke.length > 1) ink(stroke, rune.col);
        line = `${tp.name} is blocking…`;
      } else line = 'Blocking…';
    } else if (this.clash) {
      const k = clamp((t - this.clash.at) / 0.6, 0, 1);
      const fromTop = this.clash.atk === top;
      const y = fromTop ? mix(90, h - 90, easeOut(k)) : mix(h - 90, 90, easeOut(k));
      if (k < 1) glow(c, w / 2, y, 50, rune.col, 1);
      if (k >= 1) {
        const ty = fromTop ? h - 90 : 90;
        if (!this.clash.hit) {
          c.save();
          c.strokeStyle = rgba('#4CC9F0', clamp(1.6 - (t - this.clash.at), 0, 1));
          c.lineWidth = 5;
          c.beginPath();
          c.arc(w / 2, ty, 46, fromTop ? Math.PI * 1.1 : 0.1, fromTop ? Math.PI * 1.9 : Math.PI * 0.9);
          c.stroke();
          c.restore();
        }
      }
      const cast = s.mine?.stroke ?? [];
      if (cast.length > 1) ink(cast, rune.col, clamp((t - this.clash.at) / 0.5, 0, 1));
      const rk = clamp((t - this.clash.at - 0.55) / 0.35, 0, 1);
      if (rk > 0) {
        const cl = this.clash, word = cl.ref ? 'REFLECTED!' : cl.dmg > 1 ? 'CRITICAL!' : cl.hit ? 'HIT!' : 'BLOCKED', col = cl.ref ? '#00F5D4' : cl.hit ? '#FF4D6D' : '#4CC9F0';
        c.save();
        c.translate(w / 2, h / 2);
        const sc2 = 0.6 + 0.4 * easeBack(rk);
        c.scale(sc2, sc2);
        glow(c, 0, 0, 120, col, 0.35 * rk);
        text(c, word, 0, 0, word.length > 8 ? 42 : 52, col, { weight: 700, shadow: true, alpha: rk, max: w - 30 });
        c.restore();
        // the two scores as meters under the word
        const bw = Math.min(220, w - 120), bx = (w - bw) / 2;
        const meter = (label: string, v: number, y: number, col2: string) => {
          text(c, label, bx - 10, y, 13, 'rgba(255,255,255,.8)', { weight: 600, align: 'right', alpha: rk });
          c.globalAlpha = rk;
          rr(c, bx, y - 6, bw, 12, 6);
          c.fillStyle = 'rgba(255,255,255,.12)';
          c.fill();
          rr(c, bx, y - 6, Math.max(12, (bw * v * easeOut(rk)) / 100), 12, 6);
          c.fillStyle = col2;
          c.fill();
          c.globalAlpha = 1;
          text(c, `${v}%`, bx + bw + 10, y, 13, '#fff', { weight: 700, align: 'left', alpha: rk });
        };
        meter('Cast', this.clash.acc, h / 2 + 52, rune.col);
        meter('Block', this.clash.blk, h / 2 + 76, '#4CC9F0');
      }
    }
    if (this.inked.length > 1) ink(this.inked, rune.col);
    if (this.drawing.length > 1) ink(this.drawing, rune.col);
    text(c, line, w / 2, py - 18, 15, '#fff', { weight: 600, shadow: true });
    if (s.ph !== 'clash') timeBar(c, w, (s.ends - now) / (s.ph === 'cast' ? CAST_MS : BLOCK_MS), rune.col, h / 2 + ps / 2 + 14);
    text(c, `Round ${s.round + 1}`, 14, 20, 12, 'rgba(255,255,255,.6)', { align: 'left' });
    if (!meIn && (s.ins > 0 || s.bet >= 0)) text(c, `Right calls ${s.ins}`, w - 14, 20, 12, '#FFD23F', { align: 'right', weight: 600 });
    vignette(c, w, h, 0.45);
    banner(c, w, h, this.bannerText, (t - this.bannerAt) / 1.3, '#fff', 38);
  }
}

export const runeDuel: GameDef = {
  id: 'rune',
  name: 'Rune Duel',
  min: 2,
  max: 8,
  kind: 'Duel',
  blurb: 'Draw runes to attack, trace the mirrored spell to block. Knockout bracket.',
  how: ['Attack: draw the rune shown in one stroke. Near-perfect hits for 2', 'Block: trace their spell mirrored. Trace it better to reflect', 'Out of hearts? Back a duelist from the stands for tiebreaks'],
  accent: '#9B5DE5',
  host: () => new RuneHost(),
  view: () => new RuneView(),
};
