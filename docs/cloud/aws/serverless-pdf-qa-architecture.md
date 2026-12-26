---
sidebar_position: 7
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Serverless PDF Q&A System on AWS

## High-Level Architecture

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

## Architecture Components

### 1. **Upload Layer**

#### Amazon S3 - PDF Storage

- **Bucket 1**: `pdf-uploads` (Standard storage)
  - Upload via presigned URLs or direct POST
  - Server-side encryption (SSE-S3 or SSE-KMS)
  - Lifecycle policy: Move to IA after 30 days, Glacier after 90 days
  - Event notifications to SQS on upload

#### API Gateway + Lambda (Upload Handler)

- Validates file type (PDF only)
- Checks file size limits (e.g., 50MB max)
- Generates presigned URLs for direct S3 upload (reduces Lambda time)
- Creates metadata entry in DynamoDB

### 2. **Processing Pipeline**

#### AWS Step Functions (State Machine)

Orchestrates the entire processing workflow:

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

**Console steps**

1. Open the Step Functions console at https://console.aws.amazon.com/states/ and choose the Region where the pipeline Lambda functions run, for example **Asia Pacific (Hong Kong)** (`ap-east-1`).
2. Choose **Create state machine**. Choose **Create from blank**, enter a name such as `PdfProcessingPipeline`, and choose **Continue**.
3. In Workflow Studio, switch to **Code** mode and paste the definition above.
4. Replace each `arn:aws:lambda:...:function:...` placeholder with a real function ARN, for example `arn:aws:lambda:ap-east-1:111122223333:function:ExtractText`.
5. Add a `NotifyFailure` state, for example of type `Fail`. The `Catch` block points to it, and the definition does not validate without it.
6. Open the **Config** tab. Under **Permissions**, let Step Functions create a new execution role.
7. Choose **Create**, then confirm the role creation.
8. Choose **Start execution**, enter a test input, and check in the graph view that each state succeeds.

The console generates the role policy from the resources in the definition. With CDK or Terraform you define that role yourself, and console edits to a state machine that IaC manages are overwritten on the next deploy.

#### Amazon Textract

- Async document analysis API
- Handles multi-page PDFs
- Extracts text with layout preservation
- Cost: ~$1.50 per 1000 pages (Detect Document Text, first 1M pages/month; the AnalyzeDocument Layout feature is ~$4 per 1000 pages, see [Textract pricing](https://aws.amazon.com/textract/pricing/))

### 3. **AI Processing Layer**

#### Amazon Bedrock - Claude Sonnet

- **Summarization**: Use a current Claude Sonnet model, invoked through an inference profile ID
  - This design originally used Claude 3.5 Sonnet v2 (`anthropic.claude-3-5-sonnet-20241022-v2:0`), which is now legacy/end-of-life on Bedrock; pick an Active model from the [model lifecycle](https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle.html) page

  - Prompt engineering for structured summaries
  - Token limits: vary by model (Claude 3.5 Sonnet v2 allowed 200K input / 8K output tokens; newer Sonnet models allow much larger outputs), check the model card
  - Cost: ~$3/million input tokens, ~$15/million output tokens (Sonnet-tier on-demand, see [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/))

- **Q&A with RAG**:
  - Retrieve relevant chunks via vector search
  - Provide context to Claude for answer generation
  - Streaming responses for better UX (API Gateway REST APIs can stream Lambda proxy responses, see the timeout note in the Q&A Layer)

#### Embedding Generation

- **Option 1**: Amazon Titan Embeddings (`amazon.titan-embed-text-v2:0`)
  - Cost-effective, managed service
  - 1024-dimension vectors (default; 256 and 512 also supported)
- **Option 2**: Cohere Embed (`cohere.embed-english-v3`)
  - Higher quality, better semantic understanding
  - 1024-dimension vectors

### 4. **Storage Layer**

#### DynamoDB - Document Metadata

**Table Structure:**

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

**GSIs:**

- `user-id-index`: Query documents by user
- `status-index`: Monitor processing status

**Cost Optimization:**

- On-demand pricing for variable workloads
- TTL for automatic cleanup
- Efficient indexing strategy

#### Amazon OpenSearch Serverless - Vector Store

- Vector similarity search using `k-NN` plugin
- Index structure:
  - Document chunks (with metadata)
  - Vector embeddings (1024 dimensions)
  - Metadata filters (user_id, document_id, date_range)

**Cost Optimization:**

- Serverless OpenSearch is billed per OCU-hour (indexing and search compute) plus storage, not per query; even an idle collection has a minimum OCU floor (1 OCU with redundancy disabled for dev/test, 2 OCUs for production). See [OpenSearch Service pricing](https://aws.amazon.com/opensearch-service/pricing/)
- Implement caching for frequent queries
- Use filtering to reduce search space

#### S3 - Processed Documents

- Store extracted text and summaries
- Lifecycle policies for cost optimization:
  - Standard → IA (after 30 days)
  - IA → Glacier (after 90 days)
  - Glacier → Delete (after 1 year)

### 5. **Q&A Layer**

#### RAG (Retrieval-Augmented Generation) Flow:

1. User submits question via API Gateway
2. Lambda generates embedding for the question
3. Vector similarity search in OpenSearch (top-k: 5-10 chunks)
4. Retrieve relevant document chunks
5. Construct prompt with context + question
6. Invoke a Bedrock Claude model for answer generation
7. Return answer with source citations

> **Note:** API Gateway's default integration timeout is 29 seconds. For Regional and private REST APIs it can now be raised (this may require lowering the account-level throttle quota), and REST APIs can stream Lambda proxy responses for up to 15 minutes. HTTP APIs stay capped at 30 seconds. See [API Gateway quotas](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html).

## Cost Optimization Strategies

### 1. **Lambda Optimizations**

- **Reserved Concurrency**: Set limits per function to prevent cost spikes
- **Memory Allocation**: Right-size based on actual usage (start with 256MB, optimize)
- **Provisioned Concurrency**: Only for critical, low-latency paths (Q&A endpoint)
- **Timeouts**: Set aggressive timeouts (30-60s) to prevent runaway costs
- **Dead Letter Queues**: Monitor failures without retry costs

### 2. **Bedrock Cost Control**

- **Request Throttling**: Implement rate limiting per user/tenant
- **Token Budgets**: Set daily/monthly token limits per user
- **Caching**: Cache summaries and embeddings for identical documents
- **Streaming**: Use streaming for Q&A to show partial results (better UX)
- **Model Selection**: Use a current Claude Haiku model for simple tasks, Sonnet for complex

### 3. **S3 Cost Optimization**

- **Lifecycle Policies**: Automatic tier transitions
- **S3 Intelligent-Tiering**: For unpredictable access patterns
- **Compression**: Compress stored text (gzip) before storing
- **Presigned URLs**: Direct upload to reduce Lambda processing time

### 4. **OpenSearch Cost Control**

- **Serverless Mode**: Auto-scales OCUs, but bills a minimum OCU floor even when idle; set maximum OCU capacity limits to cap spend
- **Query Caching**: Cache frequent queries (e.g., common questions)
- **Batch Operations**: Batch embedding storage operations
- **Index Lifecycle**: Delete old vectors automatically

### 5. **DynamoDB Optimization**

- **On-Demand**: For variable workloads (no capacity planning)
- **TTL**: Auto-delete old records
- **Efficient GSIs**: Only create necessary indexes
- **Batch Operations**: Batch write/read operations

### 6. **Monitoring & Alerts**

- **CloudWatch Billing Alarms**: Alert on cost thresholds
- **Cost Anomaly Detection**: Detect unusual spending patterns
- **Service-Level Metrics**: Track per-service costs
- **Usage Dashboards**: Real-time cost visibility

## Scalability Considerations

### 1. **Horizontal Scaling**

- All components are serverless and auto-scale
- No manual capacity planning required
- Handles sudden traffic spikes automatically

### 2. **Async Processing**

- Uploads trigger async processing pipeline
- Users get immediate acknowledgment
- Processing status tracked in DynamoDB
- WebSocket/SSE for real-time status updates (optional)

### 3. **Rate Limiting**

- API Gateway throttling (requests per second per API key)
- Per-user limits via Cognito groups
- SQS message throttling for processing queue

### 4. **Caching Strategy**

- **API Gateway Caching**: Cache Q&A responses (short TTL: 5-10 min)
- **Lambda In-Memory Caching**: Cache embeddings for common documents in the execution environment so warm invocations reuse them (Lambda layers only package code; they are not a cache)
- **CloudFront**: CDN for static assets (if web UI is static)

### 5. **Multi-Tenancy**

- Cognito User Pools for isolation
- DynamoDB partition key includes tenant/user_id
- OpenSearch index per tenant (or metadata filtering)

### 6. **Error Handling & Resilience**

- Step Functions retry logic with exponential backoff
- Dead Letter Queues for failed messages
- Circuit breakers for external service calls
- Graceful degradation (fallback to cached responses)

## Estimated Costs (Example: 1000 documents/month, 500 Q&A queries/day)

| Service               | Usage                               | Monthly Cost (USD) |
| --------------------- | ----------------------------------- | ------------------ |
| S3 Storage (100GB)    | 100GB Standard                      | ~$2.30             |
| S3 Requests           | 10K PUT, 50K GET                    | ~$0.07             |
| Lambda                | 10M invocations, 50GB-sec           | ~$2                |
| Textract              | 5K pages                            | ~$7.50             |
| Bedrock Claude Sonnet | 100M input tokens, 5M output tokens | ~$375              |
| Bedrock Embeddings    | 100K embeddings                     | ~$1                |
| DynamoDB              | 1M read, 500K write (on-demand)     | ~$0.45             |
| OpenSearch Serverless | 100K queries (min 1 OCU, dev/test)  | ~$175+             |
| API Gateway           | 15K requests                        | ~$0.05             |
| Step Functions        | 1K executions                       | ~$0.50             |
| **Total**             |                                     | **~$565/month**    |

**Cost Reduction Tips:**

- Use a Claude Haiku model for simple Q&A: -60% cost
- Implement aggressive caching: -40% Bedrock costs
- Optimize S3 lifecycle: -50% storage costs
- Batch processing: -30% Lambda costs

## Security Considerations

1. **Authentication**: Cognito User Pools with MFA
2. **Authorization**: IAM roles with least privilege
3. **Encryption**:
   - S3: SSE-S3 or SSE-KMS
   - DynamoDB: Encryption at rest
   - API Gateway: TLS 1.2+
4. **Data Isolation**: Tenant-based data separation
5. **Audit Logging**: CloudTrail for all API calls
6. **VPC**: Optional VPC for Lambda (if needed for compliance)

## Deployment Recommendations

1. **Infrastructure as Code**: AWS CDK or Terraform
2. **CI/CD**: GitHub Actions or AWS CodePipeline
3. **Monitoring**: CloudWatch Dashboards + X-Ray for tracing
4. **Testing**:
   - Unit tests for Lambda functions
   - Integration tests for Step Functions
   - Load testing for cost validation
5. **Multi-Region**: Deploy in multiple regions for DR (optional)

## Implementation Phases

### Phase 1: MVP (Minimum Viable Product)

- S3 upload → Textract → Bedrock summary → DynamoDB
- Basic Q&A with simple keyword search

### Phase 2: Vector Search

- Implement embeddings and OpenSearch
- RAG-based Q&A

### Phase 3: Optimization

- Cost optimization
- Caching layer
- Advanced monitoring

### Phase 4: Enterprise Features

- Multi-tenancy
- Advanced analytics
- Fine-tuning capabilities

## Alternative Architectures

### Option 1: Use Amazon Kendra Instead of OpenSearch

- **Pros**: Fully managed, better semantic search, no infrastructure management
- **Cons**: Higher cost, less customization
- **Use Case**: Enterprise customers with budget

### Option 2: Use a Smaller Bedrock Model for Summarization

- **Pros**: Lower cost for simple summaries (for example a Claude Haiku model)
- **Cons**: Lower quality than Sonnet on long or complex documents
- **Use Case**: Cost-sensitive scenarios with simple documents
- **Note**: Amazon Comprehend, suggested here originally, has no summarization API (it covers entities, sentiment, PII detection and classification)

### Option 3: Hybrid Approach

- Use a Sonnet-tier model for complex documents
- Use a smaller, cheaper model for simple documents
- Route based on document complexity

### Option 4: Amazon Bedrock Knowledge Bases (Managed RAG)

- **Pros**: Managed ingestion from S3 (parsing, chunking, embedding) plus `Retrieve` / `RetrieveAndGenerate` APIs, replacing the custom embedding and RAG Lambdas
- **Cons**: Less control over chunking and retrieval logic; you still pay for the underlying vector store
- **Use Case**: Teams that want RAG without maintaining the pipeline
- Vector store choices include OpenSearch Serverless and Amazon S3 Vectors (GA), which is much cheaper for low-QPS workloads. See [Bedrock Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)

## Next Steps

1. Set up AWS account with appropriate service quotas
2. Create proof-of-concept with one document
3. Measure actual costs and optimize
4. Scale incrementally based on usage patterns

## References

- [Amazon Bedrock model lifecycle](https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle.html)
- [Amazon Titan Text Embeddings models](https://docs.aws.amazon.com/bedrock/latest/userguide/titan-embedding-models.html)
- [Amazon Bedrock Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)
- [Amazon Textract asynchronous operations](https://docs.aws.amazon.com/textract/latest/dg/async.html)
- [Vector search collections in OpenSearch Serverless](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/serverless-vector-search.html)
- [What is AWS Step Functions?](https://docs.aws.amazon.com/step-functions/latest/dg/welcome.html)
- [Learn how to get started with Step Functions](https://docs.aws.amazon.com/step-functions/latest/dg/getting-started.html)
- [Developing workflows with Step Functions Workflow Studio](https://docs.aws.amazon.com/step-functions/latest/dg/workflow-studio.html)
- [Amazon API Gateway quotas](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html)
- [Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)
- [Amazon Textract pricing](https://aws.amazon.com/textract/pricing/)
- [Amazon OpenSearch Service pricing](https://aws.amazon.com/opensearch-service/pricing/)
- [Amazon DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/)
- [Amazon DynamoDB reduces prices for on-demand throughput (AWS What's New, Nov 2024)](https://aws.amazon.com/about-aws/whats-new/2024/11/amazon-dynamo-db-reduces-prices-on-demand-throughput-global-tables/)
- [Amazon API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/)
- [Amazon S3 pricing](https://aws.amazon.com/s3/pricing/)
