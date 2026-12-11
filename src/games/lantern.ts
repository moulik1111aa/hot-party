// Lantern Hunt: catch fireflies in a dark meadow. Your lantern lets you see, and lets everyone see you.
// Switch it off to vanish (only your eyes glow up close), but then you're nearly blind. Pounce to steal:
// more from the dark (an ambush) and more from the leader, whose crown shows from further away.
// The last 15 seconds are the Swarm: golden fireflies pour in and every catch counts double.

import { TAU, blob, clamp, dizzy, glow, hash, mix, rgba, text, vignette, type C2D } from '../render/draw.ts';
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
  private moon: HTMLCanvasElement | null = null;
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
        ctx.fx.burst(sx(e.x), sy(e.y), e.v > 1 ? '#FFD23F' : '#C6FF7A', e.v > 1 ? 30 : 14, 160, { gravity: -40 });
        ctx.fx.float(`+${e.v}`, sx(e.x), sy(e.y) - 20, e.v > 1 ? '#FFD23F' : '#C6FF7A', e.v > 1 ? 30 : 22);
        e.v > 1 ? ctx.sound.win() : ctx.sound.coin();
      }
    } else if (e.e === 'pounce') {
      ctx.fx.ringAt(sx(e.x), sy(e.y), '#fff', 90);
      if (e.b === me) {
        ctx.fx.shake(14);
        ctx.fx.flash('#FF4D6D', 0.35);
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
      ctx.fx.ringAt(sx(e.x), sy(e.y), '#FFD23F', 70);
      ctx.sound.bounce();
    } else if (e.e === 'swarm') {
      this.bannerText = 'The Swarm! Every catch ×2';
      this.bannerAt = this.t;
      ctx.fx.flash('#FFD23F', 0.35);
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

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    this.w = w;
    this.h = h;
    const { ctx } = this, me = playerById(ctx, ctx.me);
    this.stick.flush();
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#0c0a24');
    sky.addColorStop(1, '#03040b');
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    const now = ctx.clock(), it = this.interp.at(now - DELAY), s = this.s;
    if (!it || !s) return;
    const k = clamp(it.k, 0, 1.5);
    const meX = mix(it.a.me.x, it.b.me.x, k), meY = mix(it.a.me.y, it.b.me.y, k);
    const ps = lerpById(it.a.ps, it.b.ps, k, ['x', 'y']), ff = lerpById(it.a.ff, it.b.ff, k, ['x', 'y']);
    this.scale = Math.min(w, h * 0.7) / 470;
    this.cam.x = mix(this.cam.x, meX, 1 - Math.exp(-10 * dt));
    this.cam.y = mix(this.cam.y, meY, 1 - Math.exp(-10 * dt));
    const sc = this.scale;
    c.save();
    c.translate(w / 2, h / 2);
    c.scale(sc, sc);
    c.translate(-this.cam.x, -this.cam.y);

    // moonlight: the whole meadow faintly visible, cool and blue, so the dark reads as night, not as nothing
    // drawn once into its own canvas: redrawing every blade each frame is too slow for phones
    if (!this.moon && typeof document !== 'undefined') {
      const mc = document.createElement('canvas');
      mc.width = mc.height = SIZE * MOON_RES;
      const m2 = mc.getContext('2d') as C2D | null;
      if (m2) {
        m2.scale(MOON_RES, MOON_RES);
        m2.fillStyle = '#08131a';
        m2.fillRect(0, 0, SIZE, SIZE);
        this.pool(m2, SIZE / 2, SIZE / 2, SIZE * 0.75, 0.3, 0);
        m2.fillStyle = 'rgba(70,110,180,.16)';
        m2.fillRect(0, 0, SIZE, SIZE);
        this.moon = mc;
      }
    }
    if (this.moon) c.drawImage(this.moon, 0, 0, SIZE, SIZE);
    else {
      c.fillStyle = '#0b1820';
      c.fillRect(0, 0, SIZE, SIZE);
    }
    // the dark: faint dust so the screen is never dead black
    c.fillStyle = 'rgba(150,140,255,.07)';
    for (let i = 0; i < 70; i++) {
      const x = hash(i) * SIZE, y = hash(i + 77) * SIZE;
      c.fillRect(x, y + Math.sin(t + i) * 4, 2, 2);
    }
    // pools of light, mine and every visible lit lantern
    const lights: { x: number; y: number; r: number; col: string; a: number }[] = [];
    lights.push({ x: meX, y: meY, r: (s.me.on ? LIT : DIM) * (1 + Math.sin(t * 9) * 0.015), col: s.me.on ? '#FFB347' : '#6C7BFF', a: s.me.on ? 1 : 0.45 });
    for (const p of ps) if (p.on) lights.push({ x: p.x, y: p.y, r: LIT * (1 + Math.sin(t * 9 + p.id) * 0.015), col: playerById(ctx, p.id).color, a: 1 });
    for (const L of lights) this.pool(c, L.x, L.y, L.r, L.a, t);
    c.save();
    c.globalCompositeOperation = 'lighter';
    for (const L of lights) glow(c, L.x, L.y, L.r * 1.15, L.col, 0.16 * L.a);
    c.restore();
    // the fence round the meadow
    c.strokeStyle = 'rgba(255,220,160,.14)';
    c.setLineDash([10, 14]);
    c.lineWidth = 4;
    c.strokeRect(0, 0, SIZE, SIZE);
    c.setLineDash([]);

    // fireflies
    for (const f of ff) {
      const fy = f.y + Math.sin(t * 3 + f.id) * 5, pulse = 0.7 + 0.3 * Math.sin(t * 6 + f.id * 2);
      glow(c, f.x, fy, f.g ? 46 : 26, f.g ? '#FFD23F' : '#C6FF7A', pulse);
      c.fillStyle = f.g ? '#FFF6C2' : '#F4FFD9';
      c.beginPath();
      c.arc(f.x, fy, f.g ? 6 : 3.5, 0, TAU);
      c.fill();
      c.strokeStyle = 'rgba(255,255,255,.35)';
      c.lineWidth = 1;
      c.beginPath();
      c.ellipse(f.x - 4, fy - 3, 4, 2, -0.5 + Math.sin(t * 30 + f.id) * 0.4, 0, TAU);
      c.ellipse(f.x + 4, fy - 3, 4, 2, 0.5 - Math.sin(t * 30 + f.id) * 0.4, 0, TAU);
      c.stroke();
    }

    // other players: lit ones in full, unlit ones as two glowing eyes
    for (const p of ps) {
      const pl = playerById(ctx, p.id);
      this.trailFor(c, p.id, p.x, p.y, p.dash === 1, pl.color);
      if (p.id === s.lead) this.crown(c, p.x, p.y - (p.dim ? 18 : 30), t);
      if (p.dim) {
        for (const ex of [-7, 7]) {
          glow(c, p.x + ex, p.y - 4, 12, '#E8FF7A', 0.6);
          c.fillStyle = '#F7FFC8';
          c.beginPath();
          c.ellipse(p.x + ex, p.y - 4, 3.2, 4.5 * (Math.sin(t * 2 + p.id * 3) > 0.96 ? 0.2 : 1), 0, 0, TAU);
          c.fill();
        }
      } else {
        blob(c, p.x, p.y, R, pl.color, t, { seed: p.id, mouth: p.stun ? 'o' : 'smile', alpha: p.on ? 1 : 0.75 });
        if (p.on) this.lanternAt(c, p.x + 16, p.y - 10, t, pl.color);
        if (p.stun) dizzy(c, p.x, p.y - 26, t);
        text(c, pl.name, p.x, p.y - 34, 13, 'rgba(255,255,255,.85)', { weight: 600, shadow: true });
      }
    }
    // me
    this.trailFor(c, ctx.me, meX, meY, false, me.color);
    blob(c, meX, meY, R, me.color, t, { seed: 0, mouth: s.me.stun ? 'o' : 'smile', alpha: s.me.on ? 1 : 0.55, eyes: true });
    if (s.me.on) this.lanternAt(c, meX + 16, meY - 10, t, me.color);
    if (s.me.stun) dizzy(c, meX, meY - 26, t);
    if (s.lead === ctx.me) this.crown(c, meX, meY - 30, t);
    c.restore();

    // the edge of sight
    const gr = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
    gr.addColorStop(0, 'rgba(4,3,10,0)');
    gr.addColorStop(1, 'rgba(4,3,10,.85)');
    c.fillStyle = gr;
    c.fillRect(0, 0, w, h);

    // HUD
    timeBar(c, w, (s.ends - now) / ROUND_MS, '#FFB347');
    scoreRow(c, ctx, s.scores, 34, w);
    const sub = s.swarm ? 'SWARM: every catch counts double' : s.lead === ctx.me ? 'You lead: your crown shows in the dark' : !s.me.on ? 'Hidden: pounce now for an ambush (+2)' : '';
    if (sub) text(c, sub, w / 2, 70, 13, s.swarm || s.lead === ctx.me ? '#FFD23F' : 'rgba(200,210,255,.8)', { weight: 600 });
    this.button(c, 'lamp', s.me.on ? 'Light' : 'Dark', s.me.on ? '#FFB347' : '#6C7BFF', s.me.bat / 100);
    this.button(c, 'pounce', 'Pounce', '#FF4D6D', 1 - s.me.cd / COOLDOWN);
    this.stick.draw(c, me.color);
    vignette(c, w, h, 0.3);
    banner(c, w, h * 0.7, this.bannerText, (t - this.bannerAt) / 1.3, '#fff', 30);
  }

  private pool(c: C2D, x: number, y: number, r: number, a: number, t: number): void {
    c.save();
    c.beginPath();
    c.arc(x, y, r, 0, TAU);
    c.clip();
    const g = c.createRadialGradient(x, y, 8, x, y, r);
    g.addColorStop(0, rgba('#3f7a4c', a));
    g.addColorStop(0.7, rgba('#1d3f2a', a));
    g.addColorStop(1, rgba('#0a160f', a));
    c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2);
    // grass tufts on a fixed grid so they stay put as lights move over them
    const cell = 34, x0 = Math.floor((x - r) / cell), x1 = Math.ceil((x + r) / cell), y0 = Math.floor((y - r) / cell), y1 = Math.ceil((y + r) / cell);
    c.strokeStyle = rgba('#8fdc95', 0.45 * a);
    c.lineWidth = 1.6;
    c.lineCap = 'round';
    c.beginPath();
    for (let i = x0; i <= x1; i++)
      for (let j = y0; j <= y1; j++) {
        const hx = i * cell + hash(i * 97 + j) * cell, hy = j * cell + hash(j * 89 + i * 3) * cell, sw = Math.sin(t * 1.5 + i * 0.7 + j) * 3;
        for (const o of [-4, 0, 4]) {
          c.moveTo(hx + o, hy);
          c.lineTo(hx + o * 1.5 + sw, hy - 9 - Math.abs(o));
        }
      }
    c.stroke();
    for (const k of this.rocks) {
      if (Math.hypot(k.x - x, k.y - y) > r + k.r) continue;
      c.fillStyle = 'rgba(0,0,0,.35)';
      c.beginPath();
      c.ellipse(k.x + 6, k.y + 10, k.r, k.r * 0.7, 0, 0, TAU);
      c.fill();
      const rg = c.createRadialGradient(k.x - k.r * 0.3, k.y - k.r * 0.4, 2, k.x, k.y, k.r);
      rg.addColorStop(0, '#8b8fa8');
      rg.addColorStop(1, '#3a3d52');
      c.fillStyle = rg;
      c.beginPath();
      for (let i = 0; i < 9; i++) {
        const an = (i / 9) * TAU, rr2 = k.r * (0.86 + hash(i + k.x) * 0.14);
        i ? c.lineTo(k.x + Math.cos(an) * rr2, k.y + Math.sin(an) * rr2 * 0.85) : c.moveTo(k.x + Math.cos(an) * rr2, k.y + Math.sin(an) * rr2 * 0.85);
      }
      c.closePath();
      c.fill();
      c.fillStyle = 'rgba(140,220,150,.35)';
      c.beginPath();
      c.ellipse(k.x - k.r * 0.2, k.y - k.r * 0.45, k.r * 0.4, k.r * 0.15, -0.3, 0, TAU);
      c.fill();
    }
    c.restore();
  }

  private crown(c: C2D, x: number, y: number, t: number): void {
    const b = Math.sin(t * 4) * 1.5;
    glow(c, x, y + b, 22, '#FFD23F', 0.55);
    c.fillStyle = '#FFD23F';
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
  }

  private lanternAt(c: C2D, x: number, y: number, t: number, col: string): void {
    const sw = Math.sin(t * 4) * 0.15;
    c.save();
    c.translate(x, y);
    c.rotate(sw);
    glow(c, 0, 6, 24, '#FFD58A', 0.9);
    c.fillStyle = '#2b1d10';
    c.fillRect(-5, -2, 10, 3);
    c.fillStyle = '#FFE7A8';
    c.beginPath();
    c.ellipse(0, 7, 5, 7, 0, 0, TAU);
    c.fill();
    c.strokeStyle = col;
    c.lineWidth = 1.5;
    c.stroke();
    c.restore();
  }

  private trailFor(c: C2D, id: number, x: number, y: number, dash: boolean, col: string): void {
    const tr = this.trail.get(id) ?? [];
    tr.push({ x, y });
    if (tr.length > (dash ? 10 : 3)) tr.shift();
    this.trail.set(id, tr);
    if (!dash || tr.length < 2) return;
    c.save();
    c.globalCompositeOperation = 'lighter';
    tr.forEach((p, i) => glow(c, p.x, p.y, R * (0.5 + i / tr.length), col, (i / tr.length) * 0.5));
    c.restore();
  }

  private button(c: C2D, which: 'lamp' | 'pounce', label: string, col: string, k: number): void {
    const b = this.btn(which);
    glow(c, b.x, b.y, b.r * 1.8, col, 0.25 * (k >= 1 ? 1 : 0.3));
    c.fillStyle = rgba(col, k >= 1 || which === 'lamp' ? 0.9 : 0.35);
    c.beginPath();
    c.arc(b.x, b.y, b.r, 0, TAU);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,.85)';
    c.lineWidth = 4;
    c.beginPath();
    c.arc(b.x, b.y, b.r + 6, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(k, 0, 1));
    c.stroke();
    text(c, label, b.x, b.y, 15, '#fff', { weight: 700, shadow: true });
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
