// Whisper Map: two teams, one shared maze. Each team's navigator sees the whole maze; the runners see
// only fog around them and the glowing arrows their navigator drops, three at a time. No talking!
// First runner to the treasure wins the round for their team. The navigator changes every round.

import { TAU, clamp, hash, mix, rgba, type C2D } from '../render/draw.ts';
import { HEAD, NOTE, grid, ink, say } from '../render/theme.ts';
import { rng, type GameDef, type HostApi, type HostGame, type Rank, type View, type ViewCtx } from './api.ts';
import { playerById, pointer } from './kit.ts';

export const COLS = 9, ROWS = 11;
const ROUND_MS = 45000, HINT_MS = 15000, BREAK_MS = 3500, STEP_MS = 150, ARROWS = 3, GOLD_PTS = 3;
/** Big rooms (6-8) have two or three runners a side: more shards, and the chest needs two of them. */
export const shardCount = (n: number) => (n >= 6 ? 6 : 4);
const keysNeeded = (n: number) => (n >= 6 ? 2 : 1);
export const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const; // up right down left
const WALL = [1, 2, 4, 8];
const TEAM_COL = ['#D7263D', NOTE.pen]; // red pen, blue pen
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
  private roundAt = -9;
  private fog: HTMLCanvasElement | null = null;
  private fogKey = '';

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
      this.roundAt = this.t;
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
        ctx.fx.confetti(this.w, 90, [NOTE.yellow, NOTE.pink, NOTE.green, TEAM_COL[e.team]]);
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
    // Notebook: navy pen on graph paper, highlighter for what matters
    if (!s || !m) {
      grid(c, w, h, 12, NOTE.paper, NOTE.grid, NOTE.grid5);
      return;
    }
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
    // the graph paper is ruled to the maze: four squares to a cell, so the maze sits on the grid
    grid(c, w, h, cs / 4, NOTE.paper, NOTE.grid, NOTE.grid5, ox, oy);
    const X = (x: number) => ox + (x + 0.5) * cs, Y = (y: number) => oy + (y + 0.5) * cs;
    const near = (x: number, y: number) => Math.abs(x - s.me.x) + Math.abs(y - s.me.y) <= 1;
    const visible = (x: number, y: number) => nav || reveal || near(x, y);
    const team = TEAM_COL[s.team], drawK = clamp((t - this.roundAt) / 0.7, 0, 1);
    c.save();
    if (!nav && !reveal) {
      c.beginPath();
      c.rect(0, 96, w, h - 96 - 190);
      c.clip();
    }
    // the navigator's map: a ruled border with measuring ticks
    if (nav || reveal) {
      const fw = cs * COLS, fh = cs * ROWS, pad = 8;
      c.strokeStyle = NOTE.ink;
      c.lineWidth = 1.5;
      c.strokeRect(Math.round(ox - pad) + 0.5, Math.round(oy - pad) + 0.5, Math.round(fw + pad * 2), Math.round(fh + pad * 2));
      c.lineWidth = 1;
      c.beginPath();
      for (let i = 0; i <= COLS; i++) {
        const x = Math.round(ox + i * cs) + 0.5;
        c.moveTo(x, oy - pad);
        c.lineTo(x, oy - pad - (i % 3 === 0 ? 7 : 4));
      }
      for (let j = 0; j <= ROWS; j++) {
        const y = Math.round(oy + j * cs) + 0.5;
        c.moveTo(ox - pad, y);
        c.lineTo(ox - pad - (j % 3 === 0 ? 7 : 4), y);
      }
      c.stroke();
    }
    // cells I remember (seen before, out of sight now): a faint pencil hatch
    if (!nav && !reveal) {
      c.strokeStyle = rgba(NOTE.ink, 0.1);
      c.lineWidth = 1;
      c.beginPath();
      this.seenCells.forEach((i) => {
        const x = i % COLS, y = (i / COLS) | 0;
        if (visible(x, y)) return;
        const x0 = ox + x * cs, y0 = oy + y * cs;
        for (let k = 0.25; k < 1; k += 0.25) {
          c.moveTo(x0 + k * cs, y0 + cs);
          c.lineTo(x0 + cs, y0 + k * cs);
        }
      });
      c.stroke();
    }
    // walls: navy pen strokes that draw themselves row by row at the start of a round
    const wallPath = (vis: boolean) => {
      c.beginPath();
      const rows = Math.min(ROWS, Math.ceil(drawK * ROWS + 0.001));
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < COLS; x++) {
          const v = visible(x, y), mem = this.seenCells.has(at(x, y));
          if (vis ? !v : v || !mem) continue;
          const cw = m.w[at(x, y)], x0 = ox + x * cs, y0 = oy + y * cs, j = (hash(x * 7 + y * 13) - 0.5) * cs * 0.03;
          if (cw & 1) {
            c.moveTo(x0, y0 + j);
            c.lineTo(x0 + cs, y0 - j);
          }
          if (cw & 2) {
            c.moveTo(x0 + cs + j, y0);
            c.lineTo(x0 + cs - j, y0 + cs);
          }
          if (cw & 4) {
            c.moveTo(x0, y0 + cs - j);
            c.lineTo(x0 + cs, y0 + cs + j);
          }
          if (cw & 8) {
            c.moveTo(x0 - j, y0);
            c.lineTo(x0 + j, y0 + cs);
          }
        }
    };
    const lw = Math.max(2.5, cs * 0.075);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    wallPath(false);
    c.strokeStyle = rgba(NOTE.ink, 0.3);
    c.lineWidth = lw * 0.8;
    c.stroke();
    wallPath(true);
    c.strokeStyle = NOTE.ink;
    c.lineWidth = lw;
    c.stroke();
    // treasure: always on the navigator's map; runners only see it up close
    const [gx, gy] = m.gold;
    if (nav || reveal || Math.abs(gx - s.me.x) + Math.abs(gy - s.me.y) <= 2) {
      const tx = X(gx), ty = Y(gy) + Math.sin(t * 3) * cs * 0.03;
      ring(c, tx, ty, cs * 0.42, NOTE.yellow, cs * 0.16, t * 0.4);
      chest(c, tx, ty, cs * 0.3, !s.key && s.ph === 'play');
      penCircle(c, tx, ty, cs * 0.44, NOTE.ink, 1.5, gx * 3 + gy);
    }
    // shards: small pen diamonds, circled in pink highlighter
    m.shards.forEach(([sx, sy], k) => {
      if (s.got & (1 << k)) return;
      if (!(nav || reveal || Math.abs(sx - s.me.x) + Math.abs(sy - s.me.y) <= 2)) return;
      const x = X(sx), y = Y(sy) + Math.sin(t * 3 + k) * cs * 0.03, r = cs * 0.2;
      ring(c, x, y, cs * 0.3, NOTE.pink, cs * 0.12, k);
      c.beginPath();
      c.moveTo(x, y - r);
      c.lineTo(x + r * 0.7, y);
      c.lineTo(x, y + r);
      c.lineTo(x - r * 0.7, y);
      c.closePath();
      c.fillStyle = NOTE.paper;
      c.fill();
      c.strokeStyle = NOTE.ink;
      c.lineWidth = 1.8;
      c.stroke();
      c.beginPath();
      c.moveTo(x - r * 0.7, y);
      c.lineTo(x + r * 0.7, y);
      c.moveTo(x, y - r);
      c.lineTo(x - r * 0.25, y);
      c.lineTo(x, y + r);
      c.lineWidth = 1;
      c.stroke();
    });
    // starts: a dashed pen square in the team's colour
    s.nav.forEach((_, tm) => {
      const [sx, sy] = m.starts[tm];
      if (!visible(sx, sy)) return;
      c.save();
      c.setLineDash([4, 4]);
      c.strokeStyle = TEAM_COL[tm];
      c.lineWidth = 2;
      c.strokeRect(ox + sx * cs + 5, oy + sy * cs + 5, cs - 10, cs - 10);
      c.restore();
    });
    // arrows: pen arrows over a yellow highlighter swipe; runners see them on top of the fog
    const drawArrows = () => {
      for (const a of s.arrows) {
        const ax = X(a.x), ay = Y(a.y), k = cs * 0.32 * (1 + Math.sin(t * 6) * 0.04);
        c.save();
        c.translate(ax, ay);
        c.rotate((a.d * Math.PI) / 2);
        c.globalCompositeOperation = 'multiply';
        c.fillStyle = NOTE.yellow;
        c.fillRect(-k * 0.55, -k * 1.05, k * 1.1, k * 2.1);
        c.globalCompositeOperation = 'source-over';
        penArrow(c, k, team, Math.max(2.5, cs * 0.07));
        c.restore();
      }
    };
    if (nav || reveal) drawArrows();
    // runners
    for (const p of s.ps) {
      const dp = this.drawPos(p.id, p.x, p.y, dt);
      inkChap(c, X(dp.x), Y(dp.y), cs * 0.26, ink(playerById(ctx, p.id).color), t, p.id);
      penCircle(c, X(dp.x), Y(dp.y), cs * 0.36, TEAM_COL[p.team], 2.5, p.id);
      if (nav || reveal) {
        const nm = playerById(ctx, p.id).name.toUpperCase(), ny = Y(dp.y) - cs * 0.56;
        c.font = `700 11px ${HEAD}`;
        const nw = c.measureText(nm).width + 6;
        c.fillStyle = NOTE.paper;
        c.fillRect(X(dp.x) - nw / 2, ny - 7, nw, 14);
        say(c, nm, X(dp.x), ny, 11, NOTE.ink);
      }
    }
    if (!nav) {
      const dp = this.drawPos(ctx.me, s.me.x, s.me.y, dt), hop = clamp(1 - (t - this.lastStep) / 0.15, 0, 1);
      ring(c, X(dp.x), Y(dp.y), cs * 0.36, NOTE.yellow, cs * 0.14, 0);
      inkChap(c, X(dp.x), Y(dp.y) - hop * cs * 0.08, cs * 0.28, ink(playerById(ctx, ctx.me).color), t, 0, hop * 0.1);
      penCircle(c, X(dp.x), Y(dp.y), cs * 0.4, team, 2.5, 3);
    }
    // fog for runners: paper laid over the page, pencil-hatched, with a torn round window around me
    if (!nav && !reveal) {
      const fx = X(this.cam.x), fy = Y(this.cam.y), R = cs * 1.62;
      // the fog sheet never moves on screen (the camera keeps me centred), so it is drawn once and cached
      const key = `${w}|${h}|${Math.round(R)}|${Math.round(fx)}|${Math.round(fy)}`;
      if (key !== this.fogKey) {
        this.fogKey = key;
        this.fog = null;
        if (typeof document !== 'undefined') {
          const cv = document.createElement('canvas'), dpr = Math.min(3, globalThis.devicePixelRatio || 1);
          cv.width = Math.ceil(w * dpr);
          cv.height = Math.ceil(h * dpr);
          const g = cv.getContext('2d');
          if (g) {
            g.scale(dpr, dpr);
            fogSheet(g as unknown as C2D, w, h, fx, fy, R);
            this.fog = cv;
          }
        }
      }
      if (this.fog) c.drawImage(this.fog, 0, 0, w, h);
      else fogSheet(c, w, h, fx, fy, R);
      penCircle(c, fx, fy, R, rgba(NOTE.ink, 0.45), 1.2, 9);
      drawArrows();
      if (s.hint) {
        // last seconds: the treasure calls out, a pointer shows its way (as the crow flies)
        // points at the treasure, or while locked at the nearest shard still out there
        let tx = gx, ty = gy;
        if (!s.key) {
          let bd = Infinity;
          m.shards.forEach(([sx, sy], k) => {
            const dd = Math.hypot(sx - s.me.x, sy - s.me.y);
            if (!(s.got & (1 << k)) && dd < bd) [bd, tx, ty] = [dd, sx, sy];
          });
        }
        const a = Math.atan2(ty - this.cam.y, tx - this.cam.x), RR = cs * 1.35 + Math.sin(t * 8) * cs * 0.04, px = fx + Math.cos(a) * RR, py = fy + Math.sin(a) * RR;
        c.save();
        c.translate(px, py);
        c.rotate(a + Math.PI / 2);
        c.beginPath();
        c.moveTo(0, -cs * 0.24);
        c.lineTo(cs * 0.17, cs * 0.12);
        c.lineTo(-cs * 0.17, cs * 0.12);
        c.closePath();
        c.fillStyle = NOTE.yellow;
        c.fill();
        c.strokeStyle = NOTE.ink;
        c.lineWidth = 2;
        c.stroke();
        c.restore();
      }
    }
    c.restore();
    if (s.hint && s.ph === 'play' && !nav) note(c, s.key ? 'The treasure calls! Follow the pointer' : 'Hurry! The pointer shows a shard', w / 2, 108, 13, NOTE.ink, NOTE.yellow, 'center', w - 20);

    // HUD: written on the page, top of the sheet ruled off with one pen line
    if (s.ph === 'play') {
      // time: a measuring line along the top, highlighter fills what is left
      const k = clamp((s.ends - now) / ROUND_MS, 0, 1);
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = k < 0.15 && Math.floor(t * 5) % 2 ? NOTE.pink : NOTE.yellow;
      c.fillRect(0, 2, w * k, 8);
      c.globalCompositeOperation = 'source-over';
      c.strokeStyle = NOTE.ink;
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(0, 10.5);
      c.lineTo(w, 10.5);
      for (let i = 0; i <= 45; i++) {
        const x = Math.round((i / 45) * w) + 0.5;
        c.moveTo(x, 10.5);
        c.lineTo(x, i % 5 === 0 ? 4 : 7);
      }
      c.stroke();
    }
    c.fillStyle = rgba(NOTE.paper, 0.92);
    c.fillRect(12, 22, w - 24, 64);
    c.strokeStyle = NOTE.ink;
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(12, 86.5);
    c.lineTo(w - 12, 86.5);
    c.stroke();
    const tn = `Team ${TEAM_NAME[s.team]}${s.na > ARROWS ? ' · shards x2' : ''}`;
    say(c, tn, 22, 42, 22, team, { align: 'left' });
    c.font = `700 22px ${HEAD}`;
    c.fillStyle = team;
    c.fillRect(22, 54, Math.min(w - 170, c.measureText(tn.toUpperCase()).width), 2);
    note(c, !s.key ? (s.need > 1 ? `Chest locked: grab ${s.need} shards` : 'Chest locked: grab a shard first') : nav ? 'Chest open! Guide them to the treasure' : 'Chest open! Follow arrows to the treasure', 22, 72, 12, NOTE.ink, s.key ? NOTE.green : '', 'left', w - 130);
    note(c, s.fin ? 'Final round x2' : `Round ${s.round + 1} of ${s.rounds}`, w - 22, 40, 12, NOTE.ink, s.fin ? NOTE.yellow : '', 'right');
    say(c, `${s.wins[0]} : ${s.wins[1]}`, w - 22, 68, 22, NOTE.ink, { align: 'right' });
    if (nav) {
      // compass rose drawn in pen under the map, and the arrows still in hand
      const bottom = this.grid.oy + this.grid.cs * ROWS + 16, room = h - 120 - bottom;
      if (room > 70) {
        const cx = w / 2, cy = bottom + room / 2, R = Math.min(room * 0.42, 60);
        c.save();
        c.translate(cx, cy);
        c.rotate(Math.sin(t * 0.6) * 0.06);
        c.strokeStyle = NOTE.ink;
        c.lineWidth = 1.5;
        c.beginPath();
        c.arc(0, 0, R, 0, TAU);
        c.stroke();
        c.lineWidth = 1;
        c.beginPath();
        c.arc(0, 0, R * 0.82, 0, TAU);
        for (let k = 0; k < 32; k++) {
          const a = (k / 32) * TAU;
          c.moveTo(Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82);
          c.lineTo(Math.cos(a) * R * (k % 4 === 0 ? 0.7 : 0.76), Math.sin(a) * R * (k % 4 === 0 ? 0.7 : 0.76));
        }
        c.stroke();
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * TAU - Math.PI / 2, long = k % 2 === 0, rad = long ? R * 0.95 : R * 0.55;
          c.beginPath();
          c.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          c.lineTo(Math.cos(a + 0.35) * R * 0.18, Math.sin(a + 0.35) * R * 0.18);
          c.lineTo(Math.cos(a - 0.35) * R * 0.18, Math.sin(a - 0.35) * R * 0.18);
          c.closePath();
          c.fillStyle = k === 0 ? NOTE.pen : long ? NOTE.paper : rgba(NOTE.ink, 0.15);
          c.fill();
          c.lineWidth = long ? 1.5 : 1;
          c.strokeStyle = NOTE.ink;
          c.stroke();
        }
        c.restore();
        say(c, 'N', cx, cy - R - 11, 15, NOTE.ink);
      }
      for (let k = 0; k < s.na; k++) {
        const used = k < s.arrows.length, x = w / 2 + (k - (s.na - 1) / 2) * 40, y = h - 104;
        c.save();
        c.translate(x, y);
        if (!used) {
          c.globalCompositeOperation = 'multiply';
          c.fillStyle = NOTE.yellow;
          c.fillRect(-10, -15, 20, 30);
          c.globalCompositeOperation = 'source-over';
        }
        penArrow(c, 13, used ? rgba(NOTE.ink, 0.25) : team, 2.5);
        if (used) {
          // spent: struck through in pen
          c.strokeStyle = rgba(NOTE.ink, 0.6);
          c.lineWidth = 1.5;
          c.beginPath();
          c.moveTo(-12, 10);
          c.lineTo(12, -10);
          c.stroke();
        }
        c.restore();
      }
      note(c, `${s.na - s.arrows.length} arrows left. Tap a square, tap again to turn`, w / 2, h - 74, 12, NOTE.ink, '', 'center', w - 20);
      note(c, 'No talking! Arrows only', w / 2, h - 50, 16, NOTE.ink, NOTE.pink, 'center');
    } else if (s.ph === 'play') {
      for (const b of this.pad()) {
        const ok = open(m.w, s.me.x, s.me.y, b.d);
        c.beginPath();
        c.arc(b.x, b.y, 28, 0, TAU);
        c.fillStyle = NOTE.paper;
        c.fill();
        c.save();
        if (!ok) c.setLineDash([3, 4]);
        c.strokeStyle = ok ? team : rgba(NOTE.ink, 0.3);
        c.lineWidth = ok ? 2.5 : 1.5;
        c.stroke();
        c.restore();
        c.save();
        c.translate(b.x, b.y);
        c.rotate((b.d * Math.PI) / 2);
        penArrow(c, 13, ok ? NOTE.ink : rgba(NOTE.ink, 0.25), 2.5);
        c.restore();
      }
      say(c, 'or swipe', this.w / 2, this.h - 112, 11, rgba(NOTE.ink, 0.6), { caps: false });
    }
    penBanner(c, w, h * 0.45, this.bannerText, t - this.bannerAt, 1.6, 30);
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

// ---- Notebook drawing helpers (local to Whisper Map) ----

/** A highlighter ring (multiply), slightly uneven like a hand swipe. */
function ring(c: C2D, x: number, y: number, r: number, col: string, wdt: number, seed: number): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.strokeStyle = col;
  c.lineWidth = wdt;
  c.lineCap = 'round';
  c.beginPath();
  c.ellipse(x, y, r * 1.06, r * 0.94, 0.3 + seed, 0, TAU);
  c.stroke();
  c.restore();
}

/** A hand-drawn pen circle: one loop that overshoots its start a little. */
function penCircle(c: C2D, x: number, y: number, r: number, col: string, lw: number, seed: number): void {
  const a0 = hash(seed * 11) * TAU;
  c.strokeStyle = col;
  c.lineWidth = lw;
  c.lineCap = 'round';
  c.beginPath();
  for (let i = 0; i <= 28; i++) {
    const a = a0 + (i / 26) * TAU, k = 1 + (i / 28) * 0.07 + Math.sin(a * 3 + seed) * 0.015;
    const px = x + Math.cos(a) * r * k, py = y + Math.sin(a) * r * k * 0.96;
    i ? c.lineTo(px, py) : c.moveTo(px, py);
  }
  c.stroke();
}

/** A pen arrow pointing up (rotate the canvas to aim it): a shaft and an open head. */
function penArrow(c: C2D, k: number, col: string, lw: number): void {
  c.strokeStyle = col;
  c.lineWidth = lw;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(0, k);
  c.lineTo(0, -k * 0.9);
  c.moveTo(-k * 0.6, -k * 0.3);
  c.lineTo(0, -k * 0.95);
  c.lineTo(k * 0.6, -k * 0.3);
  c.stroke();
}

/** The treasure chest in pen line, with a padlock while it is locked. */
function chest(c: C2D, x: number, y: number, r: number, locked: boolean): void {
  const w = r * 1.7, h = r * 1.2, x0 = x - w / 2, y0 = y - h * 0.35;
  c.lineJoin = 'round';
  c.fillStyle = NOTE.paper;
  c.strokeStyle = NOTE.ink;
  c.lineWidth = Math.max(1.5, r * 0.1);
  c.beginPath();
  c.moveTo(x0, y0);
  c.quadraticCurveTo(x, y0 - h * 0.7, x0 + w, y0);
  c.lineTo(x0 + w, y0 + h);
  c.lineTo(x0, y0 + h);
  c.closePath();
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(x0, y0 + h * 0.18);
  c.lineTo(x0 + w, y0 + h * 0.18);
  c.moveTo(x0 + w * 0.22, y0 - h * 0.3);
  c.lineTo(x0 + w * 0.22, y0 + h);
  c.moveTo(x0 + w * 0.78, y0 - h * 0.3);
  c.lineTo(x0 + w * 0.78, y0 + h);
  c.stroke();
  if (locked) {
    const lx = x, ly = y0 + h * 0.5, k = r * 0.32;
    c.beginPath();
    c.arc(lx, ly - k * 0.5, k * 0.6, Math.PI, 0);
    c.stroke();
    c.beginPath();
    c.rect(lx - k, ly - k * 0.5, k * 2, k * 1.5);
    c.fillStyle = NOTE.ink;
    c.fill();
  } else {
    c.fillStyle = NOTE.ink;
    c.fillRect(x - r * 0.1, y0 + h * 0.3, r * 0.2, r * 0.25);
  }
}

/** A player drawn in pen: flat ink-coloured disc, navy outline, dot eyes. No shadow. */
function inkChap(c: C2D, x: number, y: number, r: number, col: string, t: number, seed: number, squash = 0): void {
  c.save();
  c.translate(x, y);
  c.scale(1 + squash, 1 - squash);
  c.beginPath();
  c.arc(0, 0, r, 0, TAU);
  c.fillStyle = col;
  c.fill();
  c.strokeStyle = NOTE.ink;
  c.lineWidth = Math.max(1.5, r * 0.12);
  c.stroke();
  const blink = Math.sin(t * 1.7 + seed * 2.3) > 0.985;
  c.fillStyle = NOTE.ink;
  for (const sx of [-1, 1]) {
    c.beginPath();
    c.ellipse(sx * r * 0.32, -r * 0.1, r * 0.1, blink ? r * 0.03 : r * 0.15, 0, 0, TAU);
    c.fill();
  }
  c.restore();
}

/** A line of condensed capitals with an optional highlighter swipe behind it. */
function note(c: C2D, s: string, x: number, y: number, size: number, col: string, hl: string, align: CanvasTextAlign, max?: number): void {
  c.font = `700 ${size}px ${HEAD}`;
  const t = s.toUpperCase();
  let tw = c.measureText(t).width;
  if (max && tw > max) {
    size = Math.max(8, Math.floor((size * max) / tw));
    c.font = `700 ${size}px ${HEAD}`;
    tw = c.measureText(t).width;
  }
  const x0 = align === 'left' ? x : align === 'right' ? x - tw : x - tw / 2;
  if (hl) {
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = hl;
    c.beginPath();
    c.moveTo(x0 - 4, y - size * 0.5);
    c.lineTo(x0 + tw + 4, y - size * 0.62);
    c.lineTo(x0 + tw + 4, y + size * 0.5);
    c.lineTo(x0 - 4, y + size * 0.62);
    c.closePath();
    c.fill();
    c.restore();
  }
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillStyle = col;
  c.fillText(t, x0, y);
}

/** Big moments: written on left to right in pen, then a highlighter sweeps behind it. */
function penBanner(c: C2D, w: number, y: number, s: string, age: number, life: number, size: number): void {
  if (!s || age < 0 || age > life) return;
  c.font = `700 ${size}px ${HEAD}`;
  const t = s.toUpperCase();
  let tw = c.measureText(t).width;
  if (tw > w - 40) {
    size *= (w - 40) / tw;
    c.font = `700 ${size}px ${HEAD}`;
    tw = c.measureText(t).width;
  }
  const write = clamp(age / 0.35, 0, 1), sweep = clamp((age - 0.25) / 0.25, 0, 1), out = clamp((age - life + 0.3) / 0.3, 0, 1);
  const x0 = w / 2 - tw / 2, bh = size * 1.7;
  c.save();
  c.globalAlpha = 1 - out;
  c.fillStyle = NOTE.paper;
  c.fillRect(x0 - 18, y - bh / 2, tw + 36, bh);
  c.strokeStyle = NOTE.ink;
  c.lineWidth = 1.5;
  c.strokeRect(x0 - 18, y - bh / 2, tw + 36, bh);
  c.globalCompositeOperation = 'multiply';
  c.fillStyle = NOTE.yellow;
  const e = 1 - Math.pow(1 - sweep, 3);
  c.beginPath();
  c.moveTo(x0 - 6, y - size * 0.42);
  c.lineTo(x0 - 6 + (tw + 12) * e, y - size * 0.55);
  c.lineTo(x0 - 6 + (tw + 12) * e, y + size * 0.45);
  c.lineTo(x0 - 6, y + size * 0.55);
  c.closePath();
  c.fill();
  c.globalCompositeOperation = 'source-over';
  c.beginPath();
  c.rect(x0 - 2, y - size, (tw + 4) * write, size * 2);
  c.clip();
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillStyle = NOTE.ink;
  c.fillText(t, x0, y + 1);
  c.restore();
}

/** Fog for runners: paper laid over the page, pencil-hatched, with a torn round window around me. */
function fogSheet(c: C2D, w: number, h: number, fx: number, fy: number, R: number): void {
  c.save();
  c.beginPath();
  c.rect(0, 0, w, h);
  for (let i = 0; i <= 40; i++) {
    const a = (-i / 40) * TAU, r2 = R * (1 + (hash(i * 5) - 0.5) * 0.06);
    i ? c.lineTo(fx + Math.cos(a) * r2, fy + Math.sin(a) * r2) : c.moveTo(fx + Math.cos(a) * r2, fy + Math.sin(a) * r2);
  }
  c.closePath();
  c.fillStyle = rgba(NOTE.paper, 0.9);
  c.fill('evenodd');
  c.clip('evenodd');
  c.strokeStyle = rgba(NOTE.ink, 0.13);
  c.lineWidth = 1;
  c.beginPath();
  for (let d = -h; d < w; d += 9) {
    c.moveTo(d, h);
    c.lineTo(d + h, 0);
  }
  c.stroke();
  c.restore();
}
