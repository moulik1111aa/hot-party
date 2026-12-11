// Draws the Android launcher icons and splash images (see tools/icons.ts).
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

mkdirSync('.run', { recursive: true });
const out = resolve('.run/icons.mjs');
await build({ entryPoints: ['tools/icons.ts'], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', logLevel: 'error' });
await import(pathToFileURL(out).href);
