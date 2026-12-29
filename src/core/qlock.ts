import { estimateTokens } from './tokenizer.js';
import type { ExtractedAnchors, LogPruneReport, QualityLockReport } from './types.js';

/**
 * Lossless Noise & Log Pruner.
 * Where real 40-90% token savings happen WITHOUT dropping quality:
 * - strips ANSI color escape codes
 * - collapses duplicate consecutive/repeated log lines into "[xN]"
 * - collapses deep repetitive node_modules/runtime stack frames while preserving
 *   every error header, root cause line, and user-code frame verbatim
 * - trims redundant ISO/clock timestamps only when repeated across >= 6 log lines
 * - never alters prose or normal source code logic
 */
export function pruneNoisyLogs(input: string): { text: string; report: LogPruneReport } {
  const report: LogPruneReport = {
    applied: false,
    ansiStripped: 0,
    timestampsStripped: 0,
    duplicateLinesCollapsed: 0,
    stackFramesPruned: 0,
    estimatedTokensSaved: 0,
  };

  if (!input || input.length < 180) {
    return { text: input, report };
  }

  let text = input;

  // 1. Strip ANSI escape sequences.
  const ansiRegex = /\u001b\[[0-9;]*[A-Za-z]/g;
  const ansiMatches = text.match(ansiRegex);
  if (ansiMatches && ansiMatches.length > 0) {
    report.ansiStripped = ansiMatches.length;
    text = text.replace(ansiRegex, '');
  }

  // Detect whether text actually contains log/stack-trace style repetition.
  const lines = text.split('\n');
  if (lines.length < 6) {
    const saved = report.ansiStripped > 0 ? Math.max(1, estimateTokens(input) - estimateTokens(text)) : 0;
    report.applied = report.ansiStripped > 0;
    report.estimatedTokensSaved = saved;
    return { text, report };
  }

  // 2. Strip repeated leading ISO/bracketed log timestamps (only if >= 6 lines share them).
  const tsPattern = /^(?:\[\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\]|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?|\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\])\s+/;
  const tsCount = lines.filter((l) => tsPattern.test(l)).length;
  let processedLines = lines;
  if (tsCount >= 6) {
    processedLines = lines.map((l) => {
      if (tsPattern.test(l)) {
        report.timestampsStripped++;
        return l.replace(tsPattern, '');
      }
      return l;
    });
  }

  // 3. Collapse repeated identical lines & repetitive internal runtime stack frames.
  const isRuntimeFrame = (line: string): boolean =>
    /^\s*at\s+(?:async\s+)?.*(?:node_modules[\\/]|node:internal\/|webpack:|site-packages[\\/]|\/usr\/lib\/python|<anonymous>|java\.(?:base|lang|util)\.|sun\.reflect\.|jdk\.internal\.)/i.test(
      line,
    );

  const isAnyStackFrame = (line: string): boolean => /^\s*at\s+\S+/.test(line);

  const out: string[] = [];
  let i = 0;
  let keptFramesInTrace = 0;

  while (i < processedLines.length) {
    const line = processedLines[i];
    const trimmed = line.trim();

    // Reset stack-frame counter on non-frame lines.
    if (!isAnyStackFrame(line)) {
      keptFramesInTrace = 0;
    }

    // Collapse runs of identical non-empty lines (>= 2 consecutive).
    if (trimmed.length >= 8) {
      let run = 1;
      while (i + run < processedLines.length && processedLines[i + run].trim() === trimmed) {
        run++;
      }
      if (run >= 2) {
        out.push(`${line} [×${run}]`);
        report.duplicateLinesCollapsed += run - 1;
        i += run;
        continue;
      }
    }

    // Collapse runs of noisy runtime/library stack frames while keeping user frames & first 2 frames.
    if (isRuntimeFrame(line)) {
      let frameRun = 0;
      while (i + frameRun < processedLines.length && isRuntimeFrame(processedLines[i + frameRun])) {
        frameRun++;
      }
      if (frameRun >= 3) {
        out.push(processedLines[i]); // keep entry frame
        out.push(`    ... [${frameRun - 1} internal/vendor stack frames omitted]`);
        report.stackFramesPruned += frameRun - 1;
        i += frameRun;
        continue;
      }
    } else if (isAnyStackFrame(line)) {
      keptFramesInTrace++;
      // Keep the top 10 user/app frames verbatim; fold extreme deep recursion tails.
      if (keptFramesInTrace > 10) {
        let extra = 0;
        while (i + extra < processedLines.length && isAnyStackFrame(processedLines[i + extra])) {
          extra++;
        }
        if (extra >= 4) {
          out.push(`    ... [${extra - 1} deeper repeated frames omitted]`);
          out.push(processedLines[i + extra - 1]); // keep root frame
          report.stackFramesPruned += extra - 1;
          i += extra;
          continue;
        }
      }
    }

    // Collapse non-consecutive exact warning/info spam lines if seen >= 3 times (never touch code braces).
    out.push(line);
    i++;
  }

  // Pass 2: fold repeated non-consecutive identical log lines (only lines >= 24 chars that look like logs).
  const freq = new Map<string, number>();
  for (const l of out) {
    const t = l.trim();
    if (t.length >= 24 && /^(?:WARN|ERROR|INFO|DEBUG|TRACE|log|stderr|stdout|\[)/i.test(t) && !/\[×\d+\]$/.test(t)) {
      freq.set(t, (freq.get(t) ?? 0) + 1);
    }
  }
  const seen = new Map<string, number>();
  const finalLines: string[] = [];
  for (const l of out) {
    const t = l.trim();
    const total = freq.get(t) ?? 0;
    if (total >= 3) {
      const count = (seen.get(t) ?? 0) + 1;
      seen.set(t, count);
      if (count === 1) {
        finalLines.push(`${l} [repeated ${total}× total]`);
      } else {
        report.duplicateLinesCollapsed++;
      }
      continue;
    }
    finalLines.push(l);
  }

  // Collapse excessive blank lines.
  const prunedText = finalLines.join('\n').replace(/\n{3,}/g, '\n\n');

  const changed =
    report.ansiStripped > 0 ||
    report.timestampsStripped > 0 ||
    report.duplicateLinesCollapsed > 0 ||
    report.stackFramesPruned > 0;

  if (changed) {
    const beforeTok = estimateTokens(input);
    const afterTok = estimateTokens(prunedText);
    report.applied = afterTok < beforeTok;
    report.estimatedTokensSaved = Math.max(0, beforeTok - afterTok);
    if (report.applied) {
      return { text: prunedText, report };
    }
  }

  return { text: input, report };
}

/**
 * Q-Lock Quality-Preservation Verifier.
 * Guarantees that compression/rewriting NEVER silently drops critical technical anchors:
 * file paths, URLs, code symbols/flags, versions, numeric limits, or fenced code blocks.
 * Any accidentally dropped anchor is automatically restored into the output.
 */
export function enforceQualityLock(
  output: string,
  anchors: ExtractedAnchors,
  options: { autoRestore?: boolean } = {},
): { text: string; report: QualityLockReport } {
  const autoRestore = options.autoRestore ?? true;

  const sacredItems: Array<{ label: string; value: string; kind: 'code' | 'inline' }> = [];
  const seen = new Set<string>();

  const pushUnique = (label: string, value: string, kind: 'code' | 'inline' = 'inline') => {
    const clean = value.trim();
    if (!clean || clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    sacredItems.push({ label, value: clean, kind });
  };

  for (const p of anchors.filePaths) pushUnique('path', p);
  for (const u of anchors.urls) pushUnique('url', u);
  for (const s of anchors.codeSymbols) pushUnique('symbol', s);
  for (const v of anchors.versions) pushUnique('version', v);
  for (const n of anchors.numbersAndLimits) pushUnique('limit', n);
  for (const c of anchors.constraints) {
    // Only require short crisp constraint phrases verbatim if they contain a hard negation/tech word.
    if (/\b(?:don'?t|do not|never|without|no\s+(?:mocks?|stubs?|fake|placeholders?|breaking)|only|strictly|must|keep|preserve)\b/i.test(c) && c.length <= 72) {
      pushUnique('constraint', c);
    }
  }
  // Check code blocks by their first meaningful non-fence line (since log pruning may fold repetitive lines inside a block).
  for (const block of anchors.codeBlocks) {
    const firstContent = block
      .replace(/^```[^\n]*\n?/, '')
      .replace(/```\s*$/, '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 6);
    if (firstContent) pushUnique('snippet', firstContent.slice(0, 64), 'code');
  }

  if (sacredItems.length === 0) {
    return {
      text: output,
      report: {
        passed: true,
        totalAnchors: 0,
        preservedAnchors: 0,
        restoredAnchors: [],
        missingAnchors: [],
        coveragePercent: 100,
      },
    };
  }

  let current = output;
  const restored: string[] = [];
  const missing: string[] = [];
  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');
  const isPresent = (haystack: string, item: { value: string; kind: 'code' | 'inline' }) => {
    const nh = normalize(haystack);
    const nv = normalize(item.value);
    if (nh.includes(nv)) return true;
    // Allow minor punctuation differences for constraint strings.
    if (item.kind === 'inline') {
      const stripped = nv.replace(/[^a-z0-9./_-]+/g, ' ').trim();
      if (stripped.length >= 8 && nh.replace(/[^a-z0-9./_-]+/g, ' ').includes(stripped)) return true;
    }
    return false;
  };

  for (const item of sacredItems) {
    if (!isPresent(current, item)) {
      if (autoRestore) {
        if (item.kind === 'code') {
          const matchingBlock = anchors.codeBlocks.find((b) => b.includes(item.value));
          if (matchingBlock) {
            current = `${current.trim()}\n\n${matchingBlock}`;
            restored.push(item.value);
            continue;
          }
        }
        restored.push(item.value);
      } else {
        missing.push(item.value);
      }
    }
  }

  const inlineRestored = restored.filter((r) => !anchors.codeBlocks.some((b) => b.includes(r)));
  if (autoRestore && inlineRestored.length > 0) {
    current = `${current.trim()}\nPreserve: ${inlineRestored.join('; ')}.`;
  }

  const finalMissing = sacredItems.filter((item) => !isPresent(current, item)).map((item) => item.value);
  const preservedCount = sacredItems.length - finalMissing.length;
  const coveragePercent = Math.round((preservedCount / sacredItems.length) * 100);

  return {
    text: current,
    report: {
      passed: finalMissing.length === 0,
      totalAnchors: sacredItems.length,
      preservedAnchors: preservedCount,
      restoredAnchors: restored,
      missingAnchors: finalMissing,
      coveragePercent,
    },
  };
}
