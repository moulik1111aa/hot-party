// Pulse Auction: eight lots. Everyone holds a thumb down to bid; holding burns your heat.
// The last thumb still down wins the lot. You cannot see anyone else's heat.
// Everyone who misses a lot cools off and gets heat back; leftover heat scores at the end. The last lot is doubled.

import { TAU, P, bg, blob, clamp, easeBack, easeOut, gem, glow, mix, panel, rgba, ring, rr, stars, text, vignette, type C2D } from '../render/draw.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { banner, playerById, pointer, scoreRow } from './kit.ts';

const LOTS = 8, READY = 3000, MIN_HOLD = 1200, WON_MS = 2600, REFUEL = 12, HEAT_PER_POINT = 10;
type Ph = 'ready' | 'bid' | 'won';
interface Lot { val: number; mystery: boolean; kind: number }
interface Snap { ph: Ph; lot: number; lots: { v: number | null; k: number; m: boolean; w: number }[]; ends: number; since: number; hold: number[]; heat: number; scores: Record<number, number>; winner: number; won: number | null }

class PulseHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private lots: Lot[] = [];
  private winners: number[] = [];
  private heat = new Map<number, number>();
  private holding = new Set<number>(); // thumbs down right now
  private bidding = new Set<number>(); // still in this lot
  private scores = new Map<number, number>();
  private ph: Ph = 'ready';
  private lot = 0;
  private ends = 0;
  private since = 0;
  private wonBy = -1;
  private finished = false;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    const r = rng(seed);
    const mystery = Math.floor(r() * LOTS);
    for (let i = 0; i < LOTS; i++) {
      const base = i === mystery ? Math.floor(r() * 18) - 6 : 2 + Math.floor(r() * 7);
      const val = i === LOTS - 1 ? base * 2 : base; // the final lot is doubled
      this.lots.push({ val, mystery: i === mystery, kind: Math.floor(r() * 4) });
    }
    for (const p of players) {
      this.heat.set(p, 100);
      this.scores.set(p, 0);
    }
    this.startLot(api.now());
  }

  private startLot(now: number): void {
    this.ph = 'ready';
    this.ends = now + READY;
    this.bidding.clear();
    this.wonBy = -1;
  }

  input(pid: number, d: unknown): void {
    const h = (d as { h?: number })?.h;
    if (h === 1 && (this.heat.get(pid) ?? 0) > 0) this.holding.add(pid);
    if (h === 0) {
      this.holding.delete(pid);
      if (this.ph === 'bid' && this.bidding.delete(pid)) this.api.emit({ e: 'out', id: pid });
    }
  }

  left(pid: number): void {
    this.holding.delete(pid);
    this.bidding.delete(pid);
  }

  tick(dt: number, now: number): void {
    if (this.finished) return;
    if (this.ph === 'ready' && now >= this.ends) {
      this.ph = 'bid';
      this.since = now;
      for (const p of this.holding) this.bidding.add(p);
      this.api.emit({ e: 'go', n: this.bidding.size });
      if (this.bidding.size === 0) return this.award(-1, now);
    } else if (this.ph === 'bid') {
      const burn = (6 + (now - this.since) / 700) * dt; // the longer it runs, the faster it burns
      for (const p of [...this.bidding]) {
        const h = Math.max(0, (this.heat.get(p) ?? 0) - burn);
        this.heat.set(p, h);
        if (h <= 0) {
          this.bidding.delete(p);
          this.holding.delete(p);
          this.api.emit({ e: 'out', id: p, empty: 1 });
        }
      }
      if (this.bidding.size === 1 && now - this.since >= MIN_HOLD) this.award([...this.bidding][0], now);
      else if (this.bidding.size === 0) this.award(-1, now);
    } else if (this.ph === 'won' && now >= this.ends) {
      if (this.lot + 1 >= LOTS) this.finished = true; // stay on the last lot so snapshots stay valid
      else {
        this.lot++;
        this.startLot(now);
      }
    }
  }

  private award(pid: number, now: number): void {
    const lot = this.lots[this.lot];
    this.wonBy = pid;
    this.winners[this.lot] = pid;
    if (pid >= 0) this.scores.set(pid, (this.scores.get(pid) ?? 0) + lot.val);
    // everyone who missed the lot cools off a little: heat comes back
    for (const p of this.players) if (p !== pid) this.heat.set(p, Math.min(100, (this.heat.get(p) ?? 0) + REFUEL));
    this.ph = 'won';
    this.ends = now + WON_MS;
    this.bidding.clear();
    this.api.emit({ e: 'won', id: pid, v: lot.val, m: lot.mystery ? 1 : 0 });
  }

  snapshot(pid: number): Snap {
    return {
      ph: this.ph,
      lot: this.lot,
      lots: this.lots.map((l, i) => ({ v: l.mystery && i >= this.lot && !(i === this.lot && this.ph === 'won') ? null : l.val, k: l.kind, m: l.mystery, w: this.winners[i] ?? -2 })),
      ends: this.ends,
      since: this.since,
      hold: this.ph === 'bid' ? [...this.bidding] : [...this.holding],
      heat: Math.round(this.heat.get(pid) ?? 0),
      scores: Object.fromEntries(this.scores),
      winner: this.wonBy,
      won: this.ph === 'won' ? this.lots[this.lot].val : null,
    };
  }

  done() {
    if (!this.finished) return null;
    const total = new Map<number, number>();
    for (const p of this.players) total.set(p, (this.scores.get(p) ?? 0) + Math.floor((this.heat.get(p) ?? 0) / HEAT_PER_POINT));
    const ranks = rankByScore(total);
    const best = ranks[0];
    const top = ranks.filter((r) => r.place === 1).map((r) => this.api.name(r.id));
    if (!best) return { ranks, line: 'Nobody won' };
    return { ranks, line: top.length > 1 ? `${top.join(' and ')} tied with ${total.get(best.id)}` : `${top[0]} won the auction with ${total.get(best.id)}` };
  }
}

const KIND_COL = ['#FFD23F', '#4CC9F0', '#F15BB5', '#3DDC97'];

class PulseView implements View {
  private ctx!: ViewCtx;
  private s: Snap | null = null;
  private down = false;
  private off: () => void = () => {};
  private w = 0;
  private h = 0;
  private press = 0; // pad squash animation
  private bannerAt = -9;
  private bannerText = '';
  private heatShown = 100;
  private outAt = new Map<number, number>();
  private coolAt = -9;
  private t = 0;

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.off = pointer(canvas, {
      down: () => {
        if (this.down) return;
        this.down = true;
        ctx.send({ h: 1 });
        ctx.sound.tap();
        ctx.sound.buzz(15);
      },
      up: () => {
        if (!this.down) return;
        this.down = false;
        ctx.send({ h: 0 });
      },
    });
  }
  unmount(): void {
    this.off();
  }
  snap(d: unknown): void {
    this.s = d as Snap;
  }
  ev(d: unknown): void {
    const e = d as { e: string; id: number; v: number; n: number; empty?: number; m?: number };
    const t = this.t;
    if (e.e === 'go') {
      this.bannerText = e.n ? 'GO!' : 'Nobody held';
      this.bannerAt = t;
      this.ctx.sound.countdown(true);
      this.ctx.fx.flash('#FF9F1C', 0.25);
    } else if (e.e === 'out') {
      this.outAt.set(e.id, t);
      this.ctx.sound.pop(e.id === this.ctx.me ? 0.7 : 1.2);
      if (e.id === this.ctx.me && e.empty) {
        this.bannerText = 'Out of heat';
        this.bannerAt = t;
      }
    } else if (e.e === 'won') {
      const cx = this.w / 2, cy = this.h * 0.36;
      if (e.id !== this.ctx.me) this.coolAt = t;
      if (e.id >= 0) {
        const p = playerById(this.ctx, e.id);
        this.bannerText = e.id === this.ctx.me ? (e.v < 0 ? `Ouch, ${e.v}` : `You win +${e.v}`) : `${p.name} wins`;
        this.ctx.fx.burst(cx, cy, p.color, 36, 320);
        this.ctx.fx.ringAt(cx, cy, p.color, 160, { width: 8 });
        this.ctx.fx.slowmo(0.35, 380);
        this.ctx.fx.shake(e.id === this.ctx.me ? 8 : 4);
        if (e.id === this.ctx.me) (e.v >= 0 ? this.ctx.sound.win() : this.ctx.sound.lose());
        else this.ctx.sound.coin();
      } else {
        this.bannerText = 'No winner';
        this.ctx.sound.bad();
      }
      this.bannerAt = t;
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.w = w;
    this.h = h;
    this.t = t;
    const s = this.s, ctx = this.ctx, me = playerById(ctx, ctx.me);
    const hot = s?.ph === 'bid' && s.hold.includes(ctx.me);
    bg(c, w, h, hot ? '#7a2a1a' : '#4a1f6e', hot ? '#3a0f18' : '#24103f', '#0b0518');
    stars(c, w, h, 30, t, 3);
    if (!s) return;
    this.press = mix(this.press, this.down ? 1 : 0, 1 - Math.exp(-18 * dt));
    this.heatShown = mix(this.heatShown, s.heat, 1 - Math.exp(-10 * dt));
    const now = ctx.clock();

    // lots across the top
    const lw = Math.min(56, (w - 40) / LOTS - 8);
    s.lots.forEach((l, i) => {
      const x = w / 2 + (i - (LOTS - 1) / 2) * (lw + 8), y = 54;
      const cur = i === s.lot;
      panel(c, x - lw / 2, y - lw / 2, lw, lw, 12, cur ? '#3b2266' : '#20123a', cur ? 1 : 0.7);
      if (l.w >= 0) {
        const wp = playerById(ctx, l.w);
        c.save();
        c.globalAlpha = 0.85;
        blob(c, x, y + 2, lw * 0.3, wp.color, t, { seed: i, shadow: false });
        c.restore();
      } else text(c, l.v === null ? '?' : String(l.v), x, y + 1, lw * 0.42, l.v !== null && l.v < 0 ? '#FF4D6D' : '#fff', { weight: 700 });
      if (i === LOTS - 1) text(c, 'x2', x + lw / 2 - 2, y + lw / 2 - 2, 11, '#FFD23F', { weight: 800, shadow: true });
      if (cur) {
        c.strokeStyle = rgba('#FFD23F', 0.8 + 0.2 * Math.sin(t * 6));
        c.lineWidth = 2;
        rr(c, x - lw / 2 - 3, y - lw / 2 - 3, lw + 6, lw + 6, 14);
        c.stroke();
      }
    });

    // the current lot on its pedestal
    const lot = s.lots[s.lot], cx = w / 2, cy = h * 0.36, R = Math.min(w, h) * 0.13;
    const col = lot.m ? '#9B5DE5' : KIND_COL[lot.k];
    const bob = Math.sin(t * 2) * 6;
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.beginPath();
    c.ellipse(cx, cy + R * 1.35, R * 1.2, R * 0.25, 0, 0, TAU);
    c.fill();
    const intensity = s.ph === 'bid' ? clamp((now - s.since) / 6000, 0, 1) : 0;
    glow(c, cx, cy + bob, R * (2.6 + intensity * 1.5), s.ph === 'bid' ? '#FF6A3D' : col, 0.7 + intensity * 0.3);
    if (s.ph !== 'won' || s.winner < 0) gem(c, cx, cy + bob, R, col, t);
    text(c, lot.v === null ? '?' : (lot.v > 0 ? '+' : '') + lot.v, cx, cy + R * 1.75, R * 0.62, lot.v !== null && lot.v < 0 ? '#FF4D6D' : '#fff', { weight: 700, shadow: true });
    const last = s.lot === LOTS - 1;
    text(c, lot.m ? 'Mystery lot: could be good, could be bad' : last ? `Final lot: DOUBLE value` : `Lot ${s.lot + 1} of ${LOTS}`, cx, cy + R * 2.35, 14, last ? '#FFD23F' : 'rgba(255,255,255,.7)', { weight: last ? 700 : 400 });

    // everyone in a row: lit while their thumb is down
    const ps = ctx.players, gap = Math.min(64, (w - 30) / ps.length), rowY = h * 0.6;
    ps.forEach((p, i) => {
      const x = w / 2 + (i - (ps.length - 1) / 2) * gap, on = s.hold.includes(p.id);
      const outK = this.outAt.has(p.id) ? clamp((t - this.outAt.get(p.id)!) / 0.4, 0, 1) : 1;
      const y = rowY - (on ? 6 + Math.sin(t * 12 + i) * 2 : 0) + (1 - outK) * -14;
      if (on) {
        glow(c, x, y, 34 + Math.sin(t * 10 + i) * 4, '#FF9F1C', 0.9);
        for (let k = 0; k < 3; k++) glow(c, x + Math.sin(t * 7 + k * 2 + i) * 8, y - 18 - ((t * 60 + k * 20) % 30), 7, '#FFD23F', 0.8);
      }
      blob(c, x, y, Math.min(17, gap * 0.3), p.color, t, { seed: i, alpha: on ? 1 : 0.5, mouth: on ? 'o' : 'smile' });
      text(c, p.id === ctx.me ? 'You' : p.name.slice(0, 7), x, rowY + 26, 11, on ? '#fff' : 'rgba(255,255,255,.5)');
    });

    // phase line
    let line = '';
    if (s.ph === 'ready') {
      const left = Math.max(0, Math.ceil((s.ends - now) / 1000));
      line = this.down ? `Holding… bidding starts in ${left}` : `Put your thumb on the pad to bid (${left})`;
    } else if (s.ph === 'bid') line = hot ? `Keep holding! ${s.hold.length - 1} still against you` : `${s.hold.length} still holding`;
    else if (s.winner >= 0) line = `${s.winner === ctx.me ? 'You' : playerById(ctx, s.winner).name} took lot ${s.lot + 1}`;
    text(c, line, w / 2, h * 0.68, 16, '#fff', { weight: 600, shadow: true });

    // own heat: a thermometer
    const tx = 30, ty = h * 0.74, th = h * 0.15;
    rr(c, tx - 9, ty, 18, th, 9);
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.fill();
    const hk = this.heatShown / 100;
    const hg = c.createLinearGradient(0, ty + th, 0, ty);
    hg.addColorStop(0, '#FF4D6D');
    hg.addColorStop(1, '#FFD23F');
    rr(c, tx - 7, ty + th * (1 - hk) + 2, 14, Math.max(0, th * hk - 4), 7);
    c.fillStyle = hg;
    c.fill();
    text(c, `${Math.round(this.heatShown)}`, tx, ty - 12, 13, '#FFD23F', { weight: 700 });
    text(c, 'heat', tx, ty + th + 12, 11, 'rgba(255,255,255,.6)');
    text(c, `+${Math.floor(s.heat / HEAT_PER_POINT)} pts at end`, tx - 18, ty + th + 27, 10, 'rgba(255,210,63,.75)', { align: 'left' });
    const ck = t - this.coolAt;
    if (ck < 1.4) text(c, `+${REFUEL} cool-off`, tx + 16, ty + th * 0.4 - ck * 30, 13, '#4CC9F0', { weight: 700, align: 'left', alpha: 1 - ck / 1.4 });

    // the pad
    const px = w / 2, py = h * 0.84, pr = Math.min(w * 0.2, h * 0.095) * (1 - this.press * 0.08);
    glow(c, px, py, pr * 2.2, hot ? '#FF6A3D' : me.color, this.down ? 0.9 : 0.35);
    const pg = c.createRadialGradient(px - pr * 0.3, py - pr * 0.4, pr * 0.1, px, py, pr);
    pg.addColorStop(0, '#ffffff');
    pg.addColorStop(0.4, hot ? '#FF9F1C' : me.color);
    pg.addColorStop(1, hot ? '#a3270f' : rgba(me.color, 0.6));
    c.fillStyle = pg;
    c.beginPath();
    c.arc(px, py, pr, 0, TAU);
    c.fill();
    if (s.ph === 'ready') ring(c, px, py, pr + 10, (s.ends - now) / READY, '#fff', 4);
    text(c, this.down || s.hold.includes(ctx.me) ? 'HOLDING' : 'HOLD', px, py, pr * 0.32, '#1b1030', { weight: 700 });

    scoreRow(c, ctx, s.scores, h - 34, w);
    vignette(c, w, h, 0.4);
    banner(c, w, h * 0.5, this.bannerText, (t - this.bannerAt) / 1.4, '#fff', 40);
    void easeOut;
    void easeBack;
    void P;
  }
}

export const pulseAuction: GameDef = {
  id: 'pulse',
  name: 'Pulse Auction',
  min: 3,
  max: 8,
  kind: 'Bluff',
  blurb: 'Hold to bid on 8 lots. Holding burns secret heat. Last thumb down wins.',
  how: ['Hold the pad to bid. Last thumb still down wins the lot', 'Holding burns heat; nobody sees yours. Losers cool off +12', 'Leftover heat scores at the end. Final lot is doubled'],
  accent: '#FF9F1C',
  host: () => new PulseHost(),
  view: () => new PulseView(),
};
