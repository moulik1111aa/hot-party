// Beat Thieves: a neon dance floor. Move one tile per beat, on the beat, to paint tiles your colour.
// Miss the beat (or skip two) and your streak drops. A streak of 8 gives a wide brush that paints three tiles.
// Land on a rival on the beat to steal half their streak and repaint their tile. The last 24 beats are Fever:
// faster, everyone paints wide, and a steal takes the whole streak.

import { TAU, bg, blob, clamp, glow, mix, rgba, rr, shade, text, vignette, type C2D } from '../render/draw.ts';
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
  private geo = { x0: 0, y0: 0, cell: 0, w: 0, h: 0, pad: 0 };
  private swipe: [number, number, number] | null = null;
  private lastSentBeat = -1;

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
      this.bannerText = 'Move on the beat!';
      this.bannerAt = this.t;
    }
    this.s = d as Snap;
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
        this.ctx.fx.burst(x, y, playerById(this.ctx, e.id).color, 8, 120);
      }
    } else if (e.e === 'steal') {
      const [x, y] = xy(e.to);
      this.ctx.fx.ringAt(x, y, '#ffffff', 60);
      this.ctx.fx.float(`+${e.take}`, x, y - 20, playerById(this.ctx, e.id).color);
      if (e.id === this.ctx.me || e.from === this.ctx.me) {
        this.ctx.sound.hit();
        this.ctx.fx.shake(6);
        this.bannerText = e.id === this.ctx.me ? `Stole ×${e.take}!` : `Robbed of ×${e.take}!`;
        this.bannerAt = this.t;
      }
    } else if (e.e === 'block') {
      this.hopAt.set(e.id, this.t);
      if (e.id === this.ctx.me) {
        this.bannerText = 'Blocked: bigger streak wins';
        this.bannerAt = this.t;
        this.ctx.fx.shake(3);
      }
    } else if (e.e === 'miss' && e.id === this.ctx.me) {
      this.bannerText = 'Streak lost';
      this.bannerAt = this.t;
    } else if (e.e === 'fever') {
      this.bannerText = 'FEVER! Everyone paints wide';
      this.bannerAt = this.t;
      this.ctx.fx.flash('#FFD23F', 0.45);
      this.ctx.fx.shake(8);
      this.ctx.sound.win();
    } else if (e.e === 'faster') {
      this.bannerText = 'Faster!';
      this.bannerAt = this.t;
      this.ctx.fx.flash('#F15BB5', 0.3);
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    const ctx = this.ctx, s = this.s;
    const now = ctx.clock();
    const ph = s ? (((now - s.start) / s.period) % 1 + 1) % 1 : 0, pulse = s && now >= s.start - 50 ? Math.pow(1 - ph, 3) : 0;
    const fever = !!s && s.beat + 1 >= s.fever;
    bg(c, w, h, shade(fever ? '#8a1a4a' : '#5a1a7a', pulse * (fever ? 0.3 : 0.15)), fever ? '#3a0a2a' : '#200a3a', '#07021a');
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
    const n = s.n, cell = Math.floor(Math.min((w - 20) / n, (h - 300) / n)), gw = cell * n;
    const x0 = (w - gw) / 2, y0 = 80;
    this.geo = { x0, y0, cell, w, h, pad: Math.min(h - 95, y0 + gw + 120) };

    // the floor
    for (let i = 0; i < n * n; i++) {
      const x = x0 + (i % n) * cell, y = y0 + ((i / n) | 0) * cell, o = s.tiles[i];
      const col = o >= 0 ? playerById(ctx, o).color : null;
      const pa = this.paintAt.get(i), pk = pa === undefined ? 1 : clamp((t - pa) / 0.3, 0, 1);
      rr(c, x + 2, y + 2, cell - 4, cell - 4, 8);
      if (col) {
        c.fillStyle = rgba(col, 0.35 + 0.35 * pulse);
        c.fill();
        if (pk < 1) glow(c, x + cell / 2, y + cell / 2, cell * (1 - pk) * 1.4, col, 1);
      } else {
        c.fillStyle = (i + ((i / n) | 0)) % 2 ? 'rgba(255,255,255,.05)' : 'rgba(255,255,255,.09)';
        c.fill();
      }
      c.strokeStyle = col ? rgba(col, 0.9) : 'rgba(255,255,255,.08)';
      c.lineWidth = col ? 1.5 : 1;
      c.stroke();
    }
    // dancers
    for (const p of ctx.players) {
      const i = s.pos[p.id];
      if (i === undefined) continue;
      const tx = x0 + ((i % n) + 0.5) * cell, ty = y0 + (((i / n) | 0) + 0.5) * cell;
      const sh = this.shown.get(p.id) ?? [tx, ty];
      const k = 1 - Math.exp(-22 * dt);
      sh[0] = mix(sh[0], tx, k);
      sh[1] = mix(sh[1], ty, k);
      this.shown.set(p.id, sh);
      const hop = this.hopAt.has(p.id) ? Math.max(0, Math.sin(clamp((t - this.hopAt.get(p.id)!) / 0.18, 0, 1) * Math.PI)) : 0;
      if (p.id === ctx.me) glow(c, sh[0], sh[1], cell, p.color, 0.6);
      const stw = s.streak[p.id] ?? 0;
      if (stw >= s.wide || fever) {
        // wide brush: a bar under the dancer, and a crown of light if it came from a streak
        c.save();
        c.strokeStyle = rgba(p.color, 0.6 + 0.4 * pulse);
        c.lineWidth = 3;
        c.beginPath();
        c.ellipse(sh[0], sh[1] + cell * 0.3, cell * 0.85, cell * 0.16, 0, 0, TAU);
        c.stroke();
        c.restore();
        if (stw >= s.wide) glow(c, sh[0], sh[1], cell * 0.9, '#FFD23F', 0.35 + 0.3 * pulse);
      }
      blob(c, sh[0], sh[1] - hop * cell * 0.3 - cell * 0.05, cell * 0.36, p.color, t, { seed: p.id, squash: -0.12 * pulse + hop * 0.1, mouth: (s.streak[p.id] ?? 0) > 4 ? 'o' : 'smile' });
      const st = s.streak[p.id] ?? 0;
      if (st > 1) text(c, `×${st}`, sh[0], sh[1] - cell * 0.62, 12, '#fff', { weight: 700, shadow: true });
    }

    // beat ring and my streak
    const my = s.streak[ctx.me] ?? 0, me = playerById(ctx, ctx.me);
    const left = Math.max(0, s.beats - 1 - s.beat);
    text(c, now < s.start ? 'Get ready…' : my >= s.wide && !fever ? `Streak ×${my}  WIDE` : `Streak ×${my}`, w / 2, 34, 22, my >= s.wide ? '#FFD23F' : '#fff', { weight: 700, shadow: true });
    const toFever = s.fever - 1 - s.beat;
    text(c, fever ? `FEVER: steals take it all · ${left} beats left` : toFever <= 16 ? `Fever in ${toFever}` : `${left} beats left · ×${s.wide} = wide brush`, w / 2, 58, 12, fever || toFever <= 16 ? '#FFD23F' : 'rgba(255,255,255,.6)', { weight: fever ? 700 : 400 });

    // the pad
    const pcx = w / 2, pcy = this.geo.pad;
    c.save();
    c.strokeStyle = rgba(me.color, 0.3 + 0.7 * pulse);
    c.lineWidth = 3 + pulse * 5;
    c.beginPath();
    c.arc(pcx, pcy, 26 + pulse * 10, 0, TAU);
    c.stroke();
    c.restore();
    const fb = this.tapFeedback, fk = fb ? clamp((t - fb.at) / 0.35, 0, 1) : 1;
    for (let d = 0; d < 4; d++) {
      const ax = pcx + DIRS[d][0] * 62, ay = pcy + DIRS[d][1] * 62;
      c.save();
      c.translate(ax, ay);
      c.rotate((d * Math.PI) / 2);
      c.fillStyle = 'rgba(255,255,255,.12)';
      c.beginPath();
      c.arc(0, 0, 30, 0, TAU);
      c.fill();
      c.fillStyle = '#fff';
      c.beginPath();
      c.moveTo(0, -14);
      c.lineTo(12, 6);
      c.lineTo(-12, 6);
      c.closePath();
      c.fill();
      c.restore();
    }
    if (fb && fk < 1) text(c, fb.ok ? 'On beat' : 'Off', pcx, pcy, 14, fb.ok ? '#3DDC97' : '#FF4D6D', { weight: 700, alpha: 1 - fk });
    scoreRow(c, ctx, s.scores, h - 34, w);
    vignette(c, w, h, 0.4);
    banner(c, w, h * 0.8, this.bannerText, (t - this.bannerAt) / 1.2, '#fff', 40);
  }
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
