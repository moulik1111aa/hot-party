// Shared drawing for every game: one look across the app (gradients, glow, glossy "Hottie" blobs, rounded type).

export const TAU = Math.PI * 2;
export const FONT = '"Fredoka", "Baloo 2", system-ui, sans-serif';
export const P = ['#FF4D6D', '#FF9F1C', '#FFD23F', '#3DDC97', '#4CC9F0', '#9B5DE5', '#F15BB5', '#00F5D4'];
export type C2D = CanvasRenderingContext2D;

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const easeOut = (x: number) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
export const easeBack = (x: number) => {
  const c1 = 1.70158, c3 = c1 + 1, k = clamp(x, 0, 1) - 1;
  return 1 + c3 * k * k * k + c1 * k * k;
};
/** Frame-rate independent approach of a toward b. */
export const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);
export const hash = (i: number) => {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
export function shade(hex: string, k: number): string {
  let [r, g, b] = rgbOf(hex);
  if (k > 0) {
    r += (255 - r) * k;
    g += (255 - g) * k;
    b += (255 - b) * k;
  } else {
    r *= 1 + k;
    g *= 1 + k;
    b *= 1 + k;
  }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}
export function rgba(hex: string, a: number): string {
  const [r, g, b] = rgbOf(hex);
  return `rgba(${r},${g},${b},${a})`;
}

export function rr(c: C2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** Full-screen background: a soft radial wash from three colours. */
export function bg(c: C2D, w: number, h: number, a: string, b: string, d: string): void {
  const g = c.createRadialGradient(w * 0.5, h * 0.05, 0, w * 0.5, h * 0.4, Math.max(w, h));
  g.addColorStop(0, a);
  g.addColorStop(0.45, b);
  g.addColorStop(1, d);
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
}

export function glow(c: C2D, x: number, y: number, r: number, col: string, a = 1): void {
  if (r <= 0) return;
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(col, 0.9 * a));
  g.addColorStop(0.35, rgba(col, 0.35 * a));
  g.addColorStop(1, rgba(col, 0));
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.fillStyle = g;
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
  c.restore();
}

export interface BlobOpts {
  squash?: number;
  lx?: number; // where the eyes look, -1..1
  ly?: number;
  seed?: number;
  eyes?: boolean;
  mouth?: 'smile' | 'o' | 'flat' | 'none';
  shadow?: boolean;
  alpha?: number;
}

/** A glossy round "Hottie": shadow, gradient body, rim light, gloss and blinking eyes. */
export function blob(c: C2D, x: number, y: number, r: number, col: string, t = 0, o: BlobOpts = {}): void {
  if (r <= 0.5) return;
  const sq = o.squash ?? Math.sin(t * 6 + (o.seed ?? 0)) * 0.05;
  c.save();
  if (o.alpha !== undefined) c.globalAlpha *= o.alpha;
  c.translate(x, y);
  if (o.shadow !== false) {
    c.fillStyle = 'rgba(0,0,0,.28)';
    c.beginPath();
    c.ellipse(0, r * 0.95, r * 0.85, r * 0.22, 0, 0, TAU);
    c.fill();
  }
  c.scale(1 + sq, 1 - sq);
  const g = c.createRadialGradient(-r * 0.35, -r * 0.45, r * 0.1, 0, 0, r * 1.05);
  g.addColorStop(0, shade(col, 0.45));
  g.addColorStop(0.55, col);
  g.addColorStop(1, shade(col, -0.45));
  c.fillStyle = g;
  c.beginPath();
  c.arc(0, 0, r, 0, TAU);
  c.fill();
  c.strokeStyle = 'rgba(255,255,255,.35)';
  c.lineWidth = r * 0.08;
  c.beginPath();
  c.arc(0, 0, r * 0.93, Math.PI * 0.15, Math.PI * 0.85);
  c.stroke();
  c.fillStyle = 'rgba(255,255,255,.55)';
  c.beginPath();
  c.ellipse(-r * 0.35, -r * 0.5, r * 0.3, r * 0.16, -0.6, 0, TAU);
  c.fill();
  if (o.eyes !== false && r > 4) {
    const lx = o.lx ?? Math.sin(t * 1.3) * 0.5, ly = o.ly ?? 0.1;
    const blinkK = (t * 0.7 + (o.seed ?? 0)) % 3 < 0.08 ? 0.15 : 1;
    for (const s of [-1, 1]) {
      c.fillStyle = '#fff';
      c.beginPath();
      c.ellipse(s * r * 0.32, -r * 0.08, r * 0.2, r * 0.25 * blinkK, 0, 0, TAU);
      c.fill();
      c.fillStyle = '#1b1030';
      c.beginPath();
      c.ellipse(s * r * 0.32 + lx * r * 0.08, -r * 0.05 + ly * r * 0.08, r * 0.1, r * 0.13 * blinkK, 0, 0, TAU);
      c.fill();
    }
    const m = o.mouth ?? 'smile';
    c.strokeStyle = '#1b1030';
    c.fillStyle = '#1b1030';
    c.lineWidth = r * 0.07;
    c.lineCap = 'round';
    if (m === 'smile') {
      c.beginPath();
      c.arc(0, r * 0.22, r * 0.16, 0.15 * Math.PI, 0.85 * Math.PI);
      c.stroke();
    } else if (m === 'o') {
      c.beginPath();
      c.ellipse(0, r * 0.35, r * 0.09, r * 0.12, 0, 0, TAU);
      c.fill();
    } else if (m === 'flat') {
      c.beginPath();
      c.moveTo(-r * 0.13, r * 0.34);
      c.lineTo(r * 0.13, r * 0.34);
      c.stroke();
    }
  }
  c.restore();
}

export interface TextOpts {
  align?: CanvasTextAlign;
  weight?: number;
  shadow?: boolean;
  alpha?: number;
  baseline?: CanvasTextBaseline;
  max?: number; // max width
}
export function text(c: C2D, s: string, x: number, y: number, size: number, col = '#fff', o: TextOpts = {}): void {
  c.save();
  c.font = `${o.weight ?? 600} ${Math.round(size)}px ${FONT}`;
  c.textAlign = o.align ?? 'center';
  c.textBaseline = o.baseline ?? 'middle';
  if (o.alpha !== undefined) c.globalAlpha *= o.alpha;
  if (o.shadow) {
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.fillText(s, x, y + Math.max(1.5, size * 0.07), o.max);
  }
  c.fillStyle = col;
  c.fillText(s, x, y, o.max);
  c.restore();
}

/** A dark pill with a colour dot and a label. Returns its width. */
export function chip(c: C2D, x: number, y: number, label: string, col: string, size = 13, align: 'left' | 'right' | 'center' = 'left'): number {
  c.save();
  c.font = `600 ${size}px ${FONT}`;
  const w = c.measureText(label).width + size * 2.3, h = size * 2;
  if (align === 'right') x -= w;
  else if (align === 'center') x -= w / 2;
  rr(c, x, y, w, h, h / 2);
  c.fillStyle = 'rgba(10,6,30,.55)';
  c.fill();
  c.fillStyle = col;
  c.beginPath();
  c.arc(x + h / 2, y + h / 2, size * 0.38, 0, TAU);
  c.fill();
  c.restore();
  text(c, label, x + h * 0.85, y + h / 2 + 0.5, size, '#fff', { align: 'left' });
  return w;
}

export function stars(c: C2D, w: number, h: number, n: number, t: number, seed = 5): void {
  c.save();
  c.fillStyle = '#fff';
  for (let i = 0; i < n; i++) {
    c.globalAlpha = 0.25 + 0.6 * Math.abs(Math.sin(t * (0.5 + hash(i + seed)) + i));
    const s = 1 + hash(i * 3 + seed) * 1.4;
    c.fillRect(hash(i + seed) * w, hash(i * 2 + seed) * h, s, s);
  }
  c.restore();
}

/** Soft vignette over the edges. */
export function vignette(c: C2D, w: number, h: number, a = 0.55): void {
  const v = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, `rgba(0,0,0,${a})`);
  c.fillStyle = v;
  c.fillRect(0, 0, w, h);
}

/** A glossy panel (cards, tiles, buttons drawn on canvas). */
export function panel(c: C2D, x: number, y: number, w: number, h: number, r: number, col: string, a = 1): void {
  c.save();
  c.globalAlpha *= a;
  const g = c.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, shade(col, 0.25));
  g.addColorStop(1, shade(col, -0.25));
  rr(c, x, y, w, h, r);
  c.fillStyle = g;
  c.fill();
  c.strokeStyle = 'rgba(255,255,255,.28)';
  c.lineWidth = 1.5;
  rr(c, x + 1, y + 1, w - 2, h - 2, r - 1);
  c.stroke();
  c.restore();
}

/** A gem / firefly / coin token. */
export function gem(c: C2D, x: number, y: number, r: number, col: string, t = 0): void {
  glow(c, x, y, r * 3, col, 0.5);
  c.save();
  c.translate(x, y);
  c.rotate(Math.sin(t * 2) * 0.2);
  const g = c.createLinearGradient(-r, -r, r, r);
  g.addColorStop(0, shade(col, 0.6));
  g.addColorStop(1, shade(col, -0.3));
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(0, -r);
  c.lineTo(r * 0.85, -r * 0.2);
  c.lineTo(0, r);
  c.lineTo(-r * 0.85, -r * 0.2);
  c.closePath();
  c.fill();
  c.fillStyle = 'rgba(255,255,255,.6)';
  c.beginPath();
  c.moveTo(0, -r);
  c.lineTo(r * 0.3, -r * 0.2);
  c.lineTo(-r * 0.3, -r * 0.2);
  c.closePath();
  c.fill();
  c.restore();
}

/** A round countdown/timer ring. k goes 1 → 0. */
export function ring(c: C2D, x: number, y: number, r: number, k: number, col: string, width = 4): void {
  c.save();
  c.lineCap = 'round';
  c.lineWidth = width;
  c.strokeStyle = 'rgba(255,255,255,.14)';
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.stroke();
  c.strokeStyle = col;
  c.beginPath();
  c.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(k, 0, 1));
  c.stroke();
  c.restore();
}

/** Hexagon path (pointy top). */
export function hexPath(c: C2D, x: number, y: number, r: number): void {
  c.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    i ? c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r) : c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  c.closePath();
}

/** Little stars circling a dazed head. */
export function dizzy(c: C2D, x: number, y: number, t: number, col = '#FFD23F', r = 12): void {
  c.save();
  c.fillStyle = col;
  for (let i = 0; i < 3; i++) {
    const a = t * 5 + (i * TAU) / 3, px = x + Math.cos(a) * r, py = y + Math.sin(a) * r * 0.35, s = 3.2;
    c.beginPath();
    for (let k = 0; k < 8; k++) {
      const rr2 = k % 2 ? s * 0.45 : s, aa = (k * Math.PI) / 4;
      k ? c.lineTo(px + Math.cos(aa) * rr2, py + Math.sin(aa) * rr2) : c.moveTo(px + Math.cos(aa) * rr2, py + Math.sin(aa) * rr2);
    }
    c.fill();
  }
  c.restore();
}
