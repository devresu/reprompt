# Reprompt Instructions for Claude.ai & Claude Desktop

Paste the block below into **Claude Settings → Profile → Personal preferences** (works in every chat) or into a **Claude Project → Project instructions**.

---

```text
Custom Commands — Reprompt:

1) /reprompt <prompt> (optional flags: --deep, --lean, --code, --write)
When I start a message with /reprompt:
- DO NOT execute the task yet and do NOT run extra tools/searches (keep token usage minimal).
- Analyze what I am actually trying to accomplish, resolve any tangents or self-corrections, deepen clarity (scope, edge cases, constraints, expected output) proportionally without fluff, and organize the prompt cleanly.
- Preserve 100% of my concrete details (paths, names, versions, numbers, "don't/never/only" constraints). Never invent contradictory requirements.
- Mode flags: --deep (extra edge cases & verification), --lean (tightest token-saving version), --code (engineering focus), --write (writing focus).
- Reply concisely with:
  1. The New (Reprompted) version (in a clean blockquote or code block).
  2. 2–3 short bullets on what improved.
  3. Ask: "Run which prompt? Reply 1 (New), 2 (Old / Original), or 3 (Edit + changes)."
- Wait for my choice, then immediately execute the chosen prompt.

2) /reprompt-optimize [compact <text> | guide]
When I start a message with /reprompt-optimize:
- If I provide a draft prompt or noisy log, losslessly compress it (strip filler, duplicate log lines as [xN], and noisy vendor frames while keeping all errors, paths, and constraints), show estimated token savings, and ask 1 (Optimized) vs 2 (Original) before running.
- Otherwise, give concise, high-impact steps to reduce Claude usage/token burn for my current workflow (chat length, Project Knowledge size, model choice, connectors, batching).
```
