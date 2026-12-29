#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-antigravity}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

install_antigravity() {
  local dest="${HOME}/.gemini/config/plugins/reprompt"
  rm -rf "$dest"
  mkdir -p "$dest/scripts"
  cp "$REPO_ROOT/plugin.json" "$REPO_ROOT/README.md" "$REPO_ROOT/LICENSE" "$dest/"
  cp -R "$REPO_ROOT/assets" "$dest/assets"
  cp -R "$REPO_ROOT/skills" "$dest/skills"
  cp "$REPO_ROOT/scripts/audit_usage.py" "$dest/scripts/audit_usage.py"
  echo "[OK] Installed Reprompt plugin for Google Antigravity -> $dest"
  echo "     Use /reprompt or /reprompt-optimize in Antigravity."
}

install_claude_code() {
  local dest="${HOME}/.claude/skills"
  mkdir -p "$dest"
  rm -rf "$dest/reprompt" "$dest/reprompt-optimize"
  cp -R "$REPO_ROOT/skills/reprompt" "$dest/reprompt"
  cp -R "$REPO_ROOT/skills/reprompt-optimize" "$dest/reprompt-optimize"
  mkdir -p "$dest/reprompt-optimize/scripts"
  cp "$REPO_ROOT/scripts/audit_usage.py" "$dest/reprompt-optimize/scripts/audit_usage.py"
  echo "[OK] Installed Reprompt skills for Claude Code -> $dest"
  echo "     Tip: You can also install directly via Claude Code's plugin manager:"
  echo "       /plugin marketplace add devresu/reprompt"
  echo "       /plugin install reprompt@reprompt"
}

case "$TARGET" in
  antigravity)
    install_antigravity
    ;;
  claude-code)
    install_claude_code
    ;;
  all)
    install_antigravity
    install_claude_code
    ;;
  *)
    echo "Usage: bash install.sh [antigravity | claude-code | all]" >&2
    exit 1
    ;;
esac
