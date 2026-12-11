// Chord Hunt: every phone plays one note out loud. Slide your pitch until the room sounds the target
// chord together: each chord note held by a different player, and nobody off the chord. Listen!

import { TAU, bg, blob, clamp, glow, mix, rgba, rr, text, vignette, type C2D } from '../render/draw.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { banner, playerById, pointer, scoreRow, timeBar } from './kit.ts';
import type { Voice } from '../ui/sound.ts';

// The game runs on a clock: chords keep coming until PLAY_MS is used up (at most MAX_ROUNDS).
const MAX_ROUNDS = 10, PLAY_MS = 110000, LOCK_MS = 1300, BREAK_MS = 2600, TOL = 0.4;
/** Seconds per chord grow with the room, since big rooms take longer to settle. */
const roundMs = (n: number) => 16000 + 1500 * n;
/** Players that must be on the chord: everyone in small rooms, a little slack in big ones. */
export const needOn = (n: number) => (n <= 4 ? n : n <= 6 ? n - 1 : n - 2);
const LOW = 55, HIGH = 79; // MIDI notes the slider covers (G3 to G5)
export const NOTE = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORDS: { name: string; iv: number[] }[] = [
  { name: 'major', iv: [0, 4, 7] },
  { name: 'minor', iv: [0, 3, 7] },
  { name: 'sus4', iv: [0, 5, 7] },
  { name: 'power', iv: [0, 7] },
  { name: '7th', iv: [0, 4, 7, 10] },
  { name: 'minor 7th', iv: [0, 3, 7, 10] },
];
export const freq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
/** Distance in semitones from pitch m to the nearest copy of pitch class pc. */
export const pcDist = (m: number, pc: number) => {
  const d = (((m - pc) % 12) + 12) % 12;
  return Math.min(d, 12 - d);
};

interface Snap { ph: 'hunt' | 'found' | 'missed'; round: number; ends: number; dur: number; root: number; name: string; pcs: number[]; covered: number; onN: number; need: number; n: number; lock: number; on: boolean; found: number; last: boolean; scores: Record<number, number> }

class ChordHost implements HostGame {
  private api!: HostApi;
  private players: number[] = [];
  private r!: () => number;
  private pitch = new Map<number, number>();
  private round = 0;
  private ph: Snap['ph'] = 'hunt';
  private ends = 0;
  private root = 0;
  private chord = CHORDS[0];
  private pcs: number[] = [];
  private lockSince = -1;
  private covered = 0;
  private found = 0;
  private scores = new Map<number, number>();
  private since = new Map<number, { k: number; at: number }>(); // when each player settled on their current chord note
  private onN = 0;
  private t0 = 0;
  private dur = 0;
  private final = false;
  private finished = false;

  init(players: number[], seed: number, api: HostApi): void {
    this.api = api;
    this.players = players;
    this.r = rng(seed);
    this.t0 = api.now();
    this.dur = roundMs(players.length);
    for (const p of players) {
      this.pitch.set(p, LOW + this.r() * (HIGH - LOW));
      this.scores.set(p, 0);
    }
    this.next(api.now());
  }

  private next(now: number): void {
    const n = this.players.length;
    const fits = CHORDS.filter((c) => c.iv.length <= Math.max(2, n));
    // simple chords first, bigger ones later
    this.chord = this.round < 2 ? fits.find((c) => c.iv.length === Math.min(3, n)) ?? fits[0] : fits[Math.floor(this.r() * fits.length)];
    this.root = Math.floor(this.r() * 12);
    this.pcs = this.chord.iv.map((i) => (this.root + i) % 12);
    this.ph = 'hunt';
    this.ends = now + this.dur;
    // the final chord is known when it starts: it is the one after which a full chord no longer fits
    this.final = this.round + 1 >= MAX_ROUNDS || now - this.t0 + 2 * this.dur + BREAK_MS > PLAY_MS;
    this.lockSince = -1;
    this.since.clear();
  }


  input(pid: number, d: unknown): void {
    const p = (d as { p?: number })?.p;
    if (typeof p === 'number' && isFinite(p)) {
      this.pitch.set(pid, clamp(p, LOW, HIGH));
    }
  }

  /** How many chord notes are held by different players, and whether everyone is on the chord. */
  private check(now: number): { covered: number; onN: number } {
    const onTone = new Map<number, number>(); // player -> chord note index
    for (const p of this.players) {
      const m = this.pitch.get(p)!;
      const k = this.pcs.findIndex((pc) => pcDist(m, pc) <= TOL);
      if (k >= 0) onTone.set(p, k);
      const was = this.since.get(p);
      if (k < 0) this.since.delete(p);
      else if (!was || was.k !== k) this.since.set(p, { k, at: now });
    }
    return { covered: new Set(onTone.values()).size, onN: onTone.size };
  }

  tick(_dt: number, now: number): void {
    if (this.finished) return;
    if (this.ph === 'hunt') {
      const { covered, onN } = this.check(now);
      this.covered = covered;
      this.onN = onN;
      const ok = covered === this.pcs.length && onN >= needOn(this.players.length);
      if (ok && this.lockSince < 0) this.lockSince = now;
      if (!ok) this.lockSince = -1;
      if (ok && now - this.lockSince >= LOCK_MS) {
        const fast = Math.max(0, Math.round((this.ends - now) / 5000));
        // everyone on the chord scores; the steadiest holder (anchor) and the one who completed it (closer) get a bonus
        const on = [...this.since.entries()].sort((a, b) => a[1].at - b[1].at).map(([p]) => p);
        const anchor = on[0], closer = on[on.length - 1];
        const mult = this.final ? 2 : 1;
        for (const p of on) this.scores.set(p, (this.scores.get(p) ?? 0) + (2 + fast + (p === anchor ? 2 : 0) + (p === closer && p !== anchor ? 3 : 0)) * mult);
        this.found++;
        this.ph = 'found';
        this.ends = now + BREAK_MS;
        this.api.emit({ e: 'found', fast, anchor, closer, mult });
      } else if (now >= this.ends) {
        this.ph = 'missed';
        this.ends = now + BREAK_MS;
        this.api.emit({ e: 'missed' });
      }
    } else if (now >= this.ends) {
      if (this.final) this.finished = true;
      else {
        this.round++;
        this.next(now);
      }
    }
  }

  snapshot(pid: number): Snap {
    const m = this.pitch.get(pid) ?? LOW;
    return {
      ph: this.ph, round: this.round, ends: this.ends, dur: this.dur, root: this.root, name: this.chord.name, pcs: this.pcs, covered: this.covered,
      onN: this.onN, need: needOn(this.players.length), n: this.players.length, last: this.final,
      lock: this.lockSince >= 0 ? clamp((this.api.now() - this.lockSince) / LOCK_MS, 0, 1) : 0,
      on: this.pcs.some((pc) => pcDist(m, pc) <= TOL), found: this.found, scores: Object.fromEntries(this.scores),
    };
  }

  done() {
    if (!this.finished) return null;
    // the room shares the chords, but your own ear decides your place
    const ranks = rankByScore(this.scores);
    const top = ranks.filter((r) => r.place === 1).map((r) => this.api.name(r.id));
    const who = top.length === 1 ? `${top[0]} sang best` : top.length === this.players.length ? 'all in perfect step' : `${top.join(' and ')} sang best`;
    return { ranks, line: `${this.found} chords found · ${who}` };
  }
}

class ChordView implements View {
  private ctx!: ViewCtx;
  private s: Snap | null = null;
  private off: () => void = () => {};
  private t = 0;
  private pitch = 67;
  private voice: Voice | null = null;
  private dragging = false;
  private lastSend = 0;
  private bannerAt = -9;
  private bannerText = '';
  private geo = { top: 0, bot: 0, x: 0, w: 0, h: 0 };
  private lastRound = -1;
  private lockShown = 0;
  private credit: { at: number; anchor: number; closer: number; mult: number } | null = null;

  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void {
    this.ctx = ctx;
    this.pitch = LOW + ((ctx.seat * 5 + 3) % (HIGH - LOW));
    const set = (y: number) => {
      const g = this.geo;
      this.pitch = clamp(HIGH - ((y - g.top) / (g.bot - g.top)) * (HIGH - LOW), LOW, HIGH);
      this.voice?.set(freq(this.pitch));
      const now = performance.now();
      if (now - this.lastSend > 50) {
        this.lastSend = now;
        ctx.send({ p: Math.round(this.pitch * 100) / 100 });
      }
    };
    this.off = pointer(canvas, {
      down: (_x, y) => {
        if (!this.voice) this.voice = ctx.sound.voice(freq(this.pitch));
        this.dragging = true;
        set(y);
      },
      move: (_x, y) => this.dragging && set(y),
      up: (_x, y) => {
        this.dragging = false;
        set(y);
        this.lastSend = 0;
        ctx.send({ p: Math.round(this.pitch * 100) / 100 });
      },
    });
    ctx.send({ p: this.pitch });
    this.voice = ctx.sound.voice(freq(this.pitch));
  }
  unmount(): void {
    this.off();
    this.voice?.stop();
  }

  snap(d: unknown): void {
    const s = d as Snap;
    if (s.round !== this.lastRound && s.ph === 'hunt') {
      this.lastRound = s.round;
      this.bannerText = s.last ? `Final chord! ${NOTE[s.root]} ${s.name}` : `${NOTE[s.root]} ${s.name}`;
      this.bannerAt = this.t;
    }
    this.s = s;
  }

  ev(d: unknown): void {
    const e = d as { e: string; fast: number; anchor: number; closer: number; mult: number };
    if (e.e === 'found') {
      const nm = (id: number) => (id === this.ctx.me ? 'You' : playerById(this.ctx, id).name);
      this.bannerText = e.closer !== undefined && e.closer !== e.anchor ? `${nm(e.closer)} closed it!` : e.fast > 2 ? 'Perfect harmony!' : 'Chord found!';
      this.credit = { at: this.t, anchor: e.anchor, closer: e.closer, mult: e.mult };
      this.bannerAt = this.t;
      this.ctx.fx.confetti(this.geo.w, 70, ['#FFD23F', '#3DDC97', '#4CC9F0', '#ffffff']);
      this.ctx.fx.flash('#FFD23F', 0.3);
      this.ctx.sound.win();
      this.ctx.sound.buzz(60);
    } else if (e.e === 'missed') {
      this.bannerText = 'Out of time';
      this.bannerAt = this.t;
      this.ctx.sound.lose();
    }
  }

  frame(c: C2D, w: number, h: number, t: number, dt: number): void {
    this.t = t;
    const ctx = this.ctx, s = this.s, me = playerById(ctx, ctx.me);
    bg(c, w, h, '#14506e', '#0b2840', '#050d1a');
    if (!s) return;
    const now = ctx.clock();
    this.lockShown = mix(this.lockShown, s.lock, 1 - Math.exp(-12 * dt));
    this.geo = { top: 150, bot: h - 90, x: w * 0.72, w, h };
    const g = this.geo;
    const yOf = (m: number) => g.top + ((HIGH - m) / (HIGH - LOW)) * (g.bot - g.top);

    // the room's waves: one per player, faint, plus mine bright
    c.save();
    c.globalCompositeOperation = 'lighter';
    ctx.players.forEach((p, i) => {
      const mine = p.id === ctx.me, f = mine ? freq(this.pitch) / 200 : 1 + i * 0.37;
      c.strokeStyle = rgba(p.color, mine ? 0.7 : 0.15);
      c.lineWidth = mine ? 3 : 1.5;
      c.beginPath();
      for (let x = 0; x <= w * 0.6; x += 4) {
        const y = h * 0.55 + Math.sin(x * 0.04 * f + t * 5 * (mine ? 1 : 0.7) + i) * (mine ? 40 : 25) * (0.6 + 0.4 * Math.sin(x * 0.01 + i));
        x ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      c.stroke();
    });
    c.restore();

    // the target chord on a ring of the twelve notes
    const cx = w * 0.3, cy = 92, R = 48;
    c.strokeStyle = 'rgba(255,255,255,.15)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(cx, cy, R, 0, TAU);
    c.stroke();
    const pts = s.pcs.map((pc) => [cx + Math.sin((pc / 12) * TAU) * R, cy - Math.cos((pc / 12) * TAU) * R] as const);
    c.fillStyle = rgba('#FFD23F', 0.12 + this.lockShown * 0.4);
    c.beginPath();
    pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.fill();
    for (let pc = 0; pc < 12; pc++) {
      const x = cx + Math.sin((pc / 12) * TAU) * R, y = cy - Math.cos((pc / 12) * TAU) * R, inC = s.pcs.includes(pc);
      if (inC) glow(c, x, y, 18, '#FFD23F', 0.6);
      c.fillStyle = inC ? '#FFD23F' : 'rgba(255,255,255,.25)';
      c.beginPath();
      c.arc(x, y, inC ? 6 : 3, 0, TAU);
      c.fill();
      if (inC) text(c, NOTE[pc], x + Math.sin((pc / 12) * TAU) * 16, y - Math.cos((pc / 12) * TAU) * 16, 12, '#fff', { weight: 700 });
    }
    text(c, `${NOTE[s.root]} ${s.name}`, cx, cy, 15, '#fff', { weight: 700, shadow: true });

    // how close the room is: covered notes as lamps
    const lx = w * 0.72;
    text(c, 'Room', lx, 46, 12, 'rgba(255,255,255,.6)');
    s.pcs.forEach((_, i) => {
      const x = lx + (i - (s.pcs.length - 1) / 2) * 24, on = i < s.covered;
      if (on) glow(c, x, 70, 20, '#3DDC97', 0.8);
      c.fillStyle = on ? '#3DDC97' : 'rgba(255,255,255,.15)';
      c.beginPath();
      c.arc(x, 70, 7, 0, TAU);
      c.fill();
    });
    text(c, `${s.covered} of ${s.pcs.length} notes held`, lx, 106, 12, '#fff');
    text(c, s.need < s.n ? `${s.onN} on · need ${s.need} of ${s.n}` : `${s.onN} of ${s.n} players on`, lx, 124, 12, s.onN >= s.need ? '#3DDC97' : 'rgba(255,255,255,.6)');
    if (this.lockShown > 0.02) {
      c.save();
      c.strokeStyle = '#FFD23F';
      c.lineWidth = 4;
      c.beginPath();
      c.arc(lx, 70, 34, -Math.PI / 2, -Math.PI / 2 + TAU * this.lockShown);
      c.stroke();
      c.restore();
    }

    // my slider: a glowing string with note marks
    c.save();
    const sg = c.createLinearGradient(0, g.top, 0, g.bot);
    sg.addColorStop(0, rgba(me.color, 0.8));
    sg.addColorStop(1, rgba(me.color, 0.2));
    rr(c, g.x - 4, g.top, 8, g.bot - g.top, 4);
    c.fillStyle = sg;
    c.fill();
    c.restore();
    for (let m = LOW; m <= HIGH; m++) {
      const y = yOf(m), pc = m % 12, natural = [0, 2, 4, 5, 7, 9, 11].includes(pc);
      c.fillStyle = natural ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.18)';
      c.fillRect(g.x + 10, y - 0.75, natural ? 16 : 9, 1.5);
      if (natural) text(c, NOTE[pc], g.x + 38, y, 11, 'rgba(255,255,255,.55)', { align: 'left' });
    }
    const my = yOf(this.pitch);
    if (s.on) glow(c, g.x, my, 70 + Math.sin(t * 8) * 6, '#3DDC97', 0.8);
    else glow(c, g.x, my, 46, me.color, 0.5);
    blob(c, g.x, my, 22, me.color, t, { seed: 1, mouth: s.on ? 'o' : 'smile', ly: 0, squash: Math.sin(t * freq(this.pitch) * 0.02) * 0.04 });
    text(c, s.on ? 'On the chord!' : 'Slide to find a chord note', w * 0.3, h - 140, 15, s.on ? '#3DDC97' : '#fff', { weight: 600, shadow: true });
    text(c, 'Hold first = anchor +2 · complete it = closer +3', w * 0.3, h - 116, 11, 'rgba(255,255,255,.6)', { max: w * 0.56 });
    // who earned the bonuses on the chord just found
    if (this.credit && t - this.credit.at < 2.4) {
      const cr = this.credit, nm = (id: number) => (id === ctx.me ? 'You' : playerById(ctx, id).name), a = clamp((2.4 - (t - cr.at)) / 0.4, 0, 1);
      text(c, `Anchor: ${nm(cr.anchor)}${cr.closer !== cr.anchor ? `  ·  Closer: ${nm(cr.closer)}` : ''}${cr.mult > 1 ? '  ·  x2' : ''}`, w * 0.3, h - 168, 13, '#FFD23F', { weight: 700, shadow: true, alpha: a, max: w * 0.56 });
    }
    if (s.ph === 'hunt') timeBar(c, w, (s.ends - now) / s.dur, '#FFD23F');
    text(c, s.last ? `Final chord · double points · found ${s.found}` : `Chord ${s.round + 1} · found ${s.found}`, 12, 20, 12, s.last ? '#FFD23F' : 'rgba(255,255,255,.6)', { align: 'left' });
    this.voice?.set(freq(this.pitch), s.ph === 'hunt' ? 0.12 : 0.05);
    scoreRow(c, ctx, s.scores, h - 34, w);
    vignette(c, w, h, 0.4);
    banner(c, w, h * 0.8, this.bannerText, (t - this.bannerAt) / 1.4, '#fff', 40);
  }
}

export const chordHunt: GameDef = {
  id: 'chord',
  name: 'Chord Hunt',
  min: 3,
  max: 8,
  kind: 'Co-op music',
  blurb: 'Every phone hums one note. Tune the room into the chord, and steal the credit.',
  how: ['Volume up: your phone hums one note. Slide to change it', 'Every chord note needs its own player, by ear', 'Hold a note first (anchor) or complete the chord (closer) for bonus'],
  accent: '#FFD23F',
  host: () => new ChordHost(),
  view: () => new ChordView(),
};
