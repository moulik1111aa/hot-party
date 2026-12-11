// Hot's five looks, taken from Moulik's explainer themes: flat confident colour, no gradients or glow.
// Shapes: Bauhaus geometry, thick black outlines, hard offset shadows.
// Print: risograph, halftone dots, overprint, plate slip, paper grain.
// Notebook: graph paper, navy pen lines that draw themselves, highlighter swipes.
// Blueprint: navy with a fine grid, white line work, yellow accents (night or inside scenes only).
// Precision: white, grey panels, 1 px lines, one blue, green right and red wrong.

import type { C2D } from './draw.ts';

export const HEAD = '"Heros Cn", "Arial Narrow", "Roboto Condensed", sans-serif'; // condensed bold capitals
export const ROUND = '"Adventor", "Century Gothic", "Avenir", sans-serif'; // round geometric, for Print
export const UI = '"Inter Display", "Inter", system-ui, sans-serif'; // Precision

export const SHAPES = { paper: '#F3EEE4', ink: '#141414', cobalt: '#2140FF', tomato: '#FF4B2B', sun: '#FFC21A', mint: '#00B386', pink: '#FF9EC4' };
export const PRINT = { paper: '#F4EEE2', blue: '#1F6FD0', pink: '#FF4FA3', yellow: '#FFD400', teal: '#00A6A0', ink: '#1C1A33' };
export const NOTE = { paper: '#FBFBF7', grid: '#D9E3FF', grid5: '#B9C9F5', ink: '#1B2A5C', pen: '#3D6BFF', pink: '#FF6FB5', yellow: '#FFEB3B', green: '#5CF0A0' };
export const BLUE = { navy: '#15224F', grid: 'rgba(255,255,255,0.09)', grid5: 'rgba(255,255,255,0.18)', line: '#FFFFFF', yellow: '#FFD400' };
export const PREC = { white: '#FFFFFF', panel: '#F3F4F6', line: '#E5E7EB', text: '#111827', soft: '#6B7280', blue: '#1D4ED8', green: '#16A34A', red: '#DC2626' };

/** Player colours that read on light paper with a black outline (index = player colour slot). */
export const INKS = ['#FF4B2B', '#FF8A00', '#FFC21A', '#00B386', '#2140FF', '#7A3CFF', '#FF6FB5', '#00A6A0'];

/** Map any of the app's bright player colours to its flat theme ink, so games keep each player's colour family. */
const BRIGHT = ['#ff4d6d', '#ff9f1c', '#ffd23f', '#3ddc97', '#4cc9f0', '#9b5de5', '#f15bb5', '#00f5d4'];
export function ink(col: string): string {
  const i = BRIGHT.indexOf(col.toLowerCase());
  return i >= 0 ? INKS[i] : col;
}

/** Fill and stroke the current path with a hard offset shadow first (Shapes look). */
export function cut(c: C2D, fill: string, o: { line?: number; shadow?: number; ink?: string; dx?: number; dy?: number } = {}): void {
  const lw = o.line ?? 4, sh = o.shadow ?? 5, col = o.ink ?? SHAPES.ink;
  if (sh) {
    c.save();
    c.translate(o.dx ?? sh, o.dy ?? sh);
    c.fillStyle = col;
    c.fill();
    if (lw) {
      c.lineWidth = lw;
      c.strokeStyle = col;
      c.stroke();
    }
    c.restore();
  }
  c.fillStyle = fill;
  c.fill();
  if (lw) {
    c.lineWidth = lw;
    c.lineJoin = 'round';
    c.strokeStyle = col;
    c.stroke();
  }
}

export function rectPath(c: C2D, x: number, y: number, w: number, h: number, r = 0): void {
  c.beginPath();
  if (r) c.roundRect(x, y, w, h, r);
  else c.rect(x, y, w, h);
}

export function circlePath(c: C2D, x: number, y: number, r: number): void {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
}

/** A cut-out block: rounded rect with outline and hard shadow. */
export function block(c: C2D, x: number, y: number, w: number, h: number, fill: string, r = 6, line = 4, shadow = 5): void {
  rectPath(c, x, y, w, h, r);
  cut(c, fill, { line, shadow });
}

/** A cut-out disc. */
export function disc(c: C2D, x: number, y: number, r: number, fill: string, line = 4, shadow = 4): void {
  circlePath(c, x, y, r);
  cut(c, fill, { line, shadow });
}

/** Flat paper background with a fine grain (cached per size). */
const grainCache = new Map<string, CanvasPattern | null>();
function grainPattern(c: C2D, dark: boolean): CanvasPattern | null {
  const key = dark ? 'd' : 'l';
  if (grainCache.has(key)) return grainCache.get(key)!;
  if (typeof document === 'undefined') {
    grainCache.set(key, null);
    return null;
  }
  const cv = document.createElement('canvas');
  cv.width = cv.height = 96;
  const g = cv.getContext('2d')!;
  let s = 7;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = dark ? `rgba(255,255,255,${0.03 + r() * 0.05})` : `rgba(40,30,20,${0.03 + r() * 0.06})`;
    g.fillRect(r() * 96, r() * 96, 1, 1);
  }
  const p = c.createPattern(cv, 'repeat');
  grainCache.set(key, p);
  return p;
}

export function paper(c: C2D, w: number, h: number, col = SHAPES.paper, grain = true): void {
  c.fillStyle = col;
  c.fillRect(0, 0, w, h);
  if (grain) {
    const p = grainPattern(c, false);
    if (p) {
      c.fillStyle = p;
      c.fillRect(0, 0, w, h);
    }
  }
}

/** Graph paper (Notebook) or blueprint grid. step in px; every 5th line stronger. */
export function grid(c: C2D, w: number, h: number, step: number, bgCol: string, line: string, line5: string, ox = 0, oy = 0): void {
  c.fillStyle = bgCol;
  c.fillRect(0, 0, w, h);
  c.lineWidth = 1;
  for (let pass = 0; pass < 2; pass++) {
    c.strokeStyle = pass ? line5 : line;
    c.beginPath();
    const sx = Math.floor(-ox / step), sy = Math.floor(-oy / step);
    for (let i = sx; ox + i * step <= w; i++) if ((i % 5 === 0) === !!pass) {
      const x = Math.round(ox + i * step) + 0.5;
      c.moveTo(x, 0);
      c.lineTo(x, h);
    }
    for (let j = sy; oy + j * step <= h; j++) if ((j % 5 === 0) === !!pass) {
      const y = Math.round(oy + j * step) + 0.5;
      c.moveTo(0, y);
      c.lineTo(w, y);
    }
    c.stroke();
  }
}

/** Halftone dot pattern in one ink (Print shading). Rotated 30 degrees; size = dot spacing. */
const toneCache = new Map<string, CanvasPattern | null>();
export function halftone(c: C2D, col: string, size = 7, dot = 0.38): CanvasPattern | null {
  const key = `${col}|${size}|${dot}`;
  if (toneCache.has(key)) return toneCache.get(key)!;
  if (typeof document === 'undefined') {
    toneCache.set(key, null);
    return null;
  }
  const cv = document.createElement('canvas');
  cv.width = cv.height = size * 2;
  const g = cv.getContext('2d')!;
  g.fillStyle = col;
  for (const [x, y] of [[size / 2, size / 2], [size * 1.5, size * 1.5], [size * 1.5, size / 2], [size / 2, size * 1.5]]) {
    g.beginPath();
    g.arc(x, y, size * dot, 0, Math.PI * 2);
    g.fill();
  }
  const p = c.createPattern(cv, 'repeat');
  try {
    p?.setTransform(new DOMMatrix().rotate(30));
  } catch {
    /* older browsers: unrotated dots are fine */
  }
  toneCache.set(key, p);
  return p;
}

/** Fill the current path with a flat colour, then its halftone shade, multiplied (Print look). */
export function riso(c: C2D, col: string, shade: string, slip = 0): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.fillStyle = col;
  c.fill();
  const p = halftone(c, shade);
  if (p) {
    if (slip) c.translate(slip, slip * 0.6);
    c.fillStyle = p;
    c.fill();
  }
  c.restore();
}

/** Text in a theme face. */
export function say(c: C2D, s: string, x: number, y: number, size: number, col: string, o: { font?: string; align?: CanvasTextAlign; base?: CanvasTextBaseline; caps?: boolean; shadow?: string; dx?: number } = {}): void {
  c.font = `700 ${size}px ${o.font ?? HEAD}`;
  c.textAlign = o.align ?? 'center';
  c.textBaseline = o.base ?? 'middle';
  const t = o.caps === false ? s : s.toUpperCase();
  if (o.shadow) {
    c.fillStyle = o.shadow;
    c.fillText(t, x + (o.dx ?? 3), y + (o.dx ?? 3));
  }
  c.fillStyle = col;
  c.fillText(t, x, y);
}

/** A highlighter swipe behind a word (Notebook). */
export function highlight(c: C2D, x: number, y: number, w: number, h: number, col = NOTE.yellow, k = 1): void {
  c.save();
  c.globalCompositeOperation = 'multiply';
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(x, y + h * 0.15);
  c.lineTo(x + w * k, y);
  c.lineTo(x + w * k, y + h * 0.85);
  c.lineTo(x, y + h);
  c.closePath();
  c.fill();
  c.restore();
}

/** A flat, outlined player blob with eyes: the Shapes version of the app's avatar. */
export function chap(c: C2D, x: number, y: number, r: number, col: string, t = 0, o: { line?: number; shadow?: number; look?: number; squash?: number; blink?: boolean } = {}): void {
  const sq = o.squash ?? 0;
  c.save();
  c.translate(x, y);
  c.scale(1 + sq, 1 - sq);
  circlePath(c, 0, 0, r);
  cut(c, col, { line: o.line ?? Math.max(2, r * 0.16), shadow: o.shadow ?? Math.max(2, r * 0.18) });
  const lx = (o.look ?? 0) * r * 0.18, blink = o.blink !== false && Math.sin(t * 1.7 + x) > 0.985;
  for (const s of [-1, 1]) {
    const ex = s * r * 0.32 + lx, ey = -r * 0.08;
    c.fillStyle = '#fff';
    c.beginPath();
    c.ellipse(ex, ey, r * 0.2, blink ? r * 0.04 : r * 0.25, 0, 0, Math.PI * 2);
    c.fill();
    c.lineWidth = Math.max(1.5, r * 0.07);
    c.strokeStyle = SHAPES.ink;
    c.stroke();
    if (!blink) {
      c.fillStyle = SHAPES.ink;
      c.beginPath();
      c.arc(ex + lx * 0.5, ey + r * 0.04, r * 0.1, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.restore();
}

/** The flat accents a menu may use (Shapes first, then the player inks). */
const FLATS = [SHAPES.cobalt, SHAPES.tomato, SHAPES.sun, SHAPES.mint, SHAPES.pink, '#FF8A00', '#7A3CFF', '#00A6A0'];
function rgbOf(col: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(col.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hueOf(col: string): number {
  const [r, g, b] = rgbOf(col).map((v) => v / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return 0;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
/** Any colour (a game's accent, a player's colour) as the nearest flat theme accent, by hue. */
export function flat(col: string): string {
  const mapped = ink(col);
  if (FLATS.includes(mapped.toUpperCase()) || FLATS.includes(mapped)) return mapped;
  const h = hueOf(mapped);
  let best = FLATS[0], bd = 999;
  for (const f of FLATS) {
    const d = Math.min(Math.abs(hueOf(f) - h), 360 - Math.abs(hueOf(f) - h));
    if (d < bd) (bd = d), (best = f);
  }
  return best;
}
/** True when black text would be hard to read on this colour (use white or paper instead). */
export function isDark(col: string): boolean {
  const [r, g, b] = rgbOf(col).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.2;
}
/** Any colour as the Print ink of its family (blue, teal or pink), readable on cream. */
export function printInk(col: string): string {
  const h = hueOf(flat(col));
  if (h >= 70 && h < 185) return PRINT.teal;
  if (h >= 185 && h < 275) return PRINT.blue;
  return PRINT.pink;
}
