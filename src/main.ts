// Entry point: works out where this page is running and starts the app.
//  - In the Android app: this phone can host (hotspot + hub).
//  - Opened from a host's code: a guest, served by the host phone's hub.
//  - Anywhere else: a landing page that explains how to join.
import './ui/style.css';
import { App, type Mode } from './app/app.ts';
import { canHost } from './app/native.ts';

async function detect(): Promise<Mode> {
  if (canHost()) return 'native';
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch('/hub.json', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(timer);
    const j = await r.json();
    if (j && j.app === 'hot') return 'guest';
  } catch {
    /* not served by a room */
  }
  return 'web';
}

/** Canvas text needs the font loaded first, or the first frames draw in a fallback font. */
function fonts(): Promise<unknown> {
  if (!document.fonts?.load) return Promise.resolve();
  const all = Promise.all(['400', '500', '600', '700'].map((w) => document.fonts.load(`${w} 20px Fredoka`)));
  return Promise.race([all, new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
}

void Promise.all([detect(), fonts()]).then(([m]) => {
  const app = new App(m);
  // Screenshot runs (tools/cdp-shots.mjs) drive the app from outside; nothing else uses this.
  if (location.hash.startsWith('#shot')) (globalThis as unknown as { hot: App }).hot = app;
});
