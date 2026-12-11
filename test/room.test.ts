// The room and its players over the in-page transport: joining, colours, names, rejoining and kicking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/net/room.ts';
import { LocalHub } from '../src/net/transport.ts';
import { RoomClient } from '../src/net/client.ts';
import { GAMES } from '../src/games/index.ts';
import { cleanName } from '../src/net/protocol.ts';

const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

test('names are cleaned and trimmed', () => {
  assert.equal(cleanName('  Moulik​  '), 'Moulik');
  assert.equal(cleanName('A very long name indeed'), 'A very long na');
  assert.equal(cleanName('\u0000\u0007'), '');
});

test('first player is host, names stay unique, colours are unique', async () => {
  let now = 0;
  const hub = new LocalHub();
  const room = new Room({ name: 'TEST', games: GAMES, now: () => now });
  room.attach(hub.host());
  const a = new RoomClient(() => hub.client(), 'Ana', {}, () => now);
  await flush();
  const b = new RoomClient(() => hub.client(), 'ana', {}, () => now);
  await flush();
  const s = room.state();
  assert.equal(s.players.length, 2);
  assert.equal(s.players[0].host, true);
  assert.equal(s.players[1].host, false);
  assert.notEqual(s.players[0].name.toLowerCase(), s.players[1].name.toLowerCase());
  b.color(s.players[0].color); // taken: refused quietly
  await flush();
  assert.notEqual(room.state().players[1].color, room.state().players[0].color);
  a.close();
  b.close();
  room.close();
});

test('a player who drops mid-game gets their seat and the game seed back', async () => {
  let now = 1000;
  const hub = new LocalHub();
  const room = new Room({ name: 'TEST', games: GAMES, now: () => now, introMs: 100 });
  room.attach(hub.host());
  const seeds: number[] = [];
  const a = new RoomClient(() => hub.client(), 'Ana', { start: (_g, seed) => seeds.push(seed) }, () => now);
  await flush();
  const b = new RoomClient(() => hub.client(), 'Ben', {}, () => now);
  await flush();
  a.command({ do: 'pick', game: 'lantern' });
  a.command({ do: 'start' });
  await flush();
  const bId = b.you, resume = b.resumeCode;
  b.close();
  await flush();
  const seeds2: number[] = [];
  const b2 = new RoomClient(() => hub.client(), 'Ben', { start: (_g, seed) => seeds2.push(seed) }, () => now, resume);
  await flush();
  assert.equal(b2.you, bId);
  assert.equal(seeds2[0], seeds[0]);
  assert.ok(seeds[0] !== 0);
  a.close();
  b2.close();
  room.close();
});

test('the host can remove a player, who is told and not let back in by reconnecting', async () => {
  let now = 0;
  const hub = new LocalHub();
  const room = new Room({ name: 'TEST', games: GAMES, now: () => now });
  room.attach(hub.host());
  const a = new RoomClient(() => hub.client(), 'Ana', {}, () => now);
  await flush();
  let told = '';
  const b = new RoomClient(() => hub.client(), 'Ben', { refused: (w) => (told = w) }, () => now);
  await flush();
  a.command({ do: 'kick', id: b.you });
  await flush();
  await new Promise((r) => setTimeout(r, 260));
  await flush();
  assert.equal(told, 'kicked');
  assert.equal(room.state().players.length, 1);
  a.close();
  b.close();
  room.close();
});

test('play waits for every phone to load the game, but never more than the cap', async () => {
  for (const readyAll of [true, false]) {
    let now = 1000;
    const hub = new LocalHub();
    const room = new Room({ name: 'TEST', games: GAMES, now: () => now, introMs: 1000, readyWaitMs: 2500 });
    room.attach(hub.host());
    const a = new RoomClient(() => hub.client(), 'Ana', { start: (_g, _s, _at, _p, r) => a.ready(r) }, () => now);
    await flush();
    const b = new RoomClient(() => hub.client(), 'Ben', { start: (_g, _s, _at, _p, r) => readyAll && setTimeout(() => b.ready(r), 0) }, () => now);
    await flush();
    a.command({ do: 'pick', game: 'lantern' });
    a.command({ do: 'start' });
    await flush();
    await new Promise((r) => setTimeout(r, 5));
    await flush();
    now += 1100;
    room.step();
    assert.equal(room.state().phase, readyAll ? 'play' : 'intro', readyAll ? 'everyone ready: play starts on time' : 'one phone not ready: the room waits');
    now += 2500;
    room.step();
    assert.equal(room.state().phase, 'play', 'the wait is capped');
    a.close();
    b.close();
    room.close();
  }
});

test('a phone that comes back during the results is shown them', async () => {
  let now = 1000;
  const hub = new LocalHub();
  const room = new Room({ name: 'TEST', games: GAMES, now: () => now, introMs: 10, readyWaitMs: 0 });
  room.attach(hub.host());
  const a = new RoomClient(() => hub.client(), 'Ana', {}, () => now);
  await flush();
  const b = new RoomClient(() => hub.client(), 'Ben', {}, () => now);
  await flush();
  a.command({ do: 'pick', game: 'lantern' });
  a.command({ do: 'start' });
  await flush();
  now += 20;
  room.step();
  a.command({ do: 'skip' });
  await flush();
  assert.equal(room.state().phase, 'results');
  const resume = b.resumeCode;
  b.close();
  await flush();
  let ended: unknown = null;
  const b2 = new RoomClient(() => hub.client(), 'Ben', { end: (ranks) => (ended = ranks) }, () => now, resume);
  await flush();
  assert.ok(Array.isArray(ended), 'the results were sent again');
  a.close();
  b2.close();
  room.close();
});

test('game messages are rounded to three places', async () => {
  const { encode } = await import('../src/net/protocol.ts');
  const raw = encode({ t: 'snap', d: { x: 0.08274296227515343, n: 3400, s: 'a' }, at: 22250.000000000036, ack: 1 });
  assert.equal(raw, '{"t":"snap","d":{"x":0.083,"n":3400,"s":"a"},"at":22250,"ack":1}');
});
