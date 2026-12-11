// Edge Pinball (table mode): phones side by side make one wide pinball table. Your phone holds your
// two flippers and your drain. Balls roll from screen to screen; let one through your flippers and
// you lose a life. Bumpers fire them across onto your rivals. Last phone standing wins.

import { TAU, bg, clamp, glow, hash, rgba, rr, shade, text, vignette, type C2D } from '../render/draw.ts';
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

  /** The table's printed art, drawn once per screen size: a deep field, a big star target and lane arrows. */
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
    const Y = (y: number) => this.oy + y * this.sy, cx = w / 2;
    bg(c, w, h, '#16305c', '#0b1634', '#04060f');
    // soft light pools under the bumpers and over the drain
    for (const [bx, by] of BUMPERS) glow(c, bx * w, Y(by), w * 0.32, '#00F5D4', 0.12);
    glow(c, cx, Y(PIV_Y), w * 0.5, col, 0.18);
    // printed star target in the middle of the table
    c.save();
    c.translate(cx, Y(0.78));
    for (let r = 4; r >= 1; r--) {
      c.beginPath();
      c.arc(0, 0, r * w * 0.09, 0, TAU);
      c.strokeStyle = `rgba(155,93,229,${0.05 + r * 0.025})`;
      c.lineWidth = r === 4 ? 3 : 1.5;
      c.stroke();
    }
    c.rotate(-Math.PI / 2);
    c.beginPath();
    for (let k = 0; k < 10; k++) {
      const rad = (k % 2 ? 0.07 : 0.17) * w, a = (k / 10) * TAU;
      c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
    }
    c.closePath();
    c.fillStyle = 'rgba(155,93,229,.16)';
    c.fill();
    c.restore();
    // fine dust
    for (let k = 0; k < 90; k++) {
      const x = hash(k * 3 + 1) * w, y = this.oy + hash(k * 7 + 2) * (h - this.oy);
      c.fillStyle = `rgba(200,230,255,${0.05 + hash(k) * 0.2})`;
      c.fillRect(x, y, 1.2, 1.2);
    }
    // perspective lines down to the drain
    c.strokeStyle = 'rgba(76,201,240,.07)';
    c.lineWidth = 1;
    for (let k = -6; k <= 6; k++) {
      c.beginPath();
      c.moveTo(cx + k * w * 0.16, this.oy);
      c.lineTo(cx + k * w * 0.05, h);
      c.stroke();
    }
    for (let k = 1; k < 9; k++) {
      const y = this.oy + (h - this.oy) * Math.pow(k / 9, 1.3);
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(w, y);
      c.stroke();
    }
    // inlane arrows above the flippers, printed in my colour
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const x = cx + side * w * 0.32, y = Y(GUIDE_Y - 0.28 + k * 0.08);
        c.beginPath();
        c.moveTo(x - 10, y - 5);
        c.lineTo(x, y + 4);
        c.lineTo(x + 10, y - 5);
        c.strokeStyle = rgba(col, 0.25 + k * 0.12);
        c.lineWidth = 3;
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.stroke();
      }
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
        ctx.fx.burst(bx * this.sx, this.oy + by * this.sy, '#00F5D4', 10, 200);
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
      ctx.fx.flash('#00F5D4', 0.2);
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
    const art = this.paint(w, h, me.color);
    if (art) c.drawImage(art as unknown as CanvasImageSource, 0, 0, w, h);
    else bg(c, w, h, '#16305c', '#0b1634', '#04060f');
    // big seat number printed under the glass
    text(c, `P${seat + 1}`, w / 2, Y(1.36), Math.min(90, w * 0.22), rgba(me.color, 0.16), { weight: 700 });
    // chase lamps: an arc over the bumpers, and arrows pointing to the neighbours' phones
    const lampHot = t - this.lampAt < 0.6;
    for (let k = 0; k < 9; k++) {
      const a = Math.PI + (k / 8) * Math.PI, x = w / 2 + Math.cos(a) * w * 0.36, y = Y(0.62) + Math.sin(a) * w * 0.3;
      const on = lampHot ? (Math.floor(t * 14) + k) % 2 === 0 : Math.floor(t * 6) % 9 === k || Math.floor(t * 6 + 4) % 9 === k;
      if (on) glow(c, x, y, 13, '#FFD23F', 0.6);
      c.fillStyle = on ? '#FFE680' : 'rgba(255,210,63,.18)';
      c.beginPath();
      c.arc(x, y, 3.5, 0, TAU);
      c.fill();
    }
    for (const side of [-1, 1] as const) {
      if ((side < 0 && seat === 0) || (side > 0 && seat === n - 1)) continue;
      for (let k = 0; k < 3; k++) {
        const on = Math.floor(t * 5) % 3 === k, x = side < 0 ? 16 + k * 10 : w - 16 - k * 10, y = Y(0.3);
        c.beginPath();
        c.moveTo(x + side * -4, y - 7);
        c.lineTo(x + side * 4, y);
        c.lineTo(x + side * -4, y + 7);
        c.strokeStyle = on ? '#fff' : 'rgba(255,255,255,.22)';
        c.lineWidth = 2.5;
        c.lineCap = 'round';
        c.stroke();
      }
    }
    if (!s) return;
    const alive = s.lives[seat] > 0;
    // my drain glows in my colour
    const dg = c.createLinearGradient(0, Y(PIV_Y), 0, h);
    dg.addColorStop(0, rgba(me.color, 0));
    dg.addColorStop(1, rgba(me.color, alive ? 0.45 : 0.1));
    c.fillStyle = dg;
    c.fillRect(X(seat + 0.2), Y(PIV_Y), this.sx * 0.6, h - Y(PIV_Y));
    // rails
    const rail = (ax: number, ay: number, bx: number, by: number, col = '#4CC9F0') => {
      c.save();
      c.shadowColor = col;
      c.shadowBlur = 12;
      c.strokeStyle = col;
      c.lineWidth = 5;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(X(ax), Y(ay));
      c.lineTo(X(bx), Y(by));
      c.stroke();
      c.restore();
    };
    rail(seat, GUIDE_Y, seat + 0.2, PIV_Y);
    rail(seat + 1, GUIDE_Y, seat + 0.8, PIV_Y);
    if (seat === 0) rail(0, 0, 0, GUIDE_Y, '#9B5DE5');
    if (seat === n - 1) rail(n, 0, n, GUIDE_Y, '#9B5DE5');
    rail(seat, 0, seat + 1, 0, '#9B5DE5');
    if (!alive) rail(seat + 0.2, PIV_Y, seat + 0.8, PIV_Y, '#888');
    // bumpers: metal base, coloured skirt, a cap with a star, a ring of light that spins faster when hit
    BUMPERS.forEach(([bx, by, r], k) => {
      const since = t - (this.bumpFlash.get(k) ?? -9), lit = s.hit[seat * BUMPERS.length + k] || since < 0.15;
      const x = X(seat + bx), y = Y(by), R = r * this.sx * (lit ? 1.08 : 1);
      glow(c, x, y, R * (lit ? 3.2 : 2.2), '#00F5D4', lit ? 0.95 : 0.4);
      if (since < 0.5) {
        c.beginPath();
        c.arc(x, y, R * (1.1 + since * 3), 0, TAU);
        c.strokeStyle = `rgba(0,245,212,${0.7 * (1 - since / 0.5)})`;
        c.lineWidth = 4;
        c.stroke();
      }
      c.fillStyle = 'rgba(0,0,0,.4)';
      c.beginPath();
      c.ellipse(x + 3, y + R * 0.35, R * 1.12, R * 0.95, 0, 0, TAU);
      c.fill();
      const base = c.createLinearGradient(x, y - R * 1.15, x, y + R * 1.15);
      base.addColorStop(0, '#e9f1ff');
      base.addColorStop(0.5, '#7d8aa3');
      base.addColorStop(1, '#2b3446');
      c.fillStyle = base;
      c.beginPath();
      c.arc(x, y, R * 1.15, 0, TAU);
      c.fill();
      const sk = c.createRadialGradient(x - R * 0.3, y - R * 0.35, 1, x, y, R);
      sk.addColorStop(0, lit ? '#ffffff' : '#8ffbea');
      sk.addColorStop(0.55, lit ? '#7ff8e7' : '#14c9b4');
      sk.addColorStop(1, '#06665c');
      c.fillStyle = sk;
      c.beginPath();
      c.arc(x, y, R, 0, TAU);
      c.fill();
      // spinning lights on the rim
      const spin = t * (lit ? 9 : 1.6) + k;
      for (let j = 0; j < 8; j++) {
        const a = spin + (j / 8) * TAU;
        c.fillStyle = j % 2 ? 'rgba(255,255,255,.35)' : '#fff';
        c.beginPath();
        c.arc(x + Math.cos(a) * R * 0.82, y + Math.sin(a) * R * 0.82, R * 0.07, 0, TAU);
        c.fill();
      }
      // star cap
      c.save();
      c.translate(x, y);
      c.rotate(-Math.PI / 2);
      c.beginPath();
      for (let j = 0; j < 10; j++) {
        const rad = (j % 2 ? 0.22 : 0.48) * R, a = (j / 10) * TAU;
        c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      c.closePath();
      c.fillStyle = lit ? '#FFD23F' : 'rgba(255,255,255,.92)';
      c.fill();
      c.restore();
      c.fillStyle = 'rgba(255,255,255,.55)';
      c.beginPath();
      c.ellipse(x - R * 0.35, y - R * 0.45, R * 0.28, R * 0.14, -0.5, 0, TAU);
      c.fill();
    });
    // flippers (mine, plus a peek at the neighbours' edges isn't needed: they're off screen)
    if (alive)
      for (const side of [0, 1] as const) {
        const a = s.fl[seat * 2 + side], [ax, ay, ex, ey] = flipperEnds(seat, side, a);
        const x0 = X(ax), y0 = Y(ay), x1 = X(ex), y1 = Y(ey), thick = FTHICK * 2 * this.sx;
        c.save();
        c.lineCap = 'round';
        c.strokeStyle = 'rgba(0,0,0,.45)';
        c.lineWidth = thick;
        c.beginPath();
        c.moveTo(x0 + 3, y0 + 5);
        c.lineTo(x1 + 3, y1 + 5);
        c.stroke();
        c.shadowColor = me.color;
        c.shadowBlur = this.L.size || this.R.size ? 26 : 14;
        c.strokeStyle = me.color;
        c.beginPath();
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
        c.stroke();
        c.shadowBlur = 0;
        c.strokeStyle = 'rgba(255,255,255,.45)';
        c.lineWidth = thick * 0.28;
        c.beginPath();
        c.moveTo(x0, y0 - thick * 0.22);
        c.lineTo(x1, y1 - thick * 0.22);
        c.stroke();
        c.restore();
        const cap = c.createRadialGradient(x0 - 3, y0 - 3, 1, x0, y0, FTHICK * this.sx * 0.75);
        cap.addColorStop(0, '#ffffff');
        cap.addColorStop(1, shade(me.color, 0.45));
        c.fillStyle = cap;
        c.beginPath();
        c.arc(x0, y0, FTHICK * this.sx * 0.75, 0, TAU);
        c.fill();
      }
    // balls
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
        if (tr.length > 10) tr.shift();
        this.trails.set(b.id, tr);
        tr.forEach((p, k) => {
          const a = (k + 1) / tr.length;
          c.fillStyle = `rgba(160,235,255,${0.28 * a})`;
          c.beginPath();
          c.arc(X(p.x), Y(p.y), R * (0.35 + 0.6 * a), 0, TAU);
          c.fill();
        });
        glow(c, x, y, R * 3, '#ffffff', 0.35);
        const g = c.createRadialGradient(x - R * 0.35, y - R * 0.4, 1, x, y, R);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.5, '#cfd8e6');
        g.addColorStop(1, '#5d6b82');
        c.fillStyle = g;
        c.beginPath();
        c.arc(x, y, R, 0, TAU);
        c.fill();
      }
      // balls about to arrive from a neighbour
      for (const b of balls) {
        const off = b.x < seat ? seat - b.x : b.x > seat + 1 ? b.x - seat - 1 : 0;
        if (off > 0 && off < 0.6) glow(c, b.x < seat ? 0 : w, Y(b.y), 40 * (1 - off / 0.6), '#ffffff', 0.5);
      }
    }
    // HUD: everyone's lives
    timeBar(c, w, (s.ends - now) / (s.sd > 1 ? 25000 : ROUND_MS), s.sd ? '#FF4D6D' : '#4CC9F0');
    ctx.players.forEach((p, i) => {
      const cw = w / n, x = cw * i + cw / 2, pl = playerById(ctx, p.id), mine = i === seat;
      if (mine) {
        rr(c, x - cw / 2 + 3, 10, cw - 6, 46, 12);
        c.fillStyle = rgba(pl.color, 0.2);
        c.fill();
      }
      text(c, pl.name, x, 24, 12, s.lives[i] > 0 ? '#fff' : 'rgba(255,255,255,.35)', { weight: mine ? 700 : 500, max: cw - 8 });
      for (let k = 0; k < LIVES; k++) {
        c.fillStyle = k < s.lives[i] ? pl.color : 'rgba(255,255,255,.12)';
        c.beginPath();
        c.arc(x + (k - (LIVES - 1) / 2) * 11, 44, 4, 0, TAU);
        c.fill();
      }
      if (s.ko?.[i]) text(c, `${s.ko[i]} knock${s.ko[i] > 1 ? 's' : ''}`, x, 64, 10, 'rgba(255,255,255,.6)', { max: cw - 6 });
    });
    if (s.sd && !s.over) {
      const p = 0.5 + 0.5 * Math.sin(t * 8);
      text(c, s.sd > 1 ? 'OVERTIME' : 'SUDDEN DEATH', w / 2, 86, 15, rgba('#FF4D6D', 0.6 + 0.4 * p), { weight: 700, shadow: true });
      c.strokeStyle = rgba('#FF4D6D', 0.25 + 0.25 * p);
      c.lineWidth = 4;
      c.strokeRect(2, 2, w - 4, h - 4);
    } else if (s.nb > 1) text(c, `${s.nb} balls`, w / 2, 86, 12, 'rgba(255,255,255,.45)', { weight: 600 });
    if (alive) {
      c.fillStyle = this.L.size ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,0)';
      c.fillRect(0, Y(PIV_Y) - 40, w / 2, h);
      c.fillStyle = this.R.size ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,0)';
      c.fillRect(w / 2, Y(PIV_Y) - 40, w / 2, h);
      text(c, 'tap left', w * 0.25, h - 16, 11, 'rgba(255,255,255,.35)');
      text(c, 'tap right', w * 0.75, h - 16, 11, 'rgba(255,255,255,.35)');
    } else text(c, 'Knocked out: watch the others', w / 2, Y(1.2), 16, '#fff', { weight: 600, shadow: true });
    vignette(c, w, h, 0.35);
    banner(c, w, Y(0.75) * 2, this.bannerText, (t - this.bannerAt) / 1.4, '#fff', 28);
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
