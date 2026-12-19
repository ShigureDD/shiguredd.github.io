---
sidebar_position: 3
description: 分層測試 Terraform：從 fmt 與 validate，到 TFLint、Checkov 與搭配 Mock 提供者的 terraform test，再以 GitHub Actions 與 OIDC 在 Pull Request 上執行 plan、從 main 執行 apply。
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

# Terraform 測試與 CI/CD

基礎設施的錯誤代價很高。一個錯字就可能把連接埠開放到網際網路，或刪掉資料庫。
我分層測試 Terraform：便宜的檢查在每次提交時執行，較慢的檢查只在值得的地方執行。

## 測試金字塔

| 層級 | 工具 | 成本 | 能抓到什麼 |
| --- | --- | --- | --- |
| 格式與語法 | `terraform fmt -check`、`terraform validate` | 免費，數秒 | 錯字、錯誤的參數名稱、錯誤的參照 |
| Lint | [TFLint](https://github.com/terraform-linters/tflint) | 免費，數秒 | 無效的執行個體類型、未使用的變數、已棄用的語法 |
| 安全與政策 | [Checkov](https://www.checkov.io/)、[Trivy](https://trivy.dev/) | 免費，數秒 | 公開的儲存貯體、開放的安全群組、缺少加密 |
| 單元測試 | 搭配 Mock 提供者的 `terraform test` | 免費，數秒 | 變數、條件判斷與命名中的邏輯 |
| 整合測試 | 在沙箱帳號中以 `command = apply` 執行 `terraform test` | 真實資源，數分鐘 | 只有雲端 API 才會拒絕的問題 |
| Plan 審查 | 每個 Pull Request 都執行 `terraform plan` | 免費 | 意外的銷毀與替換 |

## 本機檢查

在每次提交前執行這些（用 pre-commit hook 很合適）：

```bash
terraform fmt -recursive -check
terraform init -backend=false   # no state access needed for validate
terraform validate
tflint --recursive
checkov -d . --quiet
```

搭配 AWS 規則集的最小 `.tflint.hcl`：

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

到規則集的 releases 頁面查看目前版本，並鎖定它。

## 用 `terraform test` 做單元測試

測試檔以 `.tftest.hcl` 結尾，放在模組旁的 `tests/` 資料夾中。使用 Mock 提供者時，
不會建立任何東西，也不需要憑證：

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

我踩過的坑：

- **`command = plan` 看不到計算值**，例如 ARN 與 ID。請針對輸入與名稱做斷言，
  或對 Mock 或沙箱帳號使用 `command = apply`。
- **Set 型別的區塊不能用 `[0]` 索引。** 許多 AWS 區塊（例如部分 IAM 與 S3 設定區塊）是 set。
  請在斷言中使用 `for` 運算式。
- **Mock 會回傳假值。** 當測試需要特定值（例如逼真的 ARN）時，使用 `override_resource` 或 `override_data`。

## 流水線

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

各部分如何配合：

- **用 OIDC 取代 Access Key。** 角色的信任政策請見
  [Terraform + GitHub Actions 部署至 EC2](/docs/cloud/aws/devops/terraform-github-actions-ec2)。
- **兩個角色。** plan 角色只能讀取。apply 角色只信任 `main` 分支，所以 Pull Request 永遠無法變更正式環境。
- **套用儲存的 plan。** `apply tfplan` 只會執行審查過的內容。如果 State 在這段期間改變了，
  Terraform 會拒絕執行，而不是做出不同的事。
- **plan 會放進 job summary**，讓審查者在程式碼差異旁邊閱讀它。
- **`concurrency`** 確保兩次合併永遠不會同時 apply。State 鎖定是第二道防線。

:::tip
在正式環境中，為 apply job 加上設有必要審查者的 GitHub **environment**。
流水線就會在 plan 之後暫停，直到有人核准。
:::

## Pull Request 檢查清單

- [ ] plan 中沒有意外的 `destroy` 或 `must be replaced` 行。
- [ ] 新資源都有標籤並加密，而且除非本來就該公開，否則不公開。
- [ ] IAM 政策使用特定的動作與資源，而不是 `*`。
- [ ] `.tf` 或 `.tfvars` 檔案中沒有機密。在執行時從 Secrets Manager 或 SSM 讀取。
- [ ] 重新命名使用 `moved` 區塊（參見 [State 與環境](./terraform-state-and-environments.md)）。
- [ ] 提供者與模組版本已鎖定，且已提交 `.terraform.lock.hcl`。

## 參考資料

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
