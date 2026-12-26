---
sidebar_position: 3
description: "How to run GitHub pull requests well: drafts, templates, writing and reviewing reviewable PRs, CODEOWNERS in depth, rulesets vs branch protection, merge methods, auto-merge, merge queues, stacked PRs, the gh CLI and the gotchas."
author: ShigureDD
tags:
  - GitHub
  - Git
  - DevOps
  - Developer Productivity
keywords:
  - github pull requests
  - github merge queue
  - github rulesets
  - codeowners
  - stacked pull requests
  - gh pr checkout
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# GitHub Pull Requests

[Git team workflows](/docs/git/team-workflows) covers the basic flow: one issue, one branch, one PR, squash merge, delete the branch, plus the basics of rulesets and CODEOWNERS. This page goes deeper into what happens between opening a PR and merging it, and how to configure a repository so the right things are enforced without slowing everyone down. For the issue side, see [GitHub Issues](/docs/git/github/issues).

## The lifecycle at a glance

```mermaid
flowchart TD
  A["Issue"] --> B["Branch from main"]
  B --> C["Draft PR"]
  C --> D["Ready for review"]
  D --> E{"Required reviews and checks pass?"}
  E -- "No" --> F["Push fixes, resolve threads"]
  F --> E
  E -- "Yes" --> G["Add to merge queue"]
  G --> H["Temporary branch gh-readonly-queue/main/..."]
  H --> I{"merge_group checks pass?"}
  I -- "No" --> J["Removed from queue"]
  J --> F
  I -- "Yes" --> K["Merged into main"]
  K --> L["Linked issue closed, head branch deleted"]
```

Without a merge queue, the "Add to merge queue" step is simply "Merge" or [auto-merge](#auto-merge).

## Draft pull requests

A draft PR cannot be merged, and code owners are not automatically requested to review it. Open a draft as soon as you push the first commit:

- CI starts running early, so you find environment problems before review.
- The issue shows that work has started (with issue statuses enabled, a linked draft PR moves the issue to In progress).
- You can ask one person for early feedback on direction without pinging every code owner.

Mark it **Ready for review** when the description is complete, CI is green and you would be comfortable merging it as is. You can move a PR back with **Convert to draft** in the sidebar when it needs significant rework, which also tells reviewers to stop for now.

```bash
gh pr create --draft --fill
gh pr ready 42
gh pr ready 42 --undo
```

## Pull request templates

Put a template at `.github/pull_request_template.md` (the root and `docs/` also work) on the default branch, and every new PR body starts with it:

```markdown
## What and why
<!-- One paragraph. Link the issue: Closes #123 -->

## How to test
<!-- Commands, URLs, test accounts (never real credentials) -->

## Risk and rollback
- Risk: low / medium / high
- Rollback: revert the PR / feature flag / data migration notes

## Screenshots
<!-- Before and after for UI changes -->

## Checklist
- [ ] Tests added or updated
- [ ] Docs updated
- [ ] No secrets, account IDs or customer data in code, logs or screenshots
```

For several templates, create a `.github/PULL_REQUEST_TEMPLATE/` directory with one file per template, for example `release.md` and `hotfix.md`. There is no template picker for PRs. You select one with the `template` query parameter on the compare URL, such as `https://github.com/octo-org/contoso-app/compare/main...hotfix-login?template=hotfix.md&expand=1`. Put those links in your contributing guide. From the CLI, `gh pr create --template hotfix.md` uses a template as the starting body.

## Writing a reviewable PR

Reviewers are the bottleneck, so optimise for their time:

- **Small**: one logical change. A few hundred changed lines is a good upper bound for careful review; generated files, lockfiles and snapshots excepted. Split refactors from behaviour changes, or use [stacked PRs](#stacked-pull-requests).
- **Title**: a Conventional Commit style title, because with squash merge it becomes the commit on `main`. See [Conventional Commits](/docs/git/team-workflows#conventional-commits).
- **Description**: what changed and why, how you tested it, risk and rollback. The template above covers it.
- **Screenshots or recordings** for anything visual, before and after.
- **Self-review first**: read your own diff on GitHub before requesting review. Leave comments on lines where you want a specific opinion or where the reason is not obvious.
- **Clean history only if you rebase-merge**. With squash merge, intermediate commits disappear, so do not waste time polishing them.

## Reviewing

### Comment, approve or request changes

Every submitted review has one decision:

| Decision | Meaning | Effect on merge |
| --- | --- | --- |
| Comment | General feedback without a verdict | Does not count as an approval |
| Approve | Ready to merge | Counts towards required approvals |
| Request changes | Must be addressed before merging | Blocks merging under required reviews until that reviewer approves or the review is dismissed |

Comments you write while reviewing stay pending until you submit the review, so the author gets one notification with everything instead of a stream of pings.

### Suggested changes and batching

In a line comment, use a `suggestion` block to propose exact replacement text:

````markdown
```suggestion
const timeoutMs = 30_000;
```
````

The author can click **Commit suggestion**, or **Add suggestion to batch** on several suggestions and then **Commit suggestions** once. Either way it creates a single commit, and every suggester becomes a co-author. Batch them, because each separate commit retriggers CI.

### Multi-line comments, Viewed files and threads

- **Multi-line comments**: click the first line number, then drag or Shift-click the last line. A suggestion on a range replaces the whole range.
- **Viewed**: tick **Viewed** on each file when done. The file collapses and the header shows progress. If the file changes later, it is unmarked automatically, which makes re-reviews fast.
- **Threads**: every line comment starts a conversation. The author fixes it, replies and resolves it. Combined with the required conversation resolution rule, nothing gets lost. Re-request review from the sidebar after substantial changes.
- If a suggestion is out of scope, open an issue for it instead of growing the PR.

## CODEOWNERS in depth

The basics (one owner per path, last matching pattern wins, owners need write access) are in [Git team workflows](/docs/git/team-workflows). The details that bite later:

- **Location**: GitHub looks in `.github/`, then the root, then `docs/`, and uses the first `CODEOWNERS` it finds.
- **Which version applies**: the file on the PR's **base** branch. A PR that edits `CODEOWNERS` does not get reviewed by its own new rules. Different branches can have different owners.
- **Syntax**: mostly gitignore patterns, but `!` negation, `[ ]` character ranges and escaping a leading `#` with a backslash do not work. A line with invalid syntax is skipped, and GitHub highlights errors when you open the file.
- **Size**: files of 3 MB or more are not loaded at all, so nobody gets requested. Use wildcards and team owners instead of listing every file.
- **Teams**: a team owner must be visible and have write access itself, even if its members already do. Prefer teams over individuals so ownership survives people moving on.
- **One owner is enough**: with several owners on a line, an approval from any one of them satisfies the requirement.
- **Removing ownership**: a pattern with no owners after it means nobody owns those paths, which is useful for generated code inside an owned directory.

```text
# Default owners for everything
*                       @octo-org/platform

# Frontend and API teams
/web/                   @octo-org/frontend
/services/api/          @octo-org/api-team

# Infrastructure needs two areas to agree
/infra/                 @octo-org/platform @octo-org/security

# Generated client: no owner
/web/src/generated/
```

CODEOWNERS on its own only requests reviews. To make their approval mandatory, turn on **Require review from Code Owners** in a ruleset or branch protection rule for the target branch.

## Rulesets vs classic branch protection

Both protect branches and both are enforced together. Rulesets are the modern option:

| | Rulesets | Classic branch protection |
| --- | --- | --- |
| How many apply to a branch | Several; rules are aggregated and the most restrictive wins | One rule per branch |
| Turning off | Set enforcement to Disabled without deleting | Delete the rule |
| Scope | Repository, or organization wide on Team and Enterprise plans | Repository |
| Bypass | An explicit bypass list of roles, teams and GitHub Apps | Admins bypass by default unless **Do not allow bypassing the above settings** is set |
| Limit | Up to 75 rulesets per repository and 75 organization wide | Not applicable |

Anyone with read access can view the active rulesets of a repository, which makes "why can I not merge?" much easier to answer.

The rules worth knowing for a default branch:

- **Require a pull request before merging**, with:
  - **Required approvals**: 1 for most teams, 2 for sensitive repositories.
  - **Dismiss stale approvals when new commits are pushed**: an approval is for a specific diff. Without this, someone can push after approval.
  - **Require review from Code Owners**: see above.
  - **Require approval of the most recent reviewable push**: someone other than the person who pushed last must approve. This closes the "approve, then sneak in a commit" gap even when the pusher is a reviewer.
  - **Require conversation resolution before merging**: every review thread must be resolved.
- **Require status checks to pass**: pick the CI jobs that must succeed. **Require branches to be up to date before merging** is the strict mode and the default: the PR must contain the latest base commit, so it is tested against what it will merge into. The cost is more CI runs and frequent "Update branch" clicks; a [merge queue](#merge-queue) gives the same guarantee without that churn.
- **Require linear history**: blocks merge commits, so PRs must be squash or rebase merged.
- **Require signed commits**: every commit must be signed and verified. This blocks a squash merge if the PR contains unsigned commits, even though GitHub would sign the final squash commit. See [signing commits](/docs/git/team-workflows) for setup.
- **Block force pushes** and **Restrict deletions** on `main`.

Keep the bypass list short: a release automation GitHub App, and an admin role for emergencies. Every bypass is a hole in every other rule.

## Merge methods and repository settings

| Method | Result on the base branch | Good for |
| --- | --- | --- |
| Merge commit | All PR commits plus a merge commit (like `git merge --no-ff`) | Long-lived branches where individual commits matter |
| Squash and merge | One new commit per PR | Most teams: one PR, one revertible commit |
| Rebase and merge | Each PR commit replayed on top, no merge commit | Teams that curate commit history carefully |

Rebase and merge on GitHub always creates new SHAs and updates the committer, unlike a local `git rebase` that has nothing to replay. See [branching, merging and rebasing](/docs/git/branching-merging-rebasing) for the Git side.

In **Settings**, **General**, **Pull Requests**:

- **Allow merge commits / squash merging / rebase merging**: allow only what you use. Allowing only squash makes history predictable.
- **Default commit message for squash merging**: the default uses the commit title and message for a single-commit PR, or the PR title and a list of commits otherwise. **Pull request title and description** is usually better, because the title is Conventional Commit style and the description explains why.
- **Always suggest updating pull request branches**: shows the Update branch button even when it is not required.
- **Allow auto-merge**.
- **Automatically delete head branches** after merge. For a PR from a fork, the fork's setting applies.

## Auto-merge

Auto-merge merges a PR as soon as all required reviews and checks pass. Enable **Allow auto-merge** in the repository first. The button only appears when the PR cannot be merged immediately, and you need write permission.

```bash
gh pr merge 42 --auto --squash --delete-branch
gh pr merge 42 --disable-auto
```

Auto-merge is cancelled if someone without write permission pushes to the head branch or the base branch is changed. On a branch that requires a merge queue, the same action is **Merge when ready** and adds the PR to the queue.

## Merge queue

With strict status checks, every merge makes every other open PR out of date, so authors keep clicking Update branch and waiting for CI. A merge queue fixes that:

1. An approved PR is added to the queue instead of being merged.
2. GitHub creates a temporary branch with the prefix `gh-readonly-queue/main/` containing the latest `main`, the PRs ahead in the queue and this PR.
3. It sends a `merge_group` event with type `checks_requested`, and your CI runs the required checks on that combined commit.
4. If they pass, the PR is merged in first-in-first-out order. If they fail, the PR is removed from the queue and the groups behind it are rebuilt without it.

Your workflows must listen to `merge_group` as well as `pull_request`. Without it, the required checks never report on the queue branch and nothing merges:

```yaml
name: ci
on:
  pull_request:
  merge_group:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - run: npm ci
      - run: npm test
```

Third-party CI must build branches starting with `gh-readonly-queue/`. See [GitHub Actions](/docs/git/github/actions) for workflow details.

Settings that matter: merge method, build concurrency (1 to 100 `merge_group` builds at once), minimum and maximum PRs merged together, a status check timeout, and **Only merge non-failing pull requests**. Wildcard branch patterns are not supported for the queue.

Availability: public repositories owned by an organization, and private repositories in organizations on GitHub Enterprise Cloud. Repository administrators turn it on with **Require merge queue** in a ruleset or branch protection rule.

Is it worth it? Yes if you have strict status checks, many PRs per day and CI longer than a few minutes, or a monorepo where semantic conflicts between PRs are common. For a small team merging a handful of PRs a day, strict checks plus auto-merge are simpler.

## Keeping a PR up to date

- **Update branch** button: merges the base into your branch. Its dropdown has **Update with rebase**, which rebases your commits on the base instead. Both are only available without conflicts, and you need write access to the head branch's repository. CLI: `gh pr update-branch 42` or `gh pr update-branch 42 --rebase`.
- **Locally**: fetch and rebase, then push with a lease:

```bash
git fetch origin
git rebase origin/main
git push --force-with-lease --force-if-includes
```

See [force pushing without losing work](/docs/git/team-workflows#force-push) before you force push a branch someone else has checked out. If you use squash merge, merging the base into your branch is fine; the extra merge commits disappear when the PR is squashed.

## Stacked pull requests

A stack is a chain of PRs where each targets the branch of the one below it, so a big feature lands as small reviewable layers.

GitHub has native stacked PRs. The docs page for them carries no preview label as of December 2026; third-party summaries put general availability on 6 October 2026 (date not verified on an official GitHub page). The workflow uses the official `gh stack` CLI extension:

```bash
gh extension install github/gh-stack

# Start a stack with the first branch, based on main
gh stack init feature-auth

# Commit work, then add the next layer on top
gh stack add -Am "Add login API routes"

# Push every branch and create or update all PRs in the stack
gh stack submit

# See the stack, and rebase everything after a lower layer changes
gh stack view
gh stack sync
```

On GitHub each PR shows a stack map so reviewers can move between layers. Stacks merge from the bottom up, one PR at a time or as a contiguous group. Stacks only work within one repository, not from forks.

Without the extension, the manual approach still works: open PR 2 with PR 1's branch as its base. When PR 1 is squash merged, its commits no longer exist on `main`, so rebase PR 2 onto `main` and drop them:

```bash
git fetch origin
git rebase --onto origin/main feature-auth feature-api
git push --force-with-lease
```

Then change PR 2's base to `main` with **Edit** next to the title or `gh pr edit 43 --base main`. `git rebase --update-refs` helps when you keep several stacked branches locally.

## The gh CLI for pull requests

```bash
# Create: draft, title and body from commits, reviewers and labels
gh pr create --draft --fill --base main --reviewer octo-org/frontend --label "area: web"

# Inspect
gh pr view 42 --comments
gh pr view 42 --web
gh pr diff 42 --name-only
gh pr checks 42 --watch --required

# Check out someone else's PR, including from a fork
gh pr checkout 42

# Review
gh pr review 42 --approve --body "Looks good"
gh pr review 42 --request-changes --body "See the comment on the retry loop"
gh pr review 42 --comment --body "Non-blocking: consider a constant here"

# Merge
gh pr merge 42 --squash --delete-branch
gh pr merge 42 --auto --squash --match-head-commit 0123abc
```

`--match-head-commit` refuses to merge if someone pushed after you looked, and `--delete-branch` removes both the local and remote branch.

## Reviewing a PR locally in its own worktree

Checking out a PR in your main working tree means stashing your own work. Put the PR in a separate worktree instead:

```bash
gh pr checkout 42 --branch review-42 --worktree ../contoso-app-pr-42
cd ../contoso-app-pr-42
npm ci
npm test

# When done
cd ../contoso-app
git worktree remove ../contoso-app-pr-42
git branch -D review-42
```

See [Git worktrees](/docs/git/worktrees) for how worktrees share one repository and what to watch out for.

## Bots and automation

- **Dependabot PRs** are authored by `dependabot` and labelled `dependencies` by default. Dependabot rebases them automatically to resolve conflicts, stops rebasing once someone else pushes commits to the PR, and stops after 30 days unmerged. Treat them like any other PR: required checks must pass. Group updates in `dependabot.yml` to cut the noise.
- **Required checks from Actions**: a required check is matched by its job name, so renaming a job silently leaves the old required check waiting forever. Change the ruleset in the same PR.
- **Path filters and required checks** do not mix well: if a workflow with `paths:` is skipped, its required check never reports and the PR cannot merge. Use a job that always runs and decides internally.
- Auto-merge plus Dependabot plus good tests is a cheap way to keep dependencies current.

## Gotchas

- **PRs from forks cannot see secrets.** With the exception of `GITHUB_TOKEN`, secrets are not passed to workflows triggered by a fork PR, and `GITHUB_TOKEN` is read-only. Deploy previews that need secrets will fail for outside contributors.
- **Do not "fix" that with `pull_request_target`** unless you understand it. It runs with the base repository's secrets and write token, so checking out and running the fork's code in it hands your secrets to anyone who opens a PR. See [GitHub Actions](/docs/git/github/actions).
- **Closing keywords only work for PRs into the default branch.** A PR into `develop` with `Closes #123` leaves the issue open. See [linking issues and pull requests](/docs/git/github/issues#linking-issues-and-pull-requests).
- **Squash merge makes `git branch -d` refuse.** The squashed commit has a new SHA, so Git does not see your local branch as merged. After confirming the PR is merged, use `git branch -D`, or turn on automatic head branch deletion and prune with `git fetch --prune`.
- **Approval is not a lock.** Without dismiss stale approvals or most recent push approval, commits pushed after approval merge unreviewed.
- **Request changes sticks.** A reviewer who requested changes and then went on holiday blocks the PR until they approve or someone with permission dismisses the review.

## References

- [Pull requests reference](https://docs.github.com/en/pull-requests/reference/pull-requests)
- [Changing the stage of a pull request](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/changing-the-stage-of-a-pull-request)
- [Creating a pull request template for your repository](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/creating-a-pull-request-template-for-your-repository)
- [Pull request reviews](https://docs.github.com/en/pull-requests/reference/pull-request-reviews)
- [Reviewing proposed changes in a pull request](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/reviewing-proposed-changes-in-a-pull-request)
- [Incorporating feedback in your pull request](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/incorporating-feedback-in-your-pull-request)
- [About code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)
- [About rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
- [Available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
- [About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
- [About merge methods on GitHub](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github)
- [Configuring commit squashing for pull requests](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests)
- [Managing the automatic deletion of branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-the-automatic-deletion-of-branches)
- [Managing suggestions to update pull request branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-suggestions-to-update-pull-request-branches)
- [Automatically merging a pull request](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request)
- [Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
- [Keeping your pull request in sync with the base branch](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/keeping-your-pull-request-in-sync-with-the-base-branch)
- [Stacked pull requests](https://docs.github.com/en/pull-requests/how-tos/stacked-pull-requests)
- [Stacked pull requests CLI commands](https://docs.github.com/en/pull-requests/reference/stacked-prs-cli-commands)
- [Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
- [Managing Dependabot pull requests](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/manage-your-dependency-security/manage-dependabot-prs)
- [GitHub CLI manual: gh pr create](https://cli.github.com/manual/gh_pr_create)
- [GitHub CLI manual: gh pr checkout](https://cli.github.com/manual/gh_pr_checkout)
- [GitHub CLI manual: gh pr review](https://cli.github.com/manual/gh_pr_review)
- [GitHub CLI manual: gh pr merge](https://cli.github.com/manual/gh_pr_merge)
- [GitHub CLI manual: gh pr checks](https://cli.github.com/manual/gh_pr_checks)
- [GitHub CLI manual: gh pr update-branch](https://cli.github.com/manual/gh_pr_update-branch)
