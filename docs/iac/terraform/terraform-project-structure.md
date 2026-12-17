---
sidebar_position: 1
description: How I lay out a Terraform project, name resources and variables, choose between for_each and count, and pin Terraform, provider and module versions.
author: ShigureDD
tags:
  - IaC
  - Terraform
keywords:
  - terraform project structure
  - terraform naming conventions
  - for_each vs count
  - terraform version constraints
  - terraform modules
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Terraform Project Structure

A Terraform repo that is easy to read is also easy for reviewers and AI agents to change safely.
These are the conventions I follow. Most of them come from
[terraform-best-practices.com](https://www.terraform-best-practices.com/) and the
`terraform-skill` Agent Skill (see [Terraform Agent Skills](./terraform-agent-skills.md)).

## Folder layout

Keep **reusable modules** separate from **environments** that use them:

```text
infra/
├── modules/                # reusable building blocks
│   ├── network/
│   ├── lambda-api/
│   └── static-site/
├── environments/           # one root module per environment
│   ├── dev/
│   ├── staging/
│   └── prod/
└── examples/               # minimal usage examples, also used as test fixtures
```

Each module uses the same small set of files:

| File | Contents |
| --- | --- |
| `main.tf` | Resources |
| `variables.tf` | Inputs, each with a `description` and a `type` |
| `outputs.tf` | Outputs, each with a `description` |
| `versions.tf` | `required_version` and `required_providers` |
| `data.tf` | Data sources (optional) |
| `README.md` | What the module does and a usage example |

## Module levels

| Level | Example | Scope |
| --- | --- | --- |
| Resource module | Security group and its rules | One logical group of resources |
| Infrastructure module | Network + compute for one service | Several resource modules |
| Composition | A full environment | Several infrastructure modules, maybe several accounts or regions |

Start small. A module that does one thing is easier to test and to reuse than a "platform" module
with 40 variables.

## Naming

```hcl
# Good: "this" when the module creates exactly one of that type
resource "aws_vpc" "this" {}

# Good: descriptive names when there are several
resource "aws_s3_bucket" "application_logs" {}
resource "aws_s3_bucket" "static_assets" {}

# Avoid: names that say nothing
resource "aws_s3_bucket" "bucket" {}
```

- Use `snake_case` for resources, variables and outputs.
- Give variables context: `vpc_cidr_block`, not `cidr`.
- Don't repeat the type in the name: `aws_iam_role.lambda`, not `aws_iam_role.lambda_role`.

## Block ordering

Inside a resource, keep a fixed order so diffs stay small:

1. `count` or `for_each`, then a blank line
2. Normal arguments
3. `tags`
4. `depends_on`
5. `lifecycle`

```hcl
resource "aws_nat_gateway" "this" {
  count = var.create_nat_gateway ? 1 : 0

  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.public["a"].id

  tags = {
    Name = "${var.name}-nat"
  }

  depends_on = [aws_internet_gateway.this]

  lifecycle {
    create_before_destroy = true
  }
}
```

Variables follow `description`, `type`, `default`, `validation`, then `nullable`:

```hcl
variable "environment" {
  description = "Environment name, used in resource names and tags."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be dev, staging or prod."
  }

  nullable = false
}
```

## `for_each` vs `count`

| Situation | Use |
| --- | --- |
| Create a resource or not | `count = var.enabled ? 1 : 0` |
| Several resources that can be added or removed | `for_each` over a set or map |
| You need to refer to an item by name | `for_each` over a map |

`count` addresses resources by index. Remove the middle item of a list and every later resource
shifts index, so Terraform destroys and recreates them. `for_each` uses stable keys:

```hcl
variable "subnets" {
  description = "Private subnets keyed by AZ suffix."
  type = map(object({
    cidr = string
    az   = string
  }))
}

resource "aws_subnet" "private" {
  for_each = var.subnets

  vpc_id            = aws_vpc.this.id
  cidr_block        = each.value.cidr
  availability_zone = each.value.az

  tags = {
    Name = "${var.name}-private-${each.key}"
  }
}
```

## Tag everything once

Set tags on the provider instead of on every resource:

```hcl
provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = var.project
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}
```

`ManagedBy = terraform` is a cheap way to tell people "don't change this in the console".

## Pin versions

```hcl
terraform {
  required_version = "~> 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}
```

| Component | Constraint | Why |
| --- | --- | --- |
| Terraform CLI | `~> 1.10` | Allow minor upgrades, block 2.0 |
| Providers | `~> 6.0` | Allow minor and patch releases, block the next major |
| Modules in prod | Exact, for example `version = "6.0.1"` | No surprises in production |

Commit `.terraform.lock.hcl`. It records the exact provider versions and checksums, so CI and
every laptop use the same binaries. Upgrade on purpose with `terraform init -upgrade`, then read
the plan.

## Useful newer features

| Feature | Since | What it gives you |
| --- | --- | --- |
| `moved` block | 1.1 | Rename or move resources without destroying them |
| `optional()` with defaults | 1.3 | Optional attributes in object variables |
| `import` block | 1.5 | Bring existing resources under Terraform through a reviewed plan |
| `terraform test` | 1.6 | Built-in test framework |
| Mock providers, `removed` block | 1.7 | Unit tests without real cloud calls; stop managing a resource without deleting it |
| Cross-variable validation | 1.9 | A validation rule can check other variables |
| Ephemeral values, S3 native locking (experimental) | 1.10 | Secrets that never reach state; state locking without DynamoDB |
| Write-only arguments, S3 native locking GA | 1.11 | Pass secrets to resources without storing them in state; DynamoDB locking is deprecated |
| `list` blocks with `terraform query`, `action` blocks | 1.14 | Find existing resources and generate import config in bulk; run provider actions (for example a Lambda invoke) from config |
| `const` variables, `deprecated` on variables and outputs | 1.15 | Variables in module `source` and `version`; warn module users before removing an input or output |

The refactoring blocks are covered in [State and environments](./terraform-state-and-environments.md).

## References

- [Terraform style guide](https://developer.hashicorp.com/terraform/language/style)
- [Version constraints](https://developer.hashicorp.com/terraform/language/expressions/version-constraints)
- [Dependency lock file](https://developer.hashicorp.com/terraform/language/files/dependency-lock)
- [for_each meta-argument reference](https://developer.hashicorp.com/terraform/language/meta-arguments/for_each)
- [count meta-argument reference](https://developer.hashicorp.com/terraform/language/meta-arguments/count)
- [AWS provider documentation (including default_tags)](https://registry.terraform.io/providers/hashicorp/aws/latest/docs)
- [Terraform releases](https://github.com/hashicorp/terraform/releases)
- [Terraform 1.11 changelog](https://github.com/hashicorp/terraform/blob/v1.11/CHANGELOG.md)
- [Terraform 1.14 changelog](https://github.com/hashicorp/terraform/blob/v1.14/CHANGELOG.md)
- [Terraform 1.15 changelog](https://github.com/hashicorp/terraform/blob/v1.15/CHANGELOG.md)
- [Terraform Best Practices](https://www.terraform-best-practices.com/)
