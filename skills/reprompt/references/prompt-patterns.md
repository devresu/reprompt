# Reprompt Patterns & Reference

Consult this reference only when handling messy, multi-part, or specialized prompts.

## Transformation Principles

1. **Resolve Self-Corrections**
   - Rough: `"make a login form with email and actually wait use magic link instead and don't add a password field"`
   - Refocused: `"Build a passwordless magic-link login flow (email input only, no password field)."`

2. **Proportional Structure**
   - **Short task (1–2 sentences):** Output 1 tight paragraph or 2–3 crisp bullets. Do not bloat.
   - **Complex task (feature, architecture, refactor, audit):** Use clean headings:
     - **Goal:** Single sentence stating the exact outcome.
     - **Context:** Stack, files, constraints, or starting state mentioned by the user.
     - **Requirements:** Numbered or bulleted deliverables.
     - **Constraints:** Explicit "do not" / boundaries / compatibility rules.
     - **Verification / Output:** What proves it works (tests, build check, output format).

3. **Zero-Hallucination Deepening**
   - Good deepening: Adding `"Handle invalid input and empty states, and verify the build/tests pass"` when the user asked to build a form or API endpoint.
   - Bad deepening: Inventing `"Use PostgreSQL 16 with Prisma and deploy to AWS Lambda"` when the user never mentioned any of those.

## Mode Cheatsheet

| Mode | Goal | Shape |
| :--- | :--- | :--- |
| *(default)* | Refocus + deepen + organize | Clean, right-sized prompt ready to get a complete answer in 1 turn |
| `--deep` | Maximum thoroughness | Adds explicit edge cases, failure modes, trade-offs, and acceptance criteria |
| `--lean` | Minimum token burn | Cuts filler, hedging, duplicate phrasing, and noise while keeping 100% of specifics |
| `--code` | Reliable engineering output | Emphasizes root cause, exact scope, non-breaking constraints, and verification |
| `--write` | Crisp writing / strategy | Clarifies audience, thesis, structure, tone, and length target |

## Before / After Examples

### Example 1 — Rough Engineering Ask (Default)
- **Original:** `hey can u fix the auth bug where users get logged out when they refresh the page in nextjs? i think its something with cookies or middleware idk just fix it and dont break oauth`
- **Reprompted:**
  > **Goal:** Fix the Next.js authentication bug where users are logged out on page refresh.
  > **Investigation Scope:** Inspect cookie handling (flags, expiry, domain/path, server vs. client reads) and Next.js middleware session refresh logic to find the root cause.
  > **Constraints:**
  > - Keep existing OAuth sign-in flows intact.
  > - Fix the underlying cause rather than adding a workaround.
  > **Done When:** Refreshing an authenticated page preserves the session, OAuth still works, and the build/typecheck passes.

### Example 2 — Token-Heavy Draft (`--lean`)
- **Original:** `um hi so basically I was wondering if you could maybe help me take a look at src/utils/parser.ts because whenever I pass an empty string or null it crashes with TypeError and I really don't want to change the function signature because other files depend on it, thanks so much!`
- **Reprompted:**
  > Fix `TypeError` on empty string / `null` input in `src/utils/parser.ts` without changing the function signature. Add a regression test for both inputs.
