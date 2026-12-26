---
sidebar_position: 2
description: 我如何用 AWS Certificate Manager 為 ap-east-1 的 CloudFront、負載平衡器及 API Gateway 申請、驗證、續期及監察 TLS 憑證。
author: ShigureDD
tags:
  - AWS
  - ACM
  - TLS
  - Certificates
  - Terraform
keywords:
  - AWS Certificate Manager
  - ACM
  - DNS 驗證
  - Route 53
  - AWS Private CA
  - 憑證續期
  - DaysToExpiry
  - Terraform
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS Certificate Manager (ACM)

這是我在 AWS 上處理 TLS 憑證的方法：ACM 為工作負載前面的負載平衡器、CloudFront distribution 及 API Gateway 自訂網域簽發並續期公開憑證，Route 53 存放 DNS 驗證記錄，CloudWatch 及 EventBridge 則在憑證快將到期時通知我。同一套設定的邊緣部分見 [CloudFront、WAF 及 S3](/docs/cloud/aws/networking-edge/cloudfront-waf-s3)。

已於 2026 年 12 月對照官方文件核實。

## 何時使用 ACM，何時不用

適合使用 ACM 的情況：

- TLS 端點是[整合服務](https://docs.aws.amazon.com/acm/latest/userguide/acm-services.html)：Elastic Load Balancing、CloudFront、API Gateway、App Runner、Amplify、Cognito、Elastic Beanstalk、OpenSearch Service、Network Firewall、Nitro Enclaves，或透過 AWS Controllers for Kubernetes (ACK) 使用的 EKS。
- 你想要公開憑證，又不想按張付費，也不想自己跑續期工作。
- 你需要為內部服務建立私有 PKI，並準備好營運 AWS Private CA。

需要三思的情況：

- 憑證必須放在 EC2 執行個體、內部部署伺服器或你自行管理的容器上。可匯出的公開憑證現已涵蓋這種情況（見下文），但每次續期後的部署都要由你負責。
- 你需要有效期比 ACM 上限更長的憑證（公開憑證為 198 日）。
- 你的網域只能在 Route 53 私有託管區域中解析。ACM 無法驗證私有託管區域。

## 公開憑證與私有憑證

| | 公開憑證 | 私有憑證 |
| --- | --- | --- |
| 簽發者 | Amazon Trust Services，受瀏覽器信任 | 你自己的 AWS Private CA |
| 驗證 | DNS、電郵或 HTTP（網域擁有權） | 不需要，CA 屬於你 |
| 有效期 | 198 日 | 由你決定（短期模式上限 7 日） |
| 憑證本身的價錢 | 無額外收費 | Private CA 月費加每張憑證費用（見定價頁） |
| 典型用途 | 面向互聯網的端點 | 服務之間的 TLS、mTLS、內部主機名稱 |

[AWS Private CA](https://docs.aws.amazon.com/privateca/latest/userguide/ca-usage-mode.html) 有兩種 CA 使用模式：

- **通用（General-purpose）**：憑證可設任何有效期，按每個 CA 每月收費，另加分級的每張憑證費用。
- **短期憑證（Short-lived certificate）**：憑證有效期最長 7 日，CA 月費較低，而且由於憑證很快到期，不需要撤銷基礎設施。

[Private CA 定價頁](https://aws.amazon.com/private-ca/pricing/)列出目前的月費、按比例計費規則，以及每個區域第一個 CA 的 30 日免費試用。透過 ACM 申請的私有憑證只要僅用於整合服務便免費；一旦匯出，便會產生 Private CA 的憑證費用。

## 各部分如何配合

```mermaid
flowchart LR
  R53["Route 53 public zone example.com"]
  subgraph USE1["us-east-1"]
    C1["ACM cert www.example.com"]
    CF["CloudFront distribution"]
  end
  subgraph APE1["ap-east-1"]
    C2["ACM cert api.example.com"]
    ALB["Application Load Balancer"]
    EB["EventBridge rule"]
    CW["CloudWatch alarm DaysToExpiry"]
  end
  SNS["SNS topic for on-call"]
  C1 -- "DNS validation CNAME" --> R53
  C2 -- "DNS validation CNAME" --> R53
  C1 --> CF
  C2 --> ALB
  C2 -. "Approaching Expiration event" .-> EB
  C2 -. "metric" .-> CW
  EB --> SNS
  CW --> SNS
```

:::warning 區域
憑證只能附加到同一區域的資源。CloudFront 及 edge-optimized API Gateway 端點要求憑證位於 **us-east-1**。香港的 ALB、NLB 或 Regional API Gateway 自訂網域則需要位於 **ap-east-1** 的憑證。ACM 及 AWS Private CA 在 ap-east-1（香港，需選擇加入的區域）及 ap-southeast-1（新加坡）均有端點。
:::

## 網域驗證

ACM 支援三種[驗證方法](https://docs.aws.amazon.com/acm/latest/userguide/domain-ownership-validation.html)：

- **DNS 驗證**（我所用的）：ACM 為每個網域名稱提供一條 CNAME。加入一次後，只要憑證仍在使用而 CNAME 仍然存在，ACM 便會持續續期。使用 Route 53 時，主控台或 Terraform 可以替你建立記錄。
- **電郵驗證**：批准電郵會寄往網域的管理地址。AWS 會在 2027 年內逐步停用新公開憑證及續期的電郵驗證，而且已不再使用 WHOIS 聯絡地址。請用 `UpdateCertificateOptions` API 把現有憑證改為 DNS 驗證。
- **HTTP 驗證**：只適用於 CloudFront 使用的憑證，亦不支援萬用字元名稱。

等待驗證的申請會在 72 小時後逾時。如果 DNS 中的 CNAME 鏈超過 8 層，[DNS 驗證](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html)便會失敗。

## 受管續期及阻礙續期的原因

當憑證[符合受管續期資格](https://docs.aws.amazon.com/acm/latest/userguide/managed-renewal.html)時，ACM 會自動續期：

- 已關聯 AWS 服務，或自簽發或上次續期後曾經匯出的公開憑證。
- 透過 ACM 申請、已關聯服務或曾經匯出的私有憑證。

不符合資格：直接用 Private CA `IssueCertificate` API 簽發的憑證、匯入的憑證，以及已經到期的憑證。透過 ACM ACME 端點簽發的憑證由你的 ACME 客戶端續期，不屬受管續期。

我實際遇過的兩個阻礙：

1. **驗證 CNAME 被刪除。** 有人清理區域內「不明」的記錄，下一次續期便失敗。
2. **憑證未被使用。** 沒有附加到任何資源（亦未匯出）的憑證不會續期。如果你在建立負載平衡器之前很久便建立憑證，就會中招。

## 可匯出的公開憑證

自 2025 年 6 月起，你可以連同私密金鑰[匯出公開憑證](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html)，在任何地方使用，例如 EC2 或你自行營運的 Kubernetes ingress。

- 必須在申請憑證時啟用匯出，之後無法再開啟。2025 年 6 月 17 日之前建立的憑證無法匯出。
- 可匯出憑證使用 DNS 驗證，有效期同樣是 198 日。
- ACM 會在到期前 45 日續期，但你必須自行取得並部署續期後的憑證。
- 此功能[推出](https://aws.amazon.com/about-aws/whats-new/2025/06/aws-certificate-manager-public-certificates-use-anywhere/)時匯出按網域收費；[目前的定價頁](https://aws.amazon.com/certificate-manager/pricing/)列明公開憑證（包括匯出的憑證）無額外收費，而 `ExportCertificate` API 在每個帳戶每月免費額度以上才收費。

## 更短的有效期

CA/Browser Forum 通過了 [Ballot SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/)，由 2026 年 3 月至 2029 年 3 月分階段縮短公開 TLS 憑證的最長有效期，最終為 47 日。ACM 已經以 198 日有效期簽發公開憑證。對於附加到 AWS 服務並以 DNS 驗證的憑證，由於 ACM 會自動續期，較短的有效期不會有影響。受影響的是匯出及匯入的憑證，你自己的部署流程必須跟上更頻密的續期。Private CA 憑證不受 CA/Browser Forum 規則約束。

## 匯入第三方憑證

你可以從其他 CA [匯入](https://docs.aws.amazon.com/acm/latest/userguide/import-certificate.html)憑證並附加到整合服務。ACM 永遠不會為匯入的憑證續期，你必須在到期前重新匯入。匯入的憑證仍會發出 Approaching Expiration 事件及 `DaysToExpiry` 指標，我就是靠這些來追蹤。

## 以 Terraform 逐步設定

以下 Terraform 僅作示例，目標為 hashicorp/aws provider v6。使用前請先審閱。

### 1. 兩個區域的 provider

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

# Default Region for the workload
provider "aws" {
  region = "ap-east-1"
}

# CloudFront certificates must live in us-east-1
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
}

data "aws_route53_zone" "public" {
  name         = "example.com"
  private_zone = false
}
```

Provider v6 亦在 `aws_acm_certificate` 及 `aws_acm_certificate_validation` 上接受逐個資源設定的 `region` 參數，所以第二個 provider 區塊並非必要。我保留 alias，因為審閱時區域一目了然。

### 2. ap-east-1 ALB 使用的區域憑證

```hcl
resource "aws_acm_certificate" "api" {
  domain_name               = "api.example.com"
  subject_alternative_names = ["api-v2.example.com"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Name = "api-example-com"
  }
}

resource "aws_route53_record" "api_validation" {
  for_each = {
    for dvo in aws_acm_certificate.api.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.record]
  ttl             = 300
  type            = each.value.type
  zone_id         = data.aws_route53_zone.public.zone_id
}

resource "aws_acm_certificate_validation" "api" {
  certificate_arn         = aws_acm_certificate.api.arn
  validation_record_fqdns = [for record in aws_route53_record.api_validation : record.fqdn]
}
```

在 HTTPS listener 引用 `aws_acm_certificate_validation.api.certificate_arn`，listener 便會等到憑證簽發後才建立。

#### 主控台步驟 {#console-request-regional-certificate}

1. 在 https://console.aws.amazon.com/acm/home 開啟 ACM 主控台，並把區域選擇器設為 Asia Pacific (Hong Kong)，即 ap-east-1。
2. 選擇 **Request a certificate**（申請憑證）。
3. 在 **Domain names** 區段輸入 `api.example.com`。選擇 **Add another name to this certificate**，再輸入 `api-v2.example.com`。
4. 在 **Validation method** 區段選擇 **DNS validation**。
5. **Key algorithm** 區段保留預設值。在 **Tags** 加入鍵 `Name`，值為 `api-example-com`。
6. 選擇 **Request**。新憑證的狀態顯示為 **Pending validation**。
7. 在憑證清單中選擇 **Certificate ID**。在 **Domains** 區段選擇 **Create records in Route 53**，再選擇 **Create records**。橫幅會顯示 **Successfully created DNS records**。
8. 等待狀態變為 **Issued**。狀態可能維持 **Pending validation** 最多 30 分鐘。之後 **Domains** 中每個名稱的狀態會顯示 **Success**。

Terraform 不會知道在主控台建立的憑證或驗證記錄。每張憑證只用一種工具管理，或先把主控台建立的資源匯入 Terraform state，才以程式碼管理。

### 3. us-east-1 中 CloudFront 使用的憑證

```hcl
resource "aws_acm_certificate" "web" {
  provider          = aws.us_east_1
  domain_name       = "www.example.com"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "web_validation" {
  for_each = {
    for dvo in aws_acm_certificate.web.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.record]
  ttl             = 300
  type            = each.value.type
  zone_id         = data.aws_route53_zone.public.zone_id
}

resource "aws_acm_certificate_validation" "web" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.web.arn
  validation_record_fqdns = [for record in aws_route53_record.web_validation : record.fqdn]
}
```

Route 53 是全球服務，所以驗證記錄不需要 alias。

#### 主控台步驟 {#console-request-cloudfront-certificate}

1. 在 https://console.aws.amazon.com/acm/home 開啟 ACM 主控台，並把區域選擇器設為 US East (N. Virginia)，即 us-east-1。CloudFront 只提供此區域的憑證。
2. 選擇 **Request a certificate**。在 **Domain names** 區段輸入 `www.example.com`。
3. 在 **Validation method** 區段選擇 **DNS validation**，然後選擇 **Request**。
4. 選擇 **Certificate ID**。在 **Domains** 區段選擇 **Create records in Route 53**，再選擇 **Create records**。由於 Route 53 是全球服務，記錄會寫入同一個 `example.com` 公開區域。
5. 在 CloudFront 分發設定中選取憑證之前，先確認狀態為 **Issued**。

### 4. 選用：可匯出的憑證

```hcl
resource "aws_acm_certificate" "vm" {
  domain_name       = "vm.example.com"
  validation_method = "DNS"

  options {
    export = "ENABLED"
  }

  lifecycle {
    create_before_destroy = true
  }
}
```

Provider 文件中 `export` 的說明仍提到額外收費；目前的收費模式請以 ACM 定價頁為準。

#### 主控台步驟 {#console-request-exportable-certificate}

1. 在 https://console.aws.amazon.com/acm/home 開啟 ACM 主控台，並把區域選擇器設為 Asia Pacific (Hong Kong)，即 ap-east-1。
2. 選擇 **Request a certificate**。在 **Domain names** 區段輸入 `vm.example.com`。
3. 勾選 **Enable export** 選項。提出申請後便不能再啟用。
4. 在 **Validation method** 區段選擇 **DNS validation**，然後選擇 **Request**。按區域憑證的做法，以 **Create records in Route 53** 完成驗證。
5. 狀態變為 **Issued** 後，選擇 **List certificates**，並勾選該憑證的核取方塊。選擇 **More actions**，再選擇 **Export**。亦可在憑證詳細資料頁直接選擇 **Export**。
6. 輸入並確認私密金鑰的密碼短語（passphrase）。下載或複製 .pem 憑證檔案。
7. 私密金鑰須像其他機密一樣妥善保存。每次續期都需要重新匯出及重新部署。

### 5. 到期警報及 EventBridge 規則

```hcl
resource "aws_sns_topic" "cert_alerts" {
  name = "acm-certificate-alerts"
}

# DaysToExpiry is published per certificate in the certificate's Region
resource "aws_cloudwatch_metric_alarm" "api_days_to_expiry" {
  alarm_name          = "acm-api-example-com-days-to-expiry"
  namespace           = "AWS/CertificateManager"
  metric_name         = "DaysToExpiry"
  dimensions          = { CertificateArn = aws_acm_certificate.api.arn }
  statistic           = "Minimum"
  period              = 86400
  evaluation_periods  = 1
  threshold           = 30
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.cert_alerts.arn]
}

resource "aws_cloudwatch_event_rule" "acm_expiry" {
  name = "acm-certificate-events"
  event_pattern = jsonencode({
    source = ["aws.acm"]
    "detail-type" = [
      "ACM Certificate Approaching Expiration",
      "ACM Certificate Renewal Action Required",
      "ACM Certificate Expired"
    ]
  })
}

resource "aws_cloudwatch_event_target" "acm_expiry_sns" {
  rule = aws_cloudwatch_event_rule.acm_expiry.name
  arn  = aws_sns_topic.cert_alerts.arn
}
```

SNS topic 亦需要 topic policy，允許 `events.amazonaws.com` 及 `cloudwatch.amazonaws.com` 發佈。由於 ACM 把事件發送到憑證所在區域的預設 event bus，CloudFront 憑證需要在 us-east-1 重複建立規則及警報。

#### 主控台步驟 {#console-expiry-alarm-eventbridge}

以下步驟先把區域選擇器設為 Asia Pacific (Hong Kong)，即 ap-east-1。之後在 US East (N. Virginia)，即 us-east-1，為 CloudFront 憑證重複一次。

建立 SNS topic。

1. 開啟 Amazon SNS 主控台。在導覽窗格選擇 **Topics**，然後選擇 **Create topic**。
2. 在 **Details** 區段的 **Type** 選擇 **Standard**。**Name** 輸入 `acm-certificate-alerts`。
3. 選擇 **Create topic**。

建立 `DaysToExpiry` 警報。

1. 在 https://console.aws.amazon.com/cloudwatch/ 開啟 CloudWatch 主控台。在導覽窗格選擇 **Alarms**、**All alarms**，然後選擇 **Create alarm**。
2. 選擇 **Select Metric**。在搜尋方塊輸入 `DaysToExpiry`。逐層選擇結果直至出現指標清單，然後勾選 `api.example.com` 的 `CertificateArn` 核取方塊。
3. 選擇 **Graphed metrics** 分頁。**Statistic** 選擇 Minimum，**Period** 選擇 1 day。選擇 **Select metric**。
4. 在 **Specify metric and conditions** 頁面的 **Conditions** 下，把 **Whenever metric is** 設為低於閾值，並在 **than...** 輸入 30。
5. 選擇 **Additional configuration**。把 **Datapoints to alarm** 設為 1 out of 1。**Missing data treatment** 選擇把缺漏資料視為違反閾值（breaching）的選項，與 Terraform 一致。選擇 **Next**。
6. 在 **Notification** 下，為 ALARM 狀態選取 `acm-certificate-alerts` topic。選擇 **Next**。
7. 輸入名稱 `acm-api-example-com-days-to-expiry`，然後選擇 **Next**。在 **Preview and create** 下選擇 **Create alarm**。

建立 EventBridge 規則。

1. 在 https://console.aws.amazon.com/events/ 開啟 EventBridge 主控台。在導覽窗格選擇 **Event buses**。選擇預設 event bus，然後選擇 **Rules**。
2. 選擇 **Create rule**，然後選擇 **Advanced Builder**。
3. **Name** 輸入 `acm-certificate-events`。**Event bus** 選取 **AWS default event bus**。**Rule type** 選擇 **Rule with an event pattern**。選擇 **Next**。
4. **Event source** 選擇 **AWS events or EventBridge partner events**。在 **Creation method** 區段選擇 **Custom pattern (JSON editor)**，並把以下模式貼到 **Event pattern**。

   ```json
   {
     "source": ["aws.acm"],
     "detail-type": [
       "ACM Certificate Approaching Expiration",
       "ACM Certificate Renewal Action Required",
       "ACM Certificate Expired"
     ]
   }
   ```

5. 可選擇以範例事件執行 **Test pattern**。選擇 **Next**。
6. **Target type** 選取 **AWS service**。在 **Select a target** 選擇 SNS topic 目標（未經目前主控台核實），並選取 `acm-certificate-alerts`。選擇 **Next**。
7. 視需要加入標籤，然後選擇 **Next**。檢視規則後選擇 **Create rule**。

Topic 仍然需要上文所述的存取政策。如警報或事件一直沒有送達，請先檢查此政策。

### 對應的 AWS CLI（示例）

```bash
# Request a DNS-validated certificate in Hong Kong
aws acm request-certificate \
  --region ap-east-1 \
  --domain-name api.example.com \
  --subject-alternative-names api-v2.example.com \
  --validation-method DNS

# Read the validation CNAME and the renewal status
aws acm describe-certificate \
  --region ap-east-1 \
  --certificate-arn arn:aws:acm:ap-east-1:111122223333:certificate/EXAMPLE-ID \
  --query "Certificate.{Status:Status,Renewal:RenewalEligibility,Validation:DomainValidationOptions}"

# List certificates that will expire soon
aws acm list-certificates --region ap-east-1 --certificate-statuses ISSUED
```

#### 主控台步驟 {#console-view-certificate-status}

1. 在 https://console.aws.amazon.com/acm/ 開啟 ACM 主控台，區域選擇器設為 Asia Pacific (Hong Kong)，即 ap-east-1。清單顯示每張憑證的 **Domain name**、**Type**、**Status**、**In use?** 及 **Renewal eligibility**。
2. 選擇 **Certificate ID** 開啟詳細資料。
3. 檢查 **Status**（應為 **Issued**）、**Domains** 中每個名稱的 **Status**（應為 **Success**）、**In use?**、**Renewal eligibility**、**Renewal status** 及 **Not after**。
4. **Domains** 區段亦會顯示每個名稱的驗證 CNAME。續期失敗時，把它與 Route 53 中的記錄比對。
5. 把區域選擇器切換至 US East (N. Virginia)，即 us-east-1，查看 CloudFront 憑證。主控台只列出所選區域的憑證。

## 配額

摘自 [ACM 配額頁](https://docs.aws.amazon.com/acm/latest/userguide/acm-limits.html)，以每個帳戶每個區域計：

| 配額 | 預設值 |
| --- | --- |
| ACM 憑證（已到期及已撤銷的會計算在內；Private CA 簽發及 ACME 憑證除外） | 2,500 |
| 每年簽發的 ACM 憑證（過去 365 日） | 5,000 |
| 匯入的憑證 | 2,500 |
| 每年匯入的憑證（過去 365 日） | 5,000 |
| 每張 ACM 憑證的網域名稱數目 | 10（可申請提高至 100） |
| 每張 ACME 憑證的網域名稱數目 | 100（固定） |
| ACME 端點 | 50 |
| Private CA | 200 |
| 每個 CA 的私有憑證（整個生命週期） | 1,000,000 |

API 操作亦有每秒速率配額；在盤點腳本中請分批呼叫 `DescribeCertificate`。

## 費用注意事項

- 公開憑證無額外收費，不論用於整合服務、匯出，或透過 ACME 協定簽發（[定價](https://aws.amazon.com/certificate-manager/pricing/)）。
- 每個帳戶每月有 ACME API 呼叫及 `ExportCertificate` API 呼叫的免費額度，超出後按每 10,000 次呼叫收費。大規模自動匯出之前請先查看定價頁。
- Amazon N2 憑證（用於 mTLS 及其他非瀏覽器客戶端）按每個網域每次簽發或續期收費。
- 選用的 ACM 方案（Essentials 及 Pro）在 AWS Organizations 層級設定，提供整個組織的盤點及憑證操作。簽發及續期憑證不需要任何方案。
- 昂貴的部分是 AWS Private CA：每個 CA 的月費（短期模式較低）加上每張憑證費用。請點算每個區域的 CA 數目。

## 安全最佳實踐

- 優先使用 DNS 驗證，並保護驗證 CNAME（Route 53 變更權限、由 IaC 擁有）。
- 加入 CAA 記錄，允許 `amazon.com`、`amazontrust.com`、`awstrust.com` 或 `amazonaws.com` 其中之一，萬用字元名稱則使用 `issuewild`（[CAA 指引](https://docs.aws.amazon.com/acm/latest/userguide/setup.html#setup-caa)）。
- 在 IAM 中限制 `acm:ExportCertificate`；匯出的憑證包含私密金鑰。
- 盡可能使用具體名稱而非萬用字元；萬用字元金鑰一旦外洩，便涵蓋該層所有子網域。
- 為公開憑證保持啟用憑證透明度（certificate transparency）記錄，以便發現意料之外的簽發。

## 監察及疑難排解

- **`DaysToExpiry`**：命名空間 `AWS/CertificateManager`，維度 `CertificateArn`，每張憑證每日發佈兩次，直至到期（[指標](https://docs.aws.amazon.com/acm/latest/userguide/cloudwatch-metrics.html)）。
- **EventBridge 事件**（[支援的事件](https://docs.aws.amazon.com/acm/latest/userguide/supported-events.html)）：`ACM Certificate Approaching Expiration` 每日發送，私有及匯入的憑證由到期前 45 日開始，公開憑證由到期前 30 日開始（可用 `PutAccountConfiguration` 調整）。自動續期失敗時會觸發 `ACM Certificate Renewal Action Required`。另外亦會發佈 `ACM Certificate Expired`（不適用於匯入的憑證）、`ACM Certificate Available` 及 `ACM Certificate Revoked`。
- **AWS Config 規則** [`acm-certificate-expiration-check`](https://docs.aws.amazon.com/config/latest/developerguide/acm-certificate-expiration-check.html)：標示在 `daysToExpiration` 日內到期的憑證（預設 14）。適合作為整個組織的合規視圖；見[稽核與合規](/docs/cloud/aws/monitoring-governance/audit-compliance)。
- **續期狀態**：`describe-certificate` 會顯示 `RenewalEligibility` 及 `RenewalSummary`，告訴你哪個網域驗證失敗。

一般的儀表板及警報路由見 [CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch)。

## 常見陷阱

| 陷阱 | 徵狀 | 解決方法 |
| --- | --- | --- |
| 憑證在錯誤的區域 | CloudFront 或 ALB 下拉選單中找不到憑證 | CloudFront 需要 us-east-1；區域服務需要同一區域（ap-east-1） |
| CAA 記錄阻擋 Amazon | 申請因 CAA 錯誤失敗 | 在 CAA 中允許 `amazon.com`（或其他 Amazon CA 網域），萬用字元使用 `issuewild` |
| 誤解萬用字元範圍 | `*.example.com` 不涵蓋 `example.com` 或 `a.b.example.com` | 把頂點網域加為 SAN；更深層級另行申請 |
| 驗證 CNAME 被刪除 | 出現 Renewal Action Required 事件，隨後到期 | 還原 CNAME 並以 IaC 管理 |
| 憑證未附加 | 沒有續期，憑證到期 | 附加憑證，未使用則刪除 |
| 仍在使用電郵驗證 | 續期要等人點擊連結 | 在 2027 年停用前改為 DNS 驗證 |
| 匯入的憑證 | 不會自動續期 | 追蹤 `DaysToExpiry` 並準時重新匯入 |
| 匯出的憑證 | ACM 已續期但仍部署著舊憑證 | 在 `ACM Certificate Available` 事件後自動匯出及部署 |
| 只有私有託管區域 | 驗證一直未能完成 | 在公開區域建立驗證記錄 |

## 生產環境檢查清單

- [ ] 每張憑證都使用 DNS 驗證，而其 CNAME 由 IaC 管理。
- [ ] CloudFront 憑證位於 us-east-1；區域憑證與資源同在 ap-east-1 或 ap-southeast-1。
- [ ] CAA 記錄允許 Amazon CA 網域。
- [ ] 每個 `aws_acm_certificate` 都設定了 `create_before_destroy`。
- [ ] 每個存放憑證的區域都有 `DaysToExpiry` 警報及 EventBridge 規則。
- [ ] 匯入及匯出的憑證有負責人及已記錄的續期流程。
- [ ] 已刪除未使用的憑證。
- [ ] 已限制 `acm:ExportCertificate`。
- [ ] 已對照定價頁檢視 Private CA 的數目及模式。

## 參考資料

- [What is AWS Certificate Manager?](https://docs.aws.amazon.com/acm/latest/userguide/acm-overview.html)
- [Services integrated with ACM](https://docs.aws.amazon.com/acm/latest/userguide/acm-services.html)
- [Validating domain ownership](https://docs.aws.amazon.com/acm/latest/userguide/domain-ownership-validation.html)
- [DNS validation](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html)
- [Request a public certificate](https://docs.aws.amazon.com/acm/latest/userguide/acm-public-certificates.html)
- [Export a public certificate](https://docs.aws.amazon.com/acm/latest/userguide/export-public-certificate.html)
- [View certificate details](https://docs.aws.amazon.com/acm/latest/userguide/gs-acm-describe.html)
- [List certificates managed by ACM](https://docs.aws.amazon.com/acm/latest/userguide/gs-acm-list.html)
- [Managed certificate renewal](https://docs.aws.amazon.com/acm/latest/userguide/managed-renewal.html)
- [Exportable public certificates](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html)
- [Importing certificates into ACM](https://docs.aws.amazon.com/acm/latest/userguide/import-certificate.html)
- [ACM quotas](https://docs.aws.amazon.com/acm/latest/userguide/acm-limits.html)
- [Supported EventBridge events for ACM](https://docs.aws.amazon.com/acm/latest/userguide/supported-events.html)
- [ACM CloudWatch metrics](https://docs.aws.amazon.com/acm/latest/userguide/cloudwatch-metrics.html)
- [Create a CloudWatch alarm based on a static threshold](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ConsoleAlarms.html)
- [Creating EventBridge rules using the Advanced Builder](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-create-rule-wizard.html)
- [Creating an Amazon SNS topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-topic.html)
- [Setting up ACM, including CAA records](https://docs.aws.amazon.com/acm/latest/userguide/setup.html#setup-caa)
- [AWS Config rule acm-certificate-expiration-check](https://docs.aws.amazon.com/config/latest/developerguide/acm-certificate-expiration-check.html)
- [Choosing a certificate for an API Gateway custom domain](https://docs.aws.amazon.com/apigateway/latest/developerguide/how-to-specify-certificate-for-custom-domain-name.html)
- [AWS Private CA usage modes](https://docs.aws.amazon.com/privateca/latest/userguide/ca-usage-mode.html)
- [ACM endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/acm.html)
- [AWS Certificate Manager pricing](https://aws.amazon.com/certificate-manager/pricing/)
- [AWS Private CA pricing](https://aws.amazon.com/private-ca/pricing/)
- [What's New: ACM public certificates you can use anywhere (June 2025)](https://aws.amazon.com/about-aws/whats-new/2025/06/aws-certificate-manager-public-certificates-use-anywhere/)
- [CA/Browser Forum Ballot SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/)
- [Terraform aws_acm_certificate resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/acm_certificate)
- [Terraform aws_acm_certificate_validation resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/acm_certificate_validation)
