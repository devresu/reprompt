import { analyzePrompt, scorePrompt } from './analyzer.js';
import { enforceQualityLock, pruneNoisyLogs } from './qlock.js';
import { computeTokenDelta, measureText } from './tokenizer.js';
import type {
  CompressionResult,
  PromptAnalysis,
  RepromptDepth,
  PromptIntent,
  RepromptMode,
  RepromptResult,
  SavingsEstimate,
} from './types.js';

interface IntentGuide {
  label: string;
  compactDirective: string;
  requirements: string[];
  edgeCases: string[];
  verification: string;
  outputFormat: string;
}

/**
 * Quality-safe intent guides:
 * Notice every directive cuts WASTE (unchanged-file dumps, guessing, rework turns)
 * while strictly protecting QUALITY (root-cause fixes, edge cases, verification).
 */
const INTENT_GUIDES: Record<PromptIntent, IntentGuide> = {
  debug: {
    label: 'Debugging',
    compactDirective: 'Root-cause fix only; targeted diff; keep unrelated code unchanged; verify repro passes.',
    requirements: [
      'Find the root cause before editing; patch the minimal failing path.',
      'Preserve unrelated behavior with no regressions.',
    ],
    edgeCases: ['Check null/empty inputs, async/state timing, and error paths.'],
    verification: 'Reproduce the failure (or add a focused regression test) and confirm relevant checks pass.',
    outputFormat: 'Root cause, exact files changed, minimal diff summary, verification output.',
  },
  build: {
    label: 'Implementation',
    compactDirective: 'Match repo conventions; real behavior (no stubs/mocks); handle errors; verify build/tests.',
    requirements: [
      'Reuse existing project patterns; implement real behavior end-to-end (no stubs/mocks).',
      'Keep changes scoped to the requested feature.',
    ],
    edgeCases: ['Handle empty/invalid inputs and real error states cleanly.'],
    verification: 'Run build, typecheck, and targeted tests/smoke checks.',
    outputFormat: 'Files changed, key behavior added, actual verification result.',
  },
  refactor: {
    label: 'Refactoring',
    compactDirective: 'Preserve external behavior & APIs; structural change only; verify existing checks pass.',
    requirements: ['Preserve external behavior, public APIs, and observable outputs.'],
    edgeCases: ['Update all callers/imports/types cleanly without unrelated changes.'],
    verification: 'Run existing tests and typecheck to confirm zero regressions.',
    outputFormat: 'Structural summary, changed files, test verification.',
  },
  optimize: {
    label: 'Optimization',
    compactDirective: 'Measure real bottleneck first; keep accuracy/behavior intact; report before/after numbers.',
    requirements: ['Inspect actual overhead first and target measurable waste.'],
    edgeCases: ['Keep correctness, quality, and safety guarantees intact.'],
    verification: 'Report before/after measurements on the same workload plus passing checks.',
    outputFormat: 'Ranked bottlenecks, applied changes, before/after table.',
  },
  review: {
    label: 'Review & Audit',
    compactDirective: 'Bug/security/edge-case findings only; cite file:line; no style nitpicks.',
    requirements: ['Focus on correctness, security, leaks, and error-handling bugs — skip nitpicks.'],
    edgeCases: ['Verify each finding directly in code with exact file:line.'],
    verification: 'Confirm cited lines match actual behavior before reporting.',
    outputFormat: 'Severity-ranked findings (file:line, impact, minimal fix).',
  },
  design: {
    label: 'Design & UI',
    compactDirective: 'Clean hierarchy & spacing; responsive; cover empty/error states; verify rendered view.',
    requirements: ['Match existing visual language with clean spacing and readable contrast.'],
    edgeCases: ['Cover empty, loading, error, and small-viewport states.'],
    verification: 'Inspect rendered layout visually for alignment and contrast.',
    outputFormat: 'Key layout changes and visual check summary.',
  },
  explain: {
    label: 'Explanation',
    compactDirective: 'TL;DR first; concrete walkthrough tied to code/facts; key gotchas; no filler.',
    requirements: ['Give a direct TL;DR first, then concise step-by-step mechanics with concrete examples.'],
    edgeCases: ['Flag non-obvious gotchas or version caveats.'],
    verification: 'Keep claims accurate; note anything uncertain.',
    outputFormat: 'TL;DR, structured explanation, concise example, caveats.',
  },
  compare: {
    label: 'Comparison',
    compactDirective: 'Compact criteria table, decisive recommendation, key trade-offs; skip fluff.',
    requirements: ['Compare against explicit criteria (fit, effort, cost, maintenance) and recommend one.'],
    edgeCases: ['Focus only on trade-offs that change the decision.'],
    verification: 'Base claims on actual docs/facts rather than assumptions.',
    outputFormat: 'Comparison table + clear recommendation.',
  },
  plan: {
    label: 'Planning',
    compactDirective: 'Ordered steps naming exact files, edge cases, and acceptance checks; concise.',
    requirements: ['Order steps with exact file targets, dependencies, and key risks up front.'],
    edgeCases: ['Note compatibility constraints and failure modes per step.'],
    verification: 'Include unambiguous pass/fail acceptance checks.',
    outputFormat: 'Numbered plan, file targets, edge cases, checks.',
  },
  research: {
    label: 'Research',
    compactDirective: 'Primary docs first; separate confirmed vs unknown; cite sources; direct answer first.',
    requirements: ['Prefer primary docs and cite exact links/versions; separate facts from unknowns.'],
    edgeCases: ['Check exact version numbers and recent deprecations.'],
    verification: 'Verify cited claims against authoritative sources.',
    outputFormat: 'Direct answer, referenced findings, caveats.',
  },
  automate: {
    label: 'Automation',
    compactDirective: 'Idempotent & deterministic; real exit/error handling; secrets via env; test end-to-end.',
    requirements: ['Keep workflow idempotent, handle failures loudly, and store secrets in env only.'],
    edgeCases: ['Handle missing files, retries, and cross-platform paths.'],
    verification: 'Run a safe end-to-end test plus a failure case.',
    outputFormat: 'Script/config summary, usage, verification output.',
  },
  write: {
    label: 'Writing',
    compactDirective: 'Lead with main point; preserve all facts; crisp structure; zero fluff.',
    requirements: ['Lead with the point, preserve every factual anchor, and cut filler.'],
    edgeCases: ['Match intended tone and avoid unsupported claims.'],
    verification: 'Proofread for clarity and factual accuracy.',
    outputFormat: 'Ready-to-use final text only.',
  },
  general: {
    label: 'General Task',
    compactDirective: 'Focus on core ask; keep all constraints; accurate & actionable; no filler.',
    requirements: ['Stay strictly on the core outcome and preserve all explicit constraints.'],
    edgeCases: ['State brief assumptions only if a critical detail is ambiguous.'],
    verification: 'Check the answer against every requirement stated.',
    outputFormat: 'Direct structured answer.',
  },
};

function formatAnchorSummary(analysis: PromptAnalysis): string[] {
  const out: string[] = [];
  if (analysis.anchors.filePaths.length > 0) out.push(`Files: ${analysis.anchors.filePaths.join(', ')}`);
  if (analysis.anchors.codeSymbols.length > 0) out.push(`Symbols: ${analysis.anchors.codeSymbols.join(', ')}`);
  if (analysis.anchors.technologies.length > 0) out.push(`Stack: ${analysis.anchors.technologies.join(', ')}`);
  if (analysis.anchors.versions.length > 0) out.push(`Versions: ${analysis.anchors.versions.join(', ')}`);
  if (analysis.anchors.urls.length > 0) out.push(`Refs: ${analysis.anchors.urls.join(', ')}`);
  if (analysis.anchors.numbersAndLimits.length > 0) out.push(`Limits: ${analysis.anchors.numbersAndLimits.join(', ')}`);
  return out;
}

function getDetailClauses(analysis: PromptAnalysis): string[] {
  const coreNorm = normalize(analysis.coreGoal);
  const details: string[] = [];
  for (const clause of analysis.clauses) {
    if (clause.startsWith('```') || /^#{1,6}\s/.test(clause)) continue;
    const norm = normalize(clause);
    if (!norm || norm === coreNorm) continue;
    if (coreNorm.includes(norm) || (norm.length > 15 && norm.includes(coreNorm))) continue;
    if (/^(?:make sure it (?:actually )?works|thanks(?: again| a lot)?|let me know|hope this helps|please help|appreciate it)[.!]*$/i.test(clause.trim())) {
      continue;
    }
    details.push(capitalize(ensureSentence(clause)));
  }
  return details;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function ensureSentence(s: string): string {
  const t = s.trim();
  return !t || /[.!?:]$/.test(t) ? t : `${t}.`;
}

function buildRefocus(analysis: PromptAnalysis): { output: string; summary: string[] } {
  const lines: string[] = [ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const details = getDetailClauses(analysis).slice(0, 4);
  if (details.length > 0) lines.push(details.join(' '));
  if (analysis.anchors.codeBlocks.length > 0) lines.push('', ...analysis.anchors.codeBlocks);

  const summary = [`Refocused on ${INTENT_GUIDES[analysis.intent].label.toLowerCase()} goal.`];
  if (analysis.fillerRemoved.length > 0) summary.push(`Removed ${analysis.fillerRemoved.length} filler phrase${analysis.fillerRemoved.length === 1 ? '' : 's'}.`);
  if (analysis.duplicatesRemoved > 0) summary.push(`Collapsed ${analysis.duplicatesRemoved} repeated clause${analysis.duplicatesRemoved === 1 ? '' : 's'}.`);
  if (analysis.pivotsResolved.length > 0) summary.push(...analysis.pivotsResolved);
  if (analysis.logPrune.applied) summary.push(`Pruned ~${analysis.logPrune.estimatedTokensSaved} est. tokens of noisy logs/frames.`);
  return { output: lines.join('\n').trim(), summary };
}

function buildDeepen(analysis: PromptAnalysis, depth: RepromptDepth): { output: string; summary: string[] } {
  const guide = INTENT_GUIDES[analysis.intent];
  const reqCount = depth === 'concise' ? 1 : 2;
  const lines: string[] = [ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const details = getDetailClauses(analysis);
  if (details.length > 0) lines.push('', details.join(' '));

  lines.push('', 'Requirements:');
  for (const r of guide.requirements.slice(0, reqCount)) lines.push(`- ${r}`);
  for (const e of guide.edgeCases) lines.push(`- ${e}`);
  for (const c of analysis.anchors.constraints.slice(0, 5)) lines.push(`- Keep: ${capitalize(ensureSentence(c))}`);

  lines.push('', `Verify: ${guide.verification}`);
  lines.push(`Output: ${guide.outputFormat}`);

  const highGaps = analysis.gaps.filter((g) => g.severity === 'high').slice(0, depth === 'thorough' ? 3 : 2);
  if (highGaps.length > 0) {
    lines.push('', 'Clarify briefly if missing:');
    for (const g of highGaps) lines.push(`- ${g.question}`);
  }
  if (analysis.anchors.codeBlocks.length > 0) lines.push('', ...analysis.anchors.codeBlocks);

  return {
    output: lines.join('\n').trim(),
    summary: [
      `Deepened with ${guide.label.toLowerCase()}-specific quality & edge-case checks.`,
      `Added targeted output directive to prevent wasted rework and verbose dumps.`,
    ],
  };
}

function buildOrganize(analysis: PromptAnalysis): { output: string; summary: string[] } {
  const lines: string[] = ['## Objective', ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const anchorLines = formatAnchorSummary(analysis);
  if (anchorLines.length > 0) lines.push('', '## Context', ...anchorLines.map((b) => `- ${b}`));

  const details = getDetailClauses(analysis);
  if (details.length > 0 || analysis.anchors.questions.length > 0) {
    lines.push('', '## Requirements');
    for (const d of details) lines.push(`- ${d}`);
    for (const q of analysis.anchors.questions) {
      if (!details.some((d) => d.toLowerCase().includes(q.toLowerCase().slice(0, 18)))) {
        lines.push(`- Answer: ${capitalize(q)}`);
      }
    }
  }
  if (analysis.anchors.constraints.length > 0) {
    lines.push('', '## Constraints');
    for (const c of analysis.anchors.constraints) lines.push(`- ${capitalize(ensureSentence(c))}`);
  }
  if (analysis.anchors.codeBlocks.length > 0) lines.push('', '## Snippets', ...analysis.anchors.codeBlocks);
  lines.push('', '## Output', `- ${INTENT_GUIDES[analysis.intent].outputFormat}`);

  return {
    output: lines.join('\n').trim(),
    summary: ['Organized into scannable Markdown sections without losing any detail.'],
  };
}

/**
 * Smart Complexity-Scaled Full Reprompt:
 * - Simple/short prompts stay compact (NO bloated 200-token boilerplate!).
 * - Moderate/complex prompts get crisp sections + quality/verification lock.
 * - Always strips filler, repeated clauses, and noisy log frames first.
 */
function buildFull(analysis: PromptAnalysis, depth: RepromptDepth): { output: string; summary: string[] } {
  const guide = INTENT_GUIDES[analysis.intent];
  const summary: string[] = [];

  if (analysis.fillerRemoved.length > 0) {
    summary.push(`Removed ${analysis.fillerRemoved.length} filler phrase${analysis.fillerRemoved.length === 1 ? '' : 's'}.`);
  }
  if (analysis.duplicatesRemoved > 0) {
    summary.push(`Collapsed ${analysis.duplicatesRemoved} duplicate clause${analysis.duplicatesRemoved === 1 ? '' : 's'}.`);
  }
  if (analysis.logPrune.applied) {
    summary.push(`Pruned ~${analysis.logPrune.estimatedTokensSaved} est. tokens of repeated logs/stack frames.`);
  }
  if (analysis.pivotsResolved.length > 0) summary.push(...analysis.pivotsResolved);

  // Simple prompt & concise/balanced -> crisp 2-4 line precision prompt (saves huge tokens vs bloated templates!)
  if (analysis.complexity === 'simple' && depth !== 'thorough') {
    const lines: string[] = [ensureSentence(analysis.coreGoal || analysis.cleaned)];
    const details = getDetailClauses(analysis).slice(0, 3);
    if (details.length > 0) lines.push(details.join(' '));
    lines.push(guide.compactDirective);
    const topGap = analysis.gaps.find((g) => g.severity === 'high');
    if (topGap) lines.push(`If unclear, ask briefly: ${topGap.question}`);
    summary.push(`Kept concise (simple ${guide.label.toLowerCase()} task) — added precision & verification guard without template bloat.`);
    return { output: lines.join('\n').trim(), summary };
  }

  // Moderate / complex -> clean structured Markdown (compact labels, zero fluff)
  const lines: string[] = ['## Goal', ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const anchorLines = formatAnchorSummary(analysis);
  if (anchorLines.length > 0) lines.push('', '## Scope', ...anchorLines.map((b) => `- ${b}`));

  const details = getDetailClauses(analysis);
  if (details.length > 0) {
    lines.push('', '## Requirements', ...details.slice(0, 8).map((d) => `- ${d}`));
  }

  const constraintLines = analysis.anchors.constraints.slice(0, 6).map((c) => `- ${capitalize(ensureSentence(c))}`);
  if (constraintLines.length > 0 || depth === 'thorough') {
    lines.push('', '## Constraints', ...constraintLines);
    if (depth === 'thorough') {
      for (const r of guide.requirements) lines.push(`- ${r}`);
      for (const e of guide.edgeCases) lines.push(`- ${e}`);
    }
  }

  lines.push('', '## Done When', `- ${guide.verification}`, `- Output: ${guide.outputFormat}`);

  const highGaps = analysis.gaps.filter((g) => g.severity === 'high').slice(0, depth === 'thorough' ? 3 : 2);
  if (highGaps.length > 0 && analysis.complexity !== 'complex') {
    lines.push('', '## Confirm If Unclear', ...highGaps.map((g) => `- ${g.question}`));
  }
  if (analysis.anchors.codeBlocks.length > 0) lines.push('', '## Snippets', ...analysis.anchors.codeBlocks);

  summary.push(`Structured ${guide.label.toLowerCase()} prompt with scope, verification, and targeted output format.`);
  return { output: lines.join('\n').trim(), summary };
}

/**
 * Maximum Lossless Usage Saver (Compact + Q-Lock):
 * - Strips filler, hedges, courtesy padding, redundant phrasing, and noisy logs/stack traces.
 * - Appends a micro output-efficiency cue (never asks AI to skip quality/verification!).
 * - Q-Lock automatically verifies & restores every sacred anchor.
 */
function buildCompact(analysis: PromptAnalysis): { output: string; summary: string[] } {
  const core = compressSentenceText(analysis.cleaned);
  // Add a razor-tiny (~9 token) quality-safe output-discipline cue only if the prompt isn't already ultra-short.
  const cueNeeded =
    analysis.tokens.estimatedTokens >= 45 &&
    !/\b(targeted diff|no unchanged files|tl;?dr|concise|brief|compact)\b/i.test(core);

  const cue = cueNeeded
    ? analysis.intent === 'debug' || analysis.intent === 'build' || analysis.intent === 'refactor'
      ? '\n[Output: root cause/targeted diff + verify; no unchanged file dumps.]'
      : '\n[Output: accurate, structured, no filler preamble.]'
    : '';

  const output = `${core}${cue}`.trim() || analysis.cleaned;
  const summary = [
    'Compressed filler, hedges, repetition, and verbose phrasing.',
    ...(analysis.logPrune.applied
      ? [`Pruned ~${analysis.logPrune.estimatedTokensSaved} est. tokens of repeated logs/frames (kept error root + user frames).`]
      : []),
    'Quality preserved: Q-Lock verifies all paths, symbols, versions, limits, and hard constraints.',
  ];
  return { output, summary };
}

const COMPACT_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bin order to\b/gi, 'to'],
  [/\bdue to the fact that\b/gi, 'because'],
  [/\bat this point in time\b/gi, 'now'],
  [/\bfor the purpose of\b/gi, 'for'],
  [/\bin the event that\b/gi, 'if'],
  [/\bwith regard to\b/gi, 'about'],
  [/\bwith respect to\b/gi, 'about'],
  [/\ba large number of\b/gi, 'many'],
  [/\bmake sure (?:that )?(?:you )?/gi, 'ensure '],
  [/\bplease be sure to\b/gi, ''],
  [/\bI would like you to\b/gi, ''],
  [/\bI want you to\b/gi, ''],
  [/\bI need you to\b/gi, ''],
  [/\bcould you (?:please )?/gi, ''],
  [/\bcan you (?:please )?/gi, ''],
  [/\bwhen you(?:'re| are) done\b/gi, 'afterward'],
  [/\bdo not hesitate to\b/gi, ''],
  [/\bhelp me (?:to )?/gi, ''],
  [/\bit is important (?:that|to)\s*(?:you\s+)?/gi, ''],
  [/\bi was wondering if you could\b/gi, ''],
  [/\bas soon as possible\b/gi, 'ASAP'],
  [/\bfor example\b/gi, 'e.g.'],
  [/\bthat is to say\b/gi, 'i.e.'],
  [/\bon the other hand\b/gi, 'however'],
  [/\bin addition to that\b/gi, 'also'],
  [/\bas well as\b/gi, 'and'],
  [/\bactually\b/gi, ''],
  [/\bbasically\b/gi, ''],
  [/\bliterally\b/gi, ''],
  [/\breally\b/gi, ''],
  [/\bdefinitely\b/gi, ''],
  [/\bperhaps\b/gi, ''],
  [/\bmaybe\b/gi, ''],
  [/\bkind of\b/gi, ''],
  [/\bsort of\b/gi, ''],
  [/\bpretty much\b/gi, ''],
  [/\bthank(?:s| you)(?: so much| in advance| a lot)?[.!]*/gi, ''],
];

export function compressSentenceText(text: string): string {
  const codePlaceholders: string[] = [];
  let working = text.replace(/```[\s\S]*?```/g, (b) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(b);
    return `__REPROMPT_CODE_${idx}__`;
  });

  for (const [pat, rep] of COMPACT_REPLACEMENTS) {
    working = working.replace(pat, rep);
  }

  working = working
    .replace(/\s+\b(?:and|so)\s*([.!?]|$)/gi, '$1')
    .replace(/\.{3}/g, '__REPROMPT_ELLIPSIS__')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,.;:])\s*([,.;:])+/g, '$1')
    .replace(/^[,;:\s-]+/, '')
    .replace(/(^|\n)(?:now\s+)(?=[a-z])/gi, '$1')
    .replace(/(^|\n)([a-z])/g, (_, lead: string, ch: string) => `${lead}${ch.toUpperCase()}`)
    .replace(/__REPROMPT_ELLIPSIS__/g, '...')
    .trim();

  if (working.length > 0 && /^[a-z]/.test(working)) {
    working = working[0].toUpperCase() + working.slice(1);
  }

  return working.replace(/__REPROMPT_CODE_(\d+)__/g, (_, i) => codePlaceholders[Number(i)] ?? '');
}

export function compressContextDocument(raw: string): CompressionResult {
  const original = raw.replace(/\r\n/g, '\n').trim();
  const originalTokens = measureText(original);
  const techniques: string[] = [];

  if (!original) {
    const emptyLock = enforceQualityLock('', {
      filePaths: [], urls: [], codeSymbols: [], versions: [], technologies: [],
      constraints: [], questions: [], codeBlocks: [], numbersAndLimits: [],
    });
    return {
      original: '',
      compressed: '',
      originalTokens,
      compressedTokens: originalTokens,
      savedTokens: 0,
      savedPercent: 0,
      qualityLock: emptyLock.report,
      logPrune: pruneNoisyLogs('').report,
      techniques: [],
    };
  }

  // Extract technical anchors BEFORE any pruning so Q-Lock protects rules/paths/versions.
  const analysisForLock = analyzePrompt(original);

  // Prune noisy logs/duplicates first.
  const pruned = pruneNoisyLogs(original);
  let working = pruned.text;
  if (pruned.report.applied) {
    techniques.push(`Pruned noisy logs/duplicates (~${pruned.report.estimatedTokensSaved} est. tokens)`);
  }

  // Protect fenced code blocks.
  const codeBlocks: string[] = [];
  working = working.replace(/```[\s\S]*?```/g, (b) => {
    const idx = codeBlocks.length;
    codeBlocks.push(b);
    return `__REPROMPT_BLOCK_${idx}__`;
  });

  // Remove HTML comments.
  const withoutComments = working.replace(/<!--[\s\S]*?-->/g, '');
  if (withoutComments !== working) {
    techniques.push('Removed HTML comments');
    working = withoutComments;
  }

  // Remove decorative markdown horizontal rules.
  const withoutRules = working.replace(/^\s*[-*_]{3,}\s*$/gm, '');
  if (withoutRules !== working) {
    techniques.push('Stripped decorative horizontal rules');
    working = withoutRules;
  }

  const rawLines = working.split('\n');
  const seenLines = new Set<string>();
  const keptLines: string[] = [];
  let dupLines = 0;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (keptLines.length > 0 && keptLines[keptLines.length - 1] !== '') keptLines.push('');
      continue;
    }
    if (trimmed.startsWith('__REPROMPT_BLOCK_') || trimmed.startsWith('#')) {
      keptLines.push(trimmed);
      continue;
    }
    const key = trimmed.toLowerCase().replace(/\s+/g, ' ');
    if (key.length > 14 && seenLines.has(key)) {
      dupLines++;
      continue;
    }
    if (key.length > 14) seenLines.add(key);

    const bulletMatch = trimmed.match(/^([-*+]|\d+\.)\s+(.*)$/);
    if (bulletMatch) {
      keptLines.push(`${bulletMatch[1]} ${compressSentenceText(bulletMatch[2])}`);
    } else {
      keptLines.push(compressSentenceText(trimmed));
    }
  }

  if (dupLines > 0) techniques.push(`Deduplicated ${dupLines} repeated line${dupLines === 1 ? '' : 's'}`);

  working = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const restored = working.replace(/__REPROMPT_BLOCK_(\d+)__/g, (_, i) => codeBlocks[Number(i)] ?? '').trim();

  // Enforce Q-Lock so no path, version, flag, or hard rule disappears from CLAUDE.md/AGENTS.md!
  const locked = enforceQualityLock(restored, analysisForLock.anchors, { autoRestore: true });
  if (locked.report.restoredAnchors.length > 0) {
    techniques.push(`Q-Lock restored ${locked.report.restoredAnchors.length} critical anchor(s)`);
  }

  const compressedTokens = measureText(locked.text);
  const savedTokens = Math.max(0, originalTokens.estimatedTokens - compressedTokens.estimatedTokens);
  const savedPercent =
    originalTokens.estimatedTokens > 0
      ? Math.max(0, Math.round((savedTokens / originalTokens.estimatedTokens) * 100))
      : 0;

  if (savedTokens > 0 && techniques.length === 0) {
    techniques.push('Tightened whitespace and verbose phrasing');
  }

  return {
    original,
    compressed: locked.text,
    originalTokens,
    compressedTokens,
    savedTokens,
    savedPercent,
    qualityLock: locked.report,
    logPrune: pruned.report,
    techniques,
  };
}

function estimateSavings(
  analysis: PromptAnalysis,
  outputTokens: number,
  mode: RepromptMode,
  qualityPassed: boolean,
): SavingsEstimate {
  const promptTokensDelta = outputTokens - analysis.tokens.estimatedTokens;
  const promptTokensPercent =
    analysis.tokens.estimatedTokens > 0
      ? Math.round((promptTokensDelta / analysis.tokens.estimatedTokens) * 100)
      : 0;

  // Estimate rework turns saved when sharpening vague/high-gap prompts (conservative model: ~2,800 tok/turn avg context replay).
  const highGaps = analysis.gaps.filter((g) => g.severity === 'high').length;
  const mediumGaps = analysis.gaps.filter((g) => g.severity === 'medium').length;
  let reworkTurns = 0;
  if (mode === 'full' || mode === 'deepen' || mode === 'refocus') {
    if (highGaps >= 2 || (highGaps >= 1 && analysis.fillerRemoved.length >= 2)) reworkTurns = 2;
    else if (highGaps >= 1 || mediumGaps >= 2) reworkTurns = 1;
  } else if (mode === 'compact' && analysis.logPrune.estimatedTokensSaved >= 120) {
    reworkTurns = 1; // removing noisy stack spam stops model misdiagnosis
  }

  const directSaved = Math.max(0, -promptTokensDelta);
  const reworkSaved = reworkTurns * 2800;
  const estimatedTotalSessionTokensSaved = directSaved + reworkSaved;

  const qualitySafeNote = qualityPassed
    ? `Q-Lock verified · zero anchors dropped${reworkTurns > 0 ? ` · ~${reworkTurns} fewer rework turn${reworkTurns === 1 ? '' : 's'} est.` : ''}`
    : 'Review missing anchors before sending.';

  return {
    promptTokensDelta,
    promptTokensPercent,
    estimatedReworkTurnsSaved: reworkTurns,
    estimatedTotalSessionTokensSaved,
    qualitySafeNote,
  };
}

export function repromptLocal(
  rawInput: string,
  options: { mode?: RepromptMode; depth?: RepromptDepth } = {},
): RepromptResult {
  const mode: RepromptMode = options.mode ?? 'full';
  const depth: RepromptDepth = options.depth ?? 'balanced';
  const raw = rawInput.replace(/\r\n/g, '\n').trim();

  if (!raw) {
    throw new Error('Prompt is empty. Enter or paste a prompt to regenerate.');
  }

  const analysis = analyzePrompt(raw);
  let built: { output: string; summary: string[] };

  switch (mode) {
    case 'refocus':
      built = buildRefocus(analysis);
      break;
    case 'deepen':
      built = buildDeepen(analysis, depth);
      break;
    case 'organize':
      built = buildOrganize(analysis);
      break;
    case 'compact':
      built = buildCompact(analysis);
      break;
    case 'full':
    default:
      built = buildFull(analysis, depth);
      break;
  }

  // Q-Lock guarantee: never silently drop file paths, symbols, versions, URLs, limits, code, or hard constraints!
  const locked = enforceQualityLock(built.output, analysis.anchors, { autoRestore: true });
  if (locked.report.restoredAnchors.length > 0) {
    built.summary.push(`Q-Lock preserved ${locked.report.restoredAnchors.length} anchor(s) that compression touched.`);
  }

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
  const savings = estimateSavings(analysis, outputTokens.estimatedTokens, mode, locked.report.passed);

  return {
    mode,
    depth,
    engine: 'local',
    original: raw,
    output: locked.text,
    analysis,
    outputTokens,
    outputScores,
    qualityLock: locked.report,
    savings,
    tokenDelta: delta,
    tokenDeltaPercent: percent,
    summary: built.summary,
    missingQuestions: analysis.gaps.filter((g) => g.severity === 'high').map((g) => g.question),
    timestamp: new Date().toISOString(),
  };
}

export function buildMetaRepromptPrompt(raw: string, mode: RepromptMode, depth: RepromptDepth): string {
  const modeDirections: Record<RepromptMode, string> = {
    refocus: 'Refocus sharply on the core intent. Cut filler, tangents, and backtracking. Preserve every file path, symbol, version, URL, constraint, and limit verbatim.',
    deepen: `Refocus and deepen (${depth}). Add only concrete intent-matched requirements, edge cases, and verification checks — zero fluff or generic personas. Preserve all anchors verbatim.`,
    organize: 'Organize into crisp Markdown sections (Goal, Scope, Requirements, Constraints, Done When). Keep every anchor and technical fact verbatim.',
    full: `Refocus, clarify only high-leverage gaps (${depth}), and structure cleanly. Keep simple prompts concise (do NOT bloat them with boilerplate). Ask for targeted diffs/verification so output saves tokens without lowering quality. Preserve every anchor verbatim.`,
    compact: 'Maximize lossless token savings: remove filler, repetition, courtesy padding, and noisy log lines while preserving 100% of paths, symbols, versions, error root causes, constraints, limits, and required verification. Add a 1-line targeted-output cue if helpful.',
  };

  return [
    'You are Reprompt, a lossless prompt editor.',
    modeDirections[mode],
    'Rules: Do NOT execute the task. Never invent files/facts. Never weaken quality, edge-case handling, or verification requirements. Output ONLY the rewritten prompt.',
    '',
    'USER PROMPT:',
    raw.trim(),
  ].join('\n');
}
