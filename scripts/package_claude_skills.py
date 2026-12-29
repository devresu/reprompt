#!/usr/bin/env python3
"""
Package Reprompt skills as Claude.ai / Claude Desktop uploadable .zip archives.

Claude.ai / Claude Desktop requires:
  1. The skill folder itself at the root of the .zip (e.g. reprompt/SKILL.md).
  2. Strict Agent Skills YAML frontmatter (no Claude Code-only extension keys
     such as argument-hint, allowed-tools, or disable-model-invocation).
"""

from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SKILLS_DIR = REPO_ROOT / "skills"
DIST_DIR = REPO_ROOT / "dist"

CLAUDE_CODE_ONLY_KEYS = {
    "argument-hint",
    "allowed-tools",
    "disable-model-invocation",
    "user-invocable",
    "context",
    "agent",
    "hooks",
}

FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)


def strip_extension_frontmatter(skill_md: str) -> str:
    """Strip Claude Code-only frontmatter keys while preserving valid YAML."""
    if not skill_md.startswith("---"):
        return skill_md
    parts = skill_md.split("---", 2)
    if len(parts) < 3:
        return skill_md

    fm_lines = parts[1].splitlines()
    kept_lines: list[str] = []
    skipping_block = False
    for line in fm_lines:
        if skipping_block:
            if line.startswith((" ", "\t")) or line.strip() == "":
                continue
            skipping_block = False
        m = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", line)
        if m and m.group(1) in CLAUDE_CODE_ONLY_KEYS:
            val = m.group(2).strip()
            if val in (">-", ">", "|-", "|", ""):
                skipping_block = True
            continue
        kept_lines.append(line)

    cleaned_fm = "\n".join(kept_lines).strip("\n")
    return f"---\n{cleaned_fm}\n---{parts[2]}"


def write_deterministic_entry(zf: zipfile.ZipFile, arcname: str, data: bytes) -> None:
    info = zipfile.ZipInfo(filename=arcname, date_time=FIXED_ZIP_TIME)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    zf.writestr(info, data)


def build_skill_zip(skill_name: str) -> Path:
    src_dir = SKILLS_DIR / skill_name
    if not (src_dir / "SKILL.md").is_file():
        raise FileNotFoundError(f"Missing SKILL.md in {src_dir}")

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_zip = DIST_DIR / f"{skill_name}.zip"

    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(src_dir.rglob("*")):
            if not file_path.is_file():
                continue
            rel = file_path.relative_to(src_dir).as_posix()
            arcname = f"{skill_name}/{rel}"
            if file_path.name == "SKILL.md":
                cleaned = strip_extension_frontmatter(file_path.read_text(encoding="utf-8"))
                write_deterministic_entry(zf, arcname, cleaned.encode("utf-8"))
            else:
                write_deterministic_entry(zf, arcname, file_path.read_bytes())

    return out_zip


def main() -> int:
    built: list[Path] = []
    for skill_dir in sorted(SKILLS_DIR.iterdir()):
        if skill_dir.is_dir() and (skill_dir / "SKILL.md").is_file():
            built.append(build_skill_zip(skill_dir.name))

    if not built:
        print("Error: no skills found to package.", file=sys.stderr)
        return 1

    for z in built:
        print(f"Built {z.relative_to(REPO_ROOT)} ({z.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
