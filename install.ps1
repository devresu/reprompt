<#
.SYNOPSIS
    Installs the Reprompt plugin for Google Antigravity and/or Claude Code.
.PARAMETER Target
    One of: antigravity, claude-code, all (default: antigravity).
#>
param(
    [ValidateSet("antigravity", "claude-code", "all")]
    [string]$Target = "antigravity"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

function Copy-CleanDir([string]$Source, [string]$Dest) {
    if (Test-Path $Dest) {
        Remove-Item -Recurse -Force $Dest
    }
    New-Item -ItemType Directory -Force -Path $Dest | Out-Null
    Copy-Item -Recurse -Force (Join-Path $Source "*") $Dest
}

function Install-Antigravity {
    $Dest = Join-Path $env:USERPROFILE ".gemini\config\plugins\reprompt"
    if (Test-Path $Dest) {
        Remove-Item -Recurse -Force $Dest
    }
    New-Item -ItemType Directory -Force -Path $Dest | Out-Null

    Copy-Item -Force (Join-Path $RepoRoot "plugin.json") $Dest
    Copy-Item -Force (Join-Path $RepoRoot "hooks.json") $Dest
    Copy-Item -Force (Join-Path $RepoRoot "README.md") $Dest
    Copy-Item -Force (Join-Path $RepoRoot "LICENSE") $Dest
    Copy-CleanDir (Join-Path $RepoRoot "assets") (Join-Path $Dest "assets")
    Copy-CleanDir (Join-Path $RepoRoot "skills") (Join-Path $Dest "skills")
    New-Item -ItemType Directory -Force -Path (Join-Path $Dest "scripts") | Out-Null
    Copy-Item -Force (Join-Path $RepoRoot "scripts\audit_usage.py") (Join-Path $Dest "scripts\audit_usage.py")
    Copy-Item -Force (Join-Path $RepoRoot "scripts\reprompt_hook.py") (Join-Path $Dest "scripts\reprompt_hook.py")

    Write-Host "[OK] Installed Reprompt plugin for Google Antigravity -> $Dest" -ForegroundColor Green
    Write-Host "     Use /reprompt or /reprompt-optimize in Antigravity."
}

function Install-ClaudeCode {
    $SkillsDest = Join-Path $env:USERPROFILE ".claude\skills"
    New-Item -ItemType Directory -Force -Path $SkillsDest | Out-Null

    Copy-CleanDir (Join-Path $RepoRoot "skills\reprompt") (Join-Path $SkillsDest "reprompt")
    Copy-CleanDir (Join-Path $RepoRoot "skills\reprompt-optimize") (Join-Path $SkillsDest "reprompt-optimize")
    New-Item -ItemType Directory -Force -Path (Join-Path $SkillsDest "reprompt-optimize\scripts") | Out-Null
    Copy-Item -Force (Join-Path $RepoRoot "scripts\audit_usage.py") (Join-Path $SkillsDest "reprompt-optimize\scripts\audit_usage.py")

    Write-Host "[OK] Installed Reprompt skills for Claude Code -> $SkillsDest" -ForegroundColor Green
    Write-Host "     Tip: You can also install directly via Claude Code's plugin manager:"
    Write-Host "       /plugin marketplace add devresu/reprompt"
    Write-Host "       /plugin install reprompt@reprompt"
}

if ($Target -eq "antigravity" -or $Target -eq "all") {
    Install-Antigravity
}
if ($Target -eq "claude-code" -or $Target -eq "all") {
    Install-ClaudeCode
}
