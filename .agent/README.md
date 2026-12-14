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
├── skills-sync.ps1    # backup / restore script (handles the .backup suffix)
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

> [!IMPORTANT]
> **Dependency manifests carry a `.backup` suffix.** Files such as `package.json`,
> `package-lock.json`, `requirements.txt`, `bun.lock` and `Package.swift` are stored as
> `package.json.backup` and so on. Otherwise GitHub's dependency graph scans them, raises
> Dependabot alerts for example apps inside the skills, and opens PRs that change the backup.
> `skills-sync.ps1 -Restore` removes the suffix. `yarn test` fails if a raw manifest is added.

## Restore

PowerShell, from the repo root:

```powershell
# Restore every skill (existing folders with the same name are overwritten)
./.agent/skills-sync.ps1 -Restore
```

Restore a single skill:

```powershell
./.agent/skills-sync.ps1 -Restore -Skill <skill-name>
```

## Refresh the backup

```powershell
./.agent/skills-sync.ps1 -Backup   # mirror ~/.agents/skills, copy the lock file, add the suffix
./.agent/skills-sync.ps1 -Check    # confirm no raw manifest is left
```

Before committing a refresh, scan for secrets (for example with `git diff --cached | Select-String 'ghp_|AKIA|sk-|PRIVATE KEY'`).
The current backup was scanned and contains only placeholder or documentation example values.

## Licensing

Most skills come from third-party open-source repositories (see `skill-lock.json` for each
source). They keep their original licenses and authorship. This folder is a personal backup,
not a redistribution under a new license.
