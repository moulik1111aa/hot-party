// Runs one game's view on the full-screen canvas: sharp on every screen density, effects and
// screen shake on top, slow motion from the effects layer, and a steady frame loop.

import type { GameDef, View, ViewCtx } from '../games/api.ts';
import { Fx } from '../render/fx.ts';

export class Stage {
  readonly view: View;
  readonly fx: Fx;
  private c: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private dpr = 1;
  private w = 0;
  private h = 0;
  private stopped = false;
  private maxDpr = 2;
  private slow = 0; // frames in a row that took too long
  private onResize = () => this.size();

  constructor(private canvas: HTMLCanvasElement, def: GameDef, ctx: ViewCtx) {
    this.fx = ctx.fx;
    this.c = canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d')!;
    this.size();
    addEventListener('resize', this.onResize);
    this.view = def.view();
    this.view.mount(canvas, ctx);
    const loop = (now: number) => {
      if (this.stopped) return;
      this.raf = requestAnimationFrame(loop);
      const gap = now - (this.last || now);
      const raw = Math.min(0.05, gap / 1000);
      this.last = now;
      // A phone that cannot keep up draws at a lower density: a smooth game beats a sharp one.
      this.slow = gap > 26 ? this.slow + 1 : Math.max(0, this.slow - 2);
      if (this.slow > 90 && this.maxDpr > 1) {
        this.maxDpr = this.maxDpr > 1.5 ? 1.5 : 1;
        this.slow = 0;
        this.size();
      }
      this.frame(now / 1000, raw);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private size(): void {
    // Cap the density at 2: sharper than that costs frame rate on older phones and nobody can see it.
    this.dpr = Math.min(this.maxDpr, devicePixelRatio || 1);
    this.w = innerWidth;
    this.h = innerHeight;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  private frame(t: number, dt: number): void {
    const { c, w, h, fx } = this;
    fx.update(dt);
    const sdt = dt * fx.timeScale();
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.save();
    const [ox, oy] = fx.offset();
    c.translate(ox, oy);
    try {
      this.view.frame(c, w, h, t, sdt);
    } catch (e) {
      // One bad frame must not stop the game: log it and keep drawing.
      console.error(e);
    }
    c.restore();
    fx.draw(c, w, h);
  }

  stop(): void {
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.onResize);
    try {
      this.view.unmount?.();
    } catch (e) {
      console.error(e);
    }
    this.fx.clear();
  }
}
