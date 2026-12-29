#!/usr/bin/env python3
"""
Reprompt Usage Auditor (read-only, zero external dependencies).

Scans a project workspace (and optionally user Claude/Antigravity customization
directories) for recurring AI context/token overhead:
  - Always-on instruction files (CLAUDE.md, AGENTS.md, GEMINI.md, etc.)
  - Skill frontmatter description bloat (injected on every turn)
  - Missing .claudeignore when heavy build/dependency folders exist
  - MCP server counts in project manifests (names only; never reads secrets)

Safety:
  - Strictly read-only: never modifies, creates, or deletes files.
  - Never reads ~/.gemini/config/config.json, .env*, keys, or credentials.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

SKIP_DIRS = {
    ".git",
    "node_modules",
    "dist",
    "build",
    "target",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
    "vendor",
    "coverage",
    ".cache",
    ".turbo",
    ".parcel-cache",
    "out",
}

HEAVY_IGNORE_CANDIDATES = [
    ("node_modules", "node_modules/"),
    ("dist", "dist/"),
    ("build", "build/"),
    ("target", "target/"),
    (".next", ".next/"),
    (".nuxt", ".nuxt/"),
    (".venv", ".venv/"),
    ("venv", "venv/"),
    ("__pycache__", "__pycache__/"),
    ("vendor", "vendor/"),
    ("coverage", "coverage/"),
    (".cache", ".cache/"),
    ("package-lock.json", "package-lock.json"),
    ("pnpm-lock.yaml", "pnpm-lock.yaml"),
    ("yarn.lock", "yarn.lock"),
    ("Cargo.lock", "Cargo.lock"),
    ("uv.lock", "uv.lock"),
]

ALWAYS_ON_FILES = [
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.md",
    "GEMINI.md",
    ".cursorrules",
    ".github/copilot-instructions.md",
    ".claude/CLAUDE.md",
]

SECRET_FILENAMES = {
    "config.json",
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    "credentials.json",
    "secrets.json",
}


@dataclass
class Finding:
    category: str
    severity: str  # "high" | "medium" | "low"
    path: str
    est_tokens_per_turn: int
    summary: str
    recommendation: str


@dataclass
class AuditReport:
    target: str
    grade: str
    fixed_tokens_per_turn: int
    est_20_turn_tokens: int
    always_on_files: list[dict[str, Any]] = field(default_factory=list)
    skill_descriptions: list[dict[str, Any]] = field(default_factory=list)
    mcp_servers_found: int = 0
    missing_ignore_entries: list[str] = field(default_factory=list)
    findings: list[dict[str, Any]] = field(default_factory=list)


def estimate_tokens(text: str) -> int:
    """Fast heuristic BPE token estimate (conservative, no external deps)."""
    if not text:
        return 0
    words = len(text.split())
    char_est = len(text) / 4.0
    word_est = words * 1.33
    return max(1, int(round(max(char_est, word_est))))


def safe_read_text(path: Path, max_bytes: int = 512_000) -> str | None:
    if path.name.lower() in SECRET_FILENAMES or path.name.lower().startswith(".env"):
        return None
    try:
        if not path.is_file() or path.stat().st_size > max_bytes:
            return None
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def extract_frontmatter_description(text: str) -> tuple[str, str]:
    """Return (skill_name, description) from YAML frontmatter without PyYAML."""
    if not text.startswith("---"):
        return ("", "")
    parts = text.split("---", 2)
    if len(parts) < 3:
        return ("", "")
    fm = parts[1]
    name_match = re.search(r"(?m)^name:\s*(.+?)\s*$", fm)
    name = name_match.group(1).strip().strip("\"'") if name_match else ""

    # Match single-line or folded/block description
    lines = fm.splitlines()
    desc_lines: list[str] = []
    in_desc = False
    for line in lines:
        if not in_desc:
            m = re.match(r"^description:\s*(.*)$", line)
            if m:
                val = m.group(1).strip()
                if val in (">-", ">", "|-", "|", ""):
                    in_desc = True
                else:
                    desc_lines.append(val.strip("\"'"))
                    break
        else:
            if line.startswith((" ", "\t")) or line.strip() == "":
                desc_lines.append(line.strip())
            else:
                break
    return (name, " ".join(x for x in desc_lines if x).strip())


def count_mcp_servers_safely(path: Path) -> list[str]:
    """Count top-level server names in .mcp.json / mcp_config.json without reading values."""
    if path.name.lower() == "config.json":
        return []
    raw = safe_read_text(path, max_bytes=200_000)
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(data, dict):
        return []
    servers = data.get("mcpServers")
    if isinstance(servers, dict):
        return [str(k) for k in servers.keys()]
    return []


def collect_skill_files(root: Path, max_depth: int = 4) -> list[Path]:
    found: list[Path] = []
    candidate_bases = [
        root / "skills",
        root / ".agents" / "skills",
        root / ".agent" / "skills",
        root / ".claude" / "skills",
        root / ".agents" / "plugins",
    ]
    for base in candidate_bases:
        if not base.is_dir():
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            rel_depth = len(Path(dirpath).relative_to(base).parts)
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            if rel_depth > max_depth:
                dirnames[:] = []
                continue
            if "SKILL.md" in filenames:
                found.append(Path(dirpath) / "SKILL.md")
    return sorted(set(found))


def audit_workspace(target_dir: Path, include_global: bool = False) -> AuditReport:
    root = target_dir.resolve()
    findings: list[Finding] = []
    always_on_summary: list[dict[str, Any]] = []
    skill_summary: list[dict[str, Any]] = []
    total_fixed_tokens = 0

    # 1. Always-on instruction files in project
    rule_paths: list[Path] = [root / rel for rel in ALWAYS_ON_FILES]
    for extra_dir in [root / ".agents" / "rules", root / ".claude" / "rules", root / "rules"]:
        if extra_dir.is_dir():
            for md in sorted(extra_dir.glob("*.md")):
                rule_paths.append(md)

    seen_paths: set[Path] = set()
    for path in rule_paths:
        resolved = path.resolve()
        if resolved in seen_paths or not path.is_file():
            continue
        seen_paths.add(resolved)
        text = safe_read_text(path)
        if text is None:
            continue
        toks = estimate_tokens(text)
        lines = len(text.splitlines())
        rel = str(path.relative_to(root)) if path.is_relative_to(root) else str(path)
        always_on_summary.append({"path": rel, "lines": lines, "est_tokens": toks})
        total_fixed_tokens += toks

        if toks >= 1500:
            findings.append(
                Finding(
                    category="always_on_rules",
                    severity="high",
                    path=rel,
                    est_tokens_per_turn=toks,
                    summary=f"{rel} is ~{toks} tokens ({lines} lines) loaded on EVERY turn.",
                    recommendation=(
                        "Keep always-on rules under ~150 lines (~600-900 tokens). "
                        "Move detailed checklists/procedures into on-demand SKILL.md files."
                    ),
                )
            )
        elif toks >= 800:
            findings.append(
                Finding(
                    category="always_on_rules",
                    severity="medium",
                    path=rel,
                    est_tokens_per_turn=toks,
                    summary=f"{rel} is ~{toks} tokens ({lines} lines) injected every turn.",
                    recommendation="Trim repetitive examples or move task-specific sections into skills.",
                )
            )

    # 2. Skill frontmatter descriptions (always loaded as skill index)
    skill_files = collect_skill_files(root)
    if include_global:
        home = Path.home()
        for global_root in [home / ".claude", home / ".gemini" / "config"]:
            if global_root.is_dir():
                skill_files.extend(collect_skill_files(global_root, max_depth=4))
        # Also check global always-on rules (strictly skipping config.json)
        for g_rule in [home / ".claude" / "CLAUDE.md", home / ".gemini" / "GEMINI.md"]:
            if g_rule.is_file():
                text = safe_read_text(g_rule)
                if text:
                    toks = estimate_tokens(text)
                    lines = len(text.splitlines())
                    always_on_summary.append({"path": str(g_rule), "lines": lines, "est_tokens": toks})
                    total_fixed_tokens += toks
                    if toks >= 1200:
                        findings.append(
                            Finding(
                                category="global_rules",
                                severity="high",
                                path=str(g_rule),
                                est_tokens_per_turn=toks,
                                summary=f"Global rule {g_rule.name} adds ~{toks} tokens to EVERY chat in every project.",
                                recommendation="Move project- or domain-specific rules into on-demand skills.",
                            )
                        )

    total_skill_desc_tokens = 0
    for sf in sorted(set(skill_files)):
        text = safe_read_text(sf)
        if not text:
            continue
        name, desc = extract_frontmatter_description(text)
        desc_toks = estimate_tokens(f"{name}: {desc}")
        total_skill_desc_tokens += desc_toks
        rel = str(sf.relative_to(root)) if sf.is_relative_to(root) else str(sf)
        skill_summary.append({"name": name or sf.parent.name, "path": rel, "desc_tokens": desc_toks})
        if desc_toks > 90:
            findings.append(
                Finding(
                    category="skill_frontmatter",
                    severity="low",
                    path=rel,
                    est_tokens_per_turn=desc_toks,
                    summary=f"Skill '{name or sf.parent.name}' description is verbose (~{desc_toks} tokens/turn).",
                    recommendation="Tighten YAML frontmatter description to 1-2 sentences (~25-60 tokens).",
                )
            )
    total_fixed_tokens += total_skill_desc_tokens

    # 3. Missing .claudeignore for heavy directories / lockfiles
    existing_ignore_text = ""
    claudeignore = root / ".claudeignore"
    if claudeignore.is_file():
        existing_ignore_text = safe_read_text(claudeignore) or ""

    missing_ignore: list[str] = []
    for name_on_disk, ignore_pattern in HEAVY_IGNORE_CANDIDATES:
        if (root / name_on_disk).exists():
            bare = ignore_pattern.rstrip("/")
            if bare not in existing_ignore_text:
                missing_ignore.append(ignore_pattern)

    if missing_ignore:
        severity = "high" if not claudeignore.exists() and len(missing_ignore) >= 2 else "medium"
        findings.append(
            Finding(
                category="ignore_file",
                severity=severity,
                path=".claudeignore",
                est_tokens_per_turn=0,
                summary=(
                    f"{'Missing .claudeignore' if not claudeignore.exists() else '.claudeignore misses entries'} "
                    f"for heavy project paths: {', '.join(missing_ignore[:6])}"
                    + (f" (+{len(missing_ignore) - 6} more)" if len(missing_ignore) > 6 else "")
                ),
                recommendation="Add these entries to .claudeignore so searches and indexing skip generated/vendor files.",
            )
        )

    # 4. Project MCP servers (schema overhead estimate: ~650 tokens per server on average)
    mcp_names: list[str] = []
    for mcp_candidate in [root / ".mcp.json", root / "mcp_config.json", root / ".agents" / "mcp_config.json"]:
        if mcp_candidate.is_file():
            mcp_names.extend(count_mcp_servers_safely(mcp_candidate))
    mcp_count = len(set(mcp_names))
    if mcp_count > 0:
        est_mcp_toks = mcp_count * 650
        total_fixed_tokens += est_mcp_toks
        if mcp_count >= 4:
            findings.append(
                Finding(
                    category="mcp_overhead",
                    severity="high" if mcp_count >= 7 else "medium",
                    path=".mcp.json / mcp_config.json",
                    est_tokens_per_turn=est_mcp_toks,
                    summary=f"{mcp_count} project MCP server(s) declared (~{est_mcp_toks} est. schema tokens/turn).",
                    recommendation="Disable MCP servers not actively needed for this repo; each server's tool schemas load every turn.",
                )
            )

    # Calculate Efficiency Grade
    high_count = sum(1 for f in findings if f.severity == "high")
    med_count = sum(1 for f in findings if f.severity == "medium")
    if total_fixed_tokens <= 600 and high_count == 0 and med_count == 0:
        grade = "A"
    elif total_fixed_tokens <= 1500 and high_count == 0:
        grade = "B"
    elif total_fixed_tokens <= 3000 and high_count <= 1:
        grade = "C"
    elif total_fixed_tokens <= 6000:
        grade = "D"
    else:
        grade = "F"

    return AuditReport(
        target=str(root),
        grade=grade,
        fixed_tokens_per_turn=total_fixed_tokens,
        est_20_turn_tokens=total_fixed_tokens * 20,
        always_on_files=always_on_summary,
        skill_descriptions=skill_summary,
        mcp_servers_found=mcp_count,
        missing_ignore_entries=missing_ignore,
        findings=[asdict(f) for f in findings],
    )


def format_report(report: AuditReport) -> str:
    lines = [
        f"Reprompt Usage Audit — {report.target}",
        f"Efficiency Grade: {report.grade}",
        f"Estimated Fixed Overhead: ~{report.fixed_tokens_per_turn:,} tokens/turn (~{report.est_20_turn_tokens:,} tokens per 20-turn session)",
        "",
    ]

    if report.always_on_files:
        lines.append("Always-on instruction files:")
        for item in report.always_on_files:
            lines.append(f"  - {item['path']}: {item['lines']} lines (~{item['est_tokens']:,} tok/turn)")
        lines.append("")

    if report.skill_descriptions:
        total_desc = sum(s["desc_tokens"] for s in report.skill_descriptions)
        lines.append(
            f"Discovered skills: {len(report.skill_descriptions)} (frontmatter index ~{total_desc:,} tok/turn)"
        )
        lines.append("")

    if report.mcp_servers_found:
        lines.append(f"Project MCP servers detected: {report.mcp_servers_found}")
        lines.append("")

    if report.findings:
        lines.append("Findings & Recommended Fixes:")
        for idx, f in enumerate(report.findings, 1):
            lines.append(f"  {idx}. [{f['severity'].upper()}] {f['summary']}")
            lines.append(f"     Fix: {f['recommendation']}")
    else:
        lines.append("No major context bloat detected. Workspace is lean.")

    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Read-only AI usage and context-bloat auditor for Reprompt."
    )
    parser.add_argument("path", nargs="?", default=".", help="Workspace directory to audit (default: .)")
    parser.add_argument(
        "--global",
        dest="include_global",
        action="store_true",
        help="Also audit ~/.claude and ~/.gemini/config rules/skills (skips config.json and secrets).",
    )
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON output.")
    parser.add_argument(
        "--suggest-ignore",
        action="store_true",
        help="Print a suggested .claudeignore block for heavy paths detected in this workspace.",
    )
    args = parser.parse_args(argv)

    target = Path(args.path)
    if not target.is_dir():
        print(f"Error: directory not found: {target}", file=sys.stderr)
        return 2

    report = audit_workspace(target, include_global=args.include_global)

    if args.suggest_ignore:
        if report.missing_ignore_entries:
            print("# Suggested .claudeignore entries")
            for entry in report.missing_ignore_entries:
                print(entry)
        else:
            print("# No missing heavy directories detected for .claudeignore.")
        return 0

    if args.json:
        print(json.dumps(asdict(report), indent=2))
    else:
        print(format_report(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
