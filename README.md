<p align="center">
  <img src="assets/logo.svg" width="76" height="76" alt="Reprompt icon" />
</p>

<h1 align="center">Reprompt</h1>

<p align="center">
  <strong>Command-only AI plugin that refocusses, deepens, and organizes your prompt with <code>/reprompt</code> — then lets you pick Original or New before running — plus <code>/reprompt-optimize</code> to save AI usage.</strong><br/>
  Built for <strong>Google Antigravity</strong>, <strong>Claude Code</strong>, and <strong>Claude (Claude.ai &amp; Claude Desktop)</strong>.
</p>

---

## What It Does

Reprompt is **not an app and has no UI bloat** — just two lightweight slash commands (with a crisp mini icon for plugin/command menus) and **zero always-on context overhead**:

1. **`/reprompt <your rough prompt>`** — Analyzes what you're *actually* trying to accomplish, resolves tangents and self-corrections, deepens clarity (scope, constraints, edge cases, expected output), and organizes your prompt cleanly — while preserving 100% of your file paths, error messages, version numbers, and `"don't / never / only"` rules.
   - **Ultra-low AI usage:** Runs in **one lightweight single-pass reply with zero file/search/shell tool calls**, guarded by a zero-bloat pre-prompt hook (0 tokens on normal prompts) in Google Antigravity and Claude Code.
   - **Never runs the task prematurely:** Always asks whether to run the **New** prompt, your **Old (Original)** prompt, or **Edit** it first.
2. **`/reprompt-optimize`** — Cuts real AI token and rate-limit burn by:
   - **Auditing your workspace** (`scripts/audit_usage.py`, read-only, zero dependencies) for bloated `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` files, verbose skill descriptions, missing `.claudeignore`, and heavy MCP server counts — with an Efficiency Grade (`A`–`F`) and exact per-turn token estimates.
   - **Losslessly compressing** long drafts or noisy stack traces/logs (deduplicating repeated lines and vendor frames while keeping every error, path, and constraint intact).
   - **Optimizing your AI app** with concrete settings for Claude.ai / Claude Desktop, Claude Code, and Google Antigravity.

---

## Example: How `/reprompt` Works

**You type:**

```text
/reprompt hey can u fix the auth bug where users get logged out when they refresh in nextjs? i think its cookies or middleware idk just fix it and dont break oauth
```

**Reprompt replies (without running the task yet):**

> ### Reprompted
>
> **Goal:** Fix the Next.js authentication bug where users are logged out on page refresh.  
> **Scope:** Inspect cookie configuration (flags, expiry, domain/path, server vs. client reads) and Next.js middleware session refresh logic to identify the root cause.  
> **Constraints:**
> - Keep existing OAuth sign-in flows working without regressions.
> - Fix the underlying cause rather than adding a workaround.
>
> **Done When:** Refreshing an authenticated page preserves the session, OAuth still works, and build/type checks pass.
>
> **What improved:**
> - Clarified the exact goal and investigation focus (cookies + middleware).
> - Preserved your hard constraint (`don't break OAuth`) and added clear verification criteria so the AI nails it in one pass instead of multiple rework turns.
>
> **Which prompt would you like me to run?**
> 1. **New** *(Recommended)* — Run the reprompted version
> 2. **Original** — Run your original prompt as-is
> 3. **Edit** — Adjust the new prompt first

Once you pick **New** or **Original**, the AI immediately runs that exact prompt.

---

## How to Install

### 1. Google Antigravity

**Option A — Clone directly into Antigravity's plugins folder:**

Windows (PowerShell):
```powershell
git clone https://github.com/devresu/reprompt.git "$env:USERPROFILE\.gemini\config\plugins\reprompt"
```

macOS / Linux:
```bash
git clone https://github.com/devresu/reprompt.git ~/.gemini/config/plugins/reprompt
```

**Option B — Use the installer script from a local clone:**

```powershell
# Windows (PowerShell)
.\install.ps1 -Target antigravity
```
```bash
# macOS / Linux
bash install.sh antigravity
```

Antigravity automatically discovers the plugin and its mini icon (`assets/logo.svg`). Open **Plugins → Reprompt** if you want to verify or toggle it (if the plugin list UI hasn't refreshed yet, reload or restart Antigravity).

---

### 2. Claude Code

**Option A — Native Claude Code Plugin Manager (recommended):**

Run inside Claude Code:
```text
/plugin marketplace add devresu/reprompt
/plugin install reprompt@reprompt
```

**Option B — Install skills locally via script:**

```powershell
# Windows (PowerShell)
.\install.ps1 -Target claude-code
```
```bash
# macOS / Linux
bash install.sh claude-code
```

*(Pass `-Target all` / `bash install.sh all` to install for both Antigravity and Claude Code at once.)*

---

### 3. Claude (Claude.ai & Claude Desktop)

**Option A — Upload as Claude Skills (recommended):**

1. In Claude.ai or Claude Desktop, go to **Settings → Capabilities** and make sure **Code Execution and File Creation** (Skills) is enabled.
2. Go to **Customize → Skills** (or **Plugins**), click **`+` → Create skill → Upload a skill**.
3. Upload the ready-to-use zip files from [`dist/`](dist/):
   - [`dist/reprompt.zip`](dist/reprompt.zip)
   - [`dist/reprompt-optimize.zip`](dist/reprompt-optimize.zip)
4. Toggle both skills **On** and start a new chat.

**Option B — Copy-Paste into Claude Preferences or a Project (no upload needed):**

Copy the compact prompt block in [`claude-web/instructions.md`](claude-web/instructions.md) and paste it into:
- **Settings → Profile → Personal preferences** (works across all chats), or
- Any **Claude Project → Project instructions**.

---

## How to Use

### `/reprompt` Modes

| Command | What it does |
| :--- | :--- |
| `/reprompt <prompt>` | Balanced refocus + deepen + organize, then asks **New** vs **Original** |
| `/reprompt --deep <prompt>` | Adds deeper edge cases, failure modes, trade-offs, and verification criteria |
| `/reprompt --lean <prompt>` | Maximum token savings — tightest phrasing that still gets a 1-turn answer |
| `/reprompt --code <prompt>` | Engineering focus — scope, files/stack, constraints, and build/test checks |
| `/reprompt --write <prompt>` | Writing/strategy focus — audience, tone, structure, and deliverables |

> **Tip:** You can also type `/reprompt` by itself right after a rough message to refine your previous message.

### `/reprompt-optimize` Modes

| Command | What it does |
| :--- | :--- |
| `/reprompt-optimize` | Audits your workspace for AI token waste (bloated rules, missing `.claudeignore`, verbose skills, MCP overhead) and gives a graded fix plan |
| `/reprompt-optimize compact <draft or log>` | Losslessly compresses a long prompt or noisy stack trace/log, shows token savings, and asks **Optimized** vs **Original** |
| `/reprompt-optimize guide` | Gives a tailored usage-saving checklist for Claude.ai / Claude Desktop, Claude Code, and Google Antigravity |

### Standalone Audit Script (Optional)

You can also run the zero-dependency Python 3 auditor directly anytime (strictly read-only; never reads `config.json` or `.env`):

```bash
python scripts/audit_usage.py .
python scripts/audit_usage.py . --global
python scripts/audit_usage.py . --suggest-ignore
```

---

## Verify Locally

```bash
python scripts/package_claude_skills.py
python scripts/test_reprompt.py
```

## License

MIT — see [LICENSE](LICENSE).
