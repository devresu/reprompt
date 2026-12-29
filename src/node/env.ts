import fs from 'node:fs';
import path from 'node:path';

/**
 * Minimal, dependency-free .env reader. Never overwrites already-set process.env keys.
 */
export function loadDotEnv(candidates: string[]): void {
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let value = line.slice(eqIdx + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (!(key in process.env) && value.length > 0) {
          process.env[key] = value;
        }
      }
      return;
    } catch {
      // Ignore unreadable .env files quietly.
    }
  }
}

export function defaultEnvSearchPaths(rootDir?: string): string[] {
  const paths: string[] = [];
  if (process.env.PLUGIN_DATA) paths.push(path.join(process.env.PLUGIN_DATA, '.env'));
  if (rootDir) paths.push(path.join(rootDir, '.env'));
  paths.push(path.join(process.cwd(), '.env'));
  return paths;
}
