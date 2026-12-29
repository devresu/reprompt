#!/usr/bin/env node

// src/cli.ts
import fs3 from "node:fs";

// src/core/tokenizer.ts
function estimateTokens(text) {
  if (!text) return 0;
  let tokens = 0;
  const fenceRegex = /```[\s\S]*?```/g;
  let lastIndex = 0;
  let match;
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
function estimateSegmentTokens(segment, isCode) {
  const trimmed = segment.trim();
  if (!trimmed) return 0;
  if (isCode) {
    const pieces = trimmed.match(/[A-Za-z_][A-Za-z0-9_]*|\d+|[^\sA-Za-z0-9_]/g) ?? [];
    let count = 0;
    for (const piece of pieces) {
      if (piece.length <= 4) {
        count += 0.9;
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(piece)) {
        const parts = piece.split(/(?=[A-Z])|_/).filter(Boolean);
        count += Math.max(1, parts.length * 0.95 + Math.max(0, piece.length - 10) / 8);
      } else if (/^\d+$/.test(piece)) {
        count += Math.ceil(piece.length / 3);
      } else {
        count += 1;
      }
    }
    const newlines2 = (trimmed.match(/\n/g) ?? []).length;
    return Math.max(count, trimmed.length / 3.8) * 0.65 + trimmed.length / 3.3 * 0.35 + newlines2 * 0.15;
  }
  const chunks = trimmed.match(/https?:\/\/\S+|[\w./\\-]+|[^\s\w]|[\u0080-\uffff]+/g) ?? [];
  let total = 0;
  for (const chunk of chunks) {
    if (chunk.startsWith("http://") || chunk.startsWith("https://")) {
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
function measureText(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) {
    return { chars: 0, words: 0, lines: 0, estimatedTokens: 0 };
  }
  return {
    chars: normalized.length,
    words: trimmed.split(/\s+/).filter(Boolean).length,
    lines: normalized.split("\n").length,
    estimatedTokens: estimateTokens(trimmed)
  };
}
function computeTokenDelta(before, after) {
  const delta = after.estimatedTokens - before.estimatedTokens;
  if (before.estimatedTokens === 0) {
    return { delta, percent: 0 };
  }
  const percent = Math.round(delta / before.estimatedTokens * 100);
  return { delta, percent };
}

// src/core/qlock.ts
function pruneNoisyLogs(input) {
  const report = {
    applied: false,
    ansiStripped: 0,
    timestampsStripped: 0,
    duplicateLinesCollapsed: 0,
    stackFramesPruned: 0,
    estimatedTokensSaved: 0
  };
  if (!input || input.length < 180) {
    return { text: input, report };
  }
  let text = input;
  const ansiRegex = /\u001b\[[0-9;]*[A-Za-z]/g;
  const ansiMatches = text.match(ansiRegex);
  if (ansiMatches && ansiMatches.length > 0) {
    report.ansiStripped = ansiMatches.length;
    text = text.replace(ansiRegex, "");
  }
  const lines = text.split("\n");
  if (lines.length < 6) {
    const saved = report.ansiStripped > 0 ? Math.max(1, estimateTokens(input) - estimateTokens(text)) : 0;
    report.applied = report.ansiStripped > 0;
    report.estimatedTokensSaved = saved;
    return { text, report };
  }
  const tsPattern = /^(?:\[\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\]|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?|\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\])\s+/;
  const tsCount = lines.filter((l) => tsPattern.test(l)).length;
  let processedLines = lines;
  if (tsCount >= 6) {
    processedLines = lines.map((l) => {
      if (tsPattern.test(l)) {
        report.timestampsStripped++;
        return l.replace(tsPattern, "");
      }
      return l;
    });
  }
  const isRuntimeFrame = (line) => /^\s*at\s+(?:async\s+)?.*(?:node_modules[\\/]|node:internal\/|webpack:|site-packages[\\/]|\/usr\/lib\/python|<anonymous>|java\.(?:base|lang|util)\.|sun\.reflect\.|jdk\.internal\.)/i.test(
    line
  );
  const isAnyStackFrame = (line) => /^\s*at\s+\S+/.test(line);
  const out = [];
  let i = 0;
  let keptFramesInTrace = 0;
  while (i < processedLines.length) {
    const line = processedLines[i];
    const trimmed = line.trim();
    if (!isAnyStackFrame(line)) {
      keptFramesInTrace = 0;
    }
    if (trimmed.length >= 8) {
      let run = 1;
      while (i + run < processedLines.length && processedLines[i + run].trim() === trimmed) {
        run++;
      }
      if (run >= 2) {
        out.push(`${line} [\xD7${run}]`);
        report.duplicateLinesCollapsed += run - 1;
        i += run;
        continue;
      }
    }
    if (isRuntimeFrame(line)) {
      let frameRun = 0;
      while (i + frameRun < processedLines.length && isRuntimeFrame(processedLines[i + frameRun])) {
        frameRun++;
      }
      if (frameRun >= 3) {
        out.push(processedLines[i]);
        out.push(`    ... [${frameRun - 1} internal/vendor stack frames omitted]`);
        report.stackFramesPruned += frameRun - 1;
        i += frameRun;
        continue;
      }
    } else if (isAnyStackFrame(line)) {
      keptFramesInTrace++;
      if (keptFramesInTrace > 10) {
        let extra = 0;
        while (i + extra < processedLines.length && isAnyStackFrame(processedLines[i + extra])) {
          extra++;
        }
        if (extra >= 4) {
          out.push(`    ... [${extra - 1} deeper repeated frames omitted]`);
          out.push(processedLines[i + extra - 1]);
          report.stackFramesPruned += extra - 1;
          i += extra;
          continue;
        }
      }
    }
    out.push(line);
    i++;
  }
  const freq = /* @__PURE__ */ new Map();
  for (const l of out) {
    const t = l.trim();
    if (t.length >= 24 && /^(?:WARN|ERROR|INFO|DEBUG|TRACE|log|stderr|stdout|\[)/i.test(t) && !/\[×\d+\]$/.test(t)) {
      freq.set(t, (freq.get(t) ?? 0) + 1);
    }
  }
  const seen = /* @__PURE__ */ new Map();
  const finalLines = [];
  for (const l of out) {
    const t = l.trim();
    const total = freq.get(t) ?? 0;
    if (total >= 3) {
      const count = (seen.get(t) ?? 0) + 1;
      seen.set(t, count);
      if (count === 1) {
        finalLines.push(`${l} [repeated ${total}\xD7 total]`);
      } else {
        report.duplicateLinesCollapsed++;
      }
      continue;
    }
    finalLines.push(l);
  }
  const prunedText = finalLines.join("\n").replace(/\n{3,}/g, "\n\n");
  const changed = report.ansiStripped > 0 || report.timestampsStripped > 0 || report.duplicateLinesCollapsed > 0 || report.stackFramesPruned > 0;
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
function enforceQualityLock(output, anchors, options = {}) {
  const autoRestore = options.autoRestore ?? true;
  const sacredItems = [];
  const seen = /* @__PURE__ */ new Set();
  const pushUnique = (label, value, kind = "inline") => {
    const clean = value.trim();
    if (!clean || clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    sacredItems.push({ label, value: clean, kind });
  };
  for (const p of anchors.filePaths) pushUnique("path", p);
  for (const u of anchors.urls) pushUnique("url", u);
  for (const s of anchors.codeSymbols) pushUnique("symbol", s);
  for (const v of anchors.versions) pushUnique("version", v);
  for (const n of anchors.numbersAndLimits) pushUnique("limit", n);
  for (const c of anchors.constraints) {
    if (/\b(?:don'?t|do not|never|without|no\s+(?:mocks?|stubs?|fake|placeholders?|breaking)|only|strictly|must|keep|preserve)\b/i.test(c) && c.length <= 72) {
      pushUnique("constraint", c);
    }
  }
  for (const block of anchors.codeBlocks) {
    const firstContent = block.replace(/^```[^\n]*\n?/, "").replace(/```\s*$/, "").split("\n").map((l) => l.trim()).find((l) => l.length >= 6);
    if (firstContent) pushUnique("snippet", firstContent.slice(0, 64), "code");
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
        coveragePercent: 100
      }
    };
  }
  let current = output;
  const restored = [];
  const missing = [];
  const normalize2 = (s) => s.toLowerCase().replace(/\s+/g, " ");
  const isPresent = (haystack, item) => {
    const nh = normalize2(haystack);
    const nv = normalize2(item.value);
    if (nh.includes(nv)) return true;
    if (item.kind === "inline") {
      const stripped = nv.replace(/[^a-z0-9./_-]+/g, " ").trim();
      if (stripped.length >= 8 && nh.replace(/[^a-z0-9./_-]+/g, " ").includes(stripped)) return true;
    }
    return false;
  };
  for (const item of sacredItems) {
    if (!isPresent(current, item)) {
      if (autoRestore) {
        if (item.kind === "code") {
          const matchingBlock = anchors.codeBlocks.find((b) => b.includes(item.value));
          if (matchingBlock) {
            current = `${current.trim()}

${matchingBlock}`;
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
    current = `${current.trim()}
Preserve: ${inlineRestored.join("; ")}.`;
  }
  const finalMissing = sacredItems.filter((item) => !isPresent(current, item)).map((item) => item.value);
  const preservedCount = sacredItems.length - finalMissing.length;
  const coveragePercent = Math.round(preservedCount / sacredItems.length * 100);
  return {
    text: current,
    report: {
      passed: finalMissing.length === 0,
      totalAnchors: sacredItems.length,
      preservedAnchors: preservedCount,
      restoredAnchors: restored,
      missingAnchors: finalMissing,
      coveragePercent
    }
  };
}

// src/core/analyzer.ts
var INTENT_SIGNALS = [
  {
    intent: "debug",
    weight: 1.35,
    patterns: [
      /\b(fix|debug|broken|bug|error|exception|crash|crashing|fails?|failing|failure|stuck|glitch|hangs?|timeout|not working|doesn'?t work|isn'?t working|won'?t work|issue|wrong|logged out|blank screen|undefined|null pointer|traceback|stack trace|typeerror|syntaxerror|referenceerror|404|500|segfault)\b/i
    ]
  },
  {
    intent: "build",
    weight: 1.25,
    patterns: [
      /\b(build|create|make|implement|develop|scaffold|generate|add|ship|code|write a (?:plugin|skill|script|app|tool|server|extension|api|bot|mod|feature|component|page|hook|function|class)|new feature)\b/i
    ]
  },
  {
    intent: "refactor",
    weight: 1.25,
    patterns: [
      /\b(refactor|clean up|cleanup|restructure|reorganize|simplify|decouple|extract|modularize|rename|migrate|upgrade|modernize|tidy|split up)\b/i
    ]
  },
  {
    intent: "optimize",
    weight: 1.25,
    patterns: [
      /\b(optimi[sz]e|speed up|faster|slow|latency|performance|memory|bundle size|token|usage|save usage|reduce cost|cheaper|efficient|slim down|trim|compress|bloat|quota|rate limit)\b/i
    ]
  },
  {
    intent: "review",
    weight: 1.25,
    patterns: [
      /\b(review|audit|check|inspect|critique|security|vulnerab|lint|sanity check|look over|find bugs?|code review|pr review|assess|evaluate)\b/i
    ]
  },
  {
    intent: "design",
    weight: 1.15,
    patterns: [
      /\b(design|ui|ux|layout|wireframe|mockup|theme|style|palette|restyle|polish|animate|icon|logo|aesthetic|minimalist|dashboard|responsive)\b/i
    ]
  },
  {
    intent: "explain",
    weight: 1.15,
    patterns: [
      /\b(explain|what is|what does|how does|how do|why does|why is|walk me through|teach|break down|el[i]?5|understand|clarify|meaning of)\b/i
    ]
  },
  {
    intent: "compare",
    weight: 1.2,
    patterns: [
      /\b(compare|vs\.?|versus|difference between|which (?:one|is better)|trade-?offs?|pros and cons|should i (?:use|pick|choose))\b/i
    ]
  },
  {
    intent: "plan",
    weight: 1.15,
    patterns: [
      /\b(plan|roadmap|architecture|spec|blueprint|strategy|steps to|how should i|approach|break into steps|milestone|checklist)\b/i
    ]
  },
  {
    intent: "research",
    weight: 1.1,
    patterns: [
      /\b(research|find out|look up|search|best practices|latest|docs?|documentation|benchmark|sources?|citations?|investigate)\b/i
    ]
  },
  {
    intent: "automate",
    weight: 1.2,
    patterns: [
      /\b(automat|cron|schedule|pipeline|workflow|ci\/?cd|github action|webhook|script this|batch|auto-?deploy|sync)\b/i
    ]
  },
  {
    intent: "write",
    weight: 1.1,
    patterns: [
      /\b(draft|rewrite|reword|rephrase|summarize|summary|readme|blog|email|essay|doc|documentation|copy|tweet|post|script|story|caption|pitch|proposal)\b/i
    ]
  }
];
var TECH_TERMS = [
  "TypeScript",
  "JavaScript",
  "Python",
  "Rust",
  "Go",
  "Java",
  "C#",
  "C++",
  "Luau",
  "SQL",
  "HTML",
  "CSS",
  "React",
  "Next.js",
  "Vue",
  "Svelte",
  "Vite",
  "Tauri",
  "Electron",
  "Wails",
  "Node.js",
  "Express",
  "FastAPI",
  "Tailwind",
  "PostgreSQL",
  "SQLite",
  "Redis",
  "MongoDB",
  "Docker",
  "Kubernetes",
  "GitHub",
  "GitHub Actions",
  "MCP",
  "Claude Code",
  "Claude Desktop",
  "Claude",
  "Antigravity",
  "Gemini",
  "OpenAI",
  "Anthropic",
  "Chrome Extension",
  "Manifest V3",
  "ProseMirror",
  "REST",
  "GraphQL",
  "WebSocket",
  "OAuth",
  "JWT",
  "Blender",
  "Roblox",
  "Blockbench",
  "Minecraft",
  "Paper",
  "Fabric",
  "Gradle",
  "Maven",
  "Linux",
  "Windows",
  "macOS"
];
var FILLER_PREFIXES = [
  [/^(?:hey|hi|hello|yo|ok|okay|so|well|um+|uh+|ah+|listen|alright)(?:\s+there)?\b[\s,!.]*/i, "greeting/interjection"],
  [/^(?:sorry (?:to bother(?: you)?|for the (?:mess|bad prompt|long message|rambling)))\b[\s,!.]*/i, "apology filler"],
  [/^(?:i was wondering if you could|can|could|would|will) (?:you )?(?:please |maybe |possibly |just |kindly )?(?:help me (?:to )?)?/i, "polite request wrapper"],
  [/^(?:i want you to|i need you to|i'?d like you to|i am trying to|i'?m trying to|please)\s+/i, "lead-in phrasing"],
  [/^(?:basically|actually|honestly|literally|just)\s+/i, "hedge word"]
];
var FILLER_INLINE = [
  [/\b(?:um+|uh+|er+)\b[,\s]*/gi, "spoken filler"],
  [/\bsorry (?:to bother(?: you)?|for the (?:mess|bad prompt|long message|rambling))\b[,\s]*/gi, "apology filler"],
  [/\b(?:kind of|kinda|sort of|sorta|pretty much|you know|i mean|to be honest|tbh|if that makes sense|or something like that|or whatever|stuff like that|things like that|etc\.?)\b/gi, "vague hedge"],
  [/\b(?:idk|i don'?t know|not really sure|maybe|probably|possibly|perhaps)\b/gi, "uncertainty hedge"],
  [/\b(?:and\s+)?(?:thank(?:s| you)(?: so much| a lot| in advance)?(?:\s+in advance)?|appreciate it|pls|plz|please)\b[.,!]*/gi, "courtesy padding"],
  [/\b(?:really|very|super|totally|definitely|actually|basically|literally|just)\s+(?=[a-z])/gi, "intensifier filler"],
  [/\baswell\b/gi, "filler typo (as well)"]
];
var CONSTRAINT_PATTERNS = [
  /\b(?:don'?t|do not|never|avoid|without|must not|shouldn'?t|no\s+(?:mocks?|stubs?|fake|placeholders?|external|deps?|dependencies|breaking|changes?|rewrites?))[^.!?\n;,]{2,110}/gi,
  /\b(?:must|need(?:s)? to|has to|make sure|ensure|keep|preserve|only|strictly|always|require(?:s|d)?|limit(?:ed)? to|under\s+\d+|at most\s+\d+|at least\s+\d+)[^.!?\n;,]{2,110}/gi
];
function uniqueStrings(items, max = 14) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const raw of items) {
    const item = raw.trim().replace(/^[`"'(\[]+|[`"')\].,;:]+$/g, "");
    if (!item || item.length < 2) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}
function extractAnchors(raw) {
  const codeBlocks = (raw.match(/```[\s\S]*?```/g) ?? []).slice(0, 8);
  const withoutCode = raw.replace(/```[\s\S]*?```/g, " ");
  const urls = uniqueStrings(withoutCode.match(/https?:\/\/[^\s)>"']+/g) ?? [], 10);
  const fileMatches = [];
  const pathRegex = /(?:[A-Za-z]:\\[\w .\\/-]+|(?:~|\.{1,2})?\/[\w.-]+(?:\/[\w.-]+)*|\b[\w-]+(?:\/[\w-]+)+\.[A-Za-z0-9]{1,8}\b|\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|cpp|c|h|luau|lua|json|jsonc|yaml|yml|toml|md|html|css|scss|sql|sh|ps1|cmd|bat|svg|png|env|xml|gradle|lock)\b)/g;
  let m;
  while ((m = pathRegex.exec(withoutCode)) !== null) {
    if (!/^https?:/i.test(m[0]) && !/^\d+\.\d+$/.test(m[0])) {
      fileMatches.push(m[0]);
    }
  }
  const filePaths = uniqueStrings(fileMatches, 14);
  const codeSymbols = [];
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
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const termRe = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "ig");
      let tm;
      while ((tm = termRe.exec(withoutCode)) !== null) {
        const prefix = withoutCode.slice(Math.max(0, tm.index - 42), tm.index);
        if (/\b(?:no|not|without|don'?t|never|avoid|skip|drop|remove)\b[^.!?\n;,]{0,28}$/i.test(prefix)) {
          continue;
        }
        return true;
      }
      return false;
    }),
    12
  );
  const rawConstraints = [];
  for (const pat of CONSTRAINT_PATTERNS) {
    const matches = withoutCode.match(pat) ?? [];
    for (const c of matches) {
      const cleaned = c.trim().replace(/\s+/g, " ");
      if (cleaned.length >= 10 && !/^(?:make sure|ensure)\s+it\s+(?:actually\s+)?works$/i.test(cleaned)) {
        rawConstraints.push(cleaned);
      }
    }
  }
  const constraints = uniqueStrings(rawConstraints, 10);
  const questions = uniqueStrings(
    withoutCode.split(/(?<=[?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.endsWith("?") && s.length > 6),
    6
  );
  const numbersAndLimits = uniqueStrings(
    withoutCode.match(/\b\d+\s*(?:ms|s|sec|seconds?|min|minutes?|hours?|px|%|kb|mb|gb|tokens?|chars?|words?|lines?|items?|files?|retries?|turns?)\b/gi) ?? [],
    10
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
    numbersAndLimits
  };
}
function resolvePivots(text) {
  const pivotsResolved = [];
  const pivotRegex = /(?:^|[.!?,;\s])(?:actually,?\s+(?:wait|no|never ?mind|scratch that)|wait,?\s+no|never ?mind|scratch that|instead of that)[,:\s]+/i;
  if (pivotRegex.test(text)) {
    const parts = text.split(pivotRegex).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const discarded = parts[0].slice(0, 70).trim();
      pivotsResolved.push(`Resolved self-correction after "${discarded}${parts[0].length > 70 ? "\u2026" : ""}"`);
    }
  }
  return { text, pivotsResolved };
}
function cleanPromptText(raw) {
  const fillerRemoved = [];
  const codePlaceholders = [];
  const pruned = pruneNoisyLogs(raw.replace(/\r\n/g, "\n"));
  let text = pruned.text;
  text = text.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(block);
    return `__REPROMPT_CODE_${idx}__`;
  });
  text = text.trim();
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
  for (const [pat, label] of FILLER_INLINE) {
    text = text.replace(pat, (matched) => {
      const cleanedMatch = matched.trim();
      if (cleanedMatch && !fillerRemoved.some((f) => f.includes(`"${cleanedMatch}"`))) {
        fillerRemoved.push(`${label}: "${cleanedMatch}"`);
      }
      return " ";
    });
  }
  const pivotResult = resolvePivots(text);
  text = pivotResult.text;
  text = text.replace(/\s+\b(?:and|so)\s*([.!?]|$)/gi, "$1").replace(/\.{3}/g, "__REPROMPT_ELLIPSIS__").replace(/[ \t]+/g, " ").replace(/\s+([,.;:!?])/g, "$1").replace(/([,.;:])\s*([,.;:])+/g, "$1").replace(/^[,;:\s-]+/, "").replace(/\n{3,}/g, "\n\n").replace(/__REPROMPT_ELLIPSIS__/g, "...").trim();
  const segments = splitIntoClauses(text);
  const seenKeys = /* @__PURE__ */ new Set();
  const deduped = [];
  let duplicatesRemoved = 0;
  for (const seg of segments) {
    const normKey = seg.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\b(the|a|an|is|are|to|of|and|it|this|that)\b/g, "").replace(/\s+/g, " ").trim();
    if (normKey.length > 10 && seenKeys.has(normKey)) {
      duplicatesRemoved++;
      continue;
    }
    if (normKey.length > 10) seenKeys.add(normKey);
    deduped.push(seg);
  }
  const hasMultiLineLog = deduped.some((d) => /^(__REPROMPT_CODE_|at\s+|ERROR|WARN|Traceback|File ")/i.test(d)) || deduped.length >= 6;
  let rebuilt = deduped.join(hasMultiLineLog ? "\n" : " ").trim();
  if (rebuilt.length > 0 && /^[a-z]/.test(rebuilt)) {
    rebuilt = rebuilt[0].toUpperCase() + rebuilt.slice(1);
  }
  rebuilt = rebuilt.replace(/__REPROMPT_CODE_(\d+)__/g, (_, i) => codePlaceholders[Number(i)] ?? "");
  return {
    cleaned: rebuilt || pruned.text.trim() || raw.trim(),
    fillerRemoved: fillerRemoved.slice(0, 12),
    duplicatesRemoved,
    pivotsResolved: pivotResult.pivotsResolved,
    logPrune: pruned.report
  };
}
function splitIntoClauses(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const clauses = [];
  for (const line of lines) {
    if (line.startsWith("__REPROMPT_CODE_") || /^#{1,6}\s/.test(line) || /^[-*+]\s|^\d+\.\s/.test(line) || /^(?:at\s+\S+|WARN|ERROR|INFO|DEBUG|TRACE|Traceback|File "|\.\.\. \[)/i.test(line)) {
      clauses.push(line.replace(/^[-*+]\s+|^\d+\.\s+/, "").trim());
      continue;
    }
    const parts = line.split(/(?<=[.!?])\s+(?=[A-Z0-9`"'_-])|\s+(?:and also|also I want|also make sure|oh and|by the way|btw|plus I want)\s+/i).map((p) => p.trim()).filter((p) => p.length > 1);
    clauses.push(...parts);
  }
  return clauses.map((c) => c.replace(/^[,;]\s*/, "").trim()).filter(Boolean);
}
function detectIntent(text) {
  const scoreMap = /* @__PURE__ */ new Map();
  for (const entry of INTENT_SIGNALS) {
    let score = 0;
    for (const pat of entry.patterns) {
      const globalPat = new RegExp(pat.source, pat.flags.includes("g") ? pat.flags : `${pat.flags}g`);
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
    return { intent: "general", secondaryIntents: [], confidence: 0.4 };
  }
  const ranked = [...scoreMap.entries()].sort((a, b) => b[1] - a[1]);
  const [topIntent, topScore] = ranked[0];
  const totalScore = ranked.reduce((acc, [, s]) => acc + s, 0);
  const confidence = Math.min(0.96, Math.max(0.45, Math.round((topScore / totalScore * 0.6 + Math.min(1, topScore / 3) * 0.4) * 100) / 100));
  const secondaryIntents = ranked.slice(1, 3).filter(([, s]) => s >= topScore * 0.5).map(([intent]) => intent);
  return { intent: topIntent, secondaryIntents, confidence };
}
function extractCoreGoal(cleaned, clauses) {
  const nonCode = clauses.filter(
    (c) => !c.startsWith("```") && !/^#{1,6}\s/.test(c) && !/^(?:at\s+\S+|\.\.\. \[)/i.test(c)
  );
  const first = nonCode[0] ?? cleaned.split("\n")[0] ?? cleaned;
  let goal = first.replace(/\s+/g, " ").replace(/[.]+$/, "").trim();
  if (goal.length > 0 && /^[a-z]/.test(goal)) {
    goal = goal[0].toUpperCase() + goal.slice(1);
  }
  return goal;
}
function detectGaps(raw, intent, anchors, isAlreadyStructured) {
  const gaps = [];
  const lower = raw.toLowerCase();
  const wordCount = raw.trim().split(/\s+/).filter(Boolean).length;
  const hasVagueRef = /\b(it|this|that|they|them|stuff|thing|something|somehow|kinda|weird|broken)\b/i.test(raw) && anchors.filePaths.length === 0 && anchors.codeSymbols.length === 0 && wordCount < 30;
  if (hasVagueRef) {
    gaps.push({
      id: "vague-target",
      label: "Target unclear",
      question: "Which exact file, component, command, or item does this refer to?",
      severity: "high"
    });
  }
  if (["debug", "refactor", "review", "optimize"].includes(intent) && anchors.filePaths.length === 0 && anchors.codeSymbols.length === 0) {
    gaps.push({
      id: "missing-scope",
      label: "No file/symbol scope",
      question: "Which file paths, functions, or modules should be inspected or kept untouched?",
      severity: "high"
    });
  }
  if (intent === "debug" && !/\b(error|exception|stack|log|repro|steps?|expected|actual|when\s+\w+|after\s+\w+|null\s+check|line\s+\d+|:\d+:\d+|crash|typeerror|syntaxerror|referenceerror|timeout|logged\s+out)\b/i.test(
    lower
  )) {
    gaps.push({
      id: "missing-repro",
      label: "No repro/error detail",
      question: "What exact error message, repro step, or expected vs. actual behavior occurs?",
      severity: "high"
    });
  }
  if (["build", "design", "automate"].includes(intent) && anchors.technologies.length === 0 && anchors.filePaths.length === 0) {
    gaps.push({
      id: "missing-stack",
      label: "Unspecified stack/platform",
      question: "What language, framework, runtime, or target platform should this use?",
      severity: "medium"
    });
  }
  if (anchors.constraints.length === 0 && !["explain", "compare"].includes(intent)) {
    gaps.push({
      id: "missing-constraints",
      label: "No constraints stated",
      question: "Are there dependencies, files, APIs, or behaviors that must not change?",
      severity: "medium"
    });
  }
  if (!/\b(verify|test|check|build|lint|format|output|return|respond|summary|diff|table|json|markdown|bullet|list)\b/i.test(lower)) {
    gaps.push({
      id: "missing-verification",
      label: "No output/verification bar",
      question: "What output format or verification check counts as done?",
      severity: "medium"
    });
  }
  if (!isAlreadyStructured && wordCount >= 50) {
    gaps.push({
      id: "unstructured",
      label: "Unstructured wall of text",
      question: "Organize goal, context, constraints, and done-criteria so nothing gets missed?",
      severity: "low"
    });
  }
  return gaps;
}
function scorePrompt(raw, cleaned, anchors, fillerCount, duplicatesRemoved, gaps, isAlreadyStructured, logTokensSaved = 0) {
  const words = raw.trim().split(/\s+/).filter(Boolean).length;
  const cleanedWords = cleaned.trim().split(/\s+/).filter(Boolean).length;
  let focus = 78;
  focus -= Math.min(34, fillerCount * 6 + duplicatesRemoved * 8);
  if (gaps.some((g) => g.id === "vague-target")) focus -= 16;
  if (words > 0 && words <= 18 && anchors.filePaths.length === 0 && anchors.codeSymbols.length === 0) focus -= 6;
  if (isAlreadyStructured) focus += 10;
  focus = clamp(focus, 15, 98);
  const anchorSignal = anchors.filePaths.length * 10 + anchors.codeSymbols.length * 7 + anchors.technologies.length * 6 + anchors.versions.length * 7 + anchors.urls.length * 8 + anchors.numbersAndLimits.length * 6 + anchors.codeBlocks.length * 14;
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
  if (raw.split("\n").length === 1 && words > 40) structure -= 10;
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
    focus * 0.25 + specificity * 0.22 + structure * 0.2 + constraints * 0.18 + efficiency * 0.15
  );
  return { overall, focus, specificity, structure, constraints, efficiency };
}
function clamp(n, min, max) {
  return Math.max(min, Math.min(max, Math.round(n)));
}
function analyzePrompt(rawInput) {
  const raw = rawInput.replace(/\r\n/g, "\n").trim();
  const tokens = measureText(raw);
  const anchors = extractAnchors(raw);
  const { cleaned, fillerRemoved, duplicatesRemoved, pivotsResolved, logPrune } = cleanPromptText(raw);
  const clauses = splitIntoClauses(cleaned);
  const { intent, secondaryIntents, confidence } = detectIntent(cleaned);
  const isAlreadyStructured = (/^#{1,4}\s+\S/m.test(raw) || /^[A-Z][A-Za-z &/]+:\s*(?:\n|\S)/m.test(raw)) && (/^\s*(?:[-*+]|\d+\.)\s+/m.test(raw) || (raw.match(/^#{1,4}\s+\S/gm) ?? []).length >= 2);
  const hasVagueReferences = /\b(it|this|that|they|them|stuff|thing|something|somehow|idk)\b/i.test(raw);
  const gaps = detectGaps(raw, intent, anchors, isAlreadyStructured);
  const coreGoal = extractCoreGoal(cleaned, clauses);
  const complexity = tokens.estimatedTokens >= 120 || clauses.length >= 5 || anchors.codeBlocks.length >= 1 ? "complex" : tokens.estimatedTokens >= 40 || clauses.length >= 3 || anchors.constraints.length >= 2 ? "moderate" : "simple";
  const scores = scorePrompt(
    raw,
    cleaned,
    anchors,
    fillerRemoved.length,
    duplicatesRemoved,
    gaps,
    isAlreadyStructured,
    logPrune.estimatedTokensSaved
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
    hasVagueReferences
  };
}

// src/core/reprompter.ts
var INTENT_GUIDES = {
  debug: {
    label: "Debugging",
    compactDirective: "Root-cause fix only; targeted diff; keep unrelated code unchanged; verify repro passes.",
    requirements: [
      "Find the root cause before editing; patch the minimal failing path.",
      "Preserve unrelated behavior with no regressions."
    ],
    edgeCases: ["Check null/empty inputs, async/state timing, and error paths."],
    verification: "Reproduce the failure (or add a focused regression test) and confirm relevant checks pass.",
    outputFormat: "Root cause, exact files changed, minimal diff summary, verification output."
  },
  build: {
    label: "Implementation",
    compactDirective: "Match repo conventions; real behavior (no stubs/mocks); handle errors; verify build/tests.",
    requirements: [
      "Reuse existing project patterns; implement real behavior end-to-end (no stubs/mocks).",
      "Keep changes scoped to the requested feature."
    ],
    edgeCases: ["Handle empty/invalid inputs and real error states cleanly."],
    verification: "Run build, typecheck, and targeted tests/smoke checks.",
    outputFormat: "Files changed, key behavior added, actual verification result."
  },
  refactor: {
    label: "Refactoring",
    compactDirective: "Preserve external behavior & APIs; structural change only; verify existing checks pass.",
    requirements: ["Preserve external behavior, public APIs, and observable outputs."],
    edgeCases: ["Update all callers/imports/types cleanly without unrelated changes."],
    verification: "Run existing tests and typecheck to confirm zero regressions.",
    outputFormat: "Structural summary, changed files, test verification."
  },
  optimize: {
    label: "Optimization",
    compactDirective: "Measure real bottleneck first; keep accuracy/behavior intact; report before/after numbers.",
    requirements: ["Inspect actual overhead first and target measurable waste."],
    edgeCases: ["Keep correctness, quality, and safety guarantees intact."],
    verification: "Report before/after measurements on the same workload plus passing checks.",
    outputFormat: "Ranked bottlenecks, applied changes, before/after table."
  },
  review: {
    label: "Review & Audit",
    compactDirective: "Bug/security/edge-case findings only; cite file:line; no style nitpicks.",
    requirements: ["Focus on correctness, security, leaks, and error-handling bugs \u2014 skip nitpicks."],
    edgeCases: ["Verify each finding directly in code with exact file:line."],
    verification: "Confirm cited lines match actual behavior before reporting.",
    outputFormat: "Severity-ranked findings (file:line, impact, minimal fix)."
  },
  design: {
    label: "Design & UI",
    compactDirective: "Clean hierarchy & spacing; responsive; cover empty/error states; verify rendered view.",
    requirements: ["Match existing visual language with clean spacing and readable contrast."],
    edgeCases: ["Cover empty, loading, error, and small-viewport states."],
    verification: "Inspect rendered layout visually for alignment and contrast.",
    outputFormat: "Key layout changes and visual check summary."
  },
  explain: {
    label: "Explanation",
    compactDirective: "TL;DR first; concrete walkthrough tied to code/facts; key gotchas; no filler.",
    requirements: ["Give a direct TL;DR first, then concise step-by-step mechanics with concrete examples."],
    edgeCases: ["Flag non-obvious gotchas or version caveats."],
    verification: "Keep claims accurate; note anything uncertain.",
    outputFormat: "TL;DR, structured explanation, concise example, caveats."
  },
  compare: {
    label: "Comparison",
    compactDirective: "Compact criteria table, decisive recommendation, key trade-offs; skip fluff.",
    requirements: ["Compare against explicit criteria (fit, effort, cost, maintenance) and recommend one."],
    edgeCases: ["Focus only on trade-offs that change the decision."],
    verification: "Base claims on actual docs/facts rather than assumptions.",
    outputFormat: "Comparison table + clear recommendation."
  },
  plan: {
    label: "Planning",
    compactDirective: "Ordered steps naming exact files, edge cases, and acceptance checks; concise.",
    requirements: ["Order steps with exact file targets, dependencies, and key risks up front."],
    edgeCases: ["Note compatibility constraints and failure modes per step."],
    verification: "Include unambiguous pass/fail acceptance checks.",
    outputFormat: "Numbered plan, file targets, edge cases, checks."
  },
  research: {
    label: "Research",
    compactDirective: "Primary docs first; separate confirmed vs unknown; cite sources; direct answer first.",
    requirements: ["Prefer primary docs and cite exact links/versions; separate facts from unknowns."],
    edgeCases: ["Check exact version numbers and recent deprecations."],
    verification: "Verify cited claims against authoritative sources.",
    outputFormat: "Direct answer, referenced findings, caveats."
  },
  automate: {
    label: "Automation",
    compactDirective: "Idempotent & deterministic; real exit/error handling; secrets via env; test end-to-end.",
    requirements: ["Keep workflow idempotent, handle failures loudly, and store secrets in env only."],
    edgeCases: ["Handle missing files, retries, and cross-platform paths."],
    verification: "Run a safe end-to-end test plus a failure case.",
    outputFormat: "Script/config summary, usage, verification output."
  },
  write: {
    label: "Writing",
    compactDirective: "Lead with main point; preserve all facts; crisp structure; zero fluff.",
    requirements: ["Lead with the point, preserve every factual anchor, and cut filler."],
    edgeCases: ["Match intended tone and avoid unsupported claims."],
    verification: "Proofread for clarity and factual accuracy.",
    outputFormat: "Ready-to-use final text only."
  },
  general: {
    label: "General Task",
    compactDirective: "Focus on core ask; keep all constraints; accurate & actionable; no filler.",
    requirements: ["Stay strictly on the core outcome and preserve all explicit constraints."],
    edgeCases: ["State brief assumptions only if a critical detail is ambiguous."],
    verification: "Check the answer against every requirement stated.",
    outputFormat: "Direct structured answer."
  }
};
function formatAnchorSummary(analysis) {
  const out = [];
  if (analysis.anchors.filePaths.length > 0) out.push(`Files: ${analysis.anchors.filePaths.join(", ")}`);
  if (analysis.anchors.codeSymbols.length > 0) out.push(`Symbols: ${analysis.anchors.codeSymbols.join(", ")}`);
  if (analysis.anchors.technologies.length > 0) out.push(`Stack: ${analysis.anchors.technologies.join(", ")}`);
  if (analysis.anchors.versions.length > 0) out.push(`Versions: ${analysis.anchors.versions.join(", ")}`);
  if (analysis.anchors.urls.length > 0) out.push(`Refs: ${analysis.anchors.urls.join(", ")}`);
  if (analysis.anchors.numbersAndLimits.length > 0) out.push(`Limits: ${analysis.anchors.numbersAndLimits.join(", ")}`);
  return out;
}
function getDetailClauses(analysis) {
  const coreNorm = normalize(analysis.coreGoal);
  const details = [];
  for (const clause of analysis.clauses) {
    if (clause.startsWith("```") || /^#{1,6}\s/.test(clause)) continue;
    const norm = normalize(clause);
    if (!norm || norm === coreNorm) continue;
    if (coreNorm.includes(norm) || norm.length > 15 && norm.includes(coreNorm)) continue;
    if (/^(?:make sure it (?:actually )?works|thanks(?: again| a lot)?|let me know|hope this helps|please help|appreciate it)[.!]*$/i.test(clause.trim())) {
      continue;
    }
    details.push(capitalize(ensureSentence(clause)));
  }
  return details;
}
function normalize(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function capitalize(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
function ensureSentence(s) {
  const t = s.trim();
  return !t || /[.!?:]$/.test(t) ? t : `${t}.`;
}
function buildRefocus(analysis) {
  const lines = [ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const details = getDetailClauses(analysis).slice(0, 4);
  if (details.length > 0) lines.push(details.join(" "));
  if (analysis.anchors.codeBlocks.length > 0) lines.push("", ...analysis.anchors.codeBlocks);
  const summary = [`Refocused on ${INTENT_GUIDES[analysis.intent].label.toLowerCase()} goal.`];
  if (analysis.fillerRemoved.length > 0) summary.push(`Removed ${analysis.fillerRemoved.length} filler phrase${analysis.fillerRemoved.length === 1 ? "" : "s"}.`);
  if (analysis.duplicatesRemoved > 0) summary.push(`Collapsed ${analysis.duplicatesRemoved} repeated clause${analysis.duplicatesRemoved === 1 ? "" : "s"}.`);
  if (analysis.pivotsResolved.length > 0) summary.push(...analysis.pivotsResolved);
  if (analysis.logPrune.applied) summary.push(`Pruned ~${analysis.logPrune.estimatedTokensSaved} est. tokens of noisy logs/frames.`);
  return { output: lines.join("\n").trim(), summary };
}
function buildDeepen(analysis, depth) {
  const guide = INTENT_GUIDES[analysis.intent];
  const reqCount = depth === "concise" ? 1 : 2;
  const lines = [ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const details = getDetailClauses(analysis);
  if (details.length > 0) lines.push("", details.join(" "));
  lines.push("", "Requirements:");
  for (const r of guide.requirements.slice(0, reqCount)) lines.push(`- ${r}`);
  for (const e of guide.edgeCases) lines.push(`- ${e}`);
  for (const c of analysis.anchors.constraints.slice(0, 5)) lines.push(`- Keep: ${capitalize(ensureSentence(c))}`);
  lines.push("", `Verify: ${guide.verification}`);
  lines.push(`Output: ${guide.outputFormat}`);
  const highGaps = analysis.gaps.filter((g) => g.severity === "high").slice(0, depth === "thorough" ? 3 : 2);
  if (highGaps.length > 0) {
    lines.push("", "Clarify briefly if missing:");
    for (const g of highGaps) lines.push(`- ${g.question}`);
  }
  if (analysis.anchors.codeBlocks.length > 0) lines.push("", ...analysis.anchors.codeBlocks);
  return {
    output: lines.join("\n").trim(),
    summary: [
      `Deepened with ${guide.label.toLowerCase()}-specific quality & edge-case checks.`,
      `Added targeted output directive to prevent wasted rework and verbose dumps.`
    ]
  };
}
function buildOrganize(analysis) {
  const lines = ["## Objective", ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const anchorLines = formatAnchorSummary(analysis);
  if (anchorLines.length > 0) lines.push("", "## Context", ...anchorLines.map((b) => `- ${b}`));
  const details = getDetailClauses(analysis);
  if (details.length > 0 || analysis.anchors.questions.length > 0) {
    lines.push("", "## Requirements");
    for (const d of details) lines.push(`- ${d}`);
    for (const q of analysis.anchors.questions) {
      if (!details.some((d) => d.toLowerCase().includes(q.toLowerCase().slice(0, 18)))) {
        lines.push(`- Answer: ${capitalize(q)}`);
      }
    }
  }
  if (analysis.anchors.constraints.length > 0) {
    lines.push("", "## Constraints");
    for (const c of analysis.anchors.constraints) lines.push(`- ${capitalize(ensureSentence(c))}`);
  }
  if (analysis.anchors.codeBlocks.length > 0) lines.push("", "## Snippets", ...analysis.anchors.codeBlocks);
  lines.push("", "## Output", `- ${INTENT_GUIDES[analysis.intent].outputFormat}`);
  return {
    output: lines.join("\n").trim(),
    summary: ["Organized into scannable Markdown sections without losing any detail."]
  };
}
function buildFull(analysis, depth) {
  const guide = INTENT_GUIDES[analysis.intent];
  const summary = [];
  if (analysis.fillerRemoved.length > 0) {
    summary.push(`Removed ${analysis.fillerRemoved.length} filler phrase${analysis.fillerRemoved.length === 1 ? "" : "s"}.`);
  }
  if (analysis.duplicatesRemoved > 0) {
    summary.push(`Collapsed ${analysis.duplicatesRemoved} duplicate clause${analysis.duplicatesRemoved === 1 ? "" : "s"}.`);
  }
  if (analysis.logPrune.applied) {
    summary.push(`Pruned ~${analysis.logPrune.estimatedTokensSaved} est. tokens of repeated logs/stack frames.`);
  }
  if (analysis.pivotsResolved.length > 0) summary.push(...analysis.pivotsResolved);
  if (analysis.complexity === "simple" && depth !== "thorough") {
    const lines2 = [ensureSentence(analysis.coreGoal || analysis.cleaned)];
    const details2 = getDetailClauses(analysis).slice(0, 3);
    if (details2.length > 0) lines2.push(details2.join(" "));
    lines2.push(guide.compactDirective);
    const topGap = analysis.gaps.find((g) => g.severity === "high");
    if (topGap) lines2.push(`If unclear, ask briefly: ${topGap.question}`);
    summary.push(`Kept concise (simple ${guide.label.toLowerCase()} task) \u2014 added precision & verification guard without template bloat.`);
    return { output: lines2.join("\n").trim(), summary };
  }
  const lines = ["## Goal", ensureSentence(analysis.coreGoal || analysis.cleaned)];
  const anchorLines = formatAnchorSummary(analysis);
  if (anchorLines.length > 0) lines.push("", "## Scope", ...anchorLines.map((b) => `- ${b}`));
  const details = getDetailClauses(analysis);
  if (details.length > 0) {
    lines.push("", "## Requirements", ...details.slice(0, 8).map((d) => `- ${d}`));
  }
  const constraintLines = analysis.anchors.constraints.slice(0, 6).map((c) => `- ${capitalize(ensureSentence(c))}`);
  if (constraintLines.length > 0 || depth === "thorough") {
    lines.push("", "## Constraints", ...constraintLines);
    if (depth === "thorough") {
      for (const r of guide.requirements) lines.push(`- ${r}`);
      for (const e of guide.edgeCases) lines.push(`- ${e}`);
    }
  }
  lines.push("", "## Done When", `- ${guide.verification}`, `- Output: ${guide.outputFormat}`);
  const highGaps = analysis.gaps.filter((g) => g.severity === "high").slice(0, depth === "thorough" ? 3 : 2);
  if (highGaps.length > 0 && analysis.complexity !== "complex") {
    lines.push("", "## Confirm If Unclear", ...highGaps.map((g) => `- ${g.question}`));
  }
  if (analysis.anchors.codeBlocks.length > 0) lines.push("", "## Snippets", ...analysis.anchors.codeBlocks);
  summary.push(`Structured ${guide.label.toLowerCase()} prompt with scope, verification, and targeted output format.`);
  return { output: lines.join("\n").trim(), summary };
}
function buildCompact(analysis) {
  const core = compressSentenceText(analysis.cleaned);
  const cueNeeded = analysis.tokens.estimatedTokens >= 45 && !/\b(targeted diff|no unchanged files|tl;?dr|concise|brief|compact)\b/i.test(core);
  const cue = cueNeeded ? analysis.intent === "debug" || analysis.intent === "build" || analysis.intent === "refactor" ? "\n[Output: root cause/targeted diff + verify; no unchanged file dumps.]" : "\n[Output: accurate, structured, no filler preamble.]" : "";
  const output = `${core}${cue}`.trim() || analysis.cleaned;
  const summary = [
    "Compressed filler, hedges, repetition, and verbose phrasing.",
    ...analysis.logPrune.applied ? [`Pruned ~${analysis.logPrune.estimatedTokensSaved} est. tokens of repeated logs/frames (kept error root + user frames).`] : [],
    "Quality preserved: Q-Lock verifies all paths, symbols, versions, limits, and hard constraints."
  ];
  return { output, summary };
}
var COMPACT_REPLACEMENTS = [
  [/\bin order to\b/gi, "to"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bat this point in time\b/gi, "now"],
  [/\bfor the purpose of\b/gi, "for"],
  [/\bin the event that\b/gi, "if"],
  [/\bwith regard to\b/gi, "about"],
  [/\bwith respect to\b/gi, "about"],
  [/\ba large number of\b/gi, "many"],
  [/\bmake sure (?:that )?(?:you )?/gi, "ensure "],
  [/\bplease be sure to\b/gi, ""],
  [/\bI would like you to\b/gi, ""],
  [/\bI want you to\b/gi, ""],
  [/\bI need you to\b/gi, ""],
  [/\bcould you (?:please )?/gi, ""],
  [/\bcan you (?:please )?/gi, ""],
  [/\bwhen you(?:'re| are) done\b/gi, "afterward"],
  [/\bdo not hesitate to\b/gi, ""],
  [/\bhelp me (?:to )?/gi, ""],
  [/\bit is important (?:that|to)\s*(?:you\s+)?/gi, ""],
  [/\bi was wondering if you could\b/gi, ""],
  [/\bas soon as possible\b/gi, "ASAP"],
  [/\bfor example\b/gi, "e.g."],
  [/\bthat is to say\b/gi, "i.e."],
  [/\bon the other hand\b/gi, "however"],
  [/\bin addition to that\b/gi, "also"],
  [/\bas well as\b/gi, "and"],
  [/\bactually\b/gi, ""],
  [/\bbasically\b/gi, ""],
  [/\bliterally\b/gi, ""],
  [/\breally\b/gi, ""],
  [/\bdefinitely\b/gi, ""],
  [/\bperhaps\b/gi, ""],
  [/\bmaybe\b/gi, ""],
  [/\bkind of\b/gi, ""],
  [/\bsort of\b/gi, ""],
  [/\bpretty much\b/gi, ""],
  [/\bthank(?:s| you)(?: so much| in advance| a lot)?[.!]*/gi, ""]
];
function compressSentenceText(text) {
  const codePlaceholders = [];
  let working = text.replace(/```[\s\S]*?```/g, (b) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(b);
    return `__REPROMPT_CODE_${idx}__`;
  });
  for (const [pat, rep] of COMPACT_REPLACEMENTS) {
    working = working.replace(pat, rep);
  }
  working = working.replace(/\s+\b(?:and|so)\s*([.!?]|$)/gi, "$1").replace(/\.{3}/g, "__REPROMPT_ELLIPSIS__").replace(/[ \t]+/g, " ").replace(/\s+([,.;:!?])/g, "$1").replace(/([,.;:])\s*([,.;:])+/g, "$1").replace(/^[,;:\s-]+/, "").replace(/(^|\n)(?:now\s+)(?=[a-z])/gi, "$1").replace(/(^|\n)([a-z])/g, (_, lead, ch) => `${lead}${ch.toUpperCase()}`).replace(/__REPROMPT_ELLIPSIS__/g, "...").trim();
  if (working.length > 0 && /^[a-z]/.test(working)) {
    working = working[0].toUpperCase() + working.slice(1);
  }
  return working.replace(/__REPROMPT_CODE_(\d+)__/g, (_, i) => codePlaceholders[Number(i)] ?? "");
}
function compressContextDocument(raw) {
  const original = raw.replace(/\r\n/g, "\n").trim();
  const originalTokens = measureText(original);
  const techniques = [];
  if (!original) {
    const emptyLock = enforceQualityLock("", {
      filePaths: [],
      urls: [],
      codeSymbols: [],
      versions: [],
      technologies: [],
      constraints: [],
      questions: [],
      codeBlocks: [],
      numbersAndLimits: []
    });
    return {
      original: "",
      compressed: "",
      originalTokens,
      compressedTokens: originalTokens,
      savedTokens: 0,
      savedPercent: 0,
      qualityLock: emptyLock.report,
      logPrune: pruneNoisyLogs("").report,
      techniques: []
    };
  }
  const analysisForLock = analyzePrompt(original);
  const pruned = pruneNoisyLogs(original);
  let working = pruned.text;
  if (pruned.report.applied) {
    techniques.push(`Pruned noisy logs/duplicates (~${pruned.report.estimatedTokensSaved} est. tokens)`);
  }
  const codeBlocks = [];
  working = working.replace(/```[\s\S]*?```/g, (b) => {
    const idx = codeBlocks.length;
    codeBlocks.push(b);
    return `__REPROMPT_BLOCK_${idx}__`;
  });
  const withoutComments = working.replace(/<!--[\s\S]*?-->/g, "");
  if (withoutComments !== working) {
    techniques.push("Removed HTML comments");
    working = withoutComments;
  }
  const withoutRules = working.replace(/^\s*[-*_]{3,}\s*$/gm, "");
  if (withoutRules !== working) {
    techniques.push("Stripped decorative horizontal rules");
    working = withoutRules;
  }
  const rawLines = working.split("\n");
  const seenLines = /* @__PURE__ */ new Set();
  const keptLines = [];
  let dupLines = 0;
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (keptLines.length > 0 && keptLines[keptLines.length - 1] !== "") keptLines.push("");
      continue;
    }
    if (trimmed.startsWith("__REPROMPT_BLOCK_") || trimmed.startsWith("#")) {
      keptLines.push(trimmed);
      continue;
    }
    const key = trimmed.toLowerCase().replace(/\s+/g, " ");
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
  if (dupLines > 0) techniques.push(`Deduplicated ${dupLines} repeated line${dupLines === 1 ? "" : "s"}`);
  working = keptLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const restored = working.replace(/__REPROMPT_BLOCK_(\d+)__/g, (_, i) => codeBlocks[Number(i)] ?? "").trim();
  const locked = enforceQualityLock(restored, analysisForLock.anchors, { autoRestore: true });
  if (locked.report.restoredAnchors.length > 0) {
    techniques.push(`Q-Lock restored ${locked.report.restoredAnchors.length} critical anchor(s)`);
  }
  const compressedTokens = measureText(locked.text);
  const savedTokens = Math.max(0, originalTokens.estimatedTokens - compressedTokens.estimatedTokens);
  const savedPercent = originalTokens.estimatedTokens > 0 ? Math.max(0, Math.round(savedTokens / originalTokens.estimatedTokens * 100)) : 0;
  if (savedTokens > 0 && techniques.length === 0) {
    techniques.push("Tightened whitespace and verbose phrasing");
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
    techniques
  };
}
function estimateSavings(analysis, outputTokens, mode, qualityPassed) {
  const promptTokensDelta = outputTokens - analysis.tokens.estimatedTokens;
  const promptTokensPercent = analysis.tokens.estimatedTokens > 0 ? Math.round(promptTokensDelta / analysis.tokens.estimatedTokens * 100) : 0;
  const highGaps = analysis.gaps.filter((g) => g.severity === "high").length;
  const mediumGaps = analysis.gaps.filter((g) => g.severity === "medium").length;
  let reworkTurns = 0;
  if (mode === "full" || mode === "deepen" || mode === "refocus") {
    if (highGaps >= 2 || highGaps >= 1 && analysis.fillerRemoved.length >= 2) reworkTurns = 2;
    else if (highGaps >= 1 || mediumGaps >= 2) reworkTurns = 1;
  } else if (mode === "compact" && analysis.logPrune.estimatedTokensSaved >= 120) {
    reworkTurns = 1;
  }
  const directSaved = Math.max(0, -promptTokensDelta);
  const reworkSaved = reworkTurns * 2800;
  const estimatedTotalSessionTokensSaved = directSaved + reworkSaved;
  const qualitySafeNote = qualityPassed ? `Q-Lock verified \xB7 zero anchors dropped${reworkTurns > 0 ? ` \xB7 ~${reworkTurns} fewer rework turn${reworkTurns === 1 ? "" : "s"} est.` : ""}` : "Review missing anchors before sending.";
  return {
    promptTokensDelta,
    promptTokensPercent,
    estimatedReworkTurnsSaved: reworkTurns,
    estimatedTotalSessionTokensSaved,
    qualitySafeNote
  };
}
function repromptLocal(rawInput, options = {}) {
  const mode = options.mode ?? "full";
  const depth = options.depth ?? "balanced";
  const raw = rawInput.replace(/\r\n/g, "\n").trim();
  if (!raw) {
    throw new Error("Prompt is empty. Enter or paste a prompt to regenerate.");
  }
  const analysis = analyzePrompt(raw);
  let built;
  switch (mode) {
    case "refocus":
      built = buildRefocus(analysis);
      break;
    case "deepen":
      built = buildDeepen(analysis, depth);
      break;
    case "organize":
      built = buildOrganize(analysis);
      break;
    case "compact":
      built = buildCompact(analysis);
      break;
    case "full":
    default:
      built = buildFull(analysis, depth);
      break;
  }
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
    0
  );
  const savings = estimateSavings(analysis, outputTokens.estimatedTokens, mode, locked.report.passed);
  return {
    mode,
    depth,
    engine: "local",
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
    missingQuestions: analysis.gaps.filter((g) => g.severity === "high").map((g) => g.question),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function buildMetaRepromptPrompt(raw, mode, depth) {
  const modeDirections = {
    refocus: "Refocus sharply on the core intent. Cut filler, tangents, and backtracking. Preserve every file path, symbol, version, URL, constraint, and limit verbatim.",
    deepen: `Refocus and deepen (${depth}). Add only concrete intent-matched requirements, edge cases, and verification checks \u2014 zero fluff or generic personas. Preserve all anchors verbatim.`,
    organize: "Organize into crisp Markdown sections (Goal, Scope, Requirements, Constraints, Done When). Keep every anchor and technical fact verbatim.",
    full: `Refocus, clarify only high-leverage gaps (${depth}), and structure cleanly. Keep simple prompts concise (do NOT bloat them with boilerplate). Ask for targeted diffs/verification so output saves tokens without lowering quality. Preserve every anchor verbatim.`,
    compact: "Maximize lossless token savings: remove filler, repetition, courtesy padding, and noisy log lines while preserving 100% of paths, symbols, versions, error root causes, constraints, limits, and required verification. Add a 1-line targeted-output cue if helpful."
  };
  return [
    "You are Reprompt, a lossless prompt editor.",
    modeDirections[mode],
    "Rules: Do NOT execute the task. Never invent files/facts. Never weaken quality, edge-case handling, or verification requirements. Output ONLY the rewritten prompt.",
    "",
    "USER PROMPT:",
    raw.trim()
  ].join("\n");
}

// src/core/byok.ts
var DEFAULT_MODELS = {
  anthropic: "claude-haiku-4-5-20251001",
  gemini: "gemini-2.5-flash",
  "openai-compatible": "gpt-4o-mini"
};
function resolveEnvByokConfig(env = {}) {
  const explicit = env.REPROMPT_PROVIDER?.toLowerCase();
  if (explicit === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) return null;
    return {
      provider: "anthropic",
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.REPROMPT_ANTHROPIC_MODEL || DEFAULT_MODELS.anthropic
    };
  }
  if (explicit === "gemini") {
    if (!env.GEMINI_API_KEY) return null;
    return {
      provider: "gemini",
      apiKey: env.GEMINI_API_KEY,
      model: env.REPROMPT_GEMINI_MODEL || DEFAULT_MODELS.gemini
    };
  }
  if (explicit === "openai-compatible" || explicit === "openai") {
    if (!env.OPENAI_API_KEY) return null;
    return {
      provider: "openai-compatible",
      apiKey: env.OPENAI_API_KEY,
      model: env.REPROMPT_OPENAI_MODEL || DEFAULT_MODELS["openai-compatible"],
      baseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1"
    };
  }
  if (env.ANTHROPIC_API_KEY) {
    return { provider: "anthropic", apiKey: env.ANTHROPIC_API_KEY, model: env.REPROMPT_ANTHROPIC_MODEL || DEFAULT_MODELS.anthropic };
  }
  if (env.GEMINI_API_KEY) {
    return { provider: "gemini", apiKey: env.GEMINI_API_KEY, model: env.REPROMPT_GEMINI_MODEL || DEFAULT_MODELS.gemini };
  }
  if (env.OPENAI_API_KEY) {
    return {
      provider: "openai-compatible",
      apiKey: env.OPENAI_API_KEY,
      model: env.REPROMPT_OPENAI_MODEL || DEFAULT_MODELS["openai-compatible"],
      baseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1"
    };
  }
  return null;
}
async function repromptWithApi(rawInput, config, options = {}) {
  const raw = rawInput.trim();
  if (!raw) throw new Error("Prompt is empty. Enter or paste a prompt to regenerate.");
  if (!config.apiKey || !config.apiKey.trim()) {
    throw new Error(`No API key configured for provider "${config.provider}". Set it in .env or environment variables, or use local mode.`);
  }
  const mode = options.mode ?? "full";
  const depth = options.depth ?? "balanced";
  const model = config.model?.trim() || DEFAULT_MODELS[config.provider];
  const metaPrompt = buildMetaRepromptPrompt(raw, mode, depth);
  const fetcher = options.fetchImpl ?? fetch;
  let rewritten = "";
  if (config.provider === "anthropic") {
    const res = await fetcher("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": config.apiKey.trim(),
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model,
        max_tokens: 1200,
        temperature: 0.2,
        messages: [{ role: "user", content: metaPrompt }]
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Anthropic API error (${res.status}): ${body.slice(0, 240) || res.statusText}`);
    }
    const data = await res.json();
    rewritten = (data.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text ?? "").join("\n").trim();
  } else if (config.provider === "gemini") {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetcher(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": config.apiKey.trim()
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: metaPrompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1200 }
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Gemini API error (${res.status}): ${body.slice(0, 240) || res.statusText}`);
    }
    const data = await res.json();
    rewritten = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
  } else {
    const base = (config.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const res = await fetcher(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 1200,
        messages: [{ role: "user", content: metaPrompt }]
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`OpenAI-compatible API error (${res.status}): ${body.slice(0, 240) || res.statusText}`);
    }
    const data = await res.json();
    rewritten = (data.choices?.[0]?.message?.content ?? "").trim();
  }
  if (!rewritten) throw new Error(`Provider "${config.provider}" returned an empty response.`);
  const analysis = analyzePrompt(raw);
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
    0
  );
  const highGaps = analysis.gaps.filter((g) => g.severity === "high").length;
  const reworkTurns = mode === "compact" ? analysis.logPrune.estimatedTokensSaved >= 120 ? 1 : 0 : highGaps >= 1 ? 1 : 0;
  return {
    mode,
    depth,
    engine: "api",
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
      qualitySafeNote: `Q-Lock ${locked.report.coveragePercent}% (${locked.report.preservedAnchors}/${locked.report.totalAnchors} anchors)`
    },
    tokenDelta: delta,
    tokenDeltaPercent: percent,
    summary: [
      `Regenerated via ${config.provider} (${model}) in ${mode} mode.`,
      ...locked.report.restoredAnchors.length > 0 ? [`Q-Lock restored ${locked.report.restoredAnchors.length} anchor(s) dropped by the API model.`] : []
    ],
    missingQuestions: analysis.gaps.filter((g) => g.severity === "high").map((g) => g.question),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/node/env.ts
import fs from "node:fs";
import path from "node:path";
function loadDotEnv(candidates) {
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let value = line.slice(eqIdx + 1).trim();
        if (value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'")) {
          value = value.slice(1, -1);
        }
        if (!(key in process.env) && value.length > 0) {
          process.env[key] = value;
        }
      }
      return;
    } catch {
    }
  }
}
function defaultEnvSearchPaths(rootDir) {
  const paths = [];
  if (process.env.PLUGIN_DATA) paths.push(path.join(process.env.PLUGIN_DATA, ".env"));
  if (rootDir) paths.push(path.join(rootDir, ".env"));
  paths.push(path.join(process.cwd(), ".env"));
  return paths;
}

// src/node/optimizer.ts
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";

// src/core/optimizer-guides.ts
var OPTIMIZER_GUIDES = [
  {
    app: "antigravity",
    title: "Use progressive-disclosure skills instead of bloated always-on rules",
    impact: "high",
    summary: "Every line in always-on AGENTS.md / GEMINI.md / plugin rules/AGENTS.md is sent on every turn. Skills only load their body when invoked.",
    steps: [
      "Keep AGENTS.md and GEMINI.md under ~120 lines of hard constraints only.",
      "Move multi-step workflows and reference templates into skills/<name>/SKILL.md.",
      "Disable unused plugins on their Customizations page so their MCP schemas and descriptions stop loading."
    ]
  },
  {
    app: "antigravity",
    title: "Match model tier & thinking level to task complexity",
    impact: "high",
    summary: "Reserving frontier/Extra High thinking models for architecture and tricky debugging preserves quota significantly.",
    steps: [
      "Use lighter/faster tiers (e.g., Hydrogen or lower thinking level) for quick edits, lookups, and summaries.",
      "Switch to Neon/Carbon High or Extra High only for complex refactors, deep debugging, or planning.",
      "Start a fresh conversation when changing topics so old tool output is not re-sent each turn."
    ]
  },
  {
    app: "antigravity",
    title: "Use Reprompt Compact mode before sending long or pasted drafts",
    impact: "medium",
    summary: "Removing filler, repetition, and redundant framing reduces both prompt tokens and wasted clarification turns.",
    steps: [
      'Open Reprompt from the sidebar or side-pane "+" menu (or launch the mini icon companion).',
      "Choose Compact to cut tokens on routine asks, or Full to prevent expensive multi-turn rework on complex tasks."
    ]
  },
  {
    app: "claude-code",
    title: "Trim CLAUDE.md and keep .claudeignore tight",
    impact: "high",
    summary: "CLAUDE.md is loaded into every session; keeping it concise and ignoring generated folders prevents context bloat.",
    steps: [
      "Target < 150 lines in CLAUDE.md (commands, invariants, architecture map only). Move reference docs into skills or docs/.",
      "Run /compact or /clear between unrelated tasks instead of dragging 80k+ tokens of stale file reads.",
      "Scope heavy MCP servers to project .mcp.json rather than global config so tool schemas load only where needed."
    ]
  },
  {
    app: "claude-code",
    title: "Route routine tasks to cheaper models and batch reads",
    impact: "high",
    summary: "Small edits, grep checks, and doc tweaks rarely need Opus; batching clear requirements avoids back-and-forth turns.",
    steps: [
      "Use Sonnet or Haiku for straightforward implementation/search tasks; save Opus for architecture and hard bugs.",
      "Ask Claude to read targeted line ranges instead of whole logs or generated bundles.",
      "Run /reprompt compact before large multi-step prompts to reduce rework turns."
    ]
  },
  {
    app: "claude",
    title: "Start new chats per topic & store reusable docs in Projects",
    impact: "high",
    summary: "In Claude Desktop, every reply re-reads the visible thread. Long mixed-topic chats multiply usage rapidly.",
    steps: [
      "Start a fresh chat once a thread grows long or switches topics \u2014 summarize key facts/decisions first if you need a handoff.",
      "Put standing instructions and reference files in a Claude Project instead of re-pasting them every message.",
      "Use Sonnet/Haiku for quick drafts and reserve Opus + Extended Thinking for genuinely hard problems."
    ]
  },
  {
    app: "claude",
    title: "Run Reprompt MCP inside Claude Desktop before heavy prompts",
    impact: "medium",
    summary: "Compact verbose drafts or pasted error logs losslessly (Q-Lock keeps every path, constraint, and error root) and disable unused MCP connectors.",
    steps: [
      'Invoke the Reprompt MCP tool (`reprompt` with `mode: "compact"` or `open_reprompt`) before large or noisy prompts.',
      "Use `optimize` to compress recurring instructions and check configured MCP server count.",
      "Toggle off unused connectors/tools in Claude Desktop when doing plain writing or Q&A."
    ]
  }
];
function getGuidesForTarget(target) {
  if (target === "all") return OPTIMIZER_GUIDES;
  return OPTIMIZER_GUIDES.filter((g) => g.app === target);
}
var RECOMMENDED_CLAUDEIGNORE = `# Generated by Reprompt Usage Optimizer \u2014 review before saving
node_modules/
dist/
build/
out/
target/
coverage/
.next/
.turbo/
__pycache__/
*.pyc
*.log
*.lock
package-lock.json
pnpm-lock.yaml
yarn.lock
*.min.js
*.min.css
*.map
`;

// src/node/optimizer.ts
var MAX_FILE_READ_BYTES = 512 * 1024;
var ESTIMATED_TOKENS_PER_MCP_SERVER = 750;
function safeReadText(filePath) {
  try {
    const stat = fs2.statSync(filePath);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_FILE_READ_BYTES) {
      return { content: "", bytes: stat.size };
    }
    const content = fs2.readFileSync(filePath, "utf8");
    return { content, bytes: stat.size };
  } catch {
    return null;
  }
}
function safeListDir(dirPath) {
  try {
    return fs2.readdirSync(dirPath);
  } catch {
    return [];
  }
}
function extractFrontmatterDescription(md) {
  const fm = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return "";
  const body = fm[1];
  const blockMatch = body.match(/^description:\s*[>|]-?\s*\r?\n((?:[ \t]+.+\r?\n?)+)/m);
  if (blockMatch) return blockMatch[1].replace(/^[ \t]+/gm, "").trim();
  const inlineMatch = body.match(/^description:\s*(.+)$/m);
  if (inlineMatch) return inlineMatch[1].replace(/^["']|["']$/g, "").trim();
  return "";
}
function countMcpServers(jsonPath) {
  const read = safeReadText(jsonPath);
  if (!read || !read.content) return 0;
  try {
    const parsed = JSON.parse(read.content);
    if (parsed && typeof parsed.mcpServers === "object" && parsed.mcpServers !== null) {
      return Object.keys(parsed.mcpServers).length;
    }
    return 0;
  } catch {
    return 0;
  }
}
function addFileIfExists(files, filePath, label, category, loadedEveryTurn, notes) {
  const read = safeReadText(filePath);
  if (!read) return 0;
  const estTokens = read.content ? measureText(read.content).estimatedTokens : Math.round(read.bytes / 3.8);
  files.push({
    path: filePath,
    label,
    category,
    bytes: read.bytes,
    estimatedTokens: estTokens,
    loadedEveryTurn,
    notes
  });
  return estTokens;
}
function scanSkillsDir(dirPath, labelPrefix, app, files, findings) {
  let fixedTokens = 0;
  for (const entry of safeListDir(dirPath)) {
    const skillMd = path2.join(dirPath, entry, "SKILL.md");
    const read = safeReadText(skillMd);
    if (!read || !read.content) continue;
    const desc = extractFrontmatterDescription(read.content);
    const descTokens = desc ? measureText(desc).estimatedTokens : 0;
    const bodyTokens = measureText(read.content).estimatedTokens;
    fixedTokens += descTokens;
    files.push({
      path: skillMd,
      label: `${labelPrefix}/${entry}`,
      category: "skill",
      bytes: read.bytes,
      estimatedTokens: bodyTokens,
      loadedEveryTurn: false,
      notes: descTokens > 0 ? `Frontmatter description ~${descTokens} est. tokens loaded for matching` : void 0
    });
    if (descTokens > 85) {
      const savings = Math.max(20, descTokens - 55);
      findings.push({
        id: `skill-desc-${entry}`,
        app,
        severity: "low",
        title: `Verbose skill description: ${entry}`,
        detail: `Skill frontmatter description is ~${descTokens} est. tokens (recommended: 25\u201355 tokens). Skill descriptions sit in context for routing on every turn.`,
        file: skillMd,
        currentTokens: descTokens,
        estimatedSavingsTokens: savings,
        action: "Shorten the YAML description to 1\u20132 tight trigger sentences and keep detailed instructions in SKILL.md body."
      });
    }
  }
  return fixedTokens;
}
function auditUsage(options = {}) {
  const target = options.target ?? "all";
  const workspacePath = path2.resolve(options.workspacePath || process.cwd());
  const home = options.homeDir || os.homedir();
  const files = [];
  const findings = [];
  const notes = [];
  let fixedTokensPerTurn = 0;
  let mcpServerCount = 0;
  const includeAgy = target === "all" || target === "antigravity";
  const includeClaudeCode = target === "all" || target === "claude-code";
  const includeClaude = target === "all" || target === "claude";
  const contextCandidates = [];
  if (includeAgy) {
    contextCandidates.push(
      { rel: "AGENTS.md", label: "Workspace AGENTS.md", app: "antigravity", maxRecommended: 900 },
      { rel: "GEMINI.md", label: "Workspace GEMINI.md", app: "antigravity", maxRecommended: 900 }
    );
  }
  if (includeClaudeCode) {
    contextCandidates.push(
      { rel: "CLAUDE.md", label: "Workspace CLAUDE.md", app: "claude-code", maxRecommended: 1200 },
      { rel: ".claude/CLAUDE.md", label: "Workspace .claude/CLAUDE.md", app: "claude-code", maxRecommended: 1200 }
    );
  }
  for (const cand of contextCandidates) {
    const full = path2.join(workspacePath, cand.rel);
    const tokens = addFileIfExists(files, full, cand.label, "rules", true, "Loaded into every session in this workspace");
    if (tokens > 0) {
      fixedTokensPerTurn += tokens;
      if (tokens > cand.maxRecommended) {
        const read = safeReadText(full);
        const compressed = read?.content ? compressContextDocument(read.content) : null;
        const estSavings = compressed && compressed.savedTokens > 40 ? compressed.savedTokens : Math.round(tokens * 0.3);
        findings.push({
          id: `rules-bloat-${cand.rel}`,
          app: cand.app,
          severity: tokens > cand.maxRecommended * 2 ? "high" : "medium",
          title: `Large always-on rules file: ${cand.rel} (~${tokens} est. tokens)`,
          detail: `${cand.rel} loads on every single turn. Keeping it under ~${cand.maxRecommended} tokens and moving long recipes into on-demand skills cuts recurring usage sharply.`,
          file: full,
          currentTokens: tokens,
          estimatedSavingsTokens: estSavings,
          action: "Compress prose/duplicates with Reprompt and move step-by-step guides or reference tables into SKILL.md files.",
          copyableFix: compressed && compressed.savedTokens > 40 ? compressed.compressed.slice(0, 1800) : void 0
        });
      }
    }
  }
  if (includeAgy) {
    const wsRulesDir = path2.join(workspacePath, ".agents", "rules");
    for (const file of safeListDir(wsRulesDir)) {
      if (!file.endsWith(".md")) continue;
      const full = path2.join(wsRulesDir, file);
      const tokens = addFileIfExists(files, full, `Workspace rule ${file}`, "rules", true);
      fixedTokensPerTurn += tokens;
      if (tokens > 600) {
        findings.push({
          id: `ws-rule-${file}`,
          app: "antigravity",
          severity: "medium",
          title: `Heavy workspace rule: .agents/rules/${file} (~${tokens} est. tokens)`,
          detail: "Always-on rules add fixed token cost to every model call in this repo.",
          file: full,
          currentTokens: tokens,
          estimatedSavingsTokens: Math.round(tokens * 0.35),
          action: "Switch trigger to model_decision or move lengthy workflows into a skill."
        });
      }
    }
    fixedTokensPerTurn += scanSkillsDir(path2.join(workspacePath, ".agents", "skills"), "workspace-skill", "antigravity", files, findings);
  }
  if (includeClaudeCode) {
    fixedTokensPerTurn += scanSkillsDir(path2.join(workspacePath, ".claude", "skills"), "claude-skill", "claude-code", files, findings);
    const wsMcp = path2.join(workspacePath, ".mcp.json");
    const wsMcpCount = countMcpServers(wsMcp);
    if (wsMcpCount > 0) {
      const tokens = addFileIfExists(files, wsMcp, "Workspace .mcp.json", "mcp", true, `${wsMcpCount} MCP server(s)`);
      mcpServerCount += wsMcpCount;
      fixedTokensPerTurn += tokens + wsMcpCount * ESTIMATED_TOKENS_PER_MCP_SERVER;
    }
    const claudeIgnorePath = path2.join(workspacePath, ".claudeignore");
    const hasHeavyDirs = ["node_modules", "dist", "build", "target", ".next"].some(
      (d) => fs2.existsSync(path2.join(workspacePath, d))
    );
    if (hasHeavyDirs && !fs2.existsSync(claudeIgnorePath)) {
      findings.push({
        id: "missing-claudeignore",
        app: "claude-code",
        severity: "medium",
        title: "Missing .claudeignore with build/dependency folders present",
        detail: "Heavy folders (node_modules/dist/build/target) exist in this workspace without a .claudeignore file, increasing the risk of reading large generated files.",
        file: claudeIgnorePath,
        currentTokens: 0,
        estimatedSavingsTokens: 600,
        action: "Add a concise .claudeignore so searches and context loading skip generated artifacts.",
        copyableFix: RECOMMENDED_CLAUDEIGNORE
      });
    }
  }
  if (includeAgy) {
    const agyPluginsDir = path2.join(home, ".gemini", "config", "plugins");
    const pluginDirs = safeListDir(agyPluginsDir);
    if (pluginDirs.length > 0) {
      notes.push(`Found ${pluginDirs.length} user plugin director${pluginDirs.length === 1 ? "y" : "ies"} in ~/.gemini/config/plugins (config.json intentionally NOT read for security).`);
    }
    for (const pDir of pluginDirs) {
      const fullPlugin = path2.join(agyPluginsDir, pDir);
      const pluginMcpPath = path2.join(fullPlugin, "mcp_config.json");
      const count = countMcpServers(pluginMcpPath);
      if (count > 0) {
        mcpServerCount += count;
        fixedTokensPerTurn += count * ESTIMATED_TOKENS_PER_MCP_SERVER;
        addFileIfExists(files, pluginMcpPath, `Plugin ${pDir} MCP`, "mcp", true, `${count} MCP server(s) (if plugin enabled)`);
      }
      const pluginRule = path2.join(fullPlugin, "rules", "AGENTS.md");
      const rTok = addFileIfExists(files, pluginRule, `Plugin ${pDir} AGENTS.md`, "rules", true);
      fixedTokensPerTurn += rTok;
      if (rTok > 500) {
        findings.push({
          id: `plugin-rule-${pDir}`,
          app: "antigravity",
          severity: "medium",
          title: `Large always-on rule in plugin "${pDir}" (~${rTok} est. tokens)`,
          detail: "Plugin rules/AGENTS.md loads unconditionally whenever the plugin is enabled.",
          file: pluginRule,
          currentTokens: rTok,
          estimatedSavingsTokens: Math.round(rTok * 0.4),
          action: "Move detailed guidance into the plugin SKILL.md so it loads progressively on demand."
        });
      }
      fixedTokensPerTurn += scanSkillsDir(path2.join(fullPlugin, "skills"), `plugin:${pDir}`, "antigravity", files, findings);
    }
    const userMcpPath = path2.join(home, ".gemini", "config", "mcp_config.json");
    const userMcpCount = countMcpServers(userMcpPath);
    if (userMcpCount > 0) {
      mcpServerCount += userMcpCount;
      fixedTokensPerTurn += userMcpCount * ESTIMATED_TOKENS_PER_MCP_SERVER;
      addFileIfExists(files, userMcpPath, "Global Antigravity mcp_config.json", "mcp", true, `${userMcpCount} MCP server(s)`);
    }
    fixedTokensPerTurn += scanSkillsDir(path2.join(home, ".gemini", "config", "skills"), "global-skill", "antigravity", files, findings);
  }
  if (includeClaudeCode) {
    const claudeHome = path2.join(home, ".claude");
    const globalClaudeMd = path2.join(claudeHome, "CLAUDE.md");
    const gTok = addFileIfExists(files, globalClaudeMd, "Global ~/.claude/CLAUDE.md", "rules", true);
    fixedTokensPerTurn += gTok;
    if (gTok > 900) {
      findings.push({
        id: "global-claude-md-bloat",
        app: "claude-code",
        severity: "high",
        title: `Global ~/.claude/CLAUDE.md is heavy (~${gTok} est. tokens)`,
        detail: "Global CLAUDE.md loads in every project and every session.",
        file: globalClaudeMd,
        currentTokens: gTok,
        estimatedSavingsTokens: Math.round(gTok * 0.4),
        action: "Trim to universal invariants and move repo- or stack-specific rules into skills or per-project CLAUDE.md."
      });
    }
    fixedTokensPerTurn += scanSkillsDir(path2.join(claudeHome, "skills"), "claude-global-skill", "claude-code", files, findings);
  }
  if (includeClaude) {
    const desktopConfigCandidates = [
      process.env.APPDATA ? path2.join(process.env.APPDATA, "Claude", "claude_desktop_config.json") : "",
      path2.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
      path2.join(home, ".config", "Claude", "claude_desktop_config.json")
    ].filter(Boolean);
    for (const cfg of desktopConfigCandidates) {
      if (!fs2.existsSync(cfg)) continue;
      const count = countMcpServers(cfg);
      if (count > 0) {
        mcpServerCount += count;
        fixedTokensPerTurn += count * ESTIMATED_TOKENS_PER_MCP_SERVER;
        addFileIfExists(files, cfg, "Claude Desktop MCP config", "mcp", true, `${count} MCP server(s)`);
      }
      break;
    }
  }
  if (mcpServerCount >= 6) {
    const estExcess = (mcpServerCount - 4) * ESTIMATED_TOKENS_PER_MCP_SERVER;
    findings.push({
      id: "mcp-server-count",
      app: target,
      severity: mcpServerCount >= 10 ? "high" : "medium",
      title: `${mcpServerCount} MCP servers detected (~${mcpServerCount * ESTIMATED_TOKENS_PER_MCP_SERVER} est. schema tokens/turn)`,
      detail: "Each active MCP server contributes tool definitions to every turn. Keeping only task-relevant servers enabled saves large amounts of recurring context.",
      currentTokens: mcpServerCount * ESTIMATED_TOKENS_PER_MCP_SERVER,
      estimatedSavingsTokens: estExcess,
      action: "Disable unused MCP servers/plugins in Settings or scope project-only servers to workspace configs."
    });
  }
  findings.sort((a, b) => b.estimatedSavingsTokens - a.estimatedSavingsTokens);
  const estimatedSavingsPerTurn = findings.reduce((sum, f) => sum + f.estimatedSavingsTokens, 0);
  const estimatedSavingsPer20Turns = estimatedSavingsPerTurn * 20;
  let efficiencyGrade = "A";
  if (fixedTokensPerTurn > 12e3 || findings.some((f) => f.severity === "high" && f.estimatedSavingsTokens > 2e3)) {
    efficiencyGrade = "D";
  } else if (fixedTokensPerTurn > 6500 || findings.some((f) => f.severity === "high")) {
    efficiencyGrade = "C";
  } else if (fixedTokensPerTurn > 3e3 || findings.length >= 2) {
    efficiencyGrade = "B";
  }
  notes.push("Token figures are heuristic estimates (MCP schema overhead is modeled at ~750 tokens/server). No files were modified.");
  return {
    target,
    workspacePath,
    scannedAt: (/* @__PURE__ */ new Date()).toISOString(),
    files: files.sort((a, b) => b.estimatedTokens - a.estimatedTokens),
    mcpServerCount,
    estimatedFixedTokensPerTurn: fixedTokensPerTurn,
    estimatedSavingsPerTurn,
    estimatedSavingsPer20Turns,
    efficiencyGrade,
    findings,
    checklist: getGuidesForTarget(target),
    notes
  };
}

// src/cli.ts
var VALID_MODES = /* @__PURE__ */ new Set(["full", "refocus", "deepen", "organize", "compact"]);
var VALID_DEPTHS = /* @__PURE__ */ new Set(["concise", "balanced", "thorough"]);
var VALID_TARGETS = /* @__PURE__ */ new Set(["all", "antigravity", "claude-code", "claude"]);
function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}
function usage() {
  return [
    "Reprompt CLI \u2014 refocus, deepen, organize, and optimize AI prompts.",
    "",
    "Usage:",
    '  reprompt "<prompt>" [--mode full|refocus|deepen|organize|compact] [--depth concise|balanced|thorough] [--api] [--json]',
    "  reprompt --stdin [options]",
    "  reprompt audit [workspacePath] [--target all|antigravity|claude-code|claude] [--json]",
    "  reprompt compress <file> [--json]",
    ""
  ].join("\n");
}
async function main() {
  loadDotEnv(defaultEnvSearchPaths());
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    process.stdout.write(usage());
    return;
  }
  const jsonOut = args.includes("--json");
  const useApi = args.includes("--api");
  const readFromStdin = args.includes("--stdin");
  if (args[0] === "audit") {
    let target = "all";
    let wsPath = process.cwd();
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--json") continue;
      if (a === "--target" && args[i + 1]) {
        const val = args[++i];
        if (!VALID_TARGETS.has(val)) throw new Error(`Invalid --target "${val}". Expected all|antigravity|claude-code|claude.`);
        target = val;
      } else if (!a.startsWith("-")) {
        wsPath = a;
      }
    }
    const report = auditUsage({ workspacePath: wsPath, target });
    if (jsonOut) {
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      return;
    }
    const lines = [
      `Reprompt Usage Audit (${report.target}) \u2014 ${report.workspacePath}`,
      `Efficiency grade: ${report.efficiencyGrade} | Fixed context: ~${report.estimatedFixedTokensPerTurn} est. tokens/turn | MCP servers: ${report.mcpServerCount}`,
      `Estimated savings: ~${report.estimatedSavingsPerTurn} tokens/turn (~${report.estimatedSavingsPer20Turns} tokens per 20-turn session)`,
      ""
    ];
    if (report.findings.length === 0) {
      lines.push("No major context bloat issues detected.");
    } else {
      lines.push("Findings:");
      for (const f of report.findings) {
        lines.push(`- [${f.severity.toUpperCase()}] ${f.title} (save ~${f.estimatedSavingsTokens} tok/turn)`);
        lines.push(`  ${f.action}`);
      }
    }
    process.stdout.write(lines.join("\n") + "\n");
    return;
  }
  if (args[0] === "compress") {
    const file = args.slice(1).find((a) => !a.startsWith("-"));
    if (!file && !readFromStdin) {
      throw new Error("Provide a file path or --stdin to compress.");
    }
    const content = readFromStdin ? await readStdin() : fs3.readFileSync(file, "utf8");
    const result2 = compressContextDocument(content);
    if (jsonOut) {
      process.stdout.write(JSON.stringify(result2, null, 2) + "\n");
    } else {
      process.stdout.write(result2.compressed + "\n");
      process.stderr.write(
        `
[reprompt] ${result2.originalTokens.estimatedTokens} -> ${result2.compressedTokens.estimatedTokens} est. tokens (saved ${result2.savedTokens}, ${result2.savedPercent}%)
`
      );
    }
    return;
  }
  let mode = "full";
  let depth = "balanced";
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json" || a === "--api" || a === "--stdin") continue;
    if (a === "--mode" && args[i + 1]) {
      const m = args[++i];
      if (!VALID_MODES.has(m)) throw new Error(`Invalid --mode "${m}".`);
      mode = m;
    } else if (a === "--depth" && args[i + 1]) {
      const d = args[++i];
      if (!VALID_DEPTHS.has(d)) throw new Error(`Invalid --depth "${d}".`);
      depth = d;
    } else {
      positional.push(a);
    }
  }
  const rawPrompt = readFromStdin ? await readStdin() : positional.join(" ");
  let result;
  if (useApi) {
    const cfg = resolveEnvByokConfig(process.env);
    if (!cfg) {
      throw new Error("No API key found in environment/.env. Set ANTHROPIC_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY, or omit --api for zero-token local mode.");
    }
    result = await repromptWithApi(rawPrompt, cfg, { mode, depth });
  } else {
    result = repromptLocal(rawPrompt, { mode, depth });
  }
  if (jsonOut) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    process.stdout.write(result.output + "\n");
  }
}
main().catch((err) => {
  process.stderr.write(`[reprompt error] ${err instanceof Error ? err.message : String(err)}
`);
  process.exit(1);
});
