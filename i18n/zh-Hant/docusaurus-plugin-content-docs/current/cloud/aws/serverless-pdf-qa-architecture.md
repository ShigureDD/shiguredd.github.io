---
sidebar_position: 7
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# AWS 無伺服器 PDF 問答系統架構

## 高層架構圖

```mermaid
graph TB
    subgraph "User Interface Layer"
        UI[Web Application<br/>React/Vue/Angular]
    end

    subgraph "API Gateway Layer"
        API[Amazon API Gateway<br/>REST/HTTP API]
    end

    subgraph "Authentication & Authorization"
        COGNITO[Amazon Cognito<br/>User Pools]
    end

    subgraph "Upload & Processing Pipeline"
        S3_UPLOAD[S3 Bucket<br/>PDF Uploads<br/>Lifecycle Policies]
        S3_QUEUE[SQS Queue<br/>Upload Notifications]
        LAMBDA_UPLOAD[Lambda Function<br/>Upload Handler]
        STEP_FUNCTIONS[Step Functions<br/>Orchestration]
    end

    subgraph "PDF Processing"
        TEXTRACT[Amazon Textract<br/>PDF Text Extraction]
        LAMBDA_EXTRACT[Lambda Function<br/>Text Extraction Handler]
    end

    subgraph "AI Processing Layer"
        BEDROCK[Amazon Bedrock<br/>Claude Sonnet<br/>Summarization]
        LAMBDA_SUMMARY[Lambda Function<br/>Summary Generator]
        LAMBDA_EMBED[Lambda Function<br/>Embedding Generator]
        BEDROCK_EMBED[Amazon Bedrock<br/>Titan Embeddings<br/>or Cohere Embed]
    end

    subgraph "Storage Layer"
        S3_PROCESSED[S3 Bucket<br/>Processed Documents<br/>IA/Glacier for old]
        DYNAMODB[DynamoDB Table<br/>Document Metadata<br/>GSI for queries]
        OPENSEARCH[Amazon OpenSearch<br/>Vector Store<br/>Embeddings]
    end

    subgraph "Q&A Layer"
        LAMBDA_QA[Lambda Function<br/>Q&A Handler]
        BEDROCK_QA[Amazon Bedrock<br/>Claude Sonnet<br/>RAG Q&A]
        LAMBDA_RAG[Lambda Function<br/>RAG Retrieval]
    end

    subgraph "Monitoring & Cost Optimization"
        CLOUDWATCH[CloudWatch<br/>Metrics & Logs]
        COST_EXPLORER[Cost Explorer<br/>Billing Alerts]
        EVENTBRIDGE[EventBridge<br/>Scheduled Jobs<br/>Cleanup Tasks]
    end

    subgraph "Cost Control Mechanisms"
        SQS_DLQ[SQS DLQ<br/>Failed Processing]
        LAMBDA_RESERVED[Lambda Reserved Concurrency<br/>Cost Limits]
        BEDROCK_THROTTLE[Bedrock Request Throttling]
    end

    UI -->|HTTPS| API
    API -->|Authorize| COGNITO
    API -->|POST /upload| LAMBDA_UPLOAD
    LAMBDA_UPLOAD -->|Store| S3_UPLOAD
    S3_UPLOAD -->|Event Trigger| S3_QUEUE
    S3_QUEUE -->|Trigger| STEP_FUNCTIONS

    STEP_FUNCTIONS -->|Extract| LAMBDA_EXTRACT
    LAMBDA_EXTRACT -->|Process| TEXTRACT
    TEXTRACT -->|Return Text| LAMBDA_EXTRACT

    STEP_FUNCTIONS -->|Generate Summary| LAMBDA_SUMMARY
    LAMBDA_SUMMARY -->|Invoke| BEDROCK
    BEDROCK -->|Return Summary| LAMBDA_SUMMARY

    STEP_FUNCTIONS -->|Generate Embeddings| LAMBDA_EMBED
    LAMBDA_EMBED -->|Invoke| BEDROCK_EMBED
    BEDROCK_EMBED -->|Return Embeddings| LAMBDA_EMBED

    LAMBDA_SUMMARY -->|Store Metadata| DYNAMODB
    LAMBDA_EMBED -->|Store Vectors| OPENSEARCH
    LAMBDA_EXTRACT -->|Store Processed| S3_PROCESSED

    API -->|POST /ask| LAMBDA_QA
    LAMBDA_QA -->|Retrieve Context| LAMBDA_RAG
    LAMBDA_RAG -->|Vector Search| OPENSEARCH
    LAMBDA_QA -->|Generate Answer| BEDROCK_QA
    BEDROCK_QA -->|Return Answer| LAMBDA_QA

    STEP_FUNCTIONS -->|Error| SQS_DLQ

    All[All Services] -->|Metrics| CLOUDWATCH
    All -->|Cost Tracking| COST_EXPLORER
    EVENTBRIDGE -->|Scheduled| S3_PROCESSED
```

## 架構元件

### 1. **上傳層（Upload Layer）**

#### Amazon S3 - PDF 儲存
- **Bucket 1**：`pdf-uploads`（Standard 儲存級別）
  - 透過 Presigned URL 或直接 POST 上傳
  - 伺服器端加密（SSE-S3 或 SSE-KMS）
  - 生命週期原則：30 天後移至 IA、90 天後移至 Glacier
  - 上傳時發送事件通知至 SQS

#### API Gateway + Lambda（Upload Handler）
- 驗證檔案類型（僅限 PDF）
- 檢查檔案大小限制（例如上限 50MB）
- 產生 Presigned URL 供直接上傳 S3（減少 Lambda 執行時間）
- 在 DynamoDB 建立詮釋資料（Metadata）紀錄

### 2. **處理管線（Processing Pipeline）**

#### AWS Step Functions（State Machine）

編排整個處理工作流程：

```json
{
  "Comment": "PDF Processing Pipeline",
  "StartAt": "ExtractText",
  "States": {
    "ExtractText": {
      "Type": "Task",
      "Resource": "arn:aws:lambda:...:function:ExtractText",
      "Next": "GenerateSummary",
      "Retry": [
        {
          "ErrorEquals": ["States.TaskFailed"],
          "IntervalSeconds": 2,
          "MaxAttempts": 3,
          "BackoffRate": 2.0
        }
      ],
      "Catch": [
        {
          "ErrorEquals": ["States.ALL"],
          "Next": "NotifyFailure",
          "ResultPath": "$.error"
        }
      ]
    },
    "GenerateSummary": {
      "Type": "Task",
      "Resource": "arn:aws:lambda:...:function:GenerateSummary",
      "Next": "GenerateEmbeddings"
    },
    "GenerateEmbeddings": {
      "Type": "Task",
      "Resource": "arn:aws:lambda:...:function:GenerateEmbeddings",
      "Next": "StoreResults"
    },
    "StoreResults": {
      "Type": "Task",
      "Resource": "arn:aws:lambda:...:function:StoreResults",
      "End": true
    }
  }
}
```

**主控台步驟**

1. 在 https://console.aws.amazon.com/states/ 開啟 Step Functions 主控台，並選擇管線 Lambda 函式所在的區域，例如 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
2. 選擇 **Create state machine**。選擇 **Create from blank**，輸入名稱（例如 `PdfProcessingPipeline`），然後選擇 **Continue**。
3. 在 Workflow Studio 中切換到 **Code** 模式，貼上上面的定義。
4. 把每個 `arn:aws:lambda:...:function:...` 預留位置換成實際的函式 ARN，例如 `arn:aws:lambda:ap-east-1:111122223333:function:ExtractText`。
5. 加入 `NotifyFailure` 狀態，例如類型為 `Fail` 的狀態。`Catch` 區塊指向它，缺少它時定義無法通過驗證。
6. 開啟 **Config** 分頁。在 **Permissions** 下，讓 Step Functions 建立新的執行角色。
7. 選擇 **Create**，再確認建立角色。
8. 選擇 **Start execution**，輸入測試資料，並在圖形檢視中確認每個狀態都成功。

主控台會依定義中的資源產生角色政策。使用 CDK 或 Terraform 時需自行定義該角色，而且由 IaC 管理的狀態機若在主控台修改，下一次部署時會被覆寫。

#### Amazon Textract
- 非同步文件分析 API
- 支援多頁 PDF
- 擷取文字並保留版面結構
- 費用：約每 1,000 頁 \$1.50（Detect Document Text，每月前 100 萬頁；AnalyzeDocument 的 Layout 功能約每 1,000 頁 \$4，詳見 [Textract 定價](https://aws.amazon.com/textract/pricing/)）

### 3. **AI 處理層（AI Processing Layer）**

#### Amazon Bedrock - Claude Sonnet
- **摘要生成**：使用目前版本的 Claude Sonnet 模型，並透過推論設定檔（Inference Profile）ID 呼叫
  - 本架構原本採用 Claude 3.5 Sonnet v2（`anthropic.claude-3-5-sonnet-20241022-v2:0`），該模型在 Bedrock 上已進入 Legacy／終止支援（EOL）階段，請從[模型生命週期](https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle.html)頁面選擇狀態為 Active 的模型
  - 針對結構化摘要進行提示工程
  - Token 上限：依模型而異（Claude 3.5 Sonnet v2 為輸入 200K、輸出 8K tokens；較新的 Sonnet 模型輸出上限大幅提高），請查閱模型卡
  - 費用：約每百萬輸入 tokens \$3、每百萬輸出 tokens \$15（Sonnet 級別隨需計價，詳見 [Bedrock 定價](https://aws.amazon.com/bedrock/pricing/)）
- **RAG 問答**：
  - 透過向量搜尋擷取相關文件片段
  - 將上下文提供予 Claude 生成答案
  - 採用串流回應提升使用者體驗（API Gateway REST API 可串流 Lambda Proxy 回應，詳見問答層的逾時說明）

#### 向量嵌入生成（Embedding Generation）
- **選項一**：Amazon Titan Embeddings（`amazon.titan-embed-text-v2:0`）
  - 成本效益高、全託管服務
  - 1024 維向量（預設值，亦支援 256 與 512 維）
- **選項二**：Cohere Embed（`cohere.embed-english-v3`）
  - 語意理解與品質較高
  - 1024 維向量

### 4. **儲存層（Storage Layer）**

#### DynamoDB - 文件詮釋資料

**資料表結構：**

```
Partition Key: document_id (UUID)
Sort Key: None
Attributes:
  - user_id (GSI partition key)
  - uploaded_at (GSI sort key)
  - file_name
  - file_size
  - summary
  - status (processing, completed, failed)
  - s3_key
  - processing_metadata (JSON)
  - ttl (auto-delete old records)
```

**GSIs：**
- `user-id-index`：依使用者查詢文件
- `status-index`：監控處理狀態

**成本最佳化：**
- 針對變動負載使用 On-Demand 計費
- 透過 TTL 自動清理舊紀錄
- 高效索引策略

#### Amazon OpenSearch Serverless - 向量資料庫
- 使用 `k-NN` 外掛進行向量相似度搜尋
- 索引結構：
  - 文件片段（含詮釋資料）
  - 向量嵌入（1024 維）
  - 詮釋資料過濾器（`user_id`、`document_id`、`date_range`）

**成本最佳化：**
- Serverless OpenSearch 依 OCU 小時（索引與搜尋運算）加上儲存量計費，並非依查詢計費；即使閒置也有最低 OCU 下限（停用備援的開發／測試環境為 1 OCU，正式環境為 2 OCU）。詳見 [OpenSearch Service 定價](https://aws.amazon.com/opensearch-service/pricing/)
- 為常見查詢實作快取
- 使用過濾器縮小搜尋空間

#### S3 - 已處理文件
- 儲存擷取出的文字與摘要
- 生命週期原則最佳化成本：
  - Standard → IA（30 天後）
  - IA → Glacier（90 天後）
  - Glacier → Delete（1 年後）

### 5. **問答層（Q&A Layer）**

#### RAG（Retrieval-Augmented Generation）流程：
1. 使用者透過 API Gateway 提交問題
2. Lambda 為問題產生向量嵌入
3. 在 OpenSearch 執行向量相似度搜尋（top-k: 5-10 個片段）
4. 擷取相關文件片段
5. 組合上下文與問題構成提示詞
6. 呼叫 Bedrock Claude 模型生成答案
7. 回傳答案並附上來源引用

> **注意：** API Gateway 預設整合逾時為 29 秒。Regional 與 Private REST API 現可調高此上限（可能需相應降低帳戶層級的節流配額），REST API 亦可串流 Lambda Proxy 回應，最長 15 分鐘。HTTP API 仍固定上限 30 秒。詳見 [API Gateway 配額](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html)。

## 成本最佳化策略

### 1. **Lambda 最佳化**
- **Reserved Concurrency**：為各函式設定上限以防止費用暴增
- **記憶體配置**：依實際用量調整（可從 256MB 開始最佳化）
- **Provisioned Concurrency**：僅用於關鍵低延遲路徑（如問答端點）
- **逾時設定**：設定較嚴格的逾時（30-60 秒）避免異常長耗時
- **Dead Letter Queues**：監控失敗訊息而不重複重試產生費用

### 2. **Bedrock 成本控制**
- **請求節流（Throttling）**：依使用者／租戶實作速率限制
- **Token 預算**：設定每日／每月 Token 上限
- **快取**：對相同文件快取摘要與向量嵌入
- **串流**：問答使用串流顯示部分結果
- **模型選型**：簡單任務用目前版本的 Claude Haiku，複雜任務用 Sonnet

### 3. **S3 成本最佳化**
- **生命週期原則**：自動轉換儲存層級
- **S3 Intelligent-Tiering**：應對不可預測的存取模式
- **壓縮**：儲存前先以 gzip 壓縮文字
- **Presigned URLs**：直接上傳以減少 Lambda 處理時間

### 4. **OpenSearch 成本控制**
- **Serverless 模式**：自動擴展 OCU，但即使閒置仍按最低 OCU 下限計費；可設定 OCU 容量上限以控制花費
- **查詢快取**：快取高頻查詢
- **批次操作**：批次寫入向量嵌入
- **索引生命週期**：自動刪除舊向量

### 5. **DynamoDB 最佳化**
- **On-Demand**：適合波動負載（免容量規劃）
- **TTL**：自動刪除過期紀錄
- **精簡 GSI**：僅建立必要索引
- **批次操作**：批次讀寫

### 6. **監控與告警**
- **CloudWatch 帳單告警**：設定費用門檻通知
- **Cost Anomaly Detection**：偵測異常花費模式
- **服務層級指標**：追蹤各服務成本
- **用量儀表板**：即時掌握成本

## 擴展性考量

### 1. **水平擴展**
- 所有元件皆為無伺服器且可自動擴展
- 無需手動容量規劃，能自動應對突發流量

### 2. **非同步處理**
- 上傳後觸發非同步處理管線，使用者立即獲得回應
- 透過 DynamoDB 追蹤處理狀態，可視需要搭配 WebSocket/SSE 即時推播

### 3. **速率限制**
- API Gateway 節流（每個 API Key 的每秒請求數）
- 透過 Cognito 群組設定個別使用者限制
- 處理佇列的 SQS 訊息節流

### 4. **快取策略**
- **API Gateway 快取**：短 TTL（5-10 分鐘）快取常見問答回應
- **Lambda 記憶體內快取**：在執行環境中快取常見文件的向量嵌入，讓暖啟動的呼叫可以重用（Lambda Layer 只用於封裝程式碼，並非快取）
- **CloudFront**：靜態網頁資產的 CDN

### 5. **多租戶（Multi-Tenancy）**
- 使用 Cognito User Pools 隔離身分
- DynamoDB Partition Key 包含 `tenant/user_id`
- 依租戶拆分 OpenSearch 索引或使用詮釋資料過濾

### 6. **錯誤處理與韌性**
- Step Functions 指數退避重試機制
- 失敗訊息送入 Dead Letter Queues
- 外部服務呼叫斷路器
- 優雅降級（回退至快取回應）

## 預估成本（範例：每月 1,000 份文件、每日 500 次問答查詢）

| 服務 | 用量 | 每月費用 (USD) |
| --- | --- | --- |
| S3 儲存 (100GB) | 100GB Standard | ~$2.30 |
| S3 請求 | 10K PUT, 50K GET | ~$0.07 |
| Lambda | 10M 次呼叫, 50GB-sec | ~$2 |
| Textract | 5K 頁 | ~$7.50 |
| Bedrock Claude Sonnet | 100M 輸入 tokens, 5M 輸出 tokens | ~$375 |
| Bedrock Embeddings | 100K 向量嵌入 | ~$1 |
| DynamoDB | 1M 讀取, 500K 寫入（On-Demand） | ~$0.45 |
| OpenSearch Serverless | 100K 次查詢（最低 1 OCU，開發／測試） | ~$175+ |
| API Gateway | 15K 次請求 | ~$0.05 |
| Step Functions | 1K 次執行 | ~$0.50 |
| **總計** | | **~$565/月** |

**降本建議：**
- 簡單問答改用 Claude Haiku 模型：降低約 60% 費用
- 積極快取策略：降低約 40% Bedrock 費用
- 最佳化 S3 生命週期：降低約 50% 儲存費用
- 批次處理：降低約 30% Lambda 費用

## 安全性考量

1. **驗證**：Cognito User Pools 搭配 MFA
2. **授權**：最小權限 IAM Roles
3. **加密**：S3 (SSE-S3 或 SSE-KMS)、DynamoDB 靜態加密、API Gateway TLS 1.2+
4. **資料隔離**：依租戶隔離資料
5. **稽核日誌**：使用 CloudTrail 記錄所有 API 呼叫
6. **VPC**：視合規需求為 Lambda 啟用 VPC

## 部署建議

1. **基礎設施即程式碼**：AWS CDK 或 Terraform
2. **CI/CD**：GitHub Actions 或 AWS CodePipeline
3. **監控**：CloudWatch 儀表板 + X-Ray 追蹤
4. **測試**：Lambda 單元測試、Step Functions 整合測試、負載測試驗證成本
5. **多區域**：可視災難復原需求部署至多區域

## 實作階段規劃

### 第一階段：MVP（最小可行產品）
- S3 上傳 → Textract → Bedrock 摘要 → DynamoDB
- 基本關鍵字搜尋問答

### 第二階段：向量搜尋
- 實作向量嵌入與 OpenSearch
- RAG 問答流程

### 第三階段：最佳化
- 成本最佳化、快取層與進階監控

### 第四階段：企業級功能
- 多租戶、進階分析與微調能力

## 替代架構方案

### 選項一：使用 Amazon Kendra 取代 OpenSearch
- **優點**：全託管、語意搜尋表現佳、免基礎設施管理
- **缺點**：成本較高、客製化彈性較低
- **適用場景**：預算充足的企業客戶

### 選項二：使用較小的 Bedrock 模型進行摘要
- **優點**：簡單摘要成本較低（例如 Claude Haiku 模型）
- **缺點**：處理長篇或複雜文件時品質低於 Sonnet
- **適用場景**：文件較單純且對成本敏感的場景
- **說明**：原先建議的 Amazon Comprehend 並沒有摘要 API（其功能為實體辨識、情緒分析、PII 偵測與分類等）

### 選項三：混合方案
- 複雜文件使用 Sonnet 級別模型，簡單文件使用較小、較便宜的模型，依文件複雜度路由

### 選項四：Amazon Bedrock Knowledge Bases（託管式 RAG）
- **優點**：從 S3 託管擷取（解析、切塊、向量嵌入），並提供 `Retrieve`／`RetrieveAndGenerate` API，可取代自建的嵌入與 RAG Lambda
- **缺點**：對切塊與檢索邏輯的控制較少；仍需支付底層向量資料庫費用
- **適用場景**：希望使用 RAG 但不想自行維護管線的團隊
- 向量資料庫可選 OpenSearch Serverless 或 Amazon S3 Vectors（已正式推出），後者在低 QPS 負載下成本低得多。詳見 [Bedrock Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)

## 後續步驟

1. 設定具備適當服務配額的 AWS 帳戶
2. 以單一文件建立概念驗證（PoC）
3. 量測實際成本並最佳化
4. 依據使用模式逐步擴展

## 參考資料

- [Amazon Bedrock 模型生命週期](https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle.html)
- [Amazon Titan Text Embeddings 模型](https://docs.aws.amazon.com/bedrock/latest/userguide/titan-embedding-models.html)
- [Amazon Bedrock Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)
- [Amazon Textract 非同步操作](https://docs.aws.amazon.com/textract/latest/dg/async.html)
- [OpenSearch Serverless 向量搜尋集合](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/serverless-vector-search.html)
- [AWS Step Functions 是甚麼？](https://docs.aws.amazon.com/step-functions/latest/dg/welcome.html)
- [開始使用 Step Functions](https://docs.aws.amazon.com/step-functions/latest/dg/getting-started.html)
- [使用 Workflow Studio 開發工作流程](https://docs.aws.amazon.com/step-functions/latest/dg/workflow-studio.html)
- [Amazon API Gateway 配額](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html)
- [Amazon Bedrock 定價](https://aws.amazon.com/bedrock/pricing/)
- [Amazon Textract 定價](https://aws.amazon.com/textract/pricing/)
- [Amazon OpenSearch Service 定價](https://aws.amazon.com/opensearch-service/pricing/)
- [Amazon DynamoDB 定價](https://aws.amazon.com/dynamodb/pricing/)
- [Amazon DynamoDB 調低 On-Demand 吞吐量價格（AWS What's New，2024 年 11 月）](https://aws.amazon.com/about-aws/whats-new/2024/11/amazon-dynamo-db-reduces-prices-on-demand-throughput-global-tables/)
- [Amazon API Gateway 定價](https://aws.amazon.com/api-gateway/pricing/)
- [Amazon S3 定價](https://aws.amazon.com/s3/pricing/)
