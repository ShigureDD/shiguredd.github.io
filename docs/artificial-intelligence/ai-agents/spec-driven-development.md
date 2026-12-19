---
sidebar_position: 1
description: My daily workflow for spec-driven development with AI coding agents (Gemini, Codex, Google Antigravity), covering spec, plan, tests, implementation and verification, with prompts and guardrails.
author: ShigureDD
tags:
  - AI Agents
  - Spec-Driven Development
  - Prompt Engineering
keywords:
  - AI coding agent
  - spec-driven development
  - Google Antigravity
  - Gemini
  - Codex
  - prompt engineering
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Spec-Driven Development with AI Coding Agents

I use AI coding agents (Gemini, Codex and Google Antigravity) every day. The biggest lesson:
**agents are only as good as the spec you give them and the tests that check their work.**
With this workflow I delivered a production membership system, with a security review and
**138 automated tests**, in **5 working days**.

## The loop

```mermaid
flowchart LR
    S[1. Spec] --> P[2. Plan]
    P --> T[3. Tests first]
    T --> I[4. Implement]
    I --> V[5. Verify]
    V -->|fails| I
    V -->|passes| R[6. Human review]
    R -->|changes| S
```

### 1. Write the spec (you, not the agent)

A short markdown file in the repo that the agent can read again at any time:

```markdown
# Feature: Points redemption

## Goal
Members redeem points for a voucher at checkout.

## Rules
- A redemption must never take the balance below 0.
- Each redemption is idempotent per request ID.
- Expired points (> 24 months) are not redeemable.

## Out of scope
- Partial refunds of redeemed points.

## Acceptance criteria
- [ ] POST /redemptions returns 201 and the new balance
- [ ] A duplicate request ID returns the original result (no double spend)
- [ ] Concurrent redemptions cannot overdraw the balance
```

**Rules, out-of-scope items and acceptance criteria** do most of the work. They stop the agent
from guessing.

### 2. Ask for a plan before code

> Read `specs/points-redemption.md`. Propose an implementation plan: files to change, data model,
> edge cases and the tests you'll write. **Don't write code yet.**

Review the plan the way you'd review a design doc. Fixing a wrong plan is cheap; fixing wrong
code is not.

### 3. Tests first

Have the agent turn each acceptance criterion into a failing test. The tests become the
contract the agent can check on its own, and the regression suite after you merge.

### 4. Implement in small steps

- One concern per step (schema, then service, then API, then UI).
- Ask the agent to run the tests after each step and show you the output.
- Keep each change small enough that you can review it in a few minutes.

### 5. Verify with real tools

This is where **MCP servers** and **Agent Skills** help: the agent can query the dev database,
call the API, read logs or open a browser to check its own work. See
[Model Context Protocol](./model-context-protocol.md) and [Agent Skills](./agent-skills.md).

### 6. Human review is still the gate

I read every diff. I look hardest at security boundaries (auth, payments, environment isolation),
concurrency and anything irreversible (migrations, deletes).

## Guardrails that pay off

| Guardrail | Why |
| --- | --- |
| Fail closed on configuration | A missing env var should stop the app, not point UAT at production |
| Separate UAT and production credentials | Agents run commands, so keep production out of reach |
| Ask for evidence, not claims | "Show me the test output" beats "it should work now" |
| Keep secrets out of prompts | Use secret managers and placeholders; prompts end up in logs |
| Commit often | Easy to roll back when the agent goes off track |

## Prompt patterns I reuse

- **Interview me first:** "Before planning, ask me up to 5 questions about anything ambiguous in
  the spec."
- **Adversarial review:** "Review this diff as a hostile security reviewer. List concrete
  exploits, not style issues."
- **Explain the legacy code:** "Here is decompiled code from a legacy job. Describe its behavior
  as a spec with inputs, outputs and side effects, then list anything that looks like a bug."
- **Parallel work:** split independent tasks (e.g. backend API vs admin UI) across subagents,
  then integrate and run the full test suite.

## References

- [GitHub Spec Kit: open-source toolkit for spec-driven development](https://github.com/github/spec-kit)
- [GitHub Blog: Spec-driven development with AI: Get started with a new open source toolkit](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/)
