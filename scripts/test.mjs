// Bundles each test/*.test.ts with esbuild and runs them with node's test runner.
import { build } from 'esbuild';
import { readdirSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

mkdirSync('.run/test', { recursive: true });
const files = readdirSync('test').filter((f) => f.endsWith('.test.ts'));
await build({ entryPoints: files.map((f) => `test/${f}`), outdir: '.run/test', outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', logLevel: 'error' });
const r = spawnSync(process.execPath, ['--test', '--test-timeout=120000', '--test-force-exit', ...files.map((f) => `.run/test/${f.replace(/\.ts$/, '.mjs')}`)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
