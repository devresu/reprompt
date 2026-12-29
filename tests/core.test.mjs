import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  analyzePrompt,
  compressContextDocument,
  enforceQualityLock,
  estimateTokens,
  pruneNoisyLogs,
  repromptLocal,
  repromptWithApi,
} from '../scratch/test-build/core.mjs';

test('Q-Lock preserves every critical anchor across all 5 modes', () => {
  const messy =
    'um hey can you maybe help me fix the bug in src/auth/session.ts and config.json? ' +
    'Its on v1.21.11 using --strict and keep timeout under 200ms, never break checkSession(). ' +
    'See https://example.com/docs for context. thanks a lot!';

  for (const mode of ['full', 'refocus', 'deepen', 'organize', 'compact']) {
    const res = repromptLocal(messy, { mode });
    assert.equal(res.qualityLock.passed, true, `Q-Lock failed in mode=${mode}: ${res.qualityLock.missingAnchors.join(', ')}`);
    assert.equal(res.qualityLock.coveragePercent, 100);
    for (const needle of ['src/auth/session.ts', 'config.json', '1.21.11', '--strict', '200ms', 'checkSession', 'https://example.com/docs']) {
      assert.ok(res.output.toLowerCase().includes(needle.toLowerCase()), `mode=${mode} dropped "${needle}"\nOUTPUT:\n${res.output}`);
    }
  }
});

test('Q-Lock catches and restores anchors dropped by a BYOK API response', async () => {
  const original = 'Fix timeout bug in src/api/client.ts on v2.4.1 with --retry-safe under 500ms, never disable TLS.';
  const fakeFetch = async () =>
    new Response(
      JSON.stringify({
        content: [{ type: 'text', text: 'Fix the timeout bug in the API client.' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );

  const res = await repromptWithApi(
    original,
    { provider: 'anthropic', apiKey: 'test-key-not-real' },
    { mode: 'compact', fetchImpl: fakeFetch },
  );
  assert.equal(res.engine, 'api');
  assert.equal(res.qualityLock.passed, true);
  assert.ok(res.qualityLock.restoredAnchors.length >= 2);
  assert.ok(res.output.includes('src/api/client.ts'));
  assert.ok(res.output.includes('2.4.1'));
});

test('BYOK API surfaces real errors instead of faking output', async () => {
  const fakeErrorFetch = async () => new Response('invalid x-api-key', { status: 401, statusText: 'Unauthorized' });
  await assert.rejects(
    () =>
      repromptWithApi(
        'Explain caching',
        { provider: 'anthropic', apiKey: 'bad-key' },
        { fetchImpl: fakeErrorFetch },
      ),
    /401/,
  );
  await assert.rejects(
    () => repromptWithApi('Explain caching', { provider: 'anthropic', apiKey: '' }),
    /No API key/,
  );
});

test('Lossless log pruner cuts massive noisy stack/log bloat while keeping error root & user frames', () => {
  const repeatedWarns = Array.from({ length: 30 }, () => '[2026-12-28T22:00:01Z] WARN retrying connection pool...').join('\n');
  const vendorFrames = Array.from({ length: 18 }, (_, i) => `    at processTicks (node:internal/process/task_queues:${100 + i}:5)`).join('\n');
  const ansi = '\u001b[31mTypeError: Cannot read properties of undefined (reading "token")\u001b[0m';
  const raw = [
    'Fix this crash in src/server/auth.ts:',
    ansi,
    '    at verifySession (src/server/auth.ts:42:17)',
    vendorFrames,
    repeatedWarns,
    '    at handleLogin (src/server/routes.ts:19:9)',
  ].join('\n');

  const pruned = pruneNoisyLogs(raw);
  assert.equal(pruned.report.applied, true);
  assert.ok(pruned.report.ansiStripped >= 2);
  assert.ok(pruned.report.duplicateLinesCollapsed >= 20);
  assert.ok(pruned.report.stackFramesPruned >= 15);
  assert.ok(pruned.text.includes('TypeError: Cannot read properties of undefined'));
  assert.ok(pruned.text.includes('src/server/auth.ts:42:17'));
  assert.ok(pruned.text.includes('src/server/routes.ts:19:9'));

  const before = estimateTokens(raw);
  const after = estimateTokens(pruned.text);
  const savedPct = Math.round(((before - after) / before) * 100);
  assert.ok(savedPct >= 60, `Expected >=60% log token savings, got ${savedPct}% (${before} -> ${after})`);
});

test('Simple clear prompts are NOT bloated by full mode', () => {
  const simple = 'Fix the null check in src/utils/parse.ts line 12';
  const res = repromptLocal(simple, { mode: 'full', depth: 'balanced' });
  assert.equal(res.analysis.complexity, 'simple');
  assert.ok(res.outputTokens.estimatedTokens <= 75, `Simple prompt bloated to ${res.outputTokens.estimatedTokens} tokens:\n${res.output}`);
  assert.ok(res.output.includes('src/utils/parse.ts'));
});

test('Compact mode reduces tokens on verbose rambling drafts and keeps quality lock', () => {
  const verbose =
    'Hey there, um sorry to bother you, basically I was wondering if you could maybe please help me ' +
    'in order to fix the bug due to the fact that users are kind of getting logged out in src/auth.ts. ' +
    'It is important that you do not break login flow. At this point in time I would like you to really ' +
    'check why it happens and thank you so much in advance!';
  const res = repromptLocal(verbose, { mode: 'compact' });
  assert.ok(res.tokenDelta < 0, `Expected token savings, got delta=${res.tokenDelta}\n${res.output}`);
  assert.ok(res.tokenDeltaPercent <= -30, `Expected >=30% reduction, got ${res.tokenDeltaPercent}%`);
  assert.ok(res.output.includes('src/auth.ts'));
  assert.ok(!res.output.toLowerCase().includes('in advance'), `Courtesy leaked: ${res.output}`);
  assert.ok(!res.output.toLowerCase().includes('there, ts'), `Corrupted path sentence: ${res.output}`);
  assert.equal(res.analysis.intent, 'debug');
  assert.equal(res.qualityLock.passed, true);
});

test('Long single-sentence prompts never truncate trailing requirements in full mode', () => {
  const longPrompt =
    'uh hey I want to build a rate limiter middleware in TypeScript for Express using src/middleware/rateLimit.ts, must keep latency under 5ms, max 60 items per minute per IP, do not add external redis deps, return HTTP 429 cleanly with retry info and make sure tests pass';
  const res = repromptLocal(longPrompt, { mode: 'full' });
  assert.ok(res.output.includes('HTTP 429'), `Trailing requirement dropped:\n${res.output}`);
  assert.equal(res.qualityLock.passed, true);
});

test('Negated technologies are excluded from extracted stack anchors', () => {
  const res = analyzePrompt('Build a rate limiter in TypeScript for Express, do not add external Redis deps');
  assert.ok(res.anchors.technologies.includes('TypeScript'));
  assert.ok(res.anchors.technologies.includes('Express'));
  assert.ok(!res.anchors.technologies.includes('Redis'), `Redis should be excluded: ${res.anchors.technologies}`);
});

test('Backtracking self-corrections are detected cleanly', () => {
  const draft = 'Build a REST API in Express, actually wait no, use Fastify with src/server.ts instead';
  const analysis = analyzePrompt(draft);
  assert.ok(analysis.pivotsResolved.length >= 1);
  assert.equal(analysis.intent, 'build');
});

test('compressContextDocument shrinks bloated rules doc without losing rules or code blocks', () => {
  const doc = [
    '<!-- verbose comment explaining nothing -->',
    '# Rules',
    '---',
    '- In order to keep builds green, always run npm test before pushing.',
    '- In order to keep builds green, always run npm test before pushing.',
    '- Do not modify src/core/qlock.ts without updating tests.',
    '- Please be sure to never commit `.env` or secrets.',
    '```bash',
    'npm run check',
    '```',
  ].join('\n');
  const res = compressContextDocument(doc);
  assert.ok(res.savedTokens > 0);
  assert.equal(res.qualityLock.passed, true);
  assert.ok(res.compressed.includes('src/core/qlock.ts'));
  assert.ok(res.compressed.includes('npm run check'));
  assert.ok(res.compressed.includes('.env'));
  assert.ok(!res.compressed.includes('verbose comment'));
});

test('enforceQualityLock reports missing anchors accurately when autoRestore=false', () => {
  const anchors = analyzePrompt('Check src/index.ts with --dry-run on v3.1.0').anchors;
  const check = enforceQualityLock('Check the entry file', anchors, { autoRestore: false });
  assert.equal(check.report.passed, false);
  assert.ok(check.report.missingAnchors.length >= 2);
});

test('repromptLocal rejects empty prompt loudly', () => {
  assert.throws(() => repromptLocal('   \n  '), /empty/i);
});

// Sanity test workspace audit helper directly using dynamic import (node:fs).
test('Usage optimizer audits temp workspace read-only without mutating files', async () => {
  const { auditUsage } = await import('../scratch/test-build/optimizer.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reprompt-audit-'));
  try {
    fs.mkdirSync(path.join(tmp, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.agents', 'skills', 'heavy'), { recursive: true });
    const bigRule = '# AGENTS\n' + '- Always remember to verify carefully before finalizing changes in this repository.\n'.repeat(80);
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), bigRule, 'utf8');
    fs.writeFileSync(
      path.join(tmp, '.agents', 'skills', 'heavy', 'SKILL.md'),
      `---\nname: heavy\ndescription: ${'Very long trigger description sentence. '.repeat(20)}\n---\nBody`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmp, '.mcp.json'),
      JSON.stringify({ mcpServers: { a: {}, b: {}, c: {}, d: {}, e: {}, f: {} } }),
      'utf8',
    );

    const beforeBytes = fs.statSync(path.join(tmp, 'AGENTS.md')).size;
    const report = auditUsage({ workspacePath: tmp, homeDir: path.join(tmp, 'empty-home'), target: 'all' });
    const afterBytes = fs.statSync(path.join(tmp, 'AGENTS.md')).size;

    assert.equal(beforeBytes, afterBytes);
    assert.ok(report.mcpServerCount === 6);
    assert.ok(report.findings.some((f) => f.id === 'rules-bloat-AGENTS.md'));
    assert.ok(report.findings.some((f) => f.id === 'missing-claudeignore'));
    assert.ok(report.findings.some((f) => f.id === 'skill-desc-heavy'));
    assert.ok(report.findings.some((f) => f.id === 'mcp-server-count'));
    assert.ok(report.estimatedSavingsPer20Turns > 10000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
