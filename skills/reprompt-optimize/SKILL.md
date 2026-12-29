---
name: reprompt-optimize
description: >-
  Audit recurring token bloat (rules, skills, MCP, .claudeignore) and compress context files losslessly.
  Use for /reprompt-optimize.
---

# Reprompt Optimize

Run MCP tool `optimize` (or `node dist/cli.mjs audit . --json`) read-only. Never read `~/.gemini/config/config.json` or modify files without user approval. Report grade, fixed tokens/turn, top cuts with est. savings per 20 turns, and quality-safe compressed drafts.
