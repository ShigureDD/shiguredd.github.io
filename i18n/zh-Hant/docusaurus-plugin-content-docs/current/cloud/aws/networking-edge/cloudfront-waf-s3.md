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

### 主控台步驟 {#console-origin-access-control}

CloudFront 是全球服務，其主控台不需要選擇區域。Bucket 則留在原本的區域。

1. 在 https://console.aws.amazon.com/s3/ 開啟 Amazon S3 主控台。在導覽窗格選擇 **General purpose buckets**，然後選擇 `my-site-assets`。確認 Block Public Access 已開啟，而 **Amazon S3 Object Ownership** 為 **Bucket owner enforced**，即新 Bucket 的預設值。OAC 需要此設定。
2. 在 https://console.aws.amazon.com/cloudfront/v4/home 開啟 CloudFront 主控台。在導覽窗格選擇 **Origin access**，然後選擇 **Create control setting**。
3. 在 **Details** 窗格的 **Name** 輸入 `my-site-assets-oac`。在 **Settings** 窗格保留 **Sign requests (recommended)**。在 **Origin type** 下拉選單選擇 S3。選擇 **Create**。
4. 在導覽窗格選擇 **Distributions**，然後選擇 `EDFDVBD6EXAMPLE`。在 **Origins** 分頁選取 S3 Origin，然後選擇 **Edit**。
5. **Origin access** 選擇 **Origin access control settings (recommended)**。在 **Origin access control** 下拉選單選擇 `my-site-assets-oac`。選擇 **Save changes**。
6. 回到 S3 主控台的 `my-site-assets`。在 **Permissions** 分頁的 **Bucket policy** 下選擇 **Edit**。把上方的 JSON 貼到 **Policy**，然後選擇 **Save changes**。
7. 等待 Distribution 的 **Last modified** 由 **Deploying** 變為日期。然後確認可經 Distribution 網域載入物件，而直接請求 S3 物件 URL 會傳回 403。

OAC 只適用於 S3 Bucket 端點。設定為網站端點（website endpoint）的 Bucket 必須作為自訂 Origin，不能使用 OAC。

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

### 主控台步驟 {#console-cache-behaviors-invalidation}

如 Distribution 由 Terraform 或 CloudFormation 管理，請改為在程式碼中修改。下一次 apply 會還原主控台上的修改。

1. 在 https://console.aws.amazon.com/cloudfront/v4/home 開啟 CloudFront 主控台。選擇 **Distributions**，然後選擇 `EDFDVBD6EXAMPLE`。
2. 在 **Behaviors** 分頁選擇 **Create behavior**。
3. **Path pattern** 輸入 `/_next/static/*`。**Origin or origin group** 選擇 S3 Origin。**Viewer protocol policy** 選擇 **Redirect HTTP to HTTPS**。
4. 在 **Cache key and origin requests** 區段，確認已選擇 **Cache policy and origin request policy**。**Cache policy** 選擇 `CachingOptimized`。選擇 **Save changes**。
5. 為 `/uploads/*` 重複步驟 2 至 4，使用 S3 Origin 及長 TTL 的快取原則。
6. 為 `/api/*` 重複步驟 2 至 4，使用 ALB Origin 及快取原則 `CachingDisabled`。另外附加 Origin request policy，只轉發應用程式需要的 Header 與 Cookie。
7. 選取路徑模式為 `*` 的預設行為，然後選擇 **Edit**。把它指向 ALB Origin，並使用短 TTL 或 `CachingDisabled`。選擇 **Save changes**。
8. 在 **Behaviors** 分頁檢查順序。CloudFront 按清單順序把請求路徑與各路徑模式比對，預設行為永遠最後才使用。等待 **Last modified** 由 **Deploying** 變為日期。

部署後執行快取失效。

1. 在 Distribution 選擇 **Invalidations** 分頁，然後選擇 **Create invalidation**。
2. 每行輸入一個路徑，此例為 `/index.html` 及 `/en/*`。
3. 選擇 **Create invalidation**。快取失效開始後便不能取消。
4. 日後要再次失效相同路徑，可選取較早的快取失效並選擇 **View details**。選擇 **Copy to new**，再選擇 **Create invalidation**。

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

### 主控台步驟 {#console-waf-web-acl}

以下步驟使用標準 AWS WAF 主控台。AWS 亦在 https://console.aws.amazon.com/wafv2-pro 提供新主控台，當中 Web ACL 稱為 protection pack，標籤亦有所不同。如 Web ACL 由 Terraform 管理，請在程式碼中修改規則，因為下一次 apply 會還原主控台上的修改。

建立 Web ACL。

1. 在 https://console.aws.amazon.com/wafv2/homev2 開啟 AWS WAF 主控台。在導覽窗格選擇 **web ACLs**，然後選擇 **Create web ACL**。
2. **Name** 輸入 `my-site-web-acl`。保留或修改 **CloudWatch metric name**。兩者在建立後都不能更改。
3. **Resource type** 選擇 Amazon CloudFront distributions。區域固定為 US East (N. Virginia)，即 us-east-1。
4. 在 **Associated AWS resources - optional** 下選擇 **Add AWS resources**。選取 `EDFDVBD6EXAMPLE`，然後選擇 **Add**。選擇 **Next**。
5. 選擇 **Add rules**，再選擇 **Add managed rule groups**。展開 AWS managed rule groups。在 **Action** 欄為 `AWSManagedRulesAmazonIpReputationList`、`AWSManagedRulesCommonRuleSet` 及 `AWSManagedRulesKnownBadInputsRuleSet` 開啟 **Add to web ACL**。主控台顯示的是 Core rule set 等顯示名稱。託管規則群組清單列出這些名稱與 API 名稱的對應。
6. 為 `AWSManagedRulesCommonRuleSet` 選擇 **Edit**，把規則動作覆寫為 Count。選擇 **Save rule**。然後選擇 **Add rules** 返回 **Add rules and rule groups** 頁面。
7. 速率限制規則方面，依次選擇 **Add rules**、**Add my own rules and rule groups**、**Rule builder** 及 **Rule visual editor**。
8. **Name** 輸入 `rate-limit-login`，並選擇速率型規則類型（未經目前主控台核實）。設定 **Rate limit** 及 **Evaluation window**。預設時間窗為 300 秒，最低限制為 10。把 **Request aggregation** 設為來源 IP 位址。
9. 在 **Scope of inspection and rate limiting** 下加入符合登入路徑的 scope-down 陳述式。**Action** 選擇 Block。選擇 **Add rule**。
10. Web ACL 的預設動作保留為 Allow。選擇 **Next**。
11. 在 **Set rule priority** 頁面，按上方清單的順序排列規則，IP 信譽群組排第一。選擇 **Next**。
12. 在 **Configure metrics** 頁面保留預設值，然後選擇 **Next**。在 **Review and create web ACL** 頁面選擇 **Create web ACL**。

開啟日誌。

1. 先建立日誌目的地。其名稱必須以 `aws-waf-logs-` 開頭，例如 `aws-waf-logs-my-site`。
2. 在 AWS WAF 主控台選擇 `my-site-web-acl`。在 **Logging and metrics** 分頁選擇 **Enable logging**。
3. 選擇日誌目的地類型及目的地。可在 **Filter logs** 下加入篩選條件。選擇 **Enable logging**。

亦可從 CloudFront 一方附加現有的 Web ACL。選擇 Distribution，再選擇 **Security** 分頁。在 **Web Application Firewall (WAF)** 區段選擇 **Edit**，然後選擇 **Enable security protections**。選擇 **Use existing WAF configuration**，在 **Choose a web ACL** 表格選取 `my-site-web-acl`，然後儲存變更。在 **Security** 分頁檢查結果。

## 4. 鎖定 Origin 存取來源

如果攻擊者能直接連線至 ALB，CloudFront 就形同虛設：

- 僅允許來自 AWS 託管前綴清單 `com.amazonaws.global.cloudfront.origin-facing` 的 ALB 入站流量。
- 在 CloudFront 加入秘密自訂 Header，並在 ALB Listener 規則中驗證該 Header。
- 或者完全不讓 ALB 暴露於公網：使用 [CloudFront VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)，CloudFront 可直接連線至私有子網中的內部 ALB。

### 主控台步驟 {#console-lock-origin}

把 ALB 安全群組限制為只接受 CloudFront。把區域選擇器設為 ALB 所在的區域，例如 Asia Pacific (Hong Kong)，即 ap-east-1。

1. 在 https://console.aws.amazon.com/vpc/ 開啟 Amazon VPC 主控台。在導覽窗格選擇 **Managed Prefix Lists**。在搜尋欄加入 **Owner ID: AWS** 篩選條件，並記下 `com.amazonaws.global.cloudfront.origin-facing` 的 ID。
2. 在導覽窗格選擇 **Security groups**，並選取 ALB 的安全群組。在 **Inbound rules** 分頁選擇 **Edit inbound rules**。
3. 選擇 **Add rule**。類型選擇 HTTPS。來源選擇 **Custom**，並選取該前綴清單。
4. 對來源為 **Anywhere-IPv4** 的 HTTP 或 HTTPS 規則選擇 **Delete**。選擇 **Save rules**。
5. CloudFront 前綴清單的權重為 55。它在每個安全群組預設 60 條入站規則的配額中佔 55 條，所以其他規則應放在另一個安全群組。

在 CloudFront 加入秘密 Header。

1. 在 CloudFront 主控台選擇 `EDFDVBD6EXAMPLE`。在 **Origins** 分頁選取 ALB Origin，然後選擇 **Edit**。
2. 選擇 **Add custom header**。**Header Name** 輸入 `X-Origin-Verify`，**Value** 輸入一個較長的隨機值。此值應視為存取憑據處理。
3. 選擇 **Save changes**。

在 ALB 所在的區域，要求 ALB 檢查該 Header。

1. 在 https://console.aws.amazon.com/ec2/ 開啟 Amazon EC2 主控台。在導覽窗格選擇 **Load Balancers**，並選取 ALB。
2. 在 **Listeners and rules** 分頁，選擇 HTTPS Listener 在 **Protocol:Port** 欄中的文字。
3. 在 **Rules** 分頁選擇 **Add rule**。選擇 **Add condition**，再選擇 **HTTP header**。**HTTP header name** 輸入 `X-Origin-Verify`，**HTTP header value** 輸入秘密值。
4. **Routing action** 選擇 **Forward to target groups**，並選取應用程式的目標群組。選擇 **Next**。
5. **Priority** 輸入 1。選擇 **Next**。在 **Review and create** 頁面選擇 **Create**。
6. 在 **Rules** 分頁的 **Listener rules** 區段選取預設規則。選擇 **Actions**，再選擇 **Edit rule**。在 **Default action** 下選擇 **Return fixed response**。把 **Response code** 設為 403，**Content type** 設為 text/plain，**Response body** 設為 `Access denied`，然後儲存。
7. 確認直接請求 ALB DNS 名稱會傳回 403 及 `Access denied`，而經 CloudFront 存取網站仍然正常。

使用 VPC origins 時，ALB 沒有面向互聯網的 Listener，所以不需要以上步驟。

## 檢查清單

- [ ] Bucket 設為私有、已設定 OAC 且開啟 Block Public Access
- [ ] 含雜湊的靜態資產設定長快取；HTML 設定短快取或不快取
- [ ] WAF 建立於 `us-east-1`，託管規則先以 Count 模式觀察再切換為 Block
- [ ] 驗證／OTP 端點已設定速率限制規則
- [ ] ALB 僅可透過 CloudFront 存取
- [ ] 全站 HTTPS（CloudFront 使用的 ACM 憑證同樣位於 `us-east-1`）

## 參考資料

- [限制存取 Amazon S3 來源（Origin Access Control）](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)
- [以 Amazon S3 主控台新增 Bucket 政策](https://docs.aws.amazon.com/AmazonS3/latest/userguide/add-bucket-policy.html)
- [更新 Distribution](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HowToUpdateDistribution.html)
- [快取行為設定](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesCacheBehavior.html)
- [建立快取政策](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cache-key-create-cache-policy.html)
- [使檔案失效](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Invalidation_Requests.html)
- [Origin 設定](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesOrigin.html)
- [限制存取 Application Load Balancer](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/restrict-access-to-load-balancer.html)
- [以 CloudFront VPC Origins 限制存取](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)
- [CloudFront 邊緣伺服器位置與 IP 範圍](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/LocationsOfEdgeServers.html)
- [以快取政策控制快取鍵](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/controlling-the-cache-key.html)
- [CloudFront 使用 SSL/TLS 憑證的要求](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html)
- [為 Distribution 啟用 AWS WAF](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/WAF-one-click.html)
- [CloudFront 固定費率定價方案](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
- [AWS WAF 託管規則群組清單](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html)
- [AWS WAF 速率型規則陳述式](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)
- [AWS WAF 速率型規則的高階設定](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based-high-level-settings.html)
- [在 AWS WAF 建立 protection pack（Web ACL）](https://docs.aws.amazon.com/waf/latest/developerguide/web-acl-creating.html)
- [在 AWS WAF 覆寫規則群組動作](https://docs.aws.amazon.com/waf/latest/developerguide/web-acl-rule-group-override-options.html)
- [設定 protection pack（Web ACL）的日誌](https://docs.aws.amazon.com/waf/latest/developerguide/logging-management-configure.html)
- [AWS 託管前綴清單](https://docs.aws.amazon.com/vpc/latest/userguide/working-with-aws-managed-prefix-lists.html)
- [設定安全群組規則](https://docs.aws.amazon.com/vpc/latest/userguide/working-with-security-group-rules.html)
- [為 Application Load Balancer 新增 Listener 規則](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/add-rule.html)
- [編輯 Application Load Balancer 的 Listener 規則](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-rule.html)
