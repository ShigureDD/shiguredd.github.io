---
sidebar_position: 4
description: "How to work with Git in a team: remotes and tracking branches, fetch vs pull, safe force pushes, choosing a branching model, a one-issue-one-PR flow, Conventional Commits, SSH commit signing, rulesets, CODEOWNERS and release tags."
author: ShigureDD
tags:
  - Git
  - DevOps
  - Developer Productivity
  - Security
keywords:
  - git team workflow
  - git fetch vs pull
  - git push force-with-lease force-if-includes
  - trunk based development vs github flow vs gitflow
  - conventional commits
  - git ssh commit signing
  - github rulesets codeowners
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git Team Workflows

Git on your own is easy. Git with ten people pushing to the same repository is where history gets lost,
`main` breaks and nobody knows which commit shipped. This page is the set of habits and settings I use
so that a team can move fast without stepping on each other.

It assumes you know commits, branches and rebasing. If not, start with
[Git Fundamentals](/docs/git/git-fundamentals) and
[Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing).

## Remotes and tracking branches

A remote is a named URL. `origin` is the one you cloned from. In a fork workflow you add a second one,
usually called `upstream`, for the original repository.

```bash
git remote -v
git remote add upstream https://github.com/contoso/app.git
```

`origin/main` is not the server. It is a **remote-tracking branch**: a read-only local snapshot of where
`main` was on `origin` the last time you fetched. Your local `main` can have an **upstream** (tracking)
branch, which is what `git status` compares against when it says "ahead 2, behind 1".

```bash
git branch -vv                       # every local branch, its upstream, ahead/behind
git fetch --all --prune              # refresh all remotes, drop deleted branches
git log --oneline main..origin/main  # commits on the server that I do not have
git log --oneline origin/main..main  # commits I have not pushed
git rev-parse --abbrev-ref '@{u}'    # name of the current upstream
```

The gotcha: "ahead/behind" is only as fresh as your last fetch. If you have not fetched since
yesterday, `git status` can say "up to date" while the server has 20 new commits.

Two settings remove most of the friction:

```bash
git config --global fetch.prune true            # remove origin/* branches deleted on the server
git config --global push.autoSetupRemote true   # first push of a new branch sets its upstream
```

`push.autoSetupRemote` means a plain `git push` on a new branch just works, instead of failing with
"has no upstream branch" and asking you to type `--set-upstream`.

`@{u}` is quoted in the example above on purpose. In PowerShell an unquoted `@{u}` is parsed as a hash
table. See [Git on Windows](/docs/git/git-on-windows) for the details.

## fetch vs pull

- `git fetch` downloads new commits and moves `origin/*`. It never touches your working tree or your
  local branches. It is always safe.
- `git pull` is `git fetch` followed by an integration step: a merge or a rebase of your branch onto its
  upstream.

I fetch first and look before I integrate, because `pull` makes a decision for you:

```bash
git fetch
git log --oneline --graph HEAD..'@{u}'   # what is coming in
git rebase '@{u}'                        # or: git merge '@{u}'
```

### Make pull predictable

Current Git refuses to guess when your branch and its upstream have both moved. With nothing
configured, `git pull` only fast-forwards and otherwise stops with
"Need to specify how to reconcile divergent branches". Pick one behavior on purpose:

```bash
# Option A: replay my local commits on top of upstream (no merge bubbles)
git config --global pull.rebase true
git config --global rebase.autoStash true

# Option B: never integrate implicitly; fail if a fast-forward is not possible
git config --global pull.ff only
```

- `pull.rebase true` avoids the "Merge branch 'main' of github.com:contoso/app" commits that clutter a
  shared branch. It only replays commits that are not yet upstream, so it does not rewrite anything
  other people already have.
- `pull.ff only` is the strict option. `pull` either fast-forwards or fails, and you choose merge or
  rebase yourself. I like it on machines where I mostly review and rarely commit.

If a rebase goes wrong, `git rebase --abort` returns you to where you started. For anything worse, see
[Undo and Recovery](/docs/git/undo-and-recovery).

## Force pushing without losing work {#force-push}

After you rebase or amend a branch that is already pushed, a normal push is rejected because the server
history is no longer an ancestor of yours. You have to force it. How you force it matters.

- `git push --force` replaces the remote branch with yours, no questions asked. If a teammate pushed a
  commit after your last fetch, that commit is gone from the branch.
- `git push --force-with-lease` only overwrites the remote branch if it still points where your
  remote-tracking branch says it does. If someone pushed in the meantime, the push is rejected.
- `git push --force-if-includes` (Git 2.30 and later) closes a hole in the lease. IDEs and some tools run
  `git fetch` in the background. That updates `origin/feature`, so the lease passes even though you never
  looked at the new commits. With `--force-if-includes`, Git also checks that the remote tip is somewhere
  in the reflog of your local branch, which means you actually integrated it.

```bash
git push --force-with-lease --force-if-includes

# make it the default whenever you use --force-with-lease
git config --global push.useForceIfIncludes true
git config --global alias.pushf "push --force-with-lease --force-if-includes"
```

Rules I follow:

- Force push only your own feature branches. Never `main`, never a release branch. Block it on the
  server with a ruleset (see below) so a tired person cannot do it by accident.
- If a branch is shared by two people, agree before rewriting it, or just merge instead of rebasing.
- If a force push did remove someone's commits, they still exist in that person's local repository and
  reflog. Recovery is covered in [Undo and Recovery](/docs/git/undo-and-recovery).

## Choosing a branching model

| | Trunk-based development | GitHub flow | GitFlow |
| --- | --- | --- | --- |
| Long-lived branches | `main` only | `main` only | `main` and `develop`, plus `release/*` and `hotfix/*` |
| Feature branches | Very short (hours to a day or two), or none | Short, one per change, merged through a pull request | `feature/*` off `develop`, can live for weeks |
| How unfinished work ships | Feature flags | Feature flags or small PRs | Stays on its branch until the release |
| Release | From `main`, or from a short release branch cut from `main` | Deploy `main` after each merge | Cut `release/*`, stabilize, merge to `main` and tag |
| Fits | Continuous delivery with fast, trusted CI | Web apps and services, most teams on GitHub | Versioned products with several supported versions (desktop, mobile, on-prem) |
| Main cost | Needs feature flags and real test discipline | Needs `main` to stay deployable | Merge debt, slow feedback, many ceremonies |

My default is GitHub flow with small branches, which in practice is trunk-based development with a
review gate. I only reach for GitFlow when I truly have to patch version 3.2 while version 4.0 is in
development. Even the author of GitFlow added a note in 2020 that it is not the right fit for
continuously delivered web software.

## A pull request flow that scales

One issue, one branch, one pull request, one squash commit on `main`.

```mermaid
flowchart LR
  I["Issue #142"] --> B["Branch feat/142-rate-limit"]
  B --> C["Small commits"]
  C --> P["Push and open draft PR"]
  P --> CI["CI checks"]
  CI --> R["Code review"]
  R -->|"changes requested"| C
  R -->|"approved"| S["Squash merge to main"]
  S --> D["Delete branch"]
  S --> X["Deploy main"]
```

```bash
git switch main
git pull --ff-only
git switch -c feat/142-login-rate-limit

# ...work and commit...
git push                                  # push.autoSetupRemote sets the upstream
gh pr create --draft --fill               # optional, GitHub CLI
```

Write "Closes #142" in the PR description. GitHub links the PR to the issue and closes the issue when
the PR is merged into the default branch.

While the PR is open, keep it current by rebasing on `main`, then force push safely:

```bash
git fetch
git rebase origin/main
git pushf                                 # the alias from the previous section
```

Why squash merge:

- Every commit on `main` is a reviewed, CI-tested unit. `git bisect` and `git revert` work on whole
  changes. See [Power Tools](/docs/git/power-tools) for bisect.
- Work-in-progress commits like "fix typo" and "address review" never reach `main`.
- The PR title becomes the commit subject, so the title is what you review for wording.

The trade-off is that a big PR becomes one big commit. That is a reason to keep PRs small, not a reason
to avoid squashing.

After the merge, turn on **Automatically delete head branches** in the repository settings and clean up
locally:

```bash
git switch main
git pull --ff-only
git fetch --prune
git branch -D feat/142-login-rate-limit
```

The gotcha: `git branch -d` (lower case) refuses with "not fully merged" after a squash merge. The
squash commit on `main` has different content history from your branch commits, so Git cannot prove they
are merged. Check that the PR is merged, then use `-D`.

## Conventional Commits and good commit messages {#conventional-commits}

A commit message is read far more often than it is written: in `git log`, in `git blame`, in release
notes. [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) gives it a small,
machine-readable structure:

```text
<type>(<optional scope>)!: <description>

<optional body>

<optional footer(s)>
```

- `feat` adds a feature and maps to a semver **minor** bump.
- `fix` fixes a bug and maps to a **patch** bump.
- `!` after the type, or a `BREAKING CHANGE:` footer, maps to a **major** bump.
- The specification only defines `feat` and `fix`. Types like `docs`, `refactor`, `test`, `ci`,
  `build`, `perf` and `chore` are a widely used convention. Agree on the list in your team.

Because the structure is predictable, tools such as commitlint, release-please or semantic-release can
validate messages and generate changelogs and version numbers from them. With squash merging you only
need the PR title to follow the format.

The rules for the text itself:

- Subject line around 50 characters, imperative mood: "add", not "added" or "adds". It should
  complete the sentence "If applied, this commit will ...".
- Blank line, then a body wrapped at about 72 characters.
- The body explains **why**. The diff already shows what changed.
- Reference the issue in a footer.

```text
fix(auth): stop refresh loop when token is revoked

The client retried the refresh call on every 401, including 401s caused
by a revoked refresh token. That produced a tight loop and locked the
account after a few seconds.

A revoked token now clears the session and sends the user to sign-in.

Closes #142
```

## Signing commits with SSH keys

`user.name` and `user.email` are just strings in a config file. Anyone can create a commit that claims to
be from you. A signature proves the commit was made by someone holding your private key.

Git 2.34 added SSH signatures, so you can sign with the same kind of key you already use for pushing.
No GPG setup needed.

```bash
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
git config --global tag.gpgsign true
```

`user.signingkey` points at the **public** key file. Git asks `ssh-keygen` to sign with the matching
private key, through your SSH agent if one is running.

To verify signatures locally, Git needs an allowed signers file that maps emails to trusted keys:

```bash
mkdir -p ~/.config/git
echo "alice@example.com namespaces=\"git\" $(cat ~/.ssh/id_ed25519.pub)" >> ~/.config/git/allowed_signers
git config --global gpg.ssh.allowedSignersFile ~/.config/git/allowed_signers

git log --show-signature -1
git verify-commit HEAD
```

Without that file, `git log --show-signature` reports that no principal matched, even for valid
signatures. SSH has no web of trust, so each developer keeps their own list. A team can commit a shared
`allowed_signers` file and point the setting at it.

On GitHub:

1. Go to **Settings, SSH and GPG keys, New SSH key**, and choose key type **Signing Key**. A key added
   only as an authentication key does not verify signatures, even if it is the same key.
2. The commit email must be a verified email on your account.
3. Signed commits now show a **Verified** badge. Turn on **vigilant mode** if you want your unsigned
   commits flagged as **Unverified**, which makes impersonation visible.

Commits you make in the GitHub web interface are signed by GitHub and also show as verified.

## Protecting branches: rulesets and CODEOWNERS

Conventions break under deadline pressure. Put the important ones on the server.

GitHub has classic branch protection rules and the newer **rulesets**. I use rulesets for new
repositories: several rulesets can apply to the same branch and stack, they can target many branches or
tags by pattern, they can be defined for a whole organization, and anyone with read access can see which
rules apply.

A typical ruleset for `main`:

- Require a pull request before merging, with at least one approval.
- Dismiss stale approvals when new commits are pushed.
- Require review from Code Owners.
- Require status checks to pass (your CI jobs), and optionally a merge queue.
- Block force pushes and restrict deletions.
- Require signed commits, if the whole team has signing set up.
- Require linear history, if you only allow squash or rebase merges.
- Keep the bypass list short: a release bot, not "all admins".

`CODEOWNERS` maps paths to the people or teams that must review changes to them. GitHub looks for it in
`.github/`, the repository root, or `docs/`, on the PR's base branch.

```text
# .github/CODEOWNERS
# The last matching pattern wins, so the catch-all goes first.
*                  @contoso/platform
/docs/             @contoso/docs-team
/infra/**/*.tf     @contoso/sre
/src/payments/     @alice @bob
```

Gotchas:

- The **last** matching line wins, not the most specific one. A catch-all at the bottom silently
  overrides everything above it.
- Owners need write access to the repository. Otherwise the line is ignored. GitHub shows errors on
  the CODEOWNERS file page, so check it after editing.
- CODEOWNERS only requests reviews. It becomes a gate only when the ruleset requires Code Owner review.

## Tags and releases

Use **annotated** tags for releases. An annotated tag is a real object with a tagger, a date, a message
and an optional signature. A lightweight tag is just a name for a commit. `git describe` ignores
lightweight tags by default.

```bash
git tag -a v1.4.0 -m "Release 1.4.0"
git tag -s v1.4.0 -m "Release 1.4.0"     # signed, uses your SSH key with gpg.format ssh
git push origin v1.4.0
git describe --tags                      # v1.4.0-3-g1a2b3c4: 3 commits after v1.4.0
git tag -l "v1.*" --sort=-v:refname      # newest first, sorted as versions
```

Version numbers follow [Semantic Versioning](https://semver.org/): `MAJOR.MINOR.PATCH`. Breaking change,
new feature, bug fix. With Conventional Commits the next number can be computed from the commit types
since the last tag.

Gotchas:

- `git push` does not push tags. Push them by name, or set
  `git config --global push.followTags true` to push annotated tags that point at the commits you push.
- Never move or delete a published tag. Other clones and caches keep the old one. Release `v1.4.1`
  instead.
- Protect `v*` tags with a tag ruleset so only the release pipeline can create them.
- A GitHub release is built on a tag: `gh release create v1.4.0 --generate-notes`.

## References

- [git-fetch documentation](https://git-scm.com/docs/git-fetch)
- [git-pull documentation](https://git-scm.com/docs/git-pull)
- [git-push documentation](https://git-scm.com/docs/git-push)
- [Pro Git: Remote Branches](https://git-scm.com/book/en/v2/Git-Branching-Remote-Branches)
- [Pro Git: Tagging](https://git-scm.com/book/en/v2/Git-Basics-Tagging)
- [GitHub Docs: GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow)
- [Trunk Based Development](https://trunkbaseddevelopment.com/)
- [A successful Git branching model (GitFlow, with the 2020 note)](https://nvie.com/posts/a-successful-git-branching-model/)
- [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
- [Semantic Versioning 2.0.0](https://semver.org/)
- [GitHub Docs: About merge methods on GitHub](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github)
- [GitHub Docs: Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue)
- [GitHub Docs: About commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification)
- [GitHub Docs: Telling Git about your signing key](https://docs.github.com/en/authentication/managing-commit-signature-verification/telling-git-about-your-signing-key)
- [GitHub Docs: About rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
- [GitHub Docs: About code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)
