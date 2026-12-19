---
sidebar_position: 1
description: 在 S3 與應用程式前端配置 CloudFront，搭配 Origin Access Control、AWS WAF 託管規則、速率限制與合理的快取原則。
author: ShigureDD
tags:
  - AWS
  - CloudFront
  - WAF
  - S3
keywords:
  - Origin Access Control
  - OAC
  - AWS WAF
  - cache policy
  - Next.js static assets
  - invalidation
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# CloudFront + WAF + S3

這是我在 Next.js 網站與 CMS 所採用的邊緣架構：CloudFront 從 S3 提供靜態資產並將動態請求代理至 ALB 後端的應用程式，而 AWS WAF 會在流量到達兩者之前先行過濾。

```mermaid
flowchart LR
    U((Users)) --> WAF[AWS WAF web ACL]
    WAF --> CF[CloudFront distribution]
    CF -->|"/_next/static/*, /uploads/*"| S3[(S3 bucket - private)]
    CF -->|"default (*)"| ALB["ALB to app on EKS / ECS"]
```

## 1. 透過 Origin Access Control 保持 Bucket 私有

使用 **Origin Access Control (OAC)**（Origin Access Identity / OAI 的繼任者）。Bucket 維持完全私有（開啟 Block Public Access），僅允許你的 CloudFront Distribution 讀取：

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "cloudfront.amazonaws.com" },
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::my-site-assets/*",
    "Condition": {
      "StringEquals": {
        "AWS:SourceArn": "arn:aws:cloudfront::111122223333:distribution/EDFDVBD6EXAMPLE"
      }
    }
  }]
}
```

## 2. 快取行為（Cache behaviors）

| 路徑模式 | 來源（Origin） | 快取原則 | 備註 |
| --- | --- | --- | --- |
| `/_next/static/*` | S3 | 長 TTL（例如 `CachingOptimized`） | 檔名包含內容雜湊，可長時間快取 |
| `/uploads/*` | S3 | 長 TTL | CMS 媒體檔案；變更時於檔名加上版本號 |
| `/api/*` | ALB | `CachingDisabled` | 透過 Origin request policy 僅轉發必要 Header 與 Cookie |
| `*` (default) | ALB | 短 TTL 或停用 | HTML 頁面；遵循應用程式回傳的 `Cache-Control` |

- 僅轉發 Origin 真正需要的 Header、Cookie 與 Query string，每多轉發一個 Key 都會降低快取命中率。
- 部署後僅針對變更路徑執行快取失效：
  `aws cloudfront create-invalidation --distribution-id <id> --paths "/index.html" "/en/*"`。

## 3. AWS WAF

:::warning 區域限制
給 CloudFront 使用的 Web ACL 必須在 **us-east-1** 以 `CLOUDFRONT` scope 建立，即使其餘基礎設施位於其他區域（例如 `ap-east-1`）亦同。
:::

實用的初始規則組合：

1. `AWSManagedRulesAmazonIpReputationList`：封鎖已知惡意 IP。
2. `AWSManagedRulesCommonRuleSet`：OWASP 類型防護。建議先以 **Count** 模式上線並檢查誤判（大型 CMS 表單送出常觸發 `SizeRestrictions_BODY`）。
3. `AWSManagedRulesKnownBadInputsRuleSet`：防範 Log4j 類型等已知惡意 Payload。
4. 在敏感路徑（登入、OTP、搜尋）設定依 IP 計數的**速率限制規則（Rate-based rule）**。

開啟 WAF 日誌（傳送至 CloudWatch Logs、S3 或 Firehose），依據真實流量數據微調規則。

計費提示：WAF 預設按 Web ACL、規則數量及每百萬請求計費。CloudFront [固定費率方案（flat-rate pricing plans）](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)則將 WAF 與 DDoS 防護納入單一月費，並要求 Distribution 必須關聯 Web ACL。

## 4. 鎖定 Origin 存取來源

如果攻擊者能直接連線至 ALB，CloudFront 就形同虛設：

- 僅允許來自 AWS 託管前綴清單 `com.amazonaws.global.cloudfront.origin-facing` 的 ALB 入站流量。
- 在 CloudFront 加入秘密自訂 Header，並在 ALB Listener 規則中驗證該 Header。
- 或者完全不讓 ALB 暴露於公網：使用 [CloudFront VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)，CloudFront 可直接連線至私有子網中的內部 ALB。

## 檢查清單

- [ ] Bucket 設為私有、已設定 OAC 且開啟 Block Public Access
- [ ] 含雜湊的靜態資產設定長快取；HTML 設定短快取或不快取
- [ ] WAF 建立於 `us-east-1`，託管規則先以 Count 模式觀察再切換為 Block
- [ ] 驗證／OTP 端點已設定速率限制規則
- [ ] ALB 僅可透過 CloudFront 存取
- [ ] 全站 HTTPS（CloudFront 使用的 ACM 憑證同樣位於 `us-east-1`）

## 參考資料

- [限制存取 Amazon S3 來源（Origin Access Control）](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)
- [限制存取 Application Load Balancer](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/restrict-access-to-load-balancer.html)
- [以 CloudFront VPC Origins 限制存取](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)
- [CloudFront 邊緣伺服器位置與 IP 範圍](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/LocationsOfEdgeServers.html)
- [以快取政策控制快取鍵](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/controlling-the-cache-key.html)
- [CloudFront 使用 SSL/TLS 憑證的要求](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html)
- [CloudFront 固定費率定價方案](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
- [AWS WAF 託管規則群組清單](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html)
- [AWS WAF 速率型規則陳述式](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)
