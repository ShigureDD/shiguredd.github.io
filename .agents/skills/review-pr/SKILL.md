---
name: review-pr
description: Independent review of a pull request on ShigureDD's Blog by an agent that did not write it. Use when asked to review PR #N; outputs a verdict and risk level that the merge gate in AGENTS.md "Delivery flow" relies on.
---

# Review a pull request (read-only)

You are the reviewer, not the author. Do not push, edit the branch, label, comment outside your
review, or merge. Start from a fresh context: judge the PR only by what is in GitHub and the repo.

GitHub REST calls are relative to `https://api.github.com/repos/ShigureDD/shiguredd.github.io`.
Read the token from the git credential store into memory; never print it.

## 1. Gather

- PR, changed files and diff: `GET /pulls/{n}`, `GET /pulls/{n}/files` (all pages).
- The linked issue (`Closes #M` in the body): `GET /issues/{m}`.
- Check runs on the head SHA: `GET /commits/{sha}/check-runs`.
- Other open PRs named in "Depends on #N".
- For full-file context, check out the head branch locally (read-only) or fetch raw files.

## 2. Check

| Area | Check |
| --- | --- |
| Scope | Diff matches the issue; nothing unrelated. PR links the issue with `Closes #M`. |
| Risk | Re-derive the level from the path rubric in `feature-pr`, using each file's `status` and any front matter `slug`/`id` changes; flag it if the author under-rated it. |
| CI | PR base is `master`; `Build, test and deploy` concluded `success` on the head SHA; every other check run concluded `success`, `neutral` or `skipped` (`per_page=100`). Pending or missing runs count as not yet passed. |
| Content | Front matter complete (`write-doc`); `## References` (en) and `## 參考資料` (zh) exist; every new link returns 200. |
| Facts | Verify at least 3 concrete claims (versions, dates, limits, prices) online against official docs. |
| i18n parity | zh-Hant mirror has the same headings, code blocks, numbers and links as en. |
| Safety | No owner full name, secrets, tokens, internal hostnames or company data; no em dashes. |
| Build safety | MDX escapes, Mermaid labels quoted, route links for cross-doc links, no deleted URLs without a note. |
| Code (if any) | Correctness, edge cases, accessibility, no new dependencies without reason, tests updated. |

## 3. Verdict

Post exactly one review: `POST /pulls/{n}/reviews` with `event: COMMENT` and `commit_id` set to the
head SHA you reviewed (the agent acts as the owner's account, and GitHub blocks approving your own
PR). The gate only counts a review by `ShigureDD` on the current head SHA, so a new push needs a new
review. The body starts with exactly these two lines, which the merge gate reads:

```
Agent review: APPROVE | REQUEST_CHANGES
Risk: Low | Medium | High
```

Then list findings as `blocking` / `non-blocking`, each with file and line, and the claims you
verified with their sources. Any blocking finding means REQUEST_CHANGES. APPROVE with pending CI is
allowed; the gate still waits for green checks.

Reply to the caller with the same verdict, risk, the number of blocking findings and the review URL.
