---
sidebar_position: 3
description: "A practical guide to undoing things in Git: restore, amend, reset soft/mixed/hard, revert including merge commits, reflog recovery, stash, fsck, safe git clean, and removing a leaked secret from history."
author: ShigureDD
tags:
  - Git
  - Security
  - Tooling
keywords:
  - git undo last commit
  - git reset soft mixed hard
  - git revert merge commit
  - git reflog recover deleted branch
  - git stash apply vs pop
  - git fsck lost-found
  - git clean dry run
  - git filter-repo remove secret
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Undo and Recovery

Git almost never loses committed work. Once something has been committed, or even just staged, it
exists as an object, and the reflog remembers where your branches pointed for weeks. The real
dangers are the few commands that touch **uncommitted** files, and rewriting history that other people
already have.

Two rules before anything else:

1. **Before a risky command, make a safety branch.** `git branch backup/before-reset` costs nothing.
2. **Has it been pushed and pulled by others?** If yes, prefer commands that add new commits
   (`git revert`) over commands that rewrite (`reset`, `rebase`, `--amend`).

## I want to undo...

| Situation | Command | Safe for pushed commits? |
| --- | --- | --- |
| Edits to a file I have not staged | `git restore path` | Yes (local only), but the edits are gone for good |
| A file I staged by mistake | `git restore --staged path` | Yes |
| The message or content of my last commit | `git commit --amend` | No, rewrites the commit |
| My last commit, keep the changes staged | `git reset --soft HEAD~1` | No |
| My last commit, keep the changes as unstaged edits | `git reset HEAD~1` | No |
| My last commit and all its changes | `git reset --hard HEAD~1` | No, and deletes uncommitted work |
| A commit that is already on a shared branch | `git revert <commit>` | Yes, adds a new commit |
| A merge that is already on a shared branch | `git revert -m 1 <merge-commit>` | Yes |
| A reset, rebase or amend I just did | `git reset --hard ORIG_HEAD` or use the reflog | Local fix |
| A branch I deleted | `git branch <name> <hash-from-reflog>` | Local fix |
| Work in progress, so I can switch tasks | `git stash push -u -m "message"` | Not history |
| Untracked files cluttering the tree | `git clean -n`, then `git clean -f` | Deletes files for good |
| A secret I committed | Rotate it first, then `git filter-repo` | Rewrites history; see below |

## Discard and unstage with restore

```bash
# Throw away unstaged edits in one file (cannot be undone)
git restore src/app.ts

# Unstage, keep the edits in the working tree
git restore --staged src/app.ts

# Both at once: back to the committed version
git restore --staged --worktree src/app.ts

# Bring back a file as it was two commits ago
git restore --source=HEAD~2 src/app.ts
```

`git restore path` is one of the few commands that destroys data Git never saw. If you are unsure,
run `git stash push -- path` instead; you can drop the stash later.

## Fix the last commit with --amend

```bash
# Forgot a file
git add src/forgotten.ts
git commit --amend --no-edit

# Fix only the message
git commit --amend -m "Add login timeout"

# Committed with the wrong identity: fix user.email first, then
git commit --amend --reset-author --no-edit
```

`--amend` does not edit the old commit. It creates a new commit and moves the branch to it. If the old
one was pushed, you now need a force push, with the same caveats as rebasing (see
[Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing)). For an older commit, use
`git commit --fixup` and an interactive rebase.

## reset: soft, mixed, hard

`git reset <commit>` moves the current branch to `<commit>`. The mode decides what else it touches.

| Mode | Moves branch (and HEAD) | Resets the index | Resets the working tree | Your changes end up |
| --- | --- | --- | --- | --- |
| `--soft` | Yes | No | No | Staged, ready to commit again |
| `--mixed` (default) | Yes | Yes | No | Unstaged edits in your files |
| `--hard` | Yes | Yes | Yes | Gone from files; old commits still in the reflog |
| `--keep` | Yes | Yes | Only files that differ between the commits | Aborts if it would overwrite your local edits |

```mermaid
flowchart LR
  R["git reset target"] --> S["--soft: move branch"]
  S --> M["--mixed: also reset index"]
  M --> H["--hard: also reset working tree"]
```

Common uses:

```bash
# Squash the last 3 commits into one
git reset --soft HEAD~3
git commit -m "Add login timeout"

# Split the last commit into smaller ones
git reset HEAD~1
git add -p
git commit

# Make my branch match the remote exactly (discards local commits and edits)
git fetch origin
git branch backup/before-reset
git reset --hard origin/main
```

:::danger
`git reset --hard` deletes uncommitted changes in tracked files with no way back. Committed work is
recoverable through the reflog; uncommitted edits are not. Run `git status` first, and prefer
`git reset --keep` when you only want to move the branch.
:::

## revert: undo without rewriting

`git revert <commit>` creates a new commit that applies the inverse of `<commit>`. History is not
rewritten, so it is the right tool for anything already on a shared branch.

```bash
git revert 9a0b1c2
git revert --no-edit 1a2b3c4..9a0b1c2   # several commits, one revert commit each
git revert --no-commit 1a2b3c4..9a0b1c2 # stage all reverts, then make one commit
git commit -m "Revert login timeout feature"
```

### Reverting a merge commit

A merge commit has two parents, so Git needs to know which side to keep. `-m 1` means "keep the first
parent", which is the branch you merged into (usually `main`), and undo what the merged branch
brought in.

```bash
git log --oneline --merges -5
git revert -m 1 4e5f6a7
```

The gotcha: after reverting a merge, Git still considers that branch merged. If you fix the branch and
merge it again, only the **new** commits come in; the reverted ones stay reverted. The fix is to
revert the revert first, then merge the new work. The Git project's "revert a faulty merge" how-to
explains this in detail.

## Recover lost commits with the reflog {#recover-lost-commits-with-the-reflog}

Every time HEAD or a branch moves (commit, reset, rebase, checkout, merge, amend), Git appends an entry
to a **reflog**. It is local to your clone; it is never pushed or fetched.

```bash
git reflog                       # HEAD's history
git reflog show feature/login    # one branch's history
git log -g --oneline             # the same, in log format
```

```text
9a0b1c2 HEAD@{0}: reset: moving to HEAD~3
f3e2d1c HEAD@{1}: commit: Add password rules
b4a5c6d HEAD@{2}: commit: Add login form
```

To get the commits back, point a branch at the entry before the mistake:

```bash
# Look before you jump
git show f3e2d1c
git log --oneline f3e2d1c -5

# Restore the branch
git reset --hard f3e2d1c
# Or keep the current state and put the old one on a new branch
git branch rescue/login f3e2d1c
```

`ORIG_HEAD` is a shortcut: reset, rebase and merge store the previous tip there, so
`git reset --hard ORIG_HEAD` undoes the last one of those (as long as you have not run another).

### Recover a deleted branch

When you delete a branch, its own reflog is deleted too. Two places still have the hash:

- The output of the delete command: `Deleted branch feature/login (was f3e2d1c).`
- HEAD's reflog, if you ever had the branch checked out: look for `checkout: moving from feature/login`
  or the last commit you made on it.

```bash
git reflog | grep "feature/login"
git branch feature/login f3e2d1c
```

```powershell
git reflog | Select-String "feature/login"
git branch feature/login f3e2d1c
```

### How long the reflog lasts

By default, reflog entries for commits that are still reachable expire after 90 days
(`gc.reflogExpire`), and entries for unreachable commits after 30 days
(`gc.reflogExpireUnreachable`). After that, `git gc` can prune the objects. In practice you have weeks,
not minutes, but do not run `git gc --prune=now` while recovering.

## Stash: put work aside

```bash
git stash push -m "login: half-done validation"   # tracked changes only
git stash push -u -m "login: with new files"      # include untracked files
git stash push --staged -m "only what is staged"  # Git 2.35+
git stash push -- src/app.ts                      # only some paths

git stash list
git stash show -p stash@{1}
```

`apply` vs `pop`:

- `git stash apply stash@{1}` applies the changes and **keeps** the stash. Use it when you are not sure
  the apply will go cleanly, or you want to apply it to several branches.
- `git stash pop` applies and then drops the stash. If the apply has conflicts, the stash is **not**
  dropped; resolve, then `git stash drop` yourself.
- Add `--index` to also restore what was staged.

If the branch has moved on so much that the stash conflicts, create a branch from the commit where you
stashed:

```bash
git stash branch login-validation stash@{0}
```

Gotchas: `git stash` without `-u` leaves new files behind, so they follow you to the next branch.
Stashes are local and easy to forget; anything you will need tomorrow belongs in a WIP commit on a
branch instead.

## Find dangling objects with fsck

A dropped stash or a commit that was never on any branch does not appear in the reflog. It still
exists as an unreachable object until it is pruned.

```bash
# List unreachable commits (a dropped stash shows up here)
git fsck --no-reflogs --unreachable | grep commit

# Or write every dangling object to .git/lost-found/ for inspection
git fsck --lost-found
git show 7c8d9e0
git branch rescue/stash 7c8d9e0
```

Dangling blobs are useful too: if you ran `git add` on a file and then lost the edits with
`git restore` or `reset --hard`, the staged content may still be a dangling blob.
`git cat-file -p <blob-hash>` prints it. See [Git Fundamentals](/docs/git/git-fundamentals) for why
staging alone already stores the content.

## Delete untracked files safely with clean

`git clean` deletes files Git does not track. They were never in Git, so nothing can recover them.

```bash
git clean -n          # dry run: what would be deleted
git clean -nd         # include untracked directories
git clean -f          # delete untracked files
git clean -fd         # files and directories
git clean -fdx        # also ignored files (build output, .env, node_modules)
git clean -i          # interactive menu
```

Always run `-n` first. Be especially careful with `-x`: it deletes ignored files such as local `.env`
files and editor settings, which are exactly the files that exist nowhere else.

## Remove a leaked secret from history {#remove-a-leaked-secret-from-history}

If a password, API key or token was committed and pushed, assume it is already compromised. Automated
scanners watch public repositories, and every clone, fork and CI cache has a copy.

**Step 1: Rotate the secret.** Revoke it and issue a new one before you touch Git. This is the only
step that actually removes the risk. If the repository is private and nobody outside the team could
read it, rotation alone may be enough, and you can skip the rewrite.

**Step 2: Remove it from the current code.** Move the value to a secret store or environment variable,
and add the file to `.gitignore`. Commit that.

**Step 3: Rewrite history with git filter-repo.** `git filter-repo` is the tool the Git project
recommends instead of `git filter-branch`. GitHub's guide asks for version 2.47 or later, for the
`--sensitive-data-removal` flag.

```bash
# Work in a fresh clone
git clone https://github.com/contoso/webapp.git
cd webapp

# Remove a whole file from every commit (use its full path; repeat --path for old paths it had)
git filter-repo --sensitive-data-removal --invert-paths --path config/secrets.json

# Or replace the secret text everywhere, keeping the files
# replacements.txt holds one line per value, for example:  OLD-TOKEN-VALUE==>REMOVED
git filter-repo --sensitive-data-removal --replace-text ../replacements.txt
```

Keep `replacements.txt` outside the repository and delete it afterwards.

**Step 4: Force push every branch and tag.**

```bash
git push --force --mirror origin
```

Branch protection that blocks force pushes must be relaxed for this push. On GitHub, refs under
`refs/pull/` are read-only and fail to push; GitHub's guide explains how to handle affected pull
requests.

**Step 5: Clean up the copies you do not control.**

- Every teammate must re-clone or follow the clean-up steps. One old clone plus `git pull` and
  `git push` puts the secret back.
- **Forks keep the old commits.** You have to ask fork owners to clean up or delete them.
- **Cached views and pull request refs** can still show the old commits by hash. On GitHub, only
  GitHub Support can purge those, and only when rotation cannot mitigate the risk.
- CI caches, build artifacts, mirrors and backups may also hold the old history.

**Step 6: Prevent the next one.** Turn on **secret scanning** (alerts on secrets already in the
repository) and **push protection** (blocks a push that contains a recognised secret before it
lands). Add a local pre-commit scanner too, so the secret never leaves your machine.
[Team Workflows](/docs/git/team-workflows) covers hooks and repository settings, and
[Power Tools](/docs/git/power-tools) covers other history-rewriting tools.

:::warning
History rewriting changes every commit hash after the leak. Open pull requests break, signed commits
lose their signatures, and anything that pinned a commit hash stops matching. Rotation is fast and
certain; the rewrite is slow and never complete. Always do the rotation.
:::

## References

- [Undoing Things (Pro Git)](https://git-scm.com/book/en/v2/Git-Basics-Undoing-Things)
- [Reset Demystified (Pro Git)](https://git-scm.com/book/en/v2/Git-Tools-Reset-Demystified)
- [git-restore](https://git-scm.com/docs/git-restore)
- [git-commit](https://git-scm.com/docs/git-commit)
- [git-reset](https://git-scm.com/docs/git-reset)
- [git-revert](https://git-scm.com/docs/git-revert)
- [How to revert a faulty merge](https://git-scm.com/docs/howto/revert-a-faulty-merge)
- [git-reflog](https://git-scm.com/docs/git-reflog)
- [git-stash](https://git-scm.com/docs/git-stash)
- [git-fsck](https://git-scm.com/docs/git-fsck)
- [git-clean](https://git-scm.com/docs/git-clean)
- [git-gc](https://git-scm.com/docs/git-gc)
- [git-filter-repo](https://github.com/newren/git-filter-repo)
- [Removing sensitive data from a repository (GitHub Docs)](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- [About secret scanning (GitHub Docs)](https://docs.github.com/en/code-security/concepts/secret-security/secret-scanning)
- [About push protection (GitHub Docs)](https://docs.github.com/en/code-security/concepts/secret-security/push-protection)
