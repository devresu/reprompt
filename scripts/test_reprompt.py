#!/usr/bin/env python3
"""
Automated verification suite for the Reprompt plugin.
Runs with Python 3 standard library only (zero external dependencies).
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import audit_usage  # noqa: E402
import package_claude_skills  # noqa: E402
import reprompt_hook  # noqa: E402

ANTIGRAVITY_ALLOWED_PLUGIN_FIELDS = {
    "name",
    "displayName",
    "version",
    "description",
    "logo",
    "suggestedPrompts",
    "author",
    "homepage",
    "repository",
    "disabled",
}


class RepromptPluginTests(unittest.TestCase):
    def test_antigravity_manifest(self) -> None:
        manifest_path = REPO_ROOT / "plugin.json"
        self.assertTrue(manifest_path.is_file(), "plugin.json must exist at repo root")
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(data["name"], "reprompt")
        self.assertEqual(data["displayName"], "Reprompt")
        unknown = set(data.keys()) - ANTIGRAVITY_ALLOWED_PLUGIN_FIELDS
        self.assertEqual(unknown, set(), f"Unexpected Antigravity plugin.json fields: {unknown}")

        logo_path = REPO_ROOT / data["logo"]
        self.assertTrue(logo_path.is_file(), f"Missing logo file: {logo_path}")
        self.assertIn("<svg", logo_path.read_text(encoding="utf-8"))

        prompts = data.get("suggestedPrompts", [])
        self.assertEqual(len(prompts), 3, "Recommended to ship exactly 3 suggestedPrompts")
        for p in prompts:
            self.assertTrue(isinstance(p, str) and p.strip())

    def test_claude_code_manifests(self) -> None:
        plugin_data = json.loads((REPO_ROOT / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        self.assertEqual(plugin_data["name"], "reprompt")
        self.assertTrue(plugin_data["description"])

        market_data = json.loads((REPO_ROOT / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8"))
        self.assertEqual(market_data["name"], "reprompt")
        self.assertTrue(market_data["plugins"])
        entry = market_data["plugins"][0]
        self.assertEqual(entry["name"], "reprompt")
        self.assertEqual(entry["source"], "./")

    def test_skills_frontmatter_and_structure(self) -> None:
        expected_skills = ["reprompt", "reprompt-optimize"]
        for skill_name in expected_skills:
            skill_md = REPO_ROOT / "skills" / skill_name / "SKILL.md"
            self.assertTrue(skill_md.is_file(), f"Missing {skill_md}")
            text = skill_md.read_text(encoding="utf-8")
            name, desc = audit_usage.extract_frontmatter_description(text)
            self.assertEqual(name, skill_name, f"Frontmatter name must match folder name '{skill_name}'")
            self.assertRegex(name, r"^[a-z0-9-]+$")
            self.assertTrue(len(desc) >= 30, f"Description too short for {skill_name}")
            self.assertLessEqual(
                audit_usage.estimate_tokens(f"{name}: {desc}"),
                90,
                f"Skill '{skill_name}' description should stay lean (< 90 est. tokens)",
            )

        # Ensure /reprompt enforces low-usage zero-tool rewrite & Old/Original vs. New gate
        reprompt_body = (REPO_ROOT / "skills" / "reprompt" / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("DO NOT execute the task yet", reprompt_body)
        self.assertIn("Zero extra tool calls", reprompt_body)
        self.assertIn("Original", reprompt_body)
        self.assertIn("New", reprompt_body)

    def test_pre_prompt_guard_hooks(self) -> None:
        agy_hooks = json.loads((REPO_ROOT / "hooks.json").read_text(encoding="utf-8"))
        self.assertIn("reprompt-low-usage-gate", agy_hooks)
        self.assertIn("PreInvocation", agy_hooks["reprompt-low-usage-gate"])

        cc_hooks = json.loads((REPO_ROOT / "hooks" / "hooks.json").read_text(encoding="utf-8"))
        self.assertIn("UserPromptSubmit", cc_hooks["hooks"])

        # Normal prompts -> empty dict (0 tokens)
        self.assertEqual(
            reprompt_hook.handle_payload({"invocationNum": 0, "lastUserInput": "fix login bug"}, "antigravity"),
            {},
        )
        self.assertEqual(
            reprompt_hook.handle_payload({"prompt": "fix login bug"}, "claude-code"),
            {},
        )
        # Debounced on invocationNum > 0
        self.assertEqual(
            reprompt_hook.handle_payload({"invocationNum": 1, "lastUserInput": "/reprompt fix bug"}, "antigravity"),
            {},
        )
        # /reprompt-optimize and /reprompt optimize must pass through untouched
        self.assertEqual(
            reprompt_hook.handle_payload({"invocationNum": 0, "lastUserInput": "/reprompt-optimize"}, "antigravity"),
            {},
        )
        self.assertEqual(
            reprompt_hook.handle_payload({"invocationNum": 0, "lastUserInput": "/reprompt optimize audit"}, "antigravity"),
            {},
        )
        # /reprompt triggers strict Antigravity PreInvocation schema
        agy_out = reprompt_hook.handle_payload(
            {"invocationNum": 0, "lastUserInput": "/reprompt fix my auth bug"}, "antigravity"
        )
        self.assertEqual(set(agy_out.keys()), {"injectSteps"})
        self.assertIn("ask_question", agy_out["injectSteps"][0]["systemMessage"]["systemMessage"])

        # /reprompt triggers strict Claude Code UserPromptSubmit schema
        cc_out = reprompt_hook.handle_payload({"prompt": "/reprompt fix my auth bug"}, "claude-code")
        self.assertEqual(cc_out["hookSpecificOutput"]["hookEventName"], "UserPromptSubmit")
        self.assertIn("Original", cc_out["hookSpecificOutput"]["additionalContext"])

        # End-to-end CLI stdin/stdout check
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "scripts" / "reprompt_hook.py"), "--platform", "antigravity"],
            input=json.dumps({"invocationNum": 0, "lastUserInput": "/reprompt make this better"}),
            capture_output=True,
            text=True,
            check=True,
        )
        parsed = json.loads(proc.stdout)
        self.assertIn("injectSteps", parsed)

    def test_no_always_on_rules_or_mcp_bloat(self) -> None:
        self.assertFalse((REPO_ROOT / "mcp_config.json").exists(), "Command-only plugin should not ship MCP server")
        self.assertFalse((REPO_ROOT / ".mcp.json").exists(), "Command-only plugin should not ship MCP server")
        self.assertFalse((REPO_ROOT / "rules").exists(), "Keep zero always-on rules for minimal token overhead")

    def test_claude_skill_zips(self) -> None:
        rc = package_claude_skills.main()
        self.assertEqual(rc, 0)
        for skill_name in ["reprompt", "reprompt-optimize"]:
            zip_path = REPO_ROOT / "dist" / f"{skill_name}.zip"
            self.assertTrue(zip_path.is_file(), f"Expected packaged zip: {zip_path}")
            with zipfile.ZipFile(zip_path, "r") as zf:
                names = zf.namelist()
                self.assertIn(f"{skill_name}/SKILL.md", names)
                for member in names:
                    self.assertTrue(
                        member.startswith(f"{skill_name}/"),
                        f"Zip entry must sit under top-level skill folder: {member}",
                    )
                zipped_skill = zf.read(f"{skill_name}/SKILL.md").decode("utf-8")
                fm = zipped_skill.split("---", 2)[1]
                for forbidden in package_claude_skills.CLAUDE_CODE_ONLY_KEYS:
                    self.assertIsNone(
                        re.search(rf"(?m)^{re.escape(forbidden)}:", fm),
                        f"Claude.ai zip must not contain Claude Code-only field '{forbidden}'",
                    )

    def test_usage_auditor_on_self_is_grade_a(self) -> None:
        report = audit_usage.audit_workspace(REPO_ROOT, include_global=False)
        self.assertEqual(report.grade, "A", f"Reprompt repo itself should be Grade A, got: {report}")
        self.assertEqual(report.mcp_servers_found, 0)
        self.assertLess(report.fixed_tokens_per_turn, 200)

    def test_usage_auditor_detects_bloat_and_skips_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Bloated CLAUDE.md (> 1500 tokens)
            (root / "CLAUDE.md").write_text("Always write thorough docs and verbose checklists. " * 260, encoding="utf-8")
            # Heavy dirs with no .claudeignore
            (root / "node_modules").mkdir()
            (root / "dist").mkdir()
            # Project .mcp.json with 5 servers
            (root / ".mcp.json").write_text(
                json.dumps({"mcpServers": {f"srv{i}": {"command": "echo", "env": {"API_KEY": "secret"}} for i in range(5)}}),
                encoding="utf-8",
            )
            # Secret files that must never be audited/read
            (root / "config.json").write_text('{"apiKey": "DO_NOT_READ"}', encoding="utf-8")
            (root / ".env").write_text("SECRET_TOKEN=DO_NOT_READ\n", encoding="utf-8")

            report = audit_usage.audit_workspace(root, include_global=False)
            self.assertIn(report.grade, {"D", "F"})
            self.assertEqual(report.mcp_servers_found, 5)
            categories = {f["category"] for f in report.findings}
            self.assertIn("always_on_rules", categories)
            self.assertIn("ignore_file", categories)
            self.assertIn("mcp_overhead", categories)
            self.assertIn("node_modules/", report.missing_ignore_entries)
            self.assertIn("dist/", report.missing_ignore_entries)

            # Verify CLI flags (--json and --suggest-ignore)
            proc_json = subprocess.run(
                [sys.executable, str(REPO_ROOT / "scripts" / "audit_usage.py"), str(root), "--json"],
                capture_output=True,
                text=True,
                check=True,
            )
            parsed = json.loads(proc_json.stdout)
            self.assertEqual(parsed["grade"], report.grade)
            self.assertNotIn("DO_NOT_READ", proc_json.stdout)

            proc_ign = subprocess.run(
                [sys.executable, str(REPO_ROOT / "scripts" / "audit_usage.py"), str(root), "--suggest-ignore"],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("node_modules/", proc_ign.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
