# AI App Usage-Saving Playbook

Real token & rate-limit savings come from four multipliers: **(1) fixed per-turn context overhead**, **(2) conversation length**, **(3) wasted rework turns**, and **(4) model tier selection**.

---

## 1. Google Antigravity

- **Trim always-on rules (`AGENTS.md`, `GEMINI.md`):** Every line in an always-on rule is re-sent on *every* turn. Keep always-on rules short and high-signal; move bulky checklists, templates, or runbooks into **Skills** (`skills/<name>/SKILL.md`), which use progressive disclosure (0 body tokens until invoked).
- **Disable unused MCP servers & plugins:** Each enabled MCP server injects tool definitions into context. Turn off servers/plugins you aren't using for the current task from **Customizations / Plugins**.
- **Use `/compact` on long sessions:** When a conversation gets long or switches sub-tasks, run `/compact`—or start a fresh chat for unrelated work—so old tool outputs stop being re-sent every turn.
- **Right-size your model:** Use faster/lighter models for quick lookups, formatting, and small edits; save frontier/high-reasoning models for complex architecture, debugging, and planning.
- **One-shot with `/reprompt`:** Spending 1 quick `/reprompt` to clarify scope and constraints prevents 3–5 back-and-forth correction turns (which multiply total session input tokens).

---

## 2. Claude Code

- **Add a `.claudeignore` file:** Exclude `node_modules/`, `dist/`, `build/`, `target/`, `.next/`, `.venv/`, `coverage/`, lockfiles, and binary assets so Claude Code doesn't waste tokens scanning or grepping generated files.
- **Keep `CLAUDE.md` lean (< 150 lines):** Put only universal commands, architecture invariants, and style rules in `CLAUDE.md`. Move specialized workflows into `.claude/skills/` so they load on demand.
- **Use `/clear` and `/compact` aggressively:**
  - `/clear` when moving to a new unrelated task (resets context cost to near zero).
  - `/compact <focus>` mid-task when context grows large, telling Claude what to preserve.
- **Audit MCP servers (`/mcp`):** Disconnect idle MCP servers—a single chatty MCP server can add 3,000–15,000 fixed tokens to every turn.
- **Match model to task (`/model`):** Use Sonnet/Haiku for routine edits, tests, and search; reserve Opus for hard design or root-cause debugging.
- **Point directly to files:** Passing exact file paths or line ranges beats open-ended repo exploration.

---

## 3. Claude.ai & Claude Desktop

- **Start a new chat per topic:** Every reply re-reads the entire conversation history. A 40-message chat costs far more usage per message than four 10-message chats.
- **Use Claude Projects smartly:** Upload only the files relevant to your current task—every attached Project Knowledge file eats context budget. Remove outdated drafts from Project Knowledge.
- **Use Concise response style or explicit output bounds:** Ask for exact deliverables (e.g., `"Return only the updated function + 3-bullet explanation"`) to cut output tokens and speed up turns.
- **Turn off unused Integrations / Connectors / Web Search** when doing pure writing, refactoring, or offline reasoning—extra tool definitions consume context on every turn.
- **Pre-clean giant logs before pasting:** Run `/reprompt-optimize compact` or strip repeated timestamps/vendor frames before pasting stack traces into chat.
- **Batch related questions into one structured message** instead of sending 5 tiny follow-up messages (each tiny message re-sends the whole thread!).
