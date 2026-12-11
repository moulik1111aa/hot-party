// Runs a TypeScript tool or test file under Node: bundles it with esbuild first.
// Usage: node scripts/run.mjs tools/preview.ts [args...]
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { basename, resolve } from 'node:path';

const [file, ...args] = process.argv.slice(2);
mkdirSync('.run', { recursive: true });
const out = resolve('.run', basename(file).replace(/\.ts$/, '.mjs'));
await build({ entryPoints: [file], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', sourcemap: 'inline', logLevel: 'error' });
process.argv = [process.argv[0], out, ...args];
await import(pathToFileURL(out).href);
