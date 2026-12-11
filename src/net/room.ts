// The room: runs on the host's device and is the single authority for the lobby and every game.
// Player screens send inputs; the room runs the game and sends back state. Nothing is stored:
// names and scores live in memory until the room closes.

import { COLORS, PROTOCOL, cleanName, decodeToHost, encode, type LobbyState, type Phase, type PlayerInfo, type ToPlayer } from './protocol.ts';
import type { HostTransport } from './transport.ts';
import type { GameDef, HostGame, Rank } from '../games/api.ts';

export interface RoomOptions {
  name: string; // room code shown to players, e.g. CHILI
  games: Record<string, GameDef>;
  now?: () => number; // ms clock (tests can drive it)
  snapRate?: number; // snapshots a second
  introMs?: number;
  resultsMs?: number;
  readyWaitMs?: number; // longest the room waits after the countdown for phones that have not loaded the game
  maxPlayers?: number;
}

interface Seat extends PlayerInfo {
  resume: string;
  link: { tr: number; id: number } | null; // which transport and connection id
  lastSeq: number;
}

const rid = () => Math.random().toString(36).slice(2, 10);

export class Room {
  readonly code: string;
  private tr: HostTransport[] = [];
  private seats = new Map<number, Seat>();
  private byLink = new Map<string, number>();
  private nextPlayer = 1;
  private phase: Phase = 'lobby';
  private game: string | null = null;
  private queue: string[] = [];
  private round = 0;
  private mix = false; // a lined-up run of games, which ends on the podium
  private running: HostGame | null = null;
  private inGame: number[] = [];
  private phaseEnds = 0;
  private seed = 0;
  private lastSnap = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private now: () => number;
  private lastTick = 0;
  private ready = new Set<number>(); // players whose screen has this round's game loaded
  private lastEnd: ToPlayer | null = null;
  onChange: (s: LobbyState) => void = () => {};

  constructor(private opt: RoomOptions) {
    this.code = opt.name;
    this.now = opt.now ?? (() => performance.now());
  }

  /** Attach a way for players to reach the room (hub, local, peer). The first seat to say hello becomes host. */
  attach(t: HostTransport): void {
    const tr = this.tr.push(t) - 1;
    t.start({
      onJoin: () => {},
      onLeave: (id) => this.drop(tr, id),
      onMessage: (id, raw) => this.message(tr, id, raw),
    });
  }

  /** Drive the room from a timer (the app) or by calling step() (tests). */
  run(hz = 60): void {
    this.lastTick = this.now();
    this.timer = setInterval(() => this.step(), 1000 / hz);
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    for (const t of this.tr) t.close();
  }

  state(): LobbyState {
    return {
      room: this.code,
      phase: this.phase,
      players: [...this.seats.values()].map(({ id, name, color, host, online, score }) => ({ id, name, color, host, online, score })),
      game: this.game,
      queue: [...this.queue],
      round: this.round,
    };
  }

  private send(seat: Seat, m: ToPlayer): void {
    if (seat.link) this.tr[seat.link.tr].send(seat.link.id, encode(m));
  }
  private all(m: ToPlayer): void {
    const raw = encode(m);
    for (const s of this.seats.values()) if (s.link) this.tr[s.link.tr].send(s.link.id, raw);
  }
  private lobby(): void {
    const s = this.state();
    this.all({ t: 'lobby', s });
    this.onChange(s);
  }

  private message(tr: number, id: number, raw: string): void {
    const m = decodeToHost(raw);
    if (!m) return;
    const key = `${tr}:${id}`;
    const pid = this.byLink.get(key);
    if (m.t === 'ping') {
      this.tr[tr].send(id, encode({ t: 'pong', c: m.c, h: this.now() }));
      return;
    }
    if (m.t === 'hello') return this.hello(tr, id, m.v, m.name, m.resume);
    const seat = pid === undefined ? undefined : this.seats.get(pid);
    if (!seat) return;
    if (m.t === 'ready') {
      if (m.r === this.round) this.ready.add(seat.id);
    } else if (m.t === 'color') {
      if (this.phase === 'lobby' && m.color >= 0 && m.color < COLORS.length && ![...this.seats.values()].some((s) => s !== seat && s.color === m.color)) {
        seat.color = m.color;
        this.lobby();
      }
    } else if (m.t === 'in') {
      if (m.s <= seat.lastSeq && m.s !== 0) return; // old or repeated input
      seat.lastSeq = m.s;
      this.input(seat, m.d);
    }
  }

  private hello(tr: number, id: number, v: number, rawName: string, resume?: string): void {
    const refuse = (why: 'full' | 'started' | 'version' | 'name') => {
      this.tr[tr].send(id, encode({ t: 'refused', why }));
    };
    if (v !== PROTOCOL) return refuse('version');
    const back = resume ? [...this.seats.values()].find((s) => s.resume === resume) : undefined;
    let seat: Seat;
    if (back) {
      seat = back;
      if (seat.link) this.byLink.delete(`${seat.link.tr}:${seat.link.id}`);
    } else {
      const name = cleanName(rawName);
      if (!name) return refuse('name');
      if (this.seats.size >= (this.opt.maxPlayers ?? 8)) return refuse('full');
      const used = new Set([...this.seats.values()].map((s) => s.color));
      const color = [...COLORS.keys()].find((c) => !used.has(c)) ?? 0;
      const taken = new Set([...this.seats.values()].map((s) => s.name.toLowerCase()));
      let unique = name;
      for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name.slice(0, 12)} ${n}`;
      seat = { id: this.nextPlayer++, name: unique, color, host: this.seats.size === 0, online: true, score: 0, resume: rid() + rid(), link: null, lastSeq: 0 };
      this.seats.set(seat.id, seat);
    }
    seat.link = { tr, id };
    seat.online = true;
    seat.lastSeq = 0;
    this.byLink.set(`${tr}:${id}`, seat.id);
    this.send(seat, { t: 'welcome', you: seat.id, resume: seat.resume, v: PROTOCOL });
    this.lobby();
    // A player who comes back mid-game is told what is being played.
    if (this.running && (this.phase === 'play' || this.phase === 'intro') && this.inGame.includes(seat.id) && this.game) {
      this.send(seat, { t: 'start', game: this.game, seed: this.seed, at: this.phaseEnds, players: this.inGame, r: this.round });
      this.running.rejoin?.(seat.id);
      if (this.phase === 'play') this.send(seat, { t: 'snap', d: this.running.snapshot(seat.id), at: this.now(), ack: seat.lastSeq });
    } else if (this.phase === 'results' && this.lastEnd && this.inGame.includes(seat.id)) {
      // Back during the results: show them too, not a blank screen.
      if (this.game) this.send(seat, { t: 'start', game: this.game, seed: this.seed, at: this.now(), players: this.inGame, r: this.round });
      this.send(seat, this.lastEnd);
    }
  }

  private drop(tr: number, id: number): void {
    const key = `${tr}:${id}`;
    const pid = this.byLink.get(key);
    this.byLink.delete(key);
    const seat = pid === undefined ? undefined : this.seats.get(pid);
    if (!seat) return;
    seat.link = null;
    seat.online = false;
    if (this.phase === 'lobby' && !seat.host) this.seats.delete(seat.id);
    this.running?.left?.(seat.id);
    this.lobby();
  }

  // ---- what the host player can do (their screen calls these through 'in' messages) ----

  private input(seat: Seat, d: unknown): void {
    const o = (d ?? {}) as Record<string, unknown>;
    if (o.room && seat.host) return this.hostCommand(o.room as Record<string, unknown>);
    if (this.phase === 'play' && this.running && this.inGame.includes(seat.id)) this.running.input(seat.id, d);
  }

  private hostCommand(c: Record<string, unknown>): void {
    if (c.do === 'pick' && typeof c.game === 'string' && this.opt.games[c.game] && this.phase === 'lobby') {
      this.game = c.game;
      this.lobby();
    } else if (c.do === 'queue' && Array.isArray(c.games) && this.phase === 'lobby') {
      this.queue = c.games.filter((g): g is string => typeof g === 'string' && !!this.opt.games[g]).slice(0, 24);
      this.lobby();
    } else if (c.do === 'start' && this.phase === 'lobby') {
      if (!this.game && this.queue.length) this.game = this.queue.shift()!;
      this.mix = this.queue.length > 0;
      if (this.game) this.begin(this.game);
    } else if (c.do === 'skip' && (this.phase === 'play' || this.phase === 'intro')) {
      this.finish({ ranks: this.inGame.map((id) => ({ id, place: 1, points: 0 })), line: 'Game skipped' });
    } else if (c.do === 'kick' && typeof c.id === 'number') {
      const s = this.seats.get(c.id);
      if (s && !s.host) {
        if (s.link) {
          this.send(s, { t: 'refused', why: 'kicked' });
          const { tr, id } = s.link;
          setTimeout(() => this.tr[tr].kick(id), 600);
        }
        this.seats.delete(s.id);
        this.lobby();
      }
    } else if (c.do === 'lobby') {
      this.phase = 'lobby';
      this.running = null;
      this.queue = [];
      this.mix = false;
      this.lobby();
    } else if (c.do === 'reset' && this.phase === 'lobby') {
      for (const s of this.seats.values()) s.score = 0;
      this.round = 0;
      this.lobby();
    }
  }

  /** Who can play now, and whether the game takes that many. */
  canStart(game: string): { ok: boolean; why?: string } {
    const def = this.opt.games[game];
    const n = [...this.seats.values()].filter((s) => s.online).length;
    if (!def) return { ok: false, why: 'Unknown game' };
    if (n < def.min) return { ok: false, why: `Needs ${def.min} players` };
    if (n > def.max) return { ok: false, why: `Takes up to ${def.max} players` };
    return { ok: true };
  }

  private begin(game: string): void {
    const can = this.canStart(game);
    if (!can.ok) {
      this.game = game;
      this.lobby();
      return;
    }
    const def = this.opt.games[game];
    this.inGame = [...this.seats.values()].filter((s) => s.online).map((s) => s.id);
    const seed = (Math.random() * 2 ** 31) | 0;
    this.seed = seed;
    this.running = def.host();
    this.running.init(this.inGame, seed, {
      emit: (d) => this.all({ t: 'ev', d, at: this.now() }),
      to: (pid, d) => {
        const s = this.seats.get(pid);
        if (s) this.send(s, { t: 'ev', d, at: this.now() });
      },
      now: () => this.now(),
      name: (pid) => this.seats.get(pid)?.name ?? '?',
    });
    this.phase = 'intro';
    this.game = game;
    this.round++;
    this.ready.clear();
    this.lastEnd = null;
    this.phaseEnds = this.now() + (this.opt.introMs ?? 4500);
    this.all({ t: 'start', game, seed, at: this.phaseEnds, players: this.inGame, r: this.round });
    this.lobby();
  }

  private finish(r: { ranks: Rank[]; line: string }): void {
    for (const k of r.ranks) {
      const s = this.seats.get(k.id);
      if (s) s.score += k.points;
    }
    this.running = null;
    this.phase = 'results';
    this.phaseEnds = this.now() + (this.opt.resultsMs ?? 6000);
    this.lastEnd = { t: 'end', ranks: r.ranks, line: r.line };
    this.all(this.lastEnd);
    this.lobby();
  }

  /** One step of the room clock: phase timers, the game's tick and snapshots. */
  step(): void {
    const now = this.now(), dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    // Play starts when the countdown is over and every phone in the game has it loaded, or 2.5 s after, so one
    // slow or missing phone cannot hold the party.
    if (this.phase === 'intro' && now >= this.phaseEnds) {
      const waiting = this.inGame.filter((id) => this.seats.get(id)?.online && !this.ready.has(id));
      if (!waiting.length || now >= this.phaseEnds + (this.opt.readyWaitMs ?? 2500)) {
        this.phase = 'play';
        this.lobby();
      }
    }
    if (this.phase === 'play' && this.running) {
      this.running.tick(dt, now);
      if (now - this.lastSnap >= 1000 / (this.opt.snapRate ?? 20)) {
        this.lastSnap = now;
        // A link that is backed up skips this snapshot; the next one carries the whole state anyway.
        const busy = this.tr.map((t) => t.busy?.() ?? false);
        for (const s of this.seats.values()) {
          if (!s.link || !this.inGame.includes(s.id) || busy[s.link.tr]) continue;
          this.send(s, { t: 'snap', d: this.running.snapshot(s.id), at: now, ack: s.lastSeq });
        }
      }
      const done = this.running.done();
      if (done) this.finish(done);
    } else if (this.phase === 'results' && now >= this.phaseEnds) {
      if (this.queue.length) {
        this.phase = 'lobby';
        this.begin(this.queue.shift()!);
      } else {
        this.phase = this.mix ? 'podium' : 'lobby';
        this.mix = false;
        this.lobby();
      }
    }
  }
}
