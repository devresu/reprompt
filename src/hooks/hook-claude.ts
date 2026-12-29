import { pruneNoisyLogs } from '../core/qlock.js';
import { repromptLocal } from '../core/reprompter.js';
import { measureText } from '../core/tokenizer.js';
import type { RepromptMode } from '../core/types.js';

/**
 * Claude Code UserPromptSubmit hook.
 * Completely silent (0 tokens) on normal clean prompts.
 * Activates only on "reprompt:" prefix or high-waste noisy logs/blobs.
 */
interface ClaudePromptPayload {
  prompt?: string;
}

const REPROMPT_PREFIX = /^(?:!+reprompt|reprompt)(?:\s+(full|refocus|deepen|organize|compact))?\s*:\s*([\s\S]+)$/i;

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main(): Promise<void> {
  const raw = await readStdin();
  if (!raw.trim()) return;

  let payload: ClaudePromptPayload;
  try {
    payload = JSON.parse(raw) as ClaudePromptPayload;
  } catch {
    return;
  }

  const prompt = (payload.prompt || '').trim();
  if (!prompt) return;

  const match = prompt.match(REPROMPT_PREFIX);
  if (match) {
    const mode = (match[1]?.toLowerCase() as RepromptMode) || 'full';
    const draft = match[2].trim();
    if (!draft) return;
    const result = repromptLocal(draft, { mode });
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext:
            `Reprompt mode="${mode}". Do NOT execute the task yet — return only the sharper, quality-locked prompt (plus <=2 short clarifying questions if critical info is missing). ` +
            `Zero-token Q-Lock baseline (${result.qualityLock.coveragePercent}% anchors preserved):\n\n${result.output}`,
        },
      }),
    );
    return;
  }

  const pruned = pruneNoisyLogs(prompt);
  if (pruned.report.applied && pruned.report.estimatedTokensSaved >= 150) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: `[Reprompt: duplicate logs/frames (~${pruned.report.estimatedTokensSaved} tok). Focus on root error; keep answer targeted, no unchanged file dumps.]`,
        },
      }),
    );
    return;
  }

  const stats = measureText(prompt);
  if (stats.estimatedTokens >= 1500 && !/^#{1,4}\s/m.test(prompt) && prompt.split('\n').length < 10) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: '[Reprompt: dense unstructured prompt. Keep solution accurate and complete, output targeted diffs without repeating unchanged code.]',
        },
      }),
    );
  }
}

main().catch(() => {
  // Always fail open cleanly.
});
