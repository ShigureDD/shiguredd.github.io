# `.agent` - Agent Skills Backup

This folder is a backup of every Agent Skill installed on my workstation. I use these skills with
Google Antigravity, Gemini, Codex and other coding agents.

| Item | Value |
| --- | --- |
| Source | `%USERPROFILE%\.agents\skills` |
| Backup date | 2026-12-14 (GMT+8) |
| Skills | 1,891 skill folders (7,551 files, about 82 MB) |
| Lock file | [`skill-lock.json`](./skill-lock.json), a copy of `%USERPROFILE%\.agents\.skill-lock.json` that records the upstream source repo for each skill |

## Layout

```text
.agent/
├── README.md          # this file
├── skill-lock.json    # upstream source + hash per installed skill
└── skills-backup/     # one folder per skill, each with a SKILL.md
    ├── <skill-name>/
    │   ├── SKILL.md
    │   ├── references/ scripts/ assets/ ...   (optional)
    └── ...
```

> [!NOTE]
> **Why `skills-backup/` and not `skills/`?**
> Antigravity auto-discovers `.agent/skills/*/SKILL.md` in a workspace. If the backup used that
> name, opening this repo as a workspace would load about 1,900 duplicate skills. The different
> folder name keeps the backup inert.

## Restore

PowerShell:

```powershell
# Restore every skill (existing folders with the same name are overwritten)
robocopy .\.agent\skills-backup "$env:USERPROFILE\.agents\skills" /E
Copy-Item .\.agent\skill-lock.json "$env:USERPROFILE\.agents\.skill-lock.json"
```

Restore a single skill:

```powershell
robocopy .\.agent\skills-backup\<skill-name> "$env:USERPROFILE\.agents\skills\<skill-name>" /E
```

## Refresh the backup

```powershell
robocopy "$env:USERPROFILE\.agents\skills" .\.agent\skills-backup /MIR /XD __pycache__ node_modules .venv /XF .DS_Store *.pyc
Copy-Item "$env:USERPROFILE\.agents\.skill-lock.json" .\.agent\skill-lock.json
```

Before committing a refresh, scan for secrets (for example with `git diff --cached | Select-String 'ghp_|AKIA|sk-|PRIVATE KEY'`).
The current backup was scanned and contains only placeholder or documentation example values.

## Licensing

Most skills come from third-party open-source repositories (see `skill-lock.json` for each
source). They keep their original licenses and authorship. This folder is a personal backup,
not a redistribution under a new license.
