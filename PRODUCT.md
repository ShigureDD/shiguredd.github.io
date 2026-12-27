# Product Principles (產品原則)

This file says what this site is, who it serves and what it will not become. Read it before you add a section, a page type or a feature.

Related files:

- `DESIGN.md` covers how the site looks (設計原則).
- `SECURITY.md` covers who we defend against (我們要防誰).
- `AGENTS.md` covers how a change ships.

## What it is

ShigureDD's Blog is a personal knowledge base and engineering blog at https://shiguredd.github.io. One engineer writes down what they learned while building and running real systems, so it can be reused later.

It is a static Docusaurus site with two locales, English (`en`) and Traditional Chinese for Hong Kong (`zh-Hant`). It has two content areas.

| Area | Path | Role |
| --- | --- | --- |
| Learn | `docs/` | Canonical technical notes, kept current |
| Blog | `blog/` | Dated posts. They may go stale and that is fine |

## Who it serves

In priority order:

1. **Future ShigureDD.** The first reader. A page must still make sense a year later without the context it was written in.
2. **Engineers searching for one answer.** They land on one page from search, read one section and leave. The page must work alone.
3. **Hong Kong readers of Traditional Chinese.** They get the same content as English readers, not a summary.
4. **AI coding agents working in this repository.** They read `AGENTS.md`, this file and `DESIGN.md` as context, so these files must be accurate.

## Principles

1. **Learn is the source of truth.** English pages in `docs/` are canonical. Translations and blog posts follow them.
2. **Verified or labelled.** Check facts against official sources on the day you write them. Say so when something is unverified. Every doc ends with `## References`.
3. **Reusable beats complete.** A page solves a real problem with working steps, the commands and the trade-off. It does not try to document a whole product.
4. **Generic, never internal.** Describe the problem and the fix, not an employer's private systems. Examples use placeholders such as AWS account `111122223333` and the `contoso` tenant.
5. **Both languages ship together.** The zh-Hant mirror is a faithful translation in the same pull request. Nothing is added or dropped.
6. **Content first, decoration last.** Readable text and code come before visual effects. `DESIGN.md` has the details.
7. **Static and cheap.** The site is plain files on GitHub Pages. No server, no database, no accounts. A feature that needs a backend is out of scope.
8. **Small, reviewable changes.** One issue, one pull request, a stated risk level and an independent review.
9. **Agent-written content meets the same bar.** It is verified, labelled and reviewed like anything else. Nothing is published because a model said it.

## Goals

- **One search finds the answer.** Algolia DocSearch, a clear title, a `description` and `keywords` on every page.
- **A page stays correct.** It has a `last_update` date, versions noted where they matter, and references a reader can check.
- **A broken site never ships.** `onBrokenLinks` is `throw`, and `yarn test` runs on every pull request.

## Non-goals

The site does not have these today. Adding one is a product decision for the owner, raised as an issue first.

- Documentation for a company or an open source product.
- User accounts, comments, newsletters or paid content.
- More tracking or third-party widgets than the existing Google Analytics tag and TradingView ticker tape.
- Posting on a schedule. A post exists because something was learned.
- Marketing copy. `DESIGN.md` lists the banned phrases.

## Deciding on a change

Ask these questions in order:

1. Does it help a reader reuse something that was learned?
2. Does it work as static files on GitHub Pages?
3. Can it ship in both locales in the same pull request?
4. Does it keep secrets, the owner's full name and internal details out of a public repository?

If any answer is no, open an issue and discuss it before building.

Changes to this file are product decisions and need the owner's approval.
