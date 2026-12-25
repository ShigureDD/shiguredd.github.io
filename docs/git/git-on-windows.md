---
sidebar_position: 6
description: "Practical notes for using Git on Windows: Git for Windows and Git Credential Manager, line endings and .gitattributes, the dubious ownership error and safe.directory, long paths, case-insensitive file names, the executable bit, symlinks, PowerShell quoting traps and the Windows OpenSSH agent."
author: ShigureDD
tags:
  - Git
  - Tooling
  - Security
keywords:
  - git for windows
  - git credential manager
  - core.autocrlf gitattributes line endings
  - lf will be replaced by crlf
  - git dubious ownership safe.directory
  - cve-2022-24765
  - core.longpaths filename too long
  - git powershell quoting
  - windows openssh ssh-agent git
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git on Windows

Git was built for Linux. On Windows it works well, but the file system, the shells and the security model
are different, and every difference shows up as a strange error sooner or later. These are the ones I have
hit, why they happen and the fix I use now.

The Git concepts themselves are in [Git Fundamentals](/docs/git/git-fundamentals). Shared hooks and
blame settings are in [Power Tools](/docs/git/power-tools).

## Git for Windows and Git Credential Manager

[Git for Windows](https://gitforwindows.org/) is the standard build. It bundles Git, a Bash shell, an SSH
client and [Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager) (GCM).

```powershell
winget install --id Git.Git -e --source winget
git version
git update-git-for-windows      # built-in updater
```

Git for Windows follows upstream Git with a delay. As of 25 December 2026 the latest upstream release is
Git 2.98.0 (21 December 2026) and the latest Git for Windows is 2.56.1(2) (30 November 2026). Check the
version before you rely on a feature from upstream release notes. For example, the automatic use of
`.git-blame-ignore-revs` arrived in Git 2.98 and is not in Git for Windows yet.

GCM handles HTTPS sign-in. The first push opens a browser for OAuth with GitHub, Azure Repos, GitLab or
Bitbucket, and the token is stored in Windows Credential Manager. You do not need personal access tokens
on a developer machine.

```powershell
git config --show-origin --get-all credential.helper   # should show "manager"
```

Gotchas:

- A cached token for the wrong account gives `403` or "repository not found". Remove the `git:https://...`
  entry in **Control Panel, Credential Manager, Windows Credentials**, then push again to sign in.
- With two GitHub accounts, put the user name in the remote URL, for example
  `https://alice@github.com/contoso/app.git`. GCM then stores and picks the credential per account.
- Old guides use `credential.helper manager-core`. The current name is `manager`.

## Line endings

Windows uses CRLF at the end of a line. Linux and macOS use LF. Without rules, the same file flips between
the two depending on who saved it last, and every line shows up as changed in the diff.

### core.autocrlf

| Value | On commit | On checkout | Typical use |
| --- | --- | --- | --- |
| `true` | CRLF to LF | LF to CRLF | Git for Windows installer default ("Checkout Windows-style, commit Unix-style") |
| `input` | CRLF to LF | No change | macOS and Linux |
| `false` | No change | No change | When `.gitattributes` handles everything |

The problem with `core.autocrlf` is that it is a per-machine setting. One developer with the wrong value
is enough to commit CRLF files.

### Put the rules in .gitattributes

A `.gitattributes` file in the repository applies to everyone and overrides `core.autocrlf` for the files
it matches. This is what I commit in new repositories:

```text
# .gitattributes
* text=auto eol=lf

# Windows-only scripts need CRLF
*.bat text eol=crlf
*.cmd text eol=crlf

# Never touch binary files
*.png binary
*.jpg binary
*.ico binary
*.pdf binary
*.zip binary
```

- `text=auto` lets Git detect text files and store them with LF in the repository.
- `eol=lf` checks them out with LF on every machine. Current editors, including Visual Studio and VS Code,
  handle LF fine on Windows.
- `binary` is short for `-diff -merge -text`: no conversion, no text diff, no line-based merge.

In an existing repository, add the file and normalize what is already committed in one separate commit:

```bash
git add .gitattributes
git add --renormalize .
git status                     # files whose stored line endings change are listed
git commit -m "chore: normalize line endings"
git ls-files --eol             # line endings in the index and the working tree, per file
```

That commit touches many lines without changing behavior. Add its hash to `.git-blame-ignore-revs`, as
described in [Power Tools](/docs/git/power-tools), so blame skips it.

### "LF will be replaced by CRLF"

```text
warning: in the working copy of 'src/app.ts', LF will be replaced by CRLF the next time Git touches it
```

This is information, not an error. The file in your working tree has LF, and your settings (usually
`core.autocrlf=true`) say Git will write it with CRLF the next time it checks the file out. Nothing in the
repository changes. With `* text=auto eol=lf` in `.gitattributes` the checkout keeps LF, so the warning
goes away.

## "Dubious ownership" and safe.directory

```text
fatal: detected dubious ownership in repository at 'C:/src/app'
'C:/src/app/.git' is owned by:
	BUILTIN/Administrators (S-1-5-32-544)
but the current user is:
	CONTOSO/alice (S-1-5-21-1111111111-2222222222-3333333333-1001)
To add an exception for this directory, call:

	git config --global --add safe.directory C:/src/app
```

### Why it exists

A repository's `.git/config` can make Git run programs, for example through `core.fsmonitor` or
`core.sshCommand`. Git also searches parent folders for a repository. Before April 2022, a user on a
shared machine could create `C:\.git`, and every other user working in a folder under `C:\` without its
own repository would pick up that config. Even a shell prompt that shows the Git status would run the
attacker's command. That is [CVE-2022-24765](https://msrc.microsoft.com/update-guide/vulnerability/CVE-2022-24765),
fixed in Git 2.35.2. Since then Git refuses to use a repository owned by someone else.

### Why you see it on your own machine

- The repository was cloned from an elevated (Administrator) terminal, so the owner is the
  Administrators group, not you. This is the most common case.
- The folder was copied from another user, another machine or a backup.
- The repository is on a network share, a FAT32 or exFAT drive (no ownership at all), or opened from WSL
  or a container.
- A CI agent or service runs under a different account from the one that cloned.

### Fix it narrowly

1. Best: make yourself the owner, or clone again from a normal, non-elevated terminal.
2. Otherwise trust that one path. Copy the command from the error message, because Git prints the exact
   form it expects (network shares get an unusual-looking prefix).
3. To trust every repository under a folder you control, append `/*`.

```powershell
git config --global --add safe.directory C:/src/app
git config --global --add safe.directory 'C:/src/*'
git config --global --get-all safe.directory
```

Avoid `safe.directory '*'`. It turns the check off for every path on the machine, including a planted
`C:\.git`. Git only reads `safe.directory` from system, global and command-line config, never from a
repository's own config, because a malicious repository could otherwise trust itself.

Git 3.0 plans further hardening, such as changing the `safe.bareRepository` default to `explicit`. Git 3.0
is not released as of this writing.

## Long paths: "Filename too long"

Classic Windows APIs limit paths to 260 characters. Deep `node_modules` trees and long Java package names
go over it quickly, and Git for Windows refuses those paths by default.

```powershell
git config --global core.longpaths true
git clone -c core.longpaths=true https://github.com/contoso/app.git   # for a single clone
```

Git's setting works on its own. Other tools (Node.js, PowerShell, some build tools) need the Windows
long-path opt-in as well, which an administrator enables once:

```powershell
New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force
```

Even then, File Explorer and older tools still break on long paths. The cheapest fix is a short clone
location such as `C:\src\app` instead of a folder deep inside your user profile.

## Case-insensitive file names

NTFS is case-insensitive but case-preserving: `Readme.md` and `README.md` are the same file. Git detects
this at clone time and sets `core.ignorecase=true`. Leave that setting alone; changing it by hand makes
Git report phantom changes.

Renaming only the case in Explorer or your editor is invisible to Git. Use `git mv`:

```bash
git mv readme.md README.md
git commit -m "docs: rename readme to README"

# if the one-step rename fails, go through a temporary name
git mv src/components/button.tsx src/components/Button.tmp
git mv src/components/Button.tmp src/components/Button.tsx
```

Gotchas:

- `import Button from './button'` works on Windows even when the file is `Button.tsx`, then fails in Linux
  CI. Turn on the case-sensitivity checks of your compiler or linter.
- A repository created on Linux can contain two files that differ only by case. On Windows only one of
  them ends up on disk, and the clone warns that paths have collided. Rename one of them on a
  case-sensitive system.

## The executable bit

NTFS has no executable permission, so Git for Windows sets `core.fileMode=false` and ignores mode changes.
A shell script added on Windows is stored as a normal file, and the Linux CI job fails with
`Permission denied`. Set the bit in the index directly:

```bash
git update-index --chmod=+x scripts/build.sh   # file already tracked
git add --chmod=+x scripts/deploy.sh           # new file
git ls-files -s scripts/                       # 100755 means executable
git commit -m "build: mark scripts as executable"
```

Do not set `core.fileMode=true` on Windows. Every file would then look changed.

## Symlinks

Creating symlinks on Windows needs a special privilege, which administrators have and normal users get
when Developer Mode is on. Git for Windows therefore disables symlink support by default. A symlink in the
repository is then checked out as a small text file that contains the target path, and tools that expect
a link fail.

1. Turn on Developer Mode in Windows Settings (System, For developers).
2. Clone with symlinks enabled, or tick **Enable symbolic links** in the Git for Windows installer:

```powershell
git clone -c core.symlinks=true https://github.com/contoso/app.git
git config core.symlinks           # check an existing clone
```

For an existing clone, set `git config core.symlinks true` and check out the affected files again.
Windows has separate file and directory symlinks, and Git decides the type by looking at the target. A
link whose target does not exist yet at checkout time can get the wrong type. If you control the
repository, avoiding symlinks is often simpler.

## PowerShell gotchas

### Quote anything with braces

In PowerShell, `@{` starts a hash table and `{ }` is a script block. Git revision syntax like `@{u}`,
`HEAD@{1}` and `stash@{0}` collides with both.

- An unquoted `@{u}` is a parse error: "Missing '=' operator after key in hash literal".
- An unquoted `HEAD@{1}` is worse. It does not fail. PowerShell passes the braces part to Git as an
  encoded script block, so Git receives arguments like these and does something you did not ask for:

```text
'HEAD@' '-encodedCommand' 'MQA=' '-inputFormat' 'xml' '-outputFormat' 'text'
```

Single quotes fix it:

```powershell
git log --oneline 'HEAD..@{u}'
git reset --hard 'HEAD@{1}'
git stash show -p 'stash@{0}'
```

Git's own hints are written for a POSIX shell and print these revisions unquoted. Add the quotes when you
copy them into PowerShell.

### HEAD^ and cmd.exe

`HEAD^` and `HEAD~1` are fine in PowerShell. In cmd.exe `^` is the escape character: `HEAD^^` arrives as
`HEAD^`, and a trailing `^` makes cmd ask "More?". I use `HEAD~1` everywhere because it works in every
shell. In `.bat` files, also double every `%` in format strings, for example `--format=%%h`.

### Use single quotes for literal text

Double-quoted strings expand variables, so `git commit -m "Fix $count bug"` commits "Fix  bug" if
`$count` is empty. Use single quotes for messages and format strings.

### Git writes progress to stderr

Git writes progress and status messages such as "Cloning into ..." or "Switched to branch ..." to stderr,
even when it succeeds. In Windows PowerShell 5.1, redirecting that with `2>&1` turns each line into an
error record. Combined with `$ErrorActionPreference = 'Stop'`, the script stops with a
`NativeCommandError` on the first progress line of a successful command. Since PowerShell 7.2, redirected
native stderr no longer triggers `$ErrorActionPreference`, but many build agents still run 5.1.

Check the exit code instead of the error stream:

```powershell
$ErrorActionPreference = 'Stop'

git fetch --quiet origin
if ($LASTEXITCODE -ne 0) { throw "git fetch failed with exit code $LASTEXITCODE" }
```

## SSH keys with the Windows OpenSSH agent

Windows ships an OpenSSH client and an `ssh-agent` service, which is disabled by default. Turn it on once
from an elevated PowerShell, then add your key as your normal user:

```powershell
# elevated
Get-Service ssh-agent | Set-Service -StartupType Automatic
Start-Service ssh-agent

# normal user
ssh-keygen -t ed25519 -C "alice@example.com"
ssh-add $env:USERPROFILE\.ssh\id_ed25519
ssh -T git@github.com
```

Git for Windows bundles its own `ssh.exe`, which does not talk to the Windows agent. Point Git at the
Windows client, or choose **Use external OpenSSH** in the installer:

```powershell
git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe
```

If you sign commits with SSH keys (see [Team Workflows](/docs/git/team-workflows)), point signing at the
Windows `ssh-keygen` too, otherwise it cannot use the key in the agent:

```powershell
git config --global gpg.ssh.program C:/Windows/System32/OpenSSH/ssh-keygen.exe
```

After upgrading Git for Windows, check that your SSH choice survived. One 2.55 installer release reset
the "external OpenSSH" option to the bundled client for some users.

## References

- [Git for Windows](https://gitforwindows.org/)
- [Git for Windows releases](https://github.com/git-for-windows/git/releases)
- [Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager)
- [Git 2.98.0 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
- [GitHub Docs: Configuring Git to handle line endings](https://docs.github.com/en/get-started/git-basics/configuring-git-to-handle-line-endings)
- [gitattributes documentation](https://git-scm.com/docs/gitattributes)
- [git-config documentation](https://git-scm.com/docs/git-config)
- [MSRC: CVE-2022-24765](https://msrc.microsoft.com/update-guide/vulnerability/CVE-2022-24765)
- [NVD: CVE-2022-24765](https://nvd.nist.gov/vuln/detail/cve-2022-24765)
- [GitHub Blog: Git security vulnerability announced](https://blog.github.com/open-source/git/git-security-vulnerability-announced/)
- [Microsoft Learn: Maximum path length limitation](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation)
- [git-mv documentation](https://git-scm.com/docs/git-mv)
- [git-update-index documentation](https://git-scm.com/docs/git-update-index)
- [Git for Windows: Symbolic links](https://gitforwindows.org/symbolic-links)
- [Microsoft Learn: Enable Developer Mode](https://learn.microsoft.com/en-us/windows/advanced-settings/developer-mode)
- [Microsoft Learn: about_Parsing](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_parsing?view=powershell-7.6)
- [Microsoft Learn: about_Preference_Variables](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_preference_variables?view=powershell-7.6)
- [Microsoft Learn: Key-based authentication in OpenSSH for Windows](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement)
