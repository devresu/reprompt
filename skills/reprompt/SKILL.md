---
name: reprompt
description: >-
  Lightweight prompt refocuser: rewrites your prompt to be clearer, deeper, and
  better organized with minimal token usage, then asks whether to run the New or
  Old (Original) prompt. Use on /reprompt or when asked to refine a prompt first.
argument-hint: "<your prompt> [--deep | --lean | --code | --write]"
license: MIT
---

# Reprompt (Low-Usage Mode)

Refocus, deepen, and organize the user's prompt in **one fast, minimal-token reply**—then ask whether to run the **New** or **Old (Original)** prompt.

## Strict Rules

1. **DO NOT execute the task yet.** Only rewrite the prompt and ask which version to run.
2. **Zero extra tool calls.** Do NOT read files, search the codebase, browse the web, or run shell commands during `/reprompt`—this keeps AI usage very low. (Only call a choice-picker tool like `ask_question` / `AskUserQuestion` if available.)
3. **Keep 100% of concrete user details.** Preserve every file path, name, URL, error message, version number, and hard constraint (`don't`, `never`, `only`, `without`, `must`). Never invent contradictory requirements.
4. **Stay lean and proportional.** Short asks stay short and punchy (no boilerplate filler). Complex asks get crisp structure (`Goal`, `Scope`, `Requirements`, `Constraints`, `Done When`).
5. **Route `/reprompt optimize` or `/reprompt audit`:** Hand off to `reprompt-optimize`.

## Flow

1. **Read the prompt** after `/reprompt` (or `$ARGUMENTS`). If empty, use the user's immediately preceding message; if none exists, ask in one short line for the prompt and stop.
   - Optional flags (strip from prompt): `--deep` (extra edge cases & verification), `--lean` (minimum tokens), `--code` (engineering focus), `--write` (writing focus).
2. **Refocus, deepen & organize** in one pass: resolve tangents/self-corrections, clarify real intent and "done" criteria so the AI nails it on the first try.
3. **Reply concisely:**
   - **New Prompt** (clean blockquote or markdown code block).
   - **Improved:** 2–3 short bullets (one line each).
4. **Ask Old vs. New and STOP:**
   - With `ask_question` (Antigravity) or `AskUserQuestion` (Claude Code):
     - Question: `Run the New prompt or your Old (Original) prompt?`
     - Options:
       1. `(Recommended) New — Run the reprompted version`
       2. `Old (Original) — Run my original prompt as-is`
       3. `Edit — Tweak the new prompt first`
   - Otherwise (Claude.ai / Claude Desktop):
     > **Run which prompt?** Reply **1** (`New`), **2** (`Old / Original`), or **3** (`Edit` + changes).
5. **After the user picks:** Immediately execute the **New** prompt, the **Old (Original)** prompt verbatim, or apply their **Edit** and confirm once more.
