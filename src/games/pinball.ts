// Edge Pinball (table mode): phones side by side make one wide pinball table. Your phone holds your
// two flippers and your drain. Balls roll from screen to screen; let one through your flippers and
// you lose a life. Bumpers fire them across onto your rivals. Last phone standing wins.

import { TAU, clamp, type C2D } from '../render/draw.ts';
import { HEAD, SHAPES, block, circlePath, cut, disc, ink, paper, say } from '../render/theme.ts';
import { type GameDef, type HostApi, type HostGame, type Rank, type View, type ViewCtx } from './api.ts';
import { DELAY, Interp, banner, lerpById, playerById, pointer, timeBar } from './kit.ts';

export const H = 2, BALL = 0.045;
const LIVES = 5, ROUND_MS = 90000, SUDDEN_MS = 20000, MULTI_EVERY = 18000, G = 1.7, MAXV = 3.6, FLEN = 0.24, FTHICK = 0.032, FSPEED = 20;
const DOWN = 0.5, UP = -0.42;
export const PIV_Y = 1.72;
export const BUMPERS = [[0.28, 0.55, 0.08], [0.72, 0.55, 0.08], [0.5, 0.98, 0.085]] as const;
const GUIDE_Y = 1.36;

interface Ball { id: number; x: number; y: number; vx: number; vy: number; by: number }
interface Flip { a: number; w: number; up: boolean }
interface Snap { ends: number; balls: { id: number; x: number; y: number }[]; fl: number[]; lives: number[]; hit: number[]; over: number; ko: number[]; sd: number; nb: number }

/** Closest point on segment ab to p, with the parameter along it. */
function closest(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay, k = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return { x: ax + dx * k, y: ay + dy * k, k };
}
/** Bounce ball b off a segment of thickness r; vel is the wall's own velocity at the contact (for flippers). */
function hitSeg(b: Ball, ax: number, ay: number, bx: number, by: number, r: number, e: number, vel?: (x: number, y: number) => [number, number]): boolean {
  const c = closest(b.x, b.y, ax, ay, bx, by), dx = b.x - c.x, dy = b.y - c.y, d = Math.hypot(dx, dy), min = r + BALL;
  if (d >= min || d < 1e-6) return false;
  const nx = dx / d, ny = dy / d;
  b.x = c.x + nx * min;
  b.y = c.y + ny * min;
  const [wx, wy] = vel ? vel(c.x, c.y) : [0, 0];
  const rvx = b.vx - wx, rvy = b.vy - wy, vn = rvx * nx + rvy * ny;
  if (vn < 0) {
    b.vx -= (1 + e) * vn * nx;
    b.vy -= (1 + e) * vn * ny;
  }
  return true;
}

export function flipperEnds(i: number, side: 0 | 1, a: number): [number, number, number, number] {
  const px = i + (side ? 0.8 : 0.2), dir = side ? -1 : 1, ang = side ? Math.PI - a : a;
  void dir;
  return [px, PIV_Y, px + Math.cos(ang) * FLEN, PIV_Y + Math.sin(ang) * FLEN];
}

class PinballHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private n = 0;
  private balls: Ball[] = [];
  private bid = 0;
  private flips: Flip[][] = [];
  private lives: number[] = [];
  private hitAt: number[] = [];
  private respawn: number[] = [];
  private ends = 0;
  private overAt = 0;
  private finished = false;
  private outOrder: number[] = [];
  private start = 0;
  private target = 1;
  private kos: number[] = [];
  private sudden = false;
  private overtime = false;

  init(players: number[], _seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.n = players.length;
    this.flips = players.map(() => [{ a: DOWN, w: 0, up: false }, { a: DOWN, w: 0, up: false }]);
    this.lives = players.map(() => LIVES);
    this.hitAt = this.n === 0 ? [] : Array(this.n * BUMPERS.length).fill(0);
    const now = api.now();
    this.kos = players.map(() => 0);
    this.start = now;
    this.target = this.n <= 2 ? 1 : 2;
    for (let i = 0; i < this.target; i++) this.respawn.push(now + 1500 + i * 2500);
    this.ends = now + ROUND_MS;
  }

  input(pid: number, d: unknown): void {
    const i = this.players.indexOf(pid), m = d as { L?: boolean; R?: boolean };
    if (i < 0 || !m || this.lives[i] <= 0) return;
    if (typeof m.L === 'boolean') this.flips[i][0].up = m.L;
    if (typeof m.R === 'boolean') this.flips[i][1].up = m.R;
  }

  private spawn(): void {
    // drop from the top of the phone with the most lives left, so it goes to whoever is doing best
    const alive = this.lives.map((l, i) => [l, i]).filter(([l]) => l > 0), top = Math.max(0, ...alive.map(([l]) => l));
    const best = alive.filter(([l]) => l === top), i = best.length ? best[Math.floor(Math.random() * best.length)][1] : 0;
    const dir = Math.random() < 0.5 ? -1 : 1;
    this.balls.push({ id: ++this.bid, x: i + 0.5, y: 0.12, vx: dir * (0.5 + Math.random() * 0.6), vy: 0.2, by: -1 });
    this.api.emit({ e: 'spawn', i });
  }

  tick(dt: number, now: number): void {
    if (this.finished) return;
    if (this.overAt) {
      if (now >= this.overAt) this.finished = true;
      return;
    }
    const alive = this.lives.filter((l) => l > 0).length, top = Math.max(...this.lives), leaders = this.lives.filter((l) => l === top).length;
    if (now >= this.ends && alive > 1 && leaders > 1 && !this.overtime) {
      // tied at the bell: overtime until one of the leaders drains
      this.overtime = true;
      this.ends = now + 25000;
      this.api.emit({ e: 'overtime' });
    }
    if (alive <= 1 || now >= this.ends || (this.overtime && leaders === 1)) {
      this.overAt = now + 2200;
      this.api.emit({ e: 'over' });
      return;
    }
    // escalation: another ball joins every MULTI_EVERY, the table speeds up, and the last stretch is sudden death
    const el = now - this.start, want = Math.min(this.n <= 2 ? 2 : this.n + 1, (this.n <= 2 ? 1 : 2) + Math.floor(el / (this.n <= 2 ? 40000 : MULTI_EVERY)));
    if (want > this.target) {
      this.target = want;
      this.respawn.push(now + 400);
      this.api.emit({ e: 'multi', nb: want });
    }
    if (!this.sudden && now >= this.ends - SUDDEN_MS) {
      this.sudden = true;
      this.api.emit({ e: 'sudden' });
    }
    const speed = 1 + 0.45 * clamp(el / ROUND_MS, 0, 1), g = G * speed, maxv = MAXV * (1 + 0.25 * clamp(el / ROUND_MS, 0, 1));
    this.respawn = this.respawn.filter((t) => {
      if (now < t) return true;
      this.spawn();
      return false;
    });
    // flippers swing toward their target angle
    for (const pair of this.flips)
      for (const f of pair) {
        const target = f.up ? UP : DOWN, prev = f.a;
        f.a = f.a + clamp(target - f.a, -FSPEED * dt, FSPEED * dt);
        f.w = (f.a - prev) / dt;
      }
    const steps = 8, h = dt / steps;
    for (let s = 0; s < steps; s++) {
      for (let bi = this.balls.length - 1; bi >= 0; bi--) {
        const b = this.balls[bi];
        b.vy += g * h;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp > maxv) {
          b.vx *= maxv / sp;
          b.vy *= maxv / sp;
        }
        b.x += b.vx * h;
        b.y += b.vy * h;
        // outer walls and ceiling
        if (b.x < BALL) {
          b.x = BALL;
          b.vx = Math.abs(b.vx) * 0.85;
        }
        if (b.x > this.n - BALL) {
          b.x = this.n - BALL;
          b.vx = -Math.abs(b.vx) * 0.85;
        }
        if (b.y < BALL) {
          b.y = BALL;
          b.vy = Math.abs(b.vy) * 0.8;
        }
        const i = clamp(Math.floor(b.x), 0, this.n - 1);
        for (const j of [i - 1, i, i + 1]) {
          if (j < 0 || j >= this.n) continue;
          // guide rails down to each flipper
          hitSeg(b, j, GUIDE_Y, j + 0.2, PIV_Y - 0.01, 0.012, 0.3);
          hitSeg(b, j + 1, GUIDE_Y, j + 0.8, PIV_Y - 0.01, 0.012, 0.3);
          // a knocked-out phone gets a wall across its drain
          if (this.lives[j] <= 0) hitSeg(b, j + 0.2, PIV_Y, j + 0.8, PIV_Y, 0.02, 0.6);
          BUMPERS.forEach(([bx, by, r], k) => {
            const dx = b.x - (j + bx), dy = b.y - by, d = Math.hypot(dx, dy);
            if (d < r + BALL && d > 1e-6) {
              const nx = dx / d, ny = dy / d;
              b.x = j + bx + nx * (r + BALL);
              b.y = by + ny * (r + BALL);
              const vn = b.vx * nx + b.vy * ny;
              const out = Math.max(1.9, -vn * 1.1);
              b.vx += (-vn + out) * nx;
              b.vy += (-vn + out) * ny;
              const key = j * BUMPERS.length + k;
              if (now - this.hitAt[key] > 120) this.api.emit({ e: 'bump', i: j, k });
              this.hitAt[key] = now;
            }
          });
          if (this.lives[j] > 0)
            for (const side of [0, 1] as const) {
              const f = this.flips[j][side], [ax, ay, ex, ey] = flipperEnds(j, side, f.a), w = side ? -f.w : f.w;
              const hit = hitSeg(b, ax, ay, ex, ey, FTHICK, 0.35, (x, y) => [-(y - ay) * w, (x - ax) * w]);
              if (hit) b.by = j;
              if (hit && Math.abs(f.w) > 4) this.api.emit({ e: 'flip', i: j });
            }
        }
        // drained
        if (b.y > H + 0.08) {
          this.balls.splice(bi, 1);
          const k = clamp(Math.floor(b.x), 0, this.n - 1), cost = this.sudden ? 2 : 1;
          let by = -1;
          if (this.lives[k] > 0) {
            this.lives[k] = Math.max(0, this.lives[k] - cost);
            if (this.lives[k] === 0) this.outOrder.push(k);
            // whoever flipped it last (if not the victim) gets the knock
            if (b.by >= 0 && b.by !== k) {
              by = b.by;
              this.kos[by]++;
            }
          }
          this.api.emit({ e: 'drain', i: k, lives: this.lives[k], x: b.x - k, by, cost });
          if (this.balls.length + this.respawn.length < this.target) this.respawn.push(now + 1200);
        }
      }
    }
  }

  snapshot(): Snap {
    const now = this.api.now();
    return {
      ends: this.ends,
      balls: this.balls.map((b) => ({ id: b.id, x: Math.round(b.x * 1000) / 1000, y: Math.round(b.y * 1000) / 1000 })),
      fl: this.flips.flatMap((p) => p.map((f) => Math.round(f.a * 100) / 100)),
      lives: this.lives,
      hit: this.hitAt.map((t) => (now - t < 200 ? 1 : 0)),
      over: this.overAt ? 1 : 0,
      ko: this.kos,
      sd: this.overtime ? 2 : this.sudden ? 1 : 0,
      nb: this.target,
    };
  }

  done() {
    if (!this.finished) return null;
    // most lives first; among the knocked out, the later one ranks higher
    // most lives first; among the knocked out, the later one ranks higher; then most knocks dealt
    const order = this.players.map((id, i) => ({ id, i, l: this.lives[i], out: this.outOrder.indexOf(i), ko: this.kos[i] }));
    order.sort((a, b) => b.l - a.l || b.out - a.out || b.ko - a.ko);
    const pts = [10, 6, 3, 1], ranks: Rank[] = [];
    let place = 0, prev = '';
    order.forEach((o, k) => {
      const key = `${o.l}:${o.l > 0 ? 0 : o.out}:${o.ko}`;
      if (key !== prev) place = k + 1;
      prev = key;
      ranks.push({ id: o.id, place, points: pts[place - 1] ?? 1 });
    });
    const alive = order.filter((o) => o.l > 0).length, top = order[0], ko = top.ko ? `, ${top.ko} knock${top.ko > 1 ? 's' : ''} dealt` : '';
    if (ranks.filter((r) => r.place === 1).length > 1) return { ranks, line: `A dead heat on ${top.l} ${top.l === 1 ? 'life' : 'lives'}` };
    return { ranks, line: alive <= 1 ? `${this.api.name(top.id)} is the last one standing${ko}` : `Time! ${this.api.name(top.id)} wins on ${top.l} ${top.l === 1 ? 'life' : 'lives'}${ko}` };
  }
}

const me = (ctx: ViewCtx) => playerById(ctx, ctx.me).color;
/** Trim a name to fit width w in the current font. */
function fit(c: C2D, s: string, w: number): string {
  let t = s.toUpperCase();
  while (t.length > 1 && c.measureText(t).width > w) t = t.slice(0, -1);
  return t;
}

class PinballView implements View {
  private ctx!: ViewCtx;
  private interp = new Interp<Snap>();
  s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private w = 360;
  private h = 720;
  private L = new Set<number>();
  private R = new Set<number>();
  private bannerText = '';
  private bannerAt = -9;
  private bumpFlash = new Map<number, number>();
  private sx = 1;
  private sy = 1;
  private oy = 0;
  private table: HTMLCanvasElement | null = null;
  private tableKey = '';
  private trails = new Map<number, { x: number; y: number }[]>();
  private lampAt = -9;

  /** The table's printed art, drawn once per screen size: paper ground, big Bauhaus targets and lane arrows. */
  private paint(w: number, h: number, col: string): HTMLCanvasElement | null {
    const key = `${w}x${h}:${col}:${this.ctx.seat}`;
    if (this.tableKey === key) return this.table;
    if (typeof document === 'undefined') return null;
    const d = 1.5, cv = document.createElement('canvas');
    cv.width = Math.round(w * d);
    cv.height = Math.round(h * d);
    const c = cv.getContext('2d') as unknown as C2D | null;
    if (!c) return null;
    c.scale(d, d);
    const Y = (y: number) => this.oy + y * this.sy, cx = w / 2, mine = ink(col);
    paper(c, w, h, SHAPES.paper);
    // big printed half-circle behind the bumpers, a quarter-circle in each top corner
    c.save();
    c.beginPath();
    c.arc(cx, Y(0.55), w * 0.34, Math.PI, 0);
    c.closePath();
    c.fillStyle = '#E9E1D2';
    c.fill();
    c.beginPath();
    c.arc(0, this.oy, w * 0.2, 0, Math.PI / 2);
    c.lineTo(0, this.oy);
    c.fillStyle = SHAPES.pink;
    c.fill();
    c.beginPath();
    c.arc(w, this.oy, w * 0.2, Math.PI / 2, Math.PI);
    c.lineTo(w, this.oy);
    c.fillStyle = SHAPES.mint;
    c.fill();
    c.restore();
    // a chunky printed target in the middle: rings, a cross bar and a solid centre
    const ty = Y(0.74), R = w * 0.11;
    for (const [r, f] of [[1, SHAPES.sun], [0.68, SHAPES.paper], [0.38, mine]] as const) {
      circlePath(c, cx, ty, R * r);
      c.fillStyle = f;
      c.fill();
      c.lineWidth = 4;
      c.strokeStyle = SHAPES.ink;
      c.stroke();
    }
    c.fillStyle = SHAPES.ink;
    c.fillRect(cx - R * 1.35, ty - 2, R * 0.3, 4);
    c.fillRect(cx + R * 1.05, ty - 2, R * 0.3, 4);
    // triangles pointing to the drain, in my colour, with outlines
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const x = cx + side * w * 0.3, y = Y(GUIDE_Y - 0.3 + k * 0.09), s = 9;
        c.beginPath();
        c.moveTo(x - s, y - s * 0.6);
        c.lineTo(x + s, y - s * 0.6);
        c.lineTo(x, y + s * 0.7);
        c.closePath();
        c.fillStyle = k === 2 ? mine : SHAPES.paper;
        c.fill();
        c.lineWidth = 2.5;
        c.strokeStyle = SHAPES.ink;
        c.lineJoin = 'round';
        c.stroke();
      }
    }
    // a band of bars at the top edge, where balls cross between phones
    const bw = w / 12;
    for (let k = 0; k < 12; k++) {
      c.fillStyle = k % 2 ? SHAPES.ink : SHAPES.paper;
      c.fillRect(k * bw, this.oy - 6, bw, 6);
    }
    this.table = cv;
    this.tableKey = key;
    return cv;
  }

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.bannerText = `You are phone ${ctx.seat + 1}`;
    this.bannerAt = 0;
    const set = () => ctx.send({ L: this.L.size > 0, R: this.R.size > 0 });
    this.off = pointer(canvas, {
      down: (x, _y, id) => {
        (x < this.w / 2 ? this.L : this.R).add(id);
        set();
        ctx.sound.tap();
        ctx.sound.buzz(10);
      },
      up: (_x, _y, id) => {
        this.L.delete(id);
        this.R.delete(id);
        set();
      },
    });
  }
  unmount(): void {
    this.off();
  }

  snap(d: unknown, at: number): void {
    this.interp.push(d as Snap, at);
    this.s = d as Snap;
  }

  ev(d: unknown): void {
    const e = d as { e: string; i: number; k: number; lives: number; x: number; by: number; cost: number; nb: number };
    const { ctx } = this, mine = e.i === ctx.seat;
    if (e.e === 'bump') {
      this.bumpFlash.set(e.k, this.t);
      this.lampAt = this.t;
      if (mine) {
        const [bx, by] = BUMPERS[e.k];
        ctx.fx.burst(bx * this.sx, this.oy + by * this.sy, SHAPES.sun, 10, 200);
        ctx.sound.bounce();
      }
    } else if (e.e === 'flip' && mine) ctx.sound.hit();
    else if (e.e === 'drain') {
      const pl = playerById(ctx, ctx.players[e.i].id);
      if (mine) {
        ctx.fx.shake(14);
        ctx.fx.flash('#FF4D6D', 0.35);
        ctx.sound.lose();
        ctx.sound.buzz(150);
        const who = e.by >= 0 ? `${playerById(ctx, ctx.players[e.by].id).name} got you! ` : '';
        this.bannerText = e.lives > 0 ? `${who}${e.cost > 1 ? '-2! ' : ''}${e.lives} left` : `${who}Knocked out`;
      } else if (e.by === ctx.seat) {
        ctx.sound.coin();
        ctx.sound.buzz(40);
        ctx.fx.flash(me(ctx), 0.2);
        this.bannerText = e.lives > 0 ? `Knock! ${pl.name} drained` : `You knocked out ${pl.name}!`;
      } else {
        ctx.sound.coin();
        this.bannerText = e.lives > 0 ? `${pl.name} drained one` : `${pl.name} is out`;
      }
      this.bannerAt = this.t;
    } else if (e.e === 'multi') {
      this.bannerText = `Multiball! ${e.nb} balls`;
      this.bannerAt = this.t;
      ctx.sound.coin();
      ctx.fx.flash(SHAPES.sun, 0.2);
    } else if (e.e === 'sudden') {
      this.bannerText = 'Sudden death: drains cost 2';
      this.bannerAt = this.t;
      ctx.sound.lose();
      ctx.fx.flash('#FF4D6D', 0.3);
      ctx.fx.shake(8);
    } else if (e.e === 'overtime') {
      this.bannerText = 'Tied! Overtime: next drain loses';
      this.bannerAt = this.t;
      ctx.sound.lose();
      ctx.fx.shake(10);
    } else if (e.e === 'spawn' && mine) ctx.sound.whoosh();
    else if (e.e === 'over') ctx.sound.win();
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s, seat = ctx.seat, n = ctx.players.length, me = playerById(ctx, ctx.me), now = ctx.clock();
    this.sx = w;
    this.sy = Math.min(w, (h - 70) / H);
    this.oy = h - this.sy * H;
    const X = (x: number) => (x - seat) * this.sx, Y = (y: number) => this.oy + y * this.sy;
    const mine = ink(me.color), K = SHAPES.ink;
    const art = this.paint(w, h, me.color);
    if (art) c.drawImage(art as unknown as CanvasImageSource, 0, 0, w, h);
    else paper(c, w, h, SHAPES.paper, false);
    // big seat number printed on the table
    say(c, `P${seat + 1}`, w / 2, Y(1.2), Math.min(96, w * 0.24), '#E3DACA');
    // lamps: flat outlined circles over the bumpers that flip colour; chase arrows to the neighbours
    const lampHot = t - this.lampAt < 0.6;
    for (let k = 0; k < 9; k++) {
      const a = Math.PI + (k / 8) * Math.PI, x = w / 2 + Math.cos(a) * w * 0.36, y = Y(0.62) + Math.sin(a) * w * 0.3;
      const on = lampHot ? (Math.floor(t * 14) + k) % 2 === 0 : Math.floor(t * 6) % 9 === k || Math.floor(t * 6 + 4) % 9 === k;
      circlePath(c, x, y, on ? 6 : 5);
      c.fillStyle = on ? (lampHot ? SHAPES.tomato : SHAPES.sun) : SHAPES.paper;
      c.fill();
      c.lineWidth = 2.5;
      c.strokeStyle = K;
      c.stroke();
    }
    for (const side of [-1, 1] as const) {
      if ((side < 0 && seat === 0) || (side > 0 && seat === n - 1)) continue;
      for (let k = 0; k < 3; k++) {
        const on = Math.floor(t * 5) % 3 === k, x = side < 0 ? 16 + k * 11 : w - 16 - k * 11, y = Y(0.3);
        c.beginPath();
        c.moveTo(x + side * -5, y - 8);
        c.lineTo(x + side * 5, y);
        c.lineTo(x + side * -5, y + 8);
        c.closePath();
        c.fillStyle = on ? SHAPES.cobalt : SHAPES.paper;
        c.fill();
        c.strokeStyle = K;
        c.lineWidth = 2.5;
        c.lineJoin = 'round';
        c.stroke();
      }
    }
    if (!s) return;
    const alive = s.lives[seat] > 0;
    // my drain: a flat block of my colour with black diagonal bars
    const dx0 = X(seat + 0.2), dw = this.sx * 0.6, dy0 = Y(PIV_Y) + 6;
    c.save();
    c.beginPath();
    c.rect(dx0, dy0, dw, h - dy0);
    c.fillStyle = alive ? mine : '#D9D1C2';
    c.fill();
    c.clip();
    c.strokeStyle = alive ? 'rgba(20,20,20,.22)' : 'rgba(20,20,20,.12)';
    c.lineWidth = 6;
    for (let x = dx0 - h; x < dx0 + dw + h; x += 22) {
      c.beginPath();
      c.moveTo(x + ((t * 20) % 22), dy0);
      c.lineTo(x + ((t * 20) % 22) + (h - dy0), h);
      c.stroke();
    }
    c.restore();
    // rails: thick black bars
    const rail = (ax: number, ay: number, bx: number, by: number, col = K, lw = 7) => {
      c.strokeStyle = col;
      c.lineWidth = lw;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(X(ax), Y(ay));
      c.lineTo(X(bx), Y(by));
      c.stroke();
    };
    rail(seat, GUIDE_Y, seat + 0.2, PIV_Y);
    rail(seat + 1, GUIDE_Y, seat + 0.8, PIV_Y);
    if (seat === 0) rail(0, 0, 0, GUIDE_Y, K, 10);
    if (seat === n - 1) rail(n, 0, n, GUIDE_Y, K, 10);
    rail(seat, 0, seat + 1, 0, K, 5);
    if (!alive) rail(seat + 0.2, PIV_Y, seat + 0.8, PIV_Y, '#9A9286', 6);
    // bumpers: outlined discs with hard shadows; a hit presses the disc into the page and flips its colour
    const BCOL = [SHAPES.tomato, SHAPES.cobalt, SHAPES.mint];
    BUMPERS.forEach(([bx, by, r], k) => {
      const since = t - (this.bumpFlash.get(k) ?? -9), lit = s.hit[seat * BUMPERS.length + k] || since < 0.15;
      const pop = since < 0.4 ? 1 + 0.12 * Math.sin((since / 0.4) * Math.PI) * (1 - since / 0.4) : 1;
      const x = X(seat + bx), y = Y(by), R = r * this.sx * pop, base = BCOL[k % BCOL.length];
      if (since < 0.45) {
        const q = since / 0.45;
        circlePath(c, x, y, R * (1.25 + q * 0.9));
        c.strokeStyle = K;
        c.lineWidth = 5 * (1 - q) + 1;
        c.stroke();
      }
      const sh = lit ? 2 : 6;
      c.save();
      if (lit) c.translate(3, 3);
      disc(c, x, y, R * 1.12, SHAPES.paper, 5, sh);
      disc(c, x, y, R * 0.86, lit ? SHAPES.sun : base, 4, 0);
      // a slow turning half-disc cap: Bauhaus quarter turns, faster when hit
      const spin = t * (lit ? 8 : 0.8) + k;
      c.beginPath();
      c.arc(x, y, R * 0.42, spin, spin + Math.PI);
      c.closePath();
      c.fillStyle = K;
      c.fill();
      circlePath(c, x, y, R * 0.42);
      c.lineWidth = 3;
      c.strokeStyle = K;
      c.stroke();
      // rim studs
      for (let j = 0; j < 6; j++) {
        const a = -spin * 0.5 + (j / 6) * TAU;
        c.fillStyle = K;
        c.beginPath();
        c.arc(x + Math.cos(a) * R * 0.99, y + Math.sin(a) * R * 0.99, R * 0.06, 0, TAU);
        c.fill();
      }
      c.restore();
    });
    // flippers: black-outlined bars in my colour, lifted off the page
    if (alive)
      for (const side of [0, 1] as const) {
        const a = s.fl[seat * 2 + side], [ax, ay, ex, ey] = flipperEnds(seat, side, a);
        const x0 = X(ax), y0 = Y(ay), x1 = X(ex), y1 = Y(ey), thick = FTHICK * 2 * this.sx;
        const len = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0), held = side ? this.R.size : this.L.size;
        c.save();
        c.translate(x0, y0);
        c.rotate(ang);
        c.beginPath();
        c.moveTo(0, -thick * 0.62);
        c.lineTo(len, -thick * 0.3);
        c.arc(len, 0, thick * 0.3, -Math.PI / 2, Math.PI / 2);
        c.lineTo(0, thick * 0.62);
        c.arc(0, 0, thick * 0.62, Math.PI / 2, -Math.PI / 2);
        c.closePath();
        cut(c, mine, { line: 4, shadow: held ? 2 : 5 });
        c.restore();
        disc(c, x0, y0, thick * 0.26, SHAPES.paper, 3, 0);
      }
    // balls: white discs with an outline and a hard shadow; the trail is a row of shrinking ink dots
    const it = this.interp.at(now - DELAY);
    if (it) {
      const balls = lerpById(it.a.balls, it.b.balls, clamp(it.k, 0, 1.4), ['x', 'y']);
      for (const id of this.trails.keys()) if (!balls.some((b) => b.id === id)) this.trails.delete(id);
      for (const b of balls) {
        if (b.x < seat - 0.1 || b.x > seat + 1.1) {
          this.trails.delete(b.id);
          continue;
        }
        const x = X(b.x), y = Y(b.y), R = BALL * this.sx;
        const tr = this.trails.get(b.id) ?? [];
        tr.push({ x: b.x, y: b.y });
        if (tr.length > 8) tr.shift();
        this.trails.set(b.id, tr);
        c.fillStyle = K;
        tr.forEach((p, k) => {
          if (k % 2) return;
          const a = (k + 1) / tr.length;
          c.beginPath();
          c.arc(X(p.x), Y(p.y), R * 0.28 * a, 0, TAU);
          c.fill();
        });
        disc(c, x, y, R, '#FFFFFF', 3, 3);
        c.beginPath();
        c.arc(x, y, R * 0.55, Math.PI * 1.1, Math.PI * 1.6);
        c.strokeStyle = K;
        c.lineWidth = 2;
        c.stroke();
      }
      // balls about to arrive from a neighbour: a black triangle at the edge that grows as it nears
      for (const b of balls) {
        const off = b.x < seat ? seat - b.x : b.x > seat + 1 ? b.x - seat - 1 : 0;
        if (off > 0 && off < 0.6) {
          const ex = b.x < seat ? 0 : w, sd = b.x < seat ? 1 : -1, sz = 22 * (1 - off / 0.6) + 6, y = Y(b.y);
          c.beginPath();
          c.moveTo(ex, y - sz);
          c.lineTo(ex + sd * sz, y);
          c.lineTo(ex, y + sz);
          c.closePath();
          c.fillStyle = SHAPES.sun;
          c.fill();
          c.lineWidth = 3;
          c.strokeStyle = K;
          c.stroke();
        }
      }
    }
    // tap halves: the pressed half darkens a little
    if (alive) {
      c.fillStyle = 'rgba(20,20,20,.06)';
      if (this.L.size) c.fillRect(0, Y(PIV_Y) - 40, w / 2, h);
      if (this.R.size) c.fillRect(w / 2, Y(PIV_Y) - 40, w / 2, h);
      // each label on its own dark tag, so it reads over the drain stripes and the paper alike
      for (const [t, x] of [['tap left', w * 0.25], ['tap right', w * 0.75]] as const) {
        c.fillStyle = K;
        c.beginPath();
        c.roundRect(x - 44, h - 29, 88, 24, 12);
        c.fill();
        say(c, t, x, h - 17, 12, '#FFFFFF');
      }
    } else {
      block(c, w / 2 - 130, Y(1.2) - 22, 260, 44, SHAPES.paper, 4, 4, 5);
      say(c, 'Knocked out: watch the others', w / 2, Y(1.2), 17, K);
    }
    // HUD: a strip of cut cards, one per phone, with lives as outlined discs
    timeBar(c, w, (s.ends - now) / (s.sd > 1 ? 25000 : ROUND_MS), s.sd ? SHAPES.tomato : SHAPES.cobalt);
    ctx.players.forEach((p, i) => {
      const cw = w / n, x = cw * i + cw / 2, pl = playerById(ctx, p.id), mineCard = i === seat, out = s.lives[i] <= 0;
      block(c, x - cw / 2 + 4, 10, cw - 8, s.ko?.[i] ? 60 : 46, mineCard ? ink(pl.color) : SHAPES.paper, 4, mineCard ? 3 : 2, mineCard ? 4 : 2);
      c.save();
      c.font = `700 13px ${HEAD}`;
      say(c, fit(c, pl.name, cw - 14), x, 23, 13, out ? '#9A9286' : mineCard ? '#FFFFFF' : K);
      c.restore();
      for (let k = 0; k < LIVES; k++) {
        circlePath(c, x + (k - (LIVES - 1) / 2) * 12, 41, 4.2);
        c.fillStyle = k < s.lives[i] ? (mineCard ? '#FFFFFF' : ink(pl.color)) : 'transparent';
        c.fill();
        c.lineWidth = 1.8;
        c.strokeStyle = K;
        c.stroke();
      }
      if (s.ko?.[i]) say(c, `${s.ko[i]} knock${s.ko[i] > 1 ? 's' : ''}`, x, 58, 11, mineCard ? '#FFFFFF' : K);
    });
    if (s.sd && !s.over) {
      const p = 0.5 + 0.5 * Math.sin(t * 8);
      c.font = `700 16px ${HEAD}`;
      const lab = s.sd > 1 ? 'OVERTIME' : 'SUDDEN DEATH', tw = c.measureText(lab).width + 22;
      block(c, w / 2 - tw / 2, 76, tw, 24, SHAPES.tomato, 3, 3, 3 + p * 2);
      say(c, lab, w / 2, 88.5, 16, '#FFFFFF');
      c.strokeStyle = SHAPES.tomato;
      c.lineWidth = 6;
      c.strokeRect(3, 3, w - 6, h - 6);
    } else if (s.nb > 1) say(c, `${s.nb} balls`, w / 2, 86, 14, K);
    banner(c, w, Y(0.75) * 2, this.bannerText, (t - this.bannerAt) / 1.4, K, 28);
    void dt;
  }
}

export const edgePinball: GameDef = {
  id: 'pinball',
  name: 'Edge Pinball',
  min: 2,
  max: 4,
  kind: 'Table versus',
  blurb: 'Phones side by side make one table. Guard your drain, flip balls into theirs.',
  how: ['Lay the phones in a row. Tap left or right half to flip', 'Let a ball through and you lose a life. Flip one into a rival\'s drain for a knock', 'More balls join as it goes. Last 20 s: drains cost 2'],
  accent: '#00F5D4',
  table: true,
  host: () => new PinballHost(),
  view: () => new PinballView(),
};
