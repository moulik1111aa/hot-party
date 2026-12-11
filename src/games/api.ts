// What every game provides. The host half runs only on the host's device; the view half on every screen.

export interface Rank {
  id: number;
  place: number; // 1 is best; ties share a place
  points: number; // added to the party score
}

export interface HostApi {
  /** Send an event to every screen (a hit, a bloom, a beat). */
  emit(d: unknown): void;
  /** Send an event to one player only (a secret: who you steer, your seed). */
  to(pid: number, d: unknown): void;
  now(): number;
  name(pid: number): string;
}

export interface HostGame {
  init(players: number[], seed: number, api: HostApi): void;
  input(pid: number, d: unknown): void;
  /** dt in seconds (at most 0.1), now in host ms. */
  tick(dt: number, now: number): void;
  /** What player pid's screen needs to draw now. Kept small: sent up to 20 times a second. */
  snapshot(pid: number): unknown;
  done(): { ranks: Rank[]; line: string } | null;
  left?(pid: number): void;
  rejoin?(pid: number): void;
}

export interface ViewCtx {
  me: number;
  players: { id: number; name: string; color: string }[];
  seed: number;
  /** Seat order: index of me among the players, for table-mode games. */
  seat: number;
  send(d: unknown): void;
  /** Host clock in ms, estimated on this screen. */
  clock(): number;
  sound: import('../ui/sound.ts').Sound;
  fx: import('../render/fx.ts').Fx;
}

export interface View {
  mount(canvas: HTMLCanvasElement, ctx: ViewCtx): void;
  snap(d: unknown, at: number): void;
  ev(d: unknown, at: number): void;
  /** Draw one frame. w and h in CSS pixels; the context is already scaled for the screen's density. */
  frame(c: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number): void;
  unmount?(): void;
}

export interface GameDef {
  id: string;
  name: string;
  min: number;
  max: number;
  kind: string;
  blurb: string;
  how: string[]; // three short lines for the intro screen
  accent: string;
  table?: boolean; // phones laid edge to edge in seat order
  host(): HostGame;
  view(): View;
}

/** Ranks from scores (higher is better), with shared places for ties and points 10, 7, 5, 3, 2, 1. */
export function rankByScore(scores: Map<number, number>): Rank[] {
  const pts = [10, 7, 5, 3, 2, 1];
  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const out: Rank[] = [];
  let place = 0, last = NaN;
  sorted.forEach(([id, s], i) => {
    if (s !== last) place = i + 1;
    last = s;
    out.push({ id, place, points: pts[place - 1] ?? 1 });
  });
  return out;
}

/** A small seeded random generator, so host and screens can share layouts from one seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** "Ana and Ravi" style list of everyone in first place, or null when one player leads alone. */
export function tieLine(ranks: Rank[], name: (id: number) => string): string | null {
  const top = ranks.filter((r) => r.place === 1).map((r) => name(r.id));
  if (top.length < 2) return null;
  return top.length === ranks.length ? 'Everyone tied' : `${top.slice(0, -1).join(', ')} and ${top[top.length - 1]} tied for first`;
}
