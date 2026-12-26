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
  date: 2026/12/26 GMT+8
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

### Console steps {#console-github-oidc-role}

IAM is global, so the Region selector does not matter here.

1. Open the [IAM console](https://console.aws.amazon.com/iam/).
2. In the navigation pane, choose **Identity providers**, and then choose **Add provider**. If a
   provider for `token.actions.githubusercontent.com` already exists, skip to step 5. Each OIDC
   provider URL can exist only once per account.
3. For **Configure provider**, choose **OpenID Connect**. For **Provider URL**, enter
   `https://token.actions.githubusercontent.com`. For **Audience**, enter `sts.amazonaws.com`.
4. Choose **Add provider**.
5. In the navigation pane, choose **Roles**, and then choose **Create role**.
6. Choose **Web identity** as the trusted entity type and choose **Next**.
7. For **Identity provider**, choose `token.actions.githubusercontent.com`. For **Audience**,
   choose `sts.amazonaws.com`. For **GitHub organization**, enter `my-org`. For
   **GitHub repository**, enter `my-jobs`. For **GitHub branch**, enter `main`. Choose **Next**.
8. Select the permissions policies the deploy job needs, such as access to the Terraform state
   bucket, `s3:PutObject` on `my-org-artifacts` and `ssm:SendCommand`. A new role has no
   permissions by default. Choose **Next**.
9. For **Role name**, enter `gha-deploy-jobs`, and then choose **Create role**.
10. Open the `gha-deploy-jobs` role and choose the **Trust relationships** tab. Check that the
    policy limits `token.actions.githubusercontent.com:aud` to `sts.amazonaws.com` and
    `token.actions.githubusercontent.com:sub` to `repo:my-org/my-jobs:ref:refs/heads/main`. If it
    does not, choose **Edit trust policy**, paste the statement above, and choose
    **Update policy**.

If you later manage this provider and role with Terraform, import them first. Otherwise Terraform
tries to create a second provider for the same URL, and IAM rejects it.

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

### Console steps {#console-state-bucket}

The console cannot manage Terraform state. Terraform writes `jobs/prod.tfstate` and the lock file
`jobs/prod.tfstate.tflock` itself, so do not edit or delete them by hand. The console is still a
simple way to create the backend bucket once, before the first `terraform init`.

1. Open the [Amazon S3 console](https://console.aws.amazon.com/s3/).
2. In the navigation bar, choose the displayed Region name, and then choose
   **Asia Pacific (Hong Kong)** (`ap-east-1`) to match `region` in the backend block.
3. In the left navigation pane, choose **General purpose buckets**, and then choose
   **Create bucket**.
4. For **Bucket name**, enter `my-org-terraform-state`. Bucket names must be unique within the
   AWS partition, so use your own name and put the same name in the backend block.
5. Under **Object Ownership**, keep **ACLs disabled** with **Bucket owner enforced**.
6. Under **Block Public Access settings for this bucket**, keep all four settings turned on.
7. For **Bucket Versioning**, choose **Enable**. HashiCorp recommends versioning so you can
   recover state after an accidental delete.
8. For **Encryption type**, keep
   **Server-side encryption with Amazon S3 managed keys (SSE-S3)**.
9. Choose **Create bucket**.
10. Open the bucket, choose the **Properties** tab, and check that **Bucket Versioning** shows
    Enabled.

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

### Console steps {#console-run-command}

The GitHub Actions workflow and `terraform apply` have no console equivalent. The SSM deploy step
does, which helps when you need to redeploy a build by hand.

1. Open the [AWS Systems Manager console](https://console.aws.amazon.com/systems-manager/).
2. In the navigation bar, choose the Region **Asia Pacific (Hong Kong)** (`ap-east-1`).
3. In the navigation pane, choose **Run Command**, and then choose **Run command**.
4. In the **Command document** list, choose `AWS-RunPowerShellScript`. Choose
   `AWS-RunShellScript` for Linux instances.
5. In the **Command parameters** section, enter the two commands below. Replace `COMMIT_SHA`
   with the commit of the build you want, and check that the zip exists in `my-org-artifacts`
   first.

   ```powershell
   Read-S3Object -BucketName my-org-artifacts -Key jobs/jobs-COMMIT_SHA.zip -File C:\deploy\jobs.zip
   Expand-Archive C:\deploy\jobs.zip -DestinationPath C:\jobs -Force
   ```

6. In the **Targets** section, choose to target by tags, and enter the tag key `Role` and the
   value `jobs` (tag field labels not verified against the current console).
7. Under **Rate control**, for **Error threshold**, enter `0` so Run Command stops sending the
   command after the first failure.
8. (Optional) Under **Output options**, select **Write command output to an S3 bucket** and
   enter a bucket and prefix to keep the full output.
9. Choose **Run**.
10. On the **Commands** tab of Run Command, choose the Refresh icon until the status is
    **Success**.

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
- [Create a role for OpenID Connect federation (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html)
- [Update a role trust policy](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_update-role-trust-policy.html)
- [Creating a general purpose bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html)
- [Enabling versioning on buckets](https://docs.aws.amazon.com/AmazonS3/latest/userguide/manage-versioning-examples.html)
- [Running commands from the console](https://docs.aws.amazon.com/systems-manager/latest/userguide/running-commands-console.html)
- [Understanding command statuses](https://docs.aws.amazon.com/systems-manager/latest/userguide/monitor-commands.html)
