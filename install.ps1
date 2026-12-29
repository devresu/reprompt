param(
  [switch]$ClaudeDesktop,
  [string]$AntigravityPluginsDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins")
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js 20+ is required on PATH."
}

if (-not (Test-Path (Join-Path $RepoRoot "dist\server.mjs"))) {
  Push-Location $RepoRoot
  try {
    npm install --no-audit --no-fund
    npm run build
  } finally {
    Pop-Location
  }
}

$Dest = Join-Path $AntigravityPluginsDir "reprompt"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

foreach ($Item in @("plugin.json", "mcp_config.json", "hooks.json", "assets", "dist", "skills", "README.md")) {
  $Src = Join-Path $RepoRoot $Item
  if (Test-Path $Src) {
    $Target = Join-Path $Dest $Item
    if (Test-Path $Target) { Remove-Item -Recurse -Force $Target }
    Copy-Item -Recurse -Force $Src $Target
  }
}
Write-Host "[ok] Installed Antigravity plugin -> $Dest" -ForegroundColor Green

if ($ClaudeDesktop) {
  $ClaudeDir = Join-Path $env:APPDATA "Claude"
  $CfgPath = Join-Path $ClaudeDir "claude_desktop_config.json"
  New-Item -ItemType Directory -Force -Path $ClaudeDir | Out-Null

  $Cfg = @{ mcpServers = @{} }
  if (Test-Path $CfgPath) {
    Copy-Item -Force $CfgPath "$CfgPath.bak"
    $Raw = Get-Content -Raw -Path $CfgPath | ConvertFrom-Json
    if ($Raw) {
      $Cfg = @{}
      foreach ($p in $Raw.PSObject.Properties) { $Cfg[$p.Name] = $p.Value }
    }
    if (-not $Cfg.ContainsKey("mcpServers") -or -not $Cfg["mcpServers"]) {
      $Cfg["mcpServers"] = @{}
    }
  }

  $ServerJs = Join-Path $Dest "dist\server.mjs"
  if ($Cfg["mcpServers"] -is [System.Collections.IDictionary]) {
    $Cfg["mcpServers"]["reprompt"] = @{ command = "node"; args = @($ServerJs) }
  } else {
    $Cfg["mcpServers"] | Add-Member -NotePropertyName "reprompt" -NotePropertyValue @{ command = "node"; args = @($ServerJs) } -Force
  }
  $Cfg | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 -Path $CfgPath
  Write-Host "[ok] Added Reprompt MCP to Claude Desktop ($CfgPath, backup at .bak)" -ForegroundColor Green
}

Write-Host ""
Write-Host "Claude Code        : /plugin marketplace add devresu/reprompt  then  /plugin install reprompt@reprompt"
Write-Host "claude.ai (Chrome) : Load unpacked -> $(Join-Path $RepoRoot 'browser-extension')"
Write-Host "Antigravity        : Open Reprompt from left sidebar or side-pane '+' menu"
