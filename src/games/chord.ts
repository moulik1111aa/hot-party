// Chord Hunt: every phone plays one note out loud. Slide your pitch until the room sounds the target
// chord together: each chord note held by a different player, and nobody off the chord. Listen!

import { TAU, clamp, mix, rgba, type C2D } from '../render/draw.ts';
import { PREC, UI, ink } from '../render/theme.ts';
import { rankByScore, rng, type GameDef, type HostApi, type HostGame, type View, type ViewCtx } from './api.ts';
import { playerById, pointer, scoreRow } from './kit.ts';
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
      this.ctx.fx.flash(PREC.green, 0.12);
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
    // Precision: white page, grey panels, 1 px lines, one blue; green = on the chord, red = off
    c.fillStyle = PREC.white;
    c.fillRect(0, 0, w, h);
    if (!s) return;
    const now = ctx.clock();
    this.lockShown = mix(this.lockShown, s.lock, 1 - Math.exp(-12 * dt));
    this.geo = { top: 150, bot: h - 90, x: w * 0.72, w, h };
    const g = this.geo;
    const yOf = (m: number) => g.top + ((HIGH - m) / (HIGH - LOW)) * (g.bot - g.top);
    const state = s.on ? PREC.green : PREC.red;

    // the room's waves: one hairline per player, mine in my state colour
    ctx.players.forEach((p, i) => {
      const mine = p.id === ctx.me, f = mine ? freq(this.pitch) / 200 : 1 + i * 0.37;
      c.strokeStyle = mine ? state : '#D1D5DB';
      c.lineWidth = mine ? 2 : 1;
      c.beginPath();
      for (let x = 0; x <= w * 0.6; x += 4) {
        const y = h * 0.55 + Math.sin(x * 0.04 * f + t * 5 * (mine ? 1 : 0.7) + i) * (mine ? 40 : 25) * (0.6 + 0.4 * Math.sin(x * 0.01 + i));
        x ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      c.stroke();
    });
    hair(c, 0, h * 0.55, w * 0.6, h * 0.55, PREC.line);

    // the target chord on a ring of the twelve notes
    const cx = w * 0.3, cy = 92, R = 48, locked = this.lockShown;
    c.strokeStyle = PREC.line;
    c.lineWidth = 1;
    c.beginPath();
    c.arc(cx, cy, R, 0, TAU);
    c.stroke();
    const pts = s.pcs.map((pc) => [cx + Math.sin((pc / 12) * TAU) * R, cy - Math.cos((pc / 12) * TAU) * R] as const);
    const chordCol = s.ph === 'found' ? PREC.green : PREC.blue;
    c.beginPath();
    pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.fillStyle = rgba(chordCol, 0.06 + locked * 0.14);
    c.fill();
    c.strokeStyle = chordCol;
    c.lineWidth = 1;
    c.stroke();
    for (let pc = 0; pc < 12; pc++) {
      const sx = Math.sin((pc / 12) * TAU), sy = -Math.cos((pc / 12) * TAU), x = cx + sx * R, y = cy + sy * R, inC = s.pcs.includes(pc);
      if (inC) {
        c.fillStyle = chordCol;
        c.fillRect(Math.round(x) - 4, Math.round(y) - 4, 8, 8);
        ui(c, NOTE[pc], x + sx * 17, y + sy * 17, 12, PREC.text, 600, 'center');
      } else hair(c, x - sx * 3, y - sy * 3, x + sx * 3, y + sy * 3, '#9CA3AF');
    }
    c.font = `700 15px ${UI}`;
    const nw = c.measureText(`${NOTE[s.root]} ${s.name}`).width + 12;
    c.fillStyle = PREC.white;
    c.fillRect(Math.round(cx - nw / 2), cy - 11, Math.round(nw), 22);
    ui(c, `${NOTE[s.root]} ${s.name}`, cx, cy, 15, PREC.text, 700, 'center');
    if (s.ph === 'found') {
      // right answer: a green hairline draws under the chord name
      c.font = `700 15px ${UI}`;
      const tw = c.measureText(`${NOTE[s.root]} ${s.name}`).width, k = clamp((t - this.bannerAt) / 0.4, 0, 1);
      c.fillStyle = PREC.green;
      c.fillRect(cx - tw / 2, cy + 11, tw * (1 - Math.pow(1 - k, 3)), 2);
    }

    // how close the room is: a grey panel with one square cell per chord note
    const lx = w * 0.72, pw = Math.min(150, w * 0.5), px = Math.round(lx - pw / 2);
    c.fillStyle = PREC.panel;
    c.fillRect(px, 34, pw, 100);
    hair(c, px, 134.5, px + pw, 134.5, PREC.line);
    ui(c, 'Room', px + 10, 46, 12, PREC.soft, 500, 'left');
    const cell = 16, gap = 6, rowW = s.pcs.length * cell + (s.pcs.length - 1) * gap;
    s.pcs.forEach((_, i) => {
      const x = Math.round(lx - rowW / 2 + i * (cell + gap)), on = i < s.covered;
      c.fillStyle = on ? PREC.green : PREC.white;
      c.fillRect(x, 60, cell, cell);
      if (!on) {
        c.strokeStyle = '#D1D5DB';
        c.lineWidth = 1;
        c.strokeRect(x + 0.5, 60.5, cell - 1, cell - 1);
      }
    });
    // lock: a square bar that fills steadily while the chord holds
    c.fillStyle = PREC.line;
    c.fillRect(px + 10, 82, pw - 20, 3);
    c.fillStyle = PREC.blue;
    c.fillRect(px + 10, 82, (pw - 20) * locked, 3);
    ui(c, `${s.covered} of ${s.pcs.length} notes held`, lx, 100, 12, PREC.text, 600, 'center');
    ui(c, s.need < s.n ? `${s.onN} on · need ${s.need} of ${s.n}` : `${s.onN} of ${s.n} players on`, lx, 118, 12, s.onN >= s.need ? PREC.green : PREC.soft, 500, 'center');

    // my slider: a grey track with note ticks and a square handle
    c.fillStyle = PREC.panel;
    c.fillRect(Math.round(g.x - 3), g.top, 6, g.bot - g.top);
    for (let m = LOW; m <= HIGH; m++) {
      const y = Math.round(yOf(m)), pc = m % 12, natural = [0, 2, 4, 5, 7, 9, 11].includes(pc);
      c.fillStyle = natural ? '#9CA3AF' : PREC.line;
      c.fillRect(g.x + 10, y, natural ? 16 : 9, 1);
      if (natural) ui(c, NOTE[pc], g.x + 34, y, 11, PREC.soft, 500, 'left');
    }
    const my = Math.round(yOf(this.pitch));
    c.fillStyle = state;
    c.fillRect(Math.round(g.x - 3), my, 6, g.bot - my); // filled part of the track up to my pitch
    c.fillRect(Math.round(g.x - 40), my - 1, 80, 2);
    c.fillStyle = PREC.white;
    c.fillRect(Math.round(g.x - 13), my - 13, 26, 26);
    c.strokeStyle = state;
    c.lineWidth = 2;
    c.strokeRect(Math.round(g.x - 12), my - 12, 24, 24);
    c.fillStyle = ink(me.color);
    c.fillRect(Math.round(g.x - 5), my - 5, 10, 10);
    const tip = s.on ? 'On the chord!' : 'Slide to find a chord note', tx = 16;
    ui(c, tip, tx, h - 140, 16, s.on ? PREC.green : PREC.text, 700, 'left', w * 0.56);
    if (s.on) {
      c.font = `700 16px ${UI}`;
      c.fillStyle = PREC.green;
      c.fillRect(tx, h - 128, Math.min(w * 0.56, c.measureText(tip).width), 2);
    }
    ui(c, 'Hold first = anchor +2 · complete it = closer +3', tx, h - 114, 11, PREC.soft, 500, 'left', w * 0.56);
    // who earned the bonuses on the chord just found
    if (this.credit && t - this.credit.at < 2.4) {
      const cr = this.credit, nm = (id: number) => (id === ctx.me ? 'You' : playerById(ctx, id).name);
      const a = clamp((2.4 - (t - cr.at)) / 0.4, 0, 1) * clamp((t - cr.at) / 0.3, 0, 1), rise = 12 * (1 - clamp((t - cr.at) / 0.3, 0, 1));
      c.save();
      c.globalAlpha = a;
      ui(c, `Anchor: ${nm(cr.anchor)}${cr.closer !== cr.anchor ? `  ·  Closer: ${nm(cr.closer)}` : ''}${cr.mult > 1 ? '  ·  x2' : ''}`, tx, h - 168 + rise, 13, PREC.blue, 700, 'left', w * 0.56);
      c.restore();
    }
    if (s.ph === 'hunt') {
      // square progress bar along the top: one blue, red in the last 15 %
      const k = clamp((s.ends - now) / s.dur, 0, 1);
      c.fillStyle = PREC.line;
      c.fillRect(0, 0, w, 4);
      c.fillStyle = k < 0.15 ? PREC.red : PREC.blue;
      c.fillRect(0, 0, w * k, 4);
    }
    ui(c, s.last ? `Final chord · double points · found ${s.found}` : `Chord ${s.round + 1} · found ${s.found}`, 12, 20, 12, s.last ? PREC.blue : PREC.soft, s.last ? 700 : 500, 'left');
    this.voice?.set(freq(this.pitch), s.ph === 'hunt' ? 0.12 : 0.05);
    hair(c, 0, h - 44.5, w, h - 44.5, PREC.line);
    scoreRow(c, ctx, s.scores, h - 34, w);
    this.banner(c, w, h * 0.8, t);
  }

  /** Big moments: the line rises 12 px and fades in, holds, then fades; no bounce. */
  private banner(c: C2D, w: number, h: number, t: number): void {
    const age = t - this.bannerAt;
    if (!this.bannerText || age < 0 || age > 1.4) return;
    const inK = clamp(age / 0.3, 0, 1), e = 1 - Math.pow(1 - inK, 3), out = clamp((age - 1.1) / 0.3, 0, 1);
    const found = this.s?.ph === 'found', missed = this.s?.ph === 'missed';
    let size = 34;
    c.font = `700 ${size}px ${UI}`;
    let tw = c.measureText(this.bannerText).width;
    if (tw > w - 48) {
      size *= (w - 48) / tw;
      tw = w - 48;
    }
    const y = h / 2 + 12 * (1 - e), bh = size + 30;
    c.save();
    c.globalAlpha = e * (1 - out);
    c.fillStyle = PREC.white;
    c.fillRect(0, y - bh / 2, w, bh);
    hair(c, 0, Math.round(y - bh / 2) + 0.5, w, Math.round(y - bh / 2) + 0.5, PREC.line);
    hair(c, 0, Math.round(y + bh / 2) - 0.5, w, Math.round(y + bh / 2) - 0.5, PREC.line);
    ui(c, this.bannerText, w / 2, y - 2, size, PREC.text, 700, 'center');
    c.fillStyle = found ? PREC.green : missed ? PREC.red : PREC.blue;
    c.fillRect(w / 2 - tw / 2, y + size / 2 + 2, tw * e, 2);
    c.restore();
  }
}

/** Inter Display text, sentence case (Precision). */
function ui(c: C2D, s: string, x: number, y: number, size: number, col: string, weight = 600, align: CanvasTextAlign = 'left', max?: number): void {
  c.font = `${weight} ${size}px ${UI}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillStyle = col;
  if (max) {
    const tw = c.measureText(s).width;
    if (tw > max) c.font = `${weight} ${Math.max(8, Math.floor((size * max) / tw))}px ${UI}`;
  }
  c.fillText(s, x, y);
}

/** A crisp 1 px line. */
function hair(c: C2D, x1: number, y1: number, x2: number, y2: number, col: string): void {
  c.strokeStyle = col;
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  c.stroke();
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
