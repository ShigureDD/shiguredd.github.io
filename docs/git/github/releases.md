---
sidebar_position: 4
description: "How I publish GitHub Releases: tags vs releases, the UI, gh release create and the REST API, draft, pre-release and latest, generated notes with release.yml, assets and checksums, immutable releases, artifact attestations, tag rulesets and a release workflow in GitHub Actions."
author: ShigureDD
tags:
  - GitHub
  - GitHub Actions
  - Security
  - DevOps
keywords:
  - github releases
  - gh release create
  - release.yml generated release notes
  - immutable releases
  - artifact attestations
  - release-please semantic-release changesets
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# GitHub Releases

A Git tag marks a commit. A GitHub Release is a page on top of a tag: a title, release notes, binary
assets, and flags such as pre-release and latest. This page is about the GitHub side: creating releases,
what the flags mean, generated notes, assets you can trust, and automating all of it.

Annotated tags, semantic versioning and why I never move a tag are covered in
[Team Workflows](/docs/git/team-workflows). This page does not repeat them.

## Tags vs releases

| | Git tag | GitHub Release |
| --- | --- | --- |
| Lives in | The repository, travels with `git clone` and `git fetch` | GitHub only, not part of the Git data |
| Contains | A name pointing to a commit, plus a message if annotated | Title, Markdown notes, up to 1000 assets, flags |
| Created by | `git tag` and `git push` | The UI, `gh release create`, the REST API |
| Source archives | None | GitHub adds "Source code" zip and tar.gz downloads automatically |

Every release has exactly one tag. A tag does not need a release. I only create releases for versions
that users install. Each asset must be under 2 GiB; there is no limit on the total size of a release.

## Creating a release

### In the UI

Repository main page, **Releases**, **Draft a new release**:

1. Choose an existing tag, or type a new one and pick its **Target** branch.
2. Optionally pick the **Previous tag**, which sets the range for generated notes.
3. Enter a title and click **Generate release notes**, then edit.
4. Drop binaries into the assets box.
5. Tick **Set as a pre-release** or **Set as the latest release** if needed.
6. **Publish release**, or **Save draft** to finish later.

### With the GitHub CLI

```bash
# Tag already pushed; fail instead of creating a tag by accident
gh release create v1.4.0 --verify-tag --generate-notes

# Notes from the annotated tag message
gh release create v1.4.0 --verify-tag --notes-from-tag

# Generated notes with a hand-written intro on top
gh release create v1.4.0 --verify-tag --generate-notes --notes "Highlights: CSV export."

# Pre-release, kept out of "latest"
gh release create v1.5.0-rc.1 --verify-tag --prerelease --generate-notes

# Backport release that must not become latest
gh release create v1.3.5 --verify-tag --latest=false --generate-notes

# Draft with assets; "#" sets the display label of an asset
gh release create v1.4.0 --draft --generate-notes \
  dist/app-linux-x64.tar.gz dist/app-win-x64.zip "dist/SHA256SUMS.txt#Checksums"

gh release edit v1.4.0 --draft=false      # publish the draft
gh release upload v1.4.0 dist/app-macos-arm64.tar.gz
gh release view v1.4.0
```

Flags I use and what they do:

| Flag | Effect |
| --- | --- |
| `--verify-tag` | Abort if the tag does not exist on the remote yet |
| `--target` | Branch or commit to create the tag from when it does not exist (default: the default branch) |
| `--generate-notes` | Ask GitHub for generated notes; `--notes` text is added in front |
| `--notes-start-tag` | Start the generated range at this tag instead of the previous release |
| `--notes-from-tag` | Use the annotated tag message, or the commit message for a lightweight tag |
| `--draft` | Save as a draft, not visible to readers |
| `--prerelease` | Mark as pre-release |
| `--latest`, `--latest=false` | Force or prevent the latest label; default is automatic, based on date and version |
| `--fail-on-no-commits` | Fail when there are no commits since the last release |
| `--discussion-category` | Open a Discussion for the release in that category |

When you pass assets, `gh` creates a draft, uploads the files, then publishes. These are separate API
calls, not one atomic operation, so a failed upload can leave a draft behind.

### With the REST API

```bash
gh api --method POST /repos/contoso/app/releases \
  -H "X-GitHub-Api-Version: 2026-03-10" \
  -f tag_name=v1.4.0 \
  -f name="v1.4.0" \
  -F draft=true \
  -F prerelease=false \
  -F generate_release_notes=true \
  -f make_latest=false
```

Assets are uploaded separately, to the `upload_url` host returned in the response. Two related endpoints:

- `POST /repos/{owner}/{repo}/releases/generate-notes` returns generated notes without creating a
  release. It accepts `tag_name`, `target_commitish`, `previous_tag_name` and `configuration_file_path`.
- `GET /repos/{owner}/{repo}/releases/latest` returns the current latest release.

## Draft, pre-release and latest

- **Draft**: unpublished. Only people with push access see it, in the UI and in API listings. A draft is
  the only state in which you should still be attaching assets when immutable releases are on.
- **Pre-release**: published and visible, but marked as not ready for production. A pre-release cannot
  be the latest release.
- **Latest**: the release shown on the repository home page, and the target of
  `/releases/latest` and `/releases/latest/download/<asset>` links. Drafts and pre-releases can never
  be latest.

How latest is chosen differs by tool, and this catches people out:

- The UI and `gh release create` pick it automatically from date and version unless you set it.
- The REST API's `make_latest` **defaults to `true`** for a newly published release. `legacy` means
  "decide by creation date and higher semantic version"; `false` leaves the current latest alone.
- The `created_at` used for sorting is the date of the release's commit, not the date you published.

So a `v1.3.5` backport published through the API without `make_latest=false` becomes latest, and
download links pointing at `/releases/latest/` now serve the older line.

## Generated release notes and release.yml

Generated notes list the merged pull requests since the previous release, the new contributors and a
full-changelog compare link. Without config, everything goes into one list. With
`.github/release.yml`, pull requests are grouped by label:

```yaml
# .github/release.yml
changelog:
  exclude:
    labels:
      - ignore-for-release
      - skip-changelog
    authors:
      - dependabot
      - renovate
  categories:
    - title: Breaking changes
      labels:
        - breaking-change
    - title: Features
      labels:
        - enhancement
        - feature
    - title: Bug fixes
      labels:
        - bug
    - title: Dependencies
      labels:
        - dependencies
      exclude:
        authors:
          - octo-org-release-bot
    - title: Other changes
      labels:
        - "*"
```

Rules from the docs and from use:

- Each category needs a `title` and `labels`. A pull request goes into the first category that matches.
- `"*"` is the catch-all for anything that matched no earlier category. Without it, unlabelled pull
  requests disappear from the notes.
- `exclude` at the top level removes pull requests entirely. `exclude` inside a category only keeps
  them out of that category.
- Excluding bot authors by login hides dependency noise. Use the exact login shown on the pull request.
- Only merged pull requests appear. Commits pushed straight to `main` are not listed, which is one more
  reason for the pull request flow in [Team Workflows](/docs/git/team-workflows).
- The notes are generated once. Relabelling a pull request later does not update a published release;
  regenerate and paste, or edit by hand.

Labels are easiest to keep consistent when they come from the
[Conventional Commits](/docs/git/team-workflows#conventional-commits) type of the pull request title, set
by a labeler workflow.

## Release assets and checksums

Source archives are generated by GitHub. Anything else, such as compiled binaries, installers or SBOMs,
must be uploaded as assets. I always ship a checksum file next to them:

```bash
cd dist
sha256sum app-*.tar.gz app-*.zip > SHA256SUMS.txt
```

Users verify with:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

```powershell
(Get-FileHash .\app-win-x64.zip -Algorithm SHA256).Hash.ToLower()
```

The REST API also returns a `digest` field (`sha256:...`) for each asset. A checksum file only proves the
download was not corrupted. If an attacker can replace the asset, they can replace the checksum file
too. That is what immutable releases and attestations are for.

## Immutable releases

Immutable releases became generally available on 2025-10-28. Turn them on in repository or organization
settings. Once on, every newly published release is locked:

- **Assets** cannot be added, modified or deleted.
- **The tag** cannot be moved or deleted while the release exists. If you delete the release, you can
  delete the tag, but the tag name can never be reused, not even in a new repository with the same name
  (protection against repository resurrection).
- **A release attestation** is generated automatically, in Sigstore bundle format.
- The title and notes can still be edited.

Existing releases stay mutable unless you publish them again. Turning the setting off later does not
unlock releases published while it was on.

The workflow that follows from this: **create a draft, attach every asset, then publish.** `gh release
create` with asset arguments already does it in that order. A release workflow that publishes first and
uploads afterwards breaks as soon as the setting is on.

Verify a release and its assets against the release attestation:

```bash
gh release verify v1.4.0 --repo contoso/app
gh release verify-asset v1.4.0 ./app-linux-x64.tar.gz --repo contoso/app
```

## Artifact attestations

An artifact attestation is a signed statement, created in the workflow run, that says "this file with
this digest was built by this workflow from this commit". It uses SLSA build provenance and a short-lived
Sigstore certificate. Public repositories use the public-good Sigstore instance; private repositories use
GitHub's own.

- The action is `actions/attest` (v4.2.2 at the time of writing). `actions/attest-build-provenance` still
  works but, since v4, is a wrapper on top of `actions/attest`.
- The job needs `id-token: write`, `attestations: write` and `contents: read`.
- Availability: public repositories on all current plans. Private and internal repositories need GitHub
  Enterprise Cloud.

```yaml
- name: Attest build provenance
  uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2
  with:
    subject-path: dist/app-*
```

`subject-path` accepts a glob or a list, up to 1024 subjects. Users verify a downloaded file with:

```bash
gh attestation verify ./app-linux-x64.tar.gz --repo contoso/app
gh attestation verify ./app-linux-x64.tar.gz --repo contoso/app \
  --signer-workflow contoso/app/.github/workflows/release.yml
```

`--signer-workflow` pins the check to the release workflow, so an artifact built by any other workflow in
the same repository fails verification.

Immutable releases and attestations answer different questions. The release attestation says "this asset
is the one published in release v1.4.0". The build attestation says "this asset was built by this
workflow from this commit". I use both.

## Protecting release tags with a ruleset

Anyone with write access can push or delete a tag by default. Team Workflows already recommends a tag
ruleset; this is the setup I use:

1. **Settings**, **Rules**, **Rulesets**, **New ruleset**, **New tag ruleset**.
2. Target tags: include by pattern `v*` (fnmatch syntax).
3. Enable **Restrict updates** and **Restrict deletions** (deletions is on by default).
4. Optionally enable **Restrict creations**, so only bypass actors can create `v*` tags.
5. Add the maintainer role, or the GitHub App that cuts releases, to the bypass list.
6. Start with enforcement **Evaluate** if your plan supports it, then switch to **Active**.

With **Restrict creations** on, a `gh release create` that would create a missing tag also fails for
anyone not on the bypass list. That is intended: tags get created deliberately, then releases follow.

## Automating releases with GitHub Actions

This workflow runs when a `v*` tag is pushed. The build job has no write access to the repository; only
the release job can write, and it runs nothing from the repository. Actions are pinned to commit SHAs,
with the version in a comment (latest versions as of December 2026).

```yaml
# .github/workflows/release.yml
name: Release

on:
  push:
    tags:
      - "v*"

permissions: {}

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
      attestations: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24
          cache: npm

      - run: npm ci
      - run: npm run build

      - name: Package
        run: |
          mkdir -p dist
          tar -czf "dist/app-${GITHUB_REF_NAME}-linux-x64.tar.gz" -C build .
          cd dist
          sha256sum app-* > SHA256SUMS.txt

      - name: Attest build provenance
        uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2
        with:
          subject-path: dist/app-*

      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: release-assets
          path: dist/
          if-no-files-found: error

  release:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: release-assets
          path: dist

      - name: Create release
        env:
          GH_TOKEN: ${{ github.token }}
          GH_REPO: ${{ github.repository }}
          TAG: ${{ github.ref_name }}
        run: |
          flags=(--verify-tag --generate-notes --title "$TAG")
          if [[ "$TAG" == *-* ]]; then
            flags+=(--prerelease)
          fi
          gh release create "$TAG" "${flags[@]}" dist/*
```

Why it looks like this:

- `permissions: {}` at the top removes every default permission. Each job then asks only for what it
  needs. `contents: write` is in the release job only, so a compromised build dependency cannot create
  or edit releases.
- The release job has no checkout. `GH_REPO` tells `gh` which repository to use.
- `--verify-tag` makes sure the release uses the tag that triggered the run and never creates a new one.
- Tags with a hyphen, such as `v1.5.0-rc.1`, become pre-releases, matching semver pre-release syntax.
- Passing the assets to `gh release create` gives the draft, upload, publish order that immutable
  releases need.

Gotcha: releases and tags created with `GITHUB_TOKEN` do not start other workflows (only
`workflow_dispatch` and `repository_dispatch` are exempt). If a second workflow listens for
`release: published`, either do the work in this workflow, or create the release with a GitHub App token.

## release-please vs semantic-release vs changesets

These tools decide the next version and write the changelog for you. All three end with a tag and a
GitHub Release; they differ in who decides the version and when the release happens.

| | release-please | semantic-release | changesets |
| --- | --- | --- | --- |
| Version comes from | Conventional Commit messages | Conventional Commit messages | Changeset files written by contributors (`npx changeset`) |
| Release happens | When you merge the Release PR the bot keeps up to date | On every push to a release branch, no PR | When you merge the "Version Packages" PR |
| Human checkpoint | Yes, the Release PR | No, fully automatic | Yes, the version PR |
| Languages | Many release types (Node, Python, Java, Go, Rust, plain "simple", and more) | Any, but runs on Node.js with plugins per ecosystem | JavaScript and TypeScript packages |
| Monorepos | Yes, with a manifest config | Not built in; needs community plugins | Yes, its main focus |
| GitHub Action | `googleapis/release-please-action` (v5.0.4) | Run with `npx semantic-release` (v26.0.3) | `changesets/action` (v2.2.0) |
| Fits when | You want a reviewable release step and use Conventional Commits | Every merge to `main` should ship, with no manual step | A JS monorepo where authors should describe changes for users |

My choice: release-please for most repositories, because the Release PR shows the next version and
changelog before anything is published, and it works for non-JS projects. Changesets for JS
monorepos with many published packages. semantic-release only where every merge really ships.

Notes:

- The release-please README examples still show `@v4`, while the latest release is v5.0.4. Read the v5
  release notes before upgrading.
- All three create the release with the token you give them. With the default `GITHUB_TOKEN`, the
  "no new workflow runs" rule above applies, which is why their docs suggest a GitHub App or personal
  access token when other workflows must run on the release.

## Gotchas

- **A release creates its tag if the tag does not exist.** The UI, `gh release create` and the API all
  create it from the target, which defaults to the latest commit on the default branch, not the commit
  you tested. Use `--verify-tag`, or push the tag first.
- **`target_commitish` is ignored when the tag exists.** Passing a branch does not move an existing tag.
- **Deleting a release does not delete the tag.** Use `gh release delete v1.4.0 --cleanup-tag`, or delete
  the tag separately. With immutable releases, the tag name cannot be reused afterwards.
- **Editing notes is fine; re-tagging is not.** Fix typos in the notes at any time. If the code was wrong,
  publish `v1.4.1`. Moving a tag breaks everyone who already fetched it, and immutable releases forbid it
  anyway.
- **`gh release upload --clobber` deletes the old asset first.** If the new upload fails, the asset is
  gone. On an immutable release, upload fails entirely.
- **Latest by API default.** A backport published through the REST API becomes latest unless you send
  `make_latest=false`.
- **Generated notes need a previous release.** On the very first release, the notes cover the whole
  history. Pick a **Previous tag** or use `--notes-start-tag` to limit them.

## References

- [About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
- [Managing releases in a repository](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
- [Automatically generated release notes](https://docs.github.com/en/repositories/releasing-projects-on-github/automatically-generated-release-notes)
- [Linking to releases](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)
- [REST API endpoints for releases](https://docs.github.com/en/rest/releases/releases)
- [Immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)
- [Immutable releases are now generally available (changelog)](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/)
- [Using artifact attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
- [Available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
- [Creating rulesets for a repository](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)
- [Use GITHUB_TOKEN for authentication in workflows](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token)
- [Triggering a workflow](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
- [gh release create](https://cli.github.com/manual/gh_release_create)
- [gh release verify](https://cli.github.com/manual/gh_release_verify)
- [gh attestation verify](https://cli.github.com/manual/gh_attestation_verify)
- [actions/attest](https://github.com/actions/attest)
- [release-please-action](https://github.com/googleapis/release-please-action)
- [semantic-release](https://github.com/semantic-release/semantic-release)
- [changesets](https://github.com/changesets/changesets) and [changesets/action](https://github.com/changesets/action)
