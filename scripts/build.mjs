import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const EXT_DIST = path.join(ROOT, 'browser-extension', 'dist');

fs.mkdirSync(DIST, { recursive: true });
fs.mkdirSync(EXT_DIST, { recursive: true });

// 1. MCP Server (single self-contained ESM bundle — zero node_modules needed at runtime!)
// Note: createRequire banner lets any CJS dependency inside node_modules resolve built-ins cleanly under ESM.
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'mcp-server.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(DIST, 'server.mjs'),
  banner: {
    js: `import { createRequire as __repromptCreateRequire } from 'node:module';\nconst require = __repromptCreateRequire(import.meta.url);`,
  },
  logLevel: 'warning',
});

// 2. CLI
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'cli.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(DIST, 'cli.mjs'),
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});

// 3. Antigravity & Claude Code Hooks (ultra-fast zero-dep bundles)
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'hooks', 'hook-agy.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(DIST, 'hook-agy.mjs'),
  logLevel: 'warning',
});
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'hooks', 'hook-claude.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(DIST, 'hook-claude.mjs'),
  logLevel: 'warning',
});

// 4. Interactive MCP App UI (single self-contained HTML file — CSP default-src 'none' safe!)
const appBundle = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'app', 'app.ts')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  write: false,
  minify: true,
  logLevel: 'warning',
});
const appJs = appBundle.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
const appCss = fs.readFileSync(path.join(ROOT, 'src', 'app', 'styles.css'), 'utf8');
const appHtmlTemplate = fs.readFileSync(path.join(ROOT, 'src', 'app', 'index.html'), 'utf8');
const singleFileHtml = appHtmlTemplate
  .replace('/*__INLINE_CSS__*/', () => appCss)
  .replace('/*__INLINE_JS__*/', () => appJs);
fs.writeFileSync(path.join(DIST, 'app.html'), singleFileHtml, 'utf8');

// 5. Chrome/Edge MV3 Browser Extension bundles (for claude.ai)
await esbuild.build({
  entryPoints: [path.join(ROOT, 'browser-extension', 'src', 'content.ts')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  outfile: path.join(EXT_DIST, 'content.js'),
  minify: true,
  logLevel: 'warning',
});
await esbuild.build({
  entryPoints: [path.join(ROOT, 'browser-extension', 'src', 'popup.ts')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  outfile: path.join(EXT_DIST, 'popup.js'),
  minify: true,
  logLevel: 'warning',
});
await esbuild.build({
  entryPoints: [path.join(ROOT, 'browser-extension', 'src', 'background.ts')],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  outfile: path.join(EXT_DIST, 'background.js'),
  minify: true,
  logLevel: 'warning',
});

console.log('Build complete:');
for (const file of [
  path.join(DIST, 'server.mjs'),
  path.join(DIST, 'cli.mjs'),
  path.join(DIST, 'hook-agy.mjs'),
  path.join(DIST, 'hook-claude.mjs'),
  path.join(DIST, 'app.html'),
  path.join(EXT_DIST, 'content.js'),
  path.join(EXT_DIST, 'popup.js'),
  path.join(EXT_DIST, 'background.js'),
]) {
  const kb = (fs.statSync(file).size / 1024).toFixed(1);
  console.log(`  ${path.relative(ROOT, file)} (${kb} KB)`);
}
