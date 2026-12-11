// A player's screen: joins the room, keeps the host's clock, and passes game state to the game's view.

import { PROTOCOL, decodeToPlayer, encode, type LobbyState, type ToHost, type ToPlayer } from './protocol.ts';
import type { ClientTransport } from './transport.ts';

export interface ClientEvents {
  welcome(you: number): void;
  refused(why: string): void;
  lobby(s: LobbyState): void;
  start(game: string, seed: number, at: number, players: number[], round: number): void;
  snap(d: unknown, at: number, ack: number): void;
  ev(d: unknown, at: number): void;
  end(ranks: { id: number; place: number; points: number }[], line: string): void;
  lost(): void;
}

export class RoomClient {
  you = 0;
  state: LobbyState | null = null;
  private seq = 0;
  private resume: string | undefined;
  private offset = 0; // host clock minus our clock
  private bestRtt = Infinity;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private open = false;
  private closed = false;

  constructor(
    private makeTransport: () => ClientTransport,
    private name: string,
    private on: Partial<ClientEvents>,
    private now: () => number = () => performance.now(),
    resume?: string,
  ) {
    this.resume = resume;
    this.connect();
  }

  private tr: ClientTransport | null = null;
  private tries = 0;

  private connect(): void {
    const tr = this.makeTransport();
    this.tr = tr;
    tr.connect({
      onOpen: () => {
        this.open = true;
        this.tries = 0;
        this.raw({ t: 'hello', v: PROTOCOL, name: this.name, resume: this.resume });
        this.ping();
        // A few quick pings first, so the clock is right before the first countdown.
        for (const ms of [150, 300, 450]) setTimeout(() => this.ping(), ms);
        if (!this.pinger) this.pinger = setInterval(() => this.ping(), 1500);
      },
      onMessage: (raw) => this.message(raw),
      onClose: () => {
        this.open = false;
        if (this.closed) return;
        // Wi-Fi blips and a locked screen drop the link: try again with the resume code to keep the seat.
        if (this.tries++ < 40) setTimeout(() => !this.closed && this.connect(), Math.min(3000, 300 + this.tries * 200));
        else this.on.lost?.();
      },
    });
  }

  /** True while the link to the host is up. */
  get connected(): boolean {
    return this.open;
  }

  /** The code that gets this seat back after a dropped link (kept by the page, never stored elsewhere). */
  get resumeCode(): string | undefined {
    return this.resume;
  }

  private raw(m: ToHost): void {
    if (this.open) this.tr?.send(encode(m));
  }

  private ping(): void {
    this.raw({ t: 'ping', c: this.now() });
  }

  /** Host clock, in ms, as estimated here. */
  clock(): number {
    return this.now() + this.offset;
  }

  input(d: unknown): void {
    this.raw({ t: 'in', d, s: ++this.seq });
  }

  /** Tells the host this screen has the game loaded, so play starts when everyone can see it. */
  ready(round: number): void {
    this.raw({ t: 'ready', r: round });
  }

  color(c: number): void {
    this.raw({ t: 'color', color: c });
  }

  /** Host-only room commands (pick a game, start, skip...). The room ignores them from anyone else. */
  command(c: Record<string, unknown>): void {
    this.input({ room: c });
  }

  close(): void {
    this.closed = true;
    if (this.pinger) clearInterval(this.pinger);
    this.tr?.close();
  }

  private message(raw: string): void {
    const m: ToPlayer | null = decodeToPlayer(raw);
    if (!m) return;
    switch (m.t) {
      case 'welcome':
        this.you = m.you;
        this.resume = m.resume;
        this.on.welcome?.(m.you);
        break;
      case 'refused':
        this.closed = true;
        this.on.refused?.(m.why);
        break;
      case 'lobby':
        this.state = m.s;
        this.on.lobby?.(m.s);
        break;
      case 'start':
        this.on.start?.(m.game, m.seed, m.at, m.players, m.r ?? 0);
        break;
      case 'snap':
        this.on.snap?.(m.d, m.at, m.ack);
        break;
      case 'ev':
        this.on.ev?.(m.d, m.at);
        break;
      case 'end':
        this.on.end?.(m.ranks, m.line);
        break;
      case 'pong': {
        const t1 = this.now(), rtt = t1 - m.c;
        // Keep the estimate from the quickest round trip seen; let it age so drift is followed.
        this.bestRtt = Math.min(this.bestRtt * 1.05 + 1, rtt);
        if (rtt <= this.bestRtt + 2) this.offset = m.h - (m.c + rtt / 2);
        break;
      }
    }
  }
}
