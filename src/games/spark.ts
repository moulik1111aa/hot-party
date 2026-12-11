// Spark Chain (table mode): lay the phones edge to edge in seat order. A spark lands on your phone;
// grab it and flick it through the moving gate onto the next phone before its fuse runs out. It runs
// to the end of the row and back. Every pass scores for the whole table; three fizzles and it's over.

import { TAU, bg, clamp, glow, hash, mix, rgba, rr, text, vignette, type C2D } from '../render/draw.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { DELAY, Interp, banner, playerById, pointer, timeBar } from './kit.ts';

const ROUND_MS = 80000, FEVER_MS = 20000, RESPAWN_MS = 1400, FIZZLE = 3, STAR = 4;
const fuseFor = (level: number, fever = false) => Math.max(2400, 4200 - level * 250) * (fever ? 0.75 : 1);
const gapFor = (level: number) => Math.max(0.09, 0.17 - level * 0.012);
const gateSpeed = (level: number) => 1.2 + level * 0.22;
/** Where the gap in phone p's gate is centred, at host time now (ms). Same on every screen. */
export function gateY(p: number, level: number, now: number): number {
  return 0.5 + 0.3 * Math.sin((now / 1000) * gateSpeed(level) + p * 1.7);
}
export const gateX = (dir: number) => (dir > 0 ? 0.86 : 0.14);

type Mode = 'drift' | 'held' | 'fly' | 'dead' | 'over';
interface Snap { mode: Mode; ends: number; p: number; x: number; y: number; dir: number; fuse: number; sc: number[]; chain: number; passes: number; level: number; star: number[]; fv: number }
/** Points for a clean pass: 1, +2 for quick hands, +1 per 5 in the chain (up to +3), doubled in the fever. */
export const passPoints = (fuseLeft: number, chain: number, fever: boolean) => (1 + Math.round(clamp(fuseLeft, 0, 1) * 2) + Math.min(3, Math.floor(chain / 5))) * (fever ? 2 : 1);

class SparkHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private n = 0;
  private mode: Mode = 'drift';
  private p = 0;
  private x = 0.3;
  private y = 0.5;
  private vx = 0;
  private vy = 0;
  private dir = 1;
  private fuseEnd = 0;
  private sc: number[] = [];
  private chain = 0;
  private bestChain = 0;
  private flingFuse = 0;
  private star: { p: number; x: number; y: number; until: number } | null = null;
  private starNext = 0;
  private fever = false;
  private r: () => number = Math.random;
  private passes = 0;
  private level = 0;
  private respawnAt = 0;
  private gateChecked = false;
  private ends = 0;
  private finished = false;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.n = players.length;
    this.sc = players.map(() => 0);
    this.r = rng(seed ^ 0x5a5a);
    this.ends = api.now() + ROUND_MS;
    this.starNext = api.now() + 9000;
    this.arrive(0, 0.3, 0.5, 0, 0, api.now() + 1500);
  }

  private arrive(p: number, x: number, y: number, vx: number, vy: number, fuseFrom: number): void {
    this.p = p;
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
    this.mode = 'drift';
    this.dir = p === this.n - 1 ? -1 : p === 0 ? 1 : this.dir;
    this.fuseEnd = fuseFrom + fuseFor(this.level, this.fever);
    this.gateChecked = false;
  }

  private fizzle(now: number, why: string): void {
    // whoever let it fizzle pays, and the whole table's chain breaks
    const lost = Math.min(this.sc[this.p], FIZZLE * (this.fever ? 2 : 1));
    this.sc[this.p] -= lost;
    this.api.emit({ e: 'fizzle', p: this.p, x: this.x, y: this.y, why, lost, chain: this.chain });
    this.chain = 0;
    this.mode = 'dead';
    this.respawnAt = now + RESPAWN_MS;
  }

  input(pid: number, d: unknown): void {
    const seat = this.players.indexOf(pid), m = d as { hold?: [number, number]; fling?: [number, number, number, number] };
    if (seat !== this.p || !m || (this.mode !== 'drift' && this.mode !== 'held')) return;
    const ok = (v: unknown) => typeof v === 'number' && isFinite(v);
    if (Array.isArray(m.hold) && m.hold.every(ok)) {
      this.mode = 'held';
      this.x = clamp(m.hold[0], 0.04, 0.96);
      this.y = clamp(m.hold[1], 0.04, 0.96);
      this.vx = this.vy = 0;
    } else if (Array.isArray(m.fling) && m.fling.every(ok)) {
      const [x, y, vx, vy] = m.fling;
      this.x = clamp(x, 0.04, 0.96);
      this.y = clamp(y, 0.04, 0.96);
      // the spark only travels onward along the row, at a lively speed
      this.vx = this.dir * clamp(Math.abs(vx), 0.8, 3.2);
      this.vy = clamp(vy, -3, 3);
      this.mode = 'fly';
      this.flingFuse = (this.fuseEnd - this.api.now()) / fuseFor(this.level, this.fever);
      this.gateChecked = (this.dir > 0 ? this.x > gateX(1) : this.x < gateX(-1));
      if (this.gateChecked) {
        // released past the gate: that's cheating the gate, so it fizzles
        this.fizzle(this.api.now(), 'gate');
        return;
      }
      this.api.emit({ e: 'fling', p: this.p });
    }
  }

  tick(dt: number, now: number): void {
    if (this.finished) return;
    if (this.mode === 'over') {
      if (now >= this.ends) this.finished = true;
      return;
    }
    if (now >= this.ends) {
      this.mode = 'over';
      this.ends = now + 2500;
      this.api.emit({ e: 'time' });
      return;
    }
    if (!this.fever && now >= this.ends - FEVER_MS) {
      this.fever = true;
      this.api.emit({ e: 'fever' });
    }
    // a bonus star now and then, on some phone along the row: fly through it for extra points
    if (this.star && now >= this.star.until) {
      this.star = null;
      this.starNext = now + 4000;
    }
    if (!this.star && now >= this.starNext) {
      this.star = { p: Math.floor(this.r() * this.n), x: 0.35 + this.r() * 0.3, y: 0.22 + this.r() * 0.56, until: now + 14000 };
      this.api.emit({ e: 'starOn', p: this.star.p });
    }
    if (this.mode === 'dead') {
      if (now >= this.respawnAt) this.arrive(this.p, 0.5, 0.5, 0, 0, now);
      return;
    }
    if (this.mode === 'drift' || this.mode === 'held') {
      if (this.mode === 'drift') {
        const drag = Math.exp(-3.2 * dt);
        this.vx *= drag;
        this.vy *= drag;
        this.x = clamp(this.x + this.vx * dt, 0.05, 0.95);
        this.y += this.vy * dt;
        if (this.y < 0.04 || this.y > 0.96) {
          this.vy = -this.vy;
          this.y = clamp(this.y, 0.04, 0.96);
        }
      }
      if (now >= this.fuseEnd) this.fizzle(now, 'fuse');
      return;
    }
    // flying
    const steps = 3;
    for (let i = 0; i < steps; i++) {
      const h = dt / steps, bx = this.x;
      this.x += this.vx * h;
      this.y += this.vy * h;
      if (this.y < 0.04 || this.y > 0.96) {
        this.vy = -this.vy * 0.9;
        this.y = clamp(this.y, 0.04, 0.96);
        this.api.emit({ e: 'wall', p: this.p });
      }
      const gx = gateX(this.dir);
      if (!this.gateChecked && (bx - gx) * (this.x - gx) <= 0) {
        this.gateChecked = true;
        const gy = gateY(this.p, this.level, now);
        if (Math.abs(this.y - gy) > gapFor(this.level)) {
          this.x = gx;
          this.fizzle(now, 'gate');
          return;
        }
        this.api.emit({ e: 'gate', p: this.p });
      }
      const st = this.star;
      if (st && st.p === this.p && Math.hypot(this.x - st.x, (this.y - st.y) * 2) < 0.11) {
        const pts = STAR * (this.fever ? 2 : 1);
        this.sc[this.p] += pts;
        this.api.emit({ e: 'star', p: this.p, x: st.x, y: st.y, pts });
        this.star = null;
        this.starNext = now + 6000 + this.r() * 4000;
      }
      if (this.x > 1 || this.x < 0) {
        // the end phones see the spark half as often as the middle ones, so their passes count double
        const end = this.p === 0 || this.p === this.n - 1, to = this.p + this.dir, pts = passPoints(this.flingFuse, this.chain, this.fever) * (end ? 2 : 1);
        this.passes++;
        this.chain++;
        this.bestChain = Math.max(this.bestChain, this.chain);
        this.sc[this.p] += pts;
        if (this.passes % 3 === 0) this.level++;
        this.api.emit({ e: 'pass', from: this.p, to, passes: this.passes, level: this.level, pts, chain: this.chain, y: this.y });
        this.arrive(to, this.x > 1 ? this.x - 1 : this.x + 1, this.y, this.vx, this.vy, now);
        this.dir = this.vx > 0 ? 1 : -1;
        if (to === this.n - 1) this.dir = -1;
        if (to === 0) this.dir = 1;
        return;
      }
    }
  }

  snapshot(): Snap {
    const now = this.api.now();
    const st = this.star;
    return { mode: this.mode, ends: this.ends, p: this.p, x: Math.round(this.x * 1000) / 1000, y: Math.round(this.y * 1000) / 1000, dir: this.dir, fuse: this.mode === 'drift' || this.mode === 'held' ? Math.max(0, this.fuseEnd - now) / fuseFor(this.level, this.fever) : 0, sc: this.sc, chain: this.chain, passes: this.passes, level: this.level, star: st ? [st.p, Math.round(st.x * 1000) / 1000, Math.round(st.y * 1000) / 1000] : [], fv: this.fever ? 1 : 0 };
  }

  done() {
    if (!this.finished) return null;
    const ranks = rankByScore(new Map(this.players.map((id, i) => [id, this.sc[i]])));
    const top = ranks.filter((r) => r.place === 1).map((r) => this.api.name(r.id));
    const who = top.length > 1 ? `${top.join(' and ')} tied` : `${top[0]} led`;
    return { ranks, line: `${who} with ${Math.max(...this.sc)} pts. Best chain: ${this.bestChain}` };
  }
}

class SparkView implements View {
  private ctx!: ViewCtx;
  private interp = new Interp<Snap>();
  s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private w = 360;
  private h = 720;
  private holding = false;
  private hx = 0;
  private hy = 0;
  private hist: { x: number; y: number; t: number }[] = [];
  private lastHold = 0;
  private bannerText = '';
  private bannerAt = -9;
  private trail: { x: number; y: number; a: number }[] = [];
  private flashEdge = 0;
  private pops: { x: number; y: number; txt: string; col: string; at: number }[] = [];

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.bannerText = `You are phone ${ctx.seat + 1}`;
    this.bannerAt = 0;
    this.off = pointer(canvas, {
      down: (x, y) => {
        const s = this.s;
        if (!s || s.p !== ctx.seat || (s.mode !== 'drift' && s.mode !== 'held')) return;
        const sp = this.sparkPos();
        if (!sp || Math.hypot(sp.x - x, sp.y - y) > 70) return;
        this.holding = true;
        this.hx = x;
        this.hy = y;
        this.hist = [{ x, y, t: performance.now() }];
        ctx.send({ hold: [x / this.w, y / this.h] });
        ctx.sound.tap();
        ctx.sound.buzz(15);
      },
      move: (x, y) => {
        if (!this.holding) return;
        this.hx = x;
        this.hy = y;
        const now = performance.now();
        this.hist.push({ x, y, t: now });
        while (this.hist.length > 2 && now - this.hist[0].t > 90) this.hist.shift();
        if (now - this.lastHold > 50) {
          this.lastHold = now;
          ctx.send({ hold: [x / this.w, y / this.h] });
        }
      },
      up: (x, y) => {
        if (!this.holding) return;
        this.holding = false;
        const now = performance.now(), a = this.hist[0], span = Math.max(16, now - a.t) / 1000;
        const vx = (x - a.x) / this.w / span, vy = (y - a.y) / this.h / span;
        ctx.send({ fling: [x / this.w, y / this.h, vx, vy] });
        ctx.sound.whoosh();
        ctx.sound.buzz(25);
      },
    });
  }
  unmount(): void {
    this.off();
  }

  private sparkPos(): { x: number; y: number } | null {
    const s = this.s, now = this.ctx.clock();
    if (!s || s.p !== this.ctx.seat || s.mode === 'dead' || s.mode === 'over') return null;
    if (this.holding) return { x: this.hx, y: this.hy };
    const it = this.interp.at(now - DELAY);
    if (!it || it.b.p !== this.ctx.seat) return { x: s.x * this.w, y: s.y * this.h };
    const k = it.a.p === it.b.p ? clamp(it.k, 0, 1.4) : 1;
    return { x: mix(it.a.x, it.b.x, k) * this.w, y: mix(it.a.y, it.b.y, k) * this.h };
  }

  snap(d: unknown, at: number): void {
    const s = d as Snap;
    if (this.s && this.s.p !== s.p) {
      this.interp.clear();
      if (s.p === this.ctx.seat) this.flashEdge = this.t;
    }
    this.interp.push(s, at);
    if (s.mode !== 'drift' && s.mode !== 'held') this.holding = false;
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; p: number; to: number; from: number; passes: number; level: number; x: number; y: number; why: string; pts: number; chain: number; lost: number };
    const { ctx } = this, mine = (p: number) => p === ctx.seat, name = (p: number) => playerById(ctx, ctx.players[p].id).name;
    if (e.e === 'pass') {
      if (mine(e.to)) {
        ctx.sound.pop();
        ctx.sound.buzz(30);
        ctx.fx.burst(e.to > e.from ? 4 : this.w - 4, (this.s?.y ?? 0.5) * this.h, '#FFD23F', 24, 260);
      }
      if (mine(e.from)) {
        ctx.sound.coin();
        this.pops.push({ x: e.to > e.from ? this.w - 40 : 40, y: e.y * this.h, txt: `+${e.pts}`, col: '#FFD23F', at: this.t });
      }
      if (e.chain > 0 && e.chain % 10 === 0) {
        this.bannerText = `Chain of ${e.chain}! Passes worth more`;
        this.bannerAt = this.t;
        ctx.sound.win();
      } else if (e.passes % 3 === 0) {
        this.bannerText = `Level ${e.level + 1}: gates speed up`;
        this.bannerAt = this.t;
      }
    } else if (e.e === 'fizzle') {
      ctx.sound.lose();
      if (mine(e.p)) {
        ctx.fx.burst(e.x * this.w, e.y * this.h, '#FF6B6B', 40, 300);
        ctx.fx.shake(12);
        ctx.fx.flash('#FF4D6D', 0.3);
        ctx.sound.buzz(150);
        if (e.lost) this.pops.push({ x: e.x * this.w, y: e.y * this.h - 30, txt: `-${e.lost}`, col: '#FF4D6D', at: this.t });
      }
      const broke = e.chain >= 3 ? ` Chain of ${e.chain} broken` : '';
      this.bannerText = mine(e.p) ? (e.why === 'fuse' ? 'Fuse ran out!' : 'Hit the gate!') + broke : `${name(e.p)} fizzled!${broke}`;
      this.bannerAt = this.t;
    } else if (e.e === 'star') {
      if (mine(e.p)) {
        ctx.fx.burst(e.x * this.w, e.y * this.h, '#4CC9F0', 36, 320);
        ctx.sound.win();
        ctx.sound.buzz(60);
        this.pops.push({ x: e.x * this.w, y: e.y * this.h - 30, txt: `+${e.pts}`, col: '#4CC9F0', at: this.t });
      } else ctx.sound.coin();
      this.bannerText = mine(e.p) ? 'Star! Bonus points' : `${name(e.p)} grabbed the star`;
      this.bannerAt = this.t;
    } else if (e.e === 'starOn') {
      if (mine(e.p)) {
        this.bannerText = 'A star on your phone! Fly through it';
        this.bannerAt = this.t;
        ctx.sound.tick();
      }
    } else if (e.e === 'fever') {
      this.bannerText = 'Fever! Double points, short fuses';
      this.bannerAt = this.t;
      ctx.fx.flash('#F15BB5', 0.35);
      ctx.fx.shake(8);
      ctx.sound.win();
    } else if (e.e === 'gate' && mine(e.p)) {
      ctx.sound.tick();
      ctx.fx.ringAt(gateX(this.s?.dir ?? 1) * this.w, (this.s?.y ?? 0.5) * this.h, '#3DDC97', 60);
    } else if (e.e === 'wall' && mine(e.p)) ctx.sound.bounce();
    else if (e.e === 'time') {
      this.bannerText = 'Time!';
      this.bannerAt = this.t;
      ctx.sound.win();
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s, n = ctx.players.length, seat = ctx.seat, now = ctx.clock();
    bg(c, w, h, '#3b1d6e', '#1f0f45', '#0a0518');
    // a circuit board whose traces continue from phone to phone, with pads, chips and pulses running along them
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const traces: [number, number][][] = [];
    for (let i = 0; i < 11; i++) {
      const y = (hash(i * 7) * 0.9 + 0.05) * h, dy = (hash(i + seat * 13) - 0.5) * 90, bx = w * (0.25 + hash(i * 3 + seat) * 0.45);
      traces.push([[0, y], [bx, y], [bx + Math.abs(dy) * 0.8, y + dy], [w, y + dy]]);
    }
    for (const [wid, col] of [[7, 'rgba(155,93,229,.08)'], [2.5, 'rgba(170,110,240,.28)']] as const) {
      c.strokeStyle = col;
      c.lineWidth = wid;
      c.beginPath();
      for (const tr of traces) tr.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.stroke();
    }
    for (const tr of traces)
      for (const [x, y] of tr.slice(1, 3)) {
        c.fillStyle = 'rgba(190,140,255,.35)';
        c.beginPath();
        c.arc(x, y, 4.5, 0, TAU);
        c.fill();
        c.fillStyle = '#1a0b38';
        c.beginPath();
        c.arc(x, y, 1.8, 0, TAU);
        c.fill();
      }
    for (let i = 0; i < 3; i++) {
      const cw = 54 + hash(i + seat * 5) * 30, ch = 34 + hash(i * 9 + seat) * 16;
      const cx = w * (0.15 + 0.7 * hash(i * 31 + seat * 7)) - cw / 2, cy = h * (0.18 + 0.27 * i + 0.08 * hash(i + seat)) - ch / 2;
      c.strokeStyle = 'rgba(190,140,255,.25)';
      c.lineWidth = 2;
      c.beginPath();
      for (let k = 6; k < cw - 4; k += 9) (c.moveTo(cx + k, cy - 5), c.lineTo(cx + k, cy), c.moveTo(cx + k, cy + ch), c.lineTo(cx + k, cy + ch + 5));
      c.stroke();
      rr(c, cx, cy, cw, ch, 6);
      c.fillStyle = 'rgba(14,6,32,.75)';
      c.fill();
      c.strokeStyle = 'rgba(155,93,229,.35)';
      c.stroke();
      c.fillStyle = 'rgba(190,140,255,.3)';
      c.beginPath();
      c.arc(cx + 8, cy + 8, 2.5, 0, TAU);
      c.fill();
    }
    c.save();
    c.globalCompositeOperation = 'lighter';
    traces.forEach((tr, i) => {
      const len = tr.slice(1).reduce((a, p, k) => a + Math.hypot(p[0] - tr[k][0], p[1] - tr[k][1]), 0);
      let d = ((t * (60 + hash(i) * 60) + hash(i + 5) * len) % len), k = 0;
      while (k < tr.length - 2 && d > Math.hypot(tr[k + 1][0] - tr[k][0], tr[k + 1][1] - tr[k][1])) (d -= Math.hypot(tr[k + 1][0] - tr[k][0], tr[k + 1][1] - tr[k][1])), k++;
      const sl = Math.hypot(tr[k + 1][0] - tr[k][0], tr[k + 1][1] - tr[k][1]) || 1, f = Math.min(1, d / sl);
      glow(c, mix(tr[k][0], tr[k + 1][0], f), mix(tr[k][1], tr[k + 1][1], f), 9, '#4CC9F0', 0.55);
    });
    c.restore();
    text(c, String(seat + 1), w / 2, h / 2, 220, 'rgba(255,255,255,.05)', { weight: 700 });
    if (!s) return;
    // neighbours at the edges
    const left = seat > 0 ? playerById(ctx, ctx.players[seat - 1].id) : null, right = seat < n - 1 ? playerById(ctx, ctx.players[seat + 1].id) : null;
    if (left) text(c, `‹ ${left.name}`, 10, h - 24, 13, rgba(left.color, 0.9), { align: 'left', weight: 600 });
    else this.endWall(c, 0, h);
    if (right) text(c, `${right.name} ›`, w - 10, h - 24, 13, rgba(right.color, 0.9), { align: 'right', weight: 600 });
    else this.endWall(c, w - 6, h);
    // my gate, on the side the spark leaves from
    const dir = s.p === seat ? s.dir : seat === n - 1 ? -1 : seat === 0 ? 1 : s.dir;
    const gx = gateX(dir) * w, gy = gateY(seat, s.level, now) * h, gap = gapFor(s.level) * h;
    for (const [y0, y1] of [[0, gy - gap], [gy + gap, h]]) {
      const g = c.createLinearGradient(gx - 8, 0, gx + 8, 0);
      g.addColorStop(0, 'rgba(241,91,181,0)');
      g.addColorStop(0.5, '#F15BB5');
      g.addColorStop(1, 'rgba(241,91,181,0)');
      c.fillStyle = g;
      c.fillRect(gx - 8, y0, 16, y1 - y0);
    }
    glow(c, gx, gy - gap, 18, '#ffffff', 0.8);
    glow(c, gx, gy + gap, 18, '#ffffff', 0.8);
    // a hint arrow showing which way to send it
    c.fillStyle = 'rgba(255,255,255,.08)';
    const ax = w / 2 + dir * 40;
    c.beginPath();
    c.moveTo(ax + dir * 40, h * 0.5);
    c.lineTo(ax - dir * 10, h * 0.5 - 36);
    c.lineTo(ax - dir * 10, h * 0.5 + 36);
    c.fill();

    // fever tints the board
    if (s.fv) {
      c.fillStyle = `rgba(241,91,181,${0.08 + 0.05 * Math.sin(t * 6)})`;
      c.fillRect(0, 0, w, h);
    }
    // the bonus star, if it's on my phone
    if (s.star.length && s.star[0] === seat) {
      const sx = s.star[1] * w, sy = s.star[2] * h, R = 0.11 * w * 0.8, spin = t * 1.5;
      c.save();
      c.globalAlpha = s.p === seat ? 1 : 0.45;
      glow(c, sx, sy, R * 2.6, '#4CC9F0', 0.55 + 0.15 * Math.sin(t * 6));
      c.save();
      c.translate(sx, sy);
      c.rotate(spin);
      c.beginPath();
      for (let k = 0; k < 10; k++) {
        const rad = (k % 2 ? 0.42 : 1) * R, a = (k / 10) * TAU - Math.PI / 2;
        c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      c.closePath();
      c.fillStyle = '#4CC9F0';
      c.fill();
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      c.stroke();
      c.restore();
      text(c, `+${STAR * (s.fv ? 2 : 1)}`, sx, sy + R + 16, 13, '#bdf0ff', { weight: 700, shadow: true });
      c.restore();
    }
    // the spark
    const sp = this.sparkPos();
    if (sp) {
      this.trail.push({ x: sp.x, y: sp.y, a: 1 });
      if (this.trail.length > 16) this.trail.shift();
    } else this.trail = [];
    c.save();
    c.globalCompositeOperation = 'lighter';
    this.trail.forEach((p, i) => glow(c, p.x, p.y, 8 + i * 1.6, '#FFB703', (i / this.trail.length) * 0.5));
    c.restore();
    if (sp) {
      const flick = 1 + Math.sin(t * 40) * 0.08;
      glow(c, sp.x, sp.y, 70 * flick, '#FFD23F', 0.9);
      c.fillStyle = '#fff';
      c.beginPath();
      c.arc(sp.x, sp.y, 9 * flick, 0, TAU);
      c.fill();
      for (let i = 0; i < 6; i++) {
        const a = t * 9 + i * 1.3 + hash(i) * 6, r = 14 + ((t * 60 + i * 13) % 20);
        c.strokeStyle = 'rgba(255,230,140,.8)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(sp.x + Math.cos(a) * 10, sp.y + Math.sin(a) * 10);
        c.lineTo(sp.x + Math.cos(a) * r, sp.y + Math.sin(a) * r);
        c.stroke();
      }
      if (s.mode === 'drift' || s.mode === 'held') {
        c.strokeStyle = s.fuse < 0.35 ? '#FF4D6D' : '#fff';
        c.lineWidth = 4;
        c.beginPath();
        c.arc(sp.x, sp.y, 30, -Math.PI / 2, -Math.PI / 2 + TAU * s.fuse);
        c.stroke();
        if (s.fuse < 0.35 && Math.sin(t * 30) > 0) ctx.sound.tick();
        if (!this.holding) text(c, 'Grab and flick!', clamp(sp.x, 70, w - 70), sp.y + 52, 14, '#fff', { weight: 700, shadow: true });
      }
    } else if (s.mode !== 'over' && s.mode !== 'dead') {
      // the spark is elsewhere: show which way it is and how far
      const d = s.p - seat;
      // the chain of phones, with the spark racing along the wire between them
      const n = ctx.players.length, gap = Math.min(70, (w - 40) / n), pw = gap * 0.56, ph = pw * 1.7, cy = h * 0.5, x0 = w / 2 - (gap * (n - 1)) / 2;
      c.save();
      c.strokeStyle = 'rgba(155,93,229,.5)';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(x0, cy);
      c.lineTo(x0 + gap * (n - 1), cy);
      c.stroke();
      c.setLineDash([6, 10]);
      c.lineDashOffset = -t * 60 * s.dir;
      c.strokeStyle = 'rgba(255,210,63,.8)';
      c.stroke();
      c.restore();
      for (let i = 0; i < n; i++) {
        const x = x0 + gap * i, here = i === s.p, mine = i === seat, pl = playerById(ctx, ctx.players[i].id);
        if (here) glow(c, x, cy, ph * 1.1, '#FFD23F', 0.6 + Math.sin(t * 8) * 0.15);
        rr(c, x - pw / 2, cy - ph / 2, pw, ph, pw * 0.22);
        c.fillStyle = here ? '#3a2470' : '#1c1240';
        c.fill();
        c.strokeStyle = mine ? '#fff' : here ? '#FFD23F' : rgba(pl.color, 0.7);
        c.lineWidth = mine ? 3 : 2;
        c.stroke();
        rr(c, x - pw / 2 + 4, cy - ph / 2 + 6, pw - 8, ph - 14, pw * 0.12);
        c.fillStyle = here ? 'rgba(255,210,63,.18)' : rgba(pl.color, 0.12);
        c.fill();
        if (here) {
          const bx = x + Math.sin(t * 7) * pw * 0.12, by = cy + Math.cos(t * 5) * ph * 0.12;
          glow(c, bx, by, 16, '#fff', 0.9);
          c.fillStyle = '#fff';
          c.beginPath();
          c.arc(bx, by, 5, 0, TAU);
          c.fill();
        }
        text(c, mine ? 'You' : pl.name.slice(0, 6), x, cy + ph / 2 + 14, 11, mine ? '#fff' : 'rgba(255,255,255,.6)', { weight: mine ? 700 : 500, max: gap - 2 });
      }
      text(c, d === 0 ? '' : `${Math.abs(d) === 1 ? 'Next door' : `${Math.abs(d)} phones away`} ${d > 0 ? '›' : '‹'}`, w / 2, 120, 15, 'rgba(255,255,255,.6)', { weight: 600 });
      const coming = (d === -1 && s.dir > 0) || (d === 1 && s.dir < 0);
      if (coming) {
        const ex = d < 0 ? 0 : w;
        glow(c, ex, s.y * h, 60 + Math.sin(t * 10) * 8, '#FFD23F', 0.5);
        text(c, 'Get ready!', w / 2, 150, 20, '#FFD23F', { weight: 700, shadow: true });
      }
    }
    const fe = clamp(1 - (t - this.flashEdge) / 0.4, 0, 1);
    if (fe > 0) glow(c, s.dir > 0 ? 0 : w, s.y * h, 160 * fe, '#FFD23F', fe);
    // HUD
    timeBar(c, w, (s.ends - now) / ROUND_MS, '#FFD23F');
    const mySc = s.sc[seat] ?? 0, place = 1 + s.sc.filter((v) => v > mySc).length;
    text(c, `${mySc}`, w / 2, 52, 40, '#fff', { weight: 700, shadow: true });
    text(c, `your points · ${place === 1 ? 'leading' : `#${place}`}${seat === 0 || seat === n - 1 ? ' · end phone: passes x2' : ''}`, w / 2, 80, 12, 'rgba(255,255,255,.6)');
    const chainCol = s.chain >= 10 ? '#F15BB5' : s.chain >= 5 ? '#FFD23F' : '#fff';
    text(c, `chain ${s.chain}`, 14, 30, 14, chainCol, { align: 'left', weight: 700 });
    text(c, s.fv ? 'FEVER x2' : `Level ${s.level + 1}`, w - 14, 30, 12, s.fv ? '#F15BB5' : 'rgba(255,255,255,.6)', { align: 'right', weight: s.fv ? 700 : 400 });
    // floating +points
    this.pops = this.pops.filter((p) => t - p.at < 1.1);
    for (const p of this.pops) {
      const k = (t - p.at) / 1.1;
      text(c, p.txt, clamp(p.x, 30, w - 30), p.y - k * 50, 26, rgba(p.col, 1 - k), { weight: 700, shadow: true });
    }
    if (s.mode === 'over') text(c, 'Time!', w / 2, h * 0.42, 34, '#fff', { weight: 700, shadow: true });
    vignette(c, w, h, 0.35);
    banner(c, w, h * 0.62, this.bannerText, (t - this.bannerAt) / 1.6, '#fff', 30);
    void dt;
  }

  private endWall(c: C2D, x: number, h: number): void {
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,.05)');
    g.addColorStop(0.5, 'rgba(255,255,255,.3)');
    g.addColorStop(1, 'rgba(255,255,255,.05)');
    c.fillStyle = g;
    c.fillRect(x, 0, 6, h);
  }
}

export const sparkChain: GameDef = {
  id: 'spark',
  name: 'Spark Chain',
  min: 3,
  max: 8,
  kind: 'Table relay',
  blurb: 'Phones edge to edge. Flick the spark through your gate. Quick hands score.',
  how: ['Lay the phones in a row. Grab the spark, flick it through your gate', 'Fast passes and long chains score more. Fizzle it and you lose 3', 'Fly through stars for bonus. Last 20 s: fever, double points'],
  accent: '#FFD23F',
  table: true,
  host: () => new SparkHost(),
  view: () => new SparkView(),
};
