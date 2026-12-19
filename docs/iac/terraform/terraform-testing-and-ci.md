---
sidebar_position: 3
description: Test Terraform in layers, from fmt and validate through TFLint, Checkov and terraform test with mock providers, then plan on pull requests and apply from main with GitHub Actions and OIDC.
author: ShigureDD
tags:
  - IaC
  - Terraform
  - GitHub Actions
keywords:
  - terraform test
  - terraform mock provider
  - tflint
  - checkov
  - terraform github actions pipeline
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Terraform Testing and CI/CD

Infrastructure bugs are expensive. A typo can open a port to the internet or delete a database.
I test Terraform in layers: cheap checks run on every commit, and slower checks run only where
they are worth it.

## The testing pyramid

| Layer | Tools | Cost | Catches |
| --- | --- | --- | --- |
| Format and syntax | `terraform fmt -check`, `terraform validate` | Free, seconds | Typos, wrong argument names, bad references |
| Lint | [TFLint](https://github.com/terraform-linters/tflint) | Free, seconds | Invalid instance types, unused variables, deprecated syntax |
| Security and policy | [Checkov](https://www.checkov.io/), [Trivy](https://trivy.dev/) | Free, seconds | Public buckets, open security groups, missing encryption |
| Unit tests | `terraform test` with mock providers | Free, seconds | Logic in variables, conditionals and naming |
| Integration tests | `terraform test` with `command = apply` in a sandbox account | Real resources, minutes | Things only the cloud API can reject |
| Plan review | `terraform plan` on every pull request | Free | Unexpected destroys and replacements |

## Local checks

Run these before every commit (a pre-commit hook works well):

```bash
terraform fmt -recursive -check
terraform init -backend=false   # no state access needed for validate
terraform validate
tflint --recursive
checkov -d . --quiet
```

A minimal `.tflint.hcl` with the AWS ruleset:

```hcl
plugin "aws" {
  enabled = true
  version = "0.45.0"
  source  = "github.com/terraform-linters/tflint-ruleset-aws"
}

rule "terraform_naming_convention" {
  enabled = true
}
```

Check the ruleset's releases page for the current version, and pin it.

## Unit tests with `terraform test`

Test files end in `.tftest.hcl` and live in a `tests/` folder next to the module. With a mock
provider, nothing is created and no credentials are needed:

```hcl
# modules/static-site/tests/naming.tftest.hcl
mock_provider "aws" {}

variables {
  name        = "docs"
  environment = "dev"
}

run "bucket_name_includes_environment" {
  command = plan

  assert {
    condition     = aws_s3_bucket.this.bucket == "docs-dev-site"
    error_message = "Bucket name should be <name>-<environment>-site."
  }
}

run "rejects_unknown_environment" {
  command = plan

  variables {
    environment = "qa"
  }

  expect_failures = [var.environment]
}
```

```bash
cd modules/static-site
terraform init
terraform test
```

Gotchas I hit:

- **`command = plan` cannot see computed values** such as ARNs and IDs. Assert on inputs and
  names, or use `command = apply` against mocks or a sandbox account.
- **Set-type blocks cannot be indexed with `[0]`.** Many AWS blocks, such as some IAM and S3
  configuration blocks, are sets. Use a `for` expression inside the assertion.
- **Mocks return fake values.** Use `override_resource` or `override_data` when a test needs a
  specific value, for example a realistic ARN.

## The pipeline

```mermaid
flowchart TD
    PR["Pull request"] --> CHECK["fmt, validate, TFLint, Checkov"]
    CHECK --> TEST["terraform test"]
    TEST --> PLAN["plan with read-only role"]
    PLAN --> REVIEW["Human review of the plan"]
    REVIEW --> MERGE["Merge to main"]
    MERGE --> APPLY["apply with deploy role"]
```

```yaml
name: terraform
on:
  pull_request:
    paths: ['infra/**']
  push:
    branches: [main]
    paths: ['infra/**']

permissions:
  id-token: write        # OIDC
  contents: read

concurrency:
  group: terraform-prod  # never run two applies at once
  cancel-in-progress: false

defaults:
  run:
    working-directory: infra/environments/prod

jobs:
  terraform:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6

      - uses: hashicorp/setup-terraform@v4
        with:
          terraform_version: "~1.15.0"  # latest 1.15.x patch

      - uses: aws-actions/configure-aws-credentials@v6
        with:
          # read-only role on PRs, deploy role on main
          role-to-assume: ${{ github.event_name == 'push' && vars.TF_APPLY_ROLE || vars.TF_PLAN_ROLE }}
          aws-region: ap-east-1

      - name: Static checks
        run: |
          terraform fmt -recursive -check ../..
          terraform init -input=false   # needs credentials for the S3 backend
          terraform validate
          pipx run checkov -d ../.. --quiet

      - name: Plan
        run: |
          terraform plan -input=false -out=tfplan
          terraform show -no-color tfplan > plan.txt
          { echo '```text'; cat plan.txt; echo '```'; } >> "$GITHUB_STEP_SUMMARY"

      - name: Apply
        if: github.event_name == 'push'
        run: terraform apply -input=false tfplan
```

How it fits together:

- **OIDC instead of access keys.** The role trust policy is in
  [Terraform + GitHub Actions to EC2](/docs/cloud/aws/devops/terraform-github-actions-ec2).
- **Two roles.** The plan role can only read. The apply role trusts only the `main` branch, so a
  pull request can never change production.
- **Apply the saved plan.** `apply tfplan` does exactly what was reviewed. If the state changed
  in the meantime, Terraform refuses instead of doing something different.
- **The plan goes into the job summary**, so reviewers read it next to the code diff.
- **`concurrency`** makes sure two merges never apply at the same time. State locking is the
  second line of defense.

:::tip
For production, add a GitHub **environment** with required reviewers to the apply job. The
pipeline then pauses after the plan until someone approves.
:::

## Pull request checklist

- [ ] The plan has no unexpected `destroy` or `must be replaced` lines.
- [ ] New resources are tagged and encrypted, and are not public unless that is the point.
- [ ] IAM policies use specific actions and resources, not `*`.
- [ ] No secrets in `.tf` or `.tfvars` files. Read them from Secrets Manager or SSM at runtime.
- [ ] Renames use `moved` blocks (see [State and environments](./terraform-state-and-environments.md)).
- [ ] Provider and module versions are pinned, and `.terraform.lock.hcl` is committed.

## References

- [Tests (configuration language)](https://developer.hashicorp.com/terraform/language/tests)
- [Tests: provider mocking](https://developer.hashicorp.com/terraform/language/tests/mocking)
- [terraform test command reference](https://developer.hashicorp.com/terraform/cli/commands/test)
- [TFLint](https://github.com/terraform-linters/tflint)
- [tflint-ruleset-aws releases](https://github.com/terraform-linters/tflint-ruleset-aws/releases)
- [Checkov](https://www.checkov.io/)
- [Trivy](https://trivy.dev/)
- [hashicorp/setup-terraform](https://github.com/hashicorp/setup-terraform)
- [aws-actions/configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials)
- [Configuring OpenID Connect in Amazon Web Services (GitHub Docs)](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [Control the concurrency of workflows and jobs (GitHub Docs)](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
- [Managing environments for deployment (GitHub Docs)](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
