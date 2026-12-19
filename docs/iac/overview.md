---
sidebar_position: 1
description: What Infrastructure as Code is, how Terraform, OpenTofu, CloudFormation and AWS CDK compare, and when I pick each one.
author: ShigureDD
tags:
  - IaC
  - Terraform
  - AWS
keywords:
  - infrastructure as code
  - terraform vs cloudformation
  - terraform vs cdk
  - opentofu
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Infrastructure as Code Overview

Infrastructure as Code (IaC) means you describe servers, networks, databases and permissions in
files, keep those files in Git, and let a tool create or change the real resources. Every change
then goes through the same flow as application code: branch, review, test, merge, deploy.

I moved from clicking around cloud consoles to IaC because the console has no history. Nobody
remembers why a security group allows a port, or which setting was changed last Friday. With IaC
the answer is in `git log`.

## Why it is worth it

- **Reviewable.** A pull request shows the infrastructure diff, and `terraform plan` shows what
  will actually change before anything happens.
- **Repeatable.** The same code builds dev, staging and prod, so environments stop drifting apart.
- **Recoverable.** If an environment is lost, you rebuild it from code instead of from memory.
- **Agent-friendly.** AI coding agents are good at reading and writing HCL, and a plan is an easy,
  safe thing for a human to check before applying.

## Tool comparison

| Tool | Language | State | Clouds | I use it when |
| --- | --- | --- | --- | --- |
| **Terraform** | HCL | Your backend (for example S3) | Any (AWS, Azure, GCP, SaaS providers) | Default choice, especially when a project touches more than one provider |
| **OpenTofu** | HCL | Your backend | Any | You want an open-source (MPL) fork that stays compatible with Terraform |
| **CloudFormation** | YAML / JSON | Managed by AWS | AWS only | A team is already standardized on it, or a service only ships CloudFormation templates |
| **AWS CDK** | TypeScript, Python, C#, Go, Java | CloudFormation stacks | AWS only | Developers prefer a real programming language and loops over HCL |

:::tip
Pick one tool per codebase. Mixing Terraform and CloudFormation for the same resources leads to
two sources of truth and resources that fight each other.
:::

## The Terraform workflow

```mermaid
flowchart TD
    W["Write .tf files"] --> I["terraform init"]
    I --> P["terraform plan"]
    P --> R["Review in pull request"]
    R --> A["terraform apply"]
    A --> S[("Remote state")]
    S --> P
```

1. **`init`** downloads providers and modules and connects to the state backend.
2. **`plan`** compares the code with the state and the real resources, and prints the changes.
3. **`apply`** makes those changes and records the result in the state file.

## Notes in this section

- [Terraform project structure](./terraform/terraform-project-structure.md): files, naming,
  `for_each` vs `count` and version pinning.
- [State and environments](./terraform/terraform-state-and-environments.md): remote state, locking,
  per-environment layouts and safe refactoring with `moved` and `import` blocks.
- [Testing and CI/CD](./terraform/terraform-testing-and-ci.md): `fmt`, `validate`, TFLint,
  security scans, `terraform test` and a GitHub Actions pipeline.
- [Terraform Agent Skills](./terraform/terraform-agent-skills.md): the Agent Skills I give AI coding
  agents when they work on Terraform.

Real AWS examples live in the AWS section:
[Lambda + API Gateway with Terraform](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)
and [Terraform + GitHub Actions to EC2](/docs/cloud/aws/devops/terraform-github-actions-ec2).

## References

- [What is Terraform](https://developer.hashicorp.com/terraform/intro)
- [Overview of the core Terraform workflow](https://developer.hashicorp.com/terraform/intro/core-workflow)
- [terraform plan command reference](https://developer.hashicorp.com/terraform/cli/commands/plan)
- [OpenTofu: Getting started](https://opentofu.org/docs/intro/)
- [OpenTofu repository (MPL-2.0 license)](https://github.com/opentofu/opentofu)
- [What is CloudFormation?](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/Welcome.html)
- [What is the AWS CDK?](https://docs.aws.amazon.com/cdk/v2/guide/home.html)
- [Supported programming languages for the AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/languages.html)
