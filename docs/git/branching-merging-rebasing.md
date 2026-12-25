---
sidebar_position: 2
description: "Branches as movable pointers, switch and restore, fast-forward and three-way merges, squash merges, interactive rebase with autosquash and update-refs, cherry-pick, conflict resolution with zdiff3 and rerere, and when to merge, rebase or squash."
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git merge vs rebase
  - git fast-forward merge
  - git ort merge strategy
  - git interactive rebase autosquash
  - git rebase update-refs
  - git cherry-pick -x
  - git zdiff3
  - git rerere
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Branching, Merging and Rebasing

Branching in Git is cheap. Integrating branches is where teams lose time: noisy history, repeated
conflicts, and the occasional force push that eats someone's work. This page covers how each
integration method works, so you can pick one on purpose.

If the object model and refs are new to you, read [Git Fundamentals](/docs/git/git-fundamentals)
first.

## A branch is a movable pointer

A branch is a ref that holds one commit hash. That is all. Committing on a branch writes a new commit
whose parent is the old tip, then moves the branch to it. Creating a branch does not copy files.
Deleting a branch deletes the pointer, not the commits (they stay until garbage collection, and the
reflog can find them).

```bash
git branch                       # local branches
git branch -vv                   # with upstream and ahead/behind counts
git branch --merged main         # branches already contained in main, safe to delete
git branch -d feature/login      # delete, refuses if not merged
git branch -D feature/login      # force delete
```

## switch and restore vs checkout

`git checkout` does two unrelated jobs: it switches branches, and it overwrites files from the index
or a commit. The second job silently throws away uncommitted edits, and the same command line can mean
either job depending on whether a branch or a file has that name.

Git 2.23 split these into two commands, and Git 2.51 declared them no longer experimental:

| Task | Old | New |
| --- | --- | --- |
| Switch branch | `git checkout main` | `git switch main` |
| Create and switch | `git checkout -b feature/x` | `git switch -c feature/x` |
| Go back to the previous branch | `git checkout -` | `git switch -` |
| Inspect a commit | `git checkout v1.0` | `git switch --detach v1.0` |
| Discard edits to a file | `git checkout -- app.ts` | `git restore app.ts` |
| Unstage a file | `git reset HEAD app.ts` | `git restore --staged app.ts` |
| Take a file from another commit | `git checkout main~2 -- app.ts` | `git restore --source=main~2 app.ts` |

I use `switch` and `restore` in scripts and when teaching, because each one can only do one kind of
damage. `git checkout` is not deprecated and the Git project has said it will stay. If you do use it
with files, always put `--` before the paths so a file named like a branch is not misread.

## Fast-forward vs three-way merge

When you run `git merge feature` on `main`, there are two cases.

**Fast-forward.** `main` has no new commits since `feature` branched off. Git just moves the `main`
pointer forward to the tip of `feature`. No new commit is created, and the history stays a straight
line.

**Three-way merge.** Both branches have new commits. Git finds the merge base (the best common
ancestor), compares both tips against it, and creates a **merge commit** with two parents.

```mermaid
flowchart LR
  subgraph FF["Fast-forward"]
    direction LR
    A1["A"] --> B1["B (main before)"] --> C1["C"] --> D1["D (feature, main after)"]
  end
  subgraph TW["Three-way merge"]
    direction LR
    A2["A"] --> B2["B (merge base)"]
    B2 --> C2["C (main)"]
    B2 --> D2["D (feature)"]
    C2 --> M2["M (merge commit)"]
    D2 --> M2
  end
```

### The ort strategy

The default merge strategy is `ort` ("Ostensibly Recursive's Twin"). It replaced `recursive` as the
default in Git 2.34. It is much faster on large repositories and handles renames better. Since Git
2.50, asking for `-s recursive` simply runs `ort`. You almost never need to pick a strategy by hand.
Strategy **options** are more useful:

```bash
# Resolve conflicting hunks in favour of our side, but still merge their non-conflicting changes
git merge -X ours feature

# Ignore whitespace-only differences when matching lines
git merge -X ignore-space-change feature
```

Do not confuse `-X ours` (an option of `ort`) with `-s ours` (a strategy that throws away the other
branch's changes completely and only records the merge).

### --no-ff, --ff-only and squash merges

| Command | Result | When I use it |
| --- | --- | --- |
| `git merge feature` | Fast-forward if possible, merge commit otherwise | Default; fine for local work |
| `git merge --no-ff feature` | Always a merge commit | Keep a visible "feature landed here" point and allow a one-commit revert of the whole feature |
| `git merge --ff-only feature` | Fast-forward or fail | Updating a local branch from upstream; never creates a surprise merge |
| `git merge --squash feature` | Stages all changes as one diff, no commit, no merge recorded | Messy branch history that nobody needs to keep |

Two settings I put in every global config:

```bash
# git pull should never create a merge commit by accident
git config --global pull.ff only
# Or, if your team rebases local work on pull:
# git config --global pull.rebase true
```

Squash merge gotchas:

- After `git merge --squash feature`, you still need `git commit`. Git prepares a message listing the
  squashed commits.
- Git does not record that `feature` was merged. `git branch -d feature` refuses, and
  `git branch --merged` does not list it. Check the diff is really in `main`, then use `-D`.
- If another branch was built on top of `feature`, rebasing it onto `main` after the squash will
  replay commits whose changes are already there, often with conflicts. Use
  `git rebase --onto main feature child-branch` to replay only the child's own commits.

## Rebase

`git rebase main` takes the commits on your branch that are not in `main`, and replays them one by one
on top of the current `main`. Each replayed commit is a **new** commit with a new hash. The old ones
still exist until garbage collection, and `ORIG_HEAD` and the reflog point at them.

```bash
git switch feature/login
git fetch origin
git rebase origin/main

# On conflict: fix files, then
git add src/app.ts
git rebase --continue
# Or give up and return to exactly where you started
git rebase --abort
```

Why rebase: a linear history is easier to read, bisect and review. Each commit applies cleanly on the
current base.

Why not: it rewrites commits. Anyone who already has the old commits now has a diverged copy.

### Interactive rebase

`git rebase -i` opens a todo list of commits, oldest first. You edit the verbs, save, and Git runs the
list.

```bash
git rebase -i origin/main     # everything on this branch
git rebase -i HEAD~4          # the last 4 commits
```

```text
pick 1a2b3c4 Add login form
pick 5d6e7f8 Fix typo in login form
pick 9a0b1c2 Add password rules
pick 3d4e5f6 WIP debug logging

# Edit to:
pick 1a2b3c4 Add login form
fixup 5d6e7f8 Fix typo in login form
reword 9a0b1c2 Add password rules
drop 3d4e5f6 WIP debug logging
```

| Command | Effect |
| --- | --- |
| `pick` | Keep the commit as is |
| `reword` | Keep the changes, edit the message |
| `edit` | Stop after this commit so you can amend it or split it |
| `squash` | Fold into the previous commit and combine both messages |
| `fixup` | Fold into the previous commit and discard this commit's message |
| `drop` | Remove the commit (deleting the line does the same) |
| `exec` | Run a shell command, for example a test, and stop if it fails |

`git rebase -i --exec "npm test" origin/main` runs the tests after every commit. It is a cheap way to
make sure each commit builds on its own, which pays off later in `git bisect`.

### Fixup commits and --autosquash

Instead of rewriting the todo list by hand, mark the fix when you make it:

```bash
# Review comment on commit 1a2b3c4: fix it in a new commit that targets that commit
git add src/login.ts
git commit --fixup=1a2b3c4

# Later, fold every fixup into its target automatically
git rebase -i --autosquash origin/main
```

`--autosquash` moves each `fixup! ...` commit right after its target and marks it `fixup`. Since Git
2.44 it also works without `-i`. Set it as the default for interactive rebases:

```bash
git config --global rebase.autoSquash true
```

`git commit --fixup=amend:1a2b3c4` also replaces the target's message, and
`git commit --fixup=reword:1a2b3c4` changes only the message.

### Stacked branches and --update-refs

With stacked branches (`part-1`, then `part-2` built on it, then `part-3`), rebasing the top branch
used to leave the lower branches pointing at the old commits. `--update-refs` (Git 2.38+) moves every
local branch whose tip is inside the rebased range:

```bash
git switch part-3
git rebase -i --update-refs origin/main
# part-1 and part-2 are moved too; push all three
git push --force-with-lease origin part-1 part-2 part-3
```

```bash
git config --global rebase.updateRefs true
```

### The golden rule

**Do not rebase commits that other people have based work on.** Rebasing your own local or
personal branch is fine. Rebasing a shared branch like `main` or `release/*` forces everyone else to
recover by hand, and a careless `git pull` brings the old commits back as duplicates.

If you must update a branch you already pushed (your own PR branch, for example), push with a lease:

```bash
git push --force-with-lease --force-if-includes
```

`--force-with-lease` refuses if the remote branch moved since you last fetched it, so you do not
silently overwrite a teammate's push. `--force-if-includes` also checks that you actually integrated
what you fetched. Branch protection and team rules for this are in
[Team Workflows](/docs/git/team-workflows).

## Cherry-pick

`git cherry-pick` copies the change introduced by a commit onto the current branch as a new commit.

```bash
git switch release/2.4
git cherry-pick -x 9a0b1c2          # one commit
git cherry-pick -x 1a2b3c4..9a0b1c2 # range: excludes 1a2b3c4, includes 9a0b1c2
git cherry-pick -x 1a2b3c4^..9a0b1c2 # include 1a2b3c4 too
```

Always use `-x` when picking between long-lived branches. It appends
`(cherry picked from commit ...)` to the message, so later you can trace a hotfix back to the
original. Without it the two commits look unrelated.

Gotchas:

- Cherry-picking is a copy. If you later merge the source branch, Git usually notices that the
  change is already applied, but not always. Prefer fixing on the oldest branch and merging forward
  when your workflow allows it.
- Picking a merge commit needs `-m 1` to say which parent is the mainline.
- On conflict: resolve, `git add`, `git cherry-pick --continue`, or `git cherry-pick --abort`.

## Resolving conflicts

A conflict means both sides changed the same lines (or one side changed a file the other deleted).
Git stops, writes conflict markers into the file, and keeps all versions in the index as stages 1, 2
and 3.

```bash
git status                 # lists "both modified" paths
git diff                   # shows only the conflicted hunks
git ls-files -u            # the stage 1/2/3 entries per path
```

### Use zdiff3 conflict style

The default markers show only "ours" and "theirs". `zdiff3` (Git 2.35+) also shows the common
ancestor, and moves lines that are identical on both sides out of the conflict block. Seeing the
original is what tells you what each side intended.

```bash
git config --global merge.conflictStyle zdiff3
```

```text
<<<<<<< HEAD
const timeout = 30;
||||||| base
const timeout = 10;
=======
const timeoutMs = 10_000;
>>>>>>> feature/login
```

Here the base shows that one side raised the value and the other renamed it to milliseconds. The
right answer is `const timeoutMs = 30_000;`, which neither side has.

### Tools and picking a side

```bash
# Graphical or terminal merge tool
git config --global merge.tool vscode
git config --global mergetool.vscode.cmd 'code --wait --merge $REMOTE $LOCAL $BASE $MERGED'
git config --global mergetool.keepBackup false
git mergetool

# Take one side for a whole file
git checkout --ours -- package-lock.json
git checkout --theirs -- docs/changelog.md
git add package-lock.json docs/changelog.md
```

`git restore --ours path` and `git restore --theirs path` do the same as the `checkout` forms.

:::warning
During a **rebase**, "ours" is the branch you are rebasing onto (for example `main`), and "theirs" is
your own commit being replayed. It is the opposite of what most people expect. Check the file after
picking a side.
:::

For generated files such as lock files, do not hand-merge. Take one side, then regenerate
(`npm install`, `dotnet restore`) and commit the result.

When all files are resolved, `git add` them and continue with `git merge --continue`,
`git rebase --continue` or `git cherry-pick --continue`. Git 2.98 changed `git status` to suggest
`git merge --continue` instead of `git commit` at this point.

### rerere: reuse recorded resolutions

`rerere` ("reuse recorded resolution") remembers how you resolved a conflict and applies the same
resolution automatically next time the identical conflict appears. It pays off when you rebase a
long-running branch repeatedly, or when you test-merge and then abort.

```bash
git config --global rerere.enabled true
# Optional: also stage files that rerere resolved completely
git config --global rerere.autoUpdate true

# Recorded a wrong resolution? Forget it for one path
git rerere forget src/app.ts
```

Even with `autoUpdate`, review what rerere applied before you continue. It replays your past decision,
which might not be right for the new context.

## Merge, rebase or squash

| Situation | Use | Why |
| --- | --- | --- |
| Update your local feature branch with the latest `main` | Rebase | Keeps your branch linear; nobody else has these commits yet |
| Feature branch is shared with teammates | Merge `main` into it | Rewriting would break their clones |
| Land a PR whose commits are clean and meaningful | Rebase and merge, or merge with `--no-ff` | Keeps useful commits; `--no-ff` also gives a one-commit revert point |
| Land a PR with "fix typo", "WIP" commits | Squash merge | One clean commit on `main`; the detail stays in the PR |
| Long-lived release branch receives fixes | Merge forward, or cherry-pick with `-x` | Traceable; no rewriting of shared history |
| Pull from upstream into a local branch with no local commits | `--ff-only` | Fails loudly instead of creating a surprise merge |
| Tidy your own commits before review | Interactive rebase with `--autosquash` | Reviewers read a story, not your debugging session |

Whatever you choose, choose it as a team and enforce it in the hosting service's merge settings, so
history does not depend on who clicked the button. See [Team Workflows](/docs/git/team-workflows).

If a merge or rebase goes wrong, `git merge --abort` and `git rebase --abort` take you back. After
it has finished, see [Undo and Recovery](/docs/git/undo-and-recovery). For tools that make
history easier to inspect, see [Power Tools](/docs/git/power-tools).

## References

- [Basic Branching and Merging (Pro Git)](https://git-scm.com/book/en/v2/Git-Branching-Basic-Branching-and-Merging)
- [Rebasing (Pro Git)](https://git-scm.com/book/en/v2/Git-Branching-Rebasing)
- [git-switch](https://git-scm.com/docs/git-switch)
- [git-restore](https://git-scm.com/docs/git-restore)
- [git-merge](https://git-scm.com/docs/git-merge)
- [Merge strategies](https://git-scm.com/docs/merge-strategies)
- [git-rebase](https://git-scm.com/docs/git-rebase)
- [git-cherry-pick](https://git-scm.com/docs/git-cherry-pick)
- [git-mergetool](https://git-scm.com/docs/git-mergetool)
- [git-rerere](https://git-scm.com/docs/git-rerere)
- [Rerere (Pro Git)](https://git-scm.com/book/en/v2/Git-Tools-Rerere)
- [Upcoming breaking changes (BreakingChanges)](https://git-scm.com/docs/BreakingChanges)
- [Git 2.34 release notes (ort becomes the default)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.34.0.adoc)
- [Git 2.35 release notes (zdiff3)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.35.0.adoc)
- [Git 2.38 release notes (rebase --update-refs)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.38.0.adoc)
- [Git 2.44 release notes (autosquash without -i)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.44.0.adoc)
- [Git 2.98 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
