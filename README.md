<p align="center">
  <img src="assets/logo.svg" width="76" height="76" alt="Reprompt logo" />
</p>

<h1 align="center">Reprompt</h1>

<p align="center">
  <strong>Refocus, deepen, organize, and losslessly compact AI prompts — cut massive usage without losing quality.</strong><br/>
  One GitHub repo plugin for <strong>Google Antigravity</strong>, <strong>Claude Code</strong>, and <strong>Claude (<code>claude.ai</code> &amp; Desktop)</strong>.
</p>

---

## Why Reprompt Doesn't Ruin AI Quality

Most "token savers" chop out file paths, negations, version numbers, or verification requirements — which causes wrong answers and **3× more rework turns**.

Reprompt is engineered around **Q-Lock (Quality-Lock Verification)**:

- **100% Sacred Anchor Preservation** — Every file path, URL, code symbol, CLI flag, version number, numeric limit, fenced code block, and hard constraint (`don't`, `never`, `without`, `must`, `only`) is verified after every rewrite. If any compression pass or optional API rewrite drops one, **Q-Lock restores it automatically**.
- **Lossless Log & Stack Pruning** — Real 50–85% savings come from noise, not cutting requirements: strips ANSI escape codes, repeated timestamps, duplicate log lines (`[×N]`), and repetitive `node_modules` / `node:internal` / vendor stack frames while keeping the error root and user-code frames verbatim.
- **No Fluff Inflation** — Simple prompts stay compact (zero 200-token generic persona boilerplate). Complex prompts get crisp structure (`Goal`, `Scope`, `Constraints`, `Done When`) to cut costly back-and-forth rework turns.
- **Zero Always-On Context Bloat** — No bloated always-on rules file, ultra-tight skill descriptions, and only **3 lean model-visible MCP tools** (`open_reprompt`, `reprompt`, `optimize`). Hooks emit **nothing (0 tokens)** on normal clean prompts.
- **Instant Local Engine (0 AI Tokens)** — Runs 100% locally and offline by default. Optional Bring-Your-Own-Key (`.env` / extension settings) supports Anthropic Haiku, Gemini Flash, or OpenAI-compatible endpoints (still Q-Lock verified).

### Measured Benchmark (Local Engine · 0 Tokens)

| Input | Mode | Before → After (est. tokens) | Q-Lock |
| --- | --- | --- | --- |
| Verbose rambling bug report | `compact` | 80 → 41 tok (**-49%**) | 100% (2/2) |
| Crash + 16 vendor frames + 25 repeated warnings | `compact` | 595 → 96 tok (**-84%**) | 100% (6/6) |
| Short clear bug fix | `full` | 11 → 27 tok (adds root-cause & verify guard, no bloat) | 100% (1/1) |

> Token counts are heuristic BPE estimates. `noisy_log` keeps `TypeError`, `src/server/auth.ts:42:17`, `src/server/routes.ts:19:9`, and `WARN retrying db pool... [×25]` intact.

---

## Platform Support

| Platform | Mini Icon / Trigger | Prompt Modes & Q-Lock | Usage Optimizer |
| --- | --- | --- | --- |
| **Claude (`claude.ai`)** | **Real mini icon button** injected directly inside the composer toolbar (`browser-extension/`) | In-place rewrite + Undo + popover | Live thread token meter + handoff summary prompt |
| **Claude Code** | `/reprompt`, `reprompt:` prefix hook, MCP `reprompt` / `optimize` | All 5 modes + Q-Lock | Read-only audit + lossless compressor + `.claudeignore` generator |
| **Google Antigravity** | **Sidebar & side-pane `+` mini widget** (`open_reprompt`), `/reprompt`, `reprompt:` hook | All 5 modes + Q-Lock + Attach/Send | Read-only audit (skips `config.json`!) + lossless compressor |
| **Claude Desktop** | MCP Server (`reprompt`, `optimize`, `open_reprompt` MCP App) | All 5 modes + Q-Lock | Read-only audit + lossless compressor |

> **Note on native composer bars:** Neither Google Antigravity nor Claude Desktop exposes an official plugin API to inject a button inside the native `[ + | Model | Permissions | mic | → ]` input strip (and Reprompt never patches app binaries). On `claude.ai`, the Chrome/Edge extension injects the mini icon directly inside the composer toolbar. On Antigravity, Reprompt mounts cleanly in the left sidebar and side-pane `+` menu alongside `/reprompt` and `reprompt:`.

---

## How to Install

Requires **Node.js 20+**. Runtime bundles (`dist/` and `browser-extension/dist/`) are prebuilt in the repo — **no `npm install` or build step required**.

### 1. Claude Code (direct from GitHub repo)

```text
/plugin marketplace add devresu/reprompt
/plugin install reprompt@reprompt
```

### 2. Google Antigravity (direct from GitHub repo)

**Windows (PowerShell):**

```powershell
git clone https://github.com/devresu/reprompt.git "$env:USERPROFILE\.gemini\config\plugins\reprompt"
```

**macOS / Linux:**

```bash
git clone https://github.com/devresu/reprompt.git ~/.gemini/config/plugins/reprompt
```

Or run the included non-destructive installer from a clone:

```powershell
# Windows (add -ClaudeDesktop to also register Claude Desktop MCP with a .bak backup)
.\install.ps1

# macOS / Linux (add --claude-desktop for Claude Desktop)
bash install.sh
```

After cloning, refresh or restart Antigravity if the new **Reprompt** entry does not yet appear in the sidebar or side-pane `+` menu.

### 3. Claude (`claude.ai` browser mini icon)

1. Download or clone `https://github.com/devresu/reprompt`.
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `browser-extension/` folder.
5. Open `claude.ai` — the mini monochrome Reprompt icon appears inside the chat composer bar.

### 4. Claude Desktop (optional MCP server)

Run `.\install.ps1 -ClaudeDesktop` (Windows) or `bash install.sh --claude-desktop` (macOS/Linux), or add manually to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "reprompt": {
      "command": "node",
      "args": ["/absolute/path/to/reprompt/dist/server.mjs"]
    }
  }
}
```

---

## How to Use

### Modes

| Mode | Best for | What it does |
| --- | --- | --- |
| `full` | Complex or rough drafts | Refocuses + adds only high-leverage verification/scope guards + organizes cleanly (keeps short asks compact) |
| `compact` | **Max Usage Saver** | Lossless compression: strips filler, hedges, repeated clauses, ANSI codes, duplicate logs, and vendor stack frames + Q-Lock |
| `refocus` | Rambling prompts | Cuts tangents and resolves self-corrections (`"actually wait no, do Y"`) upfront |
| `deepen` | High-stakes tasks | Surfaces intent-matched edge cases, failure modes, and verification checks without fluff |
| `organize` | Walls of text | Formats into clean `Objective`, `Context`, `Requirements`, `Constraints`, `Output` sections |

### Quick Triggers

- **On `claude.ai`:** Click the mini Reprompt icon in the composer bar to transform your draft in place (with **Undo**). **Shift+Click**, **right-click**, or click `▾` to switch modes, check visible thread token bloat, or insert a compact handoff summary prompt.
- **In Antigravity:** Open **Reprompt** from the left sidebar or side-pane **`+`** menu, type `/reprompt`, or prefix any message with `reprompt:` / `reprompt compact:`.
- **In Claude Code:** Type `/reprompt`, `/reprompt-optimize`, or prefix any prompt with `reprompt:` / `reprompt compact:`.
- **CLI (optional):**

```bash
node dist/cli.mjs "um hey fix the crash in src/auth.ts thanks" --mode compact
node dist/cli.mjs audit . --target all
node dist/cli.mjs compress CLAUDE.md
```

### Usage Optimizer (`/reprompt-optimize` or `optimize` tool)

Scans read-only (never edits files or reads `~/.gemini/config/config.json`) to report:

- Efficiency Grade (`A`–`D`) and estimated fixed tokens/turn
- Bloated always-on rules (`AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, plugin rules) with lossless compressed drafts
- Verbose skill frontmatter descriptions loaded on every turn
- Missing `.claudeignore` when `node_modules` / `dist` / `build` / `target` exist
- High MCP server counts driving recurring tool-schema overhead
- Estimated savings per 20-turn session

### Optional BYOK API Mode

Local mode is default and needs no key. To optionally use a fast API model (still Q-Lock verified):

- **CLI / MCP Server:** Copy `.env.example` to `.env` (gitignored) and set `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, or `OPENAI_API_KEY`.
- **`claude.ai` Extension:** Open the extension popup → **Settings & Optional BYOK API** (stored only in `chrome.storage.local`).

---

## Development & Tests

```bash
npm install
npm run icons     # regenerate monochrome PNG icons from scripts/generate_icons.py
npm run check     # tsc --noEmit + esbuild bundles + full unit/MCP/hook/CLI test suite
```

## License

MIT — see [LICENSE](LICENSE).
