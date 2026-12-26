---
sidebar_position: 5
description: "The Git commands I reach for when the basics are not enough: bisect, worktrees, blame that skips reformat commits, pickaxe search, range-diff, partial and sparse clones, submodules vs subtree, Git LFS, hooks, aliases, background maintenance and Scalar."
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git bisect run
  - git worktree
  - git blame ignore revs
  - git log pickaxe -S -G
  - git range-diff
  - git partial clone blob:none
  - git sparse-checkout
  - git submodule vs subtree
  - git lfs
  - git hooks core.hooksPath
  - git maintenance scalar
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git Power Tools

Most days I use ten Git commands. This page is about the other ones: the commands that turn a
two-hour hunt into a ten-minute one, or make a huge repository usable again. Each section says when the
tool is worth it and where it bites.

It assumes the basics from [Git Fundamentals](/docs/git/git-fundamentals) and
[Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing).

## Find the commit that broke it: bisect

`git bisect` does a binary search through history. You mark one commit as good and one as bad, Git checks
out the commit in the middle, you test it, and it halves the range again. 1,000 commits take about 10
steps.

```bash
git bisect start
git bisect bad                 # the current commit is broken
git bisect good v1.4.0         # this release was fine
# Git checks out a commit in the middle. Test it, then tell Git:
git bisect good                # or: git bisect bad, or: git bisect skip
# ...repeat until Git prints "<sha> is the first bad commit"
git bisect log                 # what you answered so far
git bisect reset               # go back to the branch you started on
```

### Let a script do the testing

If you can write a command that exits 0 when the commit is good and non-zero when it is bad, Git runs
the whole search for you:

```bash
cp scripts/repro.sh /tmp/repro.sh          # keep the test outside the repository
git bisect start HEAD v1.4.0               # bad first, then good
git bisect run sh -c 'npm ci || exit 125; /tmp/repro.sh'
git bisect reset
```

How `bisect run` reads the exit code:

- `0` means good.
- `1` to `127`, except `125`, means bad.
- `125` means "cannot test this commit", and Git skips it. Use it for commits that do not build.
- Anything else, such as a script killed by a signal, aborts the bisect.

Gotchas from real hunts:

- Copy the test script out of the working tree first. Old commits do not have it, and Git checks them
  out one after another.
- `npm test` often exits `1` for a build failure too, which Git reads as "bad". That is why the example
  turns a failed install into `125`.
- With merge commits on `main`, `git bisect start --first-parent` only tests mainline commits. You get
  the merge that brought the bug in, which is usually what you want first.
- Bisect is only as good as your history. With squash merges, every step is one reviewed change, which
  is one more reason I squash (see [Team Workflows](/docs/git/team-workflows)).
- For "when did it get faster" instead of "when did it break", rename the terms:
  `git bisect start --term-old=slow --term-new=fast`.

## Several branches at once: worktree

`git worktree` gives one repository several working directories, each with its own branch checked out.
I use it when a hotfix interrupts feature work, or to run a long test suite on one branch while I keep
coding on another. No stash, no second clone.

```bash
git worktree add ../app-hotfix hotfix/1.4.1                 # existing branch
git worktree add -b feat/143-export ../app-export origin/main   # new branch from origin/main
git worktree list
git worktree remove ../app-hotfix
```

All worktrees share one object database, one config and the same branches and stashes. Each has its own
`HEAD`, index and working files.

Gotchas:

- **A branch can be checked out in only one worktree.** Trying a second time fails with an error that the
  branch is already used by (older Git: already checked out at) another worktree. That protects you from
  two working directories moving the same branch. To look at the same code, check it out detached:
  `git worktree add --detach ../app-review origin/main`.
- Untracked files are per worktree. `node_modules`, `.env` files and build output are not there in the
  new directory. Install and configure again.
- Remove worktrees with `git worktree remove`. If you deleted the folder by hand, Git still thinks the
  branch is checked out there. `git worktree prune` cleans up the stale entry.
- `git worktree remove` refuses when the worktree has uncommitted changes. That is a feature. Use
  `--force` only after you looked.
- Put worktrees next to the main clone, not inside it, so tools and `git status` do not see them as
  untracked folders.

For layouts, per-worktree config, dependencies and one worktree per AI agent, see [Git Worktrees](/docs/git/worktrees).

## Blame that skips noise

Plain `git blame` stops at the last commit that touched a line, which is often a reformat or a file move.
Three flags make it point at the commit that actually wrote the code:

```bash
git blame -w -C -C -- src/auth/session.ts
git blame -w -C -C -L 120,160 -- src/auth/session.ts
```

- `-w` ignores whitespace changes, so re-indenting does not take the blame.
- `-C` follows lines that were moved or copied from other files changed in the same commit.
- `-C -C` also looks at other files in the commit that created the file. A third `-C` searches every
  commit, which is slow on large repositories.

### Ignore reformat commits for everyone

When a team runs a formatter over the whole codebase, that commit owns every line. List such commits in a
`.git-blame-ignore-revs` file at the repository root, one full commit hash per line:

```text
# .git-blame-ignore-revs
# Apply Prettier to the whole repository
8f3c2a1b9d0e7f6a5b4c3d2e1f0a9b8c7d6e5f4a
# Convert tabs to spaces in src/
1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e
```

- Git 2.98 and later use this file automatically when it exists at the top of the working tree.
- Older versions, including the current Git for Windows 2.56 line, need one setting per clone:
  `git config blame.ignoreRevsFile .git-blame-ignore-revs`.
- GitHub's blame view reads the same file from the repository root.

The gotcha: with squash merges the commit hash on `main` is not the hash on your branch. Add the hash of
the squash commit after it lands, in a follow-up PR. The same applies after any rebase.

## Search history: pickaxe, follow and line history

`git log` can search the content of changes, not just messages:

```bash
git log -S "MAX_RETRIES" --oneline                 # commits that changed how often the string appears
git log -G "retry\(.*\)" --oneline -p              # commits with an added or removed line matching a regex
git log --follow --oneline -- src/auth/session.ts  # history of one file across renames
git log -L 40,60:src/auth/session.ts               # history of a line range
git log -L :refreshToken:src/auth/session.ts       # history of one function
```

- `-S` (the "pickaxe") finds commits where the number of occurrences of the string changed. It is the
  fastest way to answer "when was this constant added" or "who deleted this function". A commit that only
  moves the line inside the file does not change the count, so `-S` will not show it.
- `-G` matches any added or removed line against a regular expression, so it also catches moved and
  edited lines. It is slower and noisier.
- `--follow` works with exactly one path. Rename detection is a similarity guess, so a file that was
  renamed and heavily rewritten in one commit can lose its history. Rename in its own commit.
- `-L :name:file` finds the function with Git's function-name rules. For languages Git does not know by
  default, add a diff driver in `.gitattributes`, for example `*.cs diff=csharp`, and the matching gets
  much better.

## Compare two versions of a branch: range-diff

After a rebase, a plain diff between the old and new branch is useless because the base moved.
`git range-diff` compares the two series commit by commit. I run it before every force push of a
reviewed branch:

```bash
git fetch
# reviewers saw origin/feat/142-login-rate-limit; I am about to push HEAD
git range-diff origin/main origin/feat/142-login-rate-limit HEAD

# right after a local rebase: compare with the branch tip before the rebase
git range-diff origin/main ORIG_HEAD HEAD
```

Reading the output:

- `=` the commit is unchanged.
- `!` the commit changed. The nested diff shows how the patch itself changed.
- `<` the commit exists only in the old series. `>` only in the new one.

The gotcha: `ORIG_HEAD` is overwritten by the next reset, merge or rebase. Use it right away, or use the
reflog. Force push rules are in [Team Workflows](/docs/git/team-workflows#force-push).

## Big repositories: partial, shallow and sparse

### Partial clone vs shallow clone

```bash
git clone --filter=blob:none https://github.com/contoso/app.git   # blobless
git clone --filter=tree:0 https://github.com/contoso/app.git      # treeless
git clone --depth 1 https://github.com/contoso/app.git            # shallow
git fetch --unshallow                                             # make a shallow clone complete
```

| | Blobless (`--filter=blob:none`) | Treeless (`--filter=tree:0`) | Shallow (`--depth 1`) |
| --- | --- | --- | --- |
| Downloads up front | All commits and trees, file contents only for the checkout | All commits, trees and contents only for the checkout | Only the latest commits |
| Full history in `git log` | Yes | Yes | No |
| Later downloads | File contents on demand: `blame`, `log -p`, checking out old commits | Trees and contents on demand, often many round trips | None, history is simply missing |
| Best for | Daily development in a big repository | One-off CI builds that are thrown away | One-off CI builds that are thrown away |
| Main cost | Some commands need the network | Normal development gets slow | `merge-base`, `describe`, `blame` and changelog tools give wrong results |

My rule: blobless for developers, shallow or treeless only for throwaway builds. A partial clone also
needs server support. GitHub and GitLab support it.

The shallow trap I see most often is in CI. `actions/checkout` fetches one commit by default, so
`git describe` finds no tags and changelog tools see a single commit. Ask for full history when a job
needs it:

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0   # full history, needed for git describe and changelog generators
```

### Sparse-checkout

Partial clone reduces what you download. Sparse-checkout reduces what is in the working tree. In a
monorepo you can combine them:

```bash
git clone --filter=blob:none --sparse https://github.com/contoso/monorepo.git
cd monorepo
git sparse-checkout set services/api libs/shared
git sparse-checkout add tools/scripts
git sparse-checkout list
git sparse-checkout disable        # back to a full working tree
```

Cone mode is the default. You list directories, and files in the top-level directory are always
included. The older pattern mode is deprecated.

Gotchas: IDE search and `git grep` do not see excluded folders, and a build that reads files outside the
sparse set fails with confusing "file not found" errors. Add the folder; do not copy files in by hand.

## Submodules vs subtree

Both put another repository inside yours. They make opposite trade-offs.

| | Submodule | Subtree |
| --- | --- | --- |
| What your repository stores | A pointer to one commit of the other repository, plus `.gitmodules` | The other project's files, committed into your tree |
| Cloning | Needs `--recurse-submodules` or `git submodule update --init --recursive` | A normal clone has everything |
| Updating | `git submodule update --remote`, then commit the new pointer | `git subtree pull --prefix=vendor/lib <url> main --squash` |
| Sending changes back | Commit and push inside the submodule, then commit the pointer | `git subtree push`, slow on long histories |
| Typical failure | Empty folder after clone, detached `HEAD` inside, forgotten pointer bump | Nobody remembers the commands; history grows without `--squash` |
| Fits | A separately versioned component pinned to an exact commit | Vendoring a small library you rarely update |

If a package manager can deliver the dependency (npm, NuGet, Maven, Go modules), use that instead of
either. When I do use submodules, I set `git config --global submodule.recurse true` so checkout, pull
and switch keep them in sync. `git subtree` lives in Git's `contrib` folder. Git for Windows includes
it, but some Linux distributions ship it as a separate package.

## Large binary files: Git LFS

Git stores every version of every file. A 200 MB video edited ten times is 2 GB in every clone, forever.
GitHub blocks files over 100 MiB in normal Git. [Git LFS](https://git-lfs.com/) stores a small pointer in
Git and the real content on an LFS server.

```bash
git lfs install                    # once per machine, adds the LFS filters to your global config
git lfs track "*.psd" "*.mp4"      # writes rules to .gitattributes
git add .gitattributes design/logo.psd
git commit -m "chore: store design files in LFS"
git lfs ls-files                   # what is stored in LFS
```

The rules `git lfs track` writes to `.gitattributes`:

```text
*.psd filter=lfs diff=lfs merge=lfs -text
*.mp4 filter=lfs diff=lfs merge=lfs -text
```

Gotchas:

- Commit `.gitattributes` **before** or together with the binary files. `track` does not convert files
  that are already committed.
- To move existing history into LFS, `git lfs migrate import --include="*.psd" --everything` rewrites
  every commit. That needs a force push and a fresh clone for everyone. Plan it like a migration.
- A machine without Git LFS checks out the small pointer text files instead of the content. Builds then
  fail in strange ways.
- LFS storage and bandwidth are metered on GitHub. In CI, only fetch LFS content in jobs that need it
  (`actions/checkout` has an `lfs` input that is off by default), or set `GIT_LFS_SKIP_SMUDGE=1`.

## Hooks

Hooks are scripts that Git runs at certain points. The client-side ones I actually use:

- `pre-commit`: run the formatter and linter on staged files.
- `commit-msg`: check the message format, for example
  [Conventional Commits](/docs/git/team-workflows#conventional-commits).
- `pre-push`: run fast tests before pushing.

**Hooks are not cloned.** `.git/hooks` is outside version control on purpose: if cloning could install
hooks, cloning a repository would run its code on your machine. To share hooks, commit them to a folder
and point Git at it:

```bash
mkdir .githooks
# create .githooks/commit-msg (below), then:
git add --chmod=+x .githooks/commit-msg   # executable bit for macOS and Linux teammates
git config core.hooksPath .githooks       # every developer runs this once per clone
```

```bash
#!/bin/sh
# .githooks/commit-msg: reject subjects that are not Conventional Commits
subject=$(head -n 1 "$1")
case "$subject" in
  Merge\ *|Revert\ *|fixup!\ *|squash!\ *) exit 0 ;;
esac
pattern='^(feat|fix|docs|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: .+'
if ! printf '%s\n' "$subject" | grep -Eq "$pattern"; then
  echo "commit-msg: use Conventional Commits, for example 'fix(auth): handle revoked token'" >&2
  exit 1
fi
```

Gotchas:

- `git commit --no-verify` skips `pre-commit` and `commit-msg`. Hooks are a convenience for fast
  feedback. The real gate is CI and branch rules.
- Setting `core.hooksPath` makes Git ignore `.git/hooks` completely. Tools that install into
  `.git/hooks`, such as the pre-commit framework, refuse to install or silently stop running when it is
  set. Pick one mechanism per repository. Husky, for example, works by setting `core.hooksPath` itself.
- On Windows, Git runs hooks with its bundled shell, so `#!/bin/sh` scripts work there too. Keep them
  POSIX `sh`, not Bash-only.

## Aliases worth having

Put these in `~/.gitconfig`. Aliases that start with `!` run as shell commands from the top of the
working tree.

```ini
[alias]
  st = status -sb
  lg = log --oneline --graph --decorate
  last = log -1 --stat
  recent = branch --sort=-committerdate --format='%(committerdate:relative)%09%(refname:short)'
  amend = commit --amend --no-edit
  unstage = restore --staged
  undo = reset --soft HEAD~1
  pushf = push --force-with-lease --force-if-includes
  gone = "!git fetch --prune && git branch -vv | awk '/: gone]/{print $1}'"
```

- `undo` takes back the last commit but keeps its changes staged. For anything bigger, see
  [Undo and Recovery](/docs/git/undo-and-recovery).
- `gone` lists local branches whose upstream was deleted, which after squash merges is the list of
  branches you can delete with `git branch -D`.
- Do not alias over a real command name. Git ignores aliases that shadow built-in commands.

## Keep big repositories fast: maintenance and Scalar

`git maintenance start` registers the current repository and schedules background jobs: hourly, daily
and weekly runs through cron or systemd timers on Linux, launchd on macOS and Task Scheduler on Windows.

```bash
git maintenance start      # register this repository and create the schedule
git maintenance run --task=commit-graph
git maintenance stop       # remove the schedule for all repositories
git maintenance unregister # stop maintaining this repository
```

What you get:

- **prefetch** downloads new objects hourly into `refs/prefetch/`. It does not move `origin/*`, so it does
  not interfere with `--force-with-lease` the way an IDE's background fetch can. Your next `git fetch` is
  just faster.
- **commit-graph** and incremental repacks keep `log`, `merge-base` and `status` fast without a big
  `git gc` pause.
- It turns off foreground auto maintenance in that repository (`maintenance.auto = false`), so commands
  stop pausing to run `gc`.

`scalar` ships with Git and applies the recommended settings for very large repositories in one step.
`scalar clone` makes a blobless clone with sparse-checkout enabled, places the working tree in a `src`
folder and starts background maintenance. `scalar register` applies the same settings to a repository
you already have. On Windows and macOS it also turns on Git's built-in file system monitor, which makes
`git status` much faster in big working trees. Without Scalar, enable it per repository with
`git config core.fsmonitor true`.

```bash
scalar clone https://github.com/contoso/monorepo.git   # creates monorepo/src
scalar register                                        # inside an existing clone
```

For a normal-sized repository you do not need any of this. I start using it when `git status` takes more
than a second.

## References

- [git-bisect documentation](https://git-scm.com/docs/git-bisect)
- [git-worktree documentation](https://git-scm.com/docs/git-worktree)
- [git-blame documentation](https://git-scm.com/docs/git-blame)
- [Git 2.98.0 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
- [GitHub Docs: Viewing and understanding files (ignore revisions in blame)](https://docs.github.com/en/repositories/working-with-files/using-files/viewing-and-understanding-files)
- [git-log documentation](https://git-scm.com/docs/git-log)
- [git-range-diff documentation](https://git-scm.com/docs/git-range-diff)
- [Partial clone design notes](https://git-scm.com/docs/partial-clone)
- [git-clone documentation](https://git-scm.com/docs/git-clone)
- [GitHub Blog: Get up to speed with partial clone and shallow clone](https://blog.github.com/open-source/git/get-up-to-speed-with-partial-clone-and-shallow-clone/)
- [git-sparse-checkout documentation](https://git-scm.com/docs/git-sparse-checkout)
- [Pro Git: Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- [git-subtree documentation](https://github.com/git/git/blob/master/contrib/subtree/git-subtree.adoc)
- [Git LFS](https://git-lfs.com/)
- [GitHub Docs: About Git Large File Storage](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage)
- [githooks documentation](https://git-scm.com/docs/githooks)
- [Pro Git: Git Configuration](https://git-scm.com/book/en/v2/Customizing-Git-Git-Configuration)
- [git-maintenance documentation](https://git-scm.com/docs/git-maintenance)
- [scalar documentation](https://git-scm.com/docs/scalar)
