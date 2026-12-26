---
sidebar_position: 1
description: 我如何規劃 Terraform 專案的目錄、為資源與變數命名、在 for_each 與 count 之間做選擇，以及鎖定 Terraform、提供者與模組的版本。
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

# Terraform 專案結構

容易閱讀的 Terraform 儲存庫，也讓審查者與 AI Agent 能安全地修改。
以下是我遵循的慣例，大多來自
[terraform-best-practices.com](https://www.terraform-best-practices.com/) 與
`terraform-skill` 這個 Agent Skill（參見 [Terraform Agent Skills](./terraform-agent-skills.md)）。

## 目錄配置

把**可重複使用的模組**與使用它們的**環境**分開：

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

每個模組都使用同一組精簡的檔案：

| 檔案 | 內容 |
| --- | --- |
| `main.tf` | 資源 |
| `variables.tf` | 輸入變數，每個都有 `description` 與 `type` |
| `outputs.tf` | 輸出值，每個都有 `description` |
| `versions.tf` | `required_version` 與 `required_providers` |
| `data.tf` | 資料來源（選用） |
| `README.md` | 模組的用途與使用範例 |

## 模組層級

| 層級 | 範例 | 範圍 |
| --- | --- | --- |
| 資源模組 | 安全群組及其規則 | 一組邏輯相關的資源 |
| 基礎設施模組 | 一個服務的網絡 + 運算 | 多個資源模組 |
| 組合 | 完整的環境 | 多個基礎設施模組，可能跨多個帳號或區域 |

從小處開始。只做一件事的模組，比有 40 個變數的「平台」模組更容易測試與重複使用。

## 命名

```hcl
# Good: "this" when the module creates exactly one of that type
resource "aws_vpc" "this" {}

# Good: descriptive names when there are several
resource "aws_s3_bucket" "application_logs" {}
resource "aws_s3_bucket" "static_assets" {}

# Avoid: names that say nothing
resource "aws_s3_bucket" "bucket" {}
```

- 資源、變數與輸出值使用 `snake_case`。
- 變數名稱要帶上下文：用 `vpc_cidr_block`，而不是 `cidr`。
- 名稱不要重複類型：用 `aws_iam_role.lambda`，而不是 `aws_iam_role.lambda_role`。

## 區塊順序

在資源內保持固定順序，讓差異維持精簡：

1. `count` 或 `for_each`，接著空一行
2. 一般參數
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

變數依序為 `description`、`type`、`default`、`validation`，最後是 `nullable`：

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

## `for_each` 與 `count`

| 情境 | 使用 |
| --- | --- |
| 決定是否建立某個資源 | `count = var.enabled ? 1 : 0` |
| 多個可能被新增或移除的資源 | 對 set 或 map 使用 `for_each` |
| 需要以名稱參照某一項 | 對 map 使用 `for_each` |

`count` 以索引定址資源。移除清單中間的一項，後面每個資源的索引都會位移，
於是 Terraform 會將它們銷毀再重建。`for_each` 使用穩定的鍵：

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

## 標籤只設定一次

在提供者上設定標籤，而不是在每個資源上：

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

`ManagedBy = terraform` 是一種低成本的方式，告訴大家「不要在主控台修改這個」。

## 鎖定版本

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

| 元件 | 版本限制 | 原因 |
| --- | --- | --- |
| Terraform CLI | `~> 1.10` | 允許次要版本升級，擋下 2.0 |
| 提供者 | `~> 6.0` | 允許次要與修補版本，擋下下一個主要版本 |
| 正式環境中的模組 | 精確版本，例如 `version = "6.0.1"` | 正式環境不要有意外 |

提交 `.terraform.lock.hcl`。它記錄了提供者的精確版本與總和檢查碼，讓 CI 與每台筆電都使用相同的二進位檔。
要升級時，刻意執行 `terraform init -upgrade`，然後閱讀 plan。

## 實用的新功能

| 功能 | 起始版本 | 帶來什麼 |
| --- | --- | --- |
| `moved` 區塊 | 1.1 | 重新命名或搬移資源而不銷毀 |
| 帶預設值的 `optional()` | 1.3 | 物件型別變數中的選用屬性 |
| `import` 區塊 | 1.5 | 透過經審查的 plan 將既有資源納入 Terraform 管理 |
| `terraform test` | 1.6 | 內建的測試框架 |
| Mock 提供者、`removed` 區塊 | 1.7 | 不需呼叫真實雲端的單元測試；停止管理資源但不刪除它 |
| 跨變數驗證 | 1.9 | 驗證規則可以檢查其他變數 |
| Ephemeral 值、S3 原生鎖定（實驗性） | 1.10 | 永遠不會寫入 State 的機密；不需 DynamoDB 的 State 鎖定 |
| Write-only 參數、S3 原生鎖定 GA | 1.11 | 把機密傳給資源而不儲存在 State 中；DynamoDB 鎖定已被棄用 |
| `list` 區塊搭配 `terraform query`、`action` 區塊 | 1.14 | 找出既有資源並大量產生 import 設定；從設定中執行提供者動作（例如呼叫 Lambda） |
| `const` 變數、變數與輸出值上的 `deprecated` | 1.15 | 在模組的 `source` 與 `version` 中使用變數；在移除輸入或輸出前先警告模組使用者 |

重構用的區塊在 [State 與環境](./terraform-state-and-environments.md) 中說明。

## 參考資料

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
