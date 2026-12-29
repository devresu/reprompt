---
name: reprompt
description: >-
  Refocus, deepen, organize, or losslessly compress a draft prompt with Q-Lock anchor preservation.
  Use for /reprompt or "reprompt:".
---

# Reprompt

Rewrite the draft prompt without executing the task unless asked afterward.

- `full`: refocus + add only high-leverage missing guards (no fluff bloat on short prompts)
- `compact`: max lossless savings (cut filler + duplicate logs/frames, preserve 100% of paths, symbols, versions, constraints, verification)
- `refocus` / `deepen` / `organize`: targeted pass

Call MCP tool `reprompt` when available, else apply directly. Never invent files/facts, never drop constraints or verification, and keep output tight.
