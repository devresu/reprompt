import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getGuidesForTarget, RECOMMENDED_CLAUDEIGNORE } from '../core/optimizer-guides.js';
import { compressContextDocument } from '../core/reprompter.js';
import { measureText } from '../core/tokenizer.js';
import type { AuditedFile, AuditFinding, TargetApp, UsageAuditReport } from '../core/types.js';

const MAX_FILE_READ_BYTES = 512 * 1024;
const ESTIMATED_TOKENS_PER_MCP_SERVER = 750; // typical schema overhead for 4-6 tools

function safeReadText(filePath: string): { content: string; bytes: number } | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_FILE_READ_BYTES) {
      return { content: '', bytes: stat.size };
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return { content, bytes: stat.size };
  } catch {
    return null;
  }
}

function safeListDir(dirPath: string): string[] {
  try {
    return fs.readdirSync(dirPath);
  } catch {
    return [];
  }
}

function extractFrontmatterDescription(md: string): string {
  const fm = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return '';
  const body = fm[1];
  const blockMatch = body.match(/^description:\s*[>|]-?\s*\r?\n((?:[ \t]+.+\r?\n?)+)/m);
  if (blockMatch) return blockMatch[1].replace(/^[ \t]+/gm, '').trim();
  const inlineMatch = body.match(/^description:\s*(.+)$/m);
  if (inlineMatch) return inlineMatch[1].replace(/^["']|["']$/g, '').trim();
  return '';
}

function countMcpServers(jsonPath: string): number {
  const read = safeReadText(jsonPath);
  if (!read || !read.content) return 0;
  try {
    const parsed = JSON.parse(read.content) as { mcpServers?: Record<string, unknown> };
    if (parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null) {
      return Object.keys(parsed.mcpServers).length;
    }
    return 0;
  } catch {
    return 0;
  }
}

function addFileIfExists(
  files: AuditedFile[],
  filePath: string,
  label: string,
  category: AuditedFile['category'],
  loadedEveryTurn: boolean,
  notes?: string,
): number {
  const read = safeReadText(filePath);
  if (!read) return 0;
  const estTokens = read.content
    ? measureText(read.content).estimatedTokens
    : Math.round(read.bytes / 3.8);
  files.push({
    path: filePath,
    label,
    category,
    bytes: read.bytes,
    estimatedTokens: estTokens,
    loadedEveryTurn,
    notes,
  });
  return estTokens;
}

function scanSkillsDir(
  dirPath: string,
  labelPrefix: string,
  app: TargetApp,
  files: AuditedFile[],
  findings: AuditFinding[],
): number {
  let fixedTokens = 0;
  for (const entry of safeListDir(dirPath)) {
    const skillMd = path.join(dirPath, entry, 'SKILL.md');
    const read = safeReadText(skillMd);
    if (!read || !read.content) continue;
    const desc = extractFrontmatterDescription(read.content);
    const descTokens = desc ? measureText(desc).estimatedTokens : 0;
    const bodyTokens = measureText(read.content).estimatedTokens;
    fixedTokens += descTokens;

    files.push({
      path: skillMd,
      label: `${labelPrefix}/${entry}`,
      category: 'skill',
      bytes: read.bytes,
      estimatedTokens: bodyTokens,
      loadedEveryTurn: false,
      notes: descTokens > 0 ? `Frontmatter description ~${descTokens} est. tokens loaded for matching` : undefined,
    });

    if (descTokens > 85) {
      const savings = Math.max(20, descTokens - 55);
      findings.push({
        id: `skill-desc-${entry}`,
        app,
        severity: 'low',
        title: `Verbose skill description: ${entry}`,
        detail: `Skill frontmatter description is ~${descTokens} est. tokens (recommended: 25–55 tokens). Skill descriptions sit in context for routing on every turn.`,
        file: skillMd,
        currentTokens: descTokens,
        estimatedSavingsTokens: savings,
        action: 'Shorten the YAML description to 1–2 tight trigger sentences and keep detailed instructions in SKILL.md body.',
      });
    }
  }
  return fixedTokens;
}

export function auditUsage(options: {
  workspacePath?: string;
  target?: TargetApp;
  homeDir?: string;
} = {}): UsageAuditReport {
  const target: TargetApp = options.target ?? 'all';
  const workspacePath = path.resolve(options.workspacePath || process.cwd());
  const home = options.homeDir || os.homedir();
  const files: AuditedFile[] = [];
  const findings: AuditFinding[] = [];
  const notes: string[] = [];

  let fixedTokensPerTurn = 0;
  let mcpServerCount = 0;

  const includeAgy = target === 'all' || target === 'antigravity';
  const includeClaudeCode = target === 'all' || target === 'claude-code';
  const includeClaude = target === 'all' || target === 'claude';

  // 1. Workspace rule/context files (read-only).
  const contextCandidates: Array<{ rel: string; label: string; app: TargetApp; maxRecommended: number }> = [];
  if (includeAgy) {
    contextCandidates.push(
      { rel: 'AGENTS.md', label: 'Workspace AGENTS.md', app: 'antigravity', maxRecommended: 900 },
      { rel: 'GEMINI.md', label: 'Workspace GEMINI.md', app: 'antigravity', maxRecommended: 900 },
    );
  }
  if (includeClaudeCode) {
    contextCandidates.push(
      { rel: 'CLAUDE.md', label: 'Workspace CLAUDE.md', app: 'claude-code', maxRecommended: 1200 },
      { rel: '.claude/CLAUDE.md', label: 'Workspace .claude/CLAUDE.md', app: 'claude-code', maxRecommended: 1200 },
    );
  }

  for (const cand of contextCandidates) {
    const full = path.join(workspacePath, cand.rel);
    const tokens = addFileIfExists(files, full, cand.label, 'rules', true, 'Loaded into every session in this workspace');
    if (tokens > 0) {
      fixedTokensPerTurn += tokens;
      if (tokens > cand.maxRecommended) {
        const read = safeReadText(full);
        const compressed = read?.content ? compressContextDocument(read.content) : null;
        const estSavings = compressed && compressed.savedTokens > 40
          ? compressed.savedTokens
          : Math.round(tokens * 0.3);
        findings.push({
          id: `rules-bloat-${cand.rel}`,
          app: cand.app,
          severity: tokens > cand.maxRecommended * 2 ? 'high' : 'medium',
          title: `Large always-on rules file: ${cand.rel} (~${tokens} est. tokens)`,
          detail: `${cand.rel} loads on every single turn. Keeping it under ~${cand.maxRecommended} tokens and moving long recipes into on-demand skills cuts recurring usage sharply.`,
          file: full,
          currentTokens: tokens,
          estimatedSavingsTokens: estSavings,
          action: 'Compress prose/duplicates with Reprompt and move step-by-step guides or reference tables into SKILL.md files.',
          copyableFix: compressed && compressed.savedTokens > 40 ? compressed.compressed.slice(0, 1800) : undefined,
        });
      }
    }
  }

  // Workspace .agents/rules/*.md and .agents/skills/*
  if (includeAgy) {
    const wsRulesDir = path.join(workspacePath, '.agents', 'rules');
    for (const file of safeListDir(wsRulesDir)) {
      if (!file.endsWith('.md')) continue;
      const full = path.join(wsRulesDir, file);
      const tokens = addFileIfExists(files, full, `Workspace rule ${file}`, 'rules', true);
      fixedTokensPerTurn += tokens;
      if (tokens > 600) {
        findings.push({
          id: `ws-rule-${file}`,
          app: 'antigravity',
          severity: 'medium',
          title: `Heavy workspace rule: .agents/rules/${file} (~${tokens} est. tokens)`,
          detail: 'Always-on rules add fixed token cost to every model call in this repo.',
          file: full,
          currentTokens: tokens,
          estimatedSavingsTokens: Math.round(tokens * 0.35),
          action: 'Switch trigger to model_decision or move lengthy workflows into a skill.',
        });
      }
    }
    fixedTokensPerTurn += scanSkillsDir(path.join(workspacePath, '.agents', 'skills'), 'workspace-skill', 'antigravity', files, findings);
  }

  // Workspace Claude Code skills + .mcp.json + .claudeignore
  if (includeClaudeCode) {
    fixedTokensPerTurn += scanSkillsDir(path.join(workspacePath, '.claude', 'skills'), 'claude-skill', 'claude-code', files, findings);

    const wsMcp = path.join(workspacePath, '.mcp.json');
    const wsMcpCount = countMcpServers(wsMcp);
    if (wsMcpCount > 0) {
      const tokens = addFileIfExists(files, wsMcp, 'Workspace .mcp.json', 'mcp', true, `${wsMcpCount} MCP server(s)`);
      mcpServerCount += wsMcpCount;
      fixedTokensPerTurn += tokens + wsMcpCount * ESTIMATED_TOKENS_PER_MCP_SERVER;
    }

    const claudeIgnorePath = path.join(workspacePath, '.claudeignore');
    const hasHeavyDirs = ['node_modules', 'dist', 'build', 'target', '.next'].some((d) =>
      fs.existsSync(path.join(workspacePath, d)),
    );
    if (hasHeavyDirs && !fs.existsSync(claudeIgnorePath)) {
      findings.push({
        id: 'missing-claudeignore',
        app: 'claude-code',
        severity: 'medium',
        title: 'Missing .claudeignore with build/dependency folders present',
        detail: 'Heavy folders (node_modules/dist/build/target) exist in this workspace without a .claudeignore file, increasing the risk of reading large generated files.',
        file: claudeIgnorePath,
        currentTokens: 0,
        estimatedSavingsTokens: 600,
        action: 'Add a concise .claudeignore so searches and context loading skip generated artifacts.',
        copyableFix: RECOMMENDED_CLAUDEIGNORE,
      });
    }
  }

  // 2. Global Antigravity customizations (NEVER read ~/.gemini/config/config.json!).
  if (includeAgy) {
    const agyPluginsDir = path.join(home, '.gemini', 'config', 'plugins');
    const pluginDirs = safeListDir(agyPluginsDir);
    if (pluginDirs.length > 0) {
      notes.push(`Found ${pluginDirs.length} user plugin director${pluginDirs.length === 1 ? 'y' : 'ies'} in ~/.gemini/config/plugins (config.json intentionally NOT read for security).`);
    }
    for (const pDir of pluginDirs) {
      const fullPlugin = path.join(agyPluginsDir, pDir);
      const pluginMcpPath = path.join(fullPlugin, 'mcp_config.json');
      const count = countMcpServers(pluginMcpPath);
      if (count > 0) {
        mcpServerCount += count;
        fixedTokensPerTurn += count * ESTIMATED_TOKENS_PER_MCP_SERVER;
        addFileIfExists(files, pluginMcpPath, `Plugin ${pDir} MCP`, 'mcp', true, `${count} MCP server(s) (if plugin enabled)`);
      }
      const pluginRule = path.join(fullPlugin, 'rules', 'AGENTS.md');
      const rTok = addFileIfExists(files, pluginRule, `Plugin ${pDir} AGENTS.md`, 'rules', true);
      fixedTokensPerTurn += rTok;
      if (rTok > 500) {
        findings.push({
          id: `plugin-rule-${pDir}`,
          app: 'antigravity',
          severity: 'medium',
          title: `Large always-on rule in plugin "${pDir}" (~${rTok} est. tokens)`,
          detail: 'Plugin rules/AGENTS.md loads unconditionally whenever the plugin is enabled.',
          file: pluginRule,
          currentTokens: rTok,
          estimatedSavingsTokens: Math.round(rTok * 0.4),
          action: 'Move detailed guidance into the plugin SKILL.md so it loads progressively on demand.',
        });
      }
      fixedTokensPerTurn += scanSkillsDir(path.join(fullPlugin, 'skills'), `plugin:${pDir}`, 'antigravity', files, findings);
    }

    const userMcpPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
    const userMcpCount = countMcpServers(userMcpPath);
    if (userMcpCount > 0) {
      mcpServerCount += userMcpCount;
      fixedTokensPerTurn += userMcpCount * ESTIMATED_TOKENS_PER_MCP_SERVER;
      addFileIfExists(files, userMcpPath, 'Global Antigravity mcp_config.json', 'mcp', true, `${userMcpCount} MCP server(s)`);
    }

    fixedTokensPerTurn += scanSkillsDir(path.join(home, '.gemini', 'config', 'skills'), 'global-skill', 'antigravity', files, findings);
  }

  // 3. Global Claude Code metadata (read-only).
  if (includeClaudeCode) {
    const claudeHome = path.join(home, '.claude');
    const globalClaudeMd = path.join(claudeHome, 'CLAUDE.md');
    const gTok = addFileIfExists(files, globalClaudeMd, 'Global ~/.claude/CLAUDE.md', 'rules', true);
    fixedTokensPerTurn += gTok;
    if (gTok > 900) {
      findings.push({
        id: 'global-claude-md-bloat',
        app: 'claude-code',
        severity: 'high',
        title: `Global ~/.claude/CLAUDE.md is heavy (~${gTok} est. tokens)`,
        detail: 'Global CLAUDE.md loads in every project and every session.',
        file: globalClaudeMd,
        currentTokens: gTok,
        estimatedSavingsTokens: Math.round(gTok * 0.4),
        action: 'Trim to universal invariants and move repo- or stack-specific rules into skills or per-project CLAUDE.md.',
      });
    }
    fixedTokensPerTurn += scanSkillsDir(path.join(claudeHome, 'skills'), 'claude-global-skill', 'claude-code', files, findings);
  }

  // 4. Claude Desktop MCP config (read-only check).
  if (includeClaude) {
    const desktopConfigCandidates = [
      process.env.APPDATA ? path.join(process.env.APPDATA, 'Claude', 'claude_desktop_config.json') : '',
      path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
      path.join(home, '.config', 'Claude', 'claude_desktop_config.json'),
    ].filter(Boolean);

    for (const cfg of desktopConfigCandidates) {
      if (!fs.existsSync(cfg)) continue;
      const count = countMcpServers(cfg);
      if (count > 0) {
        mcpServerCount += count;
        fixedTokensPerTurn += count * ESTIMATED_TOKENS_PER_MCP_SERVER;
        addFileIfExists(files, cfg, 'Claude Desktop MCP config', 'mcp', true, `${count} MCP server(s)`);
      }
      break;
    }
  }

  // 5. Aggregate MCP schema overhead advisory.
  if (mcpServerCount >= 6) {
    const estExcess = (mcpServerCount - 4) * ESTIMATED_TOKENS_PER_MCP_SERVER;
    findings.push({
      id: 'mcp-server-count',
      app: target,
      severity: mcpServerCount >= 10 ? 'high' : 'medium',
      title: `${mcpServerCount} MCP servers detected (~${mcpServerCount * ESTIMATED_TOKENS_PER_MCP_SERVER} est. schema tokens/turn)`,
      detail: 'Each active MCP server contributes tool definitions to every turn. Keeping only task-relevant servers enabled saves large amounts of recurring context.',
      currentTokens: mcpServerCount * ESTIMATED_TOKENS_PER_MCP_SERVER,
      estimatedSavingsTokens: estExcess,
      action: 'Disable unused MCP servers/plugins in Settings or scope project-only servers to workspace configs.',
    });
  }

  // Sort findings by estimated savings descending.
  findings.sort((a, b) => b.estimatedSavingsTokens - a.estimatedSavingsTokens);

  const estimatedSavingsPerTurn = findings.reduce((sum, f) => sum + f.estimatedSavingsTokens, 0);
  const estimatedSavingsPer20Turns = estimatedSavingsPerTurn * 20;

  let efficiencyGrade: UsageAuditReport['efficiencyGrade'] = 'A';
  if (fixedTokensPerTurn > 12000 || findings.some((f) => f.severity === 'high' && f.estimatedSavingsTokens > 2000)) {
    efficiencyGrade = 'D';
  } else if (fixedTokensPerTurn > 6500 || findings.some((f) => f.severity === 'high')) {
    efficiencyGrade = 'C';
  } else if (fixedTokensPerTurn > 3000 || findings.length >= 2) {
    efficiencyGrade = 'B';
  }

  notes.push('Token figures are heuristic estimates (MCP schema overhead is modeled at ~750 tokens/server). No files were modified.');

  return {
    target,
    workspacePath,
    scannedAt: new Date().toISOString(),
    files: files.sort((a, b) => b.estimatedTokens - a.estimatedTokens),
    mcpServerCount,
    estimatedFixedTokensPerTurn: fixedTokensPerTurn,
    estimatedSavingsPerTurn,
    estimatedSavingsPer20Turns,
    efficiencyGrade,
    findings,
    checklist: getGuidesForTarget(target),
    notes,
  };
}
