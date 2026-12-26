---
sidebar_position: 3
description: 在 EKS 上以 Amazon ECR 作為容器映像與 Helm chart 的 OCI registry，涵蓋身分驗證、標籤不可變性、生命週期政策、掃描、pull through cache、複寫、簽署與私有端點。
author: ShigureDD
tags:
  - AWS
  - Kubernetes
  - EKS
  - ECR
  - Helm
keywords:
  - Amazon ECR
  - Helm OCI
  - helm push ECR
  - ECR tag immutability exclusion
  - ECR lifecycle policy
  - ECR pull through cache
  - ECR replication
  - AWS Signer Notation
  - ECR VPC endpoints
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Amazon ECR 用於映像與 Helm chart

這是我在 EKS registry 方面所用的設定：每個帳戶一個私有 Amazon ECR registry，
以 OCI artifact 形式同時存放容器映像與 Helm chart，儲存庫設為不可變並配有
生命週期規則，映像經過掃描與簽署，第三方映像經由 pull through
cache 取得，所有內容都從 ap-east-1（香港）複寫到 ap-southeast-1（新加坡）作
災難復原之用。本頁的 Azure 版本是 [Azure Container Registry 用於映像與 Helm chart](/docs/cloud/azure/containers-aks/acr-oci-registry)。
Chart 如何部署則在 [Amazon EKS 上的 Helm](/docs/cloud/aws/containers-eks/helm-on-eks) 中介紹。

已於 2026 年 12 月對照官方文件核實。

| 項目 | 數值（2026 年 12 月） |
| --- | --- |
| Artifact 類型 | 容器映像、Helm chart 及其他 OCI artifact，簽章以 OCI referrer 形式存放 |
| Registry URL 格式 | `111122223333.dkr.ecr.ap-east-1.amazonaws.com` |
| 驗證 token 有效期 | 12 小時（來自 `get-login-password` 的區域 token） |
| 標籤可變性設定 | `MUTABLE`、`IMMUTABLE`、`IMMUTABLE_WITH_EXCLUSION`、`MUTABLE_WITH_EXCLUSION` |
| ECR 文件中的 Helm 要求 | Helm 3.9 或以上（Helm 4 亦可配合 OCI registry 使用） |

## 是甚麼及何時使用

Amazon ECR 是 AWS 的託管 OCI registry。每個帳戶在每個區域都有一個私有 registry，
其中包含儲存庫；每個儲存庫存放映像或其他 OCI artifact，例如 Helm chart。
Amazon ECR Public（`public.ecr.aws`）是另一項用於公開發佈 artifact 的服務。

以下情況適合使用 ECR：

- 你的叢集運行於 EKS 或 ECS，並希望拉取由 IAM（節點角色、Fargate Pod 執行角色）授權，叢集中不需要 registry 密碼。
- 你希望 chart 與映像放在同一處，並套用相同的 IAM、加密、複寫與生命週期控制。
- 你需要在沒有互聯網路徑的 VPC 內私密拉取（VPC 端點）。

不適合的情況：

- 向所有人發佈開源映像或 chart：請使用 ECR Public 或其他公開 registry。
- 如果大部分使用者在 AWS 以外且無法使用 IAM 憑證，採用較簡單 token 驗證的 registry 可能更方便。

## 架構

```mermaid
flowchart LR
    CI["CI (GitHub Actions)"] -- "docker push / helm push" --> HK["ECR ap-east-1 (images + charts)"]
    HK -- "replication" --> SG["ECR ap-southeast-1"]
    UP["Docker Hub / Quay / ECR Public"] -- "pull through cache" --> HK
    subgraph VPC["EKS VPC 10.0.0.0/16"]
      N["EKS nodes (node IAM role)"]
      E["VPC endpoints: ecr.api, ecr.dkr, S3 gateway"]
    end
    N --> E --> HK
```

## ECR 中的 OCI artifact

- **映像**：標準的 Docker 與 OCI 映像 manifest。
- **Helm chart**：`helm push` 會把 chart 存為 OCI artifact。儲存庫名稱必須與 chart 名稱相符：把 `web-api-0.3.0.tgz` 推送到 `oci://111122223333.dkr.ecr.ap-east-1.amazonaws.com/charts`，會寫入儲存庫 `charts/web-api`，標籤為 `0.3.0`。請先建立儲存庫（或使用具備 create on push 的儲存庫建立範本）。
- **簽章與其他 referrer**：來自 AWS Signer 或 Notation 的簽章存放在其所簽署的映像旁邊，並計入每個儲存庫的映像配額。

我使用的儲存庫結構：映像放在 `web-api`，chart 放在 `charts/web-api`，讓 IAM
政策、生命週期規則與複寫篩選器可以分別處理映像與 chart。

## 身分驗證

| 誰拉取或推送 | 如何驗證身分 |
| --- | --- |
| 開發人員或 CI，Docker | 將 `aws ecr get-login-password` 管道傳給 `docker login`，或使用 Amazon ECR credential helper |
| 開發人員或 CI，Helm | 將 `aws ecr get-login-password` 管道傳給 `helm registry login` |
| EKS managed 與自行管理節點（kubelet） | **節點 IAM 角色**（例如 `AmazonEC2ContainerRegistryReadOnly` 或同等政策）。拉取映像不使用 EKS Pod Identity |
| EKS Fargate Pod | Fargate **Pod 執行角色** |
| 另一個 AWS 帳戶 | Registry 所在帳戶的儲存庫政策，加上拉取方帳戶中的 IAM 權限 |

```bash
# illustrative
aws ecr get-login-password --region ap-east-1 \
  | helm registry login --username AWS --password-stdin 111122223333.dkr.ecr.ap-east-1.amazonaws.com

aws ecr get-login-password --region ap-east-1 \
  | docker login --username AWS --password-stdin 111122223333.dkr.ecr.ap-east-1.amazonaws.com
```

文件中的要點：

- 來自 `get-login-password`（GetAuthorizationToken）的 token 有效期為 12 小時，且只適用於該區域的 registry。長時間的 CI 工作與長期運行的建置代理必須重新登入。
- 文件亦描述了一種來自 AWS Sign-In 的較新全域 bearer token（`aws signin create-bearer-token`，權限 `signin:CreateBearerToken`），可在同一 partition 內跨區域使用；我在流水線中仍使用區域 token。
- Helm 4 在 `helm registry login` 中只接受主機名稱（不含 `oci://` 前綴或路徑）。

## 推送與安裝 chart

```bash
# illustrative
aws ecr create-repository --repository-name charts/web-api \
  --image-tag-mutability IMMUTABLE --region ap-east-1

helm package ./web-api                     # creates web-api-0.3.0.tgz
helm push web-api-0.3.0.tgz oci://111122223333.dkr.ecr.ap-east-1.amazonaws.com/charts

helm show chart oci://111122223333.dkr.ecr.ap-east-1.amazonaws.com/charts/web-api --version 0.3.0

helm upgrade --install web-api oci://111122223333.dkr.ecr.ap-east-1.amazonaws.com/charts/web-api \
  --version 0.3.0 -n web -f values-prod.yaml --rollback-on-failure --wait

# Helm 4 can also install by digest
helm install web-api oci://111122223333.dkr.ecr.ap-east-1.amazonaws.com/charts/web-api@sha256:0000000000000000000000000000000000000000000000000000000000000000 -n web
```

一律傳入 `--version`（或 digest）：否則 Helm 會解析最新的 semver 標籤，令
部署無法重現。

### 主控台步驟 {#console-create-repository}

主控台可以建立這兩個儲存庫。打包、推送與安裝 chart 仍須使用 Helm CLI。

1. 開啟 Amazon ECR 主控台 [https://console.aws.amazon.com/ecr/repositories](https://console.aws.amazon.com/ecr/repositories)。
2. 在導覽列選擇區域 `ap-east-1`（香港）。
3. 選擇 **Private repositories**（私有儲存庫），然後選擇 **Create repository**（建立儲存庫）。
4. 在 **Repository name**（儲存庫名稱）輸入 `charts/web-api`。
5. 在 **Image tag immutability**（映像標籤不可變性）選擇 **Immutable**。chart 儲存庫的 **Immutable tag exclusion** 文字方塊保持空白。
6. 在 **Encryption configuration**（加密設定）選擇 **AWS KMS**，並保留預設的 AWS 受管金鑰（別名 `aws/ecr`）。這與下方 Terraform 中的 `encryption_type = "KMS"` 一致。之後編輯儲存庫時加密設定只供檢視，因此須在建立時決定。
7. 略過 **Image scanning settings**（映像掃描設定）。官方文件建議在 registry 層級設定掃描，下方的逐步設定一節會處理。
8. 選擇 **Create**。
9. 以相同方式建立 `web-api`。選擇 **Immutable**，並在 **Immutable tag exclusion** 輸入 `latest`。
10. 確認兩個儲存庫都出現在 **Private repositories** 中。選取 `web-api` 並選擇 **View push commands**（檢視推送指令），即可看到 `ap-east-1` 的登入與推送指令。

## 標籤不可變性

設為 `IMMUTABLE` 時，推送已存在的標籤會失敗，因此 `1.4.2` 永遠代表同一個映像，
`0.3.0` 永遠代表同一個 chart。較新的 `IMMUTABLE_WITH_EXCLUSION` 設定會讓
儲存庫保持不可變，但允許符合條件的標籤（例如 `latest` 或 `dev-*`）被覆寫。
排除篩選器是 `WILDCARD` 模式，最長 128 個字元，最多兩個 `*`。

```bash
# illustrative
aws ecr put-image-tag-mutability --repository-name web-api \
  --image-tag-mutability IMMUTABLE_WITH_EXCLUSION \
  --image-tag-mutability-exclusion-filters filterType=WILDCARD,filter=latest \
  --region ap-east-1
```

### 主控台步驟 {#console-tag-immutability}

1. 開啟 Amazon ECR 主控台 [https://console.aws.amazon.com/ecr/repositories](https://console.aws.amazon.com/ecr/repositories)，並在導覽列選擇區域 `ap-east-1`。
2. 在導覽窗格中，於 **Private registry** 下選擇 **Repositories**。
3. 在 **Private repositories** 頁面，選擇 `web-api` 旁的選項按鈕。
4. 選擇 **Actions**，然後在 **Edit** 下選擇 **Repository**。
5. 在 **Image tag immutability** 選擇 **Immutable**。
6. 在排除文字方塊輸入 `latest`。
7. 選擇 **Save**。
8. 再次開啟同一頁面，確認設定與 `latest` 排除項目已儲存。

## 生命週期政策

生命週期規則按數量或時間讓映像過期（刪除）或封存。選取條件支援
`tagStatus`（`tagged`、`untagged`、`any`）、標籤模式或前綴，以及計數類型，例如
`imageCountMoreThan`、`sinceImagePushed`、`sinceImagePulled` 與 `sinceImageTransitioned`。
規則會在 24 小時內評估並套用，而非即時生效。封存的映像會移至
成本較低的封存儲存類別，必須先還原才能拉取。

```json
{
  "rules": [
    {
      "rulePriority": 1,
      "description": "Expire untagged images after 7 days",
      "selection": {
        "tagStatus": "untagged",
        "countType": "sinceImagePushed",
        "countUnit": "days",
        "countNumber": 7
      },
      "action": { "type": "expire" }
    },
    {
      "rulePriority": 2,
      "description": "Keep the last 100 release images",
      "selection": {
        "tagStatus": "tagged",
        "tagPatternList": ["1.*", "2.*"],
        "countType": "imageCountMoreThan",
        "countNumber": 100
      },
      "action": { "type": "expire" }
    }
  ]
}
```

保留足夠的歷史以便回滾：Helm rollback 會重新套用舊的 revision，而該 revision
仍然指向舊的映像標籤。如果生命週期政策已刪除它，回滾最終會變成
`ImagePullBackOff`。

### 主控台步驟 {#console-lifecycle-policy}

主控台一次建立一條規則。

1. 開啟 Amazon ECR 主控台 [https://console.aws.amazon.com/ecr/repositories](https://console.aws.amazon.com/ecr/repositories)，並在導覽列選擇區域 `ap-east-1`。
2. 在導覽窗格中，於 **Private registry** 下選擇 **Repositories**。
3. 在 **Private repositories** 頁面選取 `web-api`。在 **Actions** 下拉選單中選擇 **Lifecycle policies**（生命週期政策）。
4. 選擇 **Create rule**（建立規則）。
5. 在 **Rule priority**（規則優先順序）輸入 `1`。在 **Rule description**（規則描述）輸入 `Expire untagged images after 7 days`。
6. 在 **Image status**（映像狀態）選擇 **Untagged**。在 **Match criteria**（比對條件）選擇 **Days since image created** 並輸入 `7`。在 **Rule action**（規則動作）選擇 **Expire**。選擇 **Save**。
7. 再次選擇 **Create rule**。在 **Rule priority** 輸入 `2`。在 **Rule description** 輸入 `Keep the last 100 release images`。
8. 在 **Image status** 選擇 **Tagged (wildcard matching)**。在 **Specify tags for wildcard matching** 輸入 `1.*`。在 **Match criteria** 選擇 **Image count** 並輸入 `100`。在 **Rule action** 選擇 **Expire**。選擇 **Save**。
9. 以相同方式為 `2.*` 新增優先順序為 `3` 的第三條規則。
10. 在生命週期政策頁面檢查規則。ECR 會在 24 小時內套用。

官方文件指出，當一條規則列出多個標籤時，只有同時帶有所有這些標籤的映像才會被選取。
因此我在主控台中每個模式各用一條規則。上方 JSON 中的 `tagPatternList` 也適用同一邏輯。

如要在套用前測試，請改為選擇 **Edit test rules**（編輯測試規則），而非直接建立規則。建立相同的規則後，
選擇 **Save and run test**，檢視 **Image matches for test lifecycle rules**，然後選擇
**Apply as lifecycle policy**。

## 掃描

| | 基本掃描 | 增強掃描 |
| --- | --- | --- |
| 引擎 | AWS 原生掃描 | Amazon Inspector |
| 觸發方式 | 推送時掃描或手動 | 推送時掃描，並在出現新 CVE 時持續重新掃描 |
| 涵蓋範圍 | 作業系統套件 CVE | 作業系統套件與程式語言套件 |
| 結果 | ECR 主控台與 API | Inspector、ECR 與 EventBridge 事件 |
| 費用 | 包含在 ECR 中 | 由 Amazon Inspector 計費 |

增強掃描是 registry 層級的設定。Amazon Inspector 在
ap-east-1 與 ap-southeast-1 都列出了服務端點。掃描適用於容器映像；不要期望
Helm chart artifact 會有掃描結果。

## Pull through cache

Pull through cache 規則讓節點經由你的私有 registry 拉取上游映像，例如
`111122223333.dkr.ecr.ap-east-1.amazonaws.com/docker-hub/library/nginx:1.29`。ECR 會在首次拉取時建立
快取儲存庫，並最多每 24 小時檢查一次上游是否有更新。

| 上游 | 身分驗證 |
| --- | --- |
| Amazon ECR Public、Kubernetes container registry（`registry.k8s.io`）、Quay | 不需要 |
| Docker Hub、GitHub Container Registry、Microsoft Azure Container Registry、GitLab Container Registry（SaaS）、Chainguard | 名稱以 `ecr-pullthroughcache/` 開頭的 Secrets Manager secret |
| 另一個 Amazon ECR 私有 registry | IAM 角色 |

我使用它的原因：Docker Hub 的速率限制不再影響叢集，上游映像會像我自己的映像一樣被掃描與
複寫，私有節點在首次拉取後不需要互聯網存取。要注意的是，在只有 VPC 端點的網絡中首次拉取
新映像時，ECR 仍需要能連到上游，而且每個 registry 最多只有 50 條 pull through cache 規則。

## 複寫與跨帳戶存取

- **跨區域複寫** 是 registry 層級的設定：規則選擇目標區域與帳戶，並可選用儲存庫前綴篩選器。我把所有內容從 ap-east-1 複寫到 ap-southeast-1，讓災難復原叢集可在本地拉取。
- 只有在設定複寫 **之後** 推送的映像才會被複製，除非你執行複寫回填（backfill）。儲存庫設定（生命週期、不可變性、政策）不會被複製；請使用儲存庫建立範本處理。
- 如果目標儲存庫啟用了標籤不可變性且該標籤已存在，映像會在沒有標籤的情況下被複寫。
- 帳戶必須能使用 ap-east-1 與 ap-southeast-1；ap-east-1 是需選擇加入的區域，必須先啟用。複寫不會跨越 partition。
- **跨帳戶拉取**：registry 所在帳戶加入儲存庫政策，允許另一個帳戶（或其節點角色）執行 `ecr:BatchGetImage`、`ecr:GetDownloadUrlForLayer` 與 `ecr:BatchCheckLayerAvailability`；拉取方角色的 IAM 政策中亦需要 `ecr:GetAuthorizationToken`。跨帳戶複寫則需要目標帳戶中的 registry 政策。

## 簽署

ECR 支援兩種使用 AWS Signer 的簽署方式：

- **Managed signing**：ECR 在推送時以 AWS Signer profile 自動簽署映像。這是文件建議的方式。
- **Manual signing**：在 CI 中以 Notation CLI 與 AWS Signer 插件簽署。

驗證在叢集內進行：admission controller（例如 Kyverno，或搭配
AWS Signer 插件的 Ratify）會拒絕未簽署的映像。AWS Signer 在 ap-east-1 與
ap-southeast-1 都列出了端點；我未核實各區域是否支援 managed signing，依賴它之前請先確認。

## 私有網絡

對於位於私有子網且沒有 NAT gateway 的節點，請建立：

| 端點 | 類型 | 用途 |
| --- | --- | --- |
| `com.amazonaws.ap-east-1.ecr.api` | Interface | ECR API 呼叫，包括授權 token |
| `com.amazonaws.ap-east-1.ecr.dkr` | Interface | Docker 與 OCI registry API（manifest） |
| `com.amazonaws.ap-east-1.s3` | Gateway | 映像層由 Amazon S3 提供 |
| `com.amazonaws.ap-east-1.logs` | Interface（可選） | 只在節點或 Pod 將日誌傳送到 CloudWatch Logs 時需要 |

在 interface 端點上啟用私有 DNS，允許來自節點安全群組的 HTTPS（443），並
確保 S3 gateway 端點政策允許存取 ECR 映像層的 bucket。在 ap-southeast-1 重複同樣設定。

## 以 Terraform 逐步設定

示意 Terraform（hashicorp/aws `>= 6.24, < 7.0`）：

```hcl
# illustrative
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

data "aws_caller_identity" "current" {}

resource "aws_ecr_repository" "web_api" {
  name                 = "web-api"
  image_tag_mutability = "IMMUTABLE_WITH_EXCLUSION"

  image_tag_mutability_exclusion_filter {
    filter      = "latest"
    filter_type = "WILDCARD"
  }

  encryption_configuration {
    encryption_type = "KMS"
  }

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_repository" "web_api_chart" {
  name                 = "charts/web-api"
  image_tag_mutability = "IMMUTABLE"

  encryption_configuration {
    encryption_type = "KMS"
  }
}

resource "aws_ecr_lifecycle_policy" "web_api" {
  repository = aws_ecr_repository.web_api.name
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Expire untagged images after 7 days"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 7
        }
        action = { type = "expire" }
      }
    ]
  })
}

resource "aws_ecr_registry_scanning_configuration" "this" {
  scan_type = "ENHANCED"

  rule {
    scan_frequency = "CONTINUOUS_SCAN"
    repository_filter {
      filter      = "*"
      filter_type = "WILDCARD"
    }
  }
}

resource "aws_ecr_replication_configuration" "dr" {
  replication_configuration {
    rule {
      destination {
        region      = "ap-southeast-1"
        registry_id = data.aws_caller_identity.current.account_id
      }
    }
  }
}

resource "aws_ecr_pull_through_cache_rule" "ecr_public" {
  ecr_repository_prefix = "ecr-public"
  upstream_registry_url = "public.ecr.aws"
}

data "aws_secretsmanager_secret" "docker_hub" {
  name = "ecr-pullthroughcache/docker-hub"
}

resource "aws_ecr_pull_through_cache_rule" "docker_hub" {
  ecr_repository_prefix = "docker-hub"
  upstream_registry_url = "registry-1.docker.io"
  credential_arn        = data.aws_secretsmanager_secret.docker_hub.arn
}

data "aws_iam_policy_document" "cross_account_pull" {
  statement {
    sid    = "AllowPullFromWorkloadAccount"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::111122223333:root"]
    }
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]
  }
}

resource "aws_ecr_repository_policy" "web_api" {
  repository = aws_ecr_repository.web_api.name
  policy     = data.aws_iam_policy_document.cross_account_pull.json
}
```

Docker Hub secret 存放 Docker Hub 使用者名稱與 access token；請在 Terraform
state 以外建立它（或使用永不寫入 state 的 secret 值）。儲存庫政策中的佔位帳戶
代表工作負載帳戶。

`terraform apply` 之後的 CLI 檢查：

```bash
# illustrative
aws ecr describe-repositories --repository-names web-api charts/web-api --region ap-east-1
aws ecr describe-registry --region ap-east-1
aws ecr describe-pull-through-cache-rules --region ap-east-1
aws ecr describe-image-scan-findings --repository-name web-api --image-id imageTag=1.4.2 --region ap-east-1
```

### 主控台步驟 {#console-registry-setup}

以下步驟在主控台建立相同的 registry 設定。如果某項設定已由 Terraform 管理，主控台的變更會
成為漂移（drift），並在下次 `terraform apply` 時被還原，因此每項資源只使用一種工具。儲存庫、
標籤不可變性與生命週期規則已在前面各節的主控台步驟中說明。

**Enhanced scanning**

1. 開啟 Amazon ECR 主控台 [https://console.aws.amazon.com/ecr/repositories](https://console.aws.amazon.com/ecr/repositories)，並在導覽列選擇區域 `ap-east-1`。
2. 在導覽窗格中選擇 **Private registry**，然後選擇 **Settings**。
3. 在 **Scanning configuration** 頁面，於 **Scan type** 選擇 **Enhanced scanning**（增強掃描）。保持勾選 **Continuously scan all repositories**。
4. 勾選 **Scan on push all repositories**。
5. 選擇 **Save**。掃描設定按區域生效，因此須在 `ap-southeast-1` 為災難復原 registry 重複設定。

**Replication**

1. 在導覽窗格中選擇 **Private registry**。
2. 在 **Private registry** 頁面選擇 **Settings**，然後在 **Replication configuration** 下選擇 **Edit**。
3. 在 **Replication** 頁面選擇 **Add replication rule**（新增複寫規則）。
4. 在 **Destination types** 頁面選擇跨區域複寫，然後選擇 **Next**。
5. 在 **Destination regions** 選擇 `ap-southeast-1`，然後選擇 **Next**。
6. 略過選用的 **Add filters** 頁面，讓所有儲存庫都被複寫，然後選擇 **Next**。
7. 在 **Review and submit** 頁面檢查規則，然後選擇 **Submit rule**。

**Pull through cache for ECR Public**

1. 在 `ap-east-1` 開啟 Amazon ECR 主控台 [https://console.aws.amazon.com/ecr/](https://console.aws.amazon.com/ecr/)。
2. 在導覽窗格中選擇 **Private registry**、**Pull through cache**。
3. 在 **Pull through cache configuration** 頁面選擇 **Add rule**。
4. 在來源頁面，於 **Registry** 選擇 Amazon ECR Public，然後選擇 **Next**。
5. 在目標頁面，於 **Amazon ECR repository prefix** 輸入 `ecr-public`，然後選擇 **Next**。
6. 在檢閱頁面選擇 **Create**。

**Pull through cache for Docker Hub**

1. 在 **Pull through cache configuration** 頁面選擇 **Add rule**。
2. 在 **Registry** 選擇 **Docker Hub**，然後選擇 **Next**。
3. 在 **Configure authentication** 頁面，於 **Upstream credentials** 選擇 **Use an existing AWS secret**。在 **Secret name** 選取 `ecr-pullthroughcache/docker-hub`，然後選擇 **Next**。清單只會顯示名稱以 `ecr-pullthroughcache/` 開頭的 secret。
4. 如果 secret 尚未存在，請改為選擇 **Create an AWS secret**，並填寫 **Secret name**、**Docker Hub email** 與 **Docker Hub access token**。主控台會代你把 token 存放到 Secrets Manager。
5. 在目標頁面，於 **Amazon ECR repository prefix** 輸入 `docker-hub`，然後選擇 **Next**。
6. 在檢閱頁面選擇 **Create**。
7. 確認兩條規則都列在 **Pull through cache configuration** 頁面。

**Repository policy for cross-account pulls**

1. 在導覽窗格中選擇 **Repositories**，然後選擇 `web-api`。
2. 在儲存庫的導覽窗格中選擇 **Permissions**，然後選擇 **Edit**。
3. 在 **Edit permissions** 頁面選擇 **Add statement**。
4. 在 **Statement name** 輸入 `AllowPullFromWorkloadAccount`。在 **Effect** 選擇 Allow。
5. 在 **Principal** 的 **AWS Account IDs** 輸入 `111122223333`。
6. 在 **Actions** 選取 `ecr:BatchCheckLayerAvailability`、`ecr:BatchGetImage` 與 `ecr:GetDownloadUrlForLayer`。
7. 選擇 **Save**，然後在 **Permissions** 頁面檢查新的陳述式。

## 限制

來自 ECR service quotas 頁面的每區域預設配額（大部分可調整）：

| 配額 | 預設值 |
| --- | --- |
| 已註冊的儲存庫 | 100,000（可調整） |
| 每個儲存庫的映像 | 100,000（可調整，簽章計算在內） |
| 每個映像的標籤 | 1,000 |
| 映像層大小 | 52,000 MiB |
| 映像層分段大小 | 5 MiB 至 10 MiB，最多 4,200 個分段 |
| 生命週期政策 | 30,720 個字元，50 條規則 |
| 每個 registry 的 pull through cache 規則 | 50 |
| GetAuthorizationToken | 每秒 500 個請求 |
| BatchGetImage | 每秒 2,000 個請求 |
| GetDownloadUrlForLayer | 每秒 3,000 個請求 |
| PutImage | 每秒 10 個請求 |
| 複寫 | 最多 25 個不同目標，每條規則 100 個篩選器 |
| 基本掃描 | 每 24 小時 100,000 次掃描；每個映像每 24 小時一次掃描 |

## 費用注意事項

- ECR 按儲存量（每 GB 每月）與資料傳輸計費。同區域的 EKS 拉取不需支付傳出至互聯網的資料傳輸費，但跨區域複寫與從其他區域拉取需要支付傳輸費。
- Pull through cache 會把快取映像存放在你的 registry 中，因此按一般儲存量計費。
- 封存的映像會移至較便宜的儲存類別，但需要規劃其取回行為。
- 增強掃描由 Amazon Inspector 按每個被掃描與重新掃描的映像計費。
- Interface VPC 端點按每個 AZ 每小時加上處理的資料量計費；S3 gateway 端點沒有每小時費用。它們通常比經由 NAT gateway 拉取映像層便宜。
- 我不在此列出價格；請參閱 [Amazon ECR pricing](https://aws.amazon.com/ecr/pricing/) 與 [Amazon Inspector pricing](https://aws.amazon.com/inspector/pricing/)。

## 安全最佳實踐

- 使用不可變標籤（只為方便用途的標籤設定排除），並按版本或 digest 部署。
- 若政策要求客戶管理的金鑰，請以 KMS 加密儲存庫。
- 給予 CI 限定於特定儲存庫的推送角色；給予節點只能拉取的權限。
- 啟用帶持續重新掃描的增強掃描，並將結果傳送到 EventBridge。
- 簽署映像（managed signing 或 Notation），並在叢集中驗證。
- 上游映像使用 pull through cache，而非直接從互聯網拉取。
- 私有叢集經由設有嚴格端點政策的 VPC 端點拉取。
- 儲存庫政策要明確列出哪些帳戶或角色可以拉取；避免 `"Principal": "*"`。

## 疑難排解

| 症狀 | 可能原因 | 修正方法 |
| --- | --- | --- |
| `helm push`、`helm pull` 或 `docker pull` 出現 `401 Unauthorized` | Token 過期（12 小時）或是為其他區域取得的 | 以 registry 所在區域的 `get-login-password` 重新登入 |
| `403 Forbidden` / `denied: User ... is not authorized to perform: ecr:...` | IAM 政策或儲存庫政策缺少該動作 | 加入 `ecr:BatchGetImage`、`ecr:GetDownloadUrlForLayer`、`ecr:BatchCheckLayerAvailability`（拉取）或上傳相關動作（推送） |
| `helm push` 失敗並顯示 `name unknown` / 找不到儲存庫 | 儲存庫名稱與 `charts/CHART_NAME` 不符 | 推送前先建立 `charts/web-api` |
| `tag invalid: The image tag ... already exists ... cannot be overwritten` | 標籤不可變性 | 提升 chart 的 `version` 或映像標籤 |
| Pod 處於 `ImagePullBackOff` | 節點角色缺少 ECR 權限、映像被生命週期規則刪除、區域錯誤、缺少 VPC 端點 | `kubectl describe pod`；檢查端點與生命週期規則 |
| 私有叢集中拉取映像卡住 | 沒有 S3 gateway 端點，映像層下載逾時 | 將 S3 gateway 端點加入節點的路由表 |
| Pull through cache 首次拉取時回傳找不到 | 缺少上游憑證或沒有通往上游的路由 | 檢查 Secrets Manager secret 與網絡路徑 |
| ap-southeast-1 中缺少映像 | 在設定複寫之前推送 | 執行複寫回填或重新推送 |
| `UPGRADE FAILED: another operation is in progress` | Helm release 卡住，並非 registry 問題 | 見 [Amazon EKS 上的 Helm](/docs/cloud/aws/containers-eks/helm-on-eks) |
| 成功拉取後出現 `CrashLoopBackOff` 或 `Pending` | 應用程式或排程問題 | 見 [Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods) |

## 常見陷阱

| 陷阱 | 為何有害 | 修正方法 |
| --- | --- | --- |
| 在生產環境使用 `latest` | 部署與回滾無法重現 | 不可變的版本標籤或 digest |
| 生命週期規則過快刪除舊版本 | 回滾因 `ImagePullBackOff` 失敗 | 保留足夠涵蓋回滾時間範圍的已標籤版本 |
| 期望 Pod Identity 授權映像拉取 | Kubelet 使用節點角色 | 將拉取權限授予節點角色 |
| 忘記 S3 gateway 端點 | 私有子網中映像層下載失敗 | 加入 S3 gateway 端點 |
| Chart 儲存庫名稱與 chart 不符 | `helm push` 失敗 | 儲存庫 `charts/CHART_NAME` |
| 期望現有映像會被複寫 | 只有新推送的映像會被複寫 | 複寫回填 |
| 節點直接從 Docker Hub 拉取 | 受速率限制且沒有掃描 | Pull through cache 規則 |

## 生產環境檢查清單

- [ ] 映像與 chart 使用不同的儲存庫，並由 Terraform 建立。
- [ ] 已啟用標籤不可變性（只在需要時設定排除）；部署固定版本或 digest。
- [ ] 生命週期政策保留足夠回滾的版本，並讓未標籤映像過期。
- [ ] 已啟用帶持續重新掃描的增強掃描；結果已傳送到警報。
- [ ] 已設定映像簽署與叢集內驗證。
- [ ] 為 Docker Hub、ECR Public 及其他上游設定 pull through cache 規則。
- [ ] 從 ap-east-1 複寫到 ap-southeast-1，並為現有映像執行回填。
- [ ] 兩個區域都為私有節點設定 VPC 端點（`ecr.api`、`ecr.dkr`、S3 gateway）。
- [ ] 已審查跨帳戶存取的儲存庫與 registry 政策。
- [ ] CI 經由 OIDC 以限定範圍的角色推送；節點只有拉取權限。

## 參考資料

- [What is Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/what-is-ecr.html)
- [Pushing a Helm chart to an Amazon ECR private repository](https://docs.aws.amazon.com/AmazonECR/latest/userguide/push-oci-artifact.html)
- [Private registry authentication in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/registry_auth.html)
- [Using Amazon ECR images with Amazon EKS](https://docs.aws.amazon.com/AmazonECR/latest/userguide/ECR_on_EKS.html)
- [Preventing image tags from being overwritten](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-tag-mutability.html)
- [Automate the cleanup of images with lifecycle policies](https://docs.aws.amazon.com/AmazonECR/latest/userguide/LifecyclePolicies.html)
- [Scan images for software vulnerabilities](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-scanning.html)
- [Sync an upstream registry with pull through cache](https://docs.aws.amazon.com/AmazonECR/latest/userguide/pull-through-cache.html)
- [Private image replication in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/replication.html)
- [Signing an image stored in an Amazon ECR private repository](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-signing.html)
- [Amazon ECR interface VPC endpoints (AWS PrivateLink)](https://docs.aws.amazon.com/AmazonECR/latest/userguide/vpc-endpoints.html)
- [Amazon ECR service quotas](https://docs.aws.amazon.com/AmazonECR/latest/userguide/service-quotas.html)
- [Creating an Amazon ECR private repository to store images](https://docs.aws.amazon.com/AmazonECR/latest/userguide/repository-create.html)
- [Creating a lifecycle policy for a repository in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/lp_creation.html)
- [Creating a lifecycle policy preview in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/lpp_creation.html)
- [Configuring enhanced scanning for images in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-scanning-enhanced-enabling.html)
- [Configuring private image replication in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/registry-settings-configure.html)
- [Creating a pull through cache rule in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/pull-through-cache-creating-rule.html)
- [Setting a private repository policy statement in Amazon ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/set-repository-policy.html)
- [Helm: Use OCI-based registries](https://helm.sh/docs/topics/registries/)
- [Terraform: aws_ecr_repository](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_repository)
- [Terraform: aws_ecr_lifecycle_policy](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_lifecycle_policy)
- [Terraform: aws_ecr_replication_configuration](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_replication_configuration)
- [Terraform: aws_ecr_pull_through_cache_rule](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_pull_through_cache_rule)
- [Amazon ECR pricing](https://aws.amazon.com/ecr/pricing/)
