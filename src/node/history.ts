import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HistoryEntry, RepromptResult } from '../core/types.js';

const MAX_HISTORY = 40;

export function getDataDir(): string {
  if (process.env.PLUGIN_DATA) {
    return process.env.PLUGIN_DATA;
  }
  const base = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'reprompt');
}

function getHistoryPath(): string {
  return path.join(getDataDir(), 'history.json');
}

export function readHistory(): HistoryEntry[] {
  try {
    const file = getHistoryPath();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_HISTORY) as HistoryEntry[];
  } catch {
    return [];
  }
}

function writeHistory(entries: HistoryEntry[]): void {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = getHistoryPath();
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries.slice(0, MAX_HISTORY), null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

export function appendHistory(result: RepromptResult): HistoryEntry {
  const entry: HistoryEntry = {
    id: crypto.randomUUID(),
    mode: result.mode,
    engine: result.engine,
    intent: result.analysis.intent,
    original: result.original,
    output: result.output,
    tokenDelta: result.tokenDelta,
    tokenDeltaPercent: result.tokenDeltaPercent,
    qualityCoverage: result.qualityLock.coveragePercent,
    timestamp: result.timestamp,
  };
  const next = [entry, ...readHistory().filter((h) => !(h.original === entry.original && h.mode === entry.mode && h.output === entry.output))];
  writeHistory(next);
  return entry;
}

export function deleteHistoryItem(id: string): HistoryEntry[] {
  const next = readHistory().filter((h) => h.id !== id);
  writeHistory(next);
  return next;
}

export function clearHistory(): HistoryEntry[] {
  writeHistory([]);
  return [];
}
