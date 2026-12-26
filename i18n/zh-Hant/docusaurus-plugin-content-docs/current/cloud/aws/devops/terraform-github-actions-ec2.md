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
  date: 2026/12/26 GMT+8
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

### 主控台步驟 {#console-github-oidc-role}

IAM 是全域服務，因此這裡無需理會 Region 選擇器。

1. 開啟 [IAM 主控台](https://console.aws.amazon.com/iam/)。
2. 在導覽窗格選擇 **Identity providers**（身分提供者），再選擇 **Add provider**。如果 `token.actions.githubusercontent.com` 的提供者已存在，請直接跳至步驟 5。每個 OIDC 提供者 URL 在同一帳戶中只能存在一次。
3. 在 **Configure provider** 選擇 **OpenID Connect**。在 **Provider URL** 輸入 `https://token.actions.githubusercontent.com`。在 **Audience** 輸入 `sts.amazonaws.com`。
4. 選擇 **Add provider**。
5. 在導覽窗格選擇 **Roles**（角色），再選擇 **Create role**。
6. 選擇 **Web identity** 作為受信任實體類型，然後選擇 **Next**。
7. 在 **Identity provider** 選擇 `token.actions.githubusercontent.com`。在 **Audience** 選擇 `sts.amazonaws.com`。在 **GitHub organization** 輸入 `my-org`。在 **GitHub repository** 輸入 `my-jobs`。在 **GitHub branch** 輸入 `main`。選擇 **Next**。
8. 選取部署工作所需的權限政策，例如 Terraform State 儲存貯體的存取權、`my-org-artifacts` 的 `s3:PutObject` 以及 `ssm:SendCommand`。新角色預設沒有任何權限。選擇 **Next**。
9. 在 **Role name** 輸入 `gha-deploy-jobs`，再選擇 **Create role**。
10. 開啟 `gha-deploy-jobs` 角色並選擇 **Trust relationships** 分頁。確認政策將 `token.actions.githubusercontent.com:aud` 限制為 `sts.amazonaws.com`，並將 `token.actions.githubusercontent.com:sub` 限制為 `repo:my-org/my-jobs:ref:refs/heads/main`。如果不符，請選擇 **Edit trust policy**，貼上上方的陳述式，再選擇 **Update policy**。

如果日後改以 Terraform 管理此提供者與角色，請先將它們匯入（import）。否則 Terraform 會嘗試為同一 URL 建立第二個提供者，而 IAM 會拒絕該請求。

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

### 主控台步驟 {#console-state-bucket}

主控台無法管理 Terraform State。Terraform 會自行寫入 `jobs/prod.tfstate` 與鎖定檔 `jobs/prod.tfstate.tflock`，因此請勿手動編輯或刪除這兩個檔案。不過，在首次執行 `terraform init` 之前，使用主控台建立一次 Backend 儲存貯體仍是簡便的做法。

1. 開啟 [Amazon S3 主控台](https://console.aws.amazon.com/s3/)。
2. 在導覽列選擇目前顯示的 Region 名稱，再選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`），使其與 Backend 區塊中的 `region` 一致。
3. 在左側導覽窗格選擇 **General purpose buckets**（一般用途儲存貯體），再選擇 **Create bucket**。
4. 在 **Bucket name** 輸入 `my-org-terraform-state`。儲存貯體名稱在 AWS 分割區內必須唯一，因此請使用自己的名稱，並在 Backend 區塊填入相同名稱。
5. 在 **Object Ownership** 下，保留 **ACLs disabled** 與 **Bucket owner enforced**。
6. 在 **Block Public Access settings for this bucket** 下，保持四項設定全部開啟。
7. 在 **Bucket Versioning** 選擇 **Enable**。HashiCorp 建議啟用版本控制，以便在意外刪除後復原 State。
8. 在 **Encryption type** 保留 **Server-side encryption with Amazon S3 managed keys (SSE-S3)**。
9. 選擇 **Create bucket**。
10. 開啟該儲存貯體，選擇 **Properties** 分頁，確認 **Bucket Versioning** 顯示為 Enabled。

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

### 主控台步驟 {#console-run-command}

GitHub Actions 工作流程與 `terraform apply` 沒有對應的主控台操作。SSM 部署步驟則可在主控台執行，適合需要手動重新部署某次建置的情況。

1. 開啟 [AWS Systems Manager 主控台](https://console.aws.amazon.com/systems-manager/)。
2. 在導覽列選擇 Region **Asia Pacific (Hong Kong)**（`ap-east-1`）。
3. 在導覽窗格選擇 **Run Command**，再選擇 **Run command**。
4. 在 **Command document** 清單選擇 `AWS-RunPowerShellScript`。Linux 實例請選擇 `AWS-RunShellScript`。
5. 在 **Command parameters** 區段輸入以下兩條指令。請將 `COMMIT_SHA` 替換為目標建置的 Commit，並先確認 `my-org-artifacts` 中存在該 zip 檔。

   ```powershell
   Read-S3Object -BucketName my-org-artifacts -Key jobs/jobs-COMMIT_SHA.zip -File C:\deploy\jobs.zip
   Expand-Archive C:\deploy\jobs.zip -DestinationPath C:\jobs -Force
   ```

6. 在 **Targets** 區段選擇以標籤指定目標，並輸入標籤鍵 `Role` 與值 `jobs`（標籤欄位名稱未與目前的主控台核對）。
7. 在 **Rate control** 下的 **Error threshold** 輸入 `0`，讓 Run Command 在第一次失敗後停止傳送指令。
8. （選用）在 **Output options** 下選取 **Write command output to an S3 bucket**，並輸入儲存貯體與前置字串以保存完整輸出。
9. 選擇 **Run**。
10. 在 Run Command 的 **Commands** 分頁，持續選擇重新整理圖示，直至狀態顯示為 **Success**。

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
- [建立 OpenID Connect 聯合身分的角色（主控台）](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html)
- [更新角色信任政策](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_update-role-trust-policy.html)
- [建立一般用途儲存貯體](https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html)
- [在儲存貯體啟用版本控制](https://docs.aws.amazon.com/AmazonS3/latest/userguide/manage-versioning-examples.html)
- [從主控台執行指令](https://docs.aws.amazon.com/systems-manager/latest/userguide/running-commands-console.html)
- [了解指令狀態](https://docs.aws.amazon.com/systems-manager/latest/userguide/monitor-commands.html)
