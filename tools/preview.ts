// Plays a game headlessly with bots on a fake clock and draws every player's screen to PNG files,
// so each game's look and logic can be checked without phones. Usage:
//   node --experimental-strip-types tools/preview.ts <game> [players] [seconds...]
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

let simNow = 1000;
(globalThis as any).performance.now = () => simNow;
const require = createRequire(import.meta.url);
const fontDir = require.resolve('@fontsource/fredoka/package.json').replace('package.json', 'files/');
for (const wt of [400, 500, 600, 700]) GlobalFonts.registerFromPath(`${fontDir}fredoka-latin-${wt}-normal.woff2`, 'Fredoka');

const { GAMES } = await import('../src/games/index.ts');
const { BOTS } = await import('./bots.ts');
const { Room } = await import('../src/net/room.ts');
const { LocalHub } = await import('../src/net/transport.ts');
const { RoomClient } = await import('../src/net/client.ts');
const { COLORS } = await import('../src/net/protocol.ts');
const { Fx } = await import('../src/render/fx.ts');
const { Sound } = await import('../src/ui/sound.ts');

const id = process.argv[2] ?? 'pulse';
const n = Number(process.argv[3] ?? 4);
const shots = (process.argv[4] ?? '2,8,16,30').split(',').map(Number);
const def = GAMES[id];
if (!def) throw new Error(`no game ${id}; have ${Object.keys(GAMES).join(', ')}`);

const W = 360, H = 720, SCALE = 1;
const hub = new LocalHub();
const room = new Room({ name: 'TEST', games: GAMES, now: () => simNow, introMs: 500 });
room.attach(hub.host());
const flush = () => new Promise((r) => setImmediate(r));

interface P { client: any; view: any; canvas: any; fx: any; bot: any; started: boolean; players: number[]; seed: number }
const ps: P[] = [];
for (let i = 0; i < n; i++) {
  const p: P = { client: null, view: null, canvas: createCanvas(W * SCALE, H * SCALE), fx: new Fx(), bot: null, started: false, players: [], seed: 0 };
  p.client = new RoomClient(() => hub.client(), ['Moulik', 'Ana', 'Ravi', 'Zoe', 'Kai', 'Mia', 'Leo', 'Ivy'][i], {
    start: (_g: string, seed: number, _at: number, players: number[]) => {
      p.seed = seed;
      p.players = players;
    },
    snap: (d: unknown, at: number) => p.view?.snap(d, at),
    ev: (d: unknown, at: number) => {
      p.view?.ev(d, at);
      p.bot?.ev?.(d);
    },
    end: (ranks: unknown, line: string) => console.log('END', line, JSON.stringify(ranks)),
  }, () => simNow);
  ps.push(p);
}
for (let i = 0; i < 20; i++) await flush();
ps[0].client.command({ do: 'pick', game: id });
await flush();
ps[0].client.command({ do: 'start' });
for (let i = 0; i < 10; i++) await flush();

const el = { addEventListener() {}, removeEventListener() {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }) };
for (const p of ps) {
  const st = p.client.state;
  const players = p.players.map((pid: number) => {
    const info = st.players.find((x: any) => x.id === pid);
    return { id: pid, name: info.name, color: COLORS[info.color] };
  });
  const ctx = { me: p.client.you, players, seed: p.seed, seat: p.players.indexOf(p.client.you), send: (d: unknown) => p.client.input(d), clock: () => p.client.clock(), sound: new Sound(), fx: p.fx };
  p.view = def.view();
  p.view.mount(el, ctx);
  p.bot = BOTS[id]?.(ctx) ?? null;
}

mkdirSync('/tmp/preview', { recursive: true });
const dt = 1 / 60;
let shot = 0;
const sheets: any[] = [];
for (let f = 0; simNow < 1000 + (shots[shots.length - 1] + 0.01) * 1000; f++) {
  simNow += dt * 1000;
  room.step();
  await flush();
  for (const p of ps) {
    p.bot?.tick?.(simNow, p.view);
    p.fx.update(dt);
  }
  const tSec = (simNow - 1000) / 1000;
  if (shot < shots.length && tSec >= shots[shot]) {
    const sheet = createCanvas(W * n + 10 * (n - 1), H);
    const sc = sheet.getContext('2d');
    ps.forEach((p, i) => {
      const c = p.canvas.getContext('2d');
      c.save();
      const [ox, oy] = p.fx.offset();
      c.translate(ox, oy);
      p.view.frame(c, W, H, tSec, dt);
      c.restore();
      p.fx.draw(c, W, H);
      sc.drawImage(p.canvas, i * (W + 10), 0);
    });
    const file = `/tmp/preview/${id}-${String(shots[shot]).padStart(3, '0')}.png`;
    writeFileSync(file, sheet.toBuffer('image/png'));
    console.log('wrote', file);
    shot++;
  } else if (f % 6 === 0) {
    // still exercise drawing between shots, so errors show
    for (const p of ps) p.view.frame(p.canvas.getContext('2d'), W, H, tSec, dt);
  }
  if (f % 600 === 0) console.log('t', tSec.toFixed(0), JSON.stringify(ps[0].view.s ? { ph: ps[0].view.s.ph, lot: ps[0].view.s.lot, hold: ps[0].view.s.hold } : null));
  if (room.state().phase !== 'play' && room.state().phase !== 'intro' && tSec > 2) {
    console.log('phase', room.state().phase, 'at', tSec.toFixed(1));
    break;
  }
}
console.log('scores', room.state().players.map((p: any) => `${p.name}:${p.score}`).join(' '));
room.close();
for (const p of ps) p.client.close();
process.exit(0);
