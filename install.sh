#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGY_DIR="${HOME}/.gemini/config/plugins/reprompt"
CLAUDE_DESKTOP=0

for arg in "$@"; do
  [[ "$arg" == "--claude-desktop" ]] && CLAUDE_DESKTOP=1
done

command -v node >/dev/null 2>&1 || { echo "Node.js 20+ is required on PATH." >&2; exit 1; }

if [[ ! -f "${REPO_ROOT}/dist/server.mjs" ]]; then
  (cd "${REPO_ROOT}" && npm install --no-audit --no-fund && npm run build)
fi

mkdir -p "${AGY_DIR}"
for item in plugin.json mcp_config.json hooks.json assets dist skills README.md; do
  if [[ -e "${REPO_ROOT}/${item}" ]]; then
    rm -rf "${AGY_DIR:?}/${item}"
    cp -R "${REPO_ROOT}/${item}" "${AGY_DIR}/${item}"
  fi
done
echo "[ok] Installed Antigravity plugin -> ${AGY_DIR}"

if [[ "${CLAUDE_DESKTOP}" -eq 1 ]]; then
  if [[ "$(uname)" == "Darwin" ]]; then
    CFG_PATH="${HOME}/Library/Application Support/Claude/claude_desktop_config.json"
  else
    CFG_PATH="${HOME}/.config/Claude/claude_desktop_config.json"
  fi
  mkdir -p "$(dirname "${CFG_PATH}")"
  [[ -f "${CFG_PATH}" ]] && cp "${CFG_PATH}" "${CFG_PATH}.bak"
  node -e '
    const fs = require("fs");
    const [cfgPath, serverPath] = process.argv.slice(1);
    const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, "utf8")) : {};
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers.reprompt = { command: "node", args: [serverPath] };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  ' "${CFG_PATH}" "${AGY_DIR}/dist/server.mjs"
  echo "[ok] Added Reprompt MCP to Claude Desktop (${CFG_PATH}, backup at .bak)"
fi

cat <<EOF

Claude Code        : /plugin marketplace add devresu/reprompt  then  /plugin install reprompt@reprompt
claude.ai (Chrome) : Load unpacked -> ${REPO_ROOT}/browser-extension
Antigravity        : Open Reprompt from left sidebar or side-pane '+' menu
EOF
