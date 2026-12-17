---
sidebar_position: 1
description: Welcome to ShigureDD's knowledge base, with notes on AI agents, AWS, Terraform, Azure, React, .NET and more from a Full Stack Engineer in Hong Kong.
author: ShigureDD
last_update:
  date: 2026/12/16 GMT+8
  author: ShigureDD
---

# Introduction

Hi, I'm Tom ([ShigureDD](https://github.com/ShigureDD)), a Full Stack Engineer in Hong Kong. I
kept forgetting things I had already worked out, so I started this site as my **personal knowledge
base**. It's where I write down what I learn while building and running real systems, so that
future me (and maybe you) can reuse it.

More about my background is on the [About](/about) page.

## What's in this site?

| Section | What you'll find |
| --- | --- |
| [AI Agents](./artificial-intelligence/ai-agents/spec-driven-development.md) | Spec-driven development with AI coding agents, [MCP](./artificial-intelligence/ai-agents/model-context-protocol.md) and [Agent Skills](./artificial-intelligence/ai-agents/agent-skills.md) |
| [Artificial Intelligence](./artificial-intelligence/natural-language-processing/byte-pair-encoding.md) | NLP fundamentals such as Byte Pair Encoding, and Stable Diffusion prompting |
| [AWS](./cloud/aws/overview.md) | EKS vs ECS, zero-downtime deploys, Lambda + API Gateway in Go, DocumentDB migration, CloudFront + WAF, Terraform CI/CD and k6 load testing |
| [GCP](./cloud/gcp/overview.md) | Google Cloud overview (resource hierarchy, IAM, APAC regions) and GA4 notes (data model, gtag/GTM setup, BigQuery export) |
| [IaC](./iac/overview.md) | Infrastructure as Code with Terraform: project structure, state and environments, testing and CI/CD, and Terraform Agent Skills |
| [Redis](./redis/overview.md) | Redis vs Valkey, data structures, caching patterns, rate limiting and locks, persistence and high availability |
| [Azure](./cloud/azure/choose-an-azure-compute-service.mdx) | App Service, Azure SQL, API Management and Function App cron jobs |
| [React](./react/useState.mdx) | Hooks, error boundaries and shadcn/ui |
| [.NET](./dotNet/cqrs.mdx) | CQRS and data access layer patterns |
| [Programming Languages](./programming-langauge/javascript/live-code-example.md) | JavaScript and C# notes |
| [Finance](./finance/basic.mdx) | Finance basics for engineers building finance systems |

## What's new

- **Redis**: a new section on data structures, caching patterns, rate limiting, locks and
  running Redis reliably.
- **IaC**: a new Infrastructure as Code section with Terraform notes and the Terraform Agent Skills
  I use with AI coding agents.
- **AI Agents**: a new section on how I work with Gemini, Codex and Google Antigravity every day.
- **AWS**: new sections on compute and containers, serverless, databases, networking and edge,
  and DevOps and testing.
- **Skills backup**: every Agent Skill I use is backed up in this repo's
  [`.agent` folder](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent).

## How I write these notes

- **From real work.** Most pages come from problems I solved in production. I generalize the
  details and leave out anything confidential.
- **Practical first.** Code, config and checklists you can copy, plus the gotchas I hit.
- **Kept up to date.** Each page shows when it was last updated.

I hope you find something useful here. Feel free to open an issue on
[GitHub](https://github.com/ShigureDD/shiguredd.github.io) if you spot a mistake.

## References

- [Docusaurus documentation](https://docusaurus.io/docs)
- [AWS documentation](https://docs.aws.amazon.com/)
- [Google Cloud documentation](https://cloud.google.com/docs)
- [Azure documentation](https://learn.microsoft.com/en-us/azure/)
- [Terraform documentation](https://developer.hashicorp.com/terraform/docs)
- [React documentation](https://react.dev/)
- [.NET documentation](https://learn.microsoft.com/en-us/dotnet/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [Agent Skills](https://agentskills.io/)
