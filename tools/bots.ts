// Simple bots for the preview tool and the tests: they play each game badly but legally.
import type { ViewCtx } from '../src/games/api.ts';
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
import { RUNES } from '../src/games/rune.ts';
import { COLS, DIRS, dist, open } from '../src/games/whisper.ts';
import { gateX, gateY } from '../src/games/spark.ts';
import { PIV_Y } from '../src/games/pinball.ts';
import { PER, slotOf } from '../src/games/mosaic.ts';

export interface Bot {
  tick?(now: number, view: any): void;
  ev?(d: unknown): void;
}

export const BOTS: Record<string, (ctx: ViewCtx) => Bot> = {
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
    const skill = 0.6 + Math.random() * 0.35;
    return {
      tick(now, view) {
        const s = view.s;
        if (!s) return;
        for (const b of s.balls) {
          for (const side of [0, 1]) {
            const px = ctx.seat + (side ? 0.8 : 0.2) + (side ? -0.12 : 0.12);
            if (Math.abs(b.x - px) < 0.16 && b.y > PIV_Y - 0.2 && b.y < PIV_Y + 0.05 && Math.random() < skill * 0.5) upUntil[side] = now + 220;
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
        const target = gateY(ctx.seat, s.level, ctx.clock() + tGate * 1000 + 40) + (Math.random() - 0.5) * 0.12;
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
          const d = dist(m.w, m.gold);
          const runner = s.ps.filter((p: any) => p.team === s.team)[Math.floor(Math.random() * 9) % Math.max(1, s.ps.filter((p: any) => p.team === s.team).length)];
          if (!runner) return;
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
    let target = -1, lastRound = -1, p = 60;
    return {
      tick(_n, view) {
        const s = view.s;
        if (!s) return;
        if (s.round !== lastRound) {
          lastRound = s.round;
          // each bot aims at the chord note for its seat (players talk to each other in real life)
          target = 60 + s.pcs[ctx.seat % s.pcs.length] + (ctx.seat >= s.pcs.length ? 12 : 0);
        }
        p += Math.sign(target - p) * Math.min(0.15, Math.abs(target - p));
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
    const jit = (pts: [number, number][]) => pts.map(([x, y]) => [x + (Math.random() - 0.5) * skill, y + (Math.random() - 0.5) * skill] as [number, number]);
    return {
      tick(_n, view) {
        const s = view.s;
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
        if (!s || s.ph !== 'plan' || s.turn === last || !s.alive.includes(ctx.me)) return;
        last = s.turn;
        const hexes = view.hexes as [number, number][];
        const cur = s.pos[ctx.me];
        const d = (a: [number, number], b: [number, number]) => (Math.abs(a[0] - b[0]) + Math.abs(a[0] + a[1] - b[0] - b[1]) + Math.abs(a[1] - b[1])) / 2;
        const near = hexes.map((h, i) => i).filter((i) => s.hp[i] > 0 && d(hexes[i], hexes[cur]) <= 1);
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
        while (sel.length < 3) {
          const i = Math.floor(Math.random() * s.n * s.n);
          if (s.own[i] !== ctx.me && !sel.some((p) => p[0] === i)) sel.push([i, Math.floor(Math.random() * 3)]);
        }
        view.sel = sel;
        ctx.send({ sel });
      },
    };
  },
  pulse: (ctx) => {
    let holding = false;
    const quitAt = 1500 + Math.random() * 7000;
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
          if (!since) since = now;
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
