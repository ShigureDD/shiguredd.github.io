---
sidebar_position: 4
description: The Terraform Agent Skills I install for AI coding agents, what each one is for, and how I combine them with plan review so agents can change infrastructure safely.
author: ShigureDD
tags:
  - IaC
  - Terraform
  - AI Agents
keywords:
  - terraform agent skills
  - terraform-skill
  - terraform-specialist
  - ai agents infrastructure as code
  - antigravity skills
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Terraform Agent Skills

AI coding agents already know HCL syntax. What they get wrong are the team-level decisions: module
boundaries, `for_each` vs `count`, state layout, version pinning and testing. An
[Agent Skill](../../artificial-intelligence/ai-agents/agent-skills.md) gives the agent those rules
up front, so its first draft looks like code a senior reviewer would accept.

These are the Terraform skills I have installed. All of them are backed up in this repo's
[`.agent/skills-backup`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup)
folder.

## The skills

| Skill | What it covers | I reach for it when |
| --- | --- | --- |
| [`terraform-skill`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-skill) | Best practices from [terraform-best-practices.com](https://www.terraform-best-practices.com/): module hierarchy, naming, block ordering, `for_each` vs `count`, testing strategy, CI/CD, security scans, version pinning. Works for Terraform and OpenTofu. | Default for any Terraform change |
| [`terraform-specialist`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-specialist) | Advanced work: state backends and migrations, multi-environment design, policy as code, drift and rollback planning. | Designing a new environment or untangling state |
| [`terraform-aws-modules`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-aws-modules) | Reusable AWS modules with a standard file layout, `default_tags`, pinned versions, remote state. | Writing or reviewing an AWS module |
| [`terraform-module-library`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-module-library) | Module patterns for AWS, Azure and GCP (VPC, EKS, RDS, S3 and their equivalents). | Starting a module from a known-good shape |
| [`terraform-infrastructure`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-infrastructure) | A step-by-step workflow (setup, provisioning, modules, state, environments) that calls the skills above in order. | Bigger tasks where I want the agent to follow phases |

Related IaC skills in the same backup, for projects that are not on Terraform:
`aws-cloudformation`, `cloudformation-best-practices`, `aws-cdk`, `aws-cdk-development` and
`cdk-patterns`.

## How I use them

```mermaid
flowchart TD
    ASK["Task: add a queue to the app stack"] --> SKILL["Agent loads terraform-skill"]
    SKILL --> CODE["Agent writes HCL + tests"]
    CODE --> LOCAL["fmt, validate, TFLint, terraform test"]
    LOCAL --> PR["Pull request"]
    PR --> PLAN["CI posts terraform plan"]
    PLAN --> ME["I review the plan"]
    ME --> APPLY["Merge, CI applies"]
```

1. **Name the skill in the prompt** when it matters, for example
   `Use terraform-skill to add an SQS queue and DLQ to infra/modules/app`. Agents also pick skills
   automatically from the description, but naming one removes the guesswork.
2. **Ask for tests with the code.** "Add a `.tftest.hcl` with a mock provider" gets a
   `terraform test` file that checks names and conditionals.
3. **Make the agent run the local checks** (`fmt`, `validate`, TFLint, `terraform test`) and fix
   what they report before opening the pull request.
4. **I review the plan, not only the code.** The plan is the source of truth for what will happen.
   The [CI pipeline](./terraform-testing-and-ci.md) puts it in the job summary.

## Guardrails for agents

- **Agents never run `terraform apply` against shared environments.** They can plan locally with
  read-only credentials. Apply only happens in CI after a merge.
- **No state surgery by agents.** `terraform state rm`, `state mv` and `force-unlock` are done by a
  human. Agents propose `moved`, `import` or `removed` blocks instead, which go through review (see
  [State and environments](./terraform-state-and-environments.md)).
- **Watch for replacements.** Ask the agent to list every `must be replaced` line in the plan and
  explain why. A renamed resource without a `moved` block is the most common mistake.
- **Keep secrets out of prompts and code.** Agents read secrets from Secrets Manager or SSM by
  name, never by value.

## Installing a skill

Skills are folders with a `SKILL.md`. For Antigravity and other agents that read
`~/.agents/skills`, copy the folder in, or use the skills CLI:

```bash
# from a public repo, for example the terraform-skill source
npx skills add antonbabenko/terraform-skill
```

HashiCorp also publishes official Terraform and Packer skills (style guide, module generation,
tests, Stacks and more) in [`hashicorp/agent-skills`](https://github.com/hashicorp/agent-skills),
installable with `npx skills add hashicorp/agent-skills`.

Read a skill before installing it. It is a set of instructions your agent will follow, so treat it
like code from the internet.

## References

- [Agent Skills specification](https://agentskills.io/specification)
- [antonbabenko/terraform-skill](https://github.com/antonbabenko/terraform-skill)
- [hashicorp/agent-skills](https://github.com/hashicorp/agent-skills)
- [vercel-labs/skills (skills CLI)](https://github.com/vercel-labs/skills)
- [Terraform Best Practices](https://www.terraform-best-practices.com/)
