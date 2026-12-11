// Plays one game with bots on a fake clock and saves phone-size stills of player 1's screen,
// optional clip frames, and how long each frame took to draw. Usage:
//   node --experimental-strip-types tools/shots.ts <game> <outDir> <stills e.g. 6,14,26> [clipStart] [clipSeconds]
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

let simNow = 1000;
(globalThis as any).performance.now = () => simNow;
const require = createRequire(import.meta.url);
const fontDir = require.resolve('@fontsource/fredoka/package.json').replace('package.json', 'files/');
for (const wt of [400, 500, 600, 700]) GlobalFonts.registerFromPath(`${fontDir}fredoka-latin-${wt}-normal.woff2`, 'Fredoka');

(globalThis as any).document ??= { createElement: () => createCanvas(1, 1) };
const { GAMES } = await import('../src/games/index.ts');
const { BOTS } = await import('../src/games/bots.ts');
const { Room } = await import('../src/net/room.ts');
const { LocalHub } = await import('../src/net/transport.ts');
const { RoomClient } = await import('../src/net/client.ts');
const { COLORS } = await import('../src/net/protocol.ts');
const { Fx } = await import('../src/render/fx.ts');
const { Sound } = await import('../src/ui/sound.ts');

const [id, out, stillArg, clipStartArg, clipLenArg] = process.argv.slice(2);
const def = GAMES[id];
const n = Math.min(def.max, Math.max(def.min, 4));
const stills = stillArg.split(',').map(Number);
const clipStart = Number(clipStartArg ?? -1), clipLen = Number(clipLenArg ?? 0);
const W = 390, H = 844, DPR = 2;
mkdirSync(out, { recursive: true });

const hub = new LocalHub();
const room = new Room({ name: 'TEST', games: GAMES, now: () => simNow, introMs: 300 });
room.attach(hub.host());
const flush = () => new Promise((r) => setImmediate(r));
const names = ['Moulik', 'Ana', 'Ravi', 'Zoe', 'Kai', 'Mia', 'Leo', 'Ivy'];
const ps: any[] = [];
for (let i = 0; i < n; i++) {
  const p: any = { fx: new Fx(), players: [], seed: 0 };
  p.client = new RoomClient(() => hub.client(), names[i], {
    start: (_g: string, seed: number, _at: number, players: number[]) => ((p.seed = seed), (p.players = players)),
    snap: (d: unknown, at: number) => p.view?.snap(d, at),
    ev: (d: unknown, at: number) => (p.view?.ev(d, at), p.bot?.ev?.(d)),
    end: () => {},
  }, () => simNow);
  ps.push(p);
  for (let k = 0; k < 4; k++) await flush();
  p.client.color((i * 3) % COLORS.length);
}
for (let i = 0; i < 10; i++) await flush();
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
  p.view = def.view();
  p.view.mount(el, { me: p.client.you, players, seed: p.seed, seat: p.players.indexOf(p.client.you), send: (d: unknown) => p.client.input(d), clock: () => p.client.clock(), sound: new Sound(), fx: p.fx });
  p.bot = BOTS[id]?.(p.view.ctx ?? { me: p.client.you, players, seed: p.seed, seat: p.players.indexOf(p.client.you), send: (d: unknown) => p.client.input(d), clock: () => p.client.clock(), sound: new Sound(), fx: p.fx }) ?? null;
}
const cv = createCanvas(W * DPR, H * DPR);
const c = cv.getContext('2d');
const dt = 1 / 60, times: number[] = [];
const draw = (t: number) => {
  const a = process.hrtime.bigint();
  c.setTransform(DPR, 0, 0, DPR, 0, 0);
  c.save();
  const [ox, oy] = ps[0].fx.offset();
  c.translate(ox, oy);
  ps[0].view.frame(c, W, H, t, dt);
  c.restore();
  ps[0].fx.draw(c, W, H);
  times.push(Number(process.hrtime.bigint() - a) / 1e6);
};
let si = 0, clipN = 0;
const end = Math.max(stills[stills.length - 1], clipStart + clipLen);
for (let f = 0; ; f++) {
  simNow += dt * 1000;
  room.step();
  await flush();
  for (const p of ps) {
    p.bot?.tick?.(simNow, p.view);
    p.fx.update(dt);
  }
  const t = (simNow - 1000) / 1000;
  const phase = room.state().phase;
  if (phase !== 'play' && phase !== 'intro' && t > 2) { console.log(id, 'ended at', t.toFixed(1)); break; }
  draw(t);
  if (si < stills.length && t >= stills[si]) writeFileSync(`${out}/${id}-${stills[si++]}s.png`, cv.toBuffer('image/png'));
  if (clipLen && t >= clipStart && t < clipStart + clipLen && f % 2 === 0) writeFileSync(`${out}/clip-${id}-${String(clipN++).padStart(4, '0')}.png`, cv.toBuffer('image/png'));
  if (t > end) break;
}
times.sort((a, b) => a - b);
const avg = times.reduce((a, b) => a + b, 0) / times.length;
console.log(JSON.stringify({ id, frames: times.length, avgMs: +avg.toFixed(2), p95Ms: +times[Math.floor(times.length * 0.95)].toFixed(2), maxMs: +times[times.length - 1].toFixed(2) }));
room.close();
for (const p of ps) p.client.close();
process.exit(0);
