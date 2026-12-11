// Simple bots for the preview tool and the tests: they play each game badly but legally.
import type { ViewCtx } from '../src/games/api.ts';
import { RUNES } from '../src/games/rune.ts';

export interface Bot {
  tick?(now: number, view: any): void;
  ev?(d: unknown): void;
}

export const BOTS: Record<string, (ctx: ViewCtx) => Bot> = {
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
