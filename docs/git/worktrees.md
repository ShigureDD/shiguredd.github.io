---
sidebar_position: 7
description: "How Git worktrees work under the hood and how I use them day to day: every git worktree subcommand, layouts, per-worktree config, node_modules and build output, one worktree per AI coding agent, and the gotchas on Windows."
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git worktree
  - git worktree add
  - git worktree prune
  - bare repository worktree layout
  - extensions.worktreeConfig
  - worktree per ai agent
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# Git Worktrees

[Git Power Tools](/docs/git/power-tools) has the short version: `git worktree add`, `list`, `remove`, and
the rule that a branch lives in one worktree at a time. This page is the long version. It covers what a
worktree is on disk, every subcommand, how I lay out folders, and what goes wrong with dependencies,
config and Windows.

Everything here was checked against the `git-worktree` manual (updated in Git 2.98.0) and tried on Git
for Windows 2.56.

## What a linked worktree is

A normal clone has one working tree: the folder you edit, plus the `.git` directory next to it. That
first one is the **main worktree**. `git worktree add` creates **linked worktrees**: more folders, each
with its own checkout, all backed by the same repository.

What is shared and what is not:

| Shared by all worktrees | Separate per worktree |
| --- | --- |
| Object database (`objects/`), so no second download | `HEAD`, so each has its own branch or detached commit |
| Branches, tags, remote-tracking refs, stashes | Index (staging area) |
| Repository config (`config`), unless you opt in to per-worktree config | Working files, including untracked and ignored files |
| Hooks, `info/exclude`, `packed-refs` | `ORIG_HEAD`, `MERGE_HEAD`, rebase and bisect state |

Refs are shared with three exceptions that stay per worktree: `refs/bisect/`, `refs/rewritten/` (used by
`rebase`) and `refs/worktree/`. You can still read another worktree's `HEAD` with
`main-worktree/HEAD` or `worktrees/<name>/HEAD`.

On disk, a linked worktree has a `.git` **file**, not a directory. It points to an admin folder inside
the main repository:

```bash
cat ../app-hotfix/.git
# gitdir: C:/src/app/.git/worktrees/app-hotfix

ls C:/src/app/.git/worktrees/app-hotfix
# HEAD  ORIG_HEAD  commondir  gitdir  index  logs  refs

git -C ../app-hotfix rev-parse --git-dir --git-common-dir
# C:/src/app/.git/worktrees/app-hotfix
# C:/src/app/.git
```

`commondir` points back to the shared `.git`, and `gitdir` points to the worktree's `.git` file. That
two-way link is what `git worktree repair` fixes after a folder was moved by hand.

```mermaid
flowchart LR
    subgraph repo["C:/src/app/.git (shared)"]
        objects["objects/ and packed-refs"]
        refs["refs/heads, refs/tags, refs/stash"]
        config["config and hooks/"]
        admin1["worktrees/app-hotfix/ (HEAD, index)"]
        admin2["worktrees/app-review/ (HEAD, index)"]
    end
    main["C:/src/app (main worktree, feat/143-export)"]
    hotfix["C:/src/app-hotfix (hotfix/1.4.1)"]
    review["C:/src/app-review (detached at origin/main)"]
    main --> repo
    hotfix -->|".git file"| admin1
    review -->|".git file"| admin2
    admin1 --> objects
    admin2 --> objects
```

## Creating worktrees: every form of add

```bash
# Existing local branch
git worktree add ../app-hotfix hotfix/1.4.1

# New branch from a start point (-B resets the branch if it already exists)
git worktree add -b feat/143-export ../app-export origin/main

# Only a path: creates a branch named after the folder ("app-spike") from HEAD
git worktree add ../app-spike

# Branch that exists only on the remote: Git creates a local tracking branch
git worktree add ../app-feat-150 feat/150-csv
# same as: git worktree add --track -b feat/150-csv ../app-feat-150 origin/feat/150-csv

# Explicit tracking setup
git worktree add --track -b feat/151-pdf ../app-feat-151 origin/feat/151-pdf

# Detached HEAD: look at code without taking a branch
git worktree add --detach ../app-review origin/main

# New unborn branch with an empty index (Git 2.42 and later)
git worktree add --orphan -b gh-pages ../app-pages

# Create it locked, for a folder on removable or network storage
git worktree add --lock --reason "on USB drive" E:/app-usb main
```

Notes on the less obvious forms:

- The remote guess only works when exactly one remote has a branch with that name. With several
  remotes, set `checkout.defaultRemote=origin`. `--guess-remote` (or `worktree.guessRemote=true`) also
  applies the guess to the "only a path" form.
- `--orphan` gives you a branch with no history, which I use for a `gh-pages` style branch. Until the
  first commit, `git worktree list` shows its `HEAD` as `0000000`.
- `--no-checkout` creates the worktree without files, useful before setting up sparse checkout in it.

## One branch, one worktree

Git refuses to check out a branch that another worktree already has:

```text
$ git worktree add ../app-main2 main
fatal: 'main' is already used by worktree at 'C:/src/app'

$ git switch hotfix/1.4.1
fatal: 'hotfix/1.4.1' is already used by worktree at 'C:/src/app-hotfix'

$ git branch -d hotfix/1.4.1
error: cannot delete branch 'hotfix/1.4.1' used by worktree at 'C:/src/app-hotfix'
```

Before Git 2.42 the message said "is already checked out at". The rule exists because two working trees
moving one branch would leave one of them with a stale index. If you need the same code twice, use
`--detach`. `-f` overrides the check, and I have never needed it.

## Listing, moving, locking, removing

```bash
git worktree list
# C:/src/app          3f2a9c1 [feat/143-export]
# C:/src/app-hotfix   8d41b07 [hotfix/1.4.1]
# C:/src/app-review   5c0e2aa (detached HEAD)

git worktree list -v              # adds "locked: <reason>" and "prunable: <reason>" lines
git worktree list --porcelain -z  # stable format for scripts, NUL-terminated

git worktree move ../app-review ../review
git worktree lock --reason "on USB drive" E:/app-usb
git worktree unlock E:/app-usb
git worktree remove ../review
git worktree remove --force ../app-spike    # discards uncommitted and untracked files
git worktree prune -n -v                    # show stale entries, delete nothing
git worktree prune
git worktree repair
```

The porcelain format is one attribute per line, and a blank line (or NUL with `-z`) ends each record:

```text
worktree C:/src/app
HEAD 3f2a9c1d0e...
branch refs/heads/feat/143-export

worktree C:/src/app-review
HEAD 5c0e2aa7b1...
detached

worktree E:/app-usb
HEAD 9b7d3e2f40...
branch refs/heads/main
locked on USB drive
```

What each command refuses to do, and why:

- `remove` refuses a worktree with modified or untracked files:
  `fatal: '../app-spike' contains modified or untracked files, use --force to delete it`. Ignored files
  such as `node_modules` do not count; they are deleted with the folder.
- `remove`, `move` and `add` refuse a **locked** worktree unless you give `--force` twice. Locking
  stops `prune` from deleting the admin folder of a worktree that is only offline, such as one on a
  USB drive.
- `move` cannot move the main worktree, and cannot move a worktree that contains submodules.
- The main worktree cannot be removed at all.

`repair` is for folders moved without `git worktree move`:

- Main repository moved: run `git worktree repair` in the main worktree, passing the new paths of
  any linked worktrees that are not where Git expects them.
- A linked worktree moved: run `git worktree repair` inside it.
- Both moved: run it in the main worktree with the new linked paths as arguments.

### Relative paths (Git 2.48 and later)

By default the `.git` file and the admin folder store absolute paths. If the whole folder moves, or a
container mounts it at another path, every link breaks. Git 2.48 added relative links:

```bash
git worktree add --relative-paths ../app-x feat/x
git config worktree.useRelativePaths true   # default for new worktrees
```

This turns on `extensions.relativeWorktrees` in the repository. Older Git versions refuse to open a
repository with an extension they do not know, so only do it when every tool that touches the
repository (IDE, CI images, containers) has Git 2.48 or later. `git worktree repair --relative-paths`
converts existing links.

## When I reach for a worktree

- **Reviewing a pull request in the middle of a feature.** `gh pr checkout` would switch my current
  folder. Instead: `git fetch origin pull/152/head:pr-152` and `git worktree add ../app-pr-152 pr-152`.
  My half-done feature stays exactly where it is, including staged changes.
- **A hotfix without stashing.** `git worktree add -b hotfix/1.4.2 ../app-hotfix v1.4.1`. Fix, push,
  open the PR, `git worktree remove`. No `git stash pop` conflicts afterwards.
- **Long test runs.** End-to-end tests run for 20 minutes in `../app-e2e` while I keep editing in the main
  worktree. Each has its own build output, so they do not overwrite each other.
- **Comparing behaviour.** Old and new versions side by side, both running, without rebuilding one each
  time I switch.
- **One worktree per AI coding agent.** See the next section.

## One worktree per AI coding agent

When I run several coding agents in parallel, each gets its own worktree and its own branch. Two agents
in one folder overwrite each other's files, stage each other's changes and run tests against a mix of
both. With worktrees, each agent sees a clean checkout, and I review each branch as a normal pull
request.

```bash
git fetch origin
git worktree add -b agent/154-docs ../app-agent-docs origin/main
git worktree add -b agent/155-tests ../app-agent-tests origin/main
```

What I learned the hard way:

- **Still shared:** branches, tags and stashes. An agent that runs `git stash` and another that runs
  `git stash pop` can swap work. An agent that deletes or force-pushes branches affects all of them.
  Tell agents to stay on their own branch and never touch `git worktree prune`, `git gc` or other
  branches.
- **Ports and services.** Two agents starting `npm run dev` both want port 3000. Give each worktree its
  own `.env` with a different port, database name or container name.
- **Dependencies.** Each worktree needs its own install. See
  [Dependencies and build output](#dependencies-and-build-output).
- **Identity.** With per-worktree config (below), each agent worktree can commit with its own
  `user.name` and `user.email`, which makes agent commits easy to spot in `git log`.
- **Cleanup.** Agents leave worktrees behind. I run the cleanup steps at the end of this page weekly.

## Folder layouts

### Sibling folders

The main clone stays a normal clone, and worktrees go next to it:

```text
C:/src/
  app/              main worktree, .git directory lives here
  app-hotfix/       linked worktree
  app-review/       linked worktree
```

This is what I use for most repositories. Nothing special to set up, every tool understands the main
clone, and a worktree inside the main clone would show up as an untracked folder.

The downside: the main worktree is special. You cannot remove or `move` it, and its branch is "stuck"
there.

### A bare repository with worktrees inside

For repositories where I always have several branches open, I use one container folder with a bare
repository and every branch as a worktree:

```text
C:/src/app/
  .bare/            bare repository (objects, refs, config)
  .git              file containing "gitdir: ./.bare"
  main/             worktree
  hotfix-1.4.2/     worktree
  agent-docs/       worktree
```

```bash
mkdir app
cd app
git clone --bare https://github.com/contoso/app.git .bare
echo "gitdir: ./.bare" > .git
# clone --bare does not set up remote-tracking branches; add the fetch refspec
git config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"
git fetch origin
git worktree add main main
git worktree add -b hotfix/1.4.2 hotfix-1.4.2 origin/main
```

Run this in Git Bash. In Windows PowerShell 5.1, `>` writes UTF-16 and Git cannot read the `.git` file;
use `Set-Content -Path .git -Value 'gitdir: ./.bare' -Encoding ascii` there instead.

`git worktree list` then shows `.bare` as `(bare)` and every branch folder as an equal peer. Running Git
commands in `C:/src/app` itself works on the bare repository, which is handy for `git fetch` and
`git worktree` commands.

Trade-offs:

| | Sibling folders | Bare repository container |
| --- | --- | --- |
| Setup | Nothing extra | Four commands, plus the fetch refspec |
| Every branch equal | No, the main worktree is special | Yes |
| All folders of one project in one place | No, they mix with other repositories | Yes |
| Tool support | Everything works | Some tools assume a `.git` directory at the top |
| Opening the parent folder in an editor | Not an issue | Indexes every worktree at once; open one worktree instead |

:::warning
In the bare layout, `core.bare=true` sits in the shared config. If you later turn on
`extensions.worktreeConfig`, every worktree stops working with
`fatal: this operation must be run in a work tree`. Move the setting into the bare repository's own
`config.worktree` first, as described in the next section.
:::

## Per-worktree config

By default all worktrees read the same `config`. To give one worktree its own settings, turn on the
extension once, then write with `--worktree`:

```bash
git config extensions.worktreeConfig true

# in the agent worktree only
git config --worktree user.name "Docs Agent"
git config --worktree user.email "docs-agent@contoso.com"

git config --show-origin --show-scope user.email
```

The values go to `.git/worktrees/<name>/config.worktree` (for the main worktree, `.git/config.worktree`).
Without the extension, `git config --worktree` fails with
"--worktree cannot be used with multiple working trees unless the config extension worktreeConfig is
enabled".

Rules from the manual:

- Old Git versions refuse a repository with this extension, the same caveat as relative paths.
- `core.bare` and `core.worktree` must never be in the shared config once the extension is on. If the
  main repository is bare, move it:

```bash
git config --unset core.bare
git config --file .bare/config.worktree core.bare true
```

- `git sparse-checkout set` turns the extension on by itself and stores `core.sparseCheckout` per
  worktree. A worktree added from a sparse worktree starts with the same sparse patterns.

## Dependencies and build output

Untracked and ignored files belong to one worktree. A new worktree has no `node_modules`, no `.env`, no
`bin/` or `obj/`, no `.venv`. That is mostly good: each branch builds against its own lockfile, and
two builds never write to the same folder. The cost is disk space and install time.

What I do, in order of preference:

1. **Let the package manager share the files.** pnpm keeps one content-addressable store per disk and
   hard-links (or reflinks) files into each `node_modules`, so a second worktree costs little extra
   space. This only works when the store and the worktree are on the same drive; across drives pnpm
   copies. npm and the NuGet cache avoid the download but still copy files into each worktree.
2. **Install per worktree and accept the cost.** For most repositories, a fresh `npm ci` is cheaper than
   debugging a shared folder.
3. **Share a folder with a link, only for read-only data.** Large test fixtures or a model cache that no
   branch modifies are good candidates.

On Windows a directory junction needs no admin rights and no Developer Mode, unlike a symlink (see
[Git on Windows](/docs/git/git-on-windows)):

```powershell
New-Item -ItemType Junction -Path C:\src\app-review\fixtures -Target C:\src\app\fixtures
cmd /c rmdir C:\src\app-review\fixtures   # removes the link only
```

Why I do not share `node_modules` this way:

- Two branches with different lockfiles need different packages. A shared folder is right for one of
  them at most.
- Node.js resolves symlinks and junctions to their real path by default, so packages inside the shared
  folder resolve their own imports from the main worktree, not from the worktree you are running.
- Deleting the worktree, or `rm -rf node_modules` from a script, can follow the link and empty the
  target. In Windows PowerShell 5.1, `Remove-Item -Recurse` on a junction has been reported to delete
  the target's contents (not verified on current builds). `cmd /c rmdir` removes only the link.
- Native modules, file watchers and TypeScript can see two paths for one file and report duplicate types
  or stale results.

## Gotchas

- **Deleting a worktree folder by hand.** The admin folder stays, and Git still thinks the branch is in
  use. `git worktree list -v` shows `prunable: gitdir file points to non-existent location`. Trying to add
  the same path again fails with `is a missing but already registered worktree`. Fix it with
  `git worktree prune`. Git also prunes stale entries on its own during `git gc`, after
  `gc.worktreePruneExpire` (default three months).
- **Submodules.** The manual still calls multiple checkouts of a superproject "NOT recommended", because
  submodule support is incomplete. Each worktree needs its own `git submodule update --init`, `move`
  refuses, and `remove` needs `--force`. In repositories with submodules I prefer a second clone.
- **Hooks are shared.** Hooks live in the shared `.git/hooks`, so a hook change affects every worktree.
  Git runs hooks from the root of the worktree that triggered them, so a relative `core.hooksPath` such
  as `.husky` resolves inside each worktree and runs that branch's version of the scripts. Hooks that
  hard-code an absolute repository path break; use `git rev-parse --show-toplevel`.
- **IDE confusion.** Open each worktree as its own window. An editor opened on a parent folder that
  contains several worktrees indexes and watches all of them, and search results mix branches. Some Git
  integrations show every worktree's changes in one panel; check which folder a diff belongs to before
  you discard anything.
- **Long paths on Windows.** Worktree folders add to the path length. Keep them short (`C:\src\app-hf`
  instead of `C:\Users\alice\source\repos\app-hotfix-1.4.2`) and set `core.longpaths`, as described in
  [Git on Windows](/docs/git/git-on-windows).
- **"Dubious ownership".** Git checks the owner of each worktree folder. If a worktree was created from an
  elevated terminal or by another account, you get the `safe.directory` error for that folder even
  though the main clone works. Fix the owner, or trust that path narrowly; the details are in
  [Git on Windows](/docs/git/git-on-windows).
- **`git clean` and stash.** `git clean -fdx` only cleans the current worktree. `git stash` is shared,
  so a stash made in one worktree shows up in `git stash list` everywhere.

## Cleaning up after merged branches

After a pull request is merged:

```bash
git fetch --prune origin
git worktree list
git worktree remove ../app-feat-150
git branch -d feat/150-csv        # use -D after a squash merge: Git cannot see it as merged
git worktree prune
```

With squash merges, `git branch -d` refuses because the branch commits are not in `main`. Check that the
pull request was merged, then use `-D`. Branches whose upstream was deleted show `[gone]` in
`git branch -vv`:

```bash
git branch -vv | grep ': gone]'
```

Remove the worktree before the branch. While a worktree has the branch checked out, `git branch -d`
refuses with the "used by worktree" error shown earlier.

## References

- [git-worktree documentation](https://git-scm.com/docs/git-worktree)
- [gitrepository-layout documentation](https://git-scm.com/docs/gitrepository-layout)
- [git-config documentation](https://git-scm.com/docs/git-config)
- [git-sparse-checkout documentation](https://git-scm.com/docs/git-sparse-checkout)
- [Git 2.42 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.42.0.adoc)
- [Git 2.48 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.48.0.adoc)
