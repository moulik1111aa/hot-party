// Simple bots for the preview tool and the tests: they play each game badly but legally.
import type { ViewCtx } from '../src/games/api.ts';
import { RUNES } from '../src/games/rune.ts';

export interface Bot {
  tick?(now: number, view: any): void;
  ev?(d: unknown): void;
}

export const BOTS: Record<string, (ctx: ViewCtx) => Bot> = {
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
