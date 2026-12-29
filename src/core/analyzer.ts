import { pruneNoisyLogs } from './qlock.js';
import { measureText } from './tokenizer.js';
import type {
  ExtractedAnchors,
  PromptAnalysis,
  PromptGap,
  PromptIntent,
  RubricScores,
} from './types.js';

const INTENT_SIGNALS: Array<{ intent: PromptIntent; patterns: RegExp[]; weight: number }> = [
  {
    intent: 'debug',
    weight: 1.35,
    patterns: [
      /\b(fix|debug|broken|bug|error|exception|crash|crashing|fails?|failing|failure|stuck|glitch|hangs?|timeout|not working|doesn'?t work|isn'?t working|won'?t work|issue|wrong|logged out|blank screen|undefined|null pointer|traceback|stack trace|typeerror|syntaxerror|referenceerror|404|500|segfault)\b/i,
    ],
  },
  {
    intent: 'build',
    weight: 1.25,
    patterns: [
      /\b(build|create|make|implement|develop|scaffold|generate|add|ship|code|write a (?:plugin|skill|script|app|tool|server|extension|api|bot|mod|feature|component|page|hook|function|class)|new feature)\b/i,
    ],
  },
  {
    intent: 'refactor',
    weight: 1.25,
    patterns: [
      /\b(refactor|clean up|cleanup|restructure|reorganize|simplify|decouple|extract|modularize|rename|migrate|upgrade|modernize|tidy|split up)\b/i,
    ],
  },
  {
    intent: 'optimize',
    weight: 1.25,
    patterns: [
      /\b(optimi[sz]e|speed up|faster|slow|latency|performance|memory|bundle size|token|usage|save usage|reduce cost|cheaper|efficient|slim down|trim|compress|bloat|quota|rate limit)\b/i,
    ],
  },
  {
    intent: 'review',
    weight: 1.25,
    patterns: [
      /\b(review|audit|check|inspect|critique|security|vulnerab|lint|sanity check|look over|find bugs?|code review|pr review|assess|evaluate)\b/i,
    ],
  },
  {
    intent: 'design',
    weight: 1.15,
    patterns: [
      /\b(design|ui|ux|layout|wireframe|mockup|theme|style|palette|restyle|polish|animate|icon|logo|aesthetic|minimalist|dashboard|responsive)\b/i,
    ],
  },
  {
    intent: 'explain',
    weight: 1.15,
    patterns: [
      /\b(explain|what is|what does|how does|how do|why does|why is|walk me through|teach|break down|el[i]?5|understand|clarify|meaning of)\b/i,
    ],
  },
  {
    intent: 'compare',
    weight: 1.2,
    patterns: [
      /\b(compare|vs\.?|versus|difference between|which (?:one|is better)|trade-?offs?|pros and cons|should i (?:use|pick|choose))\b/i,
    ],
  },
  {
    intent: 'plan',
    weight: 1.15,
    patterns: [
      /\b(plan|roadmap|architecture|spec|blueprint|strategy|steps to|how should i|approach|break into steps|milestone|checklist)\b/i,
    ],
  },
  {
    intent: 'research',
    weight: 1.1,
    patterns: [
      /\b(research|find out|look up|search|best practices|latest|docs?|documentation|benchmark|sources?|citations?|investigate)\b/i,
    ],
  },
  {
    intent: 'automate',
    weight: 1.2,
    patterns: [
      /\b(automat|cron|schedule|pipeline|workflow|ci\/?cd|github action|webhook|script this|batch|auto-?deploy|sync)\b/i,
    ],
  },
  {
    intent: 'write',
    weight: 1.1,
    patterns: [
      /\b(draft|rewrite|reword|rephrase|summarize|summary|readme|blog|email|essay|doc|documentation|copy|tweet|post|script|story|caption|pitch|proposal)\b/i,
    ],
  },
];

const TECH_TERMS = [
  'TypeScript', 'JavaScript', 'Python', 'Rust', 'Go', 'Java', 'C#', 'C++', 'Luau', 'SQL', 'HTML', 'CSS',
  'React', 'Next.js', 'Vue', 'Svelte', 'Vite', 'Tauri', 'Electron', 'Wails', 'Node.js', 'Express', 'FastAPI',
  'Tailwind', 'PostgreSQL', 'SQLite', 'Redis', 'MongoDB', 'Docker', 'Kubernetes', 'GitHub', 'GitHub Actions',
  'MCP', 'Claude Code', 'Claude Desktop', 'Claude', 'Antigravity', 'Gemini', 'OpenAI', 'Anthropic',
  'Chrome Extension', 'Manifest V3', 'ProseMirror', 'REST', 'GraphQL', 'WebSocket', 'OAuth', 'JWT',
  'Blender', 'Roblox', 'Blockbench', 'Minecraft', 'Paper', 'Fabric', 'Gradle', 'Maven', 'Linux', 'Windows', 'macOS',
];

const FILLER_PREFIXES: Array<[RegExp, string]> = [
  [/^(?:hey|hi|hello|yo|ok|okay|so|well|um+|uh+|ah+|listen|alright)(?:\s+there)?\b[\s,!.]*/i, 'greeting/interjection'],
  [/^(?:sorry (?:to bother(?: you)?|for the (?:mess|bad prompt|long message|rambling)))\b[\s,!.]*/i, 'apology filler'],
  [/^(?:i was wondering if you could|can|could|would|will) (?:you )?(?:please |maybe |possibly |just |kindly )?(?:help me (?:to )?)?/i, 'polite request wrapper'],
  [/^(?:i want you to|i need you to|i'?d like you to|i am trying to|i'?m trying to|please)\s+/i, 'lead-in phrasing'],
  [/^(?:basically|actually|honestly|literally|just)\s+/i, 'hedge word'],
];

const FILLER_INLINE: Array<[RegExp, string]> = [
  [/\b(?:um+|uh+|er+)\b[,\s]*/gi, 'spoken filler'],
  [/\bsorry (?:to bother(?: you)?|for the (?:mess|bad prompt|long message|rambling))\b[,\s]*/gi, 'apology filler'],
  [/\b(?:kind of|kinda|sort of|sorta|pretty much|you know|i mean|to be honest|tbh|if that makes sense|or something like that|or whatever|stuff like that|things like that|etc\.?)\b/gi, 'vague hedge'],
  [/\b(?:idk|i don'?t know|not really sure|maybe|probably|possibly|perhaps)\b/gi, 'uncertainty hedge'],
  [/\b(?:and\s+)?(?:thank(?:s| you)(?: so much| a lot| in advance)?(?:\s+in advance)?|appreciate it|pls|plz|please)\b[.,!]*/gi, 'courtesy padding'],
  [/\b(?:really|very|super|totally|definitely|actually|basically|literally|just)\s+(?=[a-z])/gi, 'intensifier filler'],
  [/\baswell\b/gi, 'filler typo (as well)'],
];

const CONSTRAINT_PATTERNS: RegExp[] = [
  /\b(?:don'?t|do not|never|avoid|without|must not|shouldn'?t|no\s+(?:mocks?|stubs?|fake|placeholders?|external|deps?|dependencies|breaking|changes?|rewrites?))[^.!?\n;,]{2,110}/gi,
  /\b(?:must|need(?:s)? to|has to|make sure|ensure|keep|preserve|only|strictly|always|require(?:s|d)?|limit(?:ed)? to|under\s+\d+|at most\s+\d+|at least\s+\d+)[^.!?\n;,]{2,110}/gi,
];

function uniqueStrings(items: string[], max = 14): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const item = raw.trim().replace(/^[`"'(\[]+|[`"')\].,;:]+$/g, '');
    if (!item || item.length < 2) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

export function extractAnchors(raw: string): ExtractedAnchors {
  const codeBlocks = (raw.match(/```[\s\S]*?```/g) ?? []).slice(0, 8);
  const withoutCode = raw.replace(/```[\s\S]*?```/g, ' ');

  const urls = uniqueStrings(withoutCode.match(/https?:\/\/[^\s)>"']+/g) ?? [], 10);

  const fileMatches: string[] = [];
  const pathRegex = /(?:[A-Za-z]:\\[\w .\\/-]+|(?:~|\.{1,2})?\/[\w.-]+(?:\/[\w.-]+)*|\b[\w-]+(?:\/[\w-]+)+\.[A-Za-z0-9]{1,8}\b|\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|cpp|c|h|luau|lua|json|jsonc|yaml|yml|toml|md|html|css|scss|sql|sh|ps1|cmd|bat|svg|png|env|xml|gradle|lock)\b)/g;
  let m: RegExpExecArray | null;
  while ((m = pathRegex.exec(withoutCode)) !== null) {
    if (!/^https?:/i.test(m[0]) && !/^\d+\.\d+$/.test(m[0])) {
      fileMatches.push(m[0]);
    }
  }
  const filePaths = uniqueStrings(fileMatches, 14);

  const codeSymbols: string[] = [];
  const backtickMatches = withoutCode.matchAll(/`([^`\n]{1,64})`/g);
  for (const bm of backtickMatches) codeSymbols.push(bm[1]);
  const flagMatches = withoutCode.match(/(?:^|\s)--[a-z][a-z0-9-]*/g) ?? [];
  for (const f of flagMatches) codeSymbols.push(f.trim());
  const identMatches = withoutCode.match(/\b[a-z][a-zA-Z0-9]*_[a-zA-Z0-9_]+\b|\b[a-z]+[A-Z][a-zA-Z0-9]+\b|\b\/[a-z][a-z0-9-]+\b/g) ?? [];
  for (const id of identMatches) {
    if (!filePaths.some((fp) => fp.includes(id))) codeSymbols.push(id);
  }

  const versions = uniqueStrings(withoutCode.match(/\bv?\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.-]+)?\b/g) ?? [], 10);

  const technologies = uniqueStrings(
    TECH_TERMS.filter((term) => {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const termRe = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'ig');
      let tm: RegExpExecArray | null;
      while ((tm = termRe.exec(withoutCode)) !== null) {
        const prefix = withoutCode.slice(Math.max(0, tm.index - 42), tm.index);
        if (/\b(?:no|not|without|don'?t|never|avoid|skip|drop|remove)\b[^.!?\n;,]{0,28}$/i.test(prefix)) {
          continue;
        }
        return true;
      }
      return false;
    }),
    12,
  );

  const rawConstraints: string[] = [];
  for (const pat of CONSTRAINT_PATTERNS) {
    const matches = withoutCode.match(pat) ?? [];
    for (const c of matches) {
      const cleaned = c.trim().replace(/\s+/g, ' ');
      if (cleaned.length >= 10 && !/^(?:make sure|ensure)\s+it\s+(?:actually\s+)?works$/i.test(cleaned)) {
        rawConstraints.push(cleaned);
      }
    }
  }
  const constraints = uniqueStrings(rawConstraints, 10);

  const questions = uniqueStrings(
    withoutCode
      .split(/(?<=[?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.endsWith('?') && s.length > 6),
    6,
  );

  const numbersAndLimits = uniqueStrings(
    withoutCode.match(/\b\d+\s*(?:ms|s|sec|seconds?|min|minutes?|hours?|px|%|kb|mb|gb|tokens?|chars?|words?|lines?|items?|files?|retries?|turns?)\b/gi) ?? [],
    10,
  );

  return {
    filePaths,
    urls,
    codeSymbols: uniqueStrings(codeSymbols, 14),
    versions,
    technologies,
    constraints,
    questions,
    codeBlocks,
    numbersAndLimits,
  };
}

/**
 * Detects mid-prompt self-corrections like "actually wait no, do Y instead" so
 * the final directive is highlighted cleanly while noting what was superseded.
 */
function resolvePivots(text: string): { text: string; pivotsResolved: string[] } {
  const pivotsResolved: string[] = [];
  const pivotRegex = /(?:^|[.!?,;\s])(?:actually,?\s+(?:wait|no|never ?mind|scratch that)|wait,?\s+no|never ?mind|scratch that|instead of that)[,:\s]+/i;
  if (pivotRegex.test(text)) {
    const parts = text.split(pivotRegex).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const discarded = parts[0].slice(0, 70).trim();
      pivotsResolved.push(`Resolved self-correction after "${discarded}${parts[0].length > 70 ? '…' : ''}"`);
    }
  }
  return { text, pivotsResolved };
}

export function cleanPromptText(raw: string): {
  cleaned: string;
  fillerRemoved: string[];
  duplicatesRemoved: number;
  pivotsResolved: string[];
  logPrune: ReturnType<typeof pruneNoisyLogs>['report'];
} {
  const fillerRemoved: string[] = [];
  const codePlaceholders: string[] = [];

  // First run lossless log/stack-frame pruning across the full raw text.
  const pruned = pruneNoisyLogs(raw.replace(/\r\n/g, '\n'));
  let text = pruned.text;

  // Preserve fenced code blocks (now pruned only for repetitive noise) verbatim.
  text = text.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(block);
    return `__REPROMPT_CODE_${idx}__`;
  });

  text = text.trim();

  // Strip stacked conversational openers.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const [pat, label] of FILLER_PREFIXES) {
      const match = text.match(pat);
      if (match && match[0].length < text.length - 4) {
        fillerRemoved.push(`${label}: "${match[0].trim()}"`);
        text = text.slice(match[0].length).trim();
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Strip inline noise carefully (preserves technical meaning & negations!).
  for (const [pat, label] of FILLER_INLINE) {
    text = text.replace(pat, (matched) => {
      const cleanedMatch = matched.trim();
      if (cleanedMatch && !fillerRemoved.some((f) => f.includes(`"${cleanedMatch}"`))) {
        fillerRemoved.push(`${label}: "${cleanedMatch}"`);
      }
      return ' ';
    });
  }

  const pivotResult = resolvePivots(text);
  text = pivotResult.text;

  // Normalize stray conjunction/punctuation left after courtesy padding removal.
  text = text
    .replace(/\s+\b(?:and|so)\s*([.!?]|$)/gi, '$1')
    .replace(/\.{3}/g, '__REPROMPT_ELLIPSIS__')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,.;:])\s*([,.;:])+/g, '$1')
    .replace(/^[,;:\s-]+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/__REPROMPT_ELLIPSIS__/g, '...')
    .trim();

  // Deduplicate near-identical clauses.
  const segments = splitIntoClauses(text);
  const seenKeys = new Set<string>();
  const deduped: string[] = [];
  let duplicatesRemoved = 0;

  for (const seg of segments) {
    const normKey = seg
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\b(the|a|an|is|are|to|of|and|it|this|that)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (normKey.length > 10 && seenKeys.has(normKey)) {
      duplicatesRemoved++;
      continue;
    }
    if (normKey.length > 10) seenKeys.add(normKey);
    deduped.push(seg);
  }

  // Preserve newlines between log/code lines instead of flattening multi-line logs into one blob.
  const hasMultiLineLog = deduped.some((d) => /^(__REPROMPT_CODE_|at\s+|ERROR|WARN|Traceback|File ")/i.test(d)) || deduped.length >= 6;
  let rebuilt = deduped.join(hasMultiLineLog ? '\n' : ' ').trim();
  if (rebuilt.length > 0 && /^[a-z]/.test(rebuilt)) {
    rebuilt = rebuilt[0].toUpperCase() + rebuilt.slice(1);
  }

  rebuilt = rebuilt.replace(/__REPROMPT_CODE_(\d+)__/g, (_, i) => codePlaceholders[Number(i)] ?? '');

  return {
    cleaned: rebuilt || pruned.text.trim() || raw.trim(),
    fillerRemoved: fillerRemoved.slice(0, 12),
    duplicatesRemoved,
    pivotsResolved: pivotResult.pivotsResolved,
    logPrune: pruned.report,
  };
}

export function splitIntoClauses(text: string): string[] {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const clauses: string[] = [];
  for (const line of lines) {
    if (
      line.startsWith('__REPROMPT_CODE_') ||
      /^#{1,6}\s/.test(line) ||
      /^[-*+]\s|^\d+\.\s/.test(line) ||
      /^(?:at\s+\S+|WARN|ERROR|INFO|DEBUG|TRACE|Traceback|File "|\.\.\. \[)/i.test(line)
    ) {
      clauses.push(line.replace(/^[-*+]\s+|^\d+\.\s+/, '').trim());
      continue;
    }
    const parts = line
      .split(/(?<=[.!?])\s+(?=[A-Z0-9`"'_-])|\s+(?:and also|also I want|also make sure|oh and|by the way|btw|plus I want)\s+/i)
      .map((p) => p.trim())
      .filter((p) => p.length > 1);
    clauses.push(...parts);
  }

  return clauses.map((c) => c.replace(/^[,;]\s*/, '').trim()).filter(Boolean);
}

export function detectIntent(text: string): {
  intent: PromptIntent;
  secondaryIntents: PromptIntent[];
  confidence: number;
} {
  const scoreMap = new Map<PromptIntent, number>();

  for (const entry of INTENT_SIGNALS) {
    let score = 0;
    for (const pat of entry.patterns) {
      const globalPat = new RegExp(pat.source, pat.flags.includes('g') ? pat.flags : `${pat.flags}g`);
      const matches = text.match(globalPat);
      if (matches) {
        score += Math.min(matches.length, 3) * entry.weight;
        const firstIdx = text.search(pat);
        if (firstIdx >= 0 && firstIdx < Math.max(80, text.length * 0.25)) {
          score += 0.65;
        }
      }
    }
    if (score > 0) scoreMap.set(entry.intent, score);
  }

  if (scoreMap.size === 0) {
    return { intent: 'general', secondaryIntents: [], confidence: 0.4 };
  }

  const ranked = [...scoreMap.entries()].sort((a, b) => b[1] - a[1]);
  const [topIntent, topScore] = ranked[0];
  const totalScore = ranked.reduce((acc, [, s]) => acc + s, 0);
  const confidence = Math.min(0.96, Math.max(0.45, Math.round(((topScore / totalScore) * 0.6 + Math.min(1, topScore / 3) * 0.4) * 100) / 100));
  const secondaryIntents = ranked
    .slice(1, 3)
    .filter(([, s]) => s >= topScore * 0.5)
    .map(([intent]) => intent);

  return { intent: topIntent, secondaryIntents, confidence };
}

function extractCoreGoal(cleaned: string, clauses: string[]): string {
  const nonCode = clauses.filter(
    (c) => !c.startsWith('```') && !/^#{1,6}\s/.test(c) && !/^(?:at\s+\S+|\.\.\. \[)/i.test(c),
  );
  const first = nonCode[0] ?? cleaned.split('\n')[0] ?? cleaned;
  let goal = first.replace(/\s+/g, ' ').replace(/[.]+$/, '').trim();
  // Keep single-sentence requirements intact (never silently drop trailing clauses past 220 chars).
  if (goal.length > 0 && /^[a-z]/.test(goal)) {
    goal = goal[0].toUpperCase() + goal.slice(1);
  }
  return goal;
}

export function detectGaps(
  raw: string,
  intent: PromptIntent,
  anchors: ExtractedAnchors,
  isAlreadyStructured: boolean,
): PromptGap[] {
  const gaps: PromptGap[] = [];
  const lower = raw.toLowerCase();
  const wordCount = raw.trim().split(/\s+/).filter(Boolean).length;
  const hasVagueRef = /\b(it|this|that|they|them|stuff|thing|something|somehow|kinda|weird|broken)\b/i.test(raw)
    && anchors.filePaths.length === 0
    && anchors.codeSymbols.length === 0
    && wordCount < 30;

  if (hasVagueRef) {
    gaps.push({
      id: 'vague-target',
      label: 'Target unclear',
      question: 'Which exact file, component, command, or item does this refer to?',
      severity: 'high',
    });
  }

  if (['debug', 'refactor', 'review', 'optimize'].includes(intent) && anchors.filePaths.length === 0 && anchors.codeSymbols.length === 0) {
    gaps.push({
      id: 'missing-scope',
      label: 'No file/symbol scope',
      question: 'Which file paths, functions, or modules should be inspected or kept untouched?',
      severity: 'high',
    });
  }

  if (
    intent === 'debug' &&
    !/\b(error|exception|stack|log|repro|steps?|expected|actual|when\s+\w+|after\s+\w+|null\s+check|line\s+\d+|:\d+:\d+|crash|typeerror|syntaxerror|referenceerror|timeout|logged\s+out)\b/i.test(
      lower,
    )
  ) {
    gaps.push({
      id: 'missing-repro',
      label: 'No repro/error detail',
      question: 'What exact error message, repro step, or expected vs. actual behavior occurs?',
      severity: 'high',
    });
  }

  if (['build', 'design', 'automate'].includes(intent) && anchors.technologies.length === 0 && anchors.filePaths.length === 0) {
    gaps.push({
      id: 'missing-stack',
      label: 'Unspecified stack/platform',
      question: 'What language, framework, runtime, or target platform should this use?',
      severity: 'medium',
    });
  }

  if (anchors.constraints.length === 0 && !['explain', 'compare'].includes(intent)) {
    gaps.push({
      id: 'missing-constraints',
      label: 'No constraints stated',
      question: 'Are there dependencies, files, APIs, or behaviors that must not change?',
      severity: 'medium',
    });
  }

  if (!/\b(verify|test|check|build|lint|format|output|return|respond|summary|diff|table|json|markdown|bullet|list)\b/i.test(lower)) {
    gaps.push({
      id: 'missing-verification',
      label: 'No output/verification bar',
      question: 'What output format or verification check counts as done?',
      severity: 'medium',
    });
  }

  if (!isAlreadyStructured && wordCount >= 50) {
    gaps.push({
      id: 'unstructured',
      label: 'Unstructured wall of text',
      question: 'Organize goal, context, constraints, and done-criteria so nothing gets missed?',
      severity: 'low',
    });
  }

  return gaps;
}

export function scorePrompt(
  raw: string,
  cleaned: string,
  anchors: ExtractedAnchors,
  fillerCount: number,
  duplicatesRemoved: number,
  gaps: PromptGap[],
  isAlreadyStructured: boolean,
  logTokensSaved = 0,
): RubricScores {
  const words = raw.trim().split(/\s+/).filter(Boolean).length;
  const cleanedWords = cleaned.trim().split(/\s+/).filter(Boolean).length;

  let focus = 78;
  focus -= Math.min(34, fillerCount * 6 + duplicatesRemoved * 8);
  if (gaps.some((g) => g.id === 'vague-target')) focus -= 16;
  if (words > 0 && words <= 18 && anchors.filePaths.length === 0 && anchors.codeSymbols.length === 0) focus -= 6;
  if (isAlreadyStructured) focus += 10;
  focus = clamp(focus, 15, 98);

  const anchorSignal =
    anchors.filePaths.length * 10 +
    anchors.codeSymbols.length * 7 +
    anchors.technologies.length * 6 +
    anchors.versions.length * 7 +
    anchors.urls.length * 8 +
    anchors.numbersAndLimits.length * 6 +
    anchors.codeBlocks.length * 14;
  let specificity = 34 + Math.min(58, anchorSignal);
  if (words >= 20 && anchorSignal === 0) specificity -= 8;
  specificity = clamp(specificity, 15, 98);

  let structure = isAlreadyStructured ? 86 : 46;
  const hasBullets = /^\s*(?:[-*+]|\d+\.)\s+/m.test(raw);
  const hasHeadings = /^#{1,4}\s+\S/m.test(raw) || /^[A-Z][A-Za-z &]+:\s*$/m.test(raw);
  const hasSections = /\b(objective|goal|context|requirements?|constraints?|output|verify|done when|preserve)\s*:/i.test(raw);
  if (hasBullets) structure += 8;
  if (hasHeadings) structure += 8;
  if (hasSections) structure += 10;
  if (!isAlreadyStructured && words > 55) structure -= 14;
  if (raw.split('\n').length === 1 && words > 40) structure -= 10;
  structure = clamp(structure, 15, 98);

  let constraints = 32 + Math.min(44, anchors.constraints.length * 16);
  if (/\b(verify|test|lint|build|typecheck|assert|pass)\b/i.test(raw)) constraints += 14;
  if (/\b(output|format|json|table|diff|concise|brief|targeted|root cause|step[- ]by[- ]step)\b/i.test(raw)) constraints += 8;
  constraints = clamp(constraints, 15, 98);

  const density = words > 0 ? cleanedWords / words : 1;
  let efficiency = Math.round(54 + density * 36);
  efficiency -= Math.min(28, fillerCount * 4 + duplicatesRemoved * 9);
  if (logTokensSaved > 60) efficiency -= Math.min(25, Math.round(logTokensSaved / 30));
  if (words > 260 && !isAlreadyStructured) efficiency -= 12;
  efficiency = clamp(efficiency, 15, 98);

  const overall = Math.round(
    focus * 0.25 + specificity * 0.22 + structure * 0.2 + constraints * 0.18 + efficiency * 0.15,
  );

  return { overall, focus, specificity, structure, constraints, efficiency };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function analyzePrompt(rawInput: string): PromptAnalysis {
  const raw = rawInput.replace(/\r\n/g, '\n').trim();
  const tokens = measureText(raw);
  const anchors = extractAnchors(raw);
  const { cleaned, fillerRemoved, duplicatesRemoved, pivotsResolved, logPrune } = cleanPromptText(raw);
  const clauses = splitIntoClauses(cleaned);
  const { intent, secondaryIntents, confidence } = detectIntent(cleaned);
  const isAlreadyStructured =
    (/^#{1,4}\s+\S/m.test(raw) || /^[A-Z][A-Za-z &/]+:\s*(?:\n|\S)/m.test(raw)) &&
    (/^\s*(?:[-*+]|\d+\.)\s+/m.test(raw) || (raw.match(/^#{1,4}\s+\S/gm) ?? []).length >= 2);
  const hasVagueReferences = /\b(it|this|that|they|them|stuff|thing|something|somehow|idk)\b/i.test(raw);
  const gaps = detectGaps(raw, intent, anchors, isAlreadyStructured);
  const coreGoal = extractCoreGoal(cleaned, clauses);

  const complexity: PromptAnalysis['complexity'] =
    tokens.estimatedTokens >= 120 || clauses.length >= 5 || anchors.codeBlocks.length >= 1
      ? 'complex'
      : tokens.estimatedTokens >= 40 || clauses.length >= 3 || anchors.constraints.length >= 2
        ? 'moderate'
        : 'simple';

  const scores = scorePrompt(
    raw,
    cleaned,
    anchors,
    fillerRemoved.length,
    duplicatesRemoved,
    gaps,
    isAlreadyStructured,
    logPrune.estimatedTokensSaved,
  );

  return {
    raw,
    cleaned,
    coreGoal,
    intent,
    secondaryIntents,
    intentConfidence: confidence,
    complexity,
    clauses,
    fillerRemoved,
    duplicatesRemoved,
    pivotsResolved,
    logPrune,
    anchors,
    gaps,
    tokens,
    scores,
    isAlreadyStructured,
    hasVagueReferences,
  };
}
