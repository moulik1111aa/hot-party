// Puppet Swap: a hurdle race where nobody runs their own runner. You secretly steer someone else's,
// with a secret order to help them win or make them lose, and someone you don't know steers yours.
// After each race, guess who was steering you, and whether they were helping or sinking you.
// Scoring rewards both sides: catch your steerer (+3, +1 more for their order), or stay hidden (+2).
// The last race counts double, so nobody is out of it.

import { TAU, clamp, mix, rr, type C2D } from '../render/draw.ts';
import { PRINT, ROUND, circlePath, halftone, ink, paper } from '../render/theme.ts';
import { rng, type GameDef, type HostApi, type HostGame, type Rank, type View, type ViewCtx, tieLine } from './api.ts';
import { DELAY, Interp, banner, lerpById, playerById, pointer, timeBar } from './kit.ts';

export const LEN = 3400;
const BASE = 150, SPRINT = 235, AIR_MS = 560, TRIP_MS = 1100, RACE_MS = 40000, GUESS_MS = 12000, REVEAL_MS = 6000, ROUNDS = 3;

/** Hurdle positions along the track, the same in every lane and on every screen. */
export function hurdles(seed: number, round: number): number[] {
  const r = rng(seed * 7 + round * 131 + 3), out: number[] = [];
  for (let x = 260; x < LEN - 120; x += 150 + r() * 170) out.push(Math.round(x));
  return out;
}

interface Run { id: number; x: number; air: number; trip: number; run: number; fin: number; st: number }
type Phase = 'race' | 'guess' | 'reveal';
interface Snap { ph: Phase; round: number; rounds: number; ends: number; go: number; rs: Run[]; pup: number; order: 'help' | 'sink'; guessed: number; reveal?: { from: number; to: number; order: string; ok: boolean; caught: boolean }[]; myGuess?: number; myOrder?: 'help' | 'sink'; truth?: number; gain?: number; scores: Record<number, number> }

class PuppetHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private r!: () => number;
  private seed = 0;
  private round = 0;
  private ph: Phase = 'race';
  private ends = 0;
  private go = 0;
  private steers = new Map<number, number>(); // controller -> runner
  private orders = new Map<number, 'help' | 'sink'>();
  private runs = new Map<number, { x: number; airUntil: number; tripUntil: number; sprint: boolean; st: number; fin: number }>();
  private hs: number[] = [];
  private passed = new Map<number, number>();
  private guesses = new Map<number, number>();
  private gorders = new Map<number, 'help' | 'sink'>();
  private gain = new Map<number, number>();
  private tie = new Map<number, number>(); // tiebreak: catches, then orders carried out
  private scores = new Map<number, number>();
  private finishOrder: number[] = [];
  private reveal: Snap['reveal'] = [];
  private finished = false;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.seed = seed;
    this.r = rng(seed);
    for (const p of players) this.scores.set(p, 0);
    this.startRace(api.now());
  }

  private startRace(now: number): void {
    // a random cycle, so nobody steers themselves and nobody steers their own puppeteer in a 2-cycle
    const order = [...this.players];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(this.r() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    this.steers.clear();
    order.forEach((p, i) => this.steers.set(p, order[(i + 1) % order.length]));
    this.orders.clear();
    // half help, half sink, so a crash never proves who did it
    const roles = order.map((_, i) => (i % 2 ? 'help' : 'sink') as 'help' | 'sink').sort(() => this.r() - 0.5);
    order.forEach((p, i) => this.orders.set(p, roles[i]));
    for (const p of this.players) this.runs.set(p, { x: 0, airUntil: 0, tripUntil: 0, sprint: false, st: 100, fin: 0 });
    this.hs = hurdles(this.seed, this.round);
    this.passed.clear();
    this.guesses.clear();
    this.gorders.clear();
    this.finishOrder = [];
    this.ph = 'race';
    this.go = now + 2500;
    this.ends = this.go + RACE_MS;
  }

  input(pid: number, d: unknown): void {
    const m = d as { jump?: boolean; run?: boolean; guess?: number; gorder?: string };
    if (!m) return;
    const now = this.api.now();
    if (this.ph === 'race') {
      const target = this.steers.get(pid);
      const r = target !== undefined ? this.runs.get(target) : undefined;
      if (!r || r.fin) return;
      if (m.jump && now >= r.airUntil && now >= r.tripUntil && now >= this.go) {
        r.airUntil = now + AIR_MS;
        this.api.to(pid, { e: 'hop' });
      }
      if (typeof m.run === 'boolean') r.sprint = m.run;
    } else if (this.ph === 'guess') {
      if (m.gorder === 'help' || m.gorder === 'sink') this.gorders.set(pid, m.gorder);
      if (typeof m.guess === 'number' && m.guess !== pid && this.players.includes(m.guess) && !this.guesses.has(pid)) this.guesses.set(pid, m.guess);
    }
  }

  tick(dt: number, now: number): void {
    if (this.finished) return;
    if (this.ph === 'race') {
      if (now < this.go) return;
      for (const [id, r] of this.runs) {
        if (r.fin) continue;
        const air = now < r.airUntil, tripped = now < r.tripUntil;
        const fast = r.sprint && r.st > 0 && !tripped;
        r.st = clamp(r.st + (fast ? -38 : 22) * dt, 0, 100);
        const v = tripped ? 0 : fast ? SPRINT : BASE;
        const before = r.x;
        r.x += v * dt;
        // crossing a hurdle on the ground trips you
        const k = this.passed.get(id) ?? 0;
        if (k < this.hs.length && before < this.hs[k] && r.x >= this.hs[k]) {
          this.passed.set(id, k + 1);
          if (!air) {
            r.x = this.hs[k];
            r.tripUntil = now + TRIP_MS + (fast ? 400 : 0);
            this.api.emit({ e: 'trip', id, x: r.x });
          }
        }
        if (r.x >= LEN) {
          r.x = LEN;
          r.fin = now;
          this.finishOrder.push(id);
          this.api.emit({ e: 'fin', id, place: this.finishOrder.length });
        }
      }
      if (this.finishOrder.length === this.players.length || now >= this.ends) {
        // anyone still running is placed by distance
        const rest = this.players.filter((p) => !this.finishOrder.includes(p)).sort((a, b) => this.runs.get(b)!.x - this.runs.get(a)!.x);
        this.finishOrder.push(...rest);
        this.ph = 'guess';
        this.ends = now + GUESS_MS;
      }
    } else if (this.ph === 'guess') {
      if (now >= this.ends || this.guesses.size === this.players.length) this.score(now);
    } else if (now >= this.ends) {
      this.round++;
      if (this.round >= ROUNDS) this.finished = true;
      else this.startRace(now);
    }
  }

  private score(now: number): void {
    const n = this.players.length, place = new Map(this.finishOrder.map((id, i) => [id, i]));
    // the last race counts double
    const mul = this.round === ROUNDS - 1 ? 2 : 1;
    this.gain.clear();
    const add = (p: number, v: number) => {
      this.scores.set(p, (this.scores.get(p) ?? 0) + v * mul);
      this.gain.set(p, (this.gain.get(p) ?? 0) + v * mul);
    };
    this.reveal = [];
    for (const p of this.players) add(p, Math.max(0, 3 - place.get(p)!)); // your own runner's place: 3, 2, 1
    for (const [from, to] of this.steers) {
      const order = this.orders.get(from)!, top = place.get(to)! < n / 2;
      const ok = order === 'help' ? top : !top;
      if (ok) add(from, 3); // carried out the secret order
      const caught = this.guesses.get(to) === from;
      if (caught) add(to, 3);
      else add(from, 2); // acted natural and stayed hidden
      this.tie.set(to, (this.tie.get(to) ?? 0) + (caught ? 10 : 0));
      this.tie.set(from, (this.tie.get(from) ?? 0) + (ok ? 1 : 0));
      if (this.gorders.get(to) === order) add(to, 1); // read the order right
      this.reveal.push({ from, to, order, ok, caught });
    }
    this.ph = 'reveal';
    this.ends = now + REVEAL_MS;
    this.api.emit({ e: 'reveal' });
  }

  snapshot(pid: number): Snap {
    const now = this.api.now();
    const rs: Run[] = this.players.map((id) => {
      const r = this.runs.get(id)!;
      return { id, x: Math.round(r.x * 10) / 10, air: now < r.airUntil ? Math.round((1 - (r.airUntil - now) / AIR_MS) * 100) / 100 : 0, trip: now < r.tripUntil ? 1 : 0, run: r.sprint && r.st > 0 ? 1 : 0, fin: r.fin ? this.finishOrder.indexOf(id) + 1 : 0, st: Math.round(r.st) };
    });
    let truth: number | undefined;
    for (const [from, to] of this.steers) if (to === pid) truth = from;
    return {
      ph: this.ph, round: this.round, rounds: ROUNDS, ends: this.ends, go: this.go, rs, pup: this.steers.get(pid)!, order: this.orders.get(pid)!, guessed: this.guesses.size,
      reveal: this.ph === 'reveal' ? this.reveal : undefined, myGuess: this.guesses.get(pid), myOrder: this.gorders.get(pid), truth: this.ph === 'reveal' ? truth : undefined,
      gain: this.ph === 'reveal' ? this.gain.get(pid) ?? 0 : undefined,
      scores: Object.fromEntries(this.scores),
    };
  }

  done() {
    if (!this.finished) return null;
    const pts = [10, 7, 5, 3, 2, 1];
    // equal scores are split by catches made, then secret orders carried out
    const key = (id: number) => (this.scores.get(id) ?? 0) * 1000 + (this.tie.get(id) ?? 0);
    const sorted = [...this.scores.entries()].map(([id]) => [id, key(id)] as [number, number]).sort((a, b) => b[1] - a[1]);
    const ranks: Rank[] = [];
    let place = 0, last = NaN;
    sorted.forEach(([id, s], i) => {
      if (s !== last) place = i + 1;
      last = s;
      ranks.push({ id, place, points: pts[place - 1] ?? 1 });
    });
    return { ranks, line: tieLine(ranks, this.api.name) ?? `${this.api.name(sorted[0][0])} pulled the best strings` };
  }
}

class PuppetView implements View {
  private ctx!: ViewCtx;
  private interp = new Interp<Snap>();
  s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private w = 360;
  private h = 720;
  private hs: number[] = [];
  private hsRound = -1;
  private camX = 0;
  private running = false;
  private runPtr = -1;
  private bannerText = '';
  private bannerAt = -9;
  private lastPh: Phase | '' = '';
  private press = { jump: 0, run: 0 };
  private guessAt = -9;

  private btns() {
    const y = this.h - 110;
    return { run: { x: this.w * 0.26, y, r: 52 }, jump: { x: this.w * 0.74, y, r: 60 } };
  }
  private guessCells(): { id: number; x: number; y: number; w: number; h: number }[] {
    const others = this.ctx.players.filter((p) => p.id !== this.ctx.me), cols = 2, cw = (this.w - 60) / cols, ch = 56;
    return others.map((p, i) => ({ id: p.id, x: 20 + (i % cols) * (cw + 20), y: 274 + Math.floor(i / cols) * (ch + 14), w: cw, h: ch }));
  }
  private orderCells(): { o: 'help' | 'sink'; x: number; y: number; w: number; h: number }[] {
    const cw = (this.w - 60) / 2;
    return [{ o: 'help', x: 20, y: 208, w: cw, h: 44 }, { o: 'sink', x: 40 + cw, y: 208, w: cw, h: 44 }];
  }

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, {
      down: (x, y, id) => {
        const s = this.s;
        if (!s) return;
        if (s.ph === 'race') {
          const b = this.btns();
          if (Math.hypot(x - b.jump.x, y - b.jump.y) < b.jump.r + 20 || (x > this.w / 2 && y > this.h * 0.6)) {
            ctx.send({ jump: true });
            this.press.jump = this.t;
            ctx.sound.buzz(15);
          } else if (Math.hypot(x - b.run.x, y - b.run.y) < b.run.r + 20 || (x <= this.w / 2 && y > this.h * 0.6)) {
            this.running = true;
            this.runPtr = id;
            ctx.send({ run: true });
          }
        } else if (s.ph === 'guess') {
          const oc = this.orderCells().find((g) => x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h);
          if (oc) {
            ctx.send({ gorder: oc.o });
            ctx.sound.tap();
            return;
          }
          if (s.myGuess !== undefined) return;
          const cell = this.guessCells().find((g) => x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h);
          if (cell) {
            ctx.send({ guess: cell.id });
            ctx.sound.pop();
            ctx.sound.buzz(20);
          }
        }
      },
      up: (_x, _y, id) => {
        if (id === this.runPtr && this.running) {
          this.running = false;
          ctx.send({ run: false });
        }
      },
    });
  }
  unmount(): void {
    this.off();
  }

  snap(d: unknown, at: number): void {
    const s = d as Snap;
    this.interp.push(s, at);
    if (s.ph !== this.lastPh) {
      this.lastPh = s.ph;
      if (s.ph === 'race') {
        this.bannerText = (s.round === s.rounds - 1 ? 'Final race ×2: ' : '') + (s.order === 'help' ? `Help ${playerById(this.ctx, s.pup).name} win` : `Make ${playerById(this.ctx, s.pup).name} lose`);
        this.bannerAt = this.t;
        this.interp.clear();
        this.interp.push(s, at);
      } else if (s.ph === 'guess') {
        this.running = false;
        this.guessAt = this.t;
        this.ctx.sound.whoosh();
      }
    }
    if (s.round !== this.hsRound) {
      this.hsRound = s.round;
      this.hs = hurdles(this.ctx.seed, s.round);
    }
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; id: number; place: number };
    const { ctx } = this, s = this.s;
    if (e.e === 'trip') {
      if (e.id === s?.pup || e.id === ctx.me) {
        ctx.fx.shake(e.id === ctx.me ? 9 : 4);
        ctx.sound.hit();
        if (e.id === ctx.me) ctx.sound.buzz(80);
      }
    } else if (e.e === 'hop') {
      ctx.sound.bounce();
    } else if (e.e === 'fin') {
      if (e.id === ctx.me) {
        this.bannerText = e.place === 1 ? 'Your runner won!' : `Your runner came ${['', '1st', '2nd', '3rd'][e.place] ?? `${e.place}th`}`;
        this.bannerAt = this.t;
        ctx.sound.win();
        if (e.place === 1) ctx.fx.confetti(this.w, 60);
      } else ctx.sound.tick();
    } else if (e.e === 'reveal') {
      ctx.sound.coin();
      const right = s?.myGuess !== undefined && s?.truth === s?.myGuess;
      this.bannerAt = this.t;
      this.bannerText = '';
      if (right) ctx.fx.confetti(this.w, 50);
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, s = this.s;
    paper(c, w, h, PRINT.paper);
    if (!s) return;
    const now = ctx.clock();
    if (s.ph === 'race') this.race(c, w, h, t, dt, now);
    else if (s.ph === 'guess') this.guess(c, w, h, t, now);
    else this.revealScreen(c, w, h, t);
    banner(c, w, h * 0.32, this.bannerText, (t - this.bannerAt) / 1.8, PRINT.ink, 30);
  }

  private race(c: C2D, w: number, h: number, t: number, dt: number, now: number): void {
    const { ctx } = this, s = this.s!, it = this.interp.at(now - DELAY);
    if (!it) return;
    const rs = lerpById(it.a.rs, it.b.rs, clamp(it.k, 0, 1.5), ['x']);
    const pup = rs.find((r) => r.id === s.pup)!, mine = rs.find((r) => r.id === ctx.me)!;
    const scale = w / 430;
    this.camX = mix(this.camX, pup.x, 1 - Math.exp(-8 * dt));
    const sx = (x: number) => w * 0.3 + (x - this.camX) * scale;
    const top = 120, bottom = h - 210, n = rs.length, lh = Math.min(70, (bottom - top) / n);
    const y0 = top + (bottom - top - lh * n) / 2;
    // stands and sky strip
    // the stands: a printed blue band with halftone, the crowd as overprinted riso dots bobbing
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = PRINT.blue;
    c.fillRect(0, y0 - 44, w, 44);
    const dots = halftone(c, PRINT.blue, 6, 0.3);
    if (dots) {
      c.fillStyle = dots;
      c.fillRect(0, y0 - 74, w, 30);
    }
    for (let i = 0; i < 40; i++) {
      const x = ((i * 23 - this.camX * scale * 0.3) % (w + 40) + w + 40) % (w + 40) - 20;
      c.fillStyle = [PRINT.pink, PRINT.yellow, PRINT.teal, PRINT.yellow, PRINT.pink][i % 5];
      c.beginPath();
      c.arc(x, y0 - 14 - (i % 3) * 9 + Math.abs(Math.sin(t * 6 + i)) * -3, 6, 0, TAU);
      c.fill();
    }
    c.restore();
    c.fillStyle = PRINT.ink;
    c.fillRect(0, y0 - 3, w, 3);
    rs.forEach((r, i) => {
      const y = y0 + i * lh, isPup = r.id === s.pup, isMe = r.id === ctx.me, pl = playerById(ctx, r.id);
      // the lane: a printed pink strip, every other one shaded with halftone; the steered lane overprinted yellow
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = PRINT.pink;
      c.fillRect(0, y, w, lh);
      const lt = i % 2 ? halftone(c, PRINT.ink, 6, 0.14) : null;
      if (lt) {
        c.fillStyle = lt;
        c.fillRect(0, y, w, lh);
      }
      if (isPup) {
        c.fillStyle = PRINT.yellow;
        c.fillRect(0, y + 3, w, lh - 3);
      }
      c.restore();
      c.fillStyle = PRINT.paper;
      c.fillRect(0, y, w, 2);
      if (isMe) {
        c.fillStyle = toPrint(pl.color);
        c.fillRect(0, y + 2, 6, lh - 2);
      }
      // distance marks
      for (let m = Math.floor((this.camX - 200) / 100) * 100; m < this.camX + 500; m += 100) {
        c.fillStyle = PRINT.paper;
        c.fillRect(sx(m), y + lh - 6, 2, 6);
      }
      // finish
      const fx = sx(LEN);
      if (fx < w + 20) for (let k = 0; k < Math.ceil(lh / 8); k++) for (let q = 0; q < 2; q++) {
        c.fillStyle = (k + q) % 2 ? PRINT.paper : PRINT.ink;
        c.fillRect(fx + q * 8, y + k * 8, 8, Math.min(8, lh - k * 8));
      }
      // hurdles
      for (const hx of this.hs) {
        const x = sx(hx);
        if (x < -20 || x > w + 20) continue;
        c.fillStyle = PRINT.ink;
        c.fillRect(x - 1, y + lh * 0.3, 3, lh * 0.62);
        c.fillRect(x + 9, y + lh * 0.3, 3, lh * 0.62);
        for (let q = 0; q < 3; q++) {
          c.fillStyle = q % 2 ? PRINT.paper : PRINT.ink;
          c.fillRect(x - 3 + q * 6, y + lh * 0.28, 6, 6);
        }
        c.strokeStyle = PRINT.ink;
        c.lineWidth = 1.5;
        c.strokeRect(x - 3, y + lh * 0.28, 18, 6);
      }
      // runner
      const rx = sx(r.x), jump = r.air ? Math.sin(r.air * Math.PI) * lh * 0.75 : 0;
      const ry = y + lh * 0.68 - jump, rad = Math.min(17, lh * 0.32);
      if (rx > -30 && rx < w + 30) {
        c.fillStyle = PRINT.ink;
        c.beginPath();
        c.ellipse(rx, y + lh * 0.86, rad * (1 - jump / lh * 0.6), 4, 0, 0, TAU);
        c.fill();
        if (r.run && !r.trip) {
          // sprint: printed speed strokes behind
          c.strokeStyle = PRINT.ink;
          c.lineWidth = 2.5;
          c.lineCap = 'round';
          c.beginPath();
          for (let k = 0; k < 3; k++) {
            const ly = ry - rad * 0.4 + k * rad * 0.45, ox = ((t * 90 + k * 13) % 10);
            c.moveTo(rx - rad - 6 - ox, ly);
            c.lineTo(rx - rad - 6 - ox - 12 + k * 3, ly);
          }
          c.stroke();
        }
        const step = Math.sin(t * (r.run ? 22 : 15) + r.id);
        c.strokeStyle = PRINT.ink;
        c.lineWidth = 3;
        c.lineCap = 'round';
        if (!r.trip && !r.fin) {
          c.beginPath();
          c.moveTo(rx - 3, ry + rad * 0.7);
          c.lineTo(rx - 3 + step * 6, ry + rad * 1.25);
          c.moveTo(rx + 3, ry + rad * 0.7);
          c.lineTo(rx + 3 - step * 6, ry + rad * 1.25);
          c.stroke();
        }
        c.save();
        c.translate(rx, ry);
        if (r.trip) c.rotate(Math.sin(t * 20) * 0.6 + 1.2);
        blob(c, 0, 0, rad, pl.color, t, { seed: r.id, mouth: r.trip ? 'o' : 'smile', squash: r.air ? -0.1 : Math.abs(step) * 0.06 });
        c.restore();
        if (r.trip) dizzy(c, rx, ry - rad - 6, t, PRINT.yellow, 10);
        if (r.fin) {
          rr(c, rx - 15, ry - rad - 19, 30, 17, 3);
          c.fillStyle = PRINT.ink;
          c.fill();
          text(c, ['', '1st', '2nd', '3rd'][r.fin] ?? `${r.fin}th`, rx, ry - rad - 10, 12, PRINT.yellow, { weight: 700 });
        }
      } else {
        // off screen: a little arrow at the edge
        const ex = rx < 0 ? 16 : w - 16;
        c.fillStyle = toPrint(pl.color);
        c.strokeStyle = PRINT.ink;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(ex + (rx < 0 ? -8 : 8), y + lh / 2);
        c.lineTo(ex + (rx < 0 ? 6 : -6), y + lh / 2 - 7);
        c.lineTo(ex + (rx < 0 ? 6 : -6), y + lh / 2 + 7);
        c.closePath();
        c.fill();
        c.stroke();
      }
      text(c, pl.name + (isMe ? ' (yours)' : ''), 12, y + 12, 11, PRINT.ink, { align: 'left', weight: isPup || isMe ? 700 : 500 });
      if (isPup) {
        c.strokeStyle = PRINT.ink;
        c.lineWidth = 2;
        c.setLineDash([6, 5]);
        c.strokeRect(1, y + 1, w - 2, lh - 2);
        c.setLineDash([]);
      }
    });
    // HUD
    const pl = playerById(ctx, s.pup);
    panel2(c, 12, 30, w - 24, 76);
    blob(c, 46, 68, 20, pl.color, t, { seed: 3, mouth: 'smile' });
    text(c, `you steer ${pl.name}`, 76, 54, 18, PRINT.ink, { align: 'left', weight: 700, max: w - 190 });
    const ord = s.order === 'help' ? 'secret order: help them win' : 'secret order: make them lose';
    c.font = `700 13px ${ROUND}`;
    swipe(c, 72, 71, Math.min(w - 170, c.measureText(ord).width + 8), 18, s.order === 'help' ? PRINT.teal : PRINT.pink);
    text(c, ord, 76, 80, 13, PRINT.ink, { align: 'left', weight: 600, max: w - 178 });
    if (s.round === s.rounds - 1) {
      rr(c, w - 104, 45, 80, 18, 3);
      c.fillStyle = PRINT.ink;
      c.fill();
      text(c, 'final race ×2', w - 64, 54, 11, PRINT.yellow, { weight: 700, max: 74 });
    }
    text(c, 'act natural', w - 26, 80, 11, SOFT, { align: 'right' });
    if (now < s.go) {
      // the countdown stamps in: lands big and settles each second
      const n = Math.ceil((s.go - now) / 1000), f = 1 - ((s.go - now) / 1000 - (n - 1)), land = Math.min(1, f / 0.25), sc = 1 + 0.4 * Math.pow(1 - land, 3);
      c.save();
      c.translate(w / 2, (y0 + bottom) / 2);
      c.scale(sc, sc);
      circlePath(c, 0, 0, 58);
      c.fillStyle = PRINT.yellow;
      c.fill();
      c.lineWidth = 3;
      c.strokeStyle = PRINT.ink;
      c.stroke();
      text(c, n > 2 ? 'ready' : String(n), 0, 0, n > 2 ? 34 : 64, PRINT.ink, { weight: 700, shadow: true });
      c.restore();
    } else timeBar(c, w, (s.ends - now) / RACE_MS, PRINT.yellow);
    // controls
    const b = this.btns(), st = pup.st / 100;
    const jumpK = clamp(1 - (t - this.press.jump) / 0.2, 0, 1);
    // jump: a yellow stamp with a hard ink offset that presses down when tapped
    const jo = 5 * (1 - jumpK);
    circlePath(c, b.jump.x + 5, b.jump.y + 5, b.jump.r);
    c.fillStyle = PRINT.ink;
    c.fill();
    circlePath(c, b.jump.x + 5 - jo, b.jump.y + 5 - jo, b.jump.r);
    c.fillStyle = PRINT.yellow;
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = PRINT.ink;
    c.stroke();
    text(c, 'jump', b.jump.x + 5 - jo, b.jump.y + 5 - jo, 24, PRINT.ink, { weight: 700 });
    // sprint: solid blue while held, a halftone tint when not; stamina as a printed ink arc
    circlePath(c, b.run.x, b.run.y, b.run.r);
    c.fillStyle = this.running ? PRINT.blue : PRINT.paper;
    c.fill();
    if (!this.running) {
      const bt = halftone(c, PRINT.blue, 6, 0.32);
      if (bt) {
        c.fillStyle = bt;
        c.fill();
      }
    }
    c.lineWidth = 3;
    c.strokeStyle = PRINT.ink;
    c.stroke();
    c.lineWidth = 1;
    c.beginPath();
    c.arc(b.run.x, b.run.y, b.run.r + 8, 0, TAU);
    c.stroke();
    c.lineWidth = 6;
    c.beginPath();
    c.arc(b.run.x, b.run.y, b.run.r + 8, -Math.PI / 2, -Math.PI / 2 + TAU * st);
    c.stroke();
    const rc = this.running ? PRINT.paper : PRINT.ink;
    text(c, 'sprint', b.run.x, b.run.y - 6, 17, rc, { weight: 700 });
    text(c, 'hold', b.run.x, b.run.y + 14, 11, rc);
    const myPlace = [...rs].sort((a, b) => b.x - a.x).findIndex((r) => r.id === ctx.me) + 1;
    text(c, `your own runner: ${mine.fin ? 'finished' : `running ${['', '1st', '2nd', '3rd'][myPlace] ?? `${myPlace}th`}`}`, w / 2, h - 30, 13, PRINT.ink);
  }

  private guess(c: C2D, w: number, h: number, t: number, now: number): void {
    const { ctx } = this, s = this.s!;
    // a stamped poster: yellow and pink plates overprinted behind the headline, halftone in the corner
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = PRINT.yellow;
    c.fillRect(0, 70, w * 0.86, 90);
    c.fillStyle = PRINT.pink;
    c.beginPath();
    c.moveTo(w * 0.3, 92);
    c.lineTo(w, 80);
    c.lineTo(w, 166);
    c.lineTo(w * 0.24, 166);
    c.closePath();
    c.fill();
    const ht = halftone(c, PRINT.blue, 7, 0.3);
    if (ht) {
      c.fillStyle = ht;
      c.fillRect(0, h - 150, w, 150);
    }
    c.restore();
    timeBar(c, w, (s.ends - now) / GUESS_MS, PRINT.pink);
    const land = clamp((t - this.guessAt) / 0.3, 0, 1), sc = 1 + 0.35 * Math.pow(1 - land, 3);
    c.save();
    c.translate(w / 2, 116);
    c.scale(sc, sc);
    text(c, 'who was steering you?', 0, 0, 30, PRINT.ink, { weight: 700, shadow: true, max: w - 30 });
    c.restore();
    text(c, 'whose thumbs moved when yours tripped?', w / 2, 148, 13, PRINT.ink, { max: w - 30 });
    text(c, 'catch them: +3. right order too: +1. miss: +2 for them', w / 2, 184, 12, SOFT, { max: w - 20 });
    for (const o of this.orderCells()) {
      const on = s.myOrder === o.o, col = o.o === 'help' ? PRINT.teal : PRINT.pink;
      panel2(c, o.x, o.y, o.w, o.h, on ? col : undefined);
      text(c, o.o === 'help' ? 'they helped me' : 'they sank me', o.x + o.w / 2, o.y + o.h / 2, 15, PRINT.ink, { weight: on ? 700 : 500, max: o.w - 12 });
    }
    for (const g of this.guessCells()) {
      const pl = playerById(ctx, g.id), chosen = s.myGuess === g.id;
      panel2(c, g.x, g.y, g.w, g.h, chosen ? pl.color : undefined);
      blob(c, g.x + 30, g.y + g.h / 2, 16, pl.color, t, { seed: g.id, mouth: chosen ? 'o' : 'smile' });
      text(c, pl.name, g.x + 56, g.y + g.h / 2, 17, PRINT.ink, { align: 'left', weight: 600, max: g.w - 64 });
    }
    text(c, s.myGuess === undefined ? 'tap a name' : `locked in. ${s.guessed} of ${ctx.players.length} guessed`, w / 2, h - 60, 16, PRINT.ink, { weight: 600 });
  }

  private revealScreen(c: C2D, w: number, h: number, t: number): void {
    const { ctx } = this, s = this.s!, rv = s.reveal ?? [];
    swipe(c, w / 2 - 92, 52, 184, 38, PRINT.yellow);
    text(c, 'the strings', w / 2, 70, 30, PRINT.ink, { weight: 700, shadow: true });
    const right = s.myGuess !== undefined && s.myGuess === s.truth;
    if (s.truth !== undefined) {
      const line = right ? `you caught ${playerById(ctx, s.truth).name}!` : `it was ${playerById(ctx, s.truth).name}`;
      c.font = `700 18px ${ROUND}`;
      const lw = Math.min(w - 40, c.measureText(line).width + 14);
      swipe(c, w / 2 - lw / 2, 95, lw, 22, right ? PRINT.teal : PRINT.pink);
      text(c, line, w / 2, 106, 18, PRINT.ink, { weight: 700, max: w - 48 });
    }
    if (s.gain !== undefined) text(c, `+${s.gain} for you this race${s.round === s.rounds - 1 ? ' (×2)' : ''}`, w / 2, 132, 13, PRINT.ink, { weight: 600 });
    const k = clamp((t - this.bannerAt) / 2.5, 0, 1);
    rv.forEach((r, i) => {
      const y = 176 + i * 52, a = clamp(k * rv.length - i, 0, 1);
      if (a <= 0) return;
      const fp = playerById(ctx, r.from), tp = playerById(ctx, r.to);
      c.save();
      c.globalAlpha = Math.min(1, a * 2);
      // each line stamps down: lands a little big and settles
      const st = 1 + 0.12 * Math.pow(1 - a, 3);
      c.translate(w / 2, y);
      c.scale(st, st);
      c.translate(-w / 2, -y);
      panel2(c, 16, y - 22, w - 32, 44, r.from === ctx.me || r.to === ctx.me ? PRINT.yellow : undefined);
      blob(c, 40, y, 13, fp.color, t, { seed: r.from });
      text(c, fp.name, 60, y, 14, PRINT.ink, { align: 'left', weight: 600, max: w * 0.2 });
      c.strokeStyle = PRINT.ink;
      c.lineWidth = 2;
      c.setLineDash([4, 4]);
      c.beginPath();
      c.moveTo(w * 0.36, y);
      c.lineTo(w * 0.44, y);
      c.stroke();
      c.setLineDash([]);
      blob(c, w * 0.5, y, 13, tp.color, t, { seed: r.to });
      text(c, tp.name, w * 0.5 + 20, y, 14, PRINT.ink, { align: 'left', weight: 600, max: w * 0.18 });
      const res = r.order === 'help' ? (r.ok ? 'helped them' : 'help failed') : r.ok ? 'sank them' : 'sink failed';
      c.font = `700 11px ${ROUND}`;
      const rw = c.measureText(res).width + 8;
      swipe(c, w - 30 - rw + 4, y - 15, rw, 15, r.ok ? PRINT.teal : PRINT.pink);
      text(c, res, w - 26, y - 7, 11, PRINT.ink, { align: 'right', weight: 700 });
      text(c, r.caught ? 'caught!' : 'stayed hidden', w - 26, y + 9, 10, r.caught ? PRINT.ink : SOFT, { align: 'right', weight: r.caught ? 700 : 500 });
      c.restore();
    });
    const scores = Object.entries(s.scores).sort((a, b) => b[1] - a[1]);
    text(c, scores.map(([id, v]) => `${playerById(ctx, Number(id)).name} ${v}`).join('   '), w / 2, h - 50, 13, PRINT.ink, { max: w - 20 });
    text(c, s.round + 1 < ROUNDS ? 'new strings next race' : 'final scores', w / 2, h - 26, 12, SOFT);
  }
}

// ---- Print look, local to this game: riso cut-outs, printed strips, stamped type ----

const SOFT = '#4A4766'; // dark ink at a lighter weight, for secondary lines on cream
const toPrint = (col: string) => ink(col);

/** Stamped text in Adventor, lowercase as written; a slipped pink copy behind when asked. */
function text(c: C2D, s: string, x: number, y: number, size: number, col: string = PRINT.ink, o: { align?: CanvasTextAlign; weight?: number; max?: number; shadow?: boolean } = {}): void {
  c.font = `700 ${size}px ${ROUND}`;
  c.textAlign = o.align ?? 'center';
  c.textBaseline = 'middle';
  let sc = 1;
  if (o.max) {
    const tw = c.measureText(s).width;
    if (tw > o.max) sc = o.max / tw;
  }
  c.save();
  c.translate(x, y);
  c.scale(sc, 1);
  if (o.shadow) {
    c.fillStyle = PRINT.pink;
    c.fillText(s, Math.max(2, size * 0.08), Math.max(1.5, size * 0.06));
  }
  c.fillStyle = col;
  c.fillText(s, 0, 0);
  c.restore();
}

/** A riso cut-out runner: flat ink disc, halftone shade, outline plate slipped off the colour, eyes and mouth. */
function blob(c: C2D, x: number, y: number, r: number, col: string, t = 0, o: { seed?: number; mouth?: 'o' | 'smile'; squash?: number } = {}): void {
  const sq = o.squash ?? 0, seed = o.seed ?? 0;
  c.save();
  c.translate(x, y);
  c.scale(1 + sq, 1 - sq);
  circlePath(c, 0, 0, r);
  c.fillStyle = toPrint(col);
  c.fill();
  c.save();
  c.clip();
  const p = halftone(c, PRINT.ink, 5, 0.28);
  if (p) {
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = p;
    c.beginPath();
    c.arc(r * 0.6, r * 0.6, r * 1.05, 0, TAU);
    c.fill();
  }
  c.restore();
  circlePath(c, r * 0.08, r * 0.06, r);
  c.lineWidth = Math.max(1.8, r * 0.11);
  c.strokeStyle = PRINT.ink;
  c.stroke();
  const blink = Math.sin(t * 1.7 + seed * 3.1) > 0.985;
  for (const s2 of [-1, 1]) {
    const ex = s2 * r * 0.3, ey = -r * 0.1;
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
  c.lineWidth = Math.max(1.4, r * 0.08);
  c.beginPath();
  if (o.mouth === 'o') c.ellipse(0, r * 0.4, r * 0.13, r * 0.11, 0, 0, TAU);
  else c.arc(0, r * 0.28, r * 0.2, 0.2 * Math.PI, 0.8 * Math.PI);
  c.stroke();
  c.restore();
}

/** Tripped: three little printed stars spinning round the head. */
function dizzy(c: C2D, x: number, y: number, t: number, _col = PRINT.yellow, r = 12): void {
  for (let i = 0; i < 3; i++) {
    const an = t * 5 + (i * TAU) / 3, px = x + Math.cos(an) * r, py = y + Math.sin(an) * r * 0.35;
    c.fillStyle = PRINT.ink;
    c.beginPath();
    for (let k = 0; k < 8; k++) {
      const a2 = (k / 8) * TAU, rr2 = k % 2 ? 1.8 : 4.5;
      k ? c.lineTo(px + Math.cos(a2) * rr2, py + Math.sin(a2) * rr2) : c.moveTo(px + Math.cos(a2) * rr2, py + Math.sin(a2) * rr2);
    }
    c.closePath();
    c.fill();
  }
}

/** A printed card: cream stock, ink key line, and when picked a riso colour plate slipped under it. */
function panel2(c: C2D, x: number, y: number, w: number, h: number, edge?: string): void {
  if (edge) {
    rr(c, x + 5, y + 4, w, h, 6);
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = toPrint(edge);
    c.fill();
    c.restore();
  }
  rr(c, x, y, w, h, 6);
  c.fillStyle = edge ? toPrint(edge) : PRINT.paper;
  c.fill();
  if (edge) {
    const p = halftone(c, PRINT.ink, 6, 0.16);
    if (p) {
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = p;
      c.fill();
      c.restore();
    }
  }
  c.lineWidth = edge ? 3 : 2;
  c.strokeStyle = PRINT.ink;
  c.stroke();
}

/** A colour swipe printed behind a line of type. */
function swipe(c: C2D, x: number, y: number, w: number, h: number, col: string): void {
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

export const puppetSwap: GameDef = {
  id: 'puppet',
  name: 'Puppet Swap',
  min: 4,
  max: 8,
  kind: 'Race and bluff',
  blurb: 'You steer someone else\'s runner in secret. Someone else steers yours.',
  how: ['You secretly steer someone\'s runner: help them win or make them lose', 'Tap JUMP for hurdles, hold SPRINT. Act natural!', 'Then guess who steered you and why. Last race ×2'],
  accent: '#2FBF71',
  host: () => new PuppetHost(),
  view: () => new PuppetView(),
};
