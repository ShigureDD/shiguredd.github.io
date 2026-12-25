---
sidebar_position: 1
description: "How Git really stores history: snapshots, the object model, hashes, refs and HEAD, the three areas, config levels, ignore files and packfiles, with the commands to inspect each one."
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git object model
  - git blob tree commit
  - git sha-256
  - git detached head
  - git index staging area
  - git config show-origin
  - git init.defaultBranch
  - gitignore vs info exclude
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git Fundamentals

Most Git confusion goes away once you know what Git actually stores. It is a small key-value store
of objects, plus a few named pointers into it. Every command is a way to add objects or move
pointers. When something "breaks", you are almost always one pointer move away from fixing it.

## Snapshots, not diffs

Each commit stores a full snapshot of the project tree, not a list of changes. Git does not copy
unchanged files: if a file is the same as in the previous commit, the new tree just points at the
same stored object again. Diffs are computed on demand when you run `git diff` or `git log -p`.

Why this matters in practice:

- Switching branches and checking out old commits is fast, because Git reads a tree, not a chain of
  patches.
- Renames are not recorded. Git detects them afterwards by comparing content, which is why a
  rename plus a big edit in the same commit can show up as "delete + add". Rename in one commit,
  edit in the next.
- History is cheap to branch. A branch costs one small file (or one reftable record), not a copy.

## The object model

Git has four object types. Every object is stored under the hash of its content.

| Object | Holds | Created by |
| --- | --- | --- |
| blob | Raw file content. No file name, no permissions. | `git add` |
| tree | A directory listing: names, modes, and the hashes of blobs and sub-trees | `git commit` (from the index) |
| commit | One root tree, zero or more parents, author, committer, message | `git commit`, `git merge` |
| annotated tag | A pointer to another object, plus tagger, date, message, optional signature | `git tag -a` |

A lightweight tag (`git tag v1.0` without `-a`) is not an object. It is just a ref. Use annotated
tags for releases, because they record who tagged, when, and why, and they can be signed.

```mermaid
flowchart LR
  C2["commit B (HEAD of main)"] -->|parent| C1["commit A"]
  C2 --> T2["tree (root)"]
  C1 --> T1["tree (root)"]
  T2 --> R["blob: README.md"]
  T2 --> S["tree: src/"]
  S --> AP["blob: app.ts (new version)"]
  T1 --> R
  T1 --> S1["tree: src/"]
  S1 --> AO["blob: app.ts (old version)"]
  TAG["annotated tag v1.0"] --> C1
```

In this example only `app.ts` changed between commit A and commit B. Both root trees point at the
same `README.md` blob. That sharing is how snapshots stay small.

## Content addressing and the hash function

An object's name is the hash of its type, size and content. Same content, same name, on every
machine. That gives you:

- **Integrity.** A commit hash covers its tree, which covers every blob, and its parents, which cover
  all earlier history. Change one byte anywhere and every hash above it changes.
- **Deduplication.** The same file in a thousand commits is stored once.
- **Cheap comparison.** Two trees with the same hash are identical; Git does not need to look inside.

Most repositories still use **SHA-1** (40 hex characters). Git has supported **SHA-256**
repositories (64 hex characters) since Git 2.29, created with `git init --object-format=sha256`.
Git 2.42 removed the strong "experimental" warning, because the project no longer plans breaking
changes to the format. Two limits remain:

- **No interoperability yet.** A SHA-256 repository cannot fetch from or push to a SHA-1 repository.
  Work on SHA-1/SHA-256 interoperability started in Git 2.45 and is still incomplete: the Git 2.52
  release notes describe the `compatObjectFormat` extension as not usable yet for anything except
  developing the feature.
- **Hosting support.** Your Git server, CI system and tools must all understand SHA-256. I could not
  confirm from official documentation which major hosting services accept SHA-256 repositories
  today, so check yours before you choose it.

As of December 2026 the latest Git release is **2.98.0** (tagged 2026-12-21). Its release notes call
it the antepenultimate release before Git 3.0, so **Git 3.0 is not out yet**. The Git project's
`BreakingChanges` document lists what 3.0 will change for newly created repositories: SHA-256 as
the default hash, `reftable` as the default ref storage format, and `main` as the default branch
name. Existing repositories are not converted.

:::note
Even with SHA-1, Git uses a hardened SHA-1 implementation that detects the known collision attack
(SHAttered). The move to SHA-256 is about long-term safety, not an emergency.
:::

## Refs, HEAD and detached HEAD

A **ref** is a name that points at an object, usually a commit:

- `refs/heads/main` is the local branch `main`.
- `refs/remotes/origin/main` is your last-known copy of `main` on `origin`. It only moves on
  `git fetch` or `git pull`.
- `refs/tags/v1.0` is a tag.

**HEAD** is the ref for "where I am now". Normally it is a symbolic ref that points at a branch
(`ref: refs/heads/main`). When you commit, Git writes the commit, then moves the branch HEAD
points at. HEAD itself does not change.

**Detached HEAD** means HEAD points straight at a commit, not at a branch. You get it from
`git switch --detach v1.0`, `git checkout <commit>`, or in the middle of a rebase or bisect.
You can look around and even commit. The risk: those commits belong to no branch, so once you
switch away, only the reflog remembers them.

```bash
# Detached on purpose to test an old release
git switch --detach v1.0

# Decided to keep the work? Give it a branch before you leave
git switch -c hotfix/login-timeout
```

If you already left, see [Undo and Recovery](/docs/git/undo-and-recovery#recover-lost-commits-with-the-reflog).

:::tip
Do not read or edit files under `.git/refs` directly. Refs can live in `.git/packed-refs`, and in a
repository that uses the `reftable` format there are no per-branch files at all. Use
`git rev-parse`, `git for-each-ref` and `git update-ref` instead; they work with every backend.
:::

## The three areas

| Area | Also called | What it is |
| --- | --- | --- |
| Working tree | Working directory | Normal files on disk that you edit |
| Index | Staging area, cache | A binary file (`.git/index`) listing the exact blobs the next commit will contain |
| Repository | Object database, `.git` | All committed objects and refs |

The flow is: edit in the working tree, `git add` copies content into the object store and records
it in the index, `git commit` turns the index into a tree and writes a commit.

The key point: **the index is a full snapshot, not a list of changes.** `git diff` compares the
working tree with the index. `git diff --staged` compares the index with HEAD. If you edit a file
after `git add`, the commit gets the staged version, not the one on disk. `git status` shows the
file in both sections when this happens.

## Inspecting the internals

Three commands answer almost every "what does Git actually have" question.

```bash
# What is this object? (-t type, -s size, -p pretty-print)
git cat-file -t HEAD
git cat-file -p HEAD
git cat-file -p 'HEAD^{tree}'
git cat-file -p HEAD:README.md

# Turn any name into a full hash
git rev-parse HEAD
git rev-parse --abbrev-ref HEAD      # current branch name, or "HEAD" if detached
git rev-parse --show-toplevel        # repository root
git rev-parse --show-object-format   # sha1 or sha256

# What is in the index right now?
git ls-files -s
```

Example output (hashes shortened):

```text
$ git cat-file -p HEAD
tree 8c3c7fb...
parent 3d1e0f5...
author alice <alice@example.com> 1798160400 +0800
committer alice <alice@example.com> 1798160400 +0800

Add login timeout

$ git ls-files -s
100644 a1b2c3d... 0	README.md
100644 9f8e7d6... 0	src/app.ts
```

In `git ls-files -s` the third column is the **stage number**. It is `0` normally. During a merge
conflict the same path appears with stages `1` (common ancestor), `2` (ours) and `3` (theirs).
That is how Git remembers all three versions while you resolve; see
[Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing).

## Config levels

Git reads config from several files. Later levels override earlier ones.

| Level | Flag | Typical file | Use for |
| --- | --- | --- | --- |
| System | `--system` | `/etc/gitconfig`, or the Git install folder on Windows | Machine-wide defaults set by an admin or installer |
| Global | `--global` | `~/.gitconfig` or `~/.config/git/config` | Your identity and personal preferences |
| Local | `--local` | `.git/config` | Remotes, branch tracking, repository-specific settings |
| Worktree | `--worktree` | `.git/config.worktree` | Settings for one linked worktree; needs `extensions.worktreeConfig` |
| Command line | `-c key=value` | none | One-off overrides |

When a setting does not behave as expected, ask Git where it came from:

```bash
git config --list --show-origin --show-scope
git config --show-origin --get user.email
```

This is the fastest way to find the forgotten system-level `core.autocrlf` or the stale
`user.email` in a repository's `.git/config`. Windows-specific settings are covered in
[Git on Windows](/docs/git/git-on-windows).

### Identity

```bash
git config --global user.name "alice"
git config --global user.email "alice@example.com"

# Refuse to commit until an email is configured, instead of guessing one from the host name
git config --global user.useConfigOnly true
```

If you use one machine for work and personal projects, keep a separate identity per folder with
`includeIf`, so you never push a work commit with your personal email:

```ini
# ~/.gitconfig
[user]
    name = alice
    email = alice@example.com
[includeIf "gitdir:~/work/"]
    path = ~/.gitconfig-work
```

```ini
# ~/.gitconfig-work
[user]
    email = alice@contoso.com
```

The trailing `/` in `gitdir:~/work/` matters: it makes the pattern match every repository below
that folder.

### Default branch name

In current Git 2.x releases, `git init` still names the first branch `master` and prints a hint
about it, unless you set `init.defaultBranch`. Set it once so new local repositories match what your
hosting service creates:

```bash
git config --global init.defaultBranch main
```

Git 3.0 plans to make `main` the default, but until it ships this setting is the only reliable way.

## Ignoring files

There are three places to list ignore patterns. Pick by who the rule is for.

| File | Shared with the team? | Use for |
| --- | --- | --- |
| `.gitignore` (committed) | Yes | Build output, dependencies, generated files every clone produces |
| `.git/info/exclude` | No, this clone only | Your own scratch files in one repository |
| `core.excludesFile` (default `~/.config/git/ignore`) | No, all your repositories | Editor and OS files: `.idea/`, `.vscode/`, `.DS_Store`, `Thumbs.db` |

Keep personal editor junk out of the project `.gitignore`. Otherwise it grows a line for every IDE
anyone has ever used.

Gotchas:

- Ignore rules only apply to **untracked** files. If a file is already committed, adding it to
  `.gitignore` does nothing. Stop tracking it with `git rm --cached path`, then commit.
- To find which rule ignores a file, run `git check-ignore -v path/to/file`. It prints the file and
  line number of the matching pattern.
- Never rely on `.gitignore` to protect secrets. One `git add -f` or a renamed file defeats it. See
  [Undo and Recovery](/docs/git/undo-and-recovery#remove-a-leaked-secret-from-history) for what to do
  when a secret is committed.

```bash
git check-ignore -v dist/app.js
git rm --cached .env
```

## Packfiles, gc and maintenance

New objects are first written as **loose objects**: one compressed file each under
`.git/objects/ab/cdef...`. That is simple but wasteful. From time to time Git packs them into
**packfiles** (`.git/objects/pack/*.pack` with an `.idx` index). Inside a pack, similar objects are
stored as deltas against each other, so here Git does store differences, purely as a storage
optimisation. The object model above does not change.

```bash
git count-objects -vH    # loose objects, packs, total size
git gc                   # pack objects, prune old unreachable ones, pack refs
git maintenance start    # register this repository for scheduled background maintenance
```

What I recommend:

- You rarely need to run `git gc` by hand. Many commands already run `git maintenance run --auto`
  after they finish.
- For large repositories you work in every day, run `git maintenance start` once. It schedules
  hourly, daily and weekly tasks (such as prefetching, updating the commit-graph and repacking)
  with the OS scheduler, so foreground commands stay fast.
- `git gc` deletes unreachable objects only after they are older than `gc.pruneExpire` (two weeks by
  default), and reflog entries keep commits reachable for longer. That safety window is what makes
  recovery possible. Do not run `git gc --prune=now` or `git reflog expire --expire=now` while you are
  trying to recover something.

## What to read next

- [Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing)
- [Undo and Recovery](/docs/git/undo-and-recovery)
- [Team Workflows](/docs/git/team-workflows)
- [Power Tools](/docs/git/power-tools)
- [Git on Windows](/docs/git/git-on-windows)

## References

- [Git Internals - Git Objects (Pro Git)](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects)
- [Git Internals - Git References (Pro Git)](https://git-scm.com/book/en/v2/Git-Internals-Git-References)
- [Git Internals - Packfiles (Pro Git)](https://git-scm.com/book/en/v2/Git-Internals-Packfiles)
- [git-cat-file](https://git-scm.com/docs/git-cat-file)
- [git-rev-parse](https://git-scm.com/docs/git-rev-parse)
- [git-ls-files](https://git-scm.com/docs/git-ls-files)
- [git-config](https://git-scm.com/docs/git-config)
- [git-init](https://git-scm.com/docs/git-init)
- [gitignore](https://git-scm.com/docs/gitignore)
- [git-maintenance](https://git-scm.com/docs/git-maintenance)
- [git-gc](https://git-scm.com/docs/git-gc)
- [hash-function-transition](https://git-scm.com/docs/hash-function-transition)
- [Upcoming breaking changes (BreakingChanges)](https://git-scm.com/docs/BreakingChanges)
- [Git 2.98 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
- [Git 2.42 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.42.0.adoc)
- [Git 2.52 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.52.0.adoc)
