---
sidebar_position: 2
description: 以 S3 原生鎖定安全保存 Terraform State、每個環境各用一個根模組，並使用 moved、import 與 removed 區塊重構或納管資源。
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

# Terraform State 與環境

State 檔案是 Terraform 用來記住哪個實際資源對應哪段程式碼區塊的方式。一旦遺失、損毀，
或讓兩個人同時寫入，Terraform 就會開始建立重複的資源，或刪除不該刪除的東西。請把 State 當成正式環境資料看待。

## 在 S3 中保存遠端 State

永遠不要把 State 留在筆電上或放進 Git。它可能包含機密，而且其他人無法使用。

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

State 儲存貯體本身的設定：

- **開啟版本控制**，以便回復損壞的 State 檔案。
- **開啟加密**（SSE-S3 或 SSE-KMS），並開啟**封鎖公開存取**。
- **儲存貯體政策**只允許 CI 角色與少數管理員群組讀取。
- **在使用它的堆疊之外建立儲存貯體，且只建立一次。** 用一個小型的 bootstrap 堆疊，
  或在主控台建立並在 README 中註記，可避免雞生蛋、蛋生雞的問題。

:::note
較舊的設定使用 DynamoDB 資料表（`dynamodb_table = "..."`）來鎖定。自 Terraform 1.11 起，該參數已
[被棄用](https://developer.hashicorp.com/terraform/language/backend/s3)，並將在未來的次要版本中移除。
使用 `use_lockfile`（1.11 起 GA）時，鎖是放在 S3 中 State 旁邊的一個小型 `.tflock` 物件。
遷移時可以先同時啟用兩者一段時間，再移除 DynamoDB 設定。
:::

## 每個環境與每個元件各一份 State

拆分 State，讓一次 `apply` 不會弄壞所有東西：

```text
environments/
├── prod/
│   ├── network/    -> key = "prod/network.tfstate"
│   └── app/        -> key = "prod/app.tfstate"
└── dev/
    ├── network/    -> key = "dev/network.tfstate"
    └── app/        -> key = "dev/app.tfstate"
```

- **影響範圍更小。** `app` 中的錯誤碰不到 VPC。
- **plan 更快。** Terraform 需要重新整理的資源更少。
- **權限分離。** prod 的 apply 角色可以比 dev 的更嚴格。

### 目錄與 workspace

| | 每個環境一個目錄 | `terraform workspace` |
| --- | --- | --- |
| 環境之間的差異 | 在程式碼中可見（`prod/terraform.tfvars`） | 隱藏在 `terraform.workspace` 條件判斷後面 |
| 不同的後端或帳號 | 容易 | 困難（所有 workspace 共用同一個後端） |
| 套用到錯誤環境的風險 | 低：你會 `cd` 進該資料夾 | 較高：容易忘記目前選的是哪個 workspace |

我用目錄區分環境。workspace 適合同一個環境的短期副本，例如每個功能分支一個堆疊。

### 讀取另一個堆疊的輸出值

在堆疊之間以資料來源或 SSM 參數傳遞值，而不是把 ID 寫死：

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

這讓堆疊之間保持鬆散耦合。app 堆疊不需要讀取 network 堆疊整份 State 檔案的權限，
而使用 `terraform_remote_state` 就會需要。

## 重構而不銷毀任何東西

### 用 `moved` 重新命名或搬移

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

plan 會顯示 `has moved to`，而不是先銷毀再建立。`moved` 區塊要保留一段時間，
因為每個環境以及每位隊友的分支都需要套用它們。

### 用 `import` 納管既有資源

當資源是在主控台中建立的，請透過經審查的 plan 匯入，而不是手動執行 `terraform import`：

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

整理 `generated.tf`（移除預設值、加入變數），移到正確的檔案中，並確認 plan 顯示
`1 to import, 0 to add, 0 to change, 0 to destroy`。

### 用 `removed` 停止管理資源

```hcl
removed {
  from = aws_s3_bucket.old_logs

  lifecycle {
    destroy = false # forget it, but keep the real bucket
  }
}
```

用它取代 `terraform state rm`。它和其他變更一樣會經過審查。

## 保護不能被刪除的資源

```hcl
resource "aws_db_instance" "main" {
  # ...
  deletion_protection = true

  lifecycle {
    prevent_destroy = true
  }
}
```

- `prevent_destroy` 會讓任何將銷毀該資源的 plan 失敗。
- 提供者本身的設定（`deletion_protection`）也會擋下在 Terraform 之外發起的刪除。
- `ignore_changes` 只用於由其他系統擁有的屬性，例如由自動擴展管理的期望數量，並留下註解說明原因。

## 漂移

總有人會在主控台改東西。及早發現：

```bash
# Exit code 2 means the real resources no longer match the code
terraform plan -detailed-exitcode -refresh-only
```

在 CI 中定期執行，並在結束代碼為 2 時發出警示。接著把變更寫回程式碼，或執行 apply 把狀態改回來。

## 參考資料

- [Backend type: s3](https://developer.hashicorp.com/terraform/language/backend/s3)
- [State: workspaces](https://developer.hashicorp.com/terraform/language/state/workspaces)
- [The terraform_remote_state data source](https://developer.hashicorp.com/terraform/language/state/remote-state-data)
- [Refactor modules (moved blocks)](https://developer.hashicorp.com/terraform/language/modules/develop/refactoring)
- [import block reference](https://developer.hashicorp.com/terraform/language/block/import)
- [Generating configuration for imported resources](https://developer.hashicorp.com/terraform/language/import/generating-configuration)
- [removed block reference](https://developer.hashicorp.com/terraform/language/block/removed)
- [lifecycle meta-argument reference](https://developer.hashicorp.com/terraform/language/meta-arguments/lifecycle)
- [terraform plan command reference](https://developer.hashicorp.com/terraform/cli/commands/plan)
