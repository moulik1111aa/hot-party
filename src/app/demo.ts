// Bot players for trying Hot on one screen: each bot is a real player connected through the in-page
// transport, with a hidden copy of the game's view that it reads to decide its moves.

import { GAMES } from '../games/index.ts';
import { BOTS, type Bot } from '../games/bots.ts';
import type { View, ViewCtx } from '../games/api.ts';
import { RoomClient } from '../net/client.ts';
import { COLORS } from '../net/protocol.ts';
import type { LocalHub } from '../net/transport.ts';
import { Fx } from '../render/fx.ts';
import { Sound } from '../ui/sound.ts';

const NAMES = ['Pip', 'Zuzu', 'Momo', 'Kiki', 'Bao', 'Tofu', 'Nori'];
const quiet = new Sound(); // bots make no noise
const fakeEl = { addEventListener() {}, removeEventListener() {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 720 }) };

/** Adds n bots to the room behind hub. Returns a function that removes them. */
export function addBots(hub: LocalHub, n: number): () => void {
  const bots: { client: RoomClient; view: View | null; bot: Bot | null }[] = [];
  for (let i = 0; i < n; i++) {
    const b: (typeof bots)[number] = { client: null as unknown as RoomClient, view: null, bot: null };
    b.client = new RoomClient(() => hub.client(), NAMES[i % NAMES.length], {
      start: (game, seed, _at, players, round) => {
        const def = GAMES[game], st = b.client.state;
        if (!def || !st || !players.includes(b.client.you)) return;
        b.client.ready(round);
        const ctx: ViewCtx = {
          me: b.client.you,
          players: players.map((id) => {
            const p = st.players.find((x) => x.id === id);
            return { id, name: p?.name ?? '?', color: COLORS[p?.color ?? 0] };
          }),
          seed,
          seat: players.indexOf(b.client.you),
          send: (d) => b.client.input(d),
          clock: () => b.client.clock(),
          sound: quiet,
          fx: new Fx(),
        };
        b.view = def.view();
        b.view.mount(fakeEl as unknown as HTMLCanvasElement, ctx);
        b.bot = BOTS[game]?.(ctx) ?? null;
      },
      snap: (d, at) => b.view?.snap(d, at),
      ev: (d, at) => {
        b.view?.ev(d, at);
        b.bot?.ev?.(d);
      },
      end: () => {
        b.view?.unmount?.();
        b.view = null;
        b.bot = null;
      },
    });
    bots.push(b);
  }
  const timer = setInterval(() => {
    const now = performance.now();
    for (const b of bots) if (b.view) b.bot?.tick?.(now, b.view);
  }, 1000 / 30);
  return () => {
    clearInterval(timer);
    for (const b of bots) b.client.close();
  };
}
