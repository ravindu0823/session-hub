<#
.SYNOPSIS
  Restarts the roles whose sessions ended (a reboot, a crash), resuming each one's last session.

.DESCRIPTION
  Reads `hub sessions last --json` and, for each role in roles.json that has no live session but an
  ended interactive session in the index, prints (or runs) one launcher call that resumes it:

    <launcher> -Role <role> -Dir <folder> -PromptFile <file> -ResumeId <session id> -Profile <profile>

  Without -Role it only prints: nothing starts until you name the roles. With -Role web,api it starts
  only those (still skipping a role that is live again), unless -DryRun is given too. A live role is
  never touched, and nothing starts while the hub daemon is not running (its index would be stale).
  It never runs by itself: do not add it to a Run key or a scheduled task.

  Index values are untrusted (any process of the user can write hub.db): a folder must be a plain
  local path (drive letter, no '..', no quotes or control characters) and, when the role has a
  folder in roles.json, inside that folder. Values that fail are skipped without being printed.

  The launcher is your own script that opens a terminal tab with `claude --resume <id>` in that
  folder; it must accept -Role, -Dir, -PromptFile, -ResumeId and -Profile (claude or personal).
  The design follows the session restore of LifeOS (MIT), adapted to Session Hub's index.

.PARAMETER Role
  Roles to start. Without it the script only lists what it would start.

.PARAMETER DryRun
  With -Role: print the launcher calls instead of running them.

.PARAMETER Launcher
  The launcher script. Default: start-role-session.ps1 next to this script.

.PARAMETER Hub
  hub.exe. Default: the installed one in %LOCALAPPDATA%\SessionHub\bin.

.PARAMETER PromptDir
  Where the short resume prompts are written. Default: restore-prompts next to this script.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [string[]]$Role = @(),
    [switch]$DryRun,
    [string]$Launcher = '',
    [string]$Hub = '',
    [string]$PromptDir = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Get-FullPath([string]$Path) {
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}

function Get-Quoted([string]$Text) {
    "'" + [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($Text) + "'"
}

# A plain local folder: drive letter, then letters, digits and a few safe signs; no quotes of any
# kind (PowerShell also treats U+2018 to U+201E as quotes), no '$', '`', ';' or control characters.
function Test-PlainFolder([string]$Path) {
    # One way to match each string (no nested optional quantifiers), so a bad value fails fast.
    $part = '[\p{L}\p{N} ._()+,=@#~!&%\[\]{}-]+'
    if ($Path -cnotmatch "^[A-Za-z]:\\(?:$part(?:\\$part)*\\?)?$") { return $false }
    if ($Path -match '(^|\\)\.\.(\\|$)') { return $false }
    if ($Path -match '[ .](\\|$)') { return $false }
    return $true
}

function Test-Inside([string]$Path, [string]$Root) {
    $r = $Root.TrimEnd('\')
    return $Path.Equals($r, [StringComparison]::OrdinalIgnoreCase) -or
        $Path.StartsWith("$r\", [StringComparison]::OrdinalIgnoreCase)
}

if (-not $Launcher) { $Launcher = Join-Path $PSScriptRoot 'start-role-session.ps1' }
if (-not $Hub) { $Hub = Join-Path $env:LOCALAPPDATA 'SessionHub\bin\hub.exe' }
if (-not $PromptDir) { $PromptDir = Join-Path $PSScriptRoot 'restore-prompts' }
$Launcher = Get-FullPath $Launcher
$Hub = Get-FullPath $Hub
$PromptDir = Get-FullPath $PromptDir

$roleRe = '^[a-z0-9][a-z0-9._-]{0,63}$'
$sessionRe = '^[A-Za-z0-9-]{1,100}$'
$profiles = @{ 'claude' = 'claude'; 'claude-personal' = 'personal' }

# -Role web,api and -Role 'web,api' both work.
$wanted = @($Role | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($r in $wanted) {
    if ($r -cnotmatch $roleRe) { throw 'not a role name in -Role' }
}
$start = $wanted.Count -gt 0 -and -not $DryRun

if (-not (Test-Path -LiteralPath $Hub -PathType Leaf)) { throw "hub not found: $Hub" }
if ($start -and -not (Test-Path -LiteralPath $Launcher -PathType Leaf)) { throw "launcher not found: $Launcher" }

# hub.exe writes UTF-8; Windows PowerShell would decode it with the OEM code page.
$oldEncoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
    if ($start) {
        $global:LASTEXITCODE = 0
        & $Hub daemon status | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'the hub daemon is not running, so its index may be stale: start it with hub daemon start' }
    }
    $global:LASTEXITCODE = 0
    $lines = @(& $Hub sessions last --json)
    if ($LASTEXITCODE -ne 0) { throw "hub sessions last failed with exit code $LASTEXITCODE" }
} finally {
    [Console]::OutputEncoding = $oldEncoding
}
$entries = @($lines | Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })

$known = @{}
foreach ($e in $entries) { $known[[string]$e.role] = $true }
foreach ($r in $wanted) {
    if (-not $known.ContainsKey($r)) { Write-Output "${r}: not a role in roles.json, skipped" }
}

$planned = 0
$failed = 0
foreach ($e in $entries) {
    $name = [string]$e.role
    if ($name -cnotmatch $roleRe) { Write-Output 'skipped a role with an unexpected name'; continue }
    if ($wanted.Count -gt 0 -and $wanted -cnotcontains $name) { continue }
    if ($e.live) { Write-Output "${name}: live, not touched"; continue }
    if ($null -eq $e.sessionId) { Write-Output "${name}: no ended session in the index, start it yourself"; continue }

    $sid = [string]$e.sessionId
    $dir = [string]$e.cwd
    $hubProfile = [string]$e.profile
    $root = if ($null -eq $e.folder) { '' } else { [string]$e.folder }
    if ($sid -cnotmatch $sessionRe) { Write-Output "${name}: unexpected session id, skipped"; continue }
    if (-not $profiles.ContainsKey($hubProfile)) { Write-Output "${name}: unknown profile, skipped"; continue }
    # Checked before any file system call: a UNC path would make Test-Path connect to its host.
    if (-not (Test-PlainFolder $dir)) { Write-Output "${name}: unexpected folder, skipped"; continue }
    if ($root -and -not (Test-Inside $dir $root)) {
        Write-Output "${name}: the session's folder is outside the role's folder in roles.json, skipped"; continue
    }
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        Write-Output "${name}: the session's folder no longer exists, skipped"; continue
    }

    $promptFile = Join-Path $PromptDir "$name.txt"
    $launcherProfile = $profiles[$hubProfile]
    $call = "& $(Get-Quoted $Launcher) -Role $name -Dir $(Get-Quoted $dir) -PromptFile $(Get-Quoted $promptFile) " +
        "-ResumeId $sid -Profile $launcherProfile"
    $planned++
    if (-not $start) { Write-Output $call; continue }

    # Short, and no double quotes: the launcher passes the prompt on a command line.
    $prompt = "You are $name, resumed by restore-sessions after your session ended (a restart or a crash). " +
        'Read your last status and any handover notes, check what changed since, then continue where you stopped ' +
        'and say in your first reply what you resumed.'
    try {
        New-Item -ItemType Directory -Force -Path $PromptDir | Out-Null
        [IO.File]::WriteAllText($promptFile, $prompt, (New-Object Text.UTF8Encoding $false))
        Write-Output "${name}: starting (resume $sid)"
        $global:LASTEXITCODE = 0
        & $Launcher -Role $name -Dir $dir -PromptFile $promptFile -ResumeId $sid -Profile $launcherProfile
        if (-not $? -or $LASTEXITCODE -ne 0) { throw "exit code $LASTEXITCODE" }
    } catch {
        $failed++
        Write-Output "${name}: the launcher failed ($($_.Exception.Message))"
    }
}

if ($planned -gt 0 -and $wanted.Count -eq 0) {
    Write-Output 'Nothing was started. Start roles with: restore-sessions.ps1 -Role <role>[,<role>...]'
}
if ($failed -gt 0) { exit 1 }
