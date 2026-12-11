// Plays each game with bots on a fake clock and prints how long it ran and how the places came out.
// node .run/sim.mjs [gameId] [runs]
import { Room } from '../src/net/room.ts';
import { LocalHub } from '../src/net/transport.ts';
import { RoomClient } from '../src/net/client.ts';
import { GAME_LIST } from '../src/games/index.ts';
import { COLORS } from '../src/net/protocol.ts';
import { Fx } from '../src/render/fx.ts';
import { Sound } from '../src/ui/sound.ts';
import { BOTS } from '../src/games/bots.ts';

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
const el = { addEventListener() {}, removeEventListener() {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 720 }) };

async function play(def: (typeof GAME_LIST)[number], n: number) {
  let now = 1000;
  const hub = new LocalHub();
  const room = new Room({ name: 'SIM', games: { [def.id]: def }, now: () => now, introMs: 200 });
  room.attach(hub.host());
  let ended: any = null, evs = 0, t0 = 0;
  const ps: any[] = [];
  for (let i = 0; i < n; i++) {
    const p: any = {};
    p.client = new RoomClient(() => hub.client(), `P${i}`, {
      start: (_g: any, seed: number, _at: any, players: number[]) => (p.start = { seed, players }),
      snap: (d: any, at: number) => p.view?.snap(d, at),
      ev: (d: any, at: number) => { if (i === 0) evs++; p.view?.ev(d, at); p.bot?.ev?.(d); },
      end: (ranks: any, line: string) => (ended = { ranks, line }),
    }, () => now);
    ps.push(p);
    await flush();
  }
  ps[0].client.command({ do: 'pick', game: def.id });
  ps[0].client.command({ do: 'start' });
  await flush();
  t0 = now;
  for (const p of ps) {
    const st = p.client.state!;
    const players = p.start!.players.map((id: number) => ({ id, name: st.players.find((x: any) => x.id === id)!.name, color: COLORS[0] }));
    const ctx = { me: p.client.you, players, seed: p.start!.seed, seat: p.start!.players.indexOf(p.client.you), send: (d: unknown) => p.client.input(d), clock: () => p.client.clock(), sound: new Sound(), fx: new Fx() };
    p.view = def.view(); p.view.mount(el, ctx); p.bot = BOTS[def.id]?.(ctx) ?? null;
  }
  for (let f = 0; f < 60 * 400 && !ended; f++) {
    now += 1000 / 60; room.step();
    if (f % 2 === 0) await flush();
    for (const p of ps) p.bot?.tick?.(now, p.view);
  }
  await flush();
  for (const p of ps) p.client.close();
  room.close();
  const seatOf = (id: number) => ps[0].start.players.indexOf(id);
  return { secs: Math.round((now - t0) / 1000), ended: !!ended, line: ended?.line, places: ended ? ended.ranks.sort((a: any, b: any) => seatOf(a.id) - seatOf(b.id)).map((r: any) => r.place) : [], evs };
}

const only = process.argv[2], runs = Number(process.argv[3] ?? 4);
for (const def of GAME_LIST) {
  if (only && only !== 'all' && def.id !== only) continue;
  const counts = [...new Set([def.min, Math.min(def.max, 4), def.max])];
  for (const n of counts) {
    const rs = [];
    for (let k = 0; k < runs; k++) rs.push(await play(def, n));
    console.log(JSON.stringify({ game: def.id, n, secs: rs.map((r) => r.secs), allEnded: rs.every((r) => r.ended), places: rs.map((r) => r.places.join('')), events: rs.map((r) => r.evs), lines: rs.map((r) => r.line) }));
  }
}
