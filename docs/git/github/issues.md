---
sidebar_position: 2
description: "How to run GitHub Issues well: writing issues someone else can pick up, a label strategy, issue forms, issue types and sub-issues, linking issues to pull requests, Projects, search queries, the gh CLI and keeping issues secure."
author: ShigureDD
tags:
  - GitHub
  - Git
  - Developer Productivity
  - Security
keywords:
  - github issues
  - github issue forms
  - github sub-issues
  - github issue types
  - gh issue develop
  - closing keywords
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# GitHub Issues

An issue is the unit of work in the one-issue-one-PR flow described in [Git team workflows](/docs/git/team-workflows). That page covers the flow itself. This page goes deeper: how to write an issue that someone else can pick up, how to structure work with labels, types and sub-issues, and how to let forms, Projects, search and `gh` do the bookkeeping.

## Writing a good issue

A good issue answers three questions before anyone writes code:

- **Goal**: why this matters and what outcome a user or operator sees when it is done.
- **Scope**: what is in and, just as important, what is out.
- **Acceptance criteria**: checkable statements a reviewer can tick off. If you cannot write them, the work is not understood yet.

```markdown
## Goal
Users can reset their password without contacting support.

## Scope
- In: reset request form, email with a one-time link, new password page.
- Out: SMS reset, admin-initiated reset (tracked in #212).

## Acceptance criteria
- [ ] A reset link expires after 30 minutes and works only once.
- [ ] The response is the same whether or not the email address exists.
- [ ] Unit tests cover expiry and reuse.

## Notes
Related: octo-org/auth-service#45
```

Habits that keep the backlog useful:

- One outcome per issue. If it needs more than one PR, make it a parent issue with [sub-issues](#issue-types-and-sub-issues).
- Write the title as the outcome ("Password reset by email"), not the activity ("auth work").
- For bugs: steps to reproduce, expected result, actual result, version and environment, and logs with secrets removed.
- Link, do not copy. Reference related issues, PRs and discussions with `#123` so the timeline shows the connection.

## Labels strategy

Labels are free text shared by issues and pull requests in a repository. New repositories start with a default set (`bug`, `documentation`, `duplicate`, `enhancement`, `good first issue`, `help wanted`, `invalid`, `question`, `wontfix`). That set is fine for a hobby project. For a team, a small prefixed scheme along four dimensions scales better:

| Dimension | Example labels | Question it answers |
| --- | --- | --- |
| type | `type: bug`, `type: feature`, `type: chore`, `type: docs` | What kind of work is this? |
| priority | `priority: p0` to `priority: p3` | How soon must it be done? |
| risk | `risk: low`, `risk: high`, `risk: breaking` | How careful must review and rollout be? |
| area | `area: api`, `area: web`, `area: infra` | Who should look at it? |

Rules that keep labels meaningful:

- At most one label per dimension, except `area`.
- If your organization uses [issue types](#issue-types-and-sub-issues), use the Type field for bug, feature and task instead of `type:` labels on issues, so there is one source of truth. Keep `type:` labels only if you also want them on pull requests, because issue types do not apply to PRs.
- Keep `good first issue` and `help wanted` for public repositories. GitHub uses them to surface issues to new contributors.
- Write a description for every label. It shows on hover and in the label picker.

Manage labels as code with `gh label`, so every repository gets the same set:

```bash
# Create a label, or update colour and description if it exists
gh label create "priority: p1" --color D93F0B --description "Fix this sprint" --force
gh label create "area: api" --color 1D76DB --description "API service" --force

# List labels
gh label list --limit 100

# Copy every label from a template repository into another repository
gh label clone octo-org/label-template --repo octo-org/contoso-api
```

## Issue templates and issue forms

Both live in `.github/ISSUE_TEMPLATE/` on the default branch and appear in the template chooser when someone clicks **New issue**.

| | Markdown template (`*.md`) | Issue form (`*.yml`) |
| --- | --- | --- |
| What the reporter sees | A pre-filled Markdown body they can edit or delete | A web form with inputs, dropdowns and checkboxes |
| Required fields | Not enforceable | `validations: required` per field |
| Output | Whatever the reporter left | Rendered Markdown with one heading per field |
| Status | Generally available | Public preview in the GitHub docs as of December 2026 |

Issue forms are not supported for pull requests. For PRs, use a [pull request template](/docs/git/github/pull-requests#pull-request-templates).

A complete issue form, `.github/ISSUE_TEMPLATE/bug-report.yml`:

```yaml
name: Bug report
description: Report something that does not work as documented.
title: "[Bug]: "
labels: ["triage"]
type: bug
projects: ["octo-org/1"]
body:
  - type: markdown
    attributes:
      value: |
        Thanks for the report. Do not paste secrets, tokens or customer data.
        Security problems go through private vulnerability reporting, not here.
  - type: input
    id: version
    attributes:
      label: Version
      description: Output of `contoso --version`.
      placeholder: "2.4.1"
    validations:
      required: true
  - type: textarea
    id: what-happened
    attributes:
      label: What happened?
      description: Steps to reproduce, expected result and actual result.
      placeholder: |
        1. Run ...
        2. See ...
    validations:
      required: true
  - type: dropdown
    id: environment
    attributes:
      label: Environment
      multiple: true
      options:
        - Windows
        - macOS
        - Linux
        - Container
    validations:
      required: true
  - type: dropdown
    id: impact
    attributes:
      label: Impact
      options:
        - Blocks my work
        - Has a workaround
        - Cosmetic
      default: 1
  - type: textarea
    id: logs
    attributes:
      label: Relevant log output
      description: Remove secrets first. This is rendered as a code block.
      render: shell
  - type: checkboxes
    id: checks
    attributes:
      label: Before you submit
      options:
        - label: I searched existing issues and this is not a duplicate.
          required: true
        - label: I removed tokens, passwords and personal data from the logs.
          required: true
```

Things to know about the form syntax:

- `name`, `description` and `body` are required. `title`, `labels`, `assignees`, `projects` and `type` are optional.
- `type` sets an issue type that must exist in the organization. `projects` only works if the person opening the issue has write access to that project. Remove both if they do not apply.
- Every element except `markdown` needs a unique `id`. Element types are `markdown`, `input`, `textarea`, `dropdown`, `checkboxes` and `upload`.
- `default` on a dropdown is a zero-based index. `render` on a textarea wraps the answer in a code block with that language.

Add `.github/ISSUE_TEMPLATE/config.yml` to turn off blank issues and send people elsewhere for things that are not issues:

```yaml
blank_issues_enabled: false
contact_links:
  - name: Questions and ideas
    url: https://github.com/octo-org/contoso-app/discussions
    about: Ask usage questions and share ideas in Discussions.
  - name: Report a security vulnerability
    url: https://github.com/octo-org/contoso-app/security/advisories/new
    about: Report privately. Do not open a public issue.
```

People with write access or above still see a blank issue option, so maintainers can file free-form issues.

## Issue types and sub-issues

**Issue types** classify issues across every repository in an organization or user account. The defaults are task, bug and feature. They can be edited, disabled or deleted, and you can have up to 25 types. Organization owners manage them in organization **Settings**, under **Planning**, **Issue types**. Filter with `type:Bug` on the issues page and set them from the CLI with `gh issue create --type Bug` or `gh issue edit 123 --type Feature`.

**Sub-issues** break a parent issue into smaller issues and show progress on the parent. Limits from the docs: up to 100 sub-issues per parent and up to 8 levels of nesting. Sub-issues can come from other repositories, and you need at least triage permission to add them.

```bash
# Create a new issue as a sub-issue of #120
gh issue create --title "Send reset link email" --parent 120

# Attach an existing issue, or detach it again
gh issue edit 120 --add-sub-issue 131
gh issue edit 120 --remove-sub-issue 131
gh issue edit 131 --remove-parent
```

Neither docs page carries a preview label as of December 2026, so both features are generally available. GitHub also supports issue dependencies (blocked by and blocking) for ordering work between issues.

Organizations can additionally define **issue fields** (for example Priority, Effort, Start date and Target date) that work across repositories. The exact limits and defaults are not verified here, so check the issue fields docs before relying on them.

A practical split: issue type answers "what kind of work", labels answer "where and how risky", sub-issues answer "what does done consist of".

## Milestones and assignees

A **milestone** groups issues and pull requests in one repository under a due date and shows a completion percentage. Use one milestone per release (`v2.5`) and close it when the release ships, which pairs well with [GitHub Releases](/docs/git/github/releases). An issue belongs to at most one milestone. You can drag issues to prioritise them inside a milestone, but not when it has more than 500 open issues. Milestones are repository scoped; for planning across repositories use a Project with an [iteration field](#github-projects).

**Assignees** say who is working on it now. Issues and pull requests support up to 10 assignees, but more than one usually means nobody owns it. Assign yourself when you start, unassign when you stop, and use `no:assignee` in search to find work nobody has picked up.

## Linking issues and pull requests

### Closing keywords

Put a keyword followed by an issue reference in the PR description, and merging the PR closes the issue:

- `close`, `closes`, `closed`
- `fix`, `fixes`, `fixed`
- `resolve`, `resolves`, `resolved`

Keywords are case insensitive and may be followed by a colon.

```markdown
Closes #123
Fixes: octo-org/contoso-api#45
Resolves #124, resolves #125
```

Gotchas:

- **Keywords only work when the PR targets the default branch.** A PR into `develop` or `release/2.5` ignores them, which surprises teams on Gitflow. Close those issues manually or with a workflow.
- Each issue needs its own keyword. `Closes #1, #2` closes only `#1`.
- Keywords in a commit message also close the issue when the commit lands on the default branch, but the PR is not shown as linked.
- A PR can link up to 10 issues and an issue up to 10 PRs.
- A link made by a keyword can only be removed by editing the PR description.

### Manual linking in the Development sidebar

Use the **Development** section in the sidebar when you do not want a keyword, for example a PR that only partly addresses an issue. It needs write permission. From the PR sidebar, the issue must be in the same repository as the PR.

The same section has **Create a branch** (public preview), which creates a branch linked to the issue. A PR opened from that branch is linked automatically. The CLI equivalent is [`gh issue develop`](#the-gh-cli-for-issues).

### Cross-repository references

Any of these in an issue, PR or comment becomes a link, and the target issue gets a timeline entry pointing back:

```markdown
#123
GH-123
octo-org/contoso-api#45
https://github.com/octo-org/contoso-api/issues/45
```

Use the `owner/repo#number` form in anything that may be read outside the repository, such as release notes or a sub-issue in another repository.

## GitHub Projects

Projects are planning boards that sit above repositories. One project can hold issues and PRs from many repositories plus draft issues that you convert to real issues later.

- **Layouts**: table (spreadsheet), board (kanban columns grouped by a field) and roadmap (items on a timeline by date or iteration). Each view saves its own filter, grouping, sorting and visible fields.
- **Custom fields**: text, number, date, single select and iteration, next to built-in fields such as assignees, labels, milestone, issue type, linked pull requests and sub-issue progress.
- **Iteration fields**: repeating blocks of time in days or weeks, with breaks, and each iteration can be renamed or have its dates changed. This is the sprint field.
- **Built-in workflows**: two are on by default: when an item is closed, set Status to Done, and when a PR is merged, set Status to Done. Others you can switch on include setting Status to Todo when an item is added, closing the issue when Status changes to Done, auto-archiving items, and auto-adding items from a repository that match a filter.

Start with one table view for triage and one board view per team. Add fields only when someone filters or sorts by them.

## Searching and saved views

The issues page accepts the search syntax directly. `AND` and `OR` work, a space means `AND`, and parentheses can nest up to five levels.

| Query | Finds |
| --- | --- |
| `is:issue is:open label:bug no:assignee` | Open bugs nobody has picked up |
| `is:open involves:@me` | Anything you created, are assigned to, are mentioned in or commented on |
| `is:open assignee:@me sort:updated-asc` | Your work, stalest first |
| `is:issue is:open no:label` | Issues nobody has triaged |
| `is:issue is:open no:milestone label:"priority: p1"` | Urgent work not planned into a release |
| `is:issue is:open linked:pr` | Issues that a PR will close |
| `is:issue is:closed reason:"not planned"` | Rejected requests, worth reading before reopening a debate |
| `is:issue is:open type:Bug (label:"area: api" OR label:"area: web")` | Bugs in two areas |
| `is:pr is:open review-requested:@me` | Pull requests waiting for your review |
| `is:locked archived:false` | Locked conversations in active repositories |

On the issues page `type:` filters by issue type. Use `is:issue` and `is:pr` to choose between issues and pull requests.

For queries you run every day, create a **saved view** on your issues dashboard (the issues icon at the top of any page). You can have up to 25 saved views, each with its own query across all repositories you can see. Add `is:pr` to a view's query to include pull requests.

## The gh CLI for issues

```bash
# Create: from a template, or with type, labels and a parent
gh issue create --template "Bug report"
gh issue create --title "Send reset link email" --type Bug --label "area: api" --parent 120

# List and view
gh issue list --state open --label bug --assignee "@me"
gh issue list --search "is:open no:assignee label:bug sort:created-asc"
gh issue view 123 --comments
gh issue view 123 --web

# Edit
gh issue edit 123 --add-label "priority: p1" --remove-label triage --add-assignee "@me" --milestone "v2.5"

# Close with a reason
gh issue close 123 --reason completed --comment "Fixed in #130"
gh issue close 124 --reason "not planned" --comment "Out of scope for this year."
gh issue close 125 --duplicate-of 98

# Start work: create a branch linked to the issue and check it out
gh issue develop 123 --checkout --name 123-password-reset --base main
gh issue develop 123 --list
```

`gh issue develop` creates the branch on GitHub and links it to the issue, so it appears in the Development sidebar and a PR from it is linked automatically. Add `--worktree path` to check the branch out into a separate worktree instead of switching your current one; see [Git worktrees](/docs/git/worktrees).

## Pinning, locking and transferring

- **Pin** (`gh issue pin 123`): shows the issue above the issue list. Use it for a roadmap, a known outage or "read this before filing". Needs write access.
- **Lock** (`gh issue lock 123 --reason too_heated`): stops new comments from people without the right access and disables reactions. Reasons are `off_topic`, `resolved`, `spam` and `too_heated`, and the reason is public. Archived repositories lock all conversations automatically.
- **Transfer** (`gh issue transfer 123 octo-org/contoso-api`): moves an issue filed in the wrong repository. Both repositories must have the same owner, and you cannot move an issue from a private repository to a public one. Comments and assignees move with it; labels and milestones move only if one with the same name (and for milestones, the same due date) exists in the target. The old URL redirects.

## Closing: completed, not planned or duplicate

Every close has a reason, and choosing the right one keeps search and metrics honest:

| Reason | Use when | CLI |
| --- | --- | --- |
| Completed | The work is done | `gh issue close 123 --reason completed` |
| Not planned | Won't fix, out of scope, stale, cannot reproduce | `gh issue close 123 --reason "not planned"` |
| Duplicate | Another issue already tracks it; you must pick that issue | `gh issue close 123 --duplicate-of 98` |

A comment of `Duplicate of #98` also marks a duplicate, but the "marked as duplicate" timeline event only appears if the commenter has write access.

GitHub is also rolling out **issue statuses** (public preview as of December 2026): Backlog, Todo, In progress and In review for open issues, and Done, Not planned and Duplicate for closed ones. Linking a draft PR moves an issue to In progress, and a PR that is ready for review moves it to In review. Expect the details to change while it is in preview.

## Discussions vs Issues

| Use Issues when | Use Discussions when |
| --- | --- |
| There is a concrete change with acceptance criteria | It is a question, idea, proposal or announcement |
| Someone will be assigned and a PR will close it | The answer is knowledge, not code |
| You want it on a board or in a milestone | You want threaded replies, categories and a marked answer |

If you cannot write acceptance criteria, it is probably a discussion. Maintainers can convert an open-ended issue into a discussion. When a discussion produces concrete work, open an issue and link the discussion. Point the `contact_links` in `config.yml` at Discussions so questions never become issues in the first place.

## Keeping issues secure

- **Never paste secrets, tokens or connection strings.** Issues in public repositories are public, and edit history and notification emails keep the original text. Treat anything pasted as leaked: rotate it first, then clean up.
- **Redact logs**: account IDs, internal hostnames, customer names and email addresses. Use placeholders such as `111122223333` and `contoso.example`.
- **Do not report vulnerabilities in a public issue.** Enable private vulnerability reporting in a public repository so reporters can use **Report a vulnerability** on the Security tab. The report becomes a draft security advisory that only maintainers see. It is separate from `SECURITY.md`, so add a `SECURITY.md` that points to it, plus a contact link in `config.yml` as shown above.
- Private repository issues are visible to everyone with read access, including outside collaborators. Do not treat them as a vault either.

## References

- [Syntax for issue forms](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms)
- [Configuring issue templates for your repository](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository)
- [Managing labels](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/managing-labels)
- [About milestones](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/about-milestones)
- [Assigning issues and pull requests to other GitHub users](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users)
- [Managing issue types in an organization](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types-in-an-organization)
- [Adding sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues)
- [Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue)
- [Creating a branch for an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-a-branch-for-an-issue)
- [Autolinked references and URLs](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/autolinked-references-and-urls)
- [About Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects)
- [Using the built-in automations](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations)
- [About iteration fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields)
- [Filtering and searching issues and pull requests](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/filtering-and-searching-issues-and-pull-requests)
- [Searching issues and pull requests](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests)
- [About issue statuses](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses)
- [Closing an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/closing-an-issue)
- [Marking issues or pull requests as a duplicate](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/marking-issues-or-pull-requests-as-a-duplicate)
- [Pinning an issue to your repository](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/pinning-an-issue-to-your-repository)
- [Locking conversations](https://docs.github.com/en/communities/moderating-comments-and-conversations/locking-conversations)
- [Transferring an issue to another repository](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository)
- [About discussions](https://docs.github.com/en/discussions/collaborating-with-your-community-using-discussions/about-discussions)
- [Privately reporting a security vulnerability](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)
- [GitHub CLI manual: gh issue develop](https://cli.github.com/manual/gh_issue_develop)
- [GitHub CLI manual: gh issue close](https://cli.github.com/manual/gh_issue_close)
- [GitHub CLI manual: gh issue create](https://cli.github.com/manual/gh_issue_create)
- [GitHub CLI manual: gh label create](https://cli.github.com/manual/gh_label_create)
