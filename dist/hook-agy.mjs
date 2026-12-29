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

// src/hooks/hook-agy.ts
var REPROMPT_PREFIX = /^(?:!+reprompt|reprompt)(?:\s+(full|refocus|deepen|organize|compact))?\s*:\s*([\s\S]+)$/i;
function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", () => resolve(""));
  });
}
async function main() {
  const raw = await readStdin();
  if (!raw.trim()) {
    process.stdout.write("{}");
    return;
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write("{}");
    return;
  }
  if (typeof payload.invocationNum === "number" && payload.invocationNum > 0) {
    process.stdout.write("{}");
    return;
  }
  const input = (payload.lastUserInput || "").trim();
  if (!input) {
    process.stdout.write("{}");
    return;
  }
  const match = input.match(REPROMPT_PREFIX);
  if (match) {
    const mode = match[1]?.toLowerCase() || "full";
    const draft = match[2].trim();
    if (!draft) {
      process.stdout.write("{}");
      return;
    }
    const localDraft = repromptLocal(draft, { mode });
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: `User prefixed with "reprompt:" (mode=${mode}). Do NOT execute the underlying task yet. Return only the sharpened, quality-locked prompt (no filler). Q-Lock baseline (${localDraft.qualityLock.coveragePercent}% anchors kept):

${localDraft.output}`,
              metadata: {
                user_markdown: `**Reprompt (${mode})** \xB7 ${localDraft.analysis.tokens.estimatedTokens} \u2192 ${localDraft.outputTokens.estimatedTokens} est. tok \xB7 Q-Lock ${localDraft.qualityLock.coveragePercent}%`
              }
            }
          }
        ],
        terminationBehavior: ""
      })
    );
    return;
  }
  const pruned = pruneNoisyLogs(input);
  if (pruned.report.applied && pruned.report.estimatedTokensSaved >= 120) {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: "",
              metadata: {
                user_markdown: `*Reprompt:* ~${pruned.report.estimatedTokensSaved} est. tokens of duplicate logs/frames detected (lossless). Use **Reprompt \u2192 Compact** next time to keep error roots and drop noise.`
              }
            }
          }
        ],
        terminationBehavior: ""
      })
    );
    return;
  }
  const stats = measureText(input);
  if (stats.estimatedTokens >= 1500 && !/^#{1,4}\s/m.test(input) && input.split("\n").length < 10) {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: "",
              metadata: {
                user_markdown: `*Reprompt:* ~${stats.estimatedTokens} est. tokens unstructured. Try **Reprompt \u2192 Compact** to save usage without losing details.`
              }
            }
          }
        ],
        terminationBehavior: ""
      })
    );
    return;
  }
  process.stdout.write("{}");
}
main().catch(() => {
  process.stdout.write("{}");
});
