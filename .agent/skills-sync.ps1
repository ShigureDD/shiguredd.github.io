<#
.SYNOPSIS
  Back up or restore the installed Agent Skills.

.DESCRIPTION
  The backup lives in .agent/skills-backup. Dependency manifests inside it (package.json,
  package-lock.json, requirements.txt, ...) are stored with a ".backup" suffix, so GitHub's
  dependency graph and Dependabot do not scan them or open PRs that change the backup.
  -Restore copies the skills back and removes the suffix again.

.EXAMPLE
  ./.agent/skills-sync.ps1 -Backup                        # refresh the backup from ~/.agents/skills
  ./.agent/skills-sync.ps1 -Restore                       # restore every skill
  ./.agent/skills-sync.ps1 -Restore -Skill playwright-skill
  ./.agent/skills-sync.ps1 -Neutralize                    # only add the suffix inside the backup
  ./.agent/skills-sync.ps1 -Check                         # exit 1 if a raw manifest is in the backup
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory, ParameterSetName = 'Backup')][switch]$Backup,
  [Parameter(Mandatory, ParameterSetName = 'Restore')][switch]$Restore,
  [Parameter(ParameterSetName = 'Restore')][string]$Skill,
  [Parameter(Mandatory, ParameterSetName = 'Neutralize')][switch]$Neutralize,
  [Parameter(Mandatory, ParameterSetName = 'Check')][switch]$Check,
  [string]$SkillsDir = (Join-Path $env:USERPROFILE '.agents\skills')
)

$ErrorActionPreference = 'Stop'
$BackupDir = Join-Path $PSScriptRoot 'skills-backup'
$LockFile = Join-Path $PSScriptRoot 'skill-lock.json'
$Suffix = '.backup'

# File names GitHub's dependency graph treats as manifests or lock files.
# Keep in sync with MANIFEST in tests/site.test.mjs.
$Manifest = '^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|.*requirements.*\.(txt|in)|pyproject\.toml|setup\.py|setup\.cfg|Pipfile|Pipfile\.lock|poetry\.lock|uv\.lock|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|Gemfile|Gemfile\.lock|.*\.gemspec|composer\.json|composer\.lock|pom\.xml|build\.gradle|build\.gradle\.kts|gradle\.lockfile|.*\.csproj|.*\.vbproj|.*\.fsproj|packages\.config|packages\.lock\.json|Directory\.Packages\.props|pubspec\.yaml|pubspec\.lock|mix\.exs|mix\.lock|Package\.swift|Package\.resolved|action\.ya?ml)$'

function Get-RawManifests([string]$Dir) {
  Get-ChildItem -LiteralPath $Dir -Recurse -File -Force | Where-Object { $_.Name -match $Manifest }
}

function Add-Suffix([string]$Dir) {
  $files = @(Get-RawManifests $Dir)
  foreach ($f in $files) { Move-Item -LiteralPath $f.FullName -Destination ($f.FullName + $Suffix) -Force }
  Write-Host "Added '$Suffix' to $($files.Count) manifest file(s) in $Dir"
}

function Remove-Suffix([string]$Dir) {
  $files = @(Get-ChildItem -LiteralPath $Dir -Recurse -File -Force -Filter "*$Suffix" |
      Where-Object { $_.Name.Substring(0, $_.Name.Length - $Suffix.Length) -match $Manifest })
  foreach ($f in $files) {
    Move-Item -LiteralPath $f.FullName -Destination $f.FullName.Substring(0, $f.FullName.Length - $Suffix.Length) -Force
  }
  Write-Host "Removed '$Suffix' from $($files.Count) manifest file(s) in $Dir"
}

function Invoke-Robocopy([string[]]$RoboArgs) {
  & robocopy @RoboArgs /NFL /NDL /NJH /NP | Out-Host
  if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }
}

switch ($PSCmdlet.ParameterSetName) {
  'Backup' {
    Invoke-Robocopy @($SkillsDir, $BackupDir, '/MIR', '/XD', '__pycache__', 'node_modules', '.venv', '/XF', '.DS_Store', '*.pyc')
    Copy-Item (Join-Path (Split-Path $SkillsDir) '.skill-lock.json') $LockFile -Force
    Add-Suffix $BackupDir
    Write-Host "Scan for secrets before committing, e.g. git diff --cached | Select-String 'ghp_|AKIA|sk-|PRIVATE KEY'"
  }
  'Restore' {
    $src = if ($Skill) { Join-Path $BackupDir $Skill } else { $BackupDir }
    $dst = if ($Skill) { Join-Path $SkillsDir $Skill } else { $SkillsDir }
    if (-not (Test-Path -LiteralPath $src)) { throw "Not found: $src" }
    Invoke-Robocopy @($src, $dst, '/E')
    if (-not $Skill) { Copy-Item $LockFile (Join-Path (Split-Path $SkillsDir) '.skill-lock.json') -Force }
    Remove-Suffix $dst
  }
  'Neutralize' { Add-Suffix $BackupDir }
  'Check' {
    $raw = @(Get-RawManifests $BackupDir)
    $raw | ForEach-Object { Write-Host $_.FullName }
    if ($raw.Count) { Write-Error "$($raw.Count) raw manifest file(s) in the backup. Run -Neutralize." }
    Write-Host 'OK: no raw manifest files in the backup'
  }
}
