// Pulse Auction: eight lots. Everyone holds a thumb down to bid; holding burns your heat.
// The last thumb still down wins the lot. You cannot see anyone else's heat.
// Everyone who misses a lot cools off and gets heat back; leftover heat scores at the end. The last lot is doubled.

import { TAU, clamp, easeBack, easeOut, mix, type C2D } from '../render/draw.ts';
import { PRINT, ROUND, halftone, ink, paper, riso, say } from '../render/theme.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { playerById, pointer, scoreRow } from './kit.ts';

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

// Print look (risograph): cream paper, flat ink, halftone shading, overprint and a slipped second plate.
const KIND_COL = [PRINT.yellow, PRINT.blue, PRINT.pink, PRINT.teal];
const MYST = PRINT.ink;

/** Cached paper: cream with grain, registration marks and a faint halftone band; a pink-washed copy while you bid. */
const bgCache = new Map<string, HTMLCanvasElement | null>();
function paperBg(c: C2D, w: number, h: number, hot: boolean): void {
  const key = `${w}x${h}|${hot ? 1 : 0}`;
  let cv = bgCache.get(key);
  if (cv === undefined) {
    if (typeof document === 'undefined') cv = null;
    else {
      if (bgCache.size > 6) bgCache.clear();
      const el = document.createElement('canvas') as HTMLCanvasElement;
      el.width = Math.ceil(w * 2);
      el.height = Math.ceil(h * 2);
      const g = el.getContext('2d') as C2D | null;
      if (g) {
        g.scale(2, 2);
        paper(g, w, h, PRINT.paper);
        // a printed band behind the lot, toned in the plate colour
        g.save();
        g.beginPath();
        g.rect(0, h * 0.17, w, h * 0.37);
        riso(g, hot ? 'rgba(255,79,163,0.30)' : 'rgba(31,111,208,0.10)', hot ? PRINT.pink : 'rgba(31,111,208,0.35)');
        g.restore();
        // registration marks in the corners, like a riso proof
        g.strokeStyle = PRINT.ink;
        g.lineWidth = 1.2;
        for (const [x, y] of [[14, 96], [w - 14, 96], [14, h - 60], [w - 14, h - 60]]) {
          g.beginPath();
          g.arc(x, y, 5, 0, TAU);
          g.moveTo(x - 9, y);
          g.lineTo(x + 9, y);
          g.moveTo(x, y - 9);
          g.lineTo(x, y + 9);
          g.stroke();
        }
      }
      cv = g ? el : null;
    }
    bgCache.set(key, cv);
  }
  if (cv) c.drawImage(cv, 0, 0, w, h);
  else {
    c.fillStyle = PRINT.paper;
    c.fillRect(0, 0, w, h);
  }
}

/** A printed poster shape for a lot kind: circle, triangle, square, diamond. */
function lotShape(c: C2D, x: number, y: number, r: number, kind: number): void {
  c.beginPath();
  if (kind === 0) c.arc(x, y, r, 0, TAU);
  else if (kind === 1) {
    c.moveTo(x, y - r * 1.1);
    c.lineTo(x + r * 1.05, y + r * 0.8);
    c.lineTo(x - r * 1.05, y + r * 0.8);
    c.closePath();
  } else if (kind === 2) c.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7);
  else {
    c.moveTo(x, y - r * 1.15);
    c.lineTo(x + r * 0.9, y);
    c.lineTo(x, y + r * 1.15);
    c.lineTo(x - r * 0.9, y);
    c.closePath();
  }
}

/** Riso fill: flat colour multiplied, then fine halftone dots only on the lower-right shadow side of the path. */
function risoFill(c: C2D, col: string, shadeCol: string, sx: number, sy: number, r: number): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.fillStyle = col;
  c.fill();
  c.clip();
  const p = halftone(c, shadeCol, 5, 0.26);
  if (p) {
    c.fillStyle = p;
    c.beginPath();
    c.arc(sx + r * 0.55, sy + r * 0.6, r * 1.05, 0, TAU);
    c.fill();
  }
  c.restore();
}

/** Two-plate riso print of the current path builder: slipped pink plate first, then the colour with halftone shade. */
function twoPlate(c: C2D, draw: (dx: number, dy: number) => void, col: string, shade: string, slip: number, slipCol = PRINT.pink, at: [number, number, number] = [0, 0, 0]): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  draw(slip, slip * 0.7);
  c.fillStyle = slipCol;
  c.fill();
  c.restore();
  c.fillStyle = PRINT.paper;
  draw(0, 0);
  c.fill();
  risoFill(c, col, shade, at[0], at[1], at[2]);
}

/** A printed player blot: slipped plate, flat ink, halftone underside, two ink eyes. */
function blot(c: C2D, x: number, y: number, r: number, col: string, t: number, seed: number, o: { alpha?: number; open?: boolean } = {}): void {
  c.save();
  c.globalAlpha = o.alpha ?? 1;
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.fillStyle = PRINT.yellow;
  c.beginPath();
  c.arc(x + r * 0.22, y + r * 0.16, r, 0, TAU);
  c.fill();
  c.restore();
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fillStyle = PRINT.paper;
  c.fill();
  risoFill(c, col, PRINT.ink, x + r * 0.35, y + r * 0.45, r * 0.8);
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.lineWidth = Math.max(1.5, r * 0.1);
  c.strokeStyle = PRINT.ink;
  c.stroke();
  const blink = Math.sin(t * 1.7 + seed * 3) > 0.985;
  c.fillStyle = PRINT.ink;
  for (const s of [-1, 1]) {
    c.beginPath();
    c.ellipse(x + s * r * 0.32, y - r * 0.12, r * 0.11, blink ? r * 0.03 : r * 0.16, 0, 0, TAU);
    c.fill();
  }
  c.beginPath();
  if (o.open) c.ellipse(x, y + r * 0.35, r * 0.15, r * 0.18, 0, 0, TAU);
  else c.ellipse(x, y + r * 0.34, r * 0.22, r * 0.07, 0, 0, TAU);
  c.fill();
  c.restore();
}

/** Stamped words: land big, settle, a pink copy slides into line behind. k is the age 0..1. */
function stamp(c: C2D, w: number, y: number, s: string, k: number, size = 40): void {
  if (k < 0 || k > 1 || !s) return;
  const inK = clamp(k / 0.22, 0, 1), outK = k > 0.8 ? (k - 0.8) / 0.2 : 0;
  const sc = 1.7 - 0.7 * easeBack(inK);
  c.font = `700 ${size}px ${ROUND}`;
  const tw = c.measureText(s).width + 40;
  if (tw > w * 0.9) size *= (w * 0.9) / tw;
  c.font = `700 ${size}px ${ROUND}`;
  const bw = Math.min(w * 0.94, c.measureText(s).width + size * 1.1), bh = size * 1.55;
  c.save();
  c.globalAlpha = 1 - outK;
  c.translate(w / 2, y);
  c.rotate(-0.04);
  c.scale(sc, sc);
  // the strip of paper the words are stamped on
  c.beginPath();
  c.rect(-bw / 2, -bh / 2, bw, bh);
  c.fillStyle = PRINT.paper;
  c.fill();
  c.lineWidth = 3;
  c.strokeStyle = PRINT.ink;
  c.stroke();
  const slide = (1 - easeOut(clamp((k - 0.08) / 0.3, 0, 1))) * 40 + 4;
  c.save();
  c.globalCompositeOperation = 'multiply';
  say(c, s, slide, 3, size, PRINT.pink, { font: ROUND, caps: false });
  c.restore();
  say(c, s, 0, 0, size, PRINT.ink, { font: ROUND, caps: false });
  c.restore();
}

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
  private lotAt = -9;
  private lastLot = -1;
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
    if (this.s.lot !== this.lastLot) {
      this.lastLot = this.s.lot;
      this.lotAt = this.t;
    }
  }
  ev(d: unknown): void {
    const e = d as { e: string; id: number; v: number; n: number; empty?: number; m?: number };
    const t = this.t;
    if (e.e === 'go') {
      this.bannerText = e.n ? 'go!' : 'nobody held';
      this.bannerAt = t;
      this.ctx.sound.countdown(true);
      this.ctx.fx.flash(PRINT.yellow, 0.2);
    } else if (e.e === 'out') {
      this.outAt.set(e.id, t);
      this.ctx.sound.pop(e.id === this.ctx.me ? 0.7 : 1.2);
      if (e.id === this.ctx.me && e.empty) {
        this.bannerText = 'out of heat';
        this.bannerAt = t;
      }
    } else if (e.e === 'won') {
      const cx = this.w / 2, cy = this.h * 0.36;
      if (e.id !== this.ctx.me) this.coolAt = t;
      if (e.id >= 0) {
        const p = playerById(this.ctx, e.id), col = ink(p.color);
        this.bannerText = e.id === this.ctx.me ? (e.v < 0 ? `ouch, ${e.v}` : `you win +${e.v}`) : `${p.name} wins`;
        this.ctx.fx.burst(cx, cy, col, 30, 300);
        this.ctx.fx.ringAt(cx, cy, PRINT.ink, 150, { width: 6 });
        this.ctx.fx.slowmo(0.35, 380);
        this.ctx.fx.shake(e.id === this.ctx.me ? 8 : 4);
        if (e.id === this.ctx.me) (e.v >= 0 ? this.ctx.sound.win() : this.ctx.sound.lose());
        else this.ctx.sound.coin();
      } else {
        this.bannerText = 'no winner';
        this.ctx.sound.bad();
      }
      this.bannerAt = t;
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.w = w;
    this.h = h;
    this.t = t;
    const s = this.s, ctx = this.ctx, me = playerById(ctx, ctx.me), meInk = ink(me.color);
    const hot = s?.ph === 'bid' && s.hold.includes(ctx.me);
    paperBg(c, w, h, !!hot);
    if (!s) return;
    this.press = mix(this.press, this.down ? 1 : 0, 1 - Math.exp(-18 * dt));
    this.heatShown = mix(this.heatShown, s.heat, 1 - Math.exp(-10 * dt));
    const now = ctx.clock();

    // lots across the top: a strip of small riso posters
    const lw = Math.min(50, (w - 40) / LOTS - 9);
    s.lots.forEach((l, i) => {
      const x = w / 2 + (i - (LOTS - 1) / 2) * (lw + 9), cur = i === s.lot;
      const y = 50 + (cur ? -3 + Math.sin(t * 3) * 1.5 : 0);
      const col = l.m ? MYST : KIND_COL[l.k];
      const done = i < s.lot || (cur && s.ph === 'won');
      c.save();
      if (done && !cur) c.globalAlpha = 0.55;
      twoPlate(c, (dx, dy) => {
        c.beginPath();
        c.rect(x - lw / 2 + dx, y - lw / 2 + dy, lw, lw);
      }, l.m ? '#D9D4E8' : col, PRINT.ink, 3, PRINT.pink, [x + lw * 0.2, y + lw * 0.2, lw * 0.4]);
      c.lineWidth = cur ? 3 : 1.5;
      c.strokeStyle = PRINT.ink;
      c.beginPath();
      c.rect(x - lw / 2, y - lw / 2, lw, lw);
      c.stroke();
      if (l.w >= 0) blot(c, x, y + 1, lw * 0.3, ink(playerById(ctx, l.w).color), t, i);
      else say(c, l.v === null ? '?' : String(l.v), x, y + 1, lw * 0.44, l.v !== null && l.v < 0 ? PRINT.pink : PRINT.ink, { font: ROUND, caps: false });
      if (l.w === -1) {
        // nobody took it: struck through
        c.lineWidth = 3;
        c.strokeStyle = PRINT.ink;
        c.beginPath();
        c.moveTo(x - lw * 0.35, y + lw * 0.3);
        c.lineTo(x + lw * 0.35, y - lw * 0.3);
        c.stroke();
      }
      c.restore();
      if (i === LOTS - 1) {
        c.beginPath();
        c.rect(x + lw / 2 - 16, y + lw / 2 - 8, 22, 15);
        c.fillStyle = PRINT.ink;
        c.fill();
        say(c, 'x2', x + lw / 2 - 5, y + lw / 2, 11, PRINT.yellow, { font: ROUND, caps: false });
      }
      if (cur) {
        c.fillStyle = PRINT.ink;
        c.fillRect(x - lw / 2, y + lw / 2 + 6, lw, 4);
      }
    });

    // the current lot: a big riso poster that stamps in, its plates slipping further as the bidding heats up
    const lot = s.lots[s.lot], cx = w / 2, cy = h * 0.36, R = Math.min(w, h) * 0.13;
    const col = lot.m ? PRINT.pink : KIND_COL[lot.k];
    const intensity = s.ph === 'bid' ? clamp((now - s.since) / 6000, 0, 1) : 0;
    const inK = clamp((t - this.lotAt) / 0.45, 0, 1);
    const sc = 0.4 + 0.6 * easeBack(inK);
    const shake = intensity * 3;
    const jx = Math.sin(t * 37) * shake, jy = Math.cos(t * 29) * shake;
    const bob = Math.sin(t * 2) * 4;
    const slip = 8 + intensity * 7 + Math.sin(t * 5) * 1.5;
    // poster sheet
    const pw = R * 2.9, ph = R * 3.15, top = cy - R * 1.55;
    c.save();
    c.translate(cx + jx, cy + jy + bob);
    c.rotate(-0.025 + Math.sin(t * 0.9) * 0.012);
    c.scale(sc, sc);
    c.translate(-cx, -cy);
    c.fillStyle = PRINT.ink;
    c.fillRect(cx - pw / 2 + 6, top + 6, pw, ph);
    c.fillStyle = PRINT.paper;
    c.fillRect(cx - pw / 2, top, pw, ph);
    c.lineWidth = 3;
    c.strokeStyle = PRINT.ink;
    c.strokeRect(cx - pw / 2, top, pw, ph);
    // poster header strip
    c.fillStyle = col === PRINT.yellow ? PRINT.blue : PRINT.ink;
    c.fillRect(cx - pw / 2, top, pw, R * 0.42);
    say(c, lot.m ? 'mystery lot' : s.lot === LOTS - 1 ? 'final lot' : `lot ${s.lot + 1}`, cx, top + R * 0.22, R * 0.24, PRINT.paper, { font: ROUND, caps: false });
    const won = s.ph === 'won' && s.winner >= 0;
    if (!won) {
      if (lot.m) {
        twoPlate(c, (dx, dy) => lotShape(c, cx + dx, cy - R * 0.05 + dy, R * 0.82, 0), PRINT.pink, PRINT.ink, slip, PRINT.blue, [cx, cy, R * 0.82]);
        say(c, '?', cx, cy - R * 0.02, R * 1.1, PRINT.ink, { font: ROUND, caps: false });
      } else {
        twoPlate(c, (dx, dy) => lotShape(c, cx + dx, cy - R * 0.05 + dy, R * 0.82, lot.k), col, PRINT.ink, slip, col === PRINT.pink ? PRINT.yellow : PRINT.pink, [cx, cy, R * 0.82]);
        lotShape(c, cx, cy - R * 0.05, R * 0.82, lot.k);
        c.lineWidth = 2.5;
        c.strokeStyle = PRINT.ink;
        c.stroke();
      }
    } else {
      const wp = playerById(ctx, s.winner);
      blot(c, cx, cy - R * 0.05, R * 0.8, ink(wp.color), t, s.winner, { open: true });
    }
    const vStr = lot.v === null ? '?' : (lot.v > 0 ? '+' : '') + lot.v;
    say(c, vStr, cx + 4, cy + R * 1.2 + 4, R * 0.62, PRINT.pink, { font: ROUND, caps: false });
    say(c, vStr, cx, cy + R * 1.2, R * 0.62, lot.v !== null && lot.v < 0 ? PRINT.pink : PRINT.ink, { font: ROUND, caps: false });
    c.restore();
    const last = s.lot === LOTS - 1;
    const sub = lot.m ? 'mystery lot: could be good, could be bad' : last ? 'final lot: double value' : `lot ${s.lot + 1} of ${LOTS}`;
    if (last && !lot.m) {
      c.font = `700 15px ${ROUND}`;
      const sw = c.measureText(sub).width + 22;
      c.fillStyle = PRINT.yellow;
      c.fillRect(w / 2 - sw / 2, cy + R * 2.0 - 12, sw, 24);
    }
    say(c, sub, w / 2, cy + R * 2.0, 15, PRINT.ink, { font: ROUND, caps: false });

    // everyone in a row: printed blots that lift and give off heat strips while their thumb is down
    const ps = ctx.players, gap = Math.min(64, (w - 30) / ps.length), rowY = h * 0.6;
    ps.forEach((p, i) => {
      const x = w / 2 + (i - (ps.length - 1) / 2) * gap, on = s.hold.includes(p.id);
      const outK = this.outAt.has(p.id) ? clamp((t - this.outAt.get(p.id)!) / 0.4, 0, 1) : 1;
      const y = rowY - (on ? 6 + Math.sin(t * 12 + i) * 2 : 0) + (1 - outK) * -14;
      const r = Math.min(17, gap * 0.3);
      if (on) {
        // three heat strips rising off the bidder
        c.save();
        c.globalCompositeOperation = 'multiply';
        for (let k = 0; k < 3; k++) {
          const ph = (t * 1.6 + k / 3 + i * 0.17) % 1;
          c.fillStyle = k === 1 ? PRINT.pink : PRINT.yellow;
          c.fillRect(x - r * 0.75 + k * r * 0.6 - 2, y - r - 6 - ph * 22, 5, 10 * (1 - ph) + 3);
        }
        c.restore();
      }
      blot(c, x, y, r, ink(p.color), t, i, { alpha: on ? 1 : 0.4, open: on });
      say(c, p.id === ctx.me ? 'you' : p.name.slice(0, 7), x, rowY + 28, 12, on ? PRINT.ink : 'rgba(28,26,51,0.5)', { font: ROUND, caps: false });
    });

    // phase line
    let line = '';
    if (s.ph === 'ready') {
      const left = Math.max(0, Math.ceil((s.ends - now) / 1000));
      line = this.down ? `holding… bidding starts in ${left}` : `put your thumb on the pad to bid (${left})`;
    } else if (s.ph === 'bid') line = hot ? `keep holding! ${s.hold.length - 1} still against you` : `${s.hold.length} still holding`;
    else if (s.winner >= 0) line = `${s.winner === ctx.me ? 'you' : playerById(ctx, s.winner).name} took lot ${s.lot + 1}`;
    if (line) {
      c.font = `700 16px ${ROUND}`;
      const lw2 = Math.min(w - 16, c.measureText(line).width + 26);
      c.fillStyle = PRINT.ink;
      c.fillRect(w / 2 - lw2 / 2, h * 0.68 - 15, lw2, 30);
      say(c, line, w / 2, h * 0.68, 16, PRINT.paper, { font: ROUND, caps: false });
    }

    // own heat: a printed strip that empties as you burn
    const tx = 30, ty = h * 0.74, th = h * 0.15, hk = clamp(this.heatShown / 100, 0, 1);
    c.fillStyle = PRINT.paper;
    c.fillRect(tx - 11, ty, 22, th);
    if (hk > 0) {
      twoPlate(c, (dx, dy) => {
        c.beginPath();
        c.rect(tx - 11 + dx * 0.5, ty + th * (1 - hk) + dy * 0.5, 22, th * hk);
      }, hk < 0.25 ? PRINT.pink : PRINT.yellow, PRINT.pink, 6, hk < 0.25 ? PRINT.yellow : PRINT.pink, [tx + 4, ty + th * 0.5, th * 0.5]);
    }
    c.lineWidth = 2.5;
    c.strokeStyle = PRINT.ink;
    c.strokeRect(tx - 11, ty, 22, th);
    c.lineWidth = 1.5;
    for (let k = 1; k < 4; k++) {
      c.beginPath();
      c.moveTo(tx + 11, ty + (th * k) / 4);
      c.lineTo(tx + 5, ty + (th * k) / 4);
      c.stroke();
    }
    say(c, `${Math.round(this.heatShown)}`, tx, ty - 13, 15, PRINT.ink, { font: ROUND, caps: false });
    say(c, 'heat', tx, ty + th + 12, 12, PRINT.ink, { font: ROUND, caps: false });
    say(c, `+${Math.floor(s.heat / HEAT_PER_POINT)} pts at end`, tx - 18, ty + th + 28, 11, PRINT.blue, { font: ROUND, caps: false, align: 'left' });

    // the pad: a big rubber stamp. Pressing it squashes the stamp and pulls its plates into register.
    const px = w / 2, py = h * 0.84, pr0 = Math.min(w * 0.2, h * 0.095), pr = pr0 * (1 - this.press * 0.08);
    const holding = this.down || s.hold.includes(ctx.me);
    const padCol = hot ? PRINT.pink : meInk;
    const padSlip = 9 * (1 - this.press) + (hot ? Math.sin(t * 20) * 2 : 0);
    // hard printed shadow of the stamp block
    c.fillStyle = PRINT.ink;
    c.beginPath();
    c.arc(px + 6 * (1 - this.press), py + 7 * (1 - this.press), pr, 0, TAU);
    c.fill();
    twoPlate(c, (dx, dy) => {
      c.beginPath();
      c.arc(px - dx * 0.6, py - dy * 0.6, pr, 0, TAU);
    }, padCol, PRINT.ink, padSlip, hot ? PRINT.yellow : PRINT.pink, [px, py, pr]);
    c.beginPath();
    c.arc(px, py, pr, 0, TAU);
    c.lineWidth = 5;
    c.strokeStyle = PRINT.ink;
    c.stroke();
    c.beginPath();
    c.arc(px, py, pr * 0.72, 0, TAU);
    c.lineWidth = 2;
    c.stroke();
    if (s.ph === 'ready') {
      const k = clamp((s.ends - now) / READY, 0, 1);
      c.lineWidth = 7;
      c.lineCap = 'butt';
      c.strokeStyle = PRINT.ink;
      c.beginPath();
      c.arc(px, py, pr + 13, -Math.PI / 2, -Math.PI / 2 + TAU * k);
      c.stroke();
    }
    c.font = `700 ${pr * 0.34}px ${ROUND}`;
    const label = holding ? 'holding' : 'hold';
    const lbw = c.measureText(label).width + 18;
    c.fillStyle = PRINT.paper;
    c.fillRect(px - lbw / 2, py - pr * 0.24, lbw, pr * 0.48);
    say(c, label, px, py + 1, pr * 0.34, PRINT.ink, { font: ROUND, caps: false });

    const ck = t - this.coolAt;
    if (ck < 1.4) {
      c.save();
      c.globalAlpha = 1 - ck / 1.4;
      const cy2 = ty + th * 0.4 - ck * 30;
      c.font = `700 14px ${ROUND}`;
      c.fillStyle = PRINT.paper;
      c.fillRect(tx + 14, cy2 - 11, c.measureText(`+${REFUEL} cool-off`).width + 10, 22);
      say(c, `+${REFUEL} cool-off`, tx + 19, cy2, 14, PRINT.teal, { font: ROUND, caps: false, align: 'left' });
      c.restore();
    }

    scoreRow(c, ctx, s.scores, h - 34, w);
    stamp(c, w, h * 0.25, this.bannerText, (t - this.bannerAt) / 1.4, 40);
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
