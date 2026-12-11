// Huddle Hop: everyone steers one little blob through the same side-view level. Nobody can finish alone:
// stand on heads to climb, crowd a plate to hold a gate, push the heavy crate together, stomp the
// see-saw to fling a friend up a cliff, and let the one blob whose colour matches the glass wall through.
// The level clears only when the whole huddle stands at the door.

import { TAU, clamp, hash, mix, rgba, rr, shade, type C2D } from '../render/draw.ts';
import { HEAD, SHAPES, block, chap, circlePath, cut, disc, ink, paper, rectPath, say as sayT } from '../render/theme.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { DELAY, Interp, banner, playerById, pointer, timeBar } from './kit.ts';

export const ROWS = 12;
export const PW = 0.8, PH = 0.9;
const G = 40, JUMP = 13.9, SPEED = 6, LAUNCH = 21, PUSH = 2.4, STEP = 1 / 60, TOTAL = 150;
const CLEAR_MS = 2800, FAIL_MS = 2500;

interface PlateSpec { need: number; hold: number } // need 0 = everyone
interface LevelSpec { name: string; hint: string; time: number; w: number; plates: PlateSpec[]; block?: number; build(s: (x: number, y: number, ch: string) => void, r: (x0: number, y0: number, x1: number, y1: number, ch: string) => void): void }

const SPECS: LevelSpec[] = [
  {
    name: 'Hop On', hint: 'Stand on a friend to climb. Bring the key to the door', time: 35, w: 44, plates: [{ need: 2, hold: 3 }],
    build(s, r) {
      r(14, 8, 14, 10, 'h');
      s(13, 9, 's');
      r(22, 8, 24, 8, '#');
      s(23, 7, 'k');
      s(19, 9, 'f');
      r(27, 10, 29, 10, 'p');
      r(33, 7, 33, 10, 'P');
      r(33, 0, 33, 6, '#');
      s(40, 10, 'E');
    },
  },
  {
    name: 'All Aboard', hint: 'Everyone on the plate, then run! Push the crate together', time: 40, w: 46, plates: [{ need: 0, hold: 3 }], block: 3,
    build(s, r) {
      r(6, 10, 10, 10, 'p');
      r(15, 7, 15, 10, 'P');
      r(15, 0, 15, 6, '#');
      s(21, 9, 'b');
      r(32, 7, 45, 10, '#');
      s(41, 6, 'E');
    },
  },
  {
    name: 'Fling', hint: 'Stomp the see-saw together to fling a friend up the cliff', time: 40, w: 46, plates: [{ need: 1, hold: Infinity }],
    build(s, r) {
      r(7, 11, 9, 11, 'l');
      r(11, 11, 13, 11, 'r');
      r(15, 6, 24, 10, '#');
      r(15, 9, 24, 10, '.');
      r(15, 9, 15, 10, 'P');
      r(19, 5, 20, 5, 'p');
      s(23, 5, 'k');
      r(32, 8, 32, 10, 'h');
      s(31, 9, 's');
      s(41, 10, 'E');
    },
  },
  {
    name: 'Your Colour', hint: 'Only one blob can pass the glass. Then climb as a tower', time: 45, w: 50, plates: [{ need: 1, hold: Infinity }, { need: 0, hold: 3.5 }],
    build(s, r) {
      r(9, 0, 9, 10, 'c');
      r(12, 10, 13, 10, 'p');
      s(18, 10, 'k');
      r(24, 7, 24, 10, 'h');
      s(23, 9, 's');
      r(29, 10, 33, 10, 'q');
      r(38, 7, 38, 10, 'Q');
      r(38, 0, 38, 6, '#');
      s(45, 10, 'E');
    },
  },
  {
    name: 'Long Way Home', hint: 'Everything at once: climb, crowd, fling, unlock', time: 45, w: 54, plates: [{ need: 0, hold: 3 }, { need: 1, hold: Infinity }],
    build(s, r) {
      r(7, 8, 7, 10, 'h');
      s(6, 9, 's');
      r(11, 10, 14, 10, 'p');
      r(18, 7, 18, 10, 'P');
      r(18, 0, 18, 6, '#');
      r(21, 11, 23, 11, 'l');
      r(25, 11, 27, 11, 'r');
      r(29, 6, 38, 10, '#');
      r(29, 9, 38, 10, '.');
      r(29, 9, 29, 10, 'Q');
      r(32, 5, 33, 5, 'q');
      s(37, 5, 'k');
      s(49, 10, 'E');
    },
  },
];

export interface Plate { ch: string; x0: number; x1: number; row: number; need: number; hold: number; gx: number }
export interface Level { i: number; name: string; hint: string; time: number; w: number; g: string[][]; exit: [number, number]; key: [number, number] | null; block: [number, number] | null; blockNeed: number; plates: Plate[]; hk: Map<number, { top: number; k: number }>; see: number }

export function level(i: number): Level {
  const sp = SPECS[i], g: string[][] = Array.from({ length: ROWS }, (_, y) => Array.from({ length: sp.w }, () => (y === ROWS - 1 ? '#' : '.')));
  const set = (x: number, y: number, ch: string) => {
    if (x >= 0 && y >= 0 && x < sp.w && y < ROWS) g[y][x] = ch;
  };
  sp.build(set, (x0, y0, x1, y1, ch) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, ch);
  });
  let exit: [number, number] = [sp.w - 4, 10], key: [number, number] | null = null, block: [number, number] | null = null, see = -1;
  const plates: Plate[] = [], hk = new Map<number, { top: number; k: number }>();
  for (let y = 0; y < ROWS; y++)
    for (let x = 0; x < sp.w; x++) {
      const ch = g[y][x];
      if (ch === 'E') (exit = [x, y]), (g[y][x] = '.');
      else if (ch === 'k') (key = [x, y]), (g[y][x] = '.');
      else if (ch === 'b') (block = [x, y]), (g[y][x] = '.');
      else if (ch === 'p' || ch === 'q') {
        const pl = plates.find((p) => p.ch === ch);
        if (pl) pl.x1 = x + 1;
        else {
          const spec = sp.plates[ch === 'p' ? 0 : 1];
          plates.push({ ch, x0: x, x1: x + 1, row: y, need: spec.need, hold: spec.hold, gx: -1 });
        }
      } else if (ch === 'h') {
        const c = hk.get(x);
        if (!c) hk.set(x, { top: y, k: 0 });
        else c.k++;
      } else if (ch === 'r' && see < 0) see = x - 1;
    }
  plates.sort((a, b) => a.ch.localeCompare(b.ch));
  for (const p of plates) p.gx = g[0].map((_, x) => x).find((x) => g.some((row) => row[x] === p.ch.toUpperCase())) ?? -1;
  return { i, name: sp.name, hint: sp.hint, time: sp.time, w: sp.w, g, exit, key, block, blockNeed: sp.block ?? 0, plates, hk, see };
}
export const LEVELS = SPECS.length;

/** What the terrain looks like right now: shared by host physics and every screen. */
export interface Terr { act: number; sOn: boolean; gates: number[]; chosen: number }

/** Top row of a stack wall: its height drops when fewer players are around to build the tower. */
export function wallTop(lv: Level, x: number, t: Terr): number {
  const c = lv.hk.get(x);
  if (!c) return 99;
  const bottom = c.top + c.k;
  return bottom - Math.min(c.k, Math.max(1, t.act));
}
export function solid(lv: Level, t: Terr, x: number, y: number, pid = -1): boolean {
  if (x < 0 || x >= lv.w) return true;
  if (y < 0) return x < lv.w; // a lid on the level: no climbing over the top
  if (y >= ROWS) return false;
  const ch = lv.g[y][x];
  switch (ch) {
    case '#': case 'l': case 'r': return true;
    case 'h': return y >= wallTop(lv, x, t);
    case 's': return t.sOn || t.act < 2;
    case 'f': return t.act < 2;
    case 'P': case 'Q': return (t.gates[ch === 'P' ? 0 : 1] ?? 0) < 0.5;
    case 'c': return pid !== t.chosen && (t.gates[0] ?? 0) < 0.5;
  }
  return false;
}

interface Body { id: number; x: number; y: number; vx: number; vy: number; m: number; jump: boolean; jb: number; coy: number; ground: boolean; firm: boolean; on: number; sx: number; sy: number; gone: boolean; face: number; zone: boolean; base: number; push: number }
interface Snap {
  lv: number; ph: 'play' | 'clear' | 'fail' | 'over'; ends: number; t0: number;
  ps: number[][]; // id, x, y, vx, vy, flags
  key: number[] | null; // x, y, carrier (-1 none)
  open: boolean; g: number[]; pc: number[]; pn: number[]; hl: number[]; b: number[] | null; bn: number; ch: number; act: number; sOn: boolean; tilt: number; cl: number; zone: number;
}
const r2 = (v: number) => Math.round(v * 100) / 100;

class HuddleHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private seed = 0;
  private lv!: Level;
  private li = 0;
  private bodies = new Map<number, Body>();
  private ph: Snap['ph'] = 'play';
  private ends = 0;
  private t0 = 0;
  private levelT0 = 0;
  private acc = 0;
  private key: { x: number; y: number; by: number; used: boolean } | null = null;
  private gates: number[] = [];
  private gateTarget: number[] = [];
  private holdLeft: number[] = [];
  private pc: number[] = [];
  private block: { x: number; y: number; vy: number; dx: number } | null = null;
  private sOn = false;
  private terrAct = 2;
  private chosen = -1;
  private stomps: { side: number; id: number; t: number }[] = [];
  private tilt = 0;
  private time = 0;
  private cleared = 0;
  private finished = false;
  private score = new Map<number, number>();
  private firstAtDoor = -1;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.seed = seed;
    this.players = [...players];
    for (const id of players) this.score.set(id, 0);
    this.t0 = api.now();
    this.start(api.now());
  }

  private active(): Body[] {
    return [...this.bodies.values()].filter((b) => !b.gone);
  }
  private act(): number {
    return this.players.filter((id) => !this.bodies.get(id)?.gone).length;
  }
  private terr(): Terr {
    return { act: this.terrAct, sOn: this.sOn, gates: this.gates, chosen: this.chosen };
  }
  private need(p: Plate): number {
    let a = Math.max(1, this.act());
    // a timed gate only asks for the blobs still on the plate's side, so a straggler can never be locked out
    if (p.hold !== Infinity && p.gx >= 0) a = Math.min(a, Math.max(1, this.active().filter((b) => b.x + PW / 2 < p.gx).length));
    return p.need === 0 ? a : Math.min(p.need, a);
  }
  private blockNeed(): number {
    return Math.max(1, Math.min(this.lv.blockNeed, this.act()));
  }
  private seeNeed(): number {
    return Math.max(1, Math.min(2, this.act() - 1));
  }
  private add(id: number, v: number): void {
    this.score.set(id, (this.score.get(id) ?? 0) + v);
  }

  private start(now: number): void {
    this.lv = level(this.li);
    this.ph = 'play';
    this.levelT0 = now;
    this.ends = now + this.lv.time * 1000;
    this.key = this.lv.key ? { x: this.lv.key[0] + 0.15, y: this.lv.key[1] + 0.3, by: -1, used: false } : null;
    this.gates = this.lv.plates.map(() => 0);
    this.gateTarget = this.lv.plates.map(() => 0);
    this.holdLeft = this.lv.plates.map(() => 0);
    this.pc = this.lv.plates.map(() => 0);
    this.block = this.lv.block ? { x: this.lv.block[0], y: this.lv.block[1], vy: 0, dx: 0 } : null;
    this.sOn = false;
    this.terrAct = Math.max(1, this.act() || this.players.length);
    this.stomps = [];
    this.tilt = 0;
    this.firstAtDoor = -1;
    const live = this.players.filter((id) => !this.bodies.get(id)?.gone);
    const r = rng(this.seed * 7 + this.li * 131 + 3);
    this.chosen = live[Math.floor(r() * live.length)] ?? -1;
    const order = [...this.players].sort(() => r() - 0.5);
    order.forEach((id, i) => {
      const gone = this.bodies.get(id)?.gone ?? false;
      this.bodies.set(id, { id, x: 1 + (i % 6) * 0.85, y: ROWS - 1 - PH - Math.floor(i / 6) * 1.2, vx: 0, vy: 0, m: this.bodies.get(id)?.m ?? 0, jump: false, jb: 0, coy: 0, ground: false, firm: false, on: -1, sx: 0, sy: 0, gone, face: 1, zone: false, base: 0, push: 0 });
    });
    this.api.emit({ e: 'level', lv: this.li });
  }

  input(pid: number, d: unknown): void {
    const b = this.bodies.get(pid), m = d as { m?: number; j?: number };
    if (!b || !m || b.gone) return;
    if (typeof m.m === 'number') b.m = clamp(Math.round(m.m), -1, 1);
    if (typeof m.j === 'number') {
      const on = m.j > 0;
      if (on && !b.jump) b.jb = 0.13;
      if (!on && b.jump && b.vy < -6) b.vy = -6; // short hop when let go early
      b.jump = on;
    }
  }

  left(pid: number): void {
    const b = this.bodies.get(pid);
    if (!b) return;
    b.gone = true;
    if (this.key && this.key.by === pid) this.key.by = -1;
    this.terrAct = Math.max(1, Math.min(this.terrAct, this.act()));
    if (pid === this.chosen) this.chosen = this.active()[0]?.id ?? -1;
    for (const o of this.bodies.values()) if (o.on === pid) o.on = -1;
  }
  rejoin(pid: number): void {
    const b = this.bodies.get(pid);
    if (!b) return;
    b.gone = false;
    const lead = this.active().filter((o) => o.id !== pid && o.ground).sort((a, c) => a.x - c.x)[0];
    b.x = lead ? lead.x : 1;
    b.y = lead ? lead.y - PH - 0.5 : ROWS - 1 - PH;
    b.vx = b.vy = 0;
  }

  // ---- physics -------------------------------------------------------------------------------------
  private hitsTiles(x: number, y: number, pid: number): boolean {
    const t = this.terr(), e = 1e-4;
    for (let ty = Math.floor(y + e); ty <= Math.floor(y + PH - e); ty++)
      for (let tx = Math.floor(x + e); tx <= Math.floor(x + PW - e); tx++) {
        const ch = this.lv.g[ty]?.[tx];
        if (ch !== 's' && ch !== 'f' && solid(this.lv, t, tx, ty, pid)) return true;
      }
    return false;
  }
  /** Ledges are one-way: you land on them from above and pass through them from below or the side. */
  private ledgeUnder(x: number, prevBottom: number, bottom: number): number {
    const row = Math.floor(bottom - 1e-4);
    if (row < 0 || row >= ROWS || prevBottom > row + 0.02 || bottom <= row) return -1;
    for (let tx = Math.floor(x + 1e-4); tx <= Math.floor(x + PW - 1e-4); tx++) {
      const ch = this.lv.g[row]?.[tx];
      if ((ch === 's' || ch === 'f') && solid(this.lv, this.terr(), tx, row)) return row;
    }
    return -1;
  }
  private hitsBlock(x: number, y: number, w = PW, h = PH): boolean {
    const k = this.block;
    return !!k && x < k.x + 2 - 1e-4 && x + w > k.x + 1e-4 && y < k.y + 2 - 1e-4 && y + h > k.y + 1e-4;
  }
  private moveX(b: Body, dx: number): number {
    if (!dx) return 0;
    const x0 = b.x;
    b.x += dx;
    if (this.hitsTiles(b.x, b.y, b.id)) {
      b.x = dx > 0 ? Math.floor(b.x + PW) - PW : Math.floor(b.x) + 1;
      if (this.hitsTiles(b.x, b.y, b.id)) b.x = x0;
    }
    if (this.hitsBlock(b.x, b.y)) {
      const k = this.block!;
      b.x = dx > 0 ? k.x - PW : k.x + 2;
      if ((dx > 0 && b.x < x0) || (dx < 0 && b.x > x0) || this.hitsTiles(b.x, b.y, b.id)) b.x = x0;
    }
    return b.x - x0;
  }
  private moveY(b: Body, dy: number): void {
    const y0 = b.y;
    b.y += dy;
    let hit = false;
    if (this.hitsTiles(b.x, b.y, b.id)) {
      hit = true;
      b.y = dy > 0 ? Math.floor(b.y + PH) - PH : Math.floor(b.y) + 1;
      if (this.hitsTiles(b.x, b.y, b.id)) b.y = y0;
    }
    if (this.hitsBlock(b.x, b.y)) {
      hit = true;
      const k = this.block!;
      b.y = dy > 0 ? k.y - PH : k.y + 2;
      if (dy > 0) b.on = -2;
    }
    if (!hit && dy > 0) {
      const row = this.ledgeUnder(b.x, y0 + PH, b.y + PH);
      if (row >= 0) {
        hit = true;
        b.y = row - PH;
      }
    }
    if (hit) {
      if (dy > 0) {
        const fall = b.vy;
        b.ground = true;
        b.firm = true;
        if (b.on !== -2) b.on = -1;
        this.landed(b, fall);
      }
      b.vy = 0;
    }
  }

  private landed(b: Body, fall: number): void {
    // which tile are the feet on? the see-saw cares about stomps
    const ty = Math.round(b.y + PH);
    if (ty >= ROWS || fall < 7) return;
    for (const tx of [Math.floor(b.x + 0.05), Math.floor(b.x + PW - 0.05)]) {
      const ch = this.lv.g[ty]?.[tx];
      if (ch === 'l' || ch === 'r') return this.stomp(b, ch === 'l' ? 0 : 1);
    }
  }

  /** Which see-saw pad a blob stands on, or bobs just above (a partial stomp hops it a little). */
  private padOf(b: Body): number {
    if (b.on !== -1 || b.y + PH < ROWS - 1 - 1.3 || b.vy < -9) return -1;
    if (!b.ground && b.y + PH > ROWS - 1 + 0.01) return -1;
    const cx = Math.floor(b.x + PW / 2), ch = this.lv.g[ROWS - 1]?.[cx];
    return ch === 'l' ? 0 : ch === 'r' ? 1 : -1;
  }

  private stomp(b: Body, side: number): void {
    const now = this.time;
    this.stomps = this.stomps.filter((s) => now - s.t < 0.5 && s.id !== b.id);
    this.stomps.push({ side, id: b.id, t: now });
    const n = this.stomps.filter((s) => s.side === side).length, need = this.seeNeed();
    this.tilt = clamp(this.tilt + (side ? 0.5 : -0.5), -1, 1);
    const riders = this.active().filter((o) => o.id !== b.id && this.padOf(o) === 1 - side);
    if (n >= need && riders.length) {
      for (const o of riders) {
        o.vy = -LAUNCH;
        o.ground = false;
        o.coy = 0;
        this.add(o.id, 1);
      }
      for (const s of this.stomps) if (s.side === side) this.add(s.id, 1);
      this.stomps = [];
      this.api.emit({ e: 'fling', ids: riders.map((o) => o.id), x: r2(b.x) });
    } else {
      for (const o of riders) {
        o.vy = -(5 + (6 * n) / need);
        o.ground = false;
      }
      this.api.emit({ e: 'boing', n, need, x: r2(b.x) });
    }
  }

  private step(dt: number): void {
    this.time += dt;
    const lv = this.lv, all = this.active();
    for (const b of all) {
      b.sx = b.x;
      b.sy = b.y;
      b.base = 0;
    }
    // the crate: moves only when enough of the huddle leans on it from one side
    const k = this.block;
    if (k) {
      const x0 = k.x;
      let dir = 0;
      for (const d of [1, -1]) {
        const pushers = all.filter((b) => b.m === d && b.y < k.y + 2 - 0.2 && b.y + PH > k.y + 0.2 && (d > 0 ? Math.abs(b.x + PW - k.x) < 0.08 : Math.abs(b.x - k.x - 2) < 0.08));
        for (const b of all) b.push = pushers.includes(b) ? d : b.push === d ? 0 : b.push;
        if (pushers.length >= this.blockNeed()) dir = d;
      }
      const t = this.terr(), blockHit = (x: number, y: number) => {
        for (let ty = Math.floor(y + 1e-4); ty <= Math.floor(y + 2 - 1e-4); ty++) for (let tx = Math.floor(x + 1e-4); tx <= Math.floor(x + 2 - 1e-4); tx++) if (solid(lv, t, tx, ty)) return true;
        return false;
      };
      if (dir) {
        k.x += dir * PUSH * dt;
        if (blockHit(k.x, k.y)) k.x = dir > 0 ? Math.floor(k.x + 2) - 2 : Math.floor(k.x) + 1;
        // carry along anyone standing in front of it
        for (const b of all) {
          if (b.x < k.x + 2 && b.x + PW > k.x && b.y < k.y + 2 - 0.05 && b.y + PH > k.y + 0.05) {
            const want = dir > 0 ? k.x + 2 - b.x : k.x - PW - b.x;
            const got = this.moveX(b, want);
            if (Math.abs(got - want) > 1e-3) k.x = dir > 0 ? b.x - 2 : b.x + PW;
          }
        }
        if (Math.abs(k.x - x0) > 1e-4) for (const b of all) if (b.push === dir) this.add(b.id, dt * 0.5);
      }
      k.vy = Math.min(k.vy + G * dt, 20);
      k.y += k.vy * dt;
      if (blockHit(k.x, k.y)) {
        k.y = Math.floor(k.y + 2) - 2;
        k.vy = 0;
      }
      k.dx = k.x - x0;
    }
    // bodies, lowest feet first so a tower's base moves before the ones riding it
    all.sort((a, b) => b.y - a.y);
    for (const b of all) {
      const wasGround = b.ground && b.firm; // only a tower that stands on something firm can be jumped from
      if (b.on >= 0) {
        const o = this.bodies.get(b.on);
        if (o && !o.gone) {
          this.moveX(b, o.x - o.sx);
          if (o.y < b.y + PH) {
            b.y = o.y - PH;
            if (b.vy > o.vy) b.vy = o.vy;
          }
        } else b.on = -1;
      } else if (b.on === -2 && k && b.ground) this.moveX(b, k.dx);
      const acc = b.ground ? 70 : 38;
      b.vx = b.m * SPEED > b.vx ? Math.min(b.m * SPEED, b.vx + acc * dt) : Math.max(b.m * SPEED, b.vx - acc * dt);
      if (b.m) b.face = b.m;
      b.vy = Math.min(b.vy + G * dt, 22);
      b.jb = Math.max(0, b.jb - dt);
      b.coy = wasGround ? 0.1 : Math.max(0, b.coy - dt);
      if (b.jb > 0 && b.coy > 0) {
        const solo = this.act() < 2 && this.padOf(b) === 1;
        b.vy = solo ? -LAUNCH : -JUMP;
        b.jb = 0;
        b.coy = 0;
        if (b.on >= 0) this.api.emit({ e: 'push', id: b.on });
      }
      this.moveX(b, b.vx * dt);
      const prevBottom = b.y + PH;
      b.ground = false;
      b.firm = false;
      const keepOn = b.on;
      b.on = -1;
      this.moveY(b, b.vy * dt);
      if (b.on === -1 && keepOn === -2 && b.ground) b.on = -2;
      // land on someone's head
      if (b.vy >= 0 && !b.ground) {
        let best: Body | null = null;
        for (const o of all) {
          if (o === b) continue;
          const ov = Math.min(b.x + PW, o.x + PW) - Math.max(b.x, o.x);
          if (ov > 0.2 && prevBottom <= o.y + 0.06 && b.y + PH >= o.y && (!best || o.y > best.y)) best = o;
        }
        if (best) {
          b.y = best.y - PH;
          if (b.vy > 9) this.api.emit({ e: 'land', id: best.id });
          b.vy = Math.max(0, best.vy);
          b.ground = true;
          b.firm = best.ground && best.firm;
          b.on = best.id;
        }
      }
      if (b.y > ROWS + 3) {
        const lead = all.filter((o) => o !== b && o.ground && o.y < ROWS).sort((a, c) => a.x - c.x)[0];
        b.x = lead ? lead.x : 1;
        b.y = lead ? lead.y - PH - 1 : ROWS - 1 - PH;
        b.vy = 0;
      }
    }
    // who carries whom: one point a second for holding up a tower
    for (const b of all) {
      let o = b.on >= 0 ? this.bodies.get(b.on) : undefined;
      while (o && !o.gone) {
        o.base++;
        o = o.on >= 0 ? this.bodies.get(o.on) : undefined;
      }
    }
    for (const b of all) if (b.base > 0 && b.ground) this.add(b.id, dt);
    // stack walls: once someone stands on top or gets past, a ledge drops for the rest
    if (!this.sOn && lv.hk.size) {
      const wx = Math.min(...lv.hk.keys());
      const over = all.find((b) => b.x > wx + 1.05 && b.y + PH <= ROWS - 1 + 0.01);
      if (over) {
        this.sOn = true;
        this.add(over.id, 1);
        this.api.emit({ e: 'ledge', id: over.id });
      }
    }
    if (!this.sOn)
      for (const b of all) {
        if (!b.ground || b.on !== -1) continue;
        const ty = Math.round(b.y + PH);
        for (const tx of [Math.floor(b.x + 0.1), Math.floor(b.x + PW - 0.1)])
          if (lv.hk.has(tx) && wallTop(lv, tx, this.terr()) === ty) {
            this.sOn = true;
            this.add(b.id, 1);
            this.api.emit({ e: 'ledge', id: b.id });
          }
      }
    // plates and gates
    lv.plates.forEach((p, i) => {
      const on = new Set<number>();
      for (const b of all) if (b.ground && b.on === -1 && Math.abs(b.y + PH - (p.row + 1)) < 0.05 && b.x + PW > p.x0 + 0.1 && b.x < p.x1 - 0.1) on.add(b.id);
      let grew = true;
      while (grew) {
        grew = false;
        for (const b of all) if (!on.has(b.id) && b.on >= 0 && on.has(b.on)) (on.add(b.id), (grew = true));
      }
      const was = this.pc[i];
      this.pc[i] = on.size;
      const need = this.need(p);
      if (on.size >= need) {
        if (this.gateTarget[i] === 0) {
          this.api.emit({ e: 'gate', i, open: true });
          for (const id of on) this.add(id, 1);
        }
        this.gateTarget[i] = 1;
        this.holdLeft[i] = p.hold;
      } else if (this.gateTarget[i] === 1) {
        this.holdLeft[i] -= dt;
        if (this.holdLeft[i] <= 0) {
          // never close on someone standing in the doorway
          const blocked = all.some((b) => {
            for (let ty = Math.floor(b.y); ty <= Math.floor(b.y + PH - 1e-4); ty++) for (let tx = Math.floor(b.x); tx <= Math.floor(b.x + PW - 1e-4); tx++) {
              const ch = lv.g[ty]?.[tx];
              if ((ch === 'P' && i === 0) || (ch === 'Q' && i === 1) || (ch === 'c' && i === 0)) return true;
            }
            return false;
          });
          if (!blocked) {
            this.gateTarget[i] = 0;
            this.api.emit({ e: 'gate', i, open: false });
          }
        }
      }
      if (was !== on.size && on.size > was) this.api.emit({ e: 'plate', i, n: on.size, need });
      this.gates[i] = clamp(this.gates[i] + (this.gateTarget[i] ? 4 : -5) * dt, 0, 1);
    });
    this.tilt *= Math.exp(-3 * dt);
    // the key: grab it by touching it, bring it to the door
    const key = this.key;
    if (key && !key.used) {
      if (key.by >= 0) {
        const c = this.bodies.get(key.by);
        if (!c || c.gone) key.by = -1;
        else {
          key.x = c.x + 0.1;
          key.y = c.y - 0.75;
        }
      }
      if (key.by < 0) {
        const c = all.find((b) => b.x < key.x + 0.6 && b.x + PW > key.x && b.y < key.y + 0.6 && b.y + PH > key.y);
        if (c) {
          key.by = c.id;
          this.api.emit({ e: 'key', id: c.id });
        }
      }
      if (key.by >= 0 && this.inZone(this.bodies.get(key.by)!)) {
        key.used = true;
        this.add(key.by, 3);
        this.api.emit({ e: 'unlock', id: key.by });
      }
    }
    for (const b of all) {
      b.zone = this.inZone(b);
      if (b.zone && this.firstAtDoor < 0 && this.unlocked()) this.firstAtDoor = b.id;
    }
  }

  private unlocked(): boolean {
    return !this.key || this.key.used;
  }
  private inZone(b: Body): boolean {
    const [ex, ey] = this.lv.exit;
    return b.x + PW > ex - 1.5 && b.x < ex + 2.5 && b.y + PH > ey - 1 && b.y + PH < ey + 1.1;
  }

  tick(dt: number, now: number): void {
    if (this.finished) return;
    if (this.ph === 'play') {
      this.acc = Math.min(this.acc + dt, 0.1);
      while (this.acc >= STEP) {
        this.acc -= STEP;
        this.step(STEP);
      }
      const all = this.active();
      if (all.length && this.unlocked() && all.every((b) => b.zone)) {
        this.cleared++;
        this.ph = 'clear';
        this.ends = now + CLEAR_MS;
        if (this.firstAtDoor >= 0) this.add(this.firstAtDoor, 1);
        this.api.emit({ e: 'clear', lv: this.li, secs: Math.round((now - this.levelT0) / 1000) });
      } else if (now - this.t0 >= TOTAL * 1000) {
        this.ph = 'over';
        this.ends = now + FAIL_MS;
        this.api.emit({ e: 'over' });
      } else if (now >= this.ends) {
        this.ph = 'fail';
        this.ends = now + FAIL_MS;
        this.api.emit({ e: 'fail', lv: this.li });
      }
    } else if (now >= this.ends) {
      if (this.ph === 'over' || this.li + 1 >= LEVELS || now - this.t0 >= TOTAL * 1000 - 8000) this.finished = true;
      else {
        this.li++;
        this.start(now);
      }
    }
  }

  snapshot(_pid: number): Snap {
    const ps: number[][] = [];
    for (const b of this.bodies.values()) {
      if (b.gone) continue;
      const fl = (b.ground ? 1 : 0) | (this.key && this.key.by === b.id ? 2 : 0) | (b.zone ? 4 : 0) | (b.face < 0 ? 8 : 0) | (b.base ? 16 : 0) | (b.on >= 0 ? 32 : 0) | (b.push ? 64 : 0);
      ps.push([b.id, r2(b.x), r2(b.y), Math.round(b.vx * 10) / 10, Math.round(b.vy * 10) / 10, fl]);
    }
    const k = this.key;
    return {
      lv: this.li, ph: this.ph, ends: this.ends, t0: this.t0, ps,
      key: k && !k.used ? [r2(k.x), r2(k.y), k.by] : null, open: this.unlocked(),
      g: this.gates.map(r2), pc: [...this.pc], pn: this.lv.plates.map((p) => this.need(p)),
      hl: this.lv.plates.map((p, i) => (p.hold !== Infinity && this.gateTarget[i] && this.pc[i] < this.need(p) ? Math.max(0, Math.round(this.holdLeft[i] * 10) / 10) : 0)),
      b: this.block ? [r2(this.block.x), r2(this.block.y)] : null, bn: this.block ? this.blockNeed() : 0,
      ch: this.chosen, act: this.terrAct, sOn: this.sOn, tilt: r2(this.tilt), cl: this.cleared, zone: this.active().filter((b) => b.zone).length,
    };
  }

  done() {
    if (!this.finished) return null;
    const scores = new Map<number, number>();
    for (const id of this.players) scores.set(id, Math.floor(this.score.get(id) ?? 0));
    const secs = Math.round((this.api.now() - this.t0) / 1000);
    const mm = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    return { ranks: rankByScore(scores), line: `Cleared ${this.cleared} of ${LEVELS} levels in ${mm}` };
  }
}

// ---- view ------------------------------------------------------------------------------------------

interface Anim { sq: number; lastG: boolean; lastVy: number; x: number; y: number }
/** Level ground in Shapes inks, one per level, with the colour of its top cap. */
const TILE = [SHAPES.cobalt, SHAPES.mint, SHAPES.tomato, '#7A3CFF', SHAPES.cobalt];
const CAP = [SHAPES.sun, SHAPES.pink, SHAPES.sun, SHAPES.mint, SHAPES.pink];
const K = SHAPES.ink;

class HuddleView implements View {
  ctx!: ViewCtx;
  s: Snap | null = null;
  lv: Level | null = null;
  private interp = new Interp<Snap>();
  private lastAt = 0;
  private off: () => void = () => {};
  private offKeys: () => void = () => {};
  private t = 0;
  private w = 390;
  private h = 844;
  private touches = new Map<number, string>();
  private keys = new Set<string>();
  private sentM = 0;
  private sentJ = 0;
  private mAt = -9;
  private anim = new Map<number, Anim>();
  private me = { x: 0, y: 0, init: false };
  private cam = { x: 0, ts: 30, init: false };
  private bannerText = '';
  private bannerCol = '#fff';
  private bannerAt = -9;
  private hopAt = -9;
  private flash = new Map<string, number>();
  private dust: { x: number; y: number; vx: number; vy: number; life: number; col: string }[] = [];
  private view = { ox: 0, oy: 0, ts: 30 };

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, {
      down: (x, y, id) => {
        this.touches.set(id, this.btnAt(x, y));
        this.sync();
      },
      move: (x, y, id) => {
        const b = this.touches.get(id);
        // slide between the two arrows without lifting; the jump button stays held
        if (b === 'L' || b === 'R' || b === '') {
          const nb = this.btnAt(x, y);
          this.touches.set(id, nb === 'J' ? '' : nb);
          this.sync();
        }
      },
      up: (_x, _y, id) => {
        this.touches.delete(id);
        this.sync();
      },
    });
    if (typeof window !== 'undefined' && window.addEventListener) {
      const map: Record<string, string> = { ArrowLeft: 'L', a: 'L', ArrowRight: 'R', d: 'R', ArrowUp: 'J', ' ': 'J', w: 'J' };
      const kd = (e: KeyboardEvent) => {
        const b = map[e.key];
        if (!b) return;
        this.keys.add(b);
        this.sync();
      };
      const ku = (e: KeyboardEvent) => {
        const b = map[e.key];
        if (!b) return;
        this.keys.delete(b);
        this.sync();
      };
      window.addEventListener('keydown', kd);
      window.addEventListener('keyup', ku);
      this.offKeys = () => {
        window.removeEventListener('keydown', kd);
        window.removeEventListener('keyup', ku);
      };
    }
  }
  unmount(): void {
    this.off();
    this.offKeys();
  }

  private btns() {
    const { w, h } = this, y = h - 96;
    return { L: { x: 62, y, r: 44 }, R: { x: 166, y, r: 44 }, J: { x: w - 82, y: y - 6, r: 60 } };
  }
  private btnAt(x: number, y: number): string {
    const b = this.btns();
    if (Math.hypot(x - b.J.x, y - b.J.y) < b.J.r + 22) return 'J';
    if (y > b.L.y - 80 && x < (b.L.x + b.R.x) / 2) return 'L';
    if (y > b.L.y - 80 && x < b.R.x + 70) return 'R';
    return '';
  }
  private held(b: string): boolean {
    if (this.keys.has(b)) return true;
    for (const v of this.touches.values()) if (v === b) return true;
    return false;
  }
  /** Sends only changes: left/right as -1, 0, 1 and jump as pressed or not. */
  private sync(): void {
    const m = (this.held('R') ? 1 : 0) - (this.held('L') ? 1 : 0), j = this.held('J') ? 1 : 0;
    if (m !== this.sentM) {
      this.sentM = m;
      this.mAt = this.t;
      this.ctx.send({ m });
    }
    if (j !== this.sentJ) {
      this.sentJ = j;
      this.ctx.send({ j });
      if (j) {
        this.hopAt = this.t;
        this.ctx.sound.bounce(1.2);
        this.ctx.sound.buzz(8);
      }
    }
  }

  snap(d: unknown, at: number): void {
    const s = d as Snap;
    if (!this.lv || this.lv.i !== s.lv) {
      this.lv = level(s.lv);
      this.interp.clear();
      this.me.init = false;
      this.cam.init = false;
    }
    this.interp.push(s, at);
    this.lastAt = at;
    this.s = s;
  }

  private scr(x: number, y: number): [number, number] {
    const v = this.view;
    return [v.ox + x * v.ts, v.oy + y * v.ts];
  }

  ev(d: unknown): void {
    const e = d as { e: string; id: number; lv: number; i: number; open: boolean; ids: number[]; n: number; need: number; x: number; secs: number };
    const { ctx } = this, name = (id: number) => playerById(ctx, id).name;
    const say = (s: string, col = '#fff') => {
      this.bannerText = s;
      this.bannerCol = col;
      this.bannerAt = this.t;
    };
    const posOf = (id: number) => {
      const p = this.s?.ps.find((q) => q[0] === id);
      return p ? this.scr(p[1] + PW / 2, p[2]) : [this.w / 2, this.h / 2];
    };
    if (e.e === 'level') {
      const lv = level(e.lv);
      say(`${e.lv + 1}. ${lv.name}`, '#FFD23F');
      ctx.sound.countdown(true);
    } else if (e.e === 'push') {
      this.flash.set(`sq${e.id}`, this.t);
    } else if (e.e === 'land') {
      this.flash.set(`sq${e.id}`, this.t);
      if (e.id === ctx.me) ctx.sound.buzz(15);
    } else if (e.e === 'key') {
      ctx.sound.coin();
      const [x, y] = posOf(e.id);
      ctx.fx.burst(x, y, SHAPES.sun, 16, 180);
      ctx.fx.float(e.id === ctx.me ? 'You have the key' : `${name(e.id)} has the key`, x, y - 30, '#FFD23F', 16);
    } else if (e.e === 'unlock') {
      ctx.sound.win();
      ctx.fx.flash(SHAPES.sun, 0.25);
      say('Door open!', '#FFD23F');
    } else if (e.e === 'gate') {
      if (e.open) {
        ctx.sound.whoosh();
        ctx.fx.shake(4);
      } else ctx.sound.hit();
      this.flash.set(`g${e.i}`, this.t);
    } else if (e.e === 'plate') {
      ctx.sound.pop(0.8 + e.n * 0.12);
    } else if (e.e === 'ledge') {
      ctx.sound.pop(1.4);
      say('A ledge drops for the rest!', '#ffffff');
    } else if (e.e === 'fling') {
      ctx.sound.whoosh();
      ctx.sound.bounce(0.6);
      ctx.fx.shake(10);
      const [x, y] = this.scr(e.x, ROWS - 1);
      ctx.fx.burst(x, y, SHAPES.tomato, 26, 300);
      if (e.ids.includes(ctx.me)) {
        say('Wheee!', '#FF9F1C');
        ctx.sound.buzz(60);
      }
    } else if (e.e === 'boing') {
      ctx.sound.bounce(0.8);
      if (this.t - (this.flash.get('boing') ?? -9) > 0.6) {
        this.flash.set('boing', this.t);
        const [x, y] = this.scr(e.x, ROWS - 2.2);
        ctx.fx.float(`${e.n}/${e.need} stomp${e.need > 1 ? 's at once' : ''}`, x, y, '#FFD23F', 15);
      }
    } else if (e.e === 'clear') {
      ctx.sound.win();
      ctx.fx.confetti(this.w, 90);
      say(`Cleared in ${e.secs}s!`, '#ffffff');
      ctx.sound.buzz(80);
    } else if (e.e === 'fail') {
      ctx.sound.lose();
      say('Out of time', '#FF4D6D');
    } else if (e.e === 'over') {
      ctx.sound.lose();
      say('Time is up!', '#FF4D6D');
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s, lv = this.lv;
    paper(c, w, h, SHAPES.paper);
    if (!s || !lv) return;
    const now = ctx.clock();
    // players: everyone else blends between snapshots; my own blob runs ahead on the newest one
    const it = this.interp.at(now - DELAY);
    const base = it ? it.b : s;
    const pos = new Map<number, number[]>();
    for (const p of base.ps) {
      const a = it?.a.ps.find((q) => q[0] === p[0]);
      const k = it ? clamp(it.k, 0, 1.3) : 1;
      pos.set(p[0], a && Math.abs(a[1] - p[1]) < 2 ? [p[0], mix(a[1], p[1], k), mix(a[2], p[2], k), p[3], p[4], p[5]] : p);
    }
    const mine = s.ps.find((p) => p[0] === ctx.me);
    if (mine) {
      const age = clamp((now - this.lastAt) / 1000, 0, 0.12), riding = (mine[5] & 32) !== 0;
      let tx = mine[1] + mine[3] * age, ty = mine[2] + ((mine[5] & 1) ? 0 : mine[4] * age);
      if (riding) {
        const ip = pos.get(ctx.me);
        if (ip) [tx, ty] = [ip[1], ip[2]];
      } else {
        // a press shows at once: lean the way I asked for while the host catches up, unless a wall is there
        const k = t - this.mAt, lean = k < 0.08 ? k : Math.max(0, 0.16 - k);
        const nx = tx + (this.sentM * SPEED - mine[3]) * lean;
        const terr0: Terr = { act: s.act, sOn: s.sOn, gates: s.g, chosen: s.ch };
        const free = [Math.floor(nx + 1e-3), Math.floor(nx + PW - 1e-3)].every((cx) => [Math.floor(ty + 1e-3), Math.floor(ty + PH - 1e-3)].every((cy) => !solid(lv, terr0, cx, cy, ctx.me) || lv.g[cy]?.[cx] === 's' || lv.g[cy]?.[cx] === 'f'));
        if (free) tx = nx;
      }
      if (!this.me.init || Math.hypot(tx - this.me.x, ty - this.me.y) > 2) this.me = { x: tx, y: ty, init: true };
      this.me.x = mix(this.me.x, tx, 1 - Math.exp(-25 * dt));
      this.me.y = mix(this.me.y, ty, 1 - Math.exp(-25 * dt));
      // anyone riding my head moves with my predicted blob, not a beat behind it
      const ip = pos.get(ctx.me);
      if (ip) {
        const dx = this.me.x - ip[1], dy = this.me.y - ip[2], tower = [ip];
        for (let grew = true; grew; ) {
          grew = false;
          for (const p of pos.values())
            if (p[5] & 32 && !tower.includes(p) && tower.some((q) => Math.abs(p[2] + PH - q[2]) < 0.25 && Math.min(p[1], q[1]) + PW - Math.max(p[1], q[1]) > 0.2)) {
              tower.push(p);
              grew = true;
            }
        }
        for (const p of tower.slice(1)) pos.set(p[0], [p[0], p[1] + dx, p[2] + dy, p[3], p[4], p[5]]);
      }
      pos.set(ctx.me, [ctx.me, this.me.x, this.me.y, mine[3], mine[4], mine[5]]);
    }
    // camera: fit the whole huddle if it can, otherwise keep me in view
    const top = 104, bottomUi = 200, availH = h - top - bottomUi;
    const xs = [...pos.values()].map((p) => p[1]);
    if (!xs.length) return;
    let x0 = Math.min(...xs), x1 = Math.max(...xs) + PW;
    const maxTs = Math.min(34, availH / ROWS), minTs = Math.min(maxTs, 20);
    let ts = clamp((w - 30) / (x1 - x0 + 3), minTs, maxTs);
    let cx = (x0 + x1) / 2;
    if ((x1 - x0 + 3) * ts > w && mine) {
      const mx = this.me.x + PW / 2, half = Math.max(0.5, w / ts / 2 - 2.5);
      cx = clamp(cx, mx - half, mx + half);
    }
    if (!this.cam.init) this.cam = { x: cx, ts, init: true };
    this.cam.x = mix(this.cam.x, cx, 1 - Math.exp(-4 * dt));
    this.cam.ts = mix(this.cam.ts, ts, 1 - Math.exp(-3 * dt));
    ts = this.cam.ts;
    const half = w / ts / 2;
    const camX = lv.w * ts <= w ? lv.w / 2 : clamp(this.cam.x, half, lv.w - half);
    const ox = w / 2 - camX * ts, oy = top + (availH - ROWS * ts) / 2;
    this.view = { ox, oy, ts };
    const X = (x: number) => ox + x * ts, Y = (y: number) => oy + y * ts;
    // far scenery: soft hills in two layers that drift slower than the level
    for (const [layer, col, amp, base2] of [[0.2, '#EAE3D6', 0.9, 0.55], [0.45, '#E0D7C6', 0.7, 0.7]] as const) {
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(0, h);
      for (let x = 0; x <= w; x += 12) {
        const wx = (x - ox * layer) / 90;
        c.lineTo(x, oy + ROWS * ts * base2 - (Math.sin(wx) * 0.5 + Math.sin(wx * 0.37 + 2) * 0.8) * ts * amp * 1.4);
      }
      c.lineTo(w, h);
      c.closePath();
      c.fill();
    }
    for (let k = 0; k < 22; k++) {
      const px = (hash(k) * w * 1.5 - (ox * 0.1) + t * (4 + hash(k + 4) * 8)) % (w + 20), py = oy + hash(k + 2) * ROWS * ts * 0.8 + Math.sin(t + k) * 6;
      c.fillStyle = hash(k + 6) > 0.5 ? '#D6CCBA' : '#E6B9C8';
      c.beginPath();
      c.arc((px + w + 20) % (w + 20) - 10, py, 1 + hash(k + 1) * 1.8, 0, TAU);
      c.fill();
    }
    const terr: Terr = { act: s.act, sOn: s.sOn, gates: s.g, chosen: s.ch };
    const chosenCol = playerById(ctx, s.ch).color;
    const tx0 = Math.max(0, Math.floor(-ox / ts) - 1), tx1 = Math.min(lv.w - 1, Math.ceil((w - ox) / ts) + 1);
    // exit door
    {
      const [ex, ey] = lv.exit, dx = X(ex + 0.5), dy = Y(ey + 1), dw = ts * 1.5, dh = ts * 2.1;
      const pop = s.open ? 1 + 0.04 * Math.sin(t * 6) : 1;
      c.beginPath();
      c.moveTo(dx - dw / 2 * pop, dy);
      c.lineTo(dx - dw / 2 * pop, dy - dh + dw / 2);
      c.arc(dx, dy - dh + dw / 2, dw / 2 * pop, Math.PI, 0);
      c.lineTo(dx + dw / 2 * pop, dy);
      c.closePath();
      cut(c, s.open ? SHAPES.mint : SHAPES.cobalt, { line: 4, shadow: 5 });
      c.beginPath();
      c.arc(dx, dy - dh + dw / 2, dw * 0.28, Math.PI, 0);
      c.closePath();
      c.fillStyle = s.open ? SHAPES.sun : SHAPES.paper;
      c.fill();
      c.lineWidth = 3;
      c.strokeStyle = K;
      c.stroke();
      if (!s.open) {
        // padlock
        const lx = dx, ly = dy - dh * 0.4;
        c.strokeStyle = K;
        c.lineWidth = ts * 0.1;
        c.beginPath();
        c.arc(lx, ly - ts * 0.12, ts * 0.2, Math.PI, 0);
        c.stroke();
        rectPath(c, lx - ts * 0.3, ly - ts * 0.12, ts * 0.6, ts * 0.44, ts * 0.06);
        cut(c, SHAPES.sun, { line: 3, shadow: 0 });
      } else {
        block(c, dx - ts * 0.8, dy - dh - ts * 0.95, ts * 1.6, ts * 0.7, SHAPES.paper, 3, 3, 3);
        sayT(c, `${s.zone}/${s.ps.length}`, dx, dy - dh - ts * 0.6, Math.max(12, ts * 0.46), K);
      }
      c.strokeStyle = s.open ? SHAPES.mint : '#BDB3A2';
      c.setLineDash([6, 6]);
      c.lineWidth = 2;
      c.strokeRect(X(ex - 1.5), Y(ey - 1), ts * 4, ts * 2.05);
      c.setLineDash([]);
    }
    // earth under the level, so the ground has weight
    {
      const gcol = TILE[s.lv % TILE.length], gy = Y(ROWS);
      c.fillStyle = shade(gcol, -0.35);
      c.fillRect(0, gy - 1, w, h - gy + 1);
      c.fillStyle = shade(gcol, -0.5);
      for (let k = 0; k < 18; k++) {
        const px2 = ((hash(k * 3) * lv.w) * ts + ox) % (lv.w * ts), py2 = gy + 10 + hash(k * 5) * (h - gy);
        c.fillRect(px2, py2, 4 + hash(k) * 8, 4 + hash(k) * 8);
      }
    }
    // tiles
    const tileCol = TILE[s.lv % TILE.length];
    for (let y = 0; y < ROWS; y++)
      for (let x = tx0; x <= tx1; x++) {
        const ch = lv.g[y][x];
        if (ch === '.' || ch === 'p' || ch === 'q') continue;
        const sx = X(x), sy = Y(y);
        if (ch === 'P' || ch === 'Q') {
          const gi = ch === 'P' ? 0 : 1, k = s.g[gi] ?? 0;
          // a gate: slides up into the ceiling when open
          const flashK = clamp(1 - (t - (this.flash.get(`g${gi}`) ?? -9)) / 0.4, 0, 1);
          c.save();
          c.beginPath();
          c.rect(sx, sy, ts, ts);
          c.clip();
          const gy = sy - k * ts * 0.92;
          rectPath(c, sx + ts * 0.2, gy, ts * 0.6, ts + 2);
          cut(c, SHAPES.ink, { line: 0, shadow: 0 });
          c.fillStyle = SHAPES.sun;
          for (let k2 = 0; k2 < 2; k2++) c.fillRect(sx + ts * 0.28, gy + ts * (0.2 + k2 * 0.45), ts * 0.44, ts * 0.16);
          c.restore();
          if (flashK > 0) {
            c.strokeStyle = SHAPES.sun;
            c.lineWidth = 4 * flashK;
            c.strokeRect(sx - 2, sy - 2, ts + 4, ts + 4);
          }
          const pl = lv.plates[gi];
          if (pl && s.g[gi] > 0 && s.g[gi] < 1 && y === pl.row) disc(c, sx + ts / 2, sy, ts * 0.18, SHAPES.tomato, 2, 0);
          continue;
        }
        if (ch === 'c') {
          const k = s.g[0] ?? 0;
          if (k > 0.95) continue;
          c.save();
          c.globalAlpha = 1 - k;
          c.fillStyle = rgba(ink(chosenCol), 0.3);
          c.fillRect(sx + ts * 0.1, sy, ts * 0.8, ts);
          c.strokeStyle = K;
          c.lineWidth = 3;
          c.strokeRect(sx + ts * 0.1, sy, ts * 0.8, ts);
          c.fillStyle = '#FFFFFF';
          const sh = ((t * 0.8 + y * 0.13) % 1) * ts;
          c.fillRect(sx + ts * 0.25, sy + sh * 0.6, ts * 0.12, ts * 0.4);
          c.restore();
          continue;
        }
        if (!solid(lv, terr, x, y, -99) && ch !== 'h') {
          if (ch === 's') {
            c.strokeStyle = '#CFC5B3';
            c.setLineDash([3, 4]);
            c.strokeRect(sx + 2, sy + 2, ts - 4, ts * 0.4);
            c.setLineDash([]);
          }
          continue;
        }
        if (ch === 'h') {
          const tp = wallTop(lv, x, terr);
          if (y < tp) continue;
          this.tile(c, sx, sy, ts, SHAPES.sun, y === tp, x * 7 + y, SHAPES.tomato);
          if (y === tp && !s.sOn) {
            // how tall a tower of blobs it takes
            const need = lv.hk.get(x)!.k, eff = Math.min(need, Math.max(1, s.act));
            sayT(c, `tower of ${eff}`, sx + ts / 2, sy - ts * 0.55, Math.max(12, ts * 0.42), K, { shadow: SHAPES.sun, dx: 2 });
          }
          continue;
        }
        if (ch === 's' || ch === 'f') {
          rectPath(c, sx + 1, sy, ts - 2, ts * 0.4, ts * 0.06);
          cut(c, SHAPES.pink, { line: 2.5, shadow: 3 });
          continue;
        }
        const topEdge = y === 0 || !solid(lv, terr, x, y - 1, -99) || lv.g[y - 1][x] === 'P' || lv.g[y - 1][x] === 'Q';
        const open = (xx: number) => xx >= 0 && xx < lv.w && !solid(lv, terr, xx, y, -99);
        this.tile(c, sx, sy, ts, tileCol, topEdge, x * 13 + y * 7, CAP[s.lv % CAP.length], open(x - 1), open(x + 1));
      }
    // the glass wall wears its one blob's name
    const gcx = lv.g[5].indexOf('c');
    if (gcx >= 0 && (s.g[0] ?? 0) < 0.5) {
      const nm = s.ch === ctx.me ? 'You only' : `${playerById(ctx, s.ch).name.slice(0, 8)} only`, gx = X(gcx + 0.5), gy = Y(6.5);
      c.save();
      c.font = `700 ${Math.round(Math.max(12, ts * 0.42))}px ${HEAD}`;
      const tw = c.measureText(nm.toUpperCase()).width + ts * 1.1;
      c.restore();
      block(c, gx - tw / 2, gy - ts * 0.38, tw, ts * 0.76, SHAPES.paper, 3, 3, 3);
      chap(c, gx - tw / 2 + ts * 0.38, gy, ts * 0.2, ink(chosenCol), t, { line: 2, shadow: 1.5 });
      sayT(c, nm, gx + ts * 0.2, gy + 0.5, Math.max(12, ts * 0.42), K);
    }
    // see-saw: a plank over its pivot that tips toward the stomp
    if (lv.see >= 0) {
      const px = X(lv.see + 0.5), py = Y(ROWS - 1) - ts * 0.02, ang = s.tilt * 0.12;
      c.beginPath();
      c.moveTo(px, py - ts * 0.05);
      c.lineTo(px + ts * 0.45, Y(ROWS - 1) + ts * 0.3);
      c.lineTo(px - ts * 0.45, Y(ROWS - 1) + ts * 0.3);
      c.closePath();
      cut(c, SHAPES.ink, { line: 0, shadow: 0 });
      c.save();
      c.translate(px, py);
      c.rotate(ang);
      rectPath(c, -ts * 3.5, -ts * 0.13, ts * 7, ts * 0.26, ts * 0.06);
      cut(c, SHAPES.sun, { line: 3, shadow: 3 });
      for (const side of [-1, 1]) disc(c, side * ts * 2, 0, ts * 0.13, side < 0 ? SHAPES.tomato : SHAPES.cobalt, 2, 0);
      c.restore();
      sayT(c, 'stomp here', X(lv.see - 1.5), Y(ROWS - 1) + ts * 0.62, Math.max(11, ts * 0.36), '#FFFFFF');
      sayT(c, 'fly from here', X(lv.see + 2.5), Y(ROWS - 1) + ts * 0.62, Math.max(11, ts * 0.36), '#FFFFFF');
    }
    // plates: glow brighter as more blobs crowd on
    lv.plates.forEach((p, i) => {
      const n = s.pc[i] ?? 0, need = s.pn[i] ?? 1, k = clamp(n / need, 0, 1), done = (s.g[i] ?? 0) > 0.5;
      const px = X(p.x0), py = Y(p.row + 1), pw = (p.x1 - p.x0) * ts;
      const col = done ? SHAPES.mint : SHAPES.sun;
      rectPath(c, px + 2, py - ts * 0.2 + k * ts * 0.07, pw - 4, ts * 0.22, ts * 0.04);
      cut(c, col, { line: 3, shadow: Math.max(0, 4 - k * 4) });
      if (!done && k > 0) {
        c.fillStyle = SHAPES.tomato;
        c.fillRect(px + 4, py - ts * 0.2 + k * ts * 0.07 + 2, (pw - 8) * k, ts * 0.22 - 4);
      }
      const hl = s.ph === 'play' ? s.hl?.[i] ?? 0 : 0;
      if (hl > 0) {
        // the gate is about to slam: count it down over the gate itself
        const gx = X(p.gx + 0.5), gy = Y(p.row - 3.6);
        disc(c, gx, gy, ts * 0.62, SHAPES.tomato, 3, 4);
        sayT(c, hl.toFixed(1), gx, gy + 1, Math.max(15, ts * 0.62), '#FFFFFF');
      }
      sayT(c, hl > 0 ? 'run!' : `${n}/${need}`, px + pw / 2, py + ts * 0.5, Math.max(13, ts * 0.46), '#FFFFFF', { shadow: K, dx: 2 });
    });
    // the crate
    if (s.b) {
      const it2 = this.interp.at(now - DELAY), ba = it2?.a.b, bb = it2?.b.b ?? s.b, kk = it2 ? clamp(it2.k, 0, 1) : 1;
      const bx = ba ? mix(ba[0], bb[0], kk) : bb[0], by = ba ? mix(ba[1], bb[1], kk) : bb[1];
      const sx = X(bx), sy = Y(by), sz = ts * 2;
      rectPath(c, sx, sy, sz, sz, ts * 0.08);
      cut(c, SHAPES.tomato, { line: 4, shadow: 5 });
      c.strokeStyle = K;
      c.lineWidth = Math.max(2, ts * 0.1);
      c.strokeRect(sx + ts * 0.25, sy + ts * 0.25, sz - ts * 0.5, sz - ts * 0.5);
      c.beginPath();
      c.moveTo(sx + ts * 0.25, sy + ts * 0.25);
      c.lineTo(sx + sz - ts * 0.25, sy + sz - ts * 0.25);
      c.stroke();
      const pushers = s.ps.filter((p) => p[5] & 64).length;
      sayT(c, `${pushers}/${s.bn}`, sx + sz / 2, sy - ts * 0.45, Math.max(13, ts * 0.5), pushers >= s.bn ? SHAPES.mint : K, { shadow: pushers >= s.bn ? K : undefined, dx: 2 });
      sayT(c, 'push', sx + sz / 2, sy + sz * 0.72, Math.max(11, ts * 0.36), '#FFFFFF');
    }
    // key on the ground
    if (s.key && s.key[2] < 0) this.drawKey(c, X(s.key[0] + 0.3), Y(s.key[1] + 0.3) + Math.sin(t * 3) * ts * 0.08, ts, t);
    // blobs: lowest first so heads sit on top of the bodies below
    const list = [...pos.values()].sort((a, b) => b[2] - a[2]);
    const labels: [number, number][] = [];
    for (const p of list) {
      const [id, x, y, , vy, fl] = p, col = playerById(ctx, id).color;
      const a = this.anim.get(id) ?? { sq: 0, lastG: true, lastVy: 0, x, y };
      const ground = (fl & 1) !== 0;
      if (ground && !a.lastG && a.lastVy > 6) {
        a.sq = 0.28;
        const [dx, dy] = [X(x + PW / 2), Y(y + PH)];
        for (let k = 0; k < 5; k++) this.dust.push({ x: dx, y: dy, vx: (Math.random() - 0.5) * 80, vy: -Math.random() * 40, life: 0.4, col: '#BDB3A2' });
      }
      if (!ground && a.lastG && vy < -5) a.sq = -0.18;
      if (id === ctx.me && ground && t - this.hopAt < 0.06) a.sq = Math.min(a.sq, -0.12); // my own press shows before the host answers
      a.lastG = ground;
      a.lastVy = vy;
      const press = clamp(1 - (t - (this.flash.get(`sq${id}`) ?? -9)) / 0.2, 0, 1) * 0.2;
      a.sq = damp0(a.sq, dt);
      this.anim.set(id, a);
      const r = ts * 0.47, cx2 = X(x + PW / 2), sq = clamp(a.sq + press - (!ground ? clamp(-vy / 80, -0.1, 0.1) : 0), -0.2, 0.3);
      const cy2 = Y(y + PH) - r * (1 - sq);
      if (id === s.ch && lv.g.some((row) => row.includes('c'))) {
        circlePath(c, cx2, cy2, r * (1.45 + Math.sin(t * 6) * 0.1));
        c.strokeStyle = K;
        c.lineWidth = 2.5;
        c.setLineDash([5, 4]);
        c.stroke();
        c.setLineDash([]);
      }
      const face = fl & 8 ? -1 : 1;
      chap(c, cx2, cy2, r, ink(col), t + id, { squash: sq, look: face * 0.8, line: Math.max(2.5, r * 0.18), shadow: ground ? Math.max(2, r * 0.2) : Math.max(2, r * 0.32) });
      if (fl & 2) this.drawKey(c, cx2, cy2 - r * 1.5, ts * 0.8, t);
      const ly = cy2 - r - (fl & 2 ? ts * 0.95 : ts * 0.3);
      // names only where they do not pile on top of each other
      if (id !== ctx.me && ts > 18 && !labels.some(([lx, ly2]) => Math.abs(lx - cx2) < ts * 1.1 && Math.abs(ly2 - ly) < ts * 0.5)) {
        labels.push([cx2, ly]);
        sayT(c, playerById(ctx, id).name.slice(0, 6), cx2, ly, Math.max(11, ts * 0.36), K);
      }
      if (id === ctx.me) {
        c.fillStyle = SHAPES.sun;
        c.strokeStyle = K;
        c.lineWidth = 2.5;
        c.lineJoin = 'round';
        c.beginPath();
        const ay = cy2 - r - (fl & 2 ? ts * 1.1 : ts * 0.35) + Math.sin(t * 5) * 2;
        c.moveTo(cx2 - 6, ay - 7);
        c.lineTo(cx2 + 6, ay - 7);
        c.lineTo(cx2, ay);
        c.closePath();
        c.fill();
        c.stroke();
      }
    }
    // dust puffs
    for (const d of this.dust) {
      d.life -= dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      c.fillStyle = rgba(d.col, clamp(d.life / 0.4, 0, 1) * 0.5);
      c.beginPath();
      c.arc(d.x, d.y, 2 + (0.4 - d.life) * 10, 0, TAU);
      c.fill();
    }
    this.dust = this.dust.filter((d) => d.life > 0);
    // offscreen markers for anyone outside the view
    for (const p of list) {
      const sx = X(p[1] + PW / 2);
      if (sx > -4 && sx < w + 4) continue;
      const col = playerById(ctx, p[0]).color, ex = sx < 0 ? 16 : w - 16, ey = clamp(Y(p[2]), top + 20, h - bottomUi);
      c.fillStyle = ink(col);
      c.strokeStyle = K;
      c.lineWidth = 2.5;
      c.beginPath();
      c.moveTo(ex + (sx < 0 ? -10 : 10), ey);
      c.lineTo(ex, ey - 9);
      c.lineTo(ex, ey + 9);
      c.closePath();
      c.fill();
      c.stroke();
    }

    // HUD
    const lvK = s.ph === 'play' ? (s.ends - now) / (lv.time * 1000) : 0;
    timeBar(c, w, lvK, SHAPES.sun);
    block(c, 12, 18, w - 24, 72, SHAPES.paper, 4, 4, 5);
    const left = Math.max(0, Math.ceil((s.ends - now) / 1000)), totalLeft = Math.max(0, Math.ceil((s.t0 + TOTAL * 1000 - now) / 1000));
    const title = `${s.lv + 1}/${LEVELS}  ${lv.name}`, sub2 = `${s.cl} cleared · game ${Math.floor(totalLeft / 60)}:${String(totalLeft % 60).padStart(2, '0')}`;
    c.font = `700 12px ${HEAD}`;
    const subW = c.measureText(sub2.toUpperCase()).width;
    c.font = `700 22px ${HEAD}`;
    const titleK = Math.min(1, (w - 80 - subW - 14 - 28) / Math.max(1, c.measureText(title.toUpperCase()).width));
    sayT(c, title, 28, 41, 22 * titleK, K, { align: 'left' });
    sayT(c, s.ph === 'play' ? `${left}s` : '', w - 28, 41, 22, left <= 5 ? SHAPES.tomato : SHAPES.cobalt, { align: 'right' });
    sayT(c, sub2, w - 80, 42, 12, '#6E665A', { align: 'right' });
    let hint = lv.hint;
    if (lv.g.some((row) => row.includes('c')) && (s.g[0] ?? 0) < 0.5) hint = s.ch === ctx.me ? 'Only YOU pass the glass. Step on the switch' : `Only ${playerById(ctx, s.ch).name} can pass the glass wall`;
    else if (s.key && !s.open && s.key[2] >= 0) hint = s.key[2] === ctx.me ? 'Carry the key to the door' : `${playerById(ctx, s.key[2]).name} has the key`;
    c.save();
    c.font = `700 14px ${HEAD}`;
    const hk = Math.min(1, (w - 56) / Math.max(1, c.measureText(hint.toUpperCase()).width));
    c.restore();
    sayT(c, hint, 28, 68, 14 * hk, s.ch === ctx.me && hint.startsWith('Only YOU') ? SHAPES.tomato : K, { align: 'left' });

    // controls
    const B = this.btns();
    c.fillStyle = SHAPES.paper;
    c.fillRect(0, h - 190, w, 190);
    c.fillStyle = K;
    c.fillRect(0, h - 190, w, 4);
    const meCol = playerById(ctx, ctx.me).color;
    for (const [k, b] of Object.entries(B)) {
      const on = this.held(k), jumpK = k === 'J' ? clamp(1 - (t - this.hopAt) / 0.18, 0, 1) : 0, sc = on ? 0.92 : 1 + jumpK * 0.05;
      c.save();
      c.translate(b.x, b.y);
      c.scale(sc, sc);
      const lift = on ? 1 : 6;
      if (on) c.translate(4, 4);
      disc(c, 0, 0, b.r, on ? ink(meCol) : k === 'J' ? SHAPES.sun : SHAPES.paper, 5, lift);
      c.fillStyle = on ? '#FFFFFF' : K;
      c.beginPath();
      if (k === 'J') {
        c.moveTo(0, -b.r * 0.38);
        c.lineTo(b.r * 0.34, b.r * 0.06);
        c.lineTo(b.r * 0.12, b.r * 0.06);
        c.lineTo(b.r * 0.12, b.r * 0.34);
        c.lineTo(-b.r * 0.12, b.r * 0.34);
        c.lineTo(-b.r * 0.12, b.r * 0.06);
        c.lineTo(-b.r * 0.34, b.r * 0.06);
      } else {
        const d = k === 'L' ? -1 : 1;
        c.moveTo(d * b.r * 0.4, 0);
        c.lineTo(-d * b.r * 0.22, -b.r * 0.34);
        c.lineTo(-d * b.r * 0.22, b.r * 0.34);
      }
      c.closePath();
      c.fill();
      c.restore();
    }
    sayT(c, 'JUMP', B.J.x, B.J.y + B.J.r + 18, 15, K);
    const bk = (t - this.bannerAt) / 1.8;
    banner(c, w, h * 0.42, this.bannerText, bk, this.bannerCol.toLowerCase() === '#ff4d6d' ? SHAPES.tomato : K, 38);
  }

  private tile(c: C2D, x: number, y: number, ts: number, col: string, top: boolean, seed: number, cap: string, le = false, re = false): void {
    c.fillStyle = col;
    c.fillRect(x - 0.3, y - 0.3, ts + 0.6, ts + 0.6);
    // a printed motif per tile: a quarter circle or a bar, so the ground reads as cut paper, not noise
    c.fillStyle = shade(col, -0.22);
    const m = hash(seed);
    if (m < 0.18) {
      c.beginPath();
      c.moveTo(x + ts, y + ts);
      c.arc(x + ts, y + ts, ts * 0.45, Math.PI, Math.PI * 1.5);
      c.closePath();
      c.fill();
    } else if (m < 0.3) c.fillRect(x + ts * 0.2, y + ts * 0.55, ts * 0.6, ts * 0.14);
    c.fillStyle = K;
    if (le) c.fillRect(x - 1.5, y - 1.5, 3, ts + 3);
    if (re) c.fillRect(x + ts - 1.5, y - 1.5, 3, ts + 3);
    if (top) {
      c.fillStyle = cap;
      c.fillRect(x - 0.5, y, ts + 1, ts * 0.26);
      c.fillStyle = K;
      c.fillRect(x - 0.5, y - 1.5, ts + 1, 3);
      c.fillRect(x - 0.5, y + ts * 0.26 - 1, ts + 1, 2);
    }
  }

  private drawKey(c: C2D, x: number, y: number, ts: number, t: number): void {
    c.save();
    c.translate(x, y);
    c.rotate(Math.sin(t * 2) * 0.2);
    c.scale(1 + Math.sin(t * 5) * 0.04, 1 + Math.sin(t * 5) * 0.04);
    c.lineCap = 'butt';
    for (const [col, lw] of [[K, ts * 0.2], [SHAPES.sun, ts * 0.09]] as const) {
      c.strokeStyle = col;
      c.lineWidth = lw;
      c.beginPath();
      c.arc(-ts * 0.15, 0, ts * 0.16, 0, TAU);
      c.moveTo(0, 0);
      c.lineTo(ts * 0.4, 0);
      c.moveTo(ts * 0.28, 0);
      c.lineTo(ts * 0.28, ts * 0.13);
      c.moveTo(ts * 0.37, 0);
      c.lineTo(ts * 0.37, ts * 0.1);
      c.stroke();
    }
    c.restore();
  }
}
const damp0 = (v: number, dt: number) => v * Math.exp(-10 * dt);

export const huddleHop: GameDef = {
  id: 'huddle',
  name: 'Huddle Hop',
  min: 2,
  max: 8,
  kind: 'Co-op platformer',
  blurb: 'One level, one team of blobs. Nobody reaches the door alone.',
  how: ['Arrows to walk, the big button to jump', 'Stand on heads, crowd plates, push the crate, stomp the see-saw', 'Everyone at the door clears the level. Five levels, one clock'],
  accent: '#FF9F1C',
  host: () => new HuddleHost(),
  view: () => new HuddleView(),
};
