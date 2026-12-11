// Tiny DOM helpers for the menus.

import { blob } from '../render/draw.ts';

type Kids = (Node | string | null | undefined | false)[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kids): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('--')) el.style.setProperty(k, String(v));
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'html') el.innerHTML = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(k);
  return el;
}

/** A little Hottie in a player's colour. */
export function avatar(col: string, px = 30, seed = 0, mouth: 'smile' | 'o' | 'flat' = 'smile'): HTMLCanvasElement {
  const cv = document.createElement('canvas'), d = Math.min(2, devicePixelRatio || 1);
  cv.width = cv.height = Math.round(px * d);
  cv.style.width = cv.style.height = `${px}px`;
  const c = cv.getContext('2d')!;
  c.scale(d, d);
  blob(c, px / 2, px / 2, px * 0.42, col, 0.35 + seed * 1.7, { shadow: false, seed, mouth, lx: 0.2, ly: 0.2, squash: 0 });
  return cv;
}

export const ICON = {
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

export function toast(msg: string, ms = 2600): void {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

/** A sheet of choices sliding up from the bottom. */
export function sheet(title: string, items: { label: string; kind?: string; run: () => void }[]): void {
  const close = () => {
    scrim.remove();
    box.remove();
  };
  const scrim = h('div', { class: 'scrim', onclick: close });
  const box = h(
    'div',
    { class: 'sheet' },
    h('h3', {}, title),
    ...items.map((i) => h('button', { class: `btn wide ${i.kind ?? 'ghost'}`, onclick: () => (close(), i.run()) }, i.label)),
    h('button', { class: 'btn wide ghost', onclick: close }, 'Cancel'),
  );
  document.body.append(scrim, box);
}
