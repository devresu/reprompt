#!/usr/bin/env python3
"""
Lightweight pre-prompt guard hook for Reprompt (zero external dependencies).

Behavior:
  - Normal prompts: emits empty JSON `{}` (0 tokens added).
  - `/reprompt <text>` (NOT `/reprompt-optimize`): injects a tiny ~55-token
    guard before the model runs so it never wastes usage calling tools or
    executing the task before asking Old (Original) vs. New.

Supports:
  --platform antigravity   (PreInvocation hook, strict camelCase protojson)
  --platform claude-code   (UserPromptSubmit hook, hookSpecificOutput schema)
"""

from __future__ import annotations

import argparse
import json
import re
import sys

REPROMPT_TRIGGER_RE = re.compile(r"^\s*/reprompt(?:\s|$)", re.IGNORECASE)
OPTIMIZE_SUBCOMMAND_RE = re.compile(r"^\s*/reprompt\s+(?:optimize|audit)(?:\s|$)", re.IGNORECASE)

ANTIGRAVITY_GUARD = (
    "REPROMPT LOW-USAGE GATE: The user invoked /reprompt. Do NOT execute their task yet "
    "and do NOT call file, search, web, or shell tools. In one short, low-token reply: "
    "(1) refocus, deepen, and organize their prompt while preserving every concrete detail "
    "and constraint, (2) list 2-3 brief improvements, and (3) ask via ask_question whether "
    "to run the New prompt or their Old (Original) prompt (or Edit). Execute only after they choose."
)

CLAUDE_CODE_GUARD = (
    "Active command: /reprompt (low-usage rewrite mode). "
    "This turn is strictly for rewriting the prompt before execution—no file reads, searches, "
    "or shell tools are needed yet. Present a concise refocused, deeper, well-organized New prompt "
    "(preserving all paths, versions, and constraints), 2-3 short improvement bullets, and ask "
    "whether to run the New prompt, Old (Original) prompt, or Edit before proceeding."
)


def is_reprompt_command(text: str) -> bool:
    if not text or not REPROMPT_TRIGGER_RE.match(text):
        return False
    if OPTIMIZE_SUBCOMMAND_RE.match(text):
        return False
    return True


def handle_payload(payload: dict, platform: str) -> dict:
    if platform == "antigravity":
        # Fire only once per turn (invocationNum == 0) to prevent repeated injections.
        if payload.get("invocationNum", 0) != 0:
            return {}
        user_text = str(payload.get("lastUserInput") or "")
        if not is_reprompt_command(user_text):
            return {}
        return {
            "injectSteps": [
                {
                    "systemMessage": {
                        "systemMessage": ANTIGRAVITY_GUARD,
                    }
                }
            ]
        }

    if platform == "claude-code":
        user_text = str(payload.get("prompt") or "")
        if not is_reprompt_command(user_text):
            return {}
        return {
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": CLAUDE_CODE_GUARD,
            }
        }

    return {}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Reprompt low-usage pre-prompt guard hook.")
    parser.add_argument(
        "--platform",
        choices=["antigravity", "claude-code"],
        required=True,
        help="Host hook contract to emit.",
    )
    args = parser.parse_args(argv)

    raw = sys.stdin.read().strip()
    if not raw:
        print("{}")
        return 0
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            payload = {}
    except json.JSONDecodeError:
        payload = {}

    result = handle_payload(payload, args.platform)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
