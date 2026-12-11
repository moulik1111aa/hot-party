// Measures what the room sends during each game: messages and bytes a second to one guest, and snapshot sizes.
// node .run/netload.mjs [gameId] [players]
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
  const ht = hub.host();
  const stat = { msgs: 0, bytes: 0, snaps: 0, snapBytes: 0, snapMax: 0, evs: 0, sends: 0 };
  let guest = -1;
  const wrap = { ...ht, send: (id: number, raw: string) => { stat.sends++; if (id === guest) { stat.msgs++; stat.bytes += raw.length; if (raw.startsWith('{"t":"snap"')) { stat.snaps++; stat.snapBytes += raw.length; if (raw.length > stat.snapMax && process.env.PEEK) (globalThis as any).peek = raw; stat.snapMax = Math.max(stat.snapMax, raw.length); } else if (raw.startsWith('{"t":"ev"')) stat.evs++; } ht.send(id, raw); } };
  room.attach(wrap);
  let ended: any = null, t0 = 0, playing = false;
  const ps: any[] = [];
  for (let i = 0; i < n; i++) {
    const p: any = {};
    p.client = new RoomClient(() => hub.client(), `P${i}`, {
      start: (_g: any, seed: number, _at: any, players: number[]) => (p.start = { seed, players }),
      snap: (d: any, at: number) => p.view?.snap(d, at),
      ev: (d: any, at: number) => { p.view?.ev(d, at); p.bot?.ev?.(d); },
      end: (ranks: any, line: string) => (ended = { ranks, line }),
    }, () => now);
    ps.push(p);
    await flush();
  }
  guest = 1001; // the second client's transport id
  ps[0].client.command({ do: 'pick', game: def.id });
  ps[0].client.command({ do: 'start' });
  await flush();
  for (const p of ps) {
    const st = p.client.state!;
    const players = p.start!.players.map((id: number) => ({ id, name: st.players.find((x: any) => x.id === id)!.name, color: COLORS[0] }));
    const ctx = { me: p.client.you, players, seed: p.start!.seed, seat: p.start!.players.indexOf(p.client.you), send: (d: unknown) => p.client.input(d), clock: () => p.client.clock(), sound: new Sound(), fx: new Fx() };
    p.view = def.view(); p.view.mount(el, ctx); p.bot = BOTS[def.id]?.(ctx) ?? null;
  }
  for (let f = 0; f < 60 * 400 && !ended; f++) {
    now += 1000 / 60; room.step();
    if (!playing && (room as any).phase === 'play') { playing = true; t0 = now; for (const k in stat) (stat as any)[k] = 0; }
    if (f % 2 === 0) await flush();
    for (const p of ps) p.bot?.tick?.(now, p.view);
  }
  await flush();
  for (const p of ps) p.client.close();
  room.close();
  const s = (now - t0) / 1000;
  return `${def.id.padEnd(8)} ${n}p ${Math.round(s)}s  guest: ${(stat.msgs / s).toFixed(0)} msg/s ${(stat.bytes / s / 1024).toFixed(1)} KB/s  snap avg ${Math.round(stat.snapBytes / Math.max(1, stat.snaps))} B max ${stat.snapMax} B  ev ${(stat.evs / s).toFixed(1)}/s  host sends ${(stat.sends / s).toFixed(0)}/s`;
}

const only = process.argv[2], np = Number(process.argv[3] ?? 0);
for (const def of GAME_LIST) {
  if (only && only !== 'all' && def.id !== only) continue;
  console.log(await play(def, np ? Math.min(def.max, Math.max(def.min, np)) : def.max));
  if (process.env.PEEK) console.log(String((globalThis as any).peek).slice(0, 1500));
}
