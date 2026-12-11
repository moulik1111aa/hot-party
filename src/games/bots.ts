// Simple bots for the preview tool and the tests: they play each game badly but legally.
import type { ViewCtx } from './api.ts';
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
import { RUNES } from './rune.ts';
import { COLS, DIRS, dist, open } from './whisper.ts';
import { gateX, gateY } from './spark.ts';
import { PIV_Y } from './pinball.ts';
import { PER, slotOf } from './mosaic.ts';
import { PW as HPW } from './huddle.ts';

export interface Bot {
  tick?(now: number, view: any): void;
  ev?(d: unknown): void;
}

export const BOTS: Record<string, (ctx: ViewCtx) => Bot> = {
  huddle: (ctx) => {
    let last = 0, m = 0, j = 0, lastX = -9, stillFor = 0, jumpOff = 0, beat = -1;
    const send = (nm: number, nj: number) => {
      if (nm !== m) ctx.send({ m: (m = nm) });
      if (nj !== j) ctx.send({ j: (j = nj) });
    };
    return {
      tick(now, view) {
        const s = view.s, lv = view.lv;
        if (!s || !lv || s.ph !== 'play') return send(0, 0);
        if (now - last < 90) return;
        last = now;
        const me = s.ps.find((p: number[]) => p[0] === ctx.me);
        if (!me) return;
        const x = me[1] + HPW / 2, y = me[2], ground = (me[5] & 1) !== 0, seat = ctx.seat;
        let tx = lv.exit[0] + 0.5, stomp = false;
        const hasC = lv.g.some((r: string[]) => r.includes('c'));
        let pushing = false;
        if (s.b && s.b[0] < 29.5 && x < s.b[0] + 2.5) {
          // lean on the crate from the left; climb down if standing on it
          if (y > s.b[1] - 0.5 && x < s.b[0]) (tx = s.b[0] + 1), (pushing = true);
          else tx = s.b[0] - 1;
        }
        let reach = false;
        if (s.key && s.key[2] < 0 && seat % 2 === 0) {
          // a key up on a shelf: wait beside it and hop onto whoever is there
          const high = s.key[1] < y - 1.5;
          tx = high && y + 0.9 > s.key[1] + 0.75 ? s.key[0] - 1.5 : s.key[0] + 0.3;
          reach = high && Math.abs(tx - x) < 0.5;
        }
        let first = false;
        lv.plates.forEach((p: any, i: number) => {
          const shut = (s.g[i] ?? 0) < 0.5, mid = (p.x0 + p.x1) / 2;
          if (!shut || first) return;
          if (p.gx > p.x0 && x < p.gx) (tx = mid), (first = true);
          if (hasC && i === 0) tx = s.ch === ctx.me ? mid : 7;
          if (lv.see >= 0 && p.row < 8) {
            // a switch up on the cliff: fling someone there with the see-saw
            if (y < p.row + 0.5) tx = mid;
            else if (x < p.gx) {
              if (seat === 0 || s.act < 2) tx = lv.see + 2.5;
              else (tx = lv.see - 2.4 + ((seat - 1) % 3) * 0.95), (stomp = true);
            }
          }
        });
        const hp = lv.plates.findIndex((p: any) => p.row < 8), high = lv.plates[hp];
        if (high && lv.see >= 0 && y < high.row + 0.5 && s.key && s.key[2] < 0 && (s.g[hp] ?? 0) > 0.5) tx = s.key[0] + 0.3;
        let nm = Math.abs(tx - x) > 0.35 ? Math.sign(tx - x) : 0;
        if (high && !ground && me[4] < -8 && x < high.gx + 1 && x > lv.see) nm = 1; // flung: steer onto the cliff
        stillFor = nm && Math.abs(x - lastX) < 0.02 ? stillFor + 1 : 0;
        lastX = x;
        let nj = 0;
        const solo = s.act < 2 && !!high && y > 9 && x < high.gx && Math.abs(tx - x) < 0.5; // alone, the see-saw is a spring
        const wantJump = (stillFor > 3 + (seat % 4) * 3 && !pushing) || (solo && Math.abs(tx - x) < 0.6) || (reach && Math.random() < 0.15);
        // stompers jump together on a shared beat of the host clock
        const b = Math.floor(ctx.clock() / 1100);
        if (stomp && ground && Math.abs(tx - x) < 0.6 && b !== beat) (beat = b), (jumpOff = now + 200);
        if (wantJump && now > jumpOff + 120) {
          jumpOff = now + 260;
          stillFor = 0;
        }
        if (now < jumpOff) nj = 1;
        if (stomp && ground && j) nj = 0;
        send(nm, nj);
      },
    };
  },
  mosaic: (ctx) => {
    let last = 0;
    return {
      tick(now, view) {
        const s = view.s;
        if (!s || now - last < 700 + Math.random() * 600) return;
        last = now;
        const seat = ctx.seat, mine = Array.from({ length: PER }, (_, k) => seat * PER + k).filter((sl) => s.tiles[sl] !== sl);
        // a tile of mine that belongs here: put it home
        for (const sl of mine) {
          const tile = s.tiles[sl];
          if (slotOf(tile).p === seat && s.tiles[tile] !== tile) return ctx.send({ swap: [sl, tile] });
        }
        // a tile that belongs elsewhere: pass it toward its phone
        for (const sl of mine) {
          const tp = slotOf(s.tiles[sl]).p;
          if (tp === seat) continue;
          return ctx.send({ give: [sl, tp > seat ? 1 : -1, slotOf(sl).r] });
        }
      },
    };
  },
  pinball: (ctx) => {
    let upUntil = [0, 0], sent = [false, false];
    // like a person: decide once per ball approach whether they react, with a short reaction delay
    const skill = 0.82 + Math.random() * 0.14, plan = new Map<string, { at: number; until: number }>();
    return {
      tick(now, view) {
        const s = view.s;
        if (!s) return;
        for (const [k, p] of plan) if (now > p.until) plan.delete(k);
        for (const b of s.balls) {
          for (const side of [0, 1]) {
            const px = ctx.seat + (side ? 0.8 : 0.2) + (side ? -0.12 : 0.12), key = `${b.id}:${side}`;
            if (!(Math.abs(b.x - px) < 0.16 && b.y > PIV_Y - 0.2 && b.y < PIV_Y + 0.05)) continue;
            if (!plan.has(key)) plan.set(key, { at: Math.random() < skill ? now + 30 + Math.random() * 110 : -1, until: now + 700 });
            const p = plan.get(key)!;
            if (p.at > 0 && now >= p.at && now < p.at + 200) upUntil[side] = now + 200;
          }
        }
        for (const side of [0, 1]) {
          const up = now < upUntil[side];
          if (up !== sent[side]) {
            sent[side] = up;
            ctx.send(side ? { R: up } : { L: up });
          }
        }
      },
    };
  },
  spark: (ctx) => {
    let since = -1;
    return {
      tick(now, view) {
        const s = view.s;
        if (!s || s.p !== ctx.seat || (s.mode !== 'drift' && s.mode !== 'held')) {
          since = -1;
          return;
        }
        if (since < 0) since = now + 500 + Math.random() * 1200;
        if (now < since) return;
        since = now + 99999;
        const vx = s.dir * (1.1 + Math.random() * 0.5), x = clamp(s.x, 0.3, 0.7);
        const tGate = Math.abs(gateX(s.dir) - x) / Math.abs(vx);
        // aim gets shakier as the gates speed up, like a person's would
        const target = gateY(ctx.seat, s.level, ctx.clock() + tGate * 1000 + 40) + (Math.random() - 0.5) * (0.1 + 0.02 * s.level);
        let vy = (target - s.y) / tGate;
        ctx.send({ fling: [x, s.y, vx, vy] });
      },
    };
  },
  whisper: (ctx) => {
    let last = 0, prev = -1;
    const visits = new Map<number, number>();
    return {
      tick(now, view) {
        const s = view.s, m = view.m;
        if (!s || !m || s.ph !== 'play' || now - last < (view.isNav() ? 1400 : 260)) return;
        last = now;
        if (view.isNav()) {
          // point each of my runners one step along the best path
          const runner = s.ps.filter((p: any) => p.team === s.team)[Math.floor(Math.random() * 9) % Math.max(1, s.ps.filter((p: any) => p.team === s.team).length)];
          if (!runner) return;
          // the chest is locked until the team holds a shard: steer to the nearest one first
          let goal = m.gold;
          if (!s.key) {
            const fromR = dist(m.w, [runner.x, runner.y]);
            const left = m.shards.filter((_: any, k: number) => !(s.got & (1 << k))).sort((a: any, b: any) => fromR[a[1] * COLS + a[0]] - fromR[b[1] * COLS + b[0]]);
            if (left.length) goal = left[0];
          }
          const d = dist(m.w, goal);
          let best = -1;
          for (let k = 0; k < 4; k++) if (open(m.w, runner.x, runner.y, k) && d[(runner.y + DIRS[k][1]) * COLS + runner.x + DIRS[k][0]] < d[runner.y * COLS + runner.x]) best = k;
          if (best < 0) return;
          const have = s.arrows.find((a: any) => a.x === runner.x && a.y === runner.y);
          if (!have || have.d !== best) ctx.send({ tap: [runner.x, runner.y] });
          return;
        }
        const here = s.me.y * COLS + s.me.x;
        visits.set(here, (visits.get(here) ?? 0) + 1);
        const arrow = s.arrows.find((a: any) => a.x === s.me.x && a.y === s.me.y);
        let dir = arrow && open(m.w, s.me.x, s.me.y, arrow.d) ? arrow.d : -1;
        if (dir < 0 && s.hint) {
          // the gold pointer: head roughly toward the treasure, avoiding well-trodden squares
          const left = m.shards.filter((_: any, k: number) => !(s.got & (1 << k)));
          const g = s.key || !left.length ? m.gold : left.sort((a: any, b: any) => Math.hypot(a[0] - s.me.x, a[1] - s.me.y) - Math.hypot(b[0] - s.me.x, b[1] - s.me.y))[0];
          const cost = (k: number) => {
            const nx = s.me.x + DIRS[k][0], ny = s.me.y + DIRS[k][1];
            return Math.abs(nx - g[0]) + Math.abs(ny - g[1]) + 2 * (visits.get(ny * COLS + nx) ?? 0) + Math.random();
          };
          dir = [0, 1, 2, 3].filter((k) => open(m.w, s.me.x, s.me.y, k)).sort((a, b) => cost(a) - cost(b))[0] ?? -1;
        }
        if (dir < 0) {
          const opts = [0, 1, 2, 3].filter((k) => open(m.w, s.me.x, s.me.y, k));
          opts.sort((a, b) => (visits.get((s.me.y + DIRS[a][1]) * COLS + s.me.x + DIRS[a][0]) ?? 0) - (visits.get((s.me.y + DIRS[b][1]) * COLS + s.me.x + DIRS[b][0]) ?? 0) + (Math.random() - 0.5));
          dir = opts.find((k) => (k + 2) % 4 !== prev) ?? opts[0];
        }
        prev = dir;
        ctx.send({ mv: dir });
      },
    };
  },
  puppet: (ctx) => {
    let last = 0, guessed = -1;
    return {
      tick(now, view) {
        const s = view.s;
        if (!s || now - last < 60) return;
        last = now;
        if (s.ph === 'race') {
          const pup = s.rs.find((r: any) => r.id === s.pup);
          const next = view.hs.find((x: number) => x > pup.x);
          const lead = s.order === 'help' ? 30 + Math.random() * 20 : 10 + Math.random() * 70;
          if (next !== undefined && next - pup.x < lead && !pup.air) ctx.send({ jump: true });
          ctx.send({ run: pup.st > (s.order === 'help' ? 40 : 10) });
        } else if (s.ph === 'guess' && guessed !== s.round) {
          guessed = s.round;
          ctx.send({ gorder: Math.random() < 0.5 ? 'help' : 'sink' });
          const others = ctx.players.filter((p) => p.id !== ctx.me);
          ctx.send({ guess: others[Math.floor(Math.random() * others.length)].id });
        }
      },
    };
  },
  lantern: (ctx) => {
    let last = 0, wander = Math.random() * 6.28, lampAt = 0;
    return {
      tick(now, view) {
        const s = view.s;
        if (!s || now - last < 100) return;
        last = now;
        let tx = 0, ty = 0;
        const fly = [...s.ff].sort((a: any, b: any) => Math.hypot(a.x - s.me.x, a.y - s.me.y) - Math.hypot(b.x - s.me.x, b.y - s.me.y))[0];
        const prey = s.ps.find((p: any) => p.on && Math.hypot(p.x - s.me.x, p.y - s.me.y) < 140);
        if (prey) [tx, ty] = [prey.x - s.me.x, prey.y - s.me.y];
        else if (fly) [tx, ty] = [fly.x - s.me.x, fly.y - s.me.y];
        else {
          wander += (Math.random() - 0.5) * 0.6;
          [tx, ty] = [Math.cos(wander), Math.sin(wander)];
          if (s.me.x < 80 || s.me.x > 820 || s.me.y < 80 || s.me.y > 820) [tx, ty] = [450 - s.me.x, 450 - s.me.y];
        }
        const l = Math.hypot(tx, ty) || 1;
        ctx.send({ mx: tx / l, my: ty / l });
        if (prey && s.me.cd === 0 && Math.hypot(prey.x - s.me.x, prey.y - s.me.y) < 110) ctx.send({ pounce: true });
        if (now - lampAt > 4000 + Math.random() * 3000) {
          lampAt = now;
          ctx.send({ lamp: s.me.bat > 40 ? !s.me.on : false });
        }
      },
    };
  },
  chord: (ctx) => {
    let target = -1, lastRound = -1, p = 60, wait = 0;
    return {
      tick(n, view) {
        const s = view.s;
        if (!s) return;
        if (s.round !== lastRound) {
          lastRound = s.round;
          // each bot aims at the chord note for its seat (players talk to each other in real life), kept on the slider
          target = 60 + s.pcs[ctx.seat % s.pcs.length] + (ctx.seat >= s.pcs.length ? 12 : 0);
          if (target > 78.5) target -= 12;
          wait = n + 600 + Math.random() * 3000; // people take a moment to hear the room
        }
        if (n > wait) p += Math.sign(target - p) * Math.min(0.15, Math.abs(target - p));
        view.pitch = p;
        ctx.send({ p });
      },
    };
  },
  beat: (ctx) => {
    let last = -1;
    const sloppy = 40 + Math.random() * 120;
    return {
      tick(_n, view) {
        const s = view.s;
        if (!s) return;
        const now = ctx.clock(), k = Math.round((now - s.start) / s.period);
        if (k <= last || k < 0) return;
        const target = s.start + k * s.period + (Math.random() - 0.5) * sloppy;
        if (now >= target) {
          last = k;
          ctx.send({ dir: Math.floor(Math.random() * 4), at: Math.round(now) });
        }
      },
    };
  },
  rune: (ctx) => {
    let did = '';
    const skill = 0.02 + Math.random() * 0.1;
    const jit = (pts: [number, number][]) => {
      const k = skill * (0.4 + Math.random() * 1.8); // some strokes go better than others
      return pts.map(([x, y]) => [x + (Math.random() - 0.5) * k, y + (Math.random() - 0.5) * k] as [number, number]);
    };
    return {
      tick(_n, view) {
        const s = view.s;
        if (s?.watch && s.bet < 0 && s.role !== 'attack' && s.role !== 'block' && Math.random() < 0.02) ctx.send({ bet: Math.random() < 0.5 ? s.watch.a : s.watch.b });
        if (!s || !s.mine) return;
        const key = s.ph + s.mine.ex + s.round;
        if (key === did) return;
        if (s.ph === 'cast' && s.role === 'attack') {
          did = key;
          const pts = jit(RUNES[s.mine.rune].pts.flatMap((p: any, i: number, a: any[]) => (i ? [[(p[0] + a[i - 1][0]) / 2, (p[1] + a[i - 1][1]) / 2], p] : [p])));
          view.inked = pts;
          ctx.send({ stroke: pts });
        } else if (s.ph === 'block' && s.role === 'block' && s.mine.stroke?.length) {
          did = key;
          const pts = jit(s.mine.stroke.map(([x, y]: [number, number]) => [1 - x, y]));
          view.inked = pts;
          ctx.send({ stroke: pts });
        }
      },
    };
  },
  fault: (ctx) => {
    let last = -1;
    return {
      tick(_n, view) {
        const s = view.s;
        if (!s || s.ph !== 'plan' || s.turn === last || s.pos[ctx.me] === undefined) return;
        last = s.turn;
        const hexes = view.hexes as [number, number][];
        const cur = s.pos[ctx.me];
        if (!s.alive.includes(ctx.me)) {
          // ghost: crack near a living player
          const live = s.alive.map((p: number) => s.pos[p]).filter((i: number) => s.hp[i] > 0);
          const cr = live.length ? live[Math.floor(Math.random() * live.length)] : -1;
          s.plan = { mv: -1, cr };
          ctx.send({ cr });
          return;
        }
        const d = (a: [number, number], b: [number, number]) => (Math.abs(a[0] - b[0]) + Math.abs(a[0] + a[1] - b[0] - b[1]) + Math.abs(a[1] - b[1])) / 2;
        const near0 = hexes.map((h, i) => i).filter((i) => s.hp[i] > 0 && d(hexes[i], hexes[cur]) <= 1);
        const near = near0.filter((i) => s.hp[i] > 1).length && Math.random() < 0.8 ? near0.filter((i) => s.hp[i] > 1) : near0;
        const far = hexes.map((h, i) => i).filter((i) => s.hp[i] > 0 && d(hexes[i], hexes[cur]) <= 3 && d(hexes[i], hexes[cur]) >= 1);
        const mv = near[Math.floor(Math.random() * near.length)], cr = far[Math.floor(Math.random() * far.length)];
        s.plan = { mv, cr };
        ctx.send({ mv });
        ctx.send({ cr });
      },
    };
  },
  bloom: (ctx) => {
    let lastWave = -1;
    return {
      tick(_now, view) {
        const s = view.s;
        if (!s || s.ph !== 'plant' || s.wave === lastWave) return;
        lastWave = s.wave;
        const sel: [number, number][] = [];
        const beat = [2, 0, 1]; // the type that beats sun, leaf, rain
        for (let tries = 0; sel.length < (s.cap ?? 3) && tries < 500; tries++) {
          const i = Math.floor(Math.random() * s.n * s.n);
          if (s.own[i] === ctx.me || sel.some((p) => p[0] === i)) continue;
          sel.push([i, s.own[i] >= 0 && Math.random() < 0.6 ? beat[s.kind[i]] : Math.floor(Math.random() * 3)]);
        }
        view.sel = sel;
        ctx.send({ sel });
      },
    };
  },
  pulse: (ctx) => {
    let holding = false;
    let quitAt = 3000;
    let since = 0;
    return {
      tick(now, view) {
        const s = view.s;
        if (!s) return;
        if (s.ph === 'ready' && !holding) {
          holding = true;
          ctx.send({ h: 1 });
        }
        if (s.ph === 'bid' && holding) {
          if (!since) {
            since = now;
            const v = s.lots?.[s.lot]?.v ?? 5;
            quitAt = Math.max(300, (300 + Math.random() * Math.max(1, v) * 450) * (0.5 + (s.heat ?? 100) / 200));
          }
          if (now - since > quitAt) {
            holding = false;
            ctx.send({ h: 0 });
          }
        }
        if (s.ph === 'won' && holding) {
          holding = false;
          since = 0;
          ctx.send({ h: 0 });
        }
        if (s.ph === 'won') since = 0;
      },
    };
  },
};
