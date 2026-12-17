---
sidebar_position: 1
description: Deploy to AWS from GitHub Actions with OIDC (no access keys), Terraform remote state in S3, and EC2 deployments through SSM Run Command instead of SSH.
author: ShigureDD
tags:
  - AWS
  - Terraform
  - GitHub Actions
  - EC2
keywords:
  - GitHub OIDC
  - configure-aws-credentials
  - Terraform S3 backend
  - SSM send-command
  - legacy .NET jobs
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Terraform + GitHub Actions to EC2

I used this pipeline to move legacy scheduled .NET jobs off a hand-managed server. I
reverse-engineered the jobs (ILSpy + AI agents), rebuilt them, and deployed them to EC2 with
Terraform and GitHub Actions. Now every change is reviewed, repeatable and logged. The examples
below are simplified, generic versions of that pipeline.

```mermaid
flowchart LR
    PR[Pull request] --> PLAN[terraform plan<br/>posted as PR comment]
    PLAN --> MERGE[Merge to main]
    MERGE --> APPLY[terraform apply]
    MERGE --> BUILD[Build artifact]
    BUILD --> S3[(S3 artifact bucket)]
    S3 --> SSM[SSM Run Command]
    SSM --> EC2[EC2 instance]
```

## 1. Authenticate with OIDC, not access keys

Create an IAM role that trusts GitHub's OIDC provider ([IAM no longer needs a certificate thumbprint](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html) for it), and restrict it to your repo and branch:

```json
{
  "Effect": "Allow",
  "Principal": { "Federated": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
    "StringLike": { "token.actions.githubusercontent.com:sub": "repo:my-org/my-jobs:ref:refs/heads/main" }
  }
}
```

## 2. Terraform remote state

```hcl
terraform {
  backend "s3" {
    bucket       = "my-org-terraform-state"
    key          = "jobs/prod.tfstate"
    region       = "ap-east-1"
    encrypt      = true
    use_lockfile = true # S3-native state locking (GA in Terraform 1.11; experimental in 1.10), no DynamoDB table needed
  }
}
```

## 3. The workflow

```yaml
name: deploy-jobs
on:
  push:
    branches: [main]

permissions:
  id-token: write   # required for OIDC
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6

      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::111122223333:role/gha-deploy-jobs
          aws-region: ap-east-1

      - uses: hashicorp/setup-terraform@v4

      - name: Terraform apply
        working-directory: infra
        run: |
          terraform init -input=false
          terraform apply -input=false -auto-approve

      - name: Build and upload artifact
        run: |
          dotnet publish src/Jobs -c Release -o out
          cd out && zip -r ../jobs-${{ github.sha }}.zip . && cd ..
          aws s3 cp jobs-${{ github.sha }}.zip s3://my-org-artifacts/jobs/

      - name: Deploy via SSM
        run: |
          aws ssm send-command \
            --document-name "AWS-RunPowerShellScript" \
            --targets "Key=tag:Role,Values=jobs" \
            --parameters 'commands=["Read-S3Object -BucketName my-org-artifacts -Key jobs/jobs-${{ github.sha }}.zip -File C:\\deploy\\jobs.zip","Expand-Archive C:\\deploy\\jobs.zip -DestinationPath C:\\jobs -Force"]'
```

Use `AWS-RunShellScript` for Linux instances.

## Why SSM instead of SSH

- No inbound port 22 and no SSH keys to rotate. The instance only needs the SSM agent and an
  instance profile with `AmazonSSMManagedInstanceCore`.
- Every command is logged in CloudTrail (and optionally its output in S3 or CloudWatch).
- Session Manager gives you a shell for debugging when you really need one.

## Tips

- **Run `terraform plan` on pull requests** and post the output as a comment. Reviewers see the
  infrastructure diff next to the code diff.
- **Separate roles**: a read-only plan role for PRs and an apply role limited to `main`.
- **Pin versions** of providers and actions so builds are reproducible. Older action majors that
  ran on Node.js 20 need upgrading: GitHub removed Node.js 20 from hosted runners in 2026.
- **Document the reverse-engineered behavior.** When the original source is lost, the
  decompiled logic plus tests become the new specification.

## References

- [Configuring OpenID Connect in Amazon Web Services (GitHub Docs)](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [aws-actions/configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials)
- [Create an OpenID Connect (OIDC) identity provider in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)
- [Terraform S3 backend (state locking with use_lockfile)](https://developer.hashicorp.com/terraform/language/backend/s3)
- [AWS Systems Manager Run Command](https://docs.aws.amazon.com/systems-manager/latest/userguide/run-command.html)
