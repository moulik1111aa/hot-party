// Builds the web game into dist/: one script, one style sheet, the Fredoka font and index.html.
// The Android app ships dist/ inside the APK, and the host phone serves the same files to every guest.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dev = process.argv.includes('--dev');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/fonts', { recursive: true });

await build({
  entryPoints: { app: 'src/main.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: ['es2020', 'safari15', 'chrome90'],
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  external: ['fonts/*'],
  legalComments: 'linked',
  logLevel: 'warning',
});

const fontDir = require.resolve('@fontsource/fredoka/package.json').replace('package.json', 'files/');
for (const w of [400, 500, 600, 700]) cpSync(`${fontDir}fredoka-latin-${w}-normal.woff2`, `dist/fonts/fredoka-${w}.woff2`);
cpSync('CREDITS.md', 'dist/CREDITS.txt');
for (const f of ['texgyreheroscn-bold', 'texgyreadventor-bold', 'inter-display-regular', 'inter-display-semibold', 'inter-display-bold']) cpSync(`assets/fonts/${f}.woff`, `dist/fonts/${f}.woff`);

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
writeFileSync(
  'dist/index.html',
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="theme-color" content="#F3EEE4">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="color-scheme" content="light">
<title>Hot</title>
<link rel="preload" href="fonts/texgyreheroscn-bold.woff" as="font" type="font/woff" crossorigin>
<link rel="preload" href="fonts/inter-display-semibold.woff" as="font" type="font/woff" crossorigin>
<link rel="stylesheet" href="app.css">
</head>
<body>
<canvas id="bg"></canvas>
<canvas id="game"></canvas>
<div id="ui"></div>
<script type="module" src="app.js"></script>
<!-- Hot ${version} -->
</body>
</html>
`,
);
console.log('built dist/');
