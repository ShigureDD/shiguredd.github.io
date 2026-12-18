---
name: feature-pr
description: Ship a change to ShigureDD's Blog as its own branch and pull request - branch from master, build-test, commit, push, and open a PR with a clear body. Use for every issue fix or feature; never commit to master directly.
---

# One issue or feature = one pull request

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

Without `gh`, use the REST API: `POST https://api.github.com/repos/ShigureDD/shiguredd.github.io/pulls` with `title`, `head`, `base: master` and `body`. Read the token from the git credential store into an environment variable. Never print it or write it to a file.

### Risk level (required in every PR body)

| Level | When |
| --- | --- |
| **Low** | New or edited content only (docs, blog, zh-Hant mirrors, agent docs). No config, code or URL changes. Revert is trivial. |
| **Medium** | Navigation or config that affects many pages: `sidebars.ts`, `current.json`, `_category_.json`, homepage data, CSS/components, new dependencies. Or factual claims with hedged/unverified items. |
| **High** | `docusaurus.config.ts`, CI/deploy workflows, dependency upgrades, renamed/deleted pages or slugs (breaks URLs and SEO), anything touching privacy/security guards. |

Also state: blast radius (which pages/locales), how to roll back, conflicts with other open PRs and
merge order, and what was not verified (for example "not browser-verified").

PR body template:

```markdown
## What
One or two sentences.

## Why
The problem or goal. Link the issue: "Fixes #N".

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

## 6. After opening

- Report the PR URL.
- Do not merge. The owner reviews and merges.
- If CI fails, fix it on the same branch and push again.
