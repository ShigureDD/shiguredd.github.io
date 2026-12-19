---
sidebar_position: 2
description: Keep Terraform state safe in S3 with native locking, separate environments with one root module each, and refactor or adopt resources with moved, import and removed blocks.
author: ShigureDD
tags:
  - IaC
  - Terraform
  - AWS
keywords:
  - terraform remote state
  - terraform s3 backend use_lockfile
  - terraform environments vs workspaces
  - terraform moved block
  - terraform import block
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Terraform State and Environments

The state file is how Terraform remembers which real resource belongs to which block of code. Lose
it, corrupt it, or let two people write it at once, and Terraform starts creating duplicates or
deleting things it should not. Treat state as production data.

## Remote state in S3

Never keep state on a laptop or in Git. It can contain secrets, and nobody else can use it.

```hcl
terraform {
  backend "s3" {
    bucket       = "my-org-terraform-state"
    key          = "my-service/prod.tfstate"
    region       = "ap-east-1"
    encrypt      = true
    use_lockfile = true # S3-native locking, no DynamoDB table needed
  }
}
```

Settings for the state bucket itself:

- **Versioning on**, so you can roll back a broken state file.
- **Encryption on** (SSE-S3 or SSE-KMS), and **Block Public Access** on.
- **A bucket policy** that only the CI roles and a small admin group can read.
- **Create the bucket once, outside the stacks that use it.** A small bootstrap stack, or the
  console with a note in the README, avoids the chicken-and-egg problem.

:::note
Older setups use a DynamoDB table (`dynamodb_table = "..."`) for locking. Since Terraform 1.11 that
argument is [deprecated](https://developer.hashicorp.com/terraform/language/backend/s3) and will
be removed in a future minor version. With `use_lockfile` (GA in 1.11) the
lock is a small `.tflock` object next to the state in S3. When you migrate, you can enable both for a
while, then remove the DynamoDB setting.
:::

## One state per environment and per component

Split state so one `apply` cannot break everything:

```text
environments/
├── prod/
│   ├── network/    -> key = "prod/network.tfstate"
│   └── app/        -> key = "prod/app.tfstate"
└── dev/
    ├── network/    -> key = "dev/network.tfstate"
    └── app/        -> key = "dev/app.tfstate"
```

- **Smaller blast radius.** A mistake in `app` cannot touch the VPC.
- **Faster plans.** Terraform refreshes fewer resources.
- **Separate permissions.** The prod apply role can be stricter than the dev one.

### Directories vs workspaces

| | Directory per environment | `terraform workspace` |
| --- | --- | --- |
| Differences between envs | Visible in code (`prod/terraform.tfvars`) | Hidden behind `terraform.workspace` conditionals |
| Different backends or accounts | Easy | Hard (same backend for all workspaces) |
| Risk of applying to the wrong env | Low: you `cd` into the folder | Higher: easy to forget which workspace is selected |

I use directories for environments. Workspaces are fine for short-lived copies of the same
environment, such as one stack per feature branch.

### Reading another stack's outputs

Pass values between stacks with data sources or SSM parameters instead of hard-coding IDs:

```hcl
# network stack writes the VPC ID
resource "aws_ssm_parameter" "vpc_id" {
  name  = "/prod/network/vpc_id"
  type  = "String"
  value = aws_vpc.this.id
}

# app stack reads it
data "aws_ssm_parameter" "vpc_id" {
  name = "/prod/network/vpc_id"
}
```

This keeps the stacks loosely coupled. The app stack does not need read access to the network
stack's whole state file, which `terraform_remote_state` would require.

## Refactor without destroying anything

### Rename or move with `moved`

```hcl
# The resource used to be aws_s3_bucket.bucket. After the rename:
moved {
  from = aws_s3_bucket.bucket
  to   = aws_s3_bucket.static_assets
}

# Moving a resource into a module works the same way
moved {
  from = aws_lambda_function.api
  to   = module.lambda_api.aws_lambda_function.this
}
```

The plan shows `has moved to` instead of destroy plus create. Keep `moved` blocks for a while,
because every environment and every teammate's branch needs to apply them.

### Adopt existing resources with `import`

When a resource was created in the console, import it through a reviewed plan instead of running
`terraform import` by hand:

```hcl
import {
  to = aws_s3_bucket.legacy_reports
  id = "my-org-legacy-reports"
}
```

```bash
# Let Terraform write a first draft of the resource block
terraform plan -generate-config-out=generated.tf
```

Clean up `generated.tf` (remove defaults, add variables), move it into the right file, and make
sure the plan says `1 to import, 0 to add, 0 to change, 0 to destroy`.

### Stop managing a resource with `removed`

```hcl
removed {
  from = aws_s3_bucket.old_logs

  lifecycle {
    destroy = false # forget it, but keep the real bucket
  }
}
```

Use this instead of `terraform state rm`. It goes through review like any other change.

## Protect what must not be deleted

```hcl
resource "aws_db_instance" "main" {
  # ...
  deletion_protection = true

  lifecycle {
    prevent_destroy = true
  }
}
```

- `prevent_destroy` makes any plan that would destroy the resource fail.
- The provider's own setting (`deletion_protection`) also blocks deletes made outside Terraform.
- Use `ignore_changes` only for attributes that another system owns, for example a desired count
  managed by autoscaling, and leave a comment saying why.

## Drift

Someone will eventually change something in the console. Find it early:

```bash
# Exit code 2 means the real resources no longer match the code
terraform plan -detailed-exitcode -refresh-only
```

Run it on a schedule in CI and alert on exit code 2. Then either bring the change into code or
apply to put things back.

## References

- [Backend type: s3](https://developer.hashicorp.com/terraform/language/backend/s3)
- [State: workspaces](https://developer.hashicorp.com/terraform/language/state/workspaces)
- [The terraform_remote_state data source](https://developer.hashicorp.com/terraform/language/state/remote-state-data)
- [Refactor modules (moved blocks)](https://developer.hashicorp.com/terraform/language/modules/develop/refactoring)
- [import block reference](https://developer.hashicorp.com/terraform/language/block/import)
- [Generating configuration for imported resources](https://developer.hashicorp.com/terraform/language/import/generating-configuration)
- [removed block reference](https://developer.hashicorp.com/terraform/language/block/removed)
- [lifecycle meta-argument reference](https://developer.hashicorp.com/terraform/language/meta-arguments/lifecycle)
- [terraform plan command reference](https://developer.hashicorp.com/terraform/cli/commands/plan)
