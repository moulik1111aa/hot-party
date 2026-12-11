// Lantern Hunt: catch fireflies in a dark meadow. Your lantern lets you see, and lets everyone see you.
// Switch it off to vanish (only your eyes glow up close), but then you're nearly blind. Pounce to steal:
// more from the dark (an ambush) and more from the leader, whose crown shows from further away.
// The last 15 seconds are the Swarm: golden fireflies pour in and every catch counts double.

import { TAU, clamp, hash, mix, type C2D } from '../render/draw.ts';
import { BLUE, HEAD, grid, ink } from '../render/theme.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx, tieLine } from './api.ts';
import { DELAY, Interp, Stick, banner, lerpById, playerById, pointer, scoreRow, timeBar } from './kit.ts';

const MOON_RES = 1.5;
const SIZE = 900, R = 18, SPEED = 200, DARK_SPEED = 230, LIT = 210, DIM = 80, ROUND_MS = 70000;
const DASH_MS = 230, DASH_SPEED = 720, COOLDOWN = 3000, STUN = 1500, FLIES = 16;
const SWARM_MS = 15000, CAP = 5, LEAD_CAP = 8, AMBUSH = 2, CROWN_SEEN = 190;

export interface Rock { x: number; y: number; r: number }
/** The meadow's rocks, the same on every screen because it comes from the game's seed. */
export function meadow(seed: number): Rock[] {
  const r = rng(seed ^ 0x5a17), rocks: Rock[] = [];
  for (let i = 0; i < 400 && rocks.length < 13; i++) {
    const k = { x: 90 + r() * (SIZE - 180), y: 90 + r() * (SIZE - 180), r: 26 + r() * 34 };
    if (rocks.every((o) => Math.hypot(o.x - k.x, o.y - k.y) > o.r + k.r + 70)) rocks.push(k);
  }
  return rocks;
}

interface Pl { id: number; x: number; y: number; mx: number; my: number; fx: number; fy: number; on: boolean; bat: number; cd: number; stun: number; dash: number; score: number; amb?: boolean }
interface Fly { id: number; x: number; y: number; g: number }
interface SP { id: number; x: number; y: number; on: number; dim: number; dash: number; stun: number }
/** lead: the one player ahead of everyone (-1 if tied or nobody scored). swarm: 1 in the last 15 s. */
interface Snap { ends: number; lead: number; swarm: number; me: { x: number; y: number; on: boolean; bat: number; cd: number; stun: number }; ps: SP[]; ff: Fly[]; scores: Record<number, number> }

class LanternHost implements HostGame {
  private api!: HostApi;
  private r!: () => number;
  private ps = new Map<number, Pl>();
  private rocks: Rock[] = [];
  private flies: Fly[] = [];
  private fid = 0;
  private ends = 0;
  private nextGold = 0;
  private swarm = false;
  private finished = false;

  /** The one player strictly ahead of all others, or -1. */
  private leader(): number {
    let best = -1, top = 0, tie = false;
    for (const p of this.ps.values()) {
      if (p.score > top) [best, top, tie] = [p.id, p.score, false];
      else if (p.score === top && top > 0) tie = true;
    }
    return tie ? -1 : best;
  }

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.r = rng(seed);
    this.rocks = meadow(seed);
    players.forEach((id, i) => {
      const a = (i / players.length) * TAU;
      this.ps.set(id, { id, x: SIZE / 2 + Math.cos(a) * 300, y: SIZE / 2 + Math.sin(a) * 300, mx: 0, my: 0, fx: -Math.cos(a), fy: -Math.sin(a), on: true, bat: 100, cd: 0, stun: 0, dash: 0, score: 0 });
    });
    for (let i = 0; i < FLIES; i++) this.flies.push(this.spawn(0));
    this.ends = api.now() + ROUND_MS;
    this.nextGold = api.now() + 12000;
  }

  private free(x: number, y: number, pad: number): boolean {
    return this.rocks.every((k) => Math.hypot(k.x - x, k.y - y) > k.r + pad);
  }
  private spawn(g: number): Fly {
    for (let i = 0; i < 50; i++) {
      const x = 40 + this.r() * (SIZE - 80), y = 40 + this.r() * (SIZE - 80);
      if (this.free(x, y, 24) && [...this.ps.values()].every((p) => Math.hypot(p.x - x, p.y - y) > 120)) return { id: ++this.fid, x, y, g };
    }
    return { id: ++this.fid, x: SIZE / 2, y: SIZE / 2, g };
  }

  input(pid: number, d: unknown): void {
    const p = this.ps.get(pid), m = d as { mx?: number; my?: number; lamp?: boolean; pounce?: boolean };
    if (!p || !m) return;
    if (typeof m.mx === 'number' && typeof m.my === 'number') {
      const l = Math.hypot(m.mx, m.my);
      p.mx = l > 1 ? m.mx / l : m.mx;
      p.my = l > 1 ? m.my / l : m.my;
      if (l > 0.2) {
        p.fx = m.mx / l;
        p.fy = m.my / l;
      }
    }
    if (typeof m.lamp === 'boolean' && (!m.lamp || p.bat > 8)) p.on = m.lamp;
    const now = this.api.now();
    if (m.pounce && now >= p.cd && now >= p.stun) {
      p.dash = now + DASH_MS;
      p.cd = now + COOLDOWN;
      p.amb = !p.on;
      this.api.emit({ e: 'dash', id: pid });
    }
  }

  tick(dt: number, now: number): void {
    if (this.finished) return;
    if (now >= this.ends) {
      this.finished = true;
      return;
    }
    const s = dt; // seconds
    for (const p of this.ps.values()) {
      // battery: drains while lit, refills in the dark
      p.bat = clamp(p.bat + (p.on ? -11 : 16) * s, 0, 100);
      if (p.on && p.bat <= 0) {
        p.on = false;
        this.api.to(p.id, { e: 'flat' });
      }
      let vx = 0, vy = 0;
      if (now < p.stun) {
        /* dazed */
      } else if (now < p.dash) {
        vx = p.fx * DASH_SPEED;
        vy = p.fy * DASH_SPEED;
      } else {
        const sp = p.on ? SPEED : DARK_SPEED;
        vx = p.mx * sp;
        vy = p.my * sp;
      }
      p.x = clamp(p.x + vx * s, R, SIZE - R);
      p.y = clamp(p.y + vy * s, R, SIZE - R);
      for (const k of this.rocks) {
        const dx = p.x - k.x, dy = p.y - k.y, d = Math.hypot(dx, dy), min = k.r + R;
        if (d < min && d > 0.01) {
          p.x = k.x + (dx / d) * min;
          p.y = k.y + (dy / d) * min;
          if (now < p.dash) p.dash = now; // a pounce into a rock ends it
        }
      }
    }
    // pounces that land: half their fireflies, up to 5 (8 from the leader), +2 for an ambush from the dark
    const lead = this.leader();
    for (const a of this.ps.values()) {
      if (now >= a.dash) continue;
      for (const b of this.ps.values()) {
        if (a === b || now < b.stun || Math.hypot(a.x - b.x, a.y - b.y) > R * 2.3) continue;
        if (now < b.dash) {
          // two pounces meet head on: both bounce off, nobody steals
          a.dash = b.dash = now;
          this.api.emit({ e: 'clash', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
          break;
        }
        const crown = b.id === lead, amb = !!a.amb;
        const n = Math.min(b.score, Math.min(crown ? LEAD_CAP : CAP, Math.ceil(b.score / 2)) + (amb ? AMBUSH : 0));
        b.score -= n;
        a.score += n;
        b.stun = now + STUN;
        a.dash = now;
        this.api.emit({ e: 'pounce', a: a.id, b: b.id, n, x: b.x, y: b.y, amb: amb ? 1 : 0, crown: crown ? 1 : 0 });
        break;
      }
    }
    // fireflies drift and get caught
    if (!this.swarm && now >= this.ends - SWARM_MS) {
      // the Swarm: three golden fireflies at once, and every catch counts double from here
      this.swarm = true;
      for (let i = 0; i < 3; i++) this.flies.push(this.spawn(1));
      this.nextGold = now + 6000;
      this.api.emit({ e: 'swarm' });
    }
    if (now >= this.nextGold) {
      this.nextGold = now + (this.swarm ? 6000 : 15000);
      this.flies.push(this.spawn(1));
      if (!this.swarm) this.api.emit({ e: 'gold' });
    }
    for (let i = this.flies.length - 1; i >= 0; i--) {
      const f = this.flies[i];
      f.x = clamp(f.x + Math.sin(now / 700 + f.id) * 14 * s, 30, SIZE - 30);
      f.y = clamp(f.y + Math.cos(now / 900 + f.id * 1.7) * 14 * s, 30, SIZE - 30);
      for (const p of this.ps.values()) {
        if (now < p.stun || Math.hypot(p.x - f.x, p.y - f.y) > R + 16) continue;
        const v = (f.g ? 3 : 1) * (this.swarm ? 2 : 1);
        p.score += v;
        this.api.emit({ e: 'catch', id: p.id, x: f.x, y: f.y, v });
        if (f.g) this.flies.splice(i, 1);
        else this.flies[i] = this.spawn(0);
        break;
      }
    }
  }

  snapshot(pid: number): Snap {
    const me = this.ps.get(pid)!, now = this.api.now();
    const lit = [...this.ps.values()].filter((p) => p.on);
    const lead = this.leader();
    const ps: SP[] = [];
    for (const p of this.ps.values()) {
      if (p.id === pid) continue;
      const d = Math.hypot(p.x - me.x, p.y - me.y);
      // a lit player is seen by all; an unlit one only up close, or inside someone else's light
      const inLight = lit.some((l) => l !== p && Math.hypot(l.x - p.x, l.y - p.y) < LIT * 0.8);
      // the leader's crown glints in the dark: seen from further away
      if (p.on || d < DIM + 20 || inLight || (p.id === lead && d < CROWN_SEEN)) ps.push({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), on: p.on ? 1 : 0, dim: !p.on && !inLight ? 1 : 0, dash: now < p.dash ? 1 : 0, stun: now < p.stun ? 1 : 0 });
    }
    const sight = me.on ? LIT : DIM;
    const ff = this.flies.filter((f) => Math.hypot(f.x - me.x, f.y - me.y) < sight + 10 || lit.some((l) => Math.hypot(l.x - f.x, l.y - f.y) < LIT)).map((f) => ({ id: f.id, x: Math.round(f.x), y: Math.round(f.y), g: f.g }));
    return {
      ends: this.ends, lead, swarm: this.swarm ? 1 : 0,
      me: { x: Math.round(me.x), y: Math.round(me.y), on: me.on, bat: Math.round(me.bat), cd: Math.max(0, me.cd - now), stun: now < me.stun ? 1 : 0 },
      ps, ff,
      scores: Object.fromEntries([...this.ps.values()].map((p) => [p.id, p.score])),
    };
  }

  done() {
    if (!this.finished) return null;
    const scores = new Map([...this.ps.values()].map((p) => [p.id, p.score]));
    const ranks = rankByScore(scores), best = ranks[0];
    const top = scores.get(best.id) ?? 0;
    return { ranks, line: top === 0 ? 'Nobody caught a firefly this time' : tieLine(ranks, this.api.name) ?? `${this.api.name(best.id)} caught the most light, with ${top} fireflies` };
  }
}

class LanternView implements View {
  /** The meadow's line work, drawn once: [quiet white lines, solid lit version]. */
  private art: [HTMLCanvasElement, HTMLCanvasElement] | null = null;
  private ctx!: ViewCtx;
  private interp = new Interp<Snap>();
  s: Snap | null = null;
  private stick!: Stick;
  private offs: (() => void)[] = [];
  private rocks: Rock[] = [];
  private t = 0;
  private w = 360;
  private h = 720;
  private lamp = true;
  private bannerText = '';
  private bannerAt = -9;
  private subText = '';
  private subAt = 0;
  private cam = { x: SIZE / 2, y: SIZE / 2 };
  private scale = 1;
  private trail = new Map<number, { x: number; y: number }[]>();

  private btn(which: 'lamp' | 'pounce') {
    return which === 'lamp' ? { x: 64, y: this.h - 96, r: 40 } : { x: this.w - 64, y: this.h - 96, r: 40 };
  }
  private hit(x: number, y: number, which: 'lamp' | 'pounce') {
    const b = this.btn(which);
    return Math.hypot(x - b.x, y - b.y) < b.r + 10;
  }

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.rocks = meadow(ctx.seed);
    this.stick = new Stick(ctx, 56, (x, y) => this.hit(x, y, 'lamp') || this.hit(x, y, 'pounce'));
    this.stick.attach(canvas);
    this.offs.push(pointer(canvas, {
      down: (x, y) => {
        if (this.hit(x, y, 'lamp')) this.toggle();
        else if (this.hit(x, y, 'pounce')) this.pounce();
      },
    }));
  }
  unmount(): void {
    this.stick.detach();
    this.offs.forEach((f) => f());
  }
  toggle(): void {
    if (!this.lamp || (this.s?.me.bat ?? 100) > 8) {
      this.lamp = !this.lamp;
      this.ctx.send({ lamp: this.lamp });
      this.ctx.sound.tap();
      this.ctx.sound.buzz(15);
    } else this.ctx.sound.bad();
  }
  pounce(): void {
    if ((this.s?.me.cd ?? 1) > 0) return this.ctx.sound.bad();
    this.ctx.send({ pounce: true });
    this.ctx.sound.whoosh();
    this.ctx.sound.buzz(25);
  }

  snap(d: unknown, at: number): void {
    const s = d as Snap;
    this.interp.push(s, at);
    this.lamp = s.me.on;
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; id: number; a: number; b: number; n: number; x: number; y: number; v: number; amb: number; crown: number };
    const { ctx } = this, me = ctx.me;
    const sx = (x: number) => (x - this.cam.x) * this.scale + this.w / 2, sy = (y: number) => (y - this.cam.y) * this.scale + this.h / 2;
    if (e.e === 'catch') {
      if (e.id === me) {
        ctx.fx.burst(sx(e.x), sy(e.y), e.v > 1 ? BLUE.yellow : BLUE.line, e.v > 1 ? 30 : 14, 160, { gravity: -40 });
        ctx.fx.float(`+${e.v}`, sx(e.x), sy(e.y) - 20, BLUE.yellow, e.v > 1 ? 30 : 22);
        e.v > 1 ? ctx.sound.win() : ctx.sound.coin();
      }
    } else if (e.e === 'pounce') {
      ctx.fx.ringAt(sx(e.x), sy(e.y), BLUE.line, 90);
      if (e.b === me) {
        ctx.fx.shake(14);
        ctx.fx.flash(BLUE.line, 0.2);
        ctx.sound.hit();
        ctx.sound.buzz(120);
        this.bannerText = e.n ? `${playerById(ctx, e.a).name} ${e.amb ? 'ambushed you' : 'stole'}: -${e.n}` : 'Pounced!';
        this.bannerAt = this.t;
      } else if (e.a === me) {
        ctx.fx.shake(7);
        ctx.fx.slowmo(0.35, 380);
        ctx.sound.pop();
        this.bannerText = e.n ? `${e.amb ? 'Ambush! ' : ''}${e.crown ? 'Crown hit! ' : ''}+${e.n}` : 'Got them!';
        this.bannerAt = this.t;
      }
    } else if (e.e === 'clash') {
      ctx.fx.ringAt(sx(e.x), sy(e.y), BLUE.yellow, 70);
      ctx.sound.bounce();
    } else if (e.e === 'swarm') {
      this.bannerText = 'The Swarm! Every catch ×2';
      this.bannerAt = this.t;
      ctx.fx.flash(BLUE.yellow, 0.25);
      ctx.sound.win();
    } else if (e.e === 'gold') {
      this.bannerText = 'A golden firefly appeared';
      this.bannerAt = this.t;
      ctx.sound.coin();
    } else if (e.e === 'flat') {
      this.bannerText = 'Lantern out of oil';
      this.bannerAt = this.t;
      ctx.sound.bad();
    }
  }

  /** The meadow as a blueprint: rocks as outlined stones with hatching, grass as tick marks, the fence with dimension lines. */
  private drawArt(solid: boolean): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const mc = document.createElement('canvas');
    mc.width = mc.height = SIZE * MOON_RES;
    const m = mc.getContext('2d') as C2D | null;
    if (!m) return null;
    m.scale(MOON_RES, MOON_RES);
    m.lineCap = 'round';
    m.lineJoin = 'round';
    // grass: three-stroke tufts on a fixed grid
    const cell = 34;
    m.strokeStyle = solid ? BLUE.line : 'rgba(255,255,255,.22)';
    m.lineWidth = solid ? 1.8 : 1;
    m.beginPath();
    for (let i = 0; i <= SIZE / cell; i++)
      for (let j = 0; j <= SIZE / cell; j++) {
        const hx = i * cell + hash(i * 97 + j) * cell, hy = j * cell + hash(j * 89 + i * 3) * cell;
        for (const o of [-4, 0, 4]) {
          m.moveTo(hx + o, hy);
          m.lineTo(hx + o * 1.5, hy - 9 - Math.abs(o));
        }
      }
    m.stroke();
    for (const k of this.rocks) {
      m.beginPath();
      for (let i = 0; i < 9; i++) {
        const an = (i / 9) * TAU, r2 = k.r * (0.86 + hash(i + k.x) * 0.14);
        i ? m.lineTo(k.x + Math.cos(an) * r2, k.y + Math.sin(an) * r2 * 0.85) : m.moveTo(k.x + Math.cos(an) * r2, k.y + Math.sin(an) * r2 * 0.85);
      }
      m.closePath();
      if (solid) {
        m.fillStyle = BLUE.line;
        m.fill();
        // navy hatching on the shaded side so the stone keeps its form
        m.save();
        m.clip();
        m.strokeStyle = BLUE.navy;
        m.lineWidth = 2;
        m.beginPath();
        for (let d = -k.r * 2; d < k.r * 2; d += 7) {
          m.moveTo(k.x + d, k.y + k.r);
          m.lineTo(k.x + d + k.r, k.y);
        }
        m.stroke();
        m.fillStyle = BLUE.line;
        m.beginPath();
        m.ellipse(k.x - k.r * 0.15, k.y - k.r * 0.2, k.r * 0.62, k.r * 0.5, 0, 0, TAU);
        m.fill();
        m.restore();
        m.strokeStyle = BLUE.navy;
        m.lineWidth = 2;
        m.beginPath();
        m.arc(k.x - k.r * 0.15, k.y - k.r * 0.2, k.r * 0.35, Math.PI * 1.1, Math.PI * 1.5);
        m.stroke();
      } else {
        m.fillStyle = BLUE.navy;
        m.fill();
        m.strokeStyle = 'rgba(255,255,255,.55)';
        m.lineWidth = 1.5;
        m.stroke();
        // a centre mark like a drawing's datum
        m.beginPath();
        m.moveTo(k.x - 5, k.y);
        m.lineTo(k.x + 5, k.y);
        m.moveTo(k.x, k.y - 5);
        m.lineTo(k.x, k.y + 5);
        m.stroke();
      }
    }
    // the fence: a double line with posts, and a dimension line along the top
    m.strokeStyle = solid ? BLUE.line : 'rgba(255,255,255,.6)';
    m.lineWidth = 2;
    m.strokeRect(0, 0, SIZE, SIZE);
    m.lineWidth = 1;
    m.strokeRect(8, 8, SIZE - 16, SIZE - 16);
    m.beginPath();
    for (let p = 0; p <= SIZE; p += 60) {
      for (const [x, y] of [[p, 0], [p, SIZE], [0, p], [SIZE, p]]) {
        m.moveTo(x - 4, y - 4);
        m.lineTo(x + 4, y + 4);
      }
    }
    m.stroke();
    return mc;
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, me = playerById(ctx, ctx.me), myInk = ink(me.color);
    this.stick.flush();
    const now = ctx.clock(), it = this.interp.at(now - DELAY), s = this.s;
    c.fillStyle = BLUE.navy;
    c.fillRect(0, 0, w, h);
    if (!it || !s) return;
    const k = clamp(it.k, 0, 1.5);
    const meX = mix(it.a.me.x, it.b.me.x, k), meY = mix(it.a.me.y, it.b.me.y, k);
    const ps = lerpById(it.a.ps, it.b.ps, k, ['x', 'y']), ff = lerpById(it.a.ff, it.b.ff, k, ['x', 'y']);
    this.scale = Math.min(w, h * 0.7) / 470;
    this.cam.x = mix(this.cam.x, meX, 1 - Math.exp(-10 * dt));
    this.cam.y = mix(this.cam.y, meY, 1 - Math.exp(-10 * dt));
    const sc = this.scale;
    // the fine blueprint grid, fixed to the meadow so it slides under the camera
    const step = 25 * sc;
    grid(c, w, h, step, BLUE.navy, BLUE.grid, BLUE.grid5, w / 2 - this.cam.x * sc, h / 2 - this.cam.y * sc);
    if (!this.art) {
      const a = this.drawArt(false), b = this.drawArt(true);
      if (a && b) this.art = [a, b];
    }
    c.save();
    c.translate(w / 2, h / 2);
    c.scale(sc, sc);
    c.translate(-this.cam.x, -this.cam.y);
    if (this.art) c.drawImage(this.art[0], 0, 0, SIZE, SIZE);

    // lantern light: a crisp circle where the drawing turns solid
    const lights: { x: number; y: number; r: number; lit: boolean; id: number }[] = [];
    lights.push({ x: meX, y: meY, r: (s.me.on ? LIT : DIM) * (1 + Math.sin(t * 9) * 0.01), lit: s.me.on, id: ctx.me });
    for (const p of ps) if (p.on) lights.push({ x: p.x, y: p.y, r: LIT * (1 + Math.sin(t * 9 + p.id) * 0.01), lit: true, id: p.id });
    for (const L of lights) {
      c.save();
      c.beginPath();
      c.arc(L.x, L.y, L.r, 0, TAU);
      c.clip();
      c.fillStyle = L.lit ? '#1D2E6B' : '#192860';
      c.fillRect(L.x - L.r, L.y - L.r, L.r * 2, L.r * 2);
      if (this.art) c.drawImage(this.art[L.lit ? 1 : 0], 0, 0, SIZE, SIZE);
      c.restore();
    }
    for (const L of lights) {
      c.strokeStyle = L.lit ? BLUE.yellow : BLUE.line;
      c.lineWidth = L.lit ? 2.5 : 1.5;
      if (!L.lit) c.setLineDash([6, 8]);
      c.beginPath();
      c.arc(L.x, L.y, L.r, 0, TAU);
      c.stroke();
      c.setLineDash([]);
      if (L.lit) {
        // a slow turning scale of ticks round the rim, like a protractor
        c.lineWidth = 1.5;
        c.beginPath();
        for (let i = 0; i < 36; i++) {
          const an = (i / 36) * TAU + t * 0.15 + L.id, ln = i % 3 === 0 ? 9 : 5;
          c.moveTo(L.x + Math.cos(an) * L.r, L.y + Math.sin(an) * L.r);
          c.lineTo(L.x + Math.cos(an) * (L.r - ln), L.y + Math.sin(an) * (L.r - ln));
        }
        c.stroke();
      }
    }

    // fireflies: yellow dots with tiny ticks that flicker round them
    c.lineCap = 'round';
    for (const f of ff) {
      const fy = f.y + Math.sin(t * 3 + f.id) * 5, r = f.g ? 6 : 3.5, flick = Math.sin(t * 6 + f.id * 2) > 0;
      c.fillStyle = BLUE.yellow;
      c.beginPath();
      c.arc(f.x, fy, r, 0, TAU);
      c.fill();
      c.strokeStyle = BLUE.yellow;
      c.lineWidth = f.g ? 2 : 1.5;
      c.beginPath();
      const n = f.g ? 8 : 4, off = flick ? 0 : Math.PI / n;
      for (let i = 0; i < n; i++) {
        const an = (i / n) * TAU + off;
        c.moveTo(f.x + Math.cos(an) * (r + 3), fy + Math.sin(an) * (r + 3));
        c.lineTo(f.x + Math.cos(an) * (r + (f.g ? 8 : 6)), fy + Math.sin(an) * (r + (f.g ? 8 : 6)));
      }
      c.stroke();
      if (f.g) {
        c.strokeStyle = BLUE.line;
        c.lineWidth = 1;
        c.beginPath();
        c.arc(f.x, fy, r + 12, 0, TAU);
        c.stroke();
      }
    }

    // other players: lit ones in full, unlit ones as two eyes in the dark
    for (const p of ps) {
      const pl = playerById(ctx, p.id), col = ink(pl.color);
      this.trailFor(c, p.id, p.x, p.y, p.dash === 1);
      if (p.id === s.lead) this.crown(c, p.x, p.y - (p.dim ? 18 : 30), t);
      if (p.dim) {
        for (const ex of [-7, 7]) {
          c.fillStyle = BLUE.yellow;
          c.strokeStyle = BLUE.line;
          c.lineWidth = 1.2;
          c.beginPath();
          c.ellipse(p.x + ex, p.y - 4, 3.2, 4.5 * (Math.sin(t * 2 + p.id * 3) > 0.96 ? 0.2 : 1), 0, 0, TAU);
          c.fill();
          c.stroke();
        }
      } else {
        this.figure(c, p.x, p.y, col, t, p.id, !!p.stun, p.on ? 1 : 0.75);
        if (p.on) this.lanternAt(c, p.x + 16, p.y - 10, t);
        if (p.stun) this.stunned(c, p.x, p.y - 26, t);
        c.font = `700 13px ${HEAD}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = BLUE.line;
        c.fillText(pl.name.toUpperCase(), p.x, p.y - 34);
      }
    }
    // me
    this.trailFor(c, ctx.me, meX, meY, false);
    this.figure(c, meX, meY, myInk, t, 0, !!s.me.stun, s.me.on ? 1 : 0.7);
    if (s.me.on) this.lanternAt(c, meX + 16, meY - 10, t);
    if (s.me.stun) this.stunned(c, meX, meY - 26, t);
    if (s.lead === ctx.me) this.crown(c, meX, meY - 30, t);
    c.restore();

    // the drawing's frame: a white border with corner marks
    c.strokeStyle = BLUE.line;
    c.lineWidth = 1;
    c.strokeRect(8.5, 8.5, w - 17, h - 17);
    c.lineWidth = 2;
    c.beginPath();
    for (const [x, y, sx2, sy2] of [[8, 8, 1, 1], [w - 8, 8, -1, 1], [8, h - 8, 1, -1], [w - 8, h - 8, -1, -1]]) {
      c.moveTo(x, y + sy2 * 22);
      c.lineTo(x, y);
      c.lineTo(x + sx2 * 22, y);
    }
    c.stroke();

    // HUD
    timeBar(c, w, (s.ends - now) / ROUND_MS, BLUE.yellow);
    scoreRow(c, ctx, s.scores, 34, w);
    const sub = s.swarm ? 'SWARM: every catch counts double' : s.lead === ctx.me ? 'You lead: your crown shows in the dark' : !s.me.on ? 'Hidden: pounce now for an ambush (+2)' : '';
    if (sub !== this.subText) {
      this.subText = sub;
      this.subAt = t;
    }
    if (sub) {
      // typed letter by letter, with a blinking cursor
      const n = Math.min(sub.length, Math.floor((t - this.subAt) * 45)), shown = sub.slice(0, n).toUpperCase();
      c.font = `700 14px ${HEAD}`;
      const fs = Math.min(14, (14 * (w - 48)) / c.measureText(sub.toUpperCase()).width);
      c.font = `700 ${fs}px ${HEAD}`;
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      const full = c.measureText(sub.toUpperCase()).width, x = w / 2 - full / 2;
      c.fillStyle = BLUE.navy;
      c.fillRect(x - 6, 61, full + 18, 18);
      c.fillStyle = s.swarm || s.lead === ctx.me ? BLUE.yellow : BLUE.line;
      c.fillText(shown, x, 70.5);
      if (Math.floor(t * 2.5) % 2 === 0 || n < sub.length) c.fillRect(x + c.measureText(shown).width + 2, 63, 7, 14);
    }
    this.button(c, 'lamp', s.me.on ? 'Light' : 'Dark', s.me.on, s.me.bat / 100);
    this.button(c, 'pounce', 'Pounce', (s.me.cd ?? 0) <= 0, 1 - s.me.cd / COOLDOWN);
    this.stick.draw(c, myInk);
    banner(c, w, h * 0.7, this.bannerText, (t - this.bannerAt) / 1.3, BLUE.line, 30);
  }

  /** A player on the drawing: a white-outlined body in their ink, eyes in white with navy pupils. */
  private figure(c: C2D, x: number, y: number, col: string, t: number, seed: number, stun: boolean, a: number): void {
    const bob = Math.sin(t * 3 + seed) * 1.2;
    c.save();
    c.globalAlpha = a;
    c.beginPath();
    c.arc(x, y + bob, R, 0, TAU);
    c.fillStyle = col;
    c.fill();
    c.lineWidth = 2.5;
    c.strokeStyle = BLUE.line;
    c.stroke();
    c.globalAlpha = 1;
    const blink = Math.sin(t * 1.7 + seed * 3.1) > 0.985;
    for (const s of [-1, 1]) {
      const ex = x + s * R * 0.32, ey = y + bob - R * 0.12;
      c.fillStyle = BLUE.line;
      c.beginPath();
      c.ellipse(ex, ey, R * 0.2, blink ? R * 0.04 : R * 0.25, 0, 0, TAU);
      c.fill();
      if (!blink) {
        c.fillStyle = BLUE.navy;
        c.beginPath();
        c.arc(ex, ey + R * 0.05, R * 0.1, 0, TAU);
        c.fill();
      }
    }
    c.strokeStyle = BLUE.navy;
    c.lineWidth = 1.8;
    c.beginPath();
    if (stun) c.ellipse(x, y + bob + R * 0.4, R * 0.13, R * 0.11, 0, 0, TAU);
    else c.arc(x, y + bob + R * 0.25, R * 0.22, 0.2 * Math.PI, 0.8 * Math.PI);
    c.stroke();
    c.restore();
  }

  private stunned(c: C2D, x: number, y: number, t: number): void {
    c.strokeStyle = BLUE.yellow;
    c.lineWidth = 2;
    c.beginPath();
    for (let i = 0; i < 3; i++) {
      const an = t * 5 + (i * TAU) / 3, px = x + Math.cos(an) * 12, py = y + Math.sin(an) * 4;
      c.moveTo(px - 3, py);
      c.lineTo(px + 3, py);
      c.moveTo(px, py - 3);
      c.lineTo(px, py + 3);
    }
    c.stroke();
  }

  private crown(c: C2D, x: number, y: number, t: number): void {
    const b = Math.sin(t * 4) * 1.5;
    c.fillStyle = BLUE.yellow;
    c.beginPath();
    c.moveTo(x - 10, y + 5 + b);
    c.lineTo(x - 10, y - 3 + b);
    c.lineTo(x - 5, y + 1 + b);
    c.lineTo(x, y - 7 + b);
    c.lineTo(x + 5, y + 1 + b);
    c.lineTo(x + 10, y - 3 + b);
    c.lineTo(x + 10, y + 5 + b);
    c.closePath();
    c.fill();
    c.strokeStyle = BLUE.navy;
    c.lineWidth = 1.5;
    c.stroke();
  }

  /** The lantern as a small line drawing: white frame, yellow flame glass. */
  private lanternAt(c: C2D, x: number, y: number, t: number): void {
    const sw = Math.sin(t * 4) * 0.15;
    c.save();
    c.translate(x, y);
    c.rotate(sw);
    c.strokeStyle = BLUE.line;
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(0, -4, 3, Math.PI, 0);
    c.stroke();
    c.fillStyle = BLUE.yellow;
    c.beginPath();
    c.ellipse(0, 7, 5, 7, 0, 0, TAU);
    c.fill();
    c.stroke();
    c.beginPath();
    c.moveTo(-6, -1);
    c.lineTo(6, -1);
    c.moveTo(-5, 14);
    c.lineTo(5, 14);
    c.stroke();
    c.restore();
  }

  /** A dash leaves a row of dashed outline ghosts behind, like a motion study. */
  private trailFor(c: C2D, id: number, x: number, y: number, dash: boolean): void {
    const tr = this.trail.get(id) ?? [];
    tr.push({ x, y });
    if (tr.length > (dash ? 10 : 3)) tr.shift();
    this.trail.set(id, tr);
    if (!dash || tr.length < 2) return;
    c.strokeStyle = BLUE.line;
    c.lineWidth = 1;
    c.setLineDash([3, 4]);
    for (let i = 0; i < tr.length - 1; i += 2) {
      c.beginPath();
      c.arc(tr[i].x, tr[i].y, R * (0.6 + (0.4 * i) / tr.length), 0, TAU);
      c.stroke();
    }
    c.setLineDash([]);
  }

  private button(c: C2D, which: 'lamp' | 'pounce', label: string, on: boolean, k: number): void {
    const b = this.btn(which);
    c.beginPath();
    c.arc(b.x, b.y, b.r, 0, TAU);
    c.fillStyle = on ? (which === 'lamp' ? BLUE.yellow : BLUE.line) : BLUE.navy;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = BLUE.line;
    if (!on) c.setLineDash([5, 5]);
    c.stroke();
    c.setLineDash([]);
    // the gauge: a yellow arc with a fine tick scale under it
    c.strokeStyle = 'rgba(255,255,255,.35)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(b.x, b.y, b.r + 6, 0, TAU);
    c.stroke();
    c.strokeStyle = BLUE.yellow;
    c.lineWidth = 4;
    c.beginPath();
    c.arc(b.x, b.y, b.r + 6, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(k, 0, 1));
    c.stroke();
    c.font = `700 17px ${HEAD}`;
    const lw = c.measureText(label.toUpperCase()).width;
    if (lw > b.r * 2 - 14) c.font = `700 ${(17 * (b.r * 2 - 14)) / lw}px ${HEAD}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = on ? BLUE.navy : BLUE.line;
    c.fillText(label.toUpperCase(), b.x, b.y + 1);
  }
}

export const lanternHunt: GameDef = {
  id: 'lantern',
  name: 'Lantern Hunt',
  min: 2,
  max: 6,
  kind: 'Stealth action',
  blurb: 'Your lantern lets you see fireflies, and lets everyone see you.',
  how: ['Drag to move and catch fireflies. Light: you see far, but everyone sees you', 'Dark: you hide and move faster. Pounce from the dark steals more', 'The leader wears a crown. The last 15 s, catches count double'],
  accent: '#FFB347',
  host: () => new LanternHost(),
  view: () => new LanternView(),
};
