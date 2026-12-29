import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('MCP server exposes ultra-lean tools, MCP App resource, and Q-Lock transforms', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reprompt-mcp-'));
  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(ROOT, 'dist', 'server.mjs')],
    env: { ...process.env, PLUGIN_DATA: dataDir },
  });
  const client = new Client({ name: 'reprompt-test', version: '1.0.0' }, { capabilities: {} });

  try {
    await client.connect(transport);

    const toolsRes = await client.listTools();
    const names = toolsRes.tools.map((t) => t.name).sort();
    assert.ok(names.includes('open_reprompt'));
    assert.ok(names.includes('reprompt'));
    assert.ok(names.includes('optimize'));

    // Verify open_reprompt declares Antigravity aux_pane + global entrypoints and ui:// resource.
    const openTool = toolsRes.tools.find((t) => t.name === 'open_reprompt');
    assert.equal(openTool?._meta?.ui?.resourceUri, 'ui://reprompt/mini.html');
    const entrypoints = openTool?._meta?.['com.google.antigravity/ui']?.entrypoints;
    assert.ok(Array.isArray(entrypoints));
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane'));
    assert.ok(entrypoints.some((e) => e.type === 'global'));

    // Verify UI resource serves valid self-contained HTML with mcp-app MIME type.
    const res = await client.readResource({ uri: 'ui://reprompt/mini.html' });
    assert.equal(res.contents[0]?.mimeType, 'text/html;profile=mcp-app');
    const html = res.contents[0]?.text ?? '';
    assert.ok(html.includes('<!doctype html>'));
    assert.ok(html.includes('Q-Lock'));
    assert.ok(!html.includes('https://cdn'), 'MCP App HTML must not depend on external CDNs');

    // Verify model-visible tools remain super lean (< 1,600 chars JSON descriptions total).
    const modelTools = toolsRes.tools.filter((t) => !t._meta?.ui?.visibility?.includes('app'));
    assert.equal(modelTools.length, 3, `Expected only 3 model-visible tools, got ${modelTools.length}`);
    const schemaBytes = JSON.stringify(modelTools).length;
    assert.ok(schemaBytes < 2600, `Model-visible MCP schema too heavy: ${schemaBytes} bytes`);

    // Call reprompt tool.
    const rep = await client.callTool({
      name: 'reprompt',
      arguments: {
        prompt: 'um hey can you fix the crash in src/app.ts on v1.2.3 please thanks',
        mode: 'compact',
      },
    });
    assert.equal(rep.structuredContent?.result?.qualityLock?.passed, true);
    assert.ok(rep.content[0]?.text.includes('src/app.ts'));
    assert.ok(rep.content[0]?.text.includes('Q-Lock 100%'));

    // Call optimize tool (compress mode + audit mode).
    const comp = await client.callTool({
      name: 'optimize',
      arguments: {
        text: '<!-- note -->\n- In order to pass checks, run npm test.\n- In order to pass checks, run npm test.\n',
      },
    });
    assert.ok(comp.structuredContent?.compression?.savedTokens > 0);

    const audit = await client.callTool({
      name: 'optimize',
      arguments: { workspacePath: ROOT, target: 'all' },
    });
    assert.ok(['A', 'B', 'C', 'D'].includes(audit.structuredContent?.audit?.efficiencyGrade));

    // App-only history persistence check.
    const hist = await client.callTool({
      name: 'reprompt_app_history',
      arguments: { action: 'list' },
    });
    assert.ok(hist.structuredContent?.history?.length >= 1);
  } finally {
    await client.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Antigravity PreInvocation hook emits strict camelCase protojson and stays silent on clean prompts', () => {
  const hook = path.join(ROOT, 'dist', 'hook-agy.mjs');

  const normal = spawnSync('node', [hook], {
    input: JSON.stringify({ invocationNum: 0, lastUserInput: 'Fix typo in README.md' }),
    encoding: 'utf8',
  });
  assert.equal(normal.status, 0);
  assert.equal(normal.stdout.trim(), '{}');

  const followup = spawnSync('node', [hook], {
    input: JSON.stringify({ invocationNum: 2, lastUserInput: 'reprompt: fix bug' }),
    encoding: 'utf8',
  });
  assert.equal(followup.stdout.trim(), '{}');

  const trigger = spawnSync('node', [hook], {
    input: JSON.stringify({ invocationNum: 0, lastUserInput: 'reprompt compact: uh fix auth.ts please thanks' }),
    encoding: 'utf8',
  });
  assert.equal(trigger.status, 0);
  const parsed = JSON.parse(trigger.stdout);
  assert.ok(Array.isArray(parsed.injectSteps));
  assert.ok(parsed.injectSteps[0].systemMessage.systemMessage.includes('auth.ts'));
  assert.equal(parsed.terminationBehavior, '');

  const noisyLog = Array.from({ length: 35 }, () => '[2026-12-28T22:00:00Z] WARN retry timeout in pool worker').join('\n');
  const logCheck = spawnSync('node', [hook], {
    input: JSON.stringify({ invocationNum: 0, lastUserInput: noisyLog }),
    encoding: 'utf8',
  });
  const logJson = JSON.parse(logCheck.stdout);
  assert.equal(logJson.injectSteps[0].systemMessage.systemMessage, '');
  assert.ok(logJson.injectSteps[0].systemMessage.metadata.user_markdown.includes('lossless'));
});

test('Claude Code UserPromptSubmit hook stays silent on clean prompts and triggers on reprompt:', () => {
  const hook = path.join(ROOT, 'dist', 'hook-claude.mjs');

  const clean = spawnSync('node', [hook], {
    input: JSON.stringify({ prompt: 'Run npm test' }),
    encoding: 'utf8',
  });
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout.trim(), '');

  const trigger = spawnSync('node', [hook], {
    input: JSON.stringify({ prompt: 'reprompt: fix session.ts login loss on refresh' }),
    encoding: 'utf8',
  });
  assert.equal(trigger.status, 0);
  const parsed = JSON.parse(trigger.stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.ok(parsed.hookSpecificOutput.additionalContext.includes('session.ts'));
});

test('CLI handles reprompt, audit, compress, and loud missing-key errors', () => {
  const cli = path.join(ROOT, 'dist', 'cli.mjs');

  const r1 = spawnSync('node', [cli, 'um fix bug in src/a.ts thanks', '--mode', 'compact', '--json'], { encoding: 'utf8' });
  assert.equal(r1.status, 0);
  const j1 = JSON.parse(r1.stdout);
  assert.equal(j1.qualityLock.passed, true);
  assert.ok(j1.output.includes('src/a.ts'));

  const r2 = spawnSync('node', [cli, 'audit', ROOT, '--json'], { encoding: 'utf8' });
  assert.equal(r2.status, 0);
  const j2 = JSON.parse(r2.stdout);
  assert.ok(['A', 'B', 'C', 'D'].includes(j2.efficiencyGrade));

  const r3 = spawnSync('node', [cli, 'hello', '--api'], {
    encoding: 'utf8',
    env: { ...process.env, ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '' },
  });
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr, /No API key/i);
});
