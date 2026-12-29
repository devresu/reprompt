import fs from 'node:fs';
import { resolveEnvByokConfig } from './core/byok.js';
import { compressContextDocument, repromptLocal } from './core/reprompter.js';
import { repromptWithApi } from './core/byok.js';
import type { RepromptDepth, RepromptMode, TargetApp } from './core/types.js';
import { defaultEnvSearchPaths, loadDotEnv } from './node/env.js';
import { auditUsage } from './node/optimizer.js';

const VALID_MODES = new Set<RepromptMode>(['full', 'refocus', 'deepen', 'organize', 'compact']);
const VALID_DEPTHS = new Set<RepromptDepth>(['concise', 'balanced', 'thorough']);
const VALID_TARGETS = new Set<TargetApp>(['all', 'antigravity', 'claude-code', 'claude']);

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function usage(): string {
  return [
    'Reprompt CLI — refocus, deepen, organize, and optimize AI prompts.',
    '',
    'Usage:',
    '  reprompt "<prompt>" [--mode full|refocus|deepen|organize|compact] [--depth concise|balanced|thorough] [--api] [--json]',
    '  reprompt --stdin [options]',
    '  reprompt audit [workspacePath] [--target all|antigravity|claude-code|claude] [--json]',
    '  reprompt compress <file> [--json]',
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  loadDotEnv(defaultEnvSearchPaths());
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    process.stdout.write(usage());
    return;
  }

  const jsonOut = args.includes('--json');
  const useApi = args.includes('--api');
  const readFromStdin = args.includes('--stdin');

  if (args[0] === 'audit') {
    let target: TargetApp = 'all';
    let wsPath = process.cwd();
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === '--json') continue;
      if (a === '--target' && args[i + 1]) {
        const val = args[++i] as TargetApp;
        if (!VALID_TARGETS.has(val)) throw new Error(`Invalid --target "${val}". Expected all|antigravity|claude-code|claude.`);
        target = val;
      } else if (!a.startsWith('-')) {
        wsPath = a;
      }
    }
    const report = auditUsage({ workspacePath: wsPath, target });
    if (jsonOut) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      return;
    }
    const lines = [
      `Reprompt Usage Audit (${report.target}) — ${report.workspacePath}`,
      `Efficiency grade: ${report.efficiencyGrade} | Fixed context: ~${report.estimatedFixedTokensPerTurn} est. tokens/turn | MCP servers: ${report.mcpServerCount}`,
      `Estimated savings: ~${report.estimatedSavingsPerTurn} tokens/turn (~${report.estimatedSavingsPer20Turns} tokens per 20-turn session)`,
      '',
    ];
    if (report.findings.length === 0) {
      lines.push('No major context bloat issues detected.');
    } else {
      lines.push('Findings:');
      for (const f of report.findings) {
        lines.push(`- [${f.severity.toUpperCase()}] ${f.title} (save ~${f.estimatedSavingsTokens} tok/turn)`);
        lines.push(`  ${f.action}`);
      }
    }
    process.stdout.write(lines.join('\n') + '\n');
    return;
  }

  if (args[0] === 'compress') {
    const file = args.slice(1).find((a) => !a.startsWith('-'));
    if (!file && !readFromStdin) {
      throw new Error('Provide a file path or --stdin to compress.');
    }
    const content = readFromStdin ? await readStdin() : fs.readFileSync(file!, 'utf8');
    const result = compressContextDocument(content);
    if (jsonOut) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else {
      process.stdout.write(result.compressed + '\n');
      process.stderr.write(
        `\n[reprompt] ${result.originalTokens.estimatedTokens} -> ${result.compressedTokens.estimatedTokens} est. tokens (saved ${result.savedTokens}, ${result.savedPercent}%)\n`,
      );
    }
    return;
  }

  let mode: RepromptMode = 'full';
  let depth: RepromptDepth = 'balanced';
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json' || a === '--api' || a === '--stdin') continue;
    if (a === '--mode' && args[i + 1]) {
      const m = args[++i] as RepromptMode;
      if (!VALID_MODES.has(m)) throw new Error(`Invalid --mode "${m}".`);
      mode = m;
    } else if (a === '--depth' && args[i + 1]) {
      const d = args[++i] as RepromptDepth;
      if (!VALID_DEPTHS.has(d)) throw new Error(`Invalid --depth "${d}".`);
      depth = d;
    } else {
      positional.push(a);
    }
  }

  const rawPrompt = readFromStdin ? await readStdin() : positional.join(' ');
  let result;
  if (useApi) {
    const cfg = resolveEnvByokConfig(process.env);
    if (!cfg) {
      throw new Error('No API key found in environment/.env. Set ANTHROPIC_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY, or omit --api for zero-token local mode.');
    }
    result = await repromptWithApi(rawPrompt, cfg, { mode, depth });
  } else {
    result = repromptLocal(rawPrompt, { mode, depth });
  }

  if (jsonOut) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(result.output + '\n');
  }
}

main().catch((err) => {
  process.stderr.write(`[reprompt error] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
