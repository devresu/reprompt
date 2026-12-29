import type { TokenStats } from './types.js';

/**
 * Heuristic BPE-approximating token counter for English + code/JSON/Markdown.
 * Deliberately labeled as an estimate (exact counts require provider tokenizers).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;

  let tokens = 0;
  // Separate fenced code blocks since code/symbols tokenize denser than prose.
  const fenceRegex = /```[\s\S]*?```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens += estimateSegmentTokens(text.slice(lastIndex, match.index), false);
    }
    tokens += estimateSegmentTokens(match[0], true);
    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens += estimateSegmentTokens(text.slice(lastIndex), false);
  }

  return Math.max(1, Math.round(tokens));
}

function estimateSegmentTokens(segment: string, isCode: boolean): number {
  const trimmed = segment.trim();
  if (!trimmed) return 0;

  if (isCode) {
    // Code typically averages ~3.1-3.5 chars/token plus punctuation splits.
    const pieces = trimmed.match(/[A-Za-z_][A-Za-z0-9_]*|\d+|[^\sA-Za-z0-9_]/g) ?? [];
    let count = 0;
    for (const piece of pieces) {
      if (piece.length <= 4) {
        count += 0.9;
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(piece)) {
        // Long camelCase or snake_case splits into subwords.
        const parts = piece.split(/(?=[A-Z])|_/).filter(Boolean);
        count += Math.max(1, parts.length * 0.95 + Math.max(0, piece.length - 10) / 8);
      } else if (/^\d+$/.test(piece)) {
        count += Math.ceil(piece.length / 3);
      } else {
        count += 1;
      }
    }
    const newlines = (trimmed.match(/\n/g) ?? []).length;
    return Math.max(count, trimmed.length / 3.8) * 0.65 + (trimmed.length / 3.3) * 0.35 + newlines * 0.15;
  }

  // Prose, URLs, paths, markdown, unicode.
  const chunks = trimmed.match(/https?:\/\/\S+|[\w./\\-]+|[^\s\w]|[\u0080-\uffff]+/g) ?? [];
  let total = 0;
  for (const chunk of chunks) {
    if (chunk.startsWith('http://') || chunk.startsWith('https://')) {
      total += Math.ceil(chunk.length / 3.6);
    } else if (/^[\u0080-\uffff]+$/.test(chunk)) {
      total += Math.ceil(chunk.length * 1.35);
    } else if (/^[A-Za-z0-9]+$/.test(chunk)) {
      if (chunk.length <= 4) {
        total += 1;
      } else if (chunk.length <= 9) {
        total += 1.15;
      } else {
        total += Math.ceil(chunk.length / 4.2);
      }
    } else if (/[\w./\\-]/.test(chunk)) {
      const segs = chunk.split(/[./\\_-]+/).filter(Boolean);
      total += Math.max(1, segs.length * 1.05);
    } else {
      total += 0.65;
    }
  }
  const newlines = (trimmed.match(/\n/g) ?? []).length;
  return total + newlines * 0.25;
}

export function measureText(text: string): TokenStats {
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.trim();
  if (!trimmed) {
    return { chars: 0, words: 0, lines: 0, estimatedTokens: 0 };
  }
  return {
    chars: normalized.length,
    words: trimmed.split(/\s+/).filter(Boolean).length,
    lines: normalized.split('\n').length,
    estimatedTokens: estimateTokens(trimmed),
  };
}

export function computeTokenDelta(before: TokenStats, after: TokenStats): { delta: number; percent: number } {
  const delta = after.estimatedTokens - before.estimatedTokens;
  if (before.estimatedTokens === 0) {
    return { delta, percent: 0 };
  }
  const percent = Math.round((delta / before.estimatedTokens) * 100);
  return { delta, percent };
}
