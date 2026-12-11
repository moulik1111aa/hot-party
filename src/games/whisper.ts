// Whisper Map: two teams, one shared maze. Each team's navigator sees the whole maze; the runners see
// only fog around them and the glowing arrows their navigator drops, three at a time. No talking!
// First runner to the treasure wins the round for their team. The navigator changes every round.

import { TAU, bg, blob, clamp, gem, glow, hash, mix, rgba, rr, text, vignette, type C2D } from '../render/draw.ts';
import { rng, type GameDef, type HostApi, type HostGame, type Rank, type View, type ViewCtx } from './api.ts';
import { banner, playerById, pointer, scoreRow, timeBar } from './kit.ts';

export const COLS = 9, ROWS = 11;
const ROUND_MS = 45000, HINT_MS = 15000, BREAK_MS = 3500, STEP_MS = 150, ARROWS = 3, GOLD_PTS = 3;
/** Big rooms (6-8) have two or three runners a side: more shards, and the chest needs two of them. */
export const shardCount = (n: number) => (n >= 6 ? 6 : 4);
const keysNeeded = (n: number) => (n >= 6 ? 2 : 1);
const SHARD_COL = '#C77DFF';
export const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const; // up right down left
const WALL = [1, 2, 4, 8];
const TEAM_COL = ['#FF6B6B', '#4CC9F0'];
const TEAM_NAME = ['Red', 'Blue'];

export interface Maze { w: Uint8Array; starts: [number, number][]; gold: [number, number]; shards: [number, number][] }
const at = (x: number, y: number) => y * COLS + x;

/** The round's maze: walls per cell (1 up, 2 right, 4 down, 8 left), team starts and the treasure. Same on every screen. */
export function maze(seed: number, round: number, players = 4): Maze {
  const r = rng(seed * 13 + round * 977 + 1), w = new Uint8Array(COLS * ROWS).fill(15), seen = new Uint8Array(COLS * ROWS);
  // carve from the middle so neither team's corner is the root of the maze
  const mx = COLS >> 1, my = ROWS >> 1, stack: [number, number][] = [[mx, my]];
  seen[at(mx, my)] = 1;
  while (stack.length) {
    const [x, y] = stack[stack.length - 1];
    const opts = [0, 1, 2, 3].filter((d) => {
      const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
      return nx >= 0 && ny >= 0 && nx < COLS && ny < ROWS && !seen[at(nx, ny)];
    });
    if (!opts.length) {
      stack.pop();
      continue;
    }
    const d = opts[Math.floor(r() * opts.length)], nx = x + DIRS[d][0], ny = y + DIRS[d][1];
    w[at(x, y)] &= ~WALL[d];
    w[at(nx, ny)] &= ~WALL[(d + 2) % 4];
    seen[at(nx, ny)] = 1;
    stack.push([nx, ny]);
  }
  // knock out some extra walls so there are loops and choices
  for (let i = 0; i < COLS * ROWS * 0.14; i++) {
    const x = Math.floor(r() * (COLS - 1)), y = Math.floor(r() * (ROWS - 1)), d = r() < 0.5 ? 1 : 2;
    const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
    w[at(x, y)] &= ~WALL[d];
    w[at(nx, ny)] &= ~WALL[(d + 2) % 4];
  }
  const starts: [number, number][] = [[0, ROWS - 1], [COLS - 1, 0]];
  const da = dist(w, starts[0]), db = dist(w, starts[1]);
  let best = 0, score = Infinity;
  for (let i = 0; i < COLS * ROWS; i++) {
    const s = Math.abs(da[i] - db[i]) * 10 - Math.min(da[i], db[i]);
    if (da[i] >= 8 && db[i] >= 8 && s < score) {
      score = s;
      best = i;
    }
  }
  // shards: side prizes off the way, about as far from both starts, so either team can detour for them
  const shards: [number, number][] = [], want = shardCount(players);
  // fair spots first (about as far from both starts); relax step by step so there are always enough
  for (const [tol, gap, far] of [[2, 3, 3], [4, 2, 2], [99, 1, 1]]) {
    const cand: number[] = [];
    for (let i = 0; i < COLS * ROWS; i++) if (i !== best && da[i] >= far && db[i] >= far && Math.abs(da[i] - db[i]) <= tol) cand.push(i);
    while (shards.length < want && cand.length) {
      const i = cand.splice(Math.floor(r() * cand.length), 1)[0];
      if (shards.some(([x, y]) => Math.abs(x - (i % COLS)) + Math.abs(y - Math.floor(i / COLS)) < gap)) continue;
      shards.push([i % COLS, Math.floor(i / COLS)]);
    }
  }
  return { w, starts, gold: [best % COLS, Math.floor(best / COLS)], shards };
}
export function open(m: Uint8Array, x: number, y: number, d: number): boolean {
  return !(m[at(x, y)] & WALL[d]);
}
export function dist(m: Uint8Array, from: [number, number]): number[] {
  const out = new Array(COLS * ROWS).fill(999), q = [from];
  out[at(...from)] = 0;
  while (q.length) {
    const [x, y] = q.shift()!;
    for (let d = 0; d < 4; d++) {
      if (!open(m, x, y, d)) continue;
      const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
      if (out[at(nx, ny)] > out[at(x, y)] + 1) {
        out[at(nx, ny)] = out[at(x, y)] + 1;
        q.push([nx, ny]);
      }
    }
  }
  return out;
}

interface Arrow { x: number; y: number; d: number }
interface Pos { id: number; x: number; y: number; team: number }
interface Snap { ph: 'play' | 'won' | 'timeout'; round: number; rounds: number; ends: number; team: number; nav: number[]; me: Pos; ps: Pos[]; arrows: Arrow[]; winner: number; wins: [number, number]; by: number; got: number; fin: boolean; hint: boolean; key: boolean; need: number; na: number }

class WhisperHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private seed = 0;
  private teams = new Map<number, number>();
  private round = 0;
  private rounds = 4;
  private ph: Snap['ph'] = 'play';
  private ends = 0;
  private m!: Maze;
  private pos = new Map<number, { x: number; y: number; next: number }>();
  private arrows: [Arrow[], Arrow[]] = [[], []];
  private nav: number[] = [0, 0];
  private wins: [number, number] = [0, 0];
  private winner = -1;
  private by = 0;
  private got = 0; // bit per shard already taken this round
  private keys: [number, number] = [0, 0]; // shards each team holds this round; the chest opens at keysNeeded
  private mine = new Map<number, number>(); // points each player picked up, for the MVP line
  private finished = false;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.seed = seed;
    const r = rng(seed);
    this.players = [...players].sort(() => r() - 0.5);
    this.players.forEach((p, i) => this.teams.set(p, i % 2));
    // every player navigates at least once; teams of two navigate twice each
    const size = Math.ceil(players.length / 2);
    this.rounds = size === 2 ? 4 : size;
    for (const p of players) this.mine.set(p, 0);
    this.start(api.now());
  }

  private open(t: number): boolean {
    return this.keys[t] >= keysNeeded(this.players.length);
  }
  /** A smaller team (odd rooms) gets one more arrow, quicker feet and double shards. */
  private small(t: number): boolean {
    return this.team(t).length < this.team(1 - t).length;
  }
  private team(t: number): number[] {
    return this.players.filter((p) => this.teams.get(p) === t);
  }

  private start(now: number): void {
    this.m = maze(this.seed, this.round, this.players.length);
    for (const t of [0, 1]) {
      const members = this.team(t);
      this.nav[t] = members[this.round % members.length];
      for (const p of members) this.pos.set(p, { x: this.m.starts[t][0], y: this.m.starts[t][1], next: 0 });
    }
    this.arrows = [[], []];
    this.got = 0;
    this.keys = [0, 0];
    this.ph = 'play';
    this.ends = now + ROUND_MS;
    this.winner = -1;
  }

  input(pid: number, d: unknown): void {
    if (this.ph !== 'play') return;
    const m = d as { mv?: number; tap?: [number, number] };
    const t = this.teams.get(pid);
    if (t === undefined || !m) return;
    const now = this.api.now();
    if (pid === this.nav[t]) {
      if (!Array.isArray(m.tap)) return;
      const [x, y] = m.tap.map(Math.floor);
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return;
      const list = this.arrows[t], i = list.findIndex((a) => a.x === x && a.y === y);
      // tapping a cell cycles its arrow: up, right, down, left, gone
      if (i >= 0) {
        if (list[i].d === 3) list.splice(i, 1);
        else list[i].d++;
      } else {
        list.push({ x, y, d: 0 });
        if (list.length > ARROWS + (this.small(t) ? 1 : 0)) list.shift();
      }
      return;
    }
    if (typeof m.mv !== 'number' || m.mv < 0 || m.mv > 3) return;
    const p = this.pos.get(pid)!;
    if (now < p.next || !open(this.m.w, p.x, p.y, m.mv)) return;
    p.x += DIRS[m.mv][0];
    p.y += DIRS[m.mv][1];
    p.next = now + (this.small(t) ? STEP_MS * 0.75 : STEP_MS);
    const mult = this.round === this.rounds - 1 ? 2 : 1; // the last round pays double: always a way back
    const k = this.m.shards.findIndex(([x, y]) => x === p.x && y === p.y);
    if (k >= 0 && !(this.got & (1 << k))) {
      this.got |= 1 << k;
      this.keys[t]++;
      const pts = mult * (this.small(t) ? 2 : 1); // the short-handed team's shards are worth double
      this.wins[t] += pts;
      this.mine.set(pid, (this.mine.get(pid) ?? 0) + pts);
      this.api.emit({ e: 'shard', team: t, by: pid, k, pts });
    }
    if (p.x === this.m.gold[0] && p.y === this.m.gold[1] && !this.open(t)) this.api.to(pid, { e: 'locked' });
    else if (p.x === this.m.gold[0] && p.y === this.m.gold[1]) {
      this.wins[t] += GOLD_PTS * mult;
      this.mine.set(pid, (this.mine.get(pid) ?? 0) + GOLD_PTS * mult);
      this.mine.set(this.nav[t], (this.mine.get(this.nav[t]) ?? 0) + GOLD_PTS * mult);
      this.winner = t;
      this.by = pid;
      this.ph = 'won';
      this.ends = now + BREAK_MS;
      this.api.emit({ e: 'gold', team: t, by: pid, pts: GOLD_PTS * mult });
    }
  }

  tick(_dt: number, now: number): void {
    if (this.finished) return;
    if (this.ph === 'play' && now >= this.ends) {
      this.ph = 'timeout';
      this.ends = now + BREAK_MS;
      this.api.emit({ e: 'timeout' });
    } else if (this.ph !== 'play' && now >= this.ends) {
      this.round++;
      if (this.round >= this.rounds) this.finished = true;
      else this.start(now);
    }
  }

  snapshot(pid: number): Snap {
    const t = this.teams.get(pid)!, me = this.pos.get(pid)!;
    const isNav = pid === this.nav[t];
    const ps: Pos[] = [];
    for (const [id, p] of this.pos) {
      if (id === pid || this.nav.includes(id)) continue;
      const tt = this.teams.get(id)!;
      // the other team shows only to navigators and up close
      if (tt === t || isNav || Math.abs(p.x - me.x) + Math.abs(p.y - me.y) <= 2 || this.ph !== 'play') ps.push({ id, x: p.x, y: p.y, team: tt });
    }
    return {
      ph: this.ph, round: this.round, rounds: this.rounds, ends: this.ends, team: t, nav: [...this.nav], me: { id: pid, x: me.x, y: me.y, team: t }, ps,
      arrows: this.arrows[t], winner: this.winner, wins: [...this.wins] as [number, number], by: this.by, got: this.got, fin: this.round === this.rounds - 1, key: this.open(t), need: keysNeeded(this.players.length) - this.keys[t], na: ARROWS + (this.small(t) ? 1 : 0), hint: this.ph === 'play' && this.api.now() > this.ends - HINT_MS,
    };
  }

  done() {
    if (!this.finished) return null;
    const best = this.wins[0] === this.wins[1] ? -1 : this.wins[0] > this.wins[1] ? 0 : 1;
    const ranks: Rank[] = this.players.map((id) => {
      const t = this.teams.get(id)!;
      return { id, place: best < 0 || t === best ? 1 : 2, points: best < 0 ? 6 : t === best ? 10 : 4 };
    });
    const mvp = [...this.mine.entries()].sort((a, b) => b[1] - a[1])[0];
    const star = mvp && mvp[1] > 0 ? ` · MVP ${this.api.name(mvp[0])}` : '';
    return { ranks, line: (best < 0 ? `A draw, ${this.wins[0]} points each` : `Team ${TEAM_NAME[best]} wins ${this.wins[best as 0 | 1]} to ${this.wins[1 - best]}`) + star };
  }
}

class WhisperView implements View {
  private ctx!: ViewCtx;
  s: Snap | null = null;
  m: Maze | null = null;
  private mRound = -1;
  private off: () => void = () => {};
  private t = 0;
  private w = 360;
  private h = 720;
  private seenCells = new Set<number>();
  private draw = new Map<number, { x: number; y: number }>();
  private cam = { x: 0, y: 0 };
  private swipe: { x: number; y: number } | null = null;
  private bannerText = '';
  private bannerAt = -9;
  private grid = { ox: 0, oy: 0, cs: 30 };
  private lastStep = 0;
  private lastArrowKey = '';

  isNav(): boolean {
    return !!this.s && this.s.nav[this.s.team] === this.ctx.me;
  }
  private pad() {
    const cx = this.w / 2, cy = this.h - 112, d = 54;
    return [{ d: 0, x: cx, y: cy - d }, { d: 1, x: cx + d, y: cy }, { d: 2, x: cx, y: cy + d }, { d: 3, x: cx - d, y: cy }];
  }

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, {
      down: (x, y) => {
        if (!this.s || this.s.ph !== 'play') return;
        if (this.isNav()) {
          const g = this.grid, cx = Math.floor((x - g.ox) / g.cs), cy = Math.floor((y - g.oy) / g.cs);
          if (cx >= 0 && cy >= 0 && cx < COLS && cy < ROWS) {
            ctx.send({ tap: [cx, cy] });
            ctx.sound.tap();
            ctx.sound.buzz(12);
          }
          return;
        }
        const b = this.pad().find((p) => Math.hypot(p.x - x, p.y - y) < 34);
        if (b) this.move(b.d);
        else this.swipe = { x, y };
      },
      up: (x, y) => {
        if (!this.swipe) return;
        const dx = x - this.swipe.x, dy = y - this.swipe.y;
        this.swipe = null;
        if (Math.hypot(dx, dy) < 24) return;
        this.move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0);
      },
    });
  }
  unmount(): void {
    this.off();
  }
  move(d: number): void {
    const s = this.s, m = this.m;
    if (!s || !m) return;
    if (!open(m.w, s.me.x, s.me.y, d)) {
      this.ctx.sound.bad();
      this.ctx.fx.shake(3);
      this.ctx.sound.buzz(30);
      return;
    }
    this.ctx.send({ mv: d });
    this.ctx.sound.tap();
  }

  snap(d: unknown): void {
    const s = d as Snap;
    if (s.round !== this.mRound) {
      this.mRound = s.round;
      this.m = maze(this.ctx.seed, s.round, this.ctx.players.length);
      this.seenCells.clear();
      this.draw.clear();
      const nav = s.nav[s.team] === this.ctx.me;
      this.bannerText = (s.fin ? 'Final round, double points! ' : '') + (nav ? 'You are the navigator' : `${playerById(this.ctx, s.nav[s.team]).name} navigates`);
      this.bannerAt = this.t;
    }
    const key = JSON.stringify(s.arrows);
    if (key !== this.lastArrowKey && this.lastArrowKey && !this.isNav()) this.ctx.sound.pop();
    this.lastArrowKey = key;
    if (this.s && (this.s.me.x !== s.me.x || this.s.me.y !== s.me.y)) this.lastStep = this.t;
    this.s = s;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (Math.abs(dx) + Math.abs(dy) <= 1) this.seenCells.add(at(clamp(s.me.x + dx, 0, COLS - 1), clamp(s.me.y + dy, 0, ROWS - 1)));
  }

  ev(d: unknown): void {
    const e = d as { e: string; team: number; by: number; pts: number };
    const { ctx } = this, s = this.s;
    if (e.e === 'locked') {
      this.bannerText = 'Locked! Grab shards first';
      this.bannerAt = this.t;
      ctx.sound.bad();
      ctx.fx.shake(5);
    } else if (e.e === 'shard') {
      const mine = s?.team === e.team;
      if (e.by === ctx.me || (mine && this.isNav())) {
        this.bannerText = s && s.need === 1 ? `Shard +${e.pts}, chest unlocked!` : `Shard +${e.pts}`;
        this.bannerAt = this.t;
      }
      if (mine) {
        ctx.sound.pop();
        ctx.sound.buzz(20);
      }
    } else if (e.e === 'gold') {
      const mine = s?.team === e.team;
      this.bannerText = mine ? `${playerById(ctx, e.by).name} found it! +${e.pts}` : `Team ${TEAM_NAME[e.team]} got there first`;
      this.bannerAt = this.t;
      if (mine) {
        ctx.fx.confetti(this.w, 90, ['#FFD23F', TEAM_COL[e.team], '#fff']);
        ctx.sound.win();
        ctx.sound.buzz(80);
      } else {
        ctx.sound.lose();
        ctx.fx.shake(6);
      }
    } else if (e.e === 'timeout') {
      this.bannerText = 'Time up, nobody found it';
      this.bannerAt = this.t;
      ctx.sound.lose();
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s, m = this.m;
    bg(c, w, h, '#24506d', '#16304a', '#081220');
    // slow dust in the air
    for (let k = 0; k < 26; k++) {
      const x = (hash(k) * w + t * (6 + hash(k + 9) * 10)) % w, y = (hash(k + 3) * h - t * (4 + hash(k + 5) * 8) + h * 4) % h;
      c.fillStyle = `rgba(190,230,255,${0.08 + 0.12 * hash(k + 7)})`;
      c.beginPath();
      c.arc(x, y, 1 + hash(k + 1) * 1.6, 0, TAU);
      c.fill();
    }
    if (!s || !m) return;
    const now = ctx.clock(), nav = this.isNav(), reveal = s.ph !== 'play';
    // geometry: the navigator sees the whole maze; a runner sees a close-up that follows them
    let cs: number, ox: number, oy: number;
    if (nav || reveal) {
      cs = Math.min((w - 48) / COLS, (h - 250) / ROWS);
      ox = (w - cs * COLS) / 2;
      oy = 120;
    } else {
      cs = w / 5.2;
      const mp = this.drawPos(ctx.me, s.me.x, s.me.y, dt);
      this.cam.x = mix(this.cam.x, mp.x, 1 - Math.exp(-10 * dt));
      this.cam.y = mix(this.cam.y, mp.y, 1 - Math.exp(-10 * dt));
      ox = w / 2 - (this.cam.x + 0.5) * cs;
      oy = (h - 200) / 2 + 30 - (this.cam.y + 0.5) * cs;
    }
    this.grid = { ox, oy, cs };
    const X = (x: number) => ox + (x + 0.5) * cs, Y = (y: number) => oy + (y + 0.5) * cs;
    const near = (x: number, y: number) => Math.abs(x - s.me.x) + Math.abs(y - s.me.y) <= 1;
    const visible = (x: number, y: number) => nav || reveal || near(x, y);
    c.save();
    if (!nav && !reveal) {
      c.beginPath();
      c.rect(0, 96, w, h - 96 - 190);
      c.clip();
    }
    // the navigator's map sits in a carved frame
    if (nav || reveal) {
      const fw = cs * COLS, fh = cs * ROWS, pad = 10;
      c.save();
      c.shadowColor = 'rgba(0,0,0,.5)';
      c.shadowBlur = 24;
      c.shadowOffsetY = 8;
      rr(c, ox - pad, oy - pad, fw + pad * 2, fh + pad * 2, 14);
      c.fillStyle = '#10283c';
      c.fill();
      c.restore();
      rr(c, ox - pad, oy - pad, fw + pad * 2, fh + pad * 2, 14);
      c.strokeStyle = 'rgba(255,210,63,.55)';
      c.lineWidth = 2;
      c.stroke();
      rr(c, ox - pad + 4, oy - pad + 4, fw + pad * 2 - 8, fh + pad * 2 - 8, 11);
      c.strokeStyle = 'rgba(255,210,63,.2)';
      c.lineWidth = 1;
      c.stroke();
      for (const [cx, cy] of [[ox - pad, oy - pad], [ox + fw + pad, oy - pad], [ox - pad, oy + fh + pad], [ox + fw + pad, oy + fh + pad]]) {
        c.save();
        c.translate(cx, cy);
        c.rotate(Math.PI / 4);
        c.fillStyle = '#FFD23F';
        c.fillRect(-5, -5, 10, 10);
        c.restore();
      }
    }
    // floor: bevelled stone tiles, a little moss here and there
    for (let y = 0; y < ROWS; y++)
      for (let x = 0; x < COLS; x++) {
        const v = visible(x, y), mem = this.seenCells.has(at(x, y));
        if (!v && !mem) continue;
        const x0 = ox + x * cs, y0 = oy + y * cs, hv = hash(x * 31 + y * 17);
        c.fillStyle = v ? ((x + y) % 2 ? '#2f6f8f' : '#2a6584') : 'rgba(42,101,132,.35)';
        c.fillRect(x0, y0, cs + 0.5, cs + 0.5);
        if (!v) continue;
        c.fillStyle = `rgba(255,255,255,${0.04 + hv * 0.05})`;
        c.fillRect(x0 + 2, y0 + 2, cs - 4, cs * 0.12);
        c.fillStyle = 'rgba(0,0,0,.12)';
        c.fillRect(x0 + 2, y0 + cs * 0.86, cs - 4, cs * 0.12);
        if (hv > 0.72) {
          c.fillStyle = 'rgba(61,220,151,.22)';
          c.beginPath();
          c.arc(x0 + cs * (0.25 + hash(x + y * 7) * 0.5), y0 + cs * 0.75, cs * 0.08, 0, TAU);
          c.arc(x0 + cs * (0.3 + hash(x * 3 + y) * 0.4), y0 + cs * 0.8, cs * 0.06, 0, TAU);
          c.fill();
        }
      }
    // walls: one path drawn three times, as a shadow, the stone and its lit top edge
    const wallPath = (vis: boolean) => {
      c.beginPath();
      for (let y = 0; y < ROWS; y++)
        for (let x = 0; x < COLS; x++) {
          const v = visible(x, y), mem = this.seenCells.has(at(x, y));
          if (vis ? !v : v || !mem) continue;
          const cw = m.w[at(x, y)], x0 = ox + x * cs, y0 = oy + y * cs;
          if (cw & 1) {
            c.moveTo(x0, y0);
            c.lineTo(x0 + cs, y0);
          }
          if (cw & 2) {
            c.moveTo(x0 + cs, y0);
            c.lineTo(x0 + cs, y0 + cs);
          }
          if (cw & 4) {
            c.moveTo(x0, y0 + cs);
            c.lineTo(x0 + cs, y0 + cs);
          }
          if (cw & 8) {
            c.moveTo(x0, y0);
            c.lineTo(x0, y0 + cs);
          }
        }
    };
    const lw = Math.max(4, cs * 0.12);
    c.lineCap = 'round';
    wallPath(false);
    c.strokeStyle = 'rgba(189,230,255,.3)';
    c.lineWidth = lw * 0.7;
    c.stroke();
    wallPath(true);
    c.save();
    c.translate(2, 4);
    c.strokeStyle = 'rgba(0,10,20,.45)';
    c.lineWidth = lw * 1.2;
    c.stroke();
    c.restore();
    c.strokeStyle = '#8fc6e6';
    c.lineWidth = lw;
    c.stroke();
    c.save();
    c.translate(-0.8, -1.4);
    c.strokeStyle = '#e8f7ff';
    c.lineWidth = lw * 0.35;
    c.stroke();
    c.restore();
    // treasure: always on the navigator's map; runners only see it up close
    const [gx, gy] = m.gold;
    if (nav || reveal || Math.abs(gx - s.me.x) + Math.abs(gy - s.me.y) <= 2) {
      glow(c, X(gx), Y(gy), cs * 1.4, '#FFD23F', 0.7 + Math.sin(t * 4) * 0.2);
      gem(c, X(gx), Y(gy) + Math.sin(t * 3) * cs * 0.05, cs * 0.3, '#FFD23F', t);
      if (!s.key && s.ph === 'play') {
        // a padlock until my team holds a shard
        const lx = X(gx) + cs * 0.24, ly = Y(gy) + cs * 0.2, k = cs * 0.13;
        c.strokeStyle = '#fff';
        c.lineWidth = Math.max(1.5, k * 0.35);
        c.beginPath();
        c.arc(lx, ly - k * 0.6, k * 0.6, Math.PI, 0);
        c.stroke();
        rr(c, lx - k, ly - k * 0.6, k * 2, k * 1.6, k * 0.3);
        c.fillStyle = '#fff';
        c.fill();
      }
    }
    // shards: side prizes, glowing through the fog only up close
    m.shards.forEach(([sx, sy], k) => {
      if (s.got & (1 << k)) return;
      if (!(nav || reveal || Math.abs(sx - s.me.x) + Math.abs(sy - s.me.y) <= 2)) return;
      gem(c, X(sx), Y(sy) + Math.sin(t * 3 + k) * cs * 0.04, cs * 0.2, SHARD_COL, t + k);
    });
    // starts
    s.nav.forEach((_, tm) => {
      const [sx, sy] = m.starts[tm];
      if (!visible(sx, sy)) return;
      c.strokeStyle = rgba(TEAM_COL[tm], 0.6);
      c.lineWidth = 3;
      c.strokeRect(ox + sx * cs + 5, oy + sy * cs + 5, cs - 10, cs - 10);
    });
    // arrows glow through the fog
    for (const a of s.arrows) {
      const ax = X(a.x), ay = Y(a.y), pulse = 1 + Math.sin(t * 6) * 0.06;
      glow(c, ax, ay, cs * 0.9, TEAM_COL[s.team], 0.6);
      c.save();
      c.translate(ax, ay);
      c.rotate((a.d * Math.PI) / 2);
      c.scale(pulse, pulse);
      c.fillStyle = '#fff';
      c.beginPath();
      const k = cs * 0.32;
      c.moveTo(0, -k);
      c.lineTo(k * 0.85, k * 0.1);
      c.lineTo(k * 0.32, k * 0.1);
      c.lineTo(k * 0.32, k);
      c.lineTo(-k * 0.32, k);
      c.lineTo(-k * 0.32, k * 0.1);
      c.lineTo(-k * 0.85, k * 0.1);
      c.closePath();
      c.fill();
      c.restore();
    }
    // runners
    for (const p of s.ps) {
      const dp = this.drawPos(p.id, p.x, p.y, dt);
      blob(c, X(dp.x), Y(dp.y), cs * 0.28, playerById(ctx, p.id).color, t, { seed: p.id, mouth: 'smile' });
      c.strokeStyle = TEAM_COL[p.team];
      c.lineWidth = 3;
      c.beginPath();
      c.arc(X(dp.x), Y(dp.y), cs * 0.36, 0, TAU);
      c.stroke();
      if (nav || reveal) text(c, playerById(ctx, p.id).name, X(dp.x), Y(dp.y) - cs * 0.48, 10, '#fff', { weight: 600, shadow: true });
    }
    if (!nav) {
      const dp = this.drawPos(ctx.me, s.me.x, s.me.y, dt), hop = clamp(1 - (t - this.lastStep) / 0.15, 0, 1);
      glow(c, X(dp.x), Y(dp.y), cs * 0.9, TEAM_COL[s.team], 0.4);
      blob(c, X(dp.x), Y(dp.y) - hop * cs * 0.08, cs * 0.3, playerById(ctx, ctx.me).color, t, { seed: 0, mouth: 'smile', squash: hop * 0.1 });
    }
    // fog edge for runners
    if (!nav && !reveal) {
      const fx = X(this.cam.x), fy = Y(this.cam.y), g = c.createRadialGradient(fx, fy, cs * 1.1, fx, fy, cs * 2.6);
      g.addColorStop(0, 'rgba(11,22,38,0)');
      g.addColorStop(1, 'rgba(11,22,38,.92)');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
      if (s.hint) {
        // last seconds: the treasure calls out, a golden pointer shows its way (as the crow flies)
        // points at the treasure, or while locked at the nearest shard still out there
        let tx = gx, ty = gy;
        if (!s.key) {
          let bd = Infinity;
          m.shards.forEach(([sx, sy], k) => {
            const dd = Math.hypot(sx - s.me.x, sy - s.me.y);
            if (!(s.got & (1 << k)) && dd < bd) [bd, tx, ty] = [dd, sx, sy];
          });
        }
        const a = Math.atan2(ty - this.cam.y, tx - this.cam.x), R = cs * 1.35, px = fx + Math.cos(a) * R, py = fy + Math.sin(a) * R;
        glow(c, px, py, cs * 0.7, '#FFD23F', 0.6 + 0.3 * Math.sin(t * 8));
        c.save();
        c.translate(px, py);
        c.rotate(a + Math.PI / 2);
        c.fillStyle = '#FFD23F';
        c.beginPath();
        c.moveTo(0, -cs * 0.22);
        c.lineTo(cs * 0.16, cs * 0.12);
        c.lineTo(-cs * 0.16, cs * 0.12);
        c.closePath();
        c.fill();
        c.restore();
      }
    }
    c.restore();
    if (s.hint && s.ph === 'play' && !nav) text(c, s.key ? 'The treasure calls! Follow the gold pointer' : 'Hurry! The pointer shows a shard', w / 2, 108, 12, '#FFD23F', { weight: 700, shadow: true, max: w - 20 });

    // HUD
    if (s.ph === 'play') timeBar(c, w, (s.ends - now) / ROUND_MS, TEAM_COL[s.team]);
    rr(c, 12, 22, w - 24, 64, 16);
    c.fillStyle = 'rgba(5,15,30,.6)';
    c.fill();
    text(c, `Team ${TEAM_NAME[s.team]}${s.na > ARROWS ? ' · shards x2' : ''}`, 26, 42, 18, TEAM_COL[s.team], { align: 'left', weight: 700, max: w - 150 });
    text(c, !s.key ? (s.need > 1 ? `Chest locked: grab ${s.need} shards` : 'Chest locked: grab a shard first') : nav ? 'Chest open! Guide them to the treasure' : 'Chest open! Follow arrows to the treasure', 26, 66, 12, s.key ? '#3DDC97' : 'rgba(255,255,255,.8)', { align: 'left', max: w - 130 });
    text(c, s.fin ? 'Final round x2' : `Round ${s.round + 1} of ${s.rounds}`, w - 26, 42, 12, s.fin ? '#FFD23F' : 'rgba(255,255,255,.6)', { align: 'right', weight: s.fin ? 700 : 400 });
    text(c, `${s.wins[0]} : ${s.wins[1]}`, w - 26, 66, 16, '#fff', { align: 'right', weight: 700 });
    if (nav) {
      // compass rose in the space under the map, and the arrows still in hand
      const bottom = this.grid.oy + this.grid.cs * ROWS + 16, room = h - 120 - bottom;
      if (room > 70) {
        const cx = w / 2, cy = bottom + room / 2, R = Math.min(room * 0.42, 60);
        c.save();
        c.translate(cx, cy);
        c.rotate(Math.sin(t * 0.6) * 0.06);
        c.strokeStyle = 'rgba(255,210,63,.35)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.arc(0, 0, R, 0, TAU);
        c.stroke();
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * TAU - Math.PI / 2, long = k % 2 === 0, rad = long ? R * 0.95 : R * 0.55;
          c.beginPath();
          c.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          c.lineTo(Math.cos(a + 0.35) * R * 0.18, Math.sin(a + 0.35) * R * 0.18);
          c.lineTo(Math.cos(a - 0.35) * R * 0.18, Math.sin(a - 0.35) * R * 0.18);
          c.closePath();
          c.fillStyle = k === 0 ? '#FFD23F' : long ? 'rgba(232,247,255,.75)' : 'rgba(232,247,255,.35)';
          c.fill();
        }
        c.restore();
        text(c, 'N', cx, cy - R - 10, 13, '#FFD23F', { weight: 700 });
      }
      for (let k = 0; k < s.na; k++) {
        const used = k < s.arrows.length, x = w / 2 + (k - (s.na - 1) / 2) * 40, y = h - 104;
        c.save();
        c.translate(x, y);
        if (!used) glow(c, 0, 0, 22, TEAM_COL[s.team], 0.5);
        c.fillStyle = used ? 'rgba(255,255,255,.15)' : '#fff';
        c.beginPath();
        c.moveTo(0, -13);
        c.lineTo(11, 1);
        c.lineTo(4, 1);
        c.lineTo(4, 12);
        c.lineTo(-4, 12);
        c.lineTo(-4, 1);
        c.lineTo(-11, 1);
        c.closePath();
        c.fill();
        c.restore();
      }
      text(c, `${s.na - s.arrows.length} arrows left. Tap a square, tap again to turn`, w / 2, h - 74, 12, 'rgba(255,255,255,.75)', { max: w - 20 });
      text(c, 'No talking! Arrows only', w / 2, h - 50, 15, '#FFD23F', { weight: 700 });
    } else if (s.ph === 'play') {
      for (const b of this.pad()) {
        const ok = open(m.w, s.me.x, s.me.y, b.d);
        c.fillStyle = ok ? rgba(TEAM_COL[s.team], 0.85) : 'rgba(255,255,255,.08)';
        c.beginPath();
        c.arc(b.x, b.y, 28, 0, TAU);
        c.fill();
        c.save();
        c.translate(b.x, b.y);
        c.rotate((b.d * Math.PI) / 2);
        c.fillStyle = ok ? '#fff' : 'rgba(255,255,255,.25)';
        c.beginPath();
        c.moveTo(0, -11);
        c.lineTo(10, 6);
        c.lineTo(-10, 6);
        c.closePath();
        c.fill();
        c.restore();
      }
      text(c, 'or swipe', this.w / 2, this.h - 112, 11, 'rgba(255,255,255,.5)');
    }
    vignette(c, w, h, 0.4);
    banner(c, w, h * 0.45, this.bannerText, (t - this.bannerAt) / 1.6, '#fff', 30);
  }

  private drawPos(id: number, x: number, y: number, dt: number) {
    const p = this.draw.get(id) ?? { x, y };
    if (Math.abs(p.x - x) + Math.abs(p.y - y) > 2) {
      p.x = x;
      p.y = y;
    }
    p.x = mix(p.x, x, 1 - Math.exp(-22 * dt));
    p.y = mix(p.y, y, 1 - Math.exp(-22 * dt));
    this.draw.set(id, p);
    return p;
  }
}

export const whisperMap: GameDef = {
  id: 'whisper',
  name: 'Whisper Map',
  min: 4,
  max: 8,
  kind: 'Teams',
  blurb: 'One teammate sees the maze. Everyone else sees fog and the arrows they drop.',
  how: ['Race the other team to the treasure (3 pts). Last round x2', 'Your chest stays locked until your team grabs a shard (1 pt)', 'Navigator sees all, drops 3 arrows. Runners see fog. No talking!'],
  accent: '#4CC9F0',
  host: () => new WhisperHost(),
  view: () => new WhisperView(),
};
