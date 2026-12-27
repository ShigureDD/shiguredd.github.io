# AGENTS.md

Instructions for AI coding agents (Antigravity, Gemini CLI, Codex, Claude Code, Copilot) working in this repository.

## Project

ShigureDD's Blog: a personal knowledge base and blog built with [Docusaurus 3](https://docusaurus.io/), deployed to GitHub Pages at https://shiguredd.github.io.

| Path | What it is |
| --- | --- |
| `docs/` | Technical notes (the "Learn" section). Sidebar is defined in `sidebars.ts`. |
| `blog/` | Blog posts. Tags must exist in `blog/tags.yml`; authors in `blog/authors.yml`. |
| `src/pages/` | Custom React pages (for example `src/pages/about/`). |
| `src/css/custom.css` | Global theme (Infima variables + Tailwind). |
| `openapi/`, `redocly.yaml` | API specs rendered by Redocusaurus. |
| `.agent/` | Backup of the Agent Skills the owner has installed (`skills-backup/`, `skill-lock.json`). Reference only, do not edit. |
| `.agents/skills/` | Project skills for agents working on this repo. |
| `.github/workflows/` | CI: build/deploy, Algolia crawl, Dependabot auto-merge. |

## Principles

Read the matching file before you start. If a change conflicts with one of them, stop and open an issue for the owner.

| File | Answers | Read before |
| --- | --- | --- |
| `PRODUCT.md` | 產品原則. What the site is, who it serves, what it will not become. | Adding a section, a page type or a feature. |
| `DESIGN.md` | 設計原則. How the site looks and moves. | UI, CSS or layout work. |
| `SECURITY.md` | 我們要防誰. Who we defend against and the rules that follow. | Touching CI, secrets, dependencies or third-party scripts. |

## Commands

The project uses **Yarn 4** (`.yarn/releases`, `nodeLinker: node-modules`).

```bash
yarn install --immutable   # install exactly what yarn.lock says
yarn start                 # dev server with hot reload
yarn build                 # production build into build/
yarn serve                 # serve build/ locally
yarn test                  # site tests (tests/site.test.mjs), run after a build
yarn typecheck             # tsc
```

- The build validates the Algolia config, so `ALGOLIA_APP_ID` and `ALGOLIA_API_KEY` must be non-empty. Locally any dummy value works:
  - bash: `ALGOLIA_APP_ID=local ALGOLIA_API_KEY=local yarn build`
  - PowerShell: `$env:ALGOLIA_APP_ID='local'; $env:ALGOLIA_API_KEY='local'; yarn build`
- The build needs network access: Redocusaurus downloads a remote OpenAPI spec.
- If `yarn` cannot run, call Docusaurus directly: `node node_modules/@docusaurus/core/bin/docusaurus.mjs build`, and run the tests with `node --test tests/site.test.mjs`.
- `yarn test` uses only Node's built-in test runner (no extra dependencies). The build-output checks are skipped when `build/` does not exist, so build first.

## Workflow rules

1. **One branch and one pull request per issue or feature.** Never commit directly to `master`.
   - Branch names: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`, `ci/<topic>`, `chore/<topic>`.
   - Keep each PR focused. If a PR depends on another, say so in the PR body ("Depends on #12").
   - Every PR follows the issue -> PR -> agent review -> risk gate flow in "Delivery flow" below.
     Agents may merge only Low-risk PRs that pass that gate.
2. **Test before every commit.**
   - `yarn build` must end with `[SUCCESS]`. `onBrokenLinks` is `throw`, so a broken link fails the build.
   - Do not add new build warnings (broken anchors, undefined blog tags, CSS warnings).
   - `yarn test` must pass (name guard, `_category_.json` validity, front matter, key pages in `build/`).
   - Run `yarn typecheck` when you change `.ts`/`.tsx` files.
   - CI (`.github/workflows/deploy-docusaurus.yml`) runs the build and `yarn test` on every pull request and deploys to GitHub Pages only from `master`.
3. **Verify UI changes in a real browser with the Chrome DevTools MCP** (see `.agents/skills/verify-site`).
   - Check desktop (1440px) and mobile (390px), light and dark mode.
   - Check there is no horizontal overflow and no console errors.
   - For new pages, components or restyling, follow `.agents/skills/frontend-design` (installed with `npx skills add anthropics/skills@frontend-design`, pinned in `skills-lock.json`).
4. **Conventional commit messages**, for example `feat(docs): add AWS networking notes`, `fix(about): restore outline button borders`.

## Writing docs

Follow `.agents/skills/write-doc`. In short:

- Every doc has front matter: `sidebar_position`, `description`, `author: ShigureDD`, `tags`, `keywords`, `last_update` (`date: YYYY/MM/DD GMT+8`, `author: ShigureDD`).
- New folders need a `_category_.json` saved as UTF-8 **without BOM**, with a `generated-index` link.
- MDX is strict: escape `{`, `}` and `<` in prose, and quote Mermaid labels that contain special characters.
- Link with relative paths to `.md` files so Docusaurus can check them.

## Content invariants

1. **Learn is the source of truth.** The English docs in `docs/` (the Learn section) are canonical.
   Verify facts online against official sources before writing them; label anything unverified.
2. **i18n for every page.** Every page in `docs/` and `blog/` has a zh-Hant mirror:
   - docs: `i18n/zh-Hant/docusaurus-plugin-content-docs/current/<same path>`
   - blog: `i18n/zh-Hant/docusaurus-plugin-content-blog/<same file name>`
   - new sidebar categories: label/title/description keys in `i18n/zh-Hant/docusaurus-plugin-content-docs/current.json`

   The mirror is a faithful translation (Traditional Chinese, Hong Kong usage): same headings, code,
   numbers, links and front matter keys; nothing added or dropped. Create or update it in the same PR
   as the English change.
3. **References on every page.** Each doc ends with `## References` (zh-Hant: `## 參考資料`) listing
   the official sources used to verify it. Prefer vendor docs, release notes and changelogs over blogs.
4. **One feature, one PR, with a risk level.** Every PR body has a `## Risk` section using the rubric
   in `.agents/skills/feature-pr`.

## Delivery flow

1. **Issue first.** Open a GitHub issue: goal, scope (pages/files), acceptance criteria, estimated
   risk. Labels: a type label (`documentation`, `enhancement`, `bug`) and `risk:<level>`.
2. **One branch, one PR.** The PR body links the issue with `Closes #N` and has a `## Risk` section
   (rubric in `.agents/skills/feature-pr`). Label the PR `risk:<level>` too. `Closes #N` only
   closes the issue when the PR merges into `master`; a stacked PR is not merged by an agent anyway
   (see the gate), so retarget it to `master` once its base PR merges.
3. **Independent review.** A different agent (fresh context, did not write the change, read-only)
   reviews the PR with `.agents/skills/review-pr` and posts its verdict as a PR review. The author
   agent never posts anything that starts with `Agent review:`.
4. **Risk gate.** Final risk = the highest of: path-based level, author's level, reviewer's level.
   - **Low:** merge (squash, delete branch) only when **all** of these are true for the current
     head SHA:
     1. **Valid review:** from all pages of `GET /pulls/{n}/reviews?per_page=100`, the latest
        review whose `user.login` is `ShigureDD`, whose `commit_id` equals the head SHA and whose
        body starts with the exact header from `review-pr`. That review must say
        `Agent review: APPROVE` and `Risk: Low`, with no blocking findings. Reviews by anyone else
        or on an older commit do not count; every new push needs a new review.
     2. **CI green:** the PR base is `master`; a check run named `Build, test and deploy` exists
        on the head SHA with conclusion `success`; every other check run is `completed` with
        conclusion `success`, `neutral` or `skipped` (list with `per_page=100`). No check runs,
        or anything queued, in progress, failed, cancelled, timed out or stale, blocks the merge.
     3. **Mergeable:** `mergeable` is `true` (if it is `null`, GitHub is still computing it; wait
        and re-read).
     4. **No open dependencies:** no PR named in "Depends on #N" is still open.
   - **Medium:** do not merge; ask the owner (same as High).
   - **High:** do not merge. Add the `needs-owner-approval` label, comment on the PR, and alert
     the owner in chat with an ACTION NEEDED block that names the head SHA. Merge only after the
     owner explicitly approves that PR number (for example "approve #N"). If the head SHA is no
     longer the one named in the ACTION NEEDED block, ask again.
5. **Fix loop.** REQUEST_CHANGES -> the author fixes on the same branch -> re-review. After 2 failed
   rounds, stop and escalate to the owner.
6. Never merge anything that changes this flow, `AGENTS.md`, `.agent/**`, `.agents/**` or
   `.github/**` without the owner, whatever its level.
7. The flow applies to new work. PRs opened before it existed are merged by the owner unless the
   owner asks an agent to run one through the flow.
8. Dependabot PRs are outside this flow, and agents do not merge them.
   `.github/workflows/dependabot-merge.yml` enables GitHub auto-merge (`gh pr merge --auto`) on
   eligible ones; that only works while the repository setting "Allow auto-merge" is on.
   Otherwise they wait for the owner.

## CSS gotchas

- In CSS Modules (`*.module.css`), Infima classes such as `.button` or `.button--outline` must be wrapped in `:global(...)`. Without it the class name is hashed and the rule never matches.
- Infima's `.button--outline` needs a color modifier (`button--primary`, `button--secondary`) or an explicit border, otherwise it renders with no border because Tailwind's preflight resets borders.
- Test both themes. The site defaults to dark mode.

## Privacy

- Never write the owner's full legal name (English or Chinese) anywhere: pages, docs, blog posts, code, comments, commit messages, PR titles or bodies.
- Refer to the owner as **Tom Lam**, **Tom** or **ShigureDD**.
- `yarn test` enforces this: it scans the repository and the `build/` output and fails if the name appears. The test stores the terms base64-encoded so the name itself is not in the repo; do not decode them into comments or docs.

## Safety

- This repository is **public**. Never commit secrets, tokens, `.env` files, or internal company details (internal hostnames, customer data, unreleased projects).
- Keep notes generic: describe the problem and the solution, not the employer's private systems.
- Do not edit `.agent/skills-backup/`; it is a snapshot that is regenerated from `~/.agents/skills`.
