---
sidebar_position: 3
description: How Agent Skills work (SKILL.md, progressive disclosure, scripts and references), how to write a good skill, and how I back up my installed skills.
author: ShigureDD
tags:
  - AI Agents
  - Agent Skills
keywords:
  - Agent Skills
  - SKILL.md
  - progressive disclosure
  - Google Antigravity
  - skills backup
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Agent Skills

An **Agent Skill** is a folder of instructions, scripts and references that teaches an AI agent a
specific workflow, like a runbook it can pull out when needed. Skills follow the open
Agent Skills standard ([agentskills.io](https://agentskills.io/specification)) and work with Google
Antigravity, Gemini, Codex, Claude and other agents that support the format.

## Anatomy of a skill

```text
skills/<skill-name>/
├── SKILL.md       # required: frontmatter + instructions
├── scripts/       # optional: helper scripts the agent can run
├── references/    # optional: detailed docs, loaded only when needed
└── assets/        # optional: templates, sample files
```

```markdown
---
name: k6-load-test
description: >-
  Use this skill when the user asks to load test or stress test an HTTP service with k6,
  or to analyze k6 results.
---

# k6 Load Test

1. Confirm the target environment is NOT production.
2. Generate a script from [the template](./assets/template.js) using an arrival-rate executor.
3. Run `k6 run --summary-export=summary.json script.js`.
4. Check: error rate under 1% and p95 under the agreed threshold. Report both.
```

Only `name` and `description` are required. Per the spec, `name` uses lowercase letters, numbers
and hyphens (max 64 characters) and must match the folder name; `description` is max 1024
characters.

## Progressive disclosure

Skills are cheap to have installed:

1. At startup, the agent only sees each skill's **name and description**.
2. When a request matches a description, the agent reads the full `SKILL.md`.
3. It opens `references/` or runs `scripts/` only when a step needs them.

This is why the **description is the most important line**. It must say **what** the skill does
and **when** to use it.

## Where skills live

| Scope | Location (Antigravity) |
| --- | --- |
| User (all projects) | `~/.gemini/config/skills/<skill-name>/SKILL.md` or `~/.agents/skills/<skill-name>/SKILL.md` |
| Workspace (one repo) | `<repo>/.agents/skills/<skill-name>/SKILL.md` |
| Plugin | Bundled inside an installed plugin |

Workspace skills are a great way to share team-specific procedures, such as how to deploy, how to
run the test environment, or the house style for APIs, through the repo itself.

## Writing good skills

- **Be specific.** Write down your team's procedure, not general coding advice the model
  already knows.
- **Include verification.** Every step should say how to check that it worked.
- **Wrap complex commands in scripts.** A tested script is more reliable than a
  10-step prose instruction.
- **Keep `SKILL.md` short.** Put long manuals in `references/`.
- **Audit third-party skills before installing.** A skill can tell the agent to run commands.
  Read it like you would read a shell script from the internet.

## My skills backup

I keep a backup of every skill I have installed in this blog's repository:
[`.agent/` on GitHub](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent).

- `skills-backup/`: one folder per skill, copied from `~/.agents/skills`
- `skill-lock.json`: upstream source repository and hash for each skill
- `README.md`: restore and refresh commands

The folder is named `skills-backup` on purpose. A workspace `.agent/skills/` folder would be
auto-discovered and load every skill twice when the repo is open in Antigravity.

## References

- [Agent Skills specification](https://agentskills.io/specification)
- [Google Antigravity documentation: Skills](https://antigravity.google/docs/skills/)
