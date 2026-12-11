// Messages between the room's host (the authority, running on the host phone) and each player's screen.
// The hub only relays them; nothing is stored anywhere. Every message is one small JSON object.

export const PROTOCOL = 1;

export const COLORS = ['#FF4D6D', '#FF9F1C', '#FFD23F', '#3DDC97', '#4CC9F0', '#9B5DE5', '#F15BB5', '#00F5D4'] as const;

export interface PlayerInfo {
  id: number;
  name: string;
  color: number; // index into COLORS
  host: boolean;
  online: boolean;
  score: number; // party score, across games
}

export type Phase = 'lobby' | 'intro' | 'play' | 'results' | 'podium';

export interface LobbyState {
  room: string;
  phase: Phase;
  players: PlayerInfo[];
  game: string | null; // id of the game being played or picked
  queue: string[]; // games the host has lined up
  round: number;
}

/** Player screen to host. */
export type ToHost =
  | { t: 'hello'; v: number; name: string; resume?: string }
  | { t: 'color'; color: number }
  | { t: 'in'; d: unknown; s: number } // game input, with the sender's sequence number
  | { t: 'ping'; c: number } // c = the sender's clock, ms
  | { t: 'ready'; r: number }; // this screen has the game for round r loaded and can start

/** Host to player screen. */
export type ToPlayer =
  | { t: 'welcome'; you: number; resume: string; v: number }
  | { t: 'refused'; why: 'full' | 'started' | 'version' | 'name' | 'kicked' }
  | { t: 'lobby'; s: LobbyState }
  | { t: 'start'; game: string; seed: number; at: number; players: number[]; r?: number } // at = host clock ms when play begins; r = round
  | { t: 'snap'; d: unknown; at: number; ack: number } // game state; ack = last input seq the host applied for you
  | { t: 'ev'; d: unknown; at: number } // a one-off game event (hit, win, beat...)
  | { t: 'end'; ranks: { id: number; place: number; points: number }[]; line: string }
  | { t: 'pong'; c: number; h: number }; // h = host clock when answered

// Game states are full of long decimals (0.08274296227515343). Three places is finer than any screen can show
// and makes messages up to four times smaller on the hotspot.
const trim = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);

export function encode(m: ToHost | ToPlayer): string {
  return m.t === 'snap' || m.t === 'ev' ? JSON.stringify(m, trim) : JSON.stringify(m);
}

/** Parses a message and checks its shape just enough that a bad message cannot break the room. */
export function decodeToHost(raw: string): ToHost | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'hello':
      return typeof o.name === 'string' && typeof o.v === 'number' ? { t: 'hello', v: o.v, name: o.name, resume: typeof o.resume === 'string' ? o.resume : undefined } : null;
    case 'color':
      return Number.isInteger(o.color) ? { t: 'color', color: o.color as number } : null;
    case 'in':
      return typeof o.s === 'number' ? { t: 'in', d: o.d, s: o.s } : null;
    case 'ping':
      return typeof o.c === 'number' ? { t: 'ping', c: o.c } : null;
    case 'ready':
      return typeof o.r === 'number' ? { t: 'ready', r: o.r } : null;
  }
  return null;
}

export function decodeToPlayer(raw: string): ToPlayer | null {
  try {
    const m = JSON.parse(raw);
    return m && typeof m === 'object' && typeof m.t === 'string' ? (m as ToPlayer) : null;
  } catch {
    return null;
  }
}

/** A name a player may use: trimmed, 1 to 14 characters, no control characters. */
export function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, 14);
}
