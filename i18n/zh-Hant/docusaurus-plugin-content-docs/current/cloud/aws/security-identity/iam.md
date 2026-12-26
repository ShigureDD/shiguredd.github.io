---
sidebar_position: 1
description: AWS IAM 實戰指南，涵蓋主體、政策結構、評估邏輯、角色與臨時憑證、工作負載身分、IAM Access Analyzer、Terraform，以及 ap-east-1 與 ap-southeast-1 的區域注意事項。
author: ShigureDD
tags:
  - AWS
  - IAM
  - Security
  - Identity
  - Terraform
keywords:
  - AWS IAM
  - IAM policy
  - least privilege
  - IAM roles
  - STS
  - GitHub Actions OIDC
  - IAM Access Analyzer
  - permissions boundary
  - SCP
  - RCP
last_update:
  date: 2026/12/18 GMT+8
  author: ShigureDD
---

# AWS IAM：身分、政策與最小權限

AWS Identity and Access Management（IAM）為每一次 AWS API 呼叫回答兩個問題：
**誰在呼叫**（身分驗證）以及**是否允許這個操作**（授權）。每個請求都會依據四件事評估：
*誰*（主體）、*做什麼*（動作）、*哪個資源*，以及*在什麼條件下*（來源網絡、MFA、標籤、區域等）。

以下幾個特性決定了你使用 IAM 的方式：

- **IAM 是全域服務。** 使用者、角色與政策不綁定任何區域。IAM API 只有一個位於美國東部（維吉尼亞北部）的端點，因此 IAM 呼叫一律送往 `us-east-1`
  （[條件鍵參考](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)）。
- **IAM 免費。** AWS 不額外收取 IAM 費用（[IAM FAQs](https://aws.amazon.com/iam/faqs/)）。但部分建構在其上的功能需要付費，例如 IAM Access Analyzer 的未使用存取分析器與內部存取分析器（見第 8 節）。
- **預設一律拒絕。** 只有當某個政策明確允許、且沒有任何政策明確拒絕時，請求才會被允許。

這篇是我當初在多帳戶環境中釐清 IAM 時最希望手邊有的參考資料。所有範例都使用預留值（帳戶 `123456789012`、`my-app`、`my-bucket-example`），以及我工作上使用的區域：預設的 **ap-east-1（香港）** 與 **ap-southeast-1（新加坡）**。
這些角色可套用到的 Lambda 實作範例，請參考
[使用 Terraform 建置 Go + AWS Lambda + API Gateway](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)。
我查證過的所有來源都列在[參考資料](#參考資料)。

## 1. 主體：誰可以發出請求

| 主體 | 說明 | 使用時機 |
| --- | --- | --- |
| 根使用者（Root user） | 建立帳戶時產生的身分，對該帳戶擁有完整且無法被 IAM 限制的存取權。 | 僅用於少數必須由它執行的任務。請嚴加保護（第 2 節）。 |
| IAM 使用者 | 具有密碼和/或存取金鑰的長期身分。 | 最後手段，只用於真正需要長期憑證的情境。 |
| IAM 群組 | 共用政策的 IAM 使用者集合，本身不是主體。 | 整理那些無法避免的 IAM 使用者。 |
| IAM 角色 | 擁有權限但沒有長期憑證的身分。信任政策允許的對象可以擔任它並取得臨時憑證。 | 工作負載、跨帳戶存取、聯合身分的使用者。 |
| 聯合身分 | 來自外部 IdP（IAM Identity Center、SAML 2.0、OIDC）的使用者，透過擔任角色取得臨時憑證。 | 所有人員存取。 |
| 服務主體 | 代表你執行操作的 AWS 服務，例如 `lambda.amazonaws.com` 或 `ec2.amazonaws.com`。 | 出現在角色信任政策與以資源為基礎的政策中。 |

AWS 自己的最佳實務方向非常明確
（[IAM 最佳實務](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)）：

- **人員**應透過身分提供者聯合登入，並取得**臨時憑證**。實務上就是使用 IAM Identity Center（搭配其內建目錄或 Entra ID、Okta 等外部 IdP）與權限集（permission sets），而不是 IAM 使用者。
- **工作負載**應使用 **IAM 角色**與臨時憑證：執行個體設定檔、Lambda 執行角色、ECS 任務角色、EKS Pod Identity、CI 的 OIDC 聯合，以及供 AWS 外部伺服器使用的 IAM Roles Anywhere。
- **帶有存取金鑰的 IAM 使用者**是例外。如果非用不可，請輪換金鑰、嚴格限縮範圍，並監控最後使用資訊。

:::tip IAM Identity Center 的區域注意事項
IAM Identity Center 在 ap-east-1 與 ap-southeast-1 皆可使用。ap-east-1 是**選擇加入區域（opt-in Region）**：如果你把 Identity Center 執行個體部署在那裡，每個成員帳戶也都必須啟用 ap-east-1，而且該區域的 Identity Center 電子郵件會透過亞太（首爾）的 Amazon SES 寄送。ap-southeast-1 預設即啟用，並在當地寄送電子郵件
（[Identity Center 區域](https://docs.aws.amazon.com/singlesignon/latest/userguide/regions.html)）。
如果你的組織尚未在所有帳戶啟用香港區域，新加坡會是較簡單的 Identity Center 主區域。從那裡登入的使用者仍然可以操作 ap-east-1 的資源，只要每個目標帳戶都已啟用香港區域即可。
:::

## 2. 根使用者

根使用者可以在其帳戶內做任何事，IAM 政策無法限制它（SCP 可以限制成員帳戶的根使用者）。請只把它當作緊急備用（break-glass）身分。

- **MFA 為強制要求。** AWS 於 2024 年 5 月開始要求 AWS Organizations 管理帳戶的根使用者使用 MFA，2024 年 6 月擴大到獨立帳戶的根使用者（同時支援 FIDO2 passkey），並自 2025 年春季起，對尚未採用集中式根存取的客戶延伸至成員帳戶
  （[AWS Security Blog，2024 年 11 月 15 日](https://aws.amazon.com/blogs/security/secure-by-design-aws-enhances-centralized-security-controls-as-mfa-requirements-expand/)）。
  IAM 使用者指南目前載明根使用者預設強制使用 MFA
  （[根使用者](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html)）。
- **優先使用 passkey 或安全金鑰。** AWS 建議根使用者採用抗網路釣魚的 FIDO2 驗證器
  （[為根使用者啟用 MFA](https://docs.aws.amazon.com/IAM/latest/UserGuide/enable-mfa-for-root.html)）。
  根使用者與每個 IAM 使用者最多可註冊八個任意類型的 MFA 裝置
  （[IAM 中的 MFA](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_mfa.html)），
  所以請註冊一個備用裝置。
- **絕對不要建立根使用者存取金鑰。** 如果已經存在，請刪除。

### 成員帳戶的集中式根存取

自 2024 年 11 月 15 日起，組織可以集中管理根存取
（[AWS News Blog](https://aws.amazon.com/blogs/aws/centrally-managing-root-access-for-customers-using-aws-organizations/)）。
此功能不另收費。啟用後，你可以移除成員帳戶的根密碼、存取金鑰、簽署憑證與 MFA 裝置，而透過 AWS Organizations 新建立的帳戶預設沒有根憑證。

當你需要在成員帳戶執行只有根使用者能做的操作時，從管理帳戶或 IAM 委派管理員帳戶呼叫 `sts:AssumeRoot`。工作階段的範圍由任務政策（`TaskPolicyArn`）限定，最長 900 秒
（[AssumeRoot API](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRoot.html)）。
支援的任務包括稽核或刪除根憑證、允許密碼復原，以及解除鎖定拒絕所有人的 S3 儲存貯體政策或 SQS 佇列政策。

在管理帳戶中啟用
（[啟用集中式根存取](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-enable-root-access.html)）：

```powershell
aws organizations enable-aws-service-access --service-principal iam.amazonaws.com
aws iam enable-organizations-root-credentials-management
aws iam enable-organizations-root-sessions
```

#### 主控台步驟 {#console-enable-centralized-root-access}

請登入管理帳戶。IAM 是全域服務，因此不需要使用區域選擇器。

1. 前往 https://console.aws.amazon.com/iam/ 開啟 IAM 主控台。
2. 在導覽窗格中選擇 **Root access management**（根存取管理），然後選擇 **Enable**。
   若頁面顯示 **Root access management is disabled**，請先在 AWS Organizations 中為 IAM 啟用受信任存取。這一步相當於 `enable-aws-service-access`。
3. 在 Capabilities to enable 區段中，勾選 **Root credentials management** 與 **Privileged root actions in member accounts**。兩者分別對應上方的兩個 `aws iam` 指令。
4. （選用）輸入 **Delegated administrator**（委派管理員）的帳戶 ID。AWS 建議使用專門負責安全或管理的帳戶。
5. 選擇 **Enable**。再次開啟 **Root access management**，確認兩項功能皆已啟用。

## 3. 政策的結構

IAM 政策是由一個或多個陳述式（statement）組成的 JSON 文件
（[政策元素](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements.html)）：

| 元素 | 用途 |
| --- | --- |
| `Version` | 政策語言版本。一律使用目前版本 `"2012-10-17"`（[Version](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_version.html)）。省略時會退回不支援政策變數的舊版本。 |
| `Statement` | 單一陳述式或陳述式陣列。 |
| `Sid` | 陳述式的選用標籤，便於審查與查閱日誌。 |
| `Effect` | `Allow` 或 `Deny`。 |
| `Action` / `NotAction` | API 動作，例如 `s3:GetObject`，可使用萬用字元。 |
| `Resource` / `NotResource` | 陳述式套用的 ARN。 |
| `Condition` | 選用條件，使用運算子（`StringEquals`、`ArnLike`、`IpAddress`、`Bool` 等）與條件鍵。 |
| `Principal` | 僅出現在以資源為基礎的政策與信任政策中，表示陳述式套用的對象。 |

:::warning 小心使用 NotAction
`"Effect": "Allow"` 搭配 `NotAction` 會允許**除列出項目以外的所有動作**，包括日後才推出的服務動作。AWS 警告這可能授予超出預期的權限（[NotAction](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_notaction.html)）。
`NotAction` 最適合搭配 `"Effect": "Deny"` 使用，例如在區域限制中豁免全域服務。
:::

### 最小權限範例

這個以身分為基礎的政策讓部署角色只能列出單一儲存貯體中的一個前綴，並且只能讀寫 `deploy/` 底下的物件：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListDeployPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::my-bucket-example",
      "Condition": {
        "StringLike": {
          "s3:prefix": ["deploy/*"]
        }
      }
    },
    {
      "Sid": "ReadWriteDeployObjects",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::my-bucket-example/deploy/*"
    }
  ]
}
```

注意兩種資源形式：`s3:ListBucket` 套用於儲存貯體 ARN，而物件動作套用於 `bucket/key` ARN。把兩者混用，是「看起來正確」的 S3 政策仍然回傳 `AccessDenied` 最常見的原因。

### 實用的條件鍵

以下都是記載於[條件鍵參考](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)的全域條件鍵：

- **`aws:PrincipalOrgID`**：比對呼叫者的 AWS Organizations ID，例如 `o-exampleorgid`。在以資源為基礎的政策中，這比逐一列出帳戶 ID 好維護得多，而且會自動涵蓋新帳戶。
- **`aws:SourceVpce`**：要求請求必須經由特定的 VPC 端點。適合「這個儲存貯體只能從我們的 VPC 存取」的情境。
- **`aws:SourceIp`**：只適用於公有 IP 範圍，而且請求經由 VPC 端點時**不會出現**。在服務對服務的呼叫中，網絡相關內容會被遮蔽，因此針對此鍵的 `Deny` 可能會擋住代表你執行操作的 AWS 服務，除非你用 `aws:PrincipalIsAWSService` 將它們排除。請謹慎使用，私有流量請優先使用 `aws:SourceVpce` 或 `aws:VpcSourceIp`。
- **`aws:RequestedRegion`**：限制可以呼叫的區域。請記得 IAM 與其他全域服務一律在 `us-east-1` 被呼叫，所以一刀切地「拒絕 ap-east-1 與 ap-southeast-1 以外的所有操作」會讓 IAM 失效，除非你用 `NotAction` 豁免全域服務。
- **`aws:MultiFactorAuthPresent`**：使用長期存取金鑰簽署的請求**不會帶有**這個鍵。AWS 建議使用 `BoolIfExists` 而非 `Bool`；例如
  `"Effect": "Deny"` 搭配 `"BoolIfExists": {"aws:MultiFactorAuthPresent": "false"}`，
  即可拒絕所有未經 MFA 驗證的請求。
- **`aws:PrincipalTag/key`** 與 **`aws:ResourceTag/key`**：屬性型存取控制（ABAC）的基礎，當主體標籤與資源標籤相符時才授予存取
  （[ABAC](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction_attribute-based-access-control.html)）。

一個能讓全域服務正常運作的區域防護規則如下（可作為 SCP 或以身分為基礎的政策）：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideApprovedRegions",
      "Effect": "Deny",
      "NotAction": [
        "iam:*",
        "organizations:*",
        "sts:*",
        "support:*",
        "cloudfront:*",
        "route53:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": ["ap-east-1", "ap-southeast-1"]
        }
      }
    }
  ]
}
```

上面的豁免清單只是示意用的起點，並非完整的全域服務清單。附加到 OU 之前，請先針對你自己的工作負載測試。

## 4. 政策類型

IAM 支援多種政策類型
（[IAM 中的政策與權限](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html)）。
最重要的區別是：有些政策會**授予**權限，有些只會**限制**權限上限。

| 政策類型 | 附加對象 | 授予或限制 | 說明 |
| --- | --- | --- | --- |
| AWS 受管政策 | 使用者、群組、角色 | 授予 | 由 AWS 維護。方便，但通常比實際需要的範圍更廣。 |
| 客戶受管政策 | 使用者、群組、角色 | 授予 | 可重複使用且有版本管理。預設首選。 |
| 內嵌政策 | 單一使用者、群組或角色 | 授予 | 隨身分一併刪除。適合嚴格的一對一關係。 |
| 以資源為基礎的政策 | 資源（S3 儲存貯體、KMS 金鑰、SQS 佇列、角色信任政策等） | 授予 | 具有 `Principal`。不必擔任角色即可授予跨帳戶存取的方式。 |
| 權限邊界 | 使用者或角色 | 限制 | 限定以身分為基礎的政策所能授予的上限，本身不授予任何權限（[權限邊界](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html)）。 |
| 服務控制政策（SCP） | 組織根、OU 或帳戶 | 限制主體 | 從不授予權限。不影響管理帳戶與服務連結角色（[SCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html)）。 |
| 資源控制政策（RCP） | 組織根、OU 或帳戶 | 限制資源 | 從不授予權限。於 2024 年 11 月 13 日推出，最初支援 S3、STS、KMS、SQS 與 Secrets Manager，之後支援的服務持續增加（[RCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html)）。 |
| 工作階段政策 | 擔任角色或聯合登入時傳入 | 限制 | 工作階段取得的是角色政策與工作階段政策的交集。 |
| 存取控制清單（ACL） | 部分資源，例如 S3 儲存貯體與物件 | 授予 | 舊式機制，非 JSON 格式。AWS 建議 S3 保持停用 ACL（[S3 Object Ownership](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html)）。 |

SCP 與 RCP 是互補的資料邊界（data perimeter）工具。SCP 回答「**我的主體**能做什麼」，RCP 回答「誰能碰**我的資源**」，例如「`o-exampleorgid` 以外的主體都不得讀取此 OU 中的任何 S3 儲存貯體」。RCP 需要在 AWS Organizations 啟用所有功能，不適用於管理帳戶中的資源，也不會限制服務連結角色。

## 5. AWS 如何評估請求

規則出自[政策評估邏輯](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html)：

1. **預設為隱含拒絕。**（根使用者是例外：它擁有完整存取權，但在成員帳戶中仍可被 SCP 限制。）
2. **任何適用政策中的明確 `Deny` 優先。** 沒有任何東西能推翻它。
3. 每一個適用的*限制型*政策（RCP、SCP、權限邊界、工作階段政策）都必須允許該動作。其中任何一個缺少允許，即為隱含拒絕。
4. 在同一個帳戶內，以身分為基礎的政策**或**以資源為基礎的政策**任一**有 `Allow` 就足夠。兩個例外：角色信任政策與 KMS 金鑰政策必須明確允許該主體。

```mermaid
flowchart TD
    Start["Request arrives: start with implicit deny"] --> ExplicitDeny{"Explicit Deny in any applicable policy?"}
    ExplicitDeny -->|Yes| Deny["Deny"]
    ExplicitDeny -->|No| RCP{"RCPs allow? (if in an organization)"}
    RCP -->|No| Implicit["Implicit deny"]
    RCP -->|Yes| SCP{"SCPs allow? (if in an organization)"}
    SCP -->|No| Implicit
    SCP -->|Yes| RBP{"Resource-based policy allows?"}
    RBP -->|Yes| Allow["Allow"]
    RBP -->|No| IBP{"Identity-based policy allows?"}
    IBP -->|No| Implicit
    IBP -->|Yes| PB{"Permissions boundary allows? (if set)"}
    PB -->|No| Implicit
    PB -->|Yes| SP{"Session policy allows? (if used)"}
    SP -->|No| Implicit
    SP -->|Yes| Allow
```

這是簡化後的單一帳戶流程。有一個細節：當以資源為基礎的政策指定的是角色 ARN（而非特定的角色工作階段）時，權限邊界與工作階段政策仍會限制最終結果。

**跨帳戶請求更加嚴格。** 呼叫端帳戶中的以身分為基礎的政策，**以及**資源所在帳戶中的以資源為基礎的政策（或角色信任政策），兩者都必須允許該動作。呼叫端的 SCP 與資源端的 RCP 依然適用
（[跨帳戶評估](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html)）。

## 6. 角色與臨時憑證

角色有兩個彼此獨立的政策：

- **信任政策**（角色上的以資源為基礎的政策）：**誰**可以擔任這個角色。
- **權限政策**（以身分為基礎）：擔任角色後**能做什麼**。

當受信任的主體呼叫 `sts:AssumeRole` 時，AWS STS 會回傳會過期的存取金鑰 ID、私密存取金鑰與工作階段權杖。重要限制出自
[IAM 與 STS 配額](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html)與
[使用角色](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use.html)：

- 角色的最長工作階段時間可設定為 1 到 12 小時（預設 1 小時）。
- `DurationSeconds` 最低可設為 900 秒（15 分鐘）。
- **角色鏈結**（用一個角色的憑證去擔任另一個角色）會將工作階段限制為 1 小時，與角色的最長設定無關。
- 工作階段政策最多 2,048 個字元，外加最多 10 個受管政策 ARN。

### 跨帳戶角色範例

角色位於帳戶 `123456789012`。信任政策允許另一個帳戶（以 `TOOLING_ACCOUNT_ID` 表示）中的 CI 角色擔任它，但僅限來自你的組織內部：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowToolingCiRole",
      "Effect": "Allow",
      "Principal": {
        "AWS": "arn:aws:iam::TOOLING_ACCOUNT_ID:role/my-app-ci"
      },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": {
          "aws:PrincipalOrgID": "o-exampleorgid"
        }
      }
    }
  ]
}
```

工具帳戶中的 CI 角色也需要一個以身分為基礎的政策，允許對 `arn:aws:iam::123456789012:role/my-app-deployer` 執行 `sts:AssumeRole`。接著：

```powershell
aws sts assume-role `
  --role-arn arn:aws:iam::123456789012:role/my-app-deployer `
  --role-session-name my-app-deploy `
  --duration-seconds 900 `
  --region ap-east-1
```

務必確認你最後取得的是哪個身分：

```powershell
aws sts get-caller-identity --region ap-east-1
```

#### 主控台步驟 {#console-create-cross-account-role}

請登入帳戶 `123456789012`。IAM 是全域服務，因此不需要使用區域選擇器。**AWS account** 角色類型只提供 **Require external ID** 與 **Require MFA** 選項，因此請改用 **Custom trust policy**（自訂信任政策），才能保留 `aws:PrincipalOrgID` 條件。

1. 前往 https://console.aws.amazon.com/iam/ 開啟 IAM 主控台。
2. 在導覽窗格中選擇 **Roles**（角色），然後選擇 **Create role**。
3. 選擇 **Custom trust policy** 角色類型。
4. 在 **Custom trust policy** 區段中貼上上方的信任政策，並把 `TOOLING_ACCOUNT_ID` 換成實際的工具帳戶 ID。
5. 處理政策驗證產生的安全性警告、錯誤或一般警告，然後選擇 **Next**。
6. 選擇部署角色需要的權限政策，例如依照第 3 節最小權限範例建立的客戶受管政策。選擇 **Next**。
7. 在 **Role name** 輸入 `my-app-deployer`。（選用）輸入 **Description**。
8. 檢查 **Step 1: Select trusted entities** 區段，然後選擇 **Create role**。
9. 登入工具帳戶，選擇 **Roles**，再選擇 `my-app-ci`。在 **Permissions** 分頁選擇 **Add permissions**，然後選擇 **Create inline policy**。選擇 **JSON** 選項，允許對 `arn:aws:iam::123456789012:role/my-app-deployer` 執行 `sts:AssumeRole`。選擇 **Next**，輸入政策名稱，再選擇 **Create policy**。
10. 在 CI 工作中執行上方的 `aws sts assume-role` 與 `aws sts get-caller-identity` 指令。受信任的主體是 CI 角色，因此應在 CI 中測試。

若要改從主控台測試，信任政策必須同時信任一個能登入主控台的主體。該主體在導覽列選擇自己的使用者名稱，再選擇 **Switch role**。在 **Switch Role** 頁面輸入 `123456789012` 與 `my-app-deployer`，然後選擇 **Switch Role**。根使用者無法切換角色。

### 混淆代理人（confused deputy）問題

如果你讓第三方（或 AWS 服務）在你的帳戶中執行操作，請確保它不會被誘騙去替其他人執行操作
（[混淆代理人](https://docs.aws.amazon.com/IAM/latest/UserGuide/confused-deputy.html)）：

- **第三方角色：** 在信任政策中以 `sts:ExternalId` 條件鍵要求外部 ID。由廠商為每位客戶提供唯一的值
  （[第三方存取](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html)）。
  外部 ID 長度可為 2 到 1,224 個字元。
- **AWS 服務主體：** 在以資源為基礎的政策中加入 `aws:SourceArn` 和/或 `aws:SourceAccount`（或 `aws:SourceOrgID`），讓服務只能為你的資源執行操作。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::VENDOR_ACCOUNT_ID:root" },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": { "sts:ExternalId": "my-app-unique-external-id" }
      }
    }
  ]
}
```

### STS 端點、選擇加入區域與 ap-east-1

這正是香港與新加坡不同的地方
（[STS 區域](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html)、
[選擇加入區域](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)）：

- **ap-east-1 是選擇加入區域**，預設停用。`sts.ap-east-1.amazonaws.com` 只有在帳戶啟用該區域後才會生效。**ap-southeast-1** 預設即啟用，`sts.ap-southeast-1.amazonaws.com` 開箱即可使用。
- **請使用區域 STS 端點。** 送往全域端點（`sts.amazonaws.com`）的請求，現在對於預設啟用的區域會在該區域內處理，但 ap-east-1 這類選擇加入區域除外，這些請求會在 `us-east-1` 處理。AWS CLI v2 已經使用區域端點；SDK 的設定為 `sts_regional_endpoints` / `AWS_STS_REGIONAL_ENDPOINTS`
  （[SDK 參考](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)）。
- **全域端點的工作階段權杖。** 預設情況下，全域端點核發的權杖只在預設啟用的區域有效，因此**在香港無法使用**。區域端點核發的權杖則在所有區域都有效。如果某些東西必須繼續使用全域端點，請將帳戶切換為第 2 版權杖（較長、在所有區域都有效）
  （[在區域中管理 STS](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_enable-regions.html)）：

```powershell
aws iam set-security-token-service-preferences --global-endpoint-token-version v2Token
```

#### 主控台步驟 {#console-sts-token-version}

此設定套用於整個帳戶。IAM 是全域服務，因此不需要使用區域選擇器。你需要一個允許 `iam:SetSecurityTokenServicePreferences` 的政策。

1. 前往 https://console.aws.amazon.com/iam/ 開啟 IAM 主控台。
2. 在導覽窗格中選擇 **Account settings**（帳戶設定）。
3. 在 **Security Token Service (STS)** 區段中找到 **Session Tokens from the STS endpoints**。**Global endpoint** 項目顯示「Valid only in AWS Regions enabled by default」。選擇 **Change**。
4. 在 **Change region compatibility** 對話方塊中選擇 **All AWS Regions**，然後選擇 **Save changes**。
5. 確認 **Global endpoint** 項目不再顯示「Valid only in AWS Regions enabled by default」。第 2 版權杖較長，請檢查任何會儲存工作階段權杖的系統。

- **跨帳戶進入 ap-east-1：** 當你擔任角色後呼叫 ap-east-1，擁有該角色的帳戶也必須已啟用 ap-east-1。

## 7. 工作負載身分

為每個工作負載配置專屬角色，並讓平台負責提供臨時憑證。

| 工作負載 | 機制 | 說明 |
| --- | --- | --- |
| EC2 | 執行個體設定檔 | 要求使用 IMDSv2（`HttpTokens=required`）。預設情況下，執行個體同時接受 IMDSv1 與 IMDSv2（[IMDS](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html)）。 |
| Lambda | 執行角色 | 授予函式存取 AWS 服務的權限，例如 CloudWatch Logs（[執行角色](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html)）。 |
| ECS | 任務角色與任務執行角色 | **任務角色**：你的應用程式碼可以呼叫什麼（[任務角色](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html)）。**任務執行角色**：ECS/Fargate 代理程式從 ECR 拉取映像檔、將日誌送到 CloudWatch Logs 以及取得機密所需的權限（[任務執行角色](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)）。不要把兩者合併。 |
| EKS | EKS Pod Identity（或 IRSA） | AWS 建議盡可能使用 EKS Pod Identity。IRSA 對 EKS Anywhere、ROSA 與 EC2 上的自建 Kubernetes 仍然重要（[EKS 服務帳戶](https://docs.aws.amazon.com/eks/latest/userguide/service-accounts.html)、[Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)）。 |
| GitHub Actions | OIDC 聯合 | 不需儲存金鑰，見下文。 |
| 地端或其他雲端 | IAM Roles Anywhere | 用你的 CA 所簽發的 X.509 憑證交換臨時憑證（[Roles Anywhere](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)）。 |

在既有執行個體上強制使用 IMDSv2：

```powershell
aws ec2 modify-instance-metadata-options `
  --instance-id i-0123456789abcdef0 `
  --http-tokens required `
  --region ap-east-1
```

### 主控台步驟 {#console-require-imdsv2}

要求使用 IMDSv2 之前，請先確認該執行個體的 `MetadataNoToken` CloudWatch 指標顯示零次 IMDSv1 呼叫。

1. 前往 https://console.aws.amazon.com/ec2/ 開啟 Amazon EC2 主控台。
2. 在導覽列的區域選擇器中選擇 Asia Pacific (Hong Kong) `ap-east-1`。位於新加坡的執行個體則選擇 Asia Pacific (Singapore) `ap-southeast-1`。
3. 在導覽窗格中選擇 **Instances**（執行個體），然後選取 `i-0123456789abcdef0`。
4. 選擇 **Actions**、**Instance settings**、**Modify instance metadata options**。
5. 在 **Instance metadata service** 選擇 **Enable**。在 **IMDSv2** 選擇 **Required**。
6. 選擇 **Save**。
7. 再次開啟 **Modify instance metadata options**，確認 **IMDSv2** 顯示 **Required**。

若 AWS Organizations 的宣告式政策（declarative policy）已設定中繼資料選項，帳戶內無論使用主控台或 CLI 都無法修改。

### 使用 OIDC 的 GitHub Actions

GitHub 會為每次工作流程執行簽發一個 OIDC 權杖；AWS STS 透過 `sts:AssumeRoleWithWebIdentity` 將它交換為角色憑證
（[GitHub 文件](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)）。
信任政策必須檢查：

- `token.actions.githubusercontent.com:aud` 等於 `sts.amazonaws.com`（使用官方 action 時），以及
- `token.actions.githubusercontent.com:sub` 符合儲存庫與分支或環境。
  沒有 `sub` 條件的話，**任何** GitHub 儲存庫都能擔任你的角色。

:::warning[GitHub 有兩種主體格式]
在 github.com 上，2026 年 7 月 15 日之後建立的儲存庫，以及在該日期之後重新命名或轉移的儲存庫，會使用內嵌擁有者 ID 與儲存庫 ID 的**不可變**主體格式：
`repo:OWNER@OWNER-ID/REPO@REPO-ID:ref:refs/heads/main`。在該日期之前建立的儲存庫，除非組織或儲存庫選擇加入，否則會沿用舊版的 `repo:OWNER/REPO:ref:refs/heads/main` 格式。GitHub Enterprise Server 不使用不可變格式
（[GitHub OIDC 參考文件](https://docs.github.com/en/actions/reference/security/oidc)）。

請精確比對你的儲存庫實際送出的格式。針對舊版格式撰寫的信任政策，在儲存庫重新命名、轉移或選擇加入之後就會失效。如果需要萬用字元（例如對 `repo:example-org@123456/my-app@456789:ref:refs/heads/release/*` 使用 `StringLike`），擁有者與儲存庫這兩段必須保持精確，絕不要讓萬用字元取代 ID 或儲存庫名稱。這些 ID 就是 GitHub REST API 中該儲存庫的 `owner.id` 與 `id` 欄位。
:::

你不再需要為 GitHub 維護憑證指紋（thumbprint）。AWS 會使用自己的受信任根 CA 程式庫驗證 JWKS 端點的 TLS 憑證，只有在無法驗證時才會退回使用指紋
（[OIDC 指紋](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc_verify-thumbprint.html)）。

工作流程端需要 `id-token: write` 與官方 action
（[configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials)，
目前為 v6）：

```yaml
name: deploy
on:
  push:
    branches: [main]

permissions:
  id-token: write   # required to request the OIDC token
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::123456789012:role/my-app-github-deploy
          aws-region: ap-east-1
      - run: aws sts get-caller-identity
```

為了強化供應鏈安全，可以考慮將 action 釘選到完整的 commit SHA，而不是標籤。
如果 `aws-region` 是 ap-east-1，該帳戶必須已啟用此區域。

## 8. IAM Access Analyzer

IAM Access Analyzer 把「誰能存取什麼」轉化為發現項目（findings）
（[什麼是 IAM Access Analyzer](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html)、
[定價](https://aws.amazon.com/iam/access-analyzer/pricing/)）：

| 功能 | 作用 | 費用 |
| --- | --- | --- |
| 外部存取分析器 | 找出公開分享或與信任區域外其他帳戶分享的資源。屬於區域性功能：在你使用的每個區域各建立一個（例如 ap-east-1 與 ap-southeast-1 都要）。 | 不另收費 |
| 內部存取分析器 | 找出組織內哪些角色與使用者可以存取選定的關鍵資源。於 2025 年 6 月 17 日發布，支援 S3 儲存貯體、DynamoDB 資料表與 RDS 快照（[AWS News Blog](https://aws.amazon.com/blogs/aws/verify-internal-access-to-critical-aws-resources-with-new-iam-access-analyzer-capabilities/)）。 | 付費，依每區域每月監控的資源數計費 |
| 未使用存取分析器 | 標示未使用的角色、存取金鑰、密碼與權限。角色與使用者是全域的，因此一個分析器即可涵蓋所有區域。 | 付費，依每月 IAM 角色或使用者數計費 |
| 政策驗證 | 依 IAM 語法與最佳實務檢查政策。 | 不另收費 |
| 自訂政策檢查 | `CheckNoNewAccess`、`CheckAccessNotGranted`、`CheckNoPublicAccess`：可在 CI 中執行的自動推理檢查（[自訂政策檢查](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-custom-policy-checks.html)）。 | 付費 |
| 政策產生 | 依據角色的 CloudTrail 活動產生初始政策（[政策產生](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-generation.html)）。 | 請見定價頁面 |

IAM 也會為使用者、角色、群組與政策提供**最後存取資訊**。服務層級資料的追蹤期間至少 400 天，近期活動約在四小時內顯示
（[最後存取資訊](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_last-accessed.html)）。
這是找出可以安全移除之權限的最快方法。

## 9. Terraform：附帶權限邊界的 GitHub OIDC 角色

以下範例建立 GitHub OIDC 提供者、一個信任政策限定於單一儲存庫與分支的部署角色、一個最小權限的權限政策，以及一個權限邊界。
目標為 AWS provider 6.x 系列（我查閱 [Terraform Registry](https://registry.terraform.io/providers/hashicorp/aws/latest) 時最新版本為 v6.75.0）。

:::note
此程式碼僅供示意，尚未在真實帳戶上以 `terraform plan` 驗證。使用前請檢查名稱、ARN 與條件。
:::

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

# One OIDC provider per account. For GitHub, AWS validates the TLS certificate
# with its trusted CA library, so thumbprint_list is optional.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "github_trust" {
  statement {
    sid     = "GitHubOidcMainBranch"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Never omit the sub condition. Keep only the format your repository emits:
    # immutable (created, renamed, or transferred after July 15, 2026, or opted in)
    # or legacy (older repositories). 123456 and 456789 are placeholder IDs.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:example-org@123456/my-app@456789:ref:refs/heads/main", # immutable
        # "repo:example-org/my-app:ref:refs/heads/main",             # legacy
      ]
    }
  }
}

# The boundary caps what any policy attached to the role can ever grant.
data "aws_iam_policy_document" "boundary" {
  statement {
    sid       = "AllowAppBucketOnly"
    effect    = "Allow"
    actions   = ["s3:ListBucket", "s3:GetObject", "s3:PutObject"]
    resources = [
      "arn:aws:s3:::my-bucket-example",
      "arn:aws:s3:::my-bucket-example/*",
    ]
  }

  statement {
    sid       = "DenyIamChanges"
    effect    = "Deny"
    actions   = ["iam:*"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "boundary" {
  name   = "my-app-deploy-boundary"
  policy = data.aws_iam_policy_document.boundary.json
}

resource "aws_iam_role" "github_deploy" {
  name                 = "my-app-github-deploy"
  assume_role_policy   = data.aws_iam_policy_document.github_trust.json
  permissions_boundary = aws_iam_policy.boundary.arn
  max_session_duration = 3600
}

data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "ListDeployPrefix"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::my-bucket-example"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["deploy/*"]
    }
  }

  statement {
    sid       = "ReadWriteDeployObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["arn:aws:s3:::my-bucket-example/deploy/*"]
  }
}

resource "aws_iam_policy" "deploy" {
  name   = "my-app-github-deploy"
  policy = data.aws_iam_policy_document.deploy.json
}

resource "aws_iam_role_policy_attachment" "deploy" {
  role       = aws_iam_role.github_deploy.name
  policy_arn = aws_iam_policy.deploy.arn
}
```

若要將角色限定於 GitHub 環境而非分支，請使用像 `repo:example-org@123456/my-app@456789:environment:production`（不可變格式）或 `repo:example-org/my-app:environment:production`（舊版格式）這樣的 `sub` 值，並為該環境設定必要的審核者。

### 主控台步驟 {#console-github-oidc-role}

以下步驟以手動方式建立相同的提供者、政策與角色。IAM 是全域服務，因此不需要使用區域選擇器。若這些資源已由 Terraform 管理，請勿在主控台修改。Terraform 會把這些變更視為漂移（drift），並在下一次 `terraform apply` 時還原。

建立 OIDC 提供者：

1. 前往 https://console.aws.amazon.com/iam/ 開啟 IAM 主控台。
2. 在導覽窗格中選擇 **Identity providers**（身分提供者），然後選擇 **Add provider**。
3. 在 **Configure provider** 選擇 **OpenID Connect**。
4. 在 **Provider URL** 輸入 `https://token.actions.githubusercontent.com`。在 **Audience** 輸入 `sts.amazonaws.com`。
5. 選擇 **Add provider**。每個帳戶中同一個提供者 URL 只能存在一次，若 IAM 回報已存在，請沿用既有的 GitHub 提供者。

建立權限邊界與權限政策：

6. 在導覽窗格中選擇 **Policies**（政策），然後選擇 **Create policy**。
7. 在 **Policy editor** 區段選擇 **JSON** 選項，貼上下方的邊界政策。處理所有驗證結果，然後選擇 **Next**。
8. 在 **Review and create** 頁面的 **Policy Name** 輸入 `my-app-deploy-boundary`。選擇 **Create policy**。
9. 以第 3 節的最小權限範例與名稱 `my-app-github-deploy` 重複步驟 6 至 8。該 JSON 授予的陳述式與 `data.aws_iam_policy_document.deploy` 相同。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowAppBucketOnly",
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetObject", "s3:PutObject"],
      "Resource": [
        "arn:aws:s3:::my-bucket-example",
        "arn:aws:s3:::my-bucket-example/*"
      ]
    },
    {
      "Sid": "DenyIamChanges",
      "Effect": "Deny",
      "Action": "iam:*",
      "Resource": "*"
    }
  ]
}
```

建立角色：

10. 在導覽窗格中選擇 **Roles**，然後選擇 **Create role**。
11. 選擇 **Custom trust policy** 角色類型，並在 **Custom trust policy** 區段貼上下方的信任政策。`sub` 值必須符合你的儲存庫實際發出的格式。
12. 處理所有驗證結果，然後選擇 **Next**。
13. 勾選 `my-app-github-deploy`。開啟 **Permissions boundary** 區段，選擇 **Use a permissions boundary to control the maximum role permissions**，再選取 `my-app-deploy-boundary`。選擇 **Next**。
14. 在 **Role name** 輸入 `my-app-github-deploy`。選擇 **Create role**。
15. 執行第 7 節的工作流程。信任政策相符時，`aws sts get-caller-identity` 步驟會印出 `assumed-role/my-app-github-deploy` 的 ARN。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "GitHubOidcMainBranch",
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:example-org@123456/my-app@456789:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

**Web identity** 受信任實體類型是另一種做法。它要求填寫 **Identity provider**、**Audience**、**GitHub organization**、**GitHub repository** 與 **GitHub branch**，後兩者留空時預設為萬用字元。請務必填寫，並對照儲存庫實際發出的格式檢查產生的 `sub` 條件。主控台會保留預設的 1 小時最長工作階段時間，與 `max_session_duration = 3600` 相同。

## 10. CLI 檢查（PowerShell）

以下是我除錯 IAM 時最常執行的 AWS CLI v2 指令。在 Windows PowerShell 中，內嵌 JSON 的引號處理是一場惡夢，所以請把政策放在檔案中，並以 `file://` 傳入。換行接續請使用反引號（backtick）。

```powershell
# Who am I? Run this first, every time.
aws sts get-caller-identity --region ap-east-1

# Validate a policy file against IAM grammar and best practices (no additional charge).
aws accessanalyzer validate-policy `
  --policy-type IDENTITY_POLICY `
  --policy-document file://policy.json `
  --region ap-east-1

# Would this role be allowed to do these actions on this object?
aws iam simulate-principal-policy `
  --policy-source-arn arn:aws:iam::123456789012:role/my-app-github-deploy `
  --action-names s3:PutObject s3:DeleteObject `
  --resource-arns arn:aws:s3:::my-bucket-example/deploy/app.zip `
  --query "EvaluationResults[].[EvalActionName,EvalDecision]" `
  --output table
```

`simulate-principal-policy` 會評估主體的以身分為基礎的政策、SCP 以及你提供的輸入。AWS 提醒模擬結果可能與實際環境不同，因此請把它當作快速的初步檢查，而不是取代實際呼叫測試
（[simulate-principal-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/iam/simulate-principal-policy.html)）。
`validate-policy` 接受 `IDENTITY_POLICY`、`RESOURCE_POLICY`、`SERVICE_CONTROL_POLICY` 與 `RESOURCE_CONTROL_POLICY`
（[validate-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/accessanalyzer/validate-policy.html)）。

### 主控台步驟 {#console-validate-and-simulate-policy}

IAM 是全域服務，因此不需要使用區域選擇器。

確認目前身分：

1. 選擇右上角導覽列上的使用者名稱。它通常顯示為 `username@account_ID_number_or_alias`，可看出目前的身分與帳戶。

驗證政策：

2. 前往 https://console.aws.amazon.com/iam/ 開啟 IAM 主控台。選擇 **Policies**，然後選擇 **Create policy**。若是既有的客戶受管政策，請選擇其名稱，再選擇 **Edit**。
3. 在政策編輯器中選擇 **JSON** 分頁，貼上 `policy.json` 的內容。
4. 在政策下方的政策驗證窗格中，檢視 **Security**、**Errors**、**Warnings** 與 **Suggestions** 分頁。每個分頁名稱都會顯示結果數量。選擇結果旁的 **Learn more**，即可查看成因與修正方式。
5. 若只需要檢查，請不要選擇 **Create policy** 直接離開。主控台會為受管政策以及使用者或角色的內嵌政策顯示這些結果，但不包括群組的內嵌政策。

模擬主體：

6. 在導覽窗格中選擇 **Policy simulator**（政策模擬器）。位於 https://policysim.aws.amazon.com/ 的獨立模擬器已不再維護。
7. 在 Principal mode 中選取角色 `my-app-github-deploy`。側邊面板會列出其附加的政策與權限邊界。
8. 加入動作 `s3:PutObject` 與 `s3:DeleteObject`，並輸入資源 ARN `arn:aws:s3:::my-bucket-example/deploy/app.zip`。
9. 執行模擬（not verified against the current console）。每一列結果會顯示允許、隱含拒絕或明確拒絕，並附上簡短說明。預期 `s3:PutObject` 為允許，`s3:DeleteObject` 為隱含拒絕。

在側邊面板中排除權限邊界並再次執行，即可判斷拒絕是否由邊界造成。若要在附加前測試草稿政策，請使用 Custom mode。自訂政策不會被儲存。

## 11. 常見陷阱

- **`"Action": "*"` 搭配 `"Resource": "*"`。** 這就是管理員權限。如果非得如此，先從 AWS 受管政策開始，再利用最後存取資訊與政策產生功能逐步縮小範圍。
- **長期存取金鑰出現在程式碼、CI 變數或筆電中。** 儲存庫裡出現 `AKIAIOSFODNN7EXAMPLE` 這類字串就是資安事件。請改用角色、OIDC 或 IAM Identity Center。
- **未使用的使用者、金鑰與角色不斷累積。** 檢視最後存取資訊或執行未使用存取分析器，然後刪除。
- **以資源為基礎的政策中出現 `"Principal": {"AWS": "*"}`**，卻沒有縮小範圍的條件（`aws:PrincipalOrgID`、`aws:SourceVpce` 等），會讓資源變成公開。外部存取分析的發現項目會標示出來。
- **GitHub OIDC 信任政策缺少 `sub` 條件。** GitHub 上的每個儲存庫都能擔任該角色。
- **`sub` 值使用了錯誤的 GitHub 格式。** 新建立、重新命名、轉移或已選擇加入的儲存庫會送出不可變的 `OWNER@OWNER-ID/REPO@REPO-ID` 主體，因此舊版格式的信任政策會拒絕它們。撰寫條件之前，先確認儲存庫使用哪一種格式。
- **過寬的 `iam:PassRole`。** 將角色傳遞給服務（EC2、Lambda、ECS）等於讓該服務以該角色的權限執行操作。請將 `iam:PassRole` 限定於特定角色 ARN，並盡可能搭配 `iam:PassedToService` 條件鍵（[PassRole](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)）。
- **忘記 ap-east-1 是選擇加入區域。** 在每個相關帳戶啟用該區域之前，STS、Identity Center 與跨帳戶呼叫進入香港都會失敗。除非切換為 v2 權杖，否則全域端點的工作階段權杖在那裡無效。
- **讓 IAM 失效的區域防護規則。** IAM 呼叫的 `aws:RequestedRegion` 一律是 `us-east-1`；請用 `NotAction` 豁免全域服務。
- **超出政策大小限制。** 受管政策上限為 6,144 個字元；內嵌政策的合計上限為 2,048（使用者）、5,120（群組）或 10,240（角色）個字元；角色信任政策預設為 2,048 個字元（可透過提高配額增加到 8,192）。一個角色預設最多可附加 20 個受管政策（[配額](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html)）。碰到這些上限，通常代表這個角色負責的事情太多了。
- **對 `aws:MultiFactorAuthPresent` 使用 `Bool`。** 長期金鑰的請求完全不含這個鍵；請使用 `BoolIfExists`。

## 12. 檢查清單

- [ ] 根使用者：已註冊 MFA（passkey 或安全金鑰）與備用裝置，且沒有存取金鑰。
- [ ] 多帳戶：已啟用集中式根存取，並移除成員帳戶的根憑證。
- [ ] 人員透過 IAM Identity Center 或外部 IdP 登入；不為人員建立 IAM 使用者。
- [ ] 每個工作負載都有專屬角色（執行個體設定檔、Lambda 執行角色、ECS 任務角色、EKS Pod Identity）；EC2 強制使用 IMDSv2。
- [ ] CI 使用帶有 `aud` 與 `sub` 條件的 OIDC 聯合；不儲存存取金鑰。
- [ ] 政策限定於特定動作與 ARN；不以 `Allow` 搭配 `NotAction`。
- [ ] 跨帳戶與第三方信任視情況使用 `aws:PrincipalOrgID`、`sts:ExternalId`、`aws:SourceArn` 或 `aws:SourceAccount`。
- [ ] 以 SCP 與 RCP 定義組織的防護規則與資料邊界。
- [ ] 在團隊可自行建立角色的地方套用權限邊界。
- [ ] 在你使用的每個區域（ap-east-1 與 ap-southeast-1）都建立外部存取分析器。
- [ ] 定期檢視未使用的存取（最後存取資訊或未使用存取分析器）。
- [ ] 在 CI 中以 `aws accessanalyzer validate-policy` 驗證政策。
- [ ] SDK 與工具使用區域 STS 端點；凡是用到 ap-east-1 的帳戶都已啟用該區域。

## 參考資料

- [What is IAM?](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction.html)
- [Security best practices in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)
- [AWS account root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html)
- [Enable MFA for the root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/enable-mfa-for-root.html)
- [AWS Multi-factor authentication in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_mfa.html)
- [Enable centralized root access for member accounts](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-enable-root-access.html)
- [Create a role using custom trust policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-custom.html)
- [Create a role to give permissions to an IAM user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-user.html)
- [Switch from a user to an IAM role (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_switch-role-console.html)
- [Adding and removing IAM identity permissions](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_manage-attach-detach.html)
- [Create IAM policies (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_create-console.html)
- [Create an OpenID Connect (OIDC) identity provider in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)
- [Create a role for OpenID Connect federation (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html)
- [Validate policies with IAM Access Analyzer](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-validation.html)
- [IAM policy testing with the IAM policy simulator](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_testing-policies.html)
- [How to simulate policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/policies_policy-simulator-how-to.html)
- [AssumeRoot API reference](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRoot.html)
- [IAM JSON policy elements reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements.html)
- [IAM JSON policy elements: Version](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_version.html)
- [IAM JSON policy elements: NotAction](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_notaction.html)
- [AWS global condition context keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)
- [Define permissions based on attributes with ABAC](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction_attribute-based-access-control.html)
- [Policies and permissions in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html)
- [Permissions boundaries for IAM entities](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html)
- [Service control policies (SCPs)](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html)
- [Resource control policies (RCPs)](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html)
- [Controlling ownership of objects and disabling ACLs for your bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html)
- [Policy evaluation logic: explicit and implicit denies](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html)
- [Cross-account policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html)
- [Methods to assume a role](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use.html)
- [IAM and AWS STS quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html)
- [The confused deputy problem](https://docs.aws.amazon.com/IAM/latest/UserGuide/confused-deputy.html)
- [Access to AWS accounts owned by third parties](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html)
- [Grant a user permissions to pass a role to an AWS service](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)
- [AWS STS Regions and endpoints](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html)
- [Manage AWS STS in an AWS Region](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_enable-regions.html)
- [Enable or disable AWS Regions in your account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [AWS STS Regionalized endpoints (SDKs and Tools Reference)](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)
- [IAM Identity Center Region availability](https://docs.aws.amazon.com/singlesignon/latest/userguide/regions.html)
- [Configure the Instance Metadata Service options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html)
- [Modify instance metadata options for existing instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)
- [Lambda execution role](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html)
- [Amazon ECS task IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html)
- [Amazon ECS task execution IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)
- [Grant Kubernetes workloads access to AWS using service accounts (EKS)](https://docs.aws.amazon.com/eks/latest/userguide/service-accounts.html)
- [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- [What is IAM Roles Anywhere?](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)
- [Obtain the thumbprint for an OIDC identity provider](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc_verify-thumbprint.html)
- [Using IAM Access Analyzer](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html)
- [IAM Access Analyzer custom policy checks](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-custom-policy-checks.html)
- [IAM Access Analyzer policy generation](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-generation.html)
- [Refine permissions using last accessed information](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_last-accessed.html)
- [IAM Access Analyzer pricing](https://aws.amazon.com/iam/access-analyzer/pricing/)
- [IAM FAQs](https://aws.amazon.com/iam/faqs/)
- [AWS CLI: accessanalyzer validate-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/accessanalyzer/validate-policy.html)
- [AWS CLI: iam simulate-principal-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/iam/simulate-principal-policy.html)
- [AWS CLI: iam set-security-token-service-preferences](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/iam/set-security-token-service-preferences.html)
- [AWS News Blog: Centrally managing root access (Nov 2024)](https://aws.amazon.com/blogs/aws/centrally-managing-root-access-for-customers-using-aws-organizations/)
- [AWS Security Blog: MFA requirements expand (Nov 2024)](https://aws.amazon.com/blogs/security/secure-by-design-aws-enhances-centralized-security-controls-as-mfa-requirements-expand/)
- [AWS What's New: Resource control policies (Nov 2024)](https://aws.amazon.com/about-aws/whats-new/2024/11/resource-control-policies-restrict-access-aws-resources/)
- [AWS News Blog: IAM Access Analyzer internal access findings (Jun 2025)](https://aws.amazon.com/blogs/aws/verify-internal-access-to-critical-aws-resources-with-new-iam-access-analyzer-capabilities/)
- [GitHub Docs: Configuring OpenID Connect in Amazon Web Services](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [GitHub Docs: OpenID Connect reference (immutable subject claims)](https://docs.github.com/en/actions/reference/security/oidc)
- [aws-actions/configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials)
- [Terraform Registry: AWS provider](https://registry.terraform.io/providers/hashicorp/aws/latest)
