---
name: reprompt
description: >-
  Refocus, deepen, and organize a user's prompt before running it—then ask
  whether to run the Original or New prompt. Use when the user invokes /reprompt
  or asks to rewrite, refine, or sharpen their prompt before executing it.
argument-hint: "<your prompt> [--deep | --lean | --code | --write]"
license: MIT
---

# Reprompt

Upgrade a rough prompt into a focused, deeper, well-organized prompt—and **always let the user pick Original or New before doing the actual task**.

## Hard Rules

1. **Do NOT execute the task yet.** On `/reprompt`, your ONLY job in this turn is to analyze the prompt, regenerate an improved version, show what improved, and ask whether to run the **New** or **Original** prompt.
2. **Preserve 100% of concrete user details.** Never drop or alter file paths, filenames, URLs, code symbols, error messages, version numbers, numeric limits, tool/framework choices, or hard constraints (`don't`, `never`, `only`, `without`, `must`).
3. **Never hallucinate facts or hidden requirements.** Clarify intent, scope, edge cases, and verification criteria that naturally follow from what the user wants—do not invent fake APIs, files, or contradictory preferences.
4. **Scale proportionally—zero fluff.** Keep short, direct asks compact and punchy (never wrap a 10-word bug fix in 200 tokens of generic persona boilerplate). Give complex tasks clean structure (`Goal`, `Context`, `Requirements`, `Constraints`, `Done When`).
5. **Handle `/reprompt optimize ...`:** If the first word after `/reprompt` is `optimize` or `audit`, hand off to the `reprompt-optimize` skill.

## Step 1: Capture the Input & Mode

- Read the text after `/reprompt` (or `$ARGUMENTS`).
- If no prompt text was provided:
  - If the user's immediately preceding message is a draft prompt they want redone, use that.
  - Otherwise, reply in one short sentence asking them to paste the prompt they want to reprompt, and stop.
- Check for an optional leading or trailing mode flag (strip the flag from the prompt text):
  - *(default)* — Balanced refocus + deepen + organize.
  - `--deep` — Go deeper: surface edge cases, failure modes, trade-offs, and explicit verification criteria.
  - `--lean` — Max usage/token savings: strip all filler and repetition so the AI nails it in one turn with minimal tokens.
  - `--code` — Engineering focus: clarify files/stack, expected behavior, constraints, and build/test verification.
  - `--write` — Writing/analysis focus: clarify audience, goal, tone, structure, and deliverables.

For complex rewrites or examples, consult [references/prompt-patterns.md](./references/prompt-patterns.md) on demand.

## Step 2: Analyze & Regenerate

Silently analyze the original prompt:
- **Refocus:** Identify what the user is *actually* trying to accomplish. Cut tangents, filler, and self-corrections (e.g., `"actually wait, do Y instead of X"` → keep only Y).
- **Deepen:** Fill in structural clarity the user meant—exact goal, scope boundaries, important edge cases, and what "done" looks like—so the AI solves it accurately on the **first pass** (preventing expensive back-and-forth turns).
- **Organize:** Present the rewritten prompt cleanly so every requirement is scannable and unambiguous.

## Step 3: Show the Result & Ask (Original vs. New)

Present the regenerated prompt cleanly:

```markdown
### Reprompted

> <your regenerated prompt here — use a fenced markdown block if multi-section>

**What improved:**
- <concise bullet 1: how intent was refocused>
- <concise bullet 2: what depth/clarity/structure was added>
- <concise bullet 3: optional usage/token impact, e.g., prevents rework turns or cut filler>
```

Then **STOP and ask which version to run**:

- **If you have a structured choice tool** (such as `ask_question` in Google Antigravity or `AskUserQuestion` in Claude Code), call it with:
  - Question: `Which prompt would you like me to run?`
  - Options:
    1. `(Recommended) New — Run the reprompted version`
    2. `Original — Run my original prompt as-is`
    3. `Edit — Adjust the new prompt first`
- **Otherwise** (e.g., Claude.ai / Claude Desktop chat), end your message with:
  > **Run which prompt?** Reply **1** (`New`), **2** (`Original`), or **3** (`Edit` + what to change).

## Step 4: Execute the Chosen Prompt

Once the user replies:
- **New:** Execute the reprompted version immediately and completely.
- **Original:** Execute the user's original prompt verbatim.
- **Edit:** Apply their requested tweak, show the updated prompt, and confirm once more before executing.
