// Runs the real Java hub and checks that one guest that stops reading (a weak link, a locked phone) does not
// slow anyone else down, and that it catches up with the newest game state once it reads again.
// node tools/hubtest.mjs <classesDir>
import { spawn } from 'node:child_process';
import net from 'node:net';
import { randomBytes } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const java = spawn('java', ['-cp', process.argv[2] ?? '/tmp/jb', 'app.hot.party.HotHub', '/tmp', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
const info = await new Promise((r) => java.stdout.once('data', (d) => r(JSON.parse(String(d)))));
const url = (q = '') => `ws://127.0.0.1:${info.port}/ws${q}`;

const host = new WebSocket(url(`?host=${info.token}`));
const joined = [];
host.onmessage = (e) => { const m = String(e.data); if (m.startsWith('join:')) joined.push(Number(m.slice(5, m.indexOf('|')))); };
await new Promise((r) => (host.onopen = r));

// A fast guest: notes how late each snapshot arrives.
const fast = new WebSocket(url());
const late = [];
let fastSnaps = 0;
fast.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.t === 'snap') { fastSnaps++; late.push(Date.now() - m.at); } };
await new Promise((r) => (fast.onopen = r));

// A slow guest on a raw socket, so it can stop reading.
const slow = net.connect(info.port, '127.0.0.1');
slow.setNoDelay(true);
await new Promise((r) => slow.once('connect', r));
slow.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
let buf = Buffer.alloc(0), upgraded = false;
const slowMsgs = [];
slow.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  if (!upgraded) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; buf = buf.subarray(i + 4); upgraded = true; }
  for (;;) {
    if (buf.length < 2) return;
    let len = buf[1] & 127, off = 2;
    if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
    if (buf.length < off + len) return;
    slowMsgs.push(buf.subarray(off, off + len).toString());
    buf = buf.subarray(off + len);
  }
});
await sleep(300);
if (joined.length !== 2) throw new Error('guests did not join: ' + joined);
const [fastId, slowId] = joined;

// The slow guest stops reading; the host sends 20 snapshots a second of 4 KB to each guest for 12 s, plus events.
slow.pause();
const pad = 'x'.repeat(4000);
let n = 0;
const t0 = Date.now();
while (Date.now() - t0 < 12000) {
  n++;
  for (const id of [fastId, slowId]) host.send(`to:${id}|${JSON.stringify({ t: 'snap', d: { n, pad }, at: Date.now(), ack: 0 })}`);
  if (n % 3 === 0) host.send(`all|${JSON.stringify({ t: 'ev', d: { n }, at: Date.now() })}`);
  await sleep(50);
}
const worst = Math.max(...late), avg = late.reduce((a, b) => a + b, 0) / late.length;
console.log(`fast guest: ${fastSnaps}/${n} snapshots, average ${avg.toFixed(1)} ms late, worst ${worst} ms`);

// The slow guest reads again: the first snapshot it gets back must be recent, and old ones must have been dropped.
const before = slowMsgs.length;
slow.resume();
await sleep(1500);
const got = slowMsgs.slice(before).map((s) => JSON.parse(s));
const snaps = got.filter((m) => m.t === 'snap');
const lastN = snaps.at(-1)?.d.n ?? -1;
console.log(`slow guest after a 12 s stall: ${got.length} messages, ${snaps.length} snapshots, newest snapshot ${lastN} of ${n}`);
java.kill();
let ok = true;
if (worst > 250) { console.log('FAIL: the fast guest was held up by the slow one'); ok = false; }
if (lastN !== n) { console.log('FAIL: the slow guest did not get the newest state'); ok = false; }
if (snaps.length > n / 2) { console.log('FAIL: old snapshots were not dropped'); ok = false; }
console.log(ok ? 'hub ok' : 'hub FAILED');
process.exit(ok ? 0 : 1);
