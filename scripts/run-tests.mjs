import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const TMP_TEST = path.join(ROOT, 'scratch', 'test-build');

fs.mkdirSync(TMP_TEST, { recursive: true });
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'core', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(TMP_TEST, 'core.mjs'),
  logLevel: 'warning',
});
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'node', 'optimizer.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(TMP_TEST, 'optimizer.mjs'),
  logLevel: 'warning',
});

const proc = spawnSync(
  process.execPath,
  ['--test', 'tests/core.test.mjs', 'tests/integration.test.mjs'],
  { cwd: ROOT, stdio: 'inherit' },
);
fs.rmSync(TMP_TEST, { recursive: true, force: true });
process.exit(proc.status ?? 1);
