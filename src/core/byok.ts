import { analyzePrompt, scorePrompt } from './analyzer.js';
import { enforceQualityLock } from './qlock.js';
import { buildMetaRepromptPrompt } from './reprompter.js';
import { computeTokenDelta, measureText } from './tokenizer.js';
import type { ByokConfig, RepromptDepth, RepromptMode, RepromptResult } from './types.js';

export const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-4-5-20251001',
  gemini: 'gemini-2.5-flash',
  'openai-compatible': 'gpt-4o-mini',
} as const;

export function resolveEnvByokConfig(env: Record<string, string | undefined> = {}): ByokConfig | null {
  const explicit = env.REPROMPT_PROVIDER?.toLowerCase();
  if (explicit === 'anthropic') {
    if (!env.ANTHROPIC_API_KEY) return null;
    return {
      provider: 'anthropic',
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.REPROMPT_ANTHROPIC_MODEL || DEFAULT_MODELS.anthropic,
    };
  }
  if (explicit === 'gemini') {
    if (!env.GEMINI_API_KEY) return null;
    return {
      provider: 'gemini',
      apiKey: env.GEMINI_API_KEY,
      model: env.REPROMPT_GEMINI_MODEL || DEFAULT_MODELS.gemini,
    };
  }
  if (explicit === 'openai-compatible' || explicit === 'openai') {
    if (!env.OPENAI_API_KEY) return null;
    return {
      provider: 'openai-compatible',
      apiKey: env.OPENAI_API_KEY,
      model: env.REPROMPT_OPENAI_MODEL || DEFAULT_MODELS['openai-compatible'],
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    };
  }
  if (env.ANTHROPIC_API_KEY) {
    return { provider: 'anthropic', apiKey: env.ANTHROPIC_API_KEY, model: env.REPROMPT_ANTHROPIC_MODEL || DEFAULT_MODELS.anthropic };
  }
  if (env.GEMINI_API_KEY) {
    return { provider: 'gemini', apiKey: env.GEMINI_API_KEY, model: env.REPROMPT_GEMINI_MODEL || DEFAULT_MODELS.gemini };
  }
  if (env.OPENAI_API_KEY) {
    return {
      provider: 'openai-compatible',
      apiKey: env.OPENAI_API_KEY,
      model: env.REPROMPT_OPENAI_MODEL || DEFAULT_MODELS['openai-compatible'],
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    };
  }
  return null;
}

export async function repromptWithApi(
  rawInput: string,
  config: ByokConfig,
  options: { mode?: RepromptMode; depth?: RepromptDepth; fetchImpl?: typeof fetch } = {},
): Promise<RepromptResult> {
  const raw = rawInput.trim();
  if (!raw) throw new Error('Prompt is empty. Enter or paste a prompt to regenerate.');
  if (!config.apiKey || !config.apiKey.trim()) {
    throw new Error(`No API key configured for provider "${config.provider}". Set it in .env or environment variables, or use local mode.`);
  }

  const mode: RepromptMode = options.mode ?? 'full';
  const depth: RepromptDepth = options.depth ?? 'balanced';
  const model = config.model?.trim() || DEFAULT_MODELS[config.provider];
  const metaPrompt = buildMetaRepromptPrompt(raw, mode, depth);
  const fetcher = options.fetchImpl ?? fetch;

  let rewritten = '';

  if (config.provider === 'anthropic') {
    const res = await fetcher('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': config.apiKey.trim(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1200,
        temperature: 0.2,
        messages: [{ role: 'user', content: metaPrompt }],
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Anthropic API error (${res.status}): ${body.slice(0, 240) || res.statusText}`);
    }
    const data = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    rewritten = (data.content ?? []).filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text ?? '').join('\n').trim();
  } else if (config.provider === 'gemini') {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetcher(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': config.apiKey.trim(),
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: metaPrompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1200 },
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Gemini API error (${res.status}): ${body.slice(0, 240) || res.statusText}`);
    }
    const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    rewritten = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim();
  } else {
    const base = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const res = await fetcher(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 1200,
        messages: [{ role: 'user', content: metaPrompt }],
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`OpenAI-compatible API error (${res.status}): ${body.slice(0, 240) || res.statusText}`);
    }
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    rewritten = (data.choices?.[0]?.message?.content ?? '').trim();
  }

  if (!rewritten) throw new Error(`Provider "${config.provider}" returned an empty response.`);

  const analysis = analyzePrompt(raw);
  // Enforce Q-Lock even on LLM rewrites so the API model can NEVER silently drop paths, versions, or constraints!
  const locked = enforceQualityLock(rewritten, analysis.anchors, { autoRestore: true });
  const outputTokens = measureText(locked.text);
  const { delta, percent } = computeTokenDelta(analysis.tokens, outputTokens);
  const outputAnalysis = analyzePrompt(locked.text);
  const outputScores = scorePrompt(
    locked.text,
    outputAnalysis.cleaned,
    outputAnalysis.anchors,
    outputAnalysis.fillerRemoved.length,
    outputAnalysis.duplicatesRemoved,
    outputAnalysis.gaps,
    outputAnalysis.isAlreadyStructured,
    0,
  );

  const highGaps = analysis.gaps.filter((g) => g.severity === 'high').length;
  const reworkTurns = mode === 'compact' ? (analysis.logPrune.estimatedTokensSaved >= 120 ? 1 : 0) : highGaps >= 1 ? 1 : 0;

  return {
    mode,
    depth,
    engine: 'api',
    provider: config.provider,
    model,
    original: raw,
    output: locked.text,
    analysis,
    outputTokens,
    outputScores,
    qualityLock: locked.report,
    savings: {
      promptTokensDelta: delta,
      promptTokensPercent: percent,
      estimatedReworkTurnsSaved: reworkTurns,
      estimatedTotalSessionTokensSaved: Math.max(0, -delta) + reworkTurns * 2800,
      qualitySafeNote: `Q-Lock ${locked.report.coveragePercent}% (${locked.report.preservedAnchors}/${locked.report.totalAnchors} anchors)`,
    },
    tokenDelta: delta,
    tokenDeltaPercent: percent,
    summary: [
      `Regenerated via ${config.provider} (${model}) in ${mode} mode.`,
      ...(locked.report.restoredAnchors.length > 0
        ? [`Q-Lock restored ${locked.report.restoredAnchors.length} anchor(s) dropped by the API model.`]
        : []),
    ],
    missingQuestions: analysis.gaps.filter((g) => g.severity === 'high').map((g) => g.question),
    timestamp: new Date().toISOString(),
  };
}
