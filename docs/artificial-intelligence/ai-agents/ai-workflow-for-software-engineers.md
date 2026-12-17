---
sidebar_position: 4
description: An end-to-end AI workflow for working software engineers, from understanding a codebase to code review and incidents, with tool modes, workspace setup, verification, security risks, research evidence and a worked bug-fix example.
author: ShigureDD
tags:
  - AI Agents
  - Software Engineering
  - Developer Productivity
keywords:
  - AI workflow
  - AI coding agent
  - AGENTS.md
  - Google Antigravity
  - Codex
  - Gemini
  - AI code review
  - prompt injection
  - DORA
  - developer productivity
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# AI Workflow for Software Engineers

I use Gemini, Codex and Google Antigravity every day. This page is my end-to-end workflow
across the whole software lifecycle: which mode of AI to reach for, how I set up a repo once,
the daily loop, how I verify, and where the risks are.

For the inner spec, plan, tests, implement loop, see
[Spec-Driven Development with AI Coding Agents](/docs/artificial-intelligence/ai-agents/spec-driven-development).
This page is the wider frame around it.

## What changes and what does not

| Changes | Does not change |
| --- | --- |
| Writing code is cheaper; reading and checking code is now the bottleneck | You own every line you merge, whoever typed it |
| Agents can run commands, tests and browsers on their own | Tests, CI and review are still the gate |
| You spend more time writing context (specs, `AGENTS.md`, prompts) | Clear requirements still decide the outcome |
| You can run several agents in parallel | Your attention is still the scarcest resource |

The research agrees with this framing. The 2025 DORA report calls AI an **amplifier**: it
magnifies an organization's existing strengths and weaknesses
([DORA 2025](#references)). Strong tests and small batches make AI faster; weak ones make it
louder.

## Where AI helps across the SDLC

| Stage | Good AI uses | What you still own |
| --- | --- | --- |
| Understand a codebase | Explain modules, trace a request end to end, draw a dependency map | Checking the explanation against the code |
| Design and spec | Interview you for gaps, list edge cases, compare options | The decision and its trade-offs |
| Implement | Small, well-scoped changes that follow existing patterns | Scope, architecture, naming |
| Test | Turn acceptance criteria into failing tests, add edge cases | Whether the tests check the right thing |
| Debug | Reproduce, bisect, read logs and stack traces, propose hypotheses | Confirming the root cause, not just the symptom |
| Review | First-pass review, security checklist, summaries for reviewers | Approval and merge |
| Docs | Draft READMEs, ADRs, changelogs from the diff | Accuracy and tone |
| Ops and incidents | Summarize logs, draft runbook steps, write the postmortem timeline | Any action on production |

The 2026 Stack Overflow survey shows the same split: the top AI tasks are generating code in a
familiar area (69%), debugging or refactoring (64%) and writing tests (58%), while use drops
sharply for communication and design work ([Stack Overflow 2026](#references)).

## Pick the right mode

| Mode | Best for | Examples (verified December 2026) |
| --- | --- | --- |
| Inline completion | Boilerplate, finishing a line or block you already have in mind | GitHub Copilot inline suggestions |
| Chat | Questions, explanations, one-off snippets | Any chat assistant; Copilot Chat in the IDE |
| Agent in the IDE | Multi-file changes you want to watch and steer | Antigravity IDE, Copilot in VS Code, Claude Code and Codex IDE extensions |
| CLI agent | Terminal-first work, scripting, CI-adjacent tasks | Antigravity CLI (`agy`), Codex CLI, Claude Code, Gemini CLI |
| Background or cloud agent | Well-specified tickets that end in a pull request | Copilot on GitHub.com, Jules, Codex Web |
| Multi-agent manager | Several independent tasks in parallel | Antigravity App |

Notes on the tools, kept to what their own docs say:

- **Google Antigravity** has an App (manage multiple local agents in parallel), a CLI, an IDE
  and an SDK.
- **Gemini CLI** is open source, but since June 18, 2026 free and Google AI Pro / Ultra users
  moved to Antigravity CLI; Gemini CLI is now maintained for enterprise Gemini Code Assist.
- **Codex CLI** runs locally; the cloud agent, Codex Web, lives at chatgpt.com/codex.
- **Jules** runs in a virtual machine, clones your repo and shows a plan you approve before it
  changes code.
- **Copilot on GitHub.com** can research, plan and implement in a cloud development
  environment, run tests and linters, and open a pull request.
- **Claude Code** runs in the terminal, IDEs, a desktop app and the browser.

My rule of thumb: the less I can describe the task up front, the closer to the editor I stay.
Cloud agents get only tickets with clear acceptance criteria.

## Set up the workspace once

### 1. A repo context file

`AGENTS.md` is an open format, "a README for agents", used by over 60k open-source projects
and read by Codex, Jules, Gemini CLI, the Copilot coding agent and many others
([agents.md](#references)).

| File | Read by |
| --- | --- |
| `AGENTS.md` | Codex, Jules, Copilot coding agent, Antigravity, and Claude Code (in place of `CLAUDE.md`) |
| `GEMINI.md` | Gemini CLI (default name, configurable to include `AGENTS.md`), Antigravity |
| `CLAUDE.md` | Claude Code |

I keep one `AGENTS.md` as the source of truth and avoid copying it into tool-specific files.

```markdown
# AGENTS.md

## Setup
- Install: `make install`
- Run tests: `make test` (must pass before every commit)
- Lint and type check: `make lint`

## Conventions
- Python 3.12, type hints required, money is always `Decimal`
- Follow the existing module layout under `src/billing/`

## Boundaries
- Never edit files under `migrations/` without asking
- Never read `.env` or print secrets
- Use the UAT database only
```

### 2. Skills and MCP servers

- **Agent Skills** package repeatable procedures (release, migration, incident triage). See
  [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills).
- **MCP servers** give agents real tools: issue tracker, database, browser, cloud console. See
  [Model Context Protocol](/docs/artificial-intelligence/ai-agents/model-context-protocol).

Rules are for constraints ("always use zod"), skills are for procedures ("how to run
migrations"). Antigravity's docs draw the line the same way ([Antigravity rules](#references)).

### 3. Permissions and sandbox

Decide what the agent may do without asking. In Antigravity, the default **Request Review**
preset runs commands inside a terminal sandbox and asks before anything outside it; **Turbo**
runs everything without restrictions. Your own allow, deny and ask rules always take
precedence ([Antigravity agent settings](#references)).

My defaults: sandboxed commands, no production credentials on the machine, and explicit
approval for anything that pushes, deploys, deletes or touches a database.

### 4. Git worktrees for parallel agents

One worktree per agent keeps parallel changes out of each other's way:

```bash
git worktree add ../app-bug-412 -b fix/bug-412
git worktree list
git worktree remove ../app-bug-412
```

## The daily loop

```mermaid
flowchart LR
    C["Context (ticket, AGENTS.md)"] --> P[Plan]
    P --> S[Small change]
    S --> V["Verify (tests, lint, run it)"]
    V -->|fails| S
    V -->|passes| R[Review the diff]
    R --> M[Commit]
    M --> C
```

1. **Context**: point the agent at the ticket, the spec and the relevant files.
2. **Plan**: ask for a plan before code and review it like a design doc.
3. **Small change**: one concern per step, small enough to review in minutes.
4. **Verify**: real commands, real output (next section).
5. **Review**: read the diff yourself, then get a second opinion.
6. **Commit**: commit often so you can roll back cheaply.

The [SDD page](/docs/artificial-intelligence/ai-agents/spec-driven-development) covers steps 1
to 4 in depth.

## Verification: evidence over claims

An agent saying "done" is a claim. Ask for evidence:

| Check | Ask the agent for |
| --- | --- |
| Tests | The exact command and its output, including the failing run before the fix |
| Type check and lint | Clean output, not "should be fine" |
| CI | A green pipeline on the pushed branch |
| Run the app | A screenshot, an HTTP response, or a log line from the real flow |
| Scope | `git diff --stat` so you can spot unexpected files |

This matches what developers report: in the 2026 Stack Overflow survey, 48% trust AI only when
they can easily verify the output ([Stack Overflow 2026](#references)). Make verification easy
and you can trust more of the work.

## AI in code review

AI reviewers are a good first pass. They are not the approver.

- **Copilot code review** reviews pull request changes, identifies potential issues and suggests
  fixes. By default its reviews do not count toward required approvals; an admin can enable
  Copilot approvals ([GitHub Docs](#references)). I keep a human approval required.
- **Gemini Code Assist on GitHub** summarizes pull requests and writes in-depth reviews; you can
  ask follow-up questions with `/gemini` in PR comments ([Google Developers](#references)).

How I use them: let the AI review land first, fix the cheap findings, then ask a human to review
the design, security boundaries and anything irreversible.

## Security and safety

| Risk | What it looks like | What I do |
| --- | --- | --- |
| Secrets in prompts | Pasting `.env` contents or tokens into a chat | Placeholders and a secret manager; prompts end up in logs |
| Prompt injection (OWASP LLM01:2026) | A README, issue or web page tells the agent to run a command | Treat fetched content as untrusted; keep approvals on |
| Excessive agency (OWASP LLM03:2026, LLM06 in 2025) | The agent has more tools or permissions than the task needs | Least privilege, sandbox, no production credentials |
| Hallucinated packages ("slopsquatting") | The agent adds a dependency that does not exist, or that an attacker registered | Check every new dependency on the registry before installing |
| Licence | Generated code matches public code | Use your tool's public-code filter or references |
| Data retention | Your code is kept or used in ways your company did not approve | Check your plan's data and retention settings before using it on work code |

Background for the table:

- OWASP's **Top 10 for LLM Applications 2026** keeps Prompt Injection at LLM01 and moves
  Excessive Agency to LLM03 (it was LLM06 in the 2025 list). The separate **Top 10 for Agentic
  Applications 2026** adds agent-specific risks such as Agent Goal Hijack (ASI01), Tool Misuse
  and Exploitation (ASI02) and Unexpected Code Execution (ASI05) ([OWASP](#references)).
- A USENIX Security 2025 paper generated 576,000 code samples with 16 LLMs and found an average
  hallucinated-package rate of at least 5.2% for commercial models and 21.7% for open-source
  models, with 205,474 unique hallucinated names ([Spracklen et al.](#references)). The term
  "slopsquatting" for registering those names was coined by PSF Developer-in-Residence Seth
  Larson ([Socket](#references)).
- GitHub says matches to public code typically occur in less than one percent of Copilot inline
  suggestions, and code references show the matching repositories and licences
  ([GitHub Docs](#references)).

## What the evidence says

| Source | Key findings |
| --- | --- |
| **DORA 2025** State of AI-assisted Software Development (nearly 5,000 respondents) | 90% use AI at work; more than 80% believe it increased their productivity; 30% report little or no trust in AI-generated code. AI adoption now has a positive relationship with throughput and product performance, but still a negative relationship with delivery stability. |
| **METR 2025** randomized trial (16 experienced open-source developers, 246 real issues) | With AI allowed, tasks took 19% longer (CI +2% to +39%). Developers expected a 24% speedup and still believed AI had sped them up by 20% afterwards. |
| **METR February 2026** update | METR now marks the 2025 results as out of date. Its new study suffered selection effects (30% to 50% of developers skipped tasks they did not want to do without AI), so METR calls its new data only very weak evidence, while believing developers are likely more sped up in early 2026. |
| **Stack Overflow 2026** survey (30,903 responses) | 73% use coding assistants and agents daily; 48% trust AI when they can easily verify the output; only 6.6% trust it for important work decisions. |

At the time of writing (December 2026), the DORA research archive lists 2025 as the latest
report, so I use the 2025 edition.

My reading: individual speed feels great but is hard to measure, and it can hide downstream
cost. DORA's answer is control systems: strong automated testing, mature version control and
fast feedback loops. That is where I invest first.

## Worked example: fix a rounding bug

**Ticket BUG-412:** "Invoice totals for 0.125 show 0.12. Finance expects 0.13 (round half up)."

**1. Understand.** Ask before touching code:

```text
Read AGENTS.md. Find where invoice totals are rounded. Explain the current
rounding behavior and list every caller. Do not change any files.
```

The agent finds `round(value, 2)` in `src/billing/money.py`. Python rounds `Decimal` values half
to even, so 0.125 becomes 0.12.

**2. Reproduce with a failing test.**

```text
Write a failing test for BUG-412 in tests/test_money.py. Run it and show me
the failure output. Do not fix the code yet.
```

```python
from decimal import Decimal

from billing.money import round_money


def test_round_half_up_for_invoice_totals():
    assert round_money(Decimal("0.125")) == Decimal("0.13")
```

**3. Plan.**

```text
Propose the smallest fix. List other callers of round_money that could change
behavior and the tests you will add for them.
```

**4. Fix.**

```python
from decimal import ROUND_HALF_UP, Decimal


def round_money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
```

**5. Verify.**

```text
Run make test and make lint. Paste the full output and git diff --stat.
```

**6. Review.**

```text
Review this diff as a finance auditor. Which existing totals change after this
fix? Are any stored values recalculated?
```

That last question matters: a rounding change can alter historical invoices. That decision goes
to a human, not the agent.

**7. Commit and open the PR**, with the AI review as a first pass and a human approver.

## Anti-patterns

- Accepting "all tests pass" without seeing the output.
- Giving one agent a vague, multi-day task and reviewing a 3,000-line diff at the end.
- Running agents with production credentials or Turbo mode on a work machine.
- Installing a dependency because the agent suggested it, without checking the registry.
- Letting AI approve and merge pull requests with no human in the loop.
- Copying instructions into five tool-specific files that drift apart.
- Measuring success by lines generated or tokens spent instead of delivered outcomes.

## Checklist

- [ ] `AGENTS.md` with setup, test commands, conventions and boundaries
- [ ] Skills for repeated procedures, MCP servers only for tools you trust
- [ ] Sandbox on, approval required for push, deploy, delete and database writes
- [ ] No secrets or production credentials reachable by the agent
- [ ] One worktree per parallel agent
- [ ] Plan reviewed before code
- [ ] Failing test before the fix
- [ ] Evidence for every "done": test output, lint, CI, a real run
- [ ] New dependencies checked on the registry
- [ ] AI review as first pass, human approval to merge

## References

- [AGENTS.md](https://agents.md/)
- [Gemini CLI: Provide context with GEMINI.md files](https://geminicli.com/docs/cli/gemini-md/)
- [Gemini CLI on GitHub](https://github.com/google-gemini/gemini-cli)
- [Google Antigravity](https://antigravity.google/)
- [Google Antigravity Docs: Rules](https://antigravity.google/docs/rules/)
- [Google Antigravity Docs: Agent settings](https://antigravity.google/docs/agent-settings/)
- [Claude Code overview](https://code.claude.com/docs/en/overview)
- [Claude Code: How Claude remembers your project](https://code.claude.com/docs/en/memory)
- [OpenAI Codex on GitHub](https://github.com/openai/codex)
- [Jules: Getting started](https://jules.google/docs/)
- [GitHub Docs: GitHub Copilot on GitHub.com](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github)
- [GitHub Docs: Agentic code review](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review)
- [GitHub Docs: GitHub Copilot in IDEs (references to matching public code)](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-in-ides)
- [Google Developers: Review GitHub code using Gemini Code Assist](https://developers.google.com/gemini-code-assist/docs/review-github-code)
- [OWASP Top 10 for LLM Applications 2026](https://genai.owasp.org/top-10-for-llm-applications-2026/)
- [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/)
- [OWASP LLM01:2025 Prompt Injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/top-10-for-agentic-applications-2026/)
- [Spracklen et al., We Have a Package for You! (USENIX Security 2025)](https://arxiv.org/abs/2406.10279)
- [Socket: Slopsquatting](https://socket.dev/blog/slopsquatting-how-ai-hallucinations-are-fueling-a-new-class-of-supply-chain-attacks)
- [Stack Overflow Developer Survey 2026](https://survey.stackoverflow.co/2026/)
- [Stack Overflow Developer Survey 2026: AI](https://survey.stackoverflow.co/2026/ai)
- [Google Cloud Blog: Announcing the 2025 DORA Report](https://cloud.google.com/blog/products/ai-machine-learning/announcing-the-2025-dora-report)
- [DORA: State of AI-assisted Software Development 2025](https://dora.dev/research/2025/dora-report/)
- [DORA Research archive](https://dora.dev/research/)
- [METR: Measuring the Impact of Early-2025 AI on Experienced Open-Source Developer Productivity](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/)
- [METR: We are Changing our Developer Productivity Experiment Design (February 2026)](https://metr.org/blog/2026-02-24-uplift-update/)
- [Git: git-worktree documentation](https://git-scm.com/docs/git-worktree)
