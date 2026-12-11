// Every game, start to finish, with bots on a fake clock: it must end, rank everyone and never throw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/net/room.ts';
import { LocalHub } from '../src/net/transport.ts';
import { RoomClient } from '../src/net/client.ts';
import { GAME_LIST } from '../src/games/index.ts';
import { COLORS } from '../src/net/protocol.ts';
import { Fx } from '../src/render/fx.ts';
import { Sound } from '../src/ui/sound.ts';
import { BOTS } from '../src/games/bots.ts';

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
};
const el = { addEventListener() {}, removeEventListener() {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 720 }) };

for (const def of GAME_LIST) {
  const n = Math.min(def.max, Math.max(def.min, 4));
  test(`${def.name} plays to the end with ${n} players`, async () => {
    let now = 1000;
    const hub = new LocalHub();
    const room = new Room({ name: 'TEST', games: { [def.id]: def }, now: () => now, introMs: 200 });
    room.attach(hub.host());
    let ended: { ranks: { id: number; place: number; points: number }[]; line: string } | null = null;
    const ps: { client: RoomClient; view: any; bot: any; start?: { seed: number; players: number[] } }[] = [];
    for (let i = 0; i < n; i++) {
      const p: (typeof ps)[number] = { client: null as unknown as RoomClient, view: null, bot: null };
      p.client = new RoomClient(() => hub.client(), `P${i}`, {
        start: (_g, seed, _at, players) => (p.start = { seed, players }),
        snap: (d, at) => p.view?.snap(d, at),
        ev: (d, at) => {
          p.view?.ev(d, at);
          p.bot?.ev?.(d);
        },
        end: (ranks, line) => (ended = { ranks, line }),
      }, () => now);
      ps.push(p);
      await flush();
    }
    ps[0].client.command({ do: 'pick', game: def.id });
    ps[0].client.command({ do: 'start' });
    await flush();
    for (const p of ps) {
      assert.ok(p.start, 'every player got the start');
      const st = p.client.state!;
      const players = p.start!.players.map((id) => ({ id, name: st.players.find((x) => x.id === id)!.name, color: COLORS[0] }));
      const ctx = { me: p.client.you, players, seed: p.start!.seed, seat: p.start!.players.indexOf(p.client.you), send: (d: unknown) => p.client.input(d), clock: () => p.client.clock(), sound: new Sound(), fx: new Fx() };
      p.view = def.view();
      p.view.mount(el as unknown as HTMLCanvasElement, ctx);
      p.bot = BOTS[def.id]?.(ctx) ?? null;
    }
    for (let f = 0; f < 60 * 400 && !ended; f++) {
      now += 1000 / 60;
      room.step();
      if (f % 2 === 0) await flush();
      for (const p of ps) p.bot?.tick?.(now, p.view);
    }
    await flush();
    assert.ok(ended, 'the game ended within 400 seconds');
    const e = ended as unknown as { ranks: { id: number; place: number }[]; line: string };
    assert.equal(e.ranks.length, n);
    assert.ok(e.ranks.every((r) => r.place >= 1 && r.place <= n));
    assert.ok(e.line.length > 0);
    for (const p of ps) p.client.close();
    room.close();
  });
}
