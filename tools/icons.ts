// Draws the launcher icons and splash images into the Android project (run after `npx cap add android`).
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { existsSync, readdirSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { blob, glow, TAU } from '../src/render/draw.ts';

const require = createRequire(import.meta.url);
const fontDir = require.resolve('@fontsource/fredoka/package.json').replace('package.json', 'files/');
GlobalFonts.registerFromPath(`${fontDir}fredoka-latin-700-normal.woff2`, 'Fredoka');

const res = 'android/app/src/main/res';
if (!existsSync(res)) throw new Error('Run `npx cap add android` first');

type C = any;
function backdrop(c: C, s: number) {
  const g = c.createRadialGradient(s * 0.5, s * 0.3, 0, s * 0.5, s * 0.5, s * 0.75);
  g.addColorStop(0, '#5a1f9c');
  g.addColorStop(0.55, '#2a0f55');
  g.addColorStop(1, '#140630');
  c.fillStyle = g;
  c.fillRect(0, 0, s, s);
}
function flame(c: C, x: number, y: number, r: number) {
  // a little flame riding on the Hottie's head
  const path = (k: number) => {
    c.beginPath();
    c.moveTo(x, y - r * 1.9 * k);
    c.bezierCurveTo(x + r * 0.95 * k, y - r * 0.9 * k, x + r * 0.85 * k, y + r * 0.2 * k, x, y + r * 0.35 * k);
    c.bezierCurveTo(x - r * 0.85 * k, y + r * 0.2 * k, x - r * 0.95 * k, y - r * 0.9 * k, x, y - r * 1.9 * k);
    c.closePath();
  };
  const g = c.createLinearGradient(x, y - r * 1.9, x, y + r * 0.35);
  g.addColorStop(0, '#FFE066');
  g.addColorStop(0.5, '#FF9F1C');
  g.addColorStop(1, '#FF4D6D');
  path(1);
  c.fillStyle = g;
  c.fill();
  path(0.55);
  c.save();
  c.translate(0, r * 0.12);
  c.fillStyle = '#FFF3B0';
  c.fill();
  c.restore();
}
function hottie(c: C, cx: number, cy: number, r: number) {
  glow(c, cx, cy, r * 2.1, '#FF4D6D', 0.55);
  flame(c, cx + r * 0.05, cy - r * 0.8, r * 0.55);
  blob(c, cx, cy, r, '#FF4D6D', 0.4, { squash: 0, lx: 0.15, ly: 0.25, mouth: 'smile', shadow: false, seed: 0 });
}

const dens: [string, number][] = [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]];
for (const [d, k] of dens) {
  const dir = `${res}/mipmap-${d}`;
  mkdirSync(dir, { recursive: true });
  // legacy square and round icons (48dp)
  const s = Math.round(48 * k);
  for (const round of [false, true]) {
    const cv = createCanvas(s, s), c = cv.getContext('2d') as C;
    c.save();
    c.beginPath();
    if (round) c.arc(s / 2, s / 2, s / 2, 0, TAU);
    else c.roundRect(0, 0, s, s, s * 0.22);
    c.clip();
    backdrop(c, s);
    hottie(c, s / 2, s * 0.56, s * 0.27);
    c.restore();
    writeFileSync(`${dir}/${round ? 'ic_launcher_round' : 'ic_launcher'}.png`, cv.toBuffer('image/png'));
  }
  // adaptive foreground (108dp, art inside the middle 66dp)
  const f = Math.round(108 * k), cv = createCanvas(f, f), c = cv.getContext('2d') as C;
  hottie(c, f / 2, f * 0.54, f * 0.19);
  writeFileSync(`${dir}/ic_launcher_foreground.png`, cv.toBuffer('image/png'));
}
// adaptive background colour
mkdirSync(`${res}/values`, { recursive: true });
writeFileSync(`${res}/values/ic_launcher_background.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#2A0F55</color>\n</resources>\n');

// splash images: same sizes as the template's
for (const d of readdirSync(res).filter((x) => x.startsWith('drawable'))) {
  const file = `${res}/${d}/splash.png`;
  if (!existsSync(file)) continue;
  const img = await loadImage(readFileSync(file));
  const w = img.width, h = img.height, cv = createCanvas(w, h), c = cv.getContext('2d') as C;
  const g = c.createRadialGradient(w / 2, h * 0.4, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
  g.addColorStop(0, '#3a1670');
  g.addColorStop(0.5, '#1d0b3d');
  g.addColorStop(1, '#0c0420');
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  const m = Math.min(w, h);
  hottie(c, w / 2, h / 2 - m * 0.08, m * 0.12);
  c.font = `700 ${Math.round(m * 0.16)}px Fredoka`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#FF9F1C';
  c.fillText('Hot', w / 2, h / 2 + m * 0.17);
  writeFileSync(file, cv.toBuffer('image/png'));
}
console.log('icons and splash drawn');
