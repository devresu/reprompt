import { pruneNoisyLogs } from '../core/qlock.js';
import { repromptLocal } from '../core/reprompter.js';
import { measureText } from '../core/tokenizer.js';
import type { RepromptMode } from '../core/types.js';

/**
 * Antigravity PreInvocation hook.
 * Strictly emits camelCase PreInvocationHookResult protojson.
 * Zero token overhead on normal clean turns (returns {} immediately).
 */
interface AgyPreInvocationPayload {
  invocationNum?: number;
  lastUserInput?: string;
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
  if (!raw.trim()) {
    process.stdout.write('{}');
    return;
  }

  let payload: AgyPreInvocationPayload;
  try {
    payload = JSON.parse(raw) as AgyPreInvocationPayload;
  } catch {
    process.stdout.write('{}');
    return;
  }

  if (typeof payload.invocationNum === 'number' && payload.invocationNum > 0) {
    process.stdout.write('{}');
    return;
  }

  const input = (payload.lastUserInput || '').trim();
  if (!input) {
    process.stdout.write('{}');
    return;
  }

  const match = input.match(REPROMPT_PREFIX);
  if (match) {
    const mode = (match[1]?.toLowerCase() as RepromptMode) || 'full';
    const draft = match[2].trim();
    if (!draft) {
      process.stdout.write('{}');
      return;
    }
    const localDraft = repromptLocal(draft, { mode });
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage:
                `User prefixed with "reprompt:" (mode=${mode}). Do NOT execute the underlying task yet. ` +
                `Return only the sharpened, quality-locked prompt (no filler). Q-Lock baseline (${localDraft.qualityLock.coveragePercent}% anchors kept):\n\n${localDraft.output}`,
              metadata: {
                user_markdown: `**Reprompt (${mode})** · ${localDraft.analysis.tokens.estimatedTokens} → ${localDraft.outputTokens.estimatedTokens} est. tok · Q-Lock ${localDraft.qualityLock.coveragePercent}%`,
              },
            },
          },
        ],
        terminationBehavior: '',
      }),
    );
    return;
  }

  // Detect noisy pasted logs/stack frames with high lossless savings (user-visible only — 0 model tokens!).
  const pruned = pruneNoisyLogs(input);
  if (pruned.report.applied && pruned.report.estimatedTokensSaved >= 120) {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: `*Reprompt:* ~${pruned.report.estimatedTokensSaved} est. tokens of duplicate logs/frames detected (lossless). Use **Reprompt → Compact** next time to keep error roots and drop noise.`,
              },
            },
          },
        ],
        terminationBehavior: '',
      }),
    );
    return;
  }

  const stats = measureText(input);
  if (stats.estimatedTokens >= 1500 && !/^#{1,4}\s/m.test(input) && input.split('\n').length < 10) {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: `*Reprompt:* ~${stats.estimatedTokens} est. tokens unstructured. Try **Reprompt → Compact** to save usage without losing details.`,
              },
            },
          },
        ],
        terminationBehavior: '',
      }),
    );
    return;
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
