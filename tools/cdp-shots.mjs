// Phone-size screenshots of every page and game in real Chrome, for checking how Hot looks.
// Runs in CI on the runner's own Chrome: node tools/cdp-shots.mjs <dist dir> <out dir>
// It serves dist/ on localhost, drives the app through window.hot (only set when the page address starts with #shot),
// and talks to Chrome over the DevTools protocol with Node's built-in WebSocket. No packages needed.
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, extname } from 'node:path';

const [dist = 'dist', out = 'shots'] = process.argv.slice(2);
const chrome = process.env.CHROME_PATH || 'google-chrome';
let W = 360, H = 780, DPR = 2; // a narrow phone, like the ones at a real party
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.txt': 'text/plain' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir(out, { recursive: true });
const server = createServer(async (req, res) => {
  const asked = decodeURIComponent(new URL(req.url, 'http://x').pathname), path = asked.endsWith('/') ? `${asked}index.html` : asked;
  try {
    const body = await readFile(join(dist, path));
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = server.address().port;

const dir = `/tmp/hot-shots-${Date.now()}`;
const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', `--window-size=${W},${H}`, `http://127.0.0.1:${port}/#shot`], { stdio: ['ignore', 'ignore', 'pipe'] });
let errText = '';
proc.stderr.on('data', (d) => (errText += d).length > 4000 && (errText = errText.slice(-4000)));
let devPort = 0;
for (let i = 0; i < 160 && !devPort; i++) {
  await sleep(250);
  devPort = Number((await readFile(`${dir}/DevToolsActivePort`, 'utf8').catch(() => '')).split('\n')[0]) || 0;
}
if (!devPort) throw new Error('Chrome did not start\n' + errText);
const list = await fetch(`http://127.0.0.1:${devPort}/json/list`).then((r) => r.json());
console.log('targets', JSON.stringify(list.map((t) => [t.type, t.url])));
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
const logs = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) {
    const { ok, no } = waiting.get(m.id);
    waiting.delete(m.id);
    m.error ? no(new Error(m.error.message)) : ok(m.result);
  } else if (m.method === 'Runtime.exceptionThrown') logs.push('error: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
  else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('console: ' + m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 300));
});
const cdp = (method, params = {}) => new Promise((ok, no) => {
  const id = ++seq;
  waiting.set(id, { ok, no });
  ws.send(JSON.stringify({ id, method, params }));
});
const run = async (expr) => {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expr.slice(0, 60)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n${logs.join("\n")}`);
  return r.result.value;
};
const shot = async (name, full = false) => {
  let clip;
  if (full) {
    const hgt = await run('Math.max(document.documentElement.scrollHeight, document.querySelector(".screen")?.scrollHeight ?? 0, innerHeight)');
    await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: Math.min(hgt, 3000), deviceScaleFactor: DPR, mobile: true });
    await sleep(400);
  }
  const r = await cdp('Page.captureScreenshot', { format: 'png', clip });
  await writeFile(join(out, `${name}.png`), Buffer.from(r.data, 'base64'));
  if (full) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: true });
    await sleep(200);
  }
  console.log('shot', name);
};
const fps = () => run(`new Promise((r) => { let n = 0, worst = 0, last = performance.now(); const t0 = last;
  const f = (t) => { n++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 2000) requestAnimationFrame(f); else r({ fps: Math.round(n * 1000 / (t - t0)), worstMs: Math.round(worst) }); };
  requestAnimationFrame(f); })`);

await cdp('Runtime.enable');
await cdp('Page.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: true });
await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
console.log('navigate', JSON.stringify(await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#shot` })));
// the page first asks for /hub.json, then shows the landing page
for (let i = 0; i < 60; i++) {
  await sleep(250);
  if (await run('typeof hot !== "undefined"').catch(() => false)) break;
  if (i === 59) {
    console.log(await run('location.href + " " + document.body.innerHTML.slice(0, 300)').catch((e) => String(e)), logs);
    throw new Error('the app did not start');
  }
}
await sleep(800);
const report = { fps: {} };

await shot('01-landing');
await run('hot.home()');
await sleep(900);
await shot('02-name');
await run(`hot.name = 'Moulik'; hot.info = { hotspot: true, ssid: 'Hot-CHILI', pass: 'ember-42', ip: '192.168.43.1', port: 8080, token: 'x', all: [{ iface: 'ap0', ip: '192.168.43.1' }] }; hot.tryBots()`);
await sleep(2500);
await shot('03-lobby-codes', true);
await run(`document.querySelector('.check details') && (document.querySelector('.check details').open = true)`);
await shot('03b-lobby-check');
// a narrow phone with a long hotspot name and address, then the same with large system text (zoom 1.3)
{
  const keepW = W;
  W = 360;
  await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: true });
  await run(`hot.info = { hotspot: true, ssid: 'AndroidShare_5727', pass: '3skrg5qx9e3qgxv', ip: '10.166.109.137', port: 8080, token: 'x', all: [{ iface: 'ap0', ip: '10.166.109.137' }] }; hot.lobby()`);
  await sleep(900);
  await shot('03c-codes-360', true);
  await run(`document.body.style.zoom = '1.3'`);
  await sleep(500);
  await shot('03d-codes-360-big-text', true);
  await run(`document.body.style.zoom = ''`);
  W = keepW;
  await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: true });
}
await run(`hot.info = null; hot.lobby()`);
await sleep(1200);
await shot('04-lobby', true);
await run(`document.body.style.zoom = '1.3'`);
await sleep(500);
await shot('04b-lobby-big-text', true);
await run(`document.body.style.zoom = ''`);
await sleep(300);
await run(`window.scrollTo(0, 0); document.querySelector('.screen')?.scrollTo(0, 9999); document.querySelectorAll('.gc')[0].click()`);
await sleep(600);
await shot('05-picked');

// every game: pick, start, intro, play
const cards = await run(`[...document.querySelectorAll('.gc')].map((c) => ({ name: c.querySelector('.n').textContent, no: c.classList.contains('no') }))`);
for (let i = 0; i < cards.length; i++) {
  const slug = cards[i].name.toLowerCase().replace(/[^a-z]+/g, '-');
  const n = String(i + 1).padStart(2, '0');
  if (cards[i].no) {
    console.log('skip', cards[i].name, '(not for 4 players)');
    continue;
  }
  await run(`document.querySelectorAll('.gc')[${i}].click()`);
  await sleep(300);
  await run(`hot.startGame()`);
  await sleep(1600);
  if (i === 0) await shot(`06-intro-${slug}`);
  await sleep(4200);
  await shot(`g${n}-${slug}-a`);
  report.fps[cards[i].name] = await fps();
  await sleep(2500);
  await shot(`g${n}-${slug}-b`);
  if (i === 0) {
    // results, with made-up points for the four of us
    await run(`(() => { const ids = hot.st.players.map((p) => p.id); hot.onEnd(ids.map((id, k) => ({ id, place: k + 1, points: [40, 25, 15, 5][k] ?? 0 })), 'Moulik outbids everyone'); })()`);
    await sleep(2400);
    await shot('07-results');
    await run(`document.body.style.zoom = '1.3'`);
    await sleep(400);
    await shot('07b-results-big-text');
    await run(`document.body.style.zoom = ''`);
  }
  await run(`hot.client.command({ do: 'lobby' })`);
  await sleep(1500);
}
await run(`hot.st.players.forEach((p, k) => (p.score = [120, 95, 80, 40][k] ?? 0)); hot.podium()`);
await sleep(2600);
await shot('08-podium');
await run(`document.body.style.zoom = '1.3'`);
await sleep(500);
await shot('08b-podium-big-text', false);
await run(`document.body.style.zoom = ''`);
await sleep(300);
await run(`hot.waiting()`);
await sleep(900);
await shot('09-waiting');
await run(`hot.client.command({ do: 'lobby' })`);
await sleep(1200);
await run(`hot.roomMenu ? (hot.info = { hotspot: true }, hot.roomMenu()) : 0`);
await sleep(700);
await shot('10-sheet');

report.logs = logs.slice(0, 40);
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
ws.close();
proc.kill();
server.close();
process.exit(0);
