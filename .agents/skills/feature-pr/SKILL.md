---
name: feature-pr
description: Ship a change to ShigureDD's Blog through the delivery flow - open an issue, branch, build-test, commit, push, open a PR that closes the issue, get an independent agent review, then apply the risk gate (merge Low, escalate Medium/High). Use for every issue fix or feature; never commit to master directly.
---

# One issue or feature = one issue + one pull request

The full flow and merge gate are in `AGENTS.md` "Delivery flow". This skill is the step-by-step.

GitHub REST calls below are relative to `https://api.github.com/repos/ShigureDD/shiguredd.github.io`.
Use `gh` if it works; otherwise call the REST API with the token from the git credential store
(`git credential fill`) held in memory or an environment variable. Never print the token or write it
to a file.

## 0. Open the issue

`POST /issues` with `title`, `body` and `labels` (a type label plus `risk:<level>`).

```markdown
## Goal
## Scope
Pages/files to add or change (en + zh-Hant).
## Acceptance criteria
- [ ] Build SUCCESS (en + zh-Hant), tests pass
- [ ] `## References` / `## 參考資料` present, links verified
- [ ] Facts verified online; unverified items labelled
## Estimated risk
Low | Medium | High, with one line of reasoning
```

## 1. Branch from an up-to-date master

```bash
git switch master
git pull --ff-only
git switch -c <type>/<short-topic>
```

Types: `feat`, `fix`, `docs`, `ci`, `chore`. Example: `fix/azure-broken-anchors`.

If the change needs another open PR (for example the intro links to new docs), branch from that PR's branch or merge it in, and write "Depends on #N" in the PR body.

## 2. Make the change

- Keep it focused on one issue. Unrelated fixes get their own branch.
- Docs: follow the `write-doc` skill.

## 3. Test before commit

Run the `verify-site` skill:

- Build ends with `[SUCCESS]` and adds no new warnings.
- `yarn test` passes (includes the full-name privacy guard).
- `tsc` passes when TypeScript changed.
- UI/CSS changes checked in Chrome (desktop + mobile, light + dark).

Do not commit if any of these fail.

## 4. Commit

```bash
git add <paths>
git commit -m "<type>(<scope>): <summary>"
```

- Conventional commit format, imperative mood, under 72 characters.
- Check `git diff --cached` for secrets or internal details before committing. The repo is public.
- Never put the owner's full name in a commit message, PR title or PR body.

## 5. Push and open the PR

```bash
git push -u origin <branch>
gh pr create --base master --head <branch> --title "<same as commit>" --body-file pr-body.md
```

Without `gh`: `POST /pulls` with `title`, `head`, `base: master` and `body`. Then add the
`risk:<level>` label with `POST /issues/{n}/labels`.

### Risk level (required in every PR body)

Decide the level from the changed files (`GET /pulls/{n}/files`), then take the highest of this,
your own judgement and the reviewer's:

| Level | Changed files |
| --- | --- |
| **Low** | Only added/edited `docs/**/*.md(x)`, `blog/**/*.md(x)`, zh-Hant mirrors of those, new files under `static/img/**`. No deletions or renames. |
| **Medium** | Anything else not listed as High: `_category_.json`, `current.json`, `sidebars.ts`, `src/**`, CSS, `tests/**`, `package.json` without version bumps, `AGENTS.md`, `.agents/**`. Also: content with hedged or unverified claims. |
| **High** | `docusaurus.config.ts`, `.github/**`, dependency or lockfile upgrades, deleted/renamed pages or slugs (breaks URLs and SEO), privacy/security guards, anything changing the merge flow. |

Also state: blast radius (which pages/locales), how to roll back, conflicts with other open PRs and
merge order, and what was not verified (for example "not browser-verified").

PR body template:

```markdown
## What
One or two sentences.

## Why
The problem or goal. Closes #N

## Risk
**Level:** Low | Medium | High
- Blast radius:
- Rollback:
- Conflicts / merge order:
- Unverified:

## How tested
- `yarn build`: SUCCESS (en + zh-Hant), no new warnings
- `yarn test`: all tests pass
- Browser check: done / not done (pages, viewports, themes)

## References
Official sources used to verify facts in this PR.
```

## 6. Review and risk gate

1. Hand the PR number to a separate reviewer agent running the `review-pr` skill. Do not review
   your own PR.
2. Wait for every check run on the head SHA to finish (`GET /commits/{sha}/check-runs`).
3. Apply the gate in `AGENTS.md` "Delivery flow":
   - **Low + APPROVE + all check runs `success` + `mergeable` + no open "Depends on #N"** ->
     `PUT /pulls/{n}/merge` with `merge_method: squash` and `sha: <head sha>`, then
     `DELETE /git/refs/heads/<branch>`. Report "merged" with the PR URL.
   - **Medium or High** -> add the `needs-owner-approval` label, post a PR comment with the reason,
     and end the turn with:

     > **ACTION NEEDED: approve PR #N?** Risk: High. Why: ... Reviewer: ... Reply "approve #N".

   - Changes to `AGENTS.md`, `.agents/**` or `.github/**` always go to the owner, whatever the level.
4. If CI fails or the review requests changes, fix on the same branch, push, and re-review. After 2
   failed rounds, stop and escalate to the owner.
5. After the owner replies "approve #N", re-check the gate (checks green, mergeable), then merge as
   above and remove `needs-owner-approval`.
