---
name: reprompt-optimize
description: >-
  Save AI usage and tokens by auditing workspace context bloat, losslessly
  compressing prompts or logs, and giving tailored optimization steps for
  Google Antigravity, Claude Code, and Claude. Use on /reprompt-optimize or
  when the user wants to save AI usage, cut token burn, or optimize their AI app.
argument-hint: "[audit | compact <prompt> | guide]"
license: MIT
---

# Reprompt Optimize (AI Usage Saver)

Cut real token and rate-limit burn across **Google Antigravity**, **Claude Code**, and **Claude.ai / Claude Desktop** without sacrificing output quality.

## Route by Request

Inspect `$ARGUMENTS` (or the user's message):

1. **Prompt / Log Compression** — If the user passed a draft prompt, stack trace, or noisy log (e.g., `/reprompt-optimize compact <text>` or pasted text directly):
   - Losslessly compress it:
     - Strip conversational filler, hedges, repetition, and redundant framing.
     - Collapse duplicate log lines into `<line> [xN]`, strip ANSI escape codes, and fold repetitive `node_modules` / vendor / runtime-internal stack frames while preserving **every** error message, user-code stack frame, file path, version number, URL, and hard constraint (`don't`, `never`, `only`, `without`).
   - Show the **Optimized Prompt**, estimated token reduction (`before -> after`, `-%`), and **ask whether to run the Optimized or Original version** (using `ask_question` / `AskUserQuestion` if available, or `1` Optimized / `2` Original in chat). Do NOT run the task until they pick.

2. **Workspace & App Usage Audit** — If the user ran `/reprompt-optimize`, `/reprompt-optimize audit`, or asked to optimize their workspace/AI app **and** shell/Python tools are available:
   - Run the bundled read-only auditor script (never reads `config.json`, `.env`, or secrets):
     - Locate `scripts/audit_usage.py` relative to this plugin/skill directory (`../../scripts/audit_usage.py` or `scripts/audit_usage.py`).
     - Run: `python "<path-to-audit_usage.py>" "."` (add `--global` only if the user also wants their local Claude/Antigravity rules & skills directories audited).
   - Present a crisp report:
     - **Efficiency Grade** and **Fixed Overhead** (estimated tokens burned per turn and per 20-turn session).
     - **Top Usage Drains** found (exact files, lines, and estimated tokens).
     - **Prioritized Fixes** ranked by highest token savings first (e.g., adding `.claudeignore`, trimming bloated `CLAUDE.md`/`AGENTS.md`/`GEMINI.md` by moving reference details into on-demand skills, disabling unused MCP servers whose tool schemas burn tokens every turn).
   - Offer to apply safe, project-local improvements (such as generating `.claudeignore` or refactoring a bloated rule file), and wait for user approval before modifying any file.

3. **AI App Optimization Guide** — If the user ran `/reprompt-optimize guide`, asked how to save usage in Claude.ai / Claude Desktop / Claude Code / Antigravity, or has no local shell access:
   - Read [references/usage-playbook.md](./references/usage-playbook.md) and deliver only the sections relevant to the AI app(s) the user uses.

## Safety Guardrails

- **Never** read or edit `~/.gemini/config/config.json`, `.env`, API keys, or credentials.
- **Never** modify project files without showing the exact savings plan and getting user confirmation first.
- Keep your own report concise—a usage-saving tool should never waste tokens on walls of text.
