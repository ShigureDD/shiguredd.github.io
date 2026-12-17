---
sidebar_position: 1
description: 使用 OIDC（免 Access Key）從 GitHub Actions 部署至 AWS、以 S3 儲存 Terraform 遠端 State，並透過 SSM Run Command 取代 SSH 部署至 EC2。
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

# Terraform + GitHub Actions 部署至 EC2

我曾使用這套管線將舊有的排程 .NET 工作從手動管理的伺服器遷出。透過 ILSpy 與 AI 代理逆向分析並重建這些工作，再用 Terraform 與 GitHub Actions 部署至 EC2。現在每次變更都有審查、可重現且有完整紀錄。以下為簡化後的通用範例。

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

## 1. 使用 OIDC 驗證，而非 Access Key

建立信任 GitHub OIDC 提供者的 IAM Role（[IAM 已不再需要為其設定憑證 Thumbprint](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)），並限制只允許特定儲存庫與分支存取：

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

## 2. Terraform 遠端 State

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

## 3. 工作流程（Workflow）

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

Linux 實例請改用 `AWS-RunShellScript`。

## 為何選擇 SSM 而非 SSH

- 無需開放入站 22 埠，也無需輪換 SSH 金鑰。實例只需安裝 SSM Agent 並掛載包含 `AmazonSSMManagedInstanceCore` 的 Instance Profile。
- 每條指令都會記錄於 CloudTrail（亦可選擇將輸出存至 S3 或 CloudWatch）。
- 真正需要除錯時，Session Manager 仍可提供互動式 Shell。

## 實務建議

- **在 Pull Request 上執行 `terraform plan`** 並將輸出張貼為留言，讓審查者可同時對照程式碼與基礎設施差異。
- **分離權限角色**：PR 使用唯讀的 Plan 角色，僅限 `main` 分支可使用 Apply 角色。
- **固定 Provider 與 Action 版本**，確保建置結果可重現。仍使用 Node.js 20 的舊版 Action 需要升級：GitHub 已於 2026 年從託管 Runner 移除 Node.js 20。
- **記錄逆向分析出的系統行為。** 當原始碼遺失時，反編譯邏輯加上自動化測試就是新的系統規格。

## 參考資料

- [在 Amazon Web Services 設定 OpenID Connect（GitHub Docs）](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [aws-actions/configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials)
- [在 IAM 建立 OpenID Connect（OIDC）身分提供者](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)
- [Terraform S3 Backend（以 use_lockfile 鎖定 State）](https://developer.hashicorp.com/terraform/language/backend/s3)
- [AWS Systems Manager Run Command](https://docs.aws.amazon.com/systems-manager/latest/userguide/run-command.html)
