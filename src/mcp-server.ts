import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { repromptWithApi, resolveEnvByokConfig } from './core/byok.js';
import { compressContextDocument, repromptLocal } from './core/reprompter.js';
import type { RepromptDepth, RepromptMode } from './core/types.js';
import { defaultEnvSearchPaths, loadDotEnv } from './node/env.js';
import { appendHistory, clearHistory, deleteHistoryItem, readHistory } from './node/history.js';
import { auditUsage } from './node/optimizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_URI = 'ui://reprompt/mini.html';

loadDotEnv(defaultEnvSearchPaths(PLUGIN_ROOT));

function readMiniHtml(): string {
  const candidates = [
    process.env.REPROMPT_APP_HTML,
    path.join(__dirname, 'app.html'),
    path.join(PLUGIN_ROOT, 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf8');
    } catch {
      // continue
    }
  }
  throw new Error(`Reprompt mini widget (app.html) not found. Checked: ${candidates.join(', ')}`);
}

function getEngineStatus() {
  const cfg = resolveEnvByokConfig(process.env);
  return {
    apiConfigured: Boolean(cfg),
    provider: cfg?.provider ?? null,
    model: cfg?.model ?? null,
    defaultWorkspace: process.cwd(),
  };
}

async function runReprompt(prompt: string, mode: RepromptMode, depth: RepromptDepth, useApi: boolean) {
  let result;
  if (useApi) {
    const cfg = resolveEnvByokConfig(process.env);
    if (!cfg) {
      throw new Error('No API key in env/.env. Set ANTHROPIC_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY, or use local mode.');
    }
    result = await repromptWithApi(prompt, cfg, { mode, depth });
  } else {
    result = repromptLocal(prompt, { mode, depth });
  }
  appendHistory(result);
  return result;
}

const server = new McpServer({
  name: 'reprompt',
  version: '1.0.0',
});

// Single self-contained mini widget resource (CSP-clean, zero external requests).
registerAppResource(
  server,
  'Reprompt Mini Widget',
  APP_URI,
  {
    description: 'Compact monochrome Reprompt icon widget.',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: { ui: { prefersBorder: false } },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: readMiniHtml(),
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  }),
);

// Only 3 lean model-visible tools to minimize recurring per-turn MCP schema overhead!
registerAppTool(
  server,
  'open_reprompt',
  {
    title: 'Reprompt',
    description: 'Open compact Reprompt icon widget (prompt refocuser & usage saver).',
    inputSchema: {
      prompt: z.string().optional(),
      mode: z.enum(['full', 'refocus', 'deepen', 'organize', 'compact']).optional(),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Reprompt' },
          { type: 'global', title: 'Reprompt' },
        ],
      },
    },
  },
  async (args) => {
    const prompt = args?.prompt ?? '';
    const mode: RepromptMode = args?.mode ?? 'full';
    const result = prompt.trim() ? repromptLocal(prompt, { mode }) : null;
    if (result) appendHistory(result);
    return {
      content: [{ type: 'text', text: result ? result.output : 'Reprompt widget ready.' }],
      structuredContent: {
        initialPrompt: prompt,
        initialMode: mode,
        result,
        engineStatus: getEngineStatus(),
      },
    };
  },
);

registerAppTool(
  server,
  'reprompt',
  {
    title: 'Reprompt Text',
    description: 'Refocus, deepen, organize, or losslessly compact a prompt with Q-Lock anchor preservation (0 tokens local).',
    inputSchema: {
      prompt: z.string().min(1),
      mode: z.enum(['full', 'refocus', 'deepen', 'organize', 'compact']).default('full'),
      depth: z.enum(['concise', 'balanced', 'thorough']).default('balanced'),
      useApi: z.boolean().default(false),
    },
    _meta: { ui: { resourceUri: APP_URI } },
  },
  async ({ prompt, mode, depth, useApi }) => {
    const result = await runReprompt(prompt, mode, depth, useApi);
    const delta =
      result.tokenDelta <= 0
        ? `-${Math.abs(result.tokenDelta)} tok (${result.tokenDeltaPercent}%)`
        : `+${result.tokenDelta} tok`;
    return {
      content: [
        {
          type: 'text',
          text: `[${result.mode} | ${delta} | Q-Lock ${result.qualityLock.coveragePercent}% (${result.qualityLock.preservedAnchors}/${result.qualityLock.totalAnchors})]\n\n${result.output}`,
        },
      ],
      structuredContent: {
        initialPrompt: prompt,
        initialMode: mode,
        result,
        engineStatus: getEngineStatus(),
      },
    };
  },
);

registerAppTool(
  server,
  'optimize',
  {
    title: 'Save Usage',
    description: 'Audit workspace token bloat (rules/skills/MCP) read-only, or compress pasted text/AGENTS.md/CLAUDE.md losslessly.',
    inputSchema: {
      workspacePath: z.string().optional(),
      target: z.enum(['all', 'antigravity', 'claude-code', 'claude']).default('all'),
      text: z.string().optional(),
    },
    _meta: { ui: { resourceUri: APP_URI } },
  },
  async ({ workspacePath, target, text }) => {
    if (text && text.trim()) {
      const compression = compressContextDocument(text);
      return {
        content: [
          {
            type: 'text',
            text: `[Saved ${compression.savedTokens} est. tok (${compression.savedPercent}%) | Q-Lock ${compression.qualityLock.coveragePercent}%]\n\n${compression.compressed}`,
          },
        ],
        structuredContent: { compression, engineStatus: getEngineStatus() },
      };
    }
    const audit = auditUsage({ workspacePath, target });
    const lines = [
      `Grade ${audit.efficiencyGrade} | Fixed ~${audit.estimatedFixedTokensPerTurn} tok/turn | MCP: ${audit.mcpServerCount} | Est. save ~${audit.estimatedSavingsPer20Turns}/20 turns`,
      ...audit.findings.slice(0, 6).map((f) => `- [${f.severity}] ${f.title} (-~${f.estimatedSavingsTokens}/turn)`),
    ];
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: { audit, engineStatus: getEngineStatus() },
    };
  },
);

// App-only RPCs (hidden from model -> 0 schema token cost!).
registerAppTool(
  server,
  'reprompt_app_transform',
  {
    description: 'Widget-only transform.',
    inputSchema: {
      prompt: z.string().min(1),
      mode: z.enum(['full', 'refocus', 'deepen', 'organize', 'compact']).default('full'),
      depth: z.enum(['concise', 'balanced', 'thorough']).default('balanced'),
      useApi: z.boolean().default(false),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ prompt, mode, depth, useApi }) => {
    const result = await runReprompt(prompt, mode, depth, useApi);
    return {
      content: [{ type: 'text', text: result.output }],
      structuredContent: { result, engineStatus: getEngineStatus() },
    };
  },
);

registerAppTool(
  server,
  'reprompt_app_optimize',
  {
    description: 'Widget-only audit/compress.',
    inputSchema: {
      workspacePath: z.string().optional(),
      target: z.enum(['all', 'antigravity', 'claude-code', 'claude']).default('all'),
      text: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ workspacePath, target, text }) => {
    if (text && text.trim()) {
      const compression = compressContextDocument(text);
      return {
        content: [{ type: 'text', text: compression.compressed }],
        structuredContent: { compression },
      };
    }
    const audit = auditUsage({ workspacePath, target });
    return {
      content: [{ type: 'text', text: `Grade ${audit.efficiencyGrade}` }],
      structuredContent: { audit },
    };
  },
);

registerAppTool(
  server,
  'reprompt_app_history',
  {
    description: 'Widget-only history.',
    inputSchema: {
      action: z.enum(['list', 'delete', 'clear']).default('list'),
      id: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ action, id }) => {
    const history =
      action === 'delete' && id ? deleteHistoryItem(id) : action === 'clear' ? clearHistory() : readHistory();
    return {
      content: [{ type: 'text', text: `${history.length}` }],
      structuredContent: { history, engineStatus: getEngineStatus() },
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[reprompt-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
