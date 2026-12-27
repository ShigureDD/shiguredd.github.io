# Security Policy (我們要防誰)

This repository builds a static site. The site has no server, no database and no login, and it stores no reader data. Security here means four things.

1. The public repository does not leak secrets, the owner's full name or internal details.
2. Nobody can hijack the build and deploy pipeline.
3. Published pages do not run hostile script.
4. The third-party keys compiled into the site cannot do harm.

Related files:

- `PRODUCT.md` covers what the site is and who it serves (產品原則).
- `DESIGN.md` covers how the site looks (設計原則).

## Supported versions

Only the `master` branch and the site deployed from it at https://shiguredd.github.io are supported. There are no releases or packages.

## Reporting a vulnerability

Report privately through GitHub private vulnerability reporting. Open the repository's **Security** tab and choose **Report a vulnerability**, or go to https://github.com/ShigureDD/shiguredd.github.io/security/advisories/new.

- Do not open a public issue or pull request for a vulnerability.
- If you find a leaked secret, report where it is. Do not paste the secret.
- One person maintains this site in their own time. Replies are best effort. There is no service level and no bug bounty.

Out of scope:

- Bugs in Docusaurus, GitHub Pages, Algolia, Google Analytics or TradingView themselves. Report those upstream.
- HTTP response headers. GitHub Pages controls them.
- Attacks that start from an already compromised maintainer account or machine.

## Who we defend against

Status as of 2026-12-25, read from the repository and its GitHub settings.

| Adversary | What they want | What stops them | Known gaps |
| --- | --- | --- | --- |
| Secret scrapers | Tokens and keys in public commits | Secret scanning and push protection are on. `.env` files are ignored. `AGENTS.md` bans committing secrets | Non-provider pattern detection is off. Git history is permanent, so a leaked secret must be revoked, not just deleted |
| People profiling the owner or employer | The owner's full name, employer systems, internal hostnames, customer data | `yarn test` fails if the full name appears in the repository or the build output. Notes stay generic and use placeholders | Only the name has an automated check. Hostnames and internal details rely on review |
| Supply chain attackers | Code that runs in CI or ships in the site bundle | `yarn install --immutable` against `yarn.lock`. Dependabot security updates are on. `resolutions` pin patched transitive versions | GitHub Actions are pinned by tag, not by commit SHA. The deploy workflow grants `contents: write` to the whole job, including pull request builds from branches in this repository |
| Hostile or careless contributors, human or agent | Script, an iframe or a hostile link added through MDX, or a weakened CI workflow | `master` requires a pull request and blocks force pushes and deletion. By policy in `AGENTS.md`, changes to `.github/**`, `AGENTS.md` and `.agents/**` need the owner. Every agent pull request gets an independent review and a risk level. Dependabot pull requests are outside that flow | GitHub does not enforce the owner approval policy. No status check is required before merge. There is no `CODEOWNERS` file, so the code owner rule has no effect. MDX can run any JavaScript at build time and in the browser |
| Anyone holding a stolen token | Push access, repository settings, Actions secrets | Tokens are never committed. The default Actions token is short-lived | The default workflow token permission is write, and workflows may approve pull requests. A classic personal access token with broad scopes gives far more than this repository needs |
| A compromised third-party service | Code or styles running in readers' browsers | At run time the site loads scripts or stylesheets from four third parties and no others. They are Google Analytics, Algolia DocSearch, Google Fonts and the TradingView ticker tape widget. Some docs pages also hotlink images, for example from `learn.microsoft.com` | Accepted risk. The TradingView script comes from `s3.tradingview.com` and loads on every page outside `/docs` and `/blog`, including the home page, `/about` and all `/zh-Hant/` pages. Each new third-party script or stylesheet widens the risk |
| Anyone who obtains the Algolia key | Write or delete access to the search index | Rule 3 below | Known gap. The build compiles `secrets.ALGOLIA_API_KEY` into the public bundle, and the Algolia indexing workflow passes the same secret to the crawler as its indexing key. Either the crawler lacks write rights or a write-capable key is public. The key's rights are not verified. The owner should check them privately and split the secret into a search-only key for the build and a separate key for the crawler |

We do not defend against a compromise of GitHub itself, or of the owner's own machine. Both are out of scope.

## Rules for contributors and agents

1. Never commit secrets, tokens, `.env` files, the owner's full name or internal details. Use placeholders such as AWS account `111122223333`, the `contoso` tenant and all-zero GUIDs.
2. If a secret is committed, revoke it first, then clean up and tell the owner.
3. Keys compiled into the site must be safe to publish. The `ALGOLIA_API_KEY` used by the build must be a search-only key. A key with write or admin rights in that secret is a vulnerability.
4. Treat a new dependency, a new GitHub Action or a new third-party script or stylesheet as a High risk change, and say why it is needed in the pull request.
5. Prefer fine-grained personal access tokens scoped to this repository, with an expiry date, over classic tokens.
