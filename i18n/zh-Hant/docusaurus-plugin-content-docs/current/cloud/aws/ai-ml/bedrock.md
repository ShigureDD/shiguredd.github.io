---
sidebar_position: 1
description: "Amazon Bedrock 實戰指南，涵蓋模型存取、ap-east-1 與 ap-southeast-1 的區域可用性、inference profile 的最小權限 IAM、支援 tool use 的 Converse API、Knowledge Bases、Guardrails、AgentCore、Terraform、成本、配額與常見錯誤。"
author: ShigureDD
tags:
  - AWS
  - AI Agents
  - Python
  - Security
  - Terraform
keywords:
  - Amazon Bedrock
  - Bedrock Converse API
  - cross-Region inference
  - inference profile
  - Bedrock tool use
  - Bedrock Knowledge Bases
  - Bedrock Guardrails
  - Bedrock AgentCore
  - Bedrock IAM policy
  - ThrottlingException
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Amazon Bedrock：模型、Converse API、RAG、Guardrails 與 Agents

Amazon Bedrock 是全託管、無伺服器的服務，讓你透過 API 使用 Amazon 及第三方供應商（例如 Anthropic、Meta、Mistral AI、Cohere 和 OpenAI）的基礎模型（foundation models，FM）。你毋須管理 GPU 或端點：只要以模型 ID 呼叫 API，按 token 付費（或按圖片計費，或按預留容量的小時計費），模型就由 Bedrock 負責執行
（[What is Amazon Bedrock?](https://docs.aws.amazon.com/bedrock/latest/userguide/what-is-bedrock.html)）。
在模型 API 以外，Bedrock 亦提供多個託管組件：用於檢索增強生成（RAG）的 Knowledge Bases、用於內容安全的 Guardrails，以及用於在生產環境執行代理的 Amazon Bedrock AgentCore。

本頁整理了我把 Bedrock 接入應用程式時實際用到的部分。所有範例都使用佔位帳戶 `111122223333`，以及我工作所在的區域：預設為 **ap-east-1（香港）**，第二區域為 **ap-southeast-1（新加坡）**。請先閱讀第 3 節，因為香港區域沒有 Bedrock。所有內容已於 2026/12/24 對照 AWS 文件核實。模型目錄變動頻繁，請把本頁所有模型 ID 視為範例，並用第 3 節的指令確認。

如需以 Bedrock 實現文件問答的完整參考架構，請參閱
[無伺服器 PDF 問答系統](/docs/cloud/aws/serverless-pdf-qa-architecture)。

```mermaid
flowchart LR
    App["App in ap-east-1 (Hong Kong)"] -->|"HTTPS, SigV4"| RT["bedrock-runtime in ap-southeast-1 (source Region)"]
    RT --> GR["Guardrail (optional)"]
    GR --> Profile["Inference profile apac.* or global.*"]
    Profile --> D1["Model in a destination Region"]
    App -->|"RetrieveAndGenerate"| KB["Knowledge Base"]
    KB --> S3["S3 data source"]
    KB --> VS["Vector store"]
    KB --> RT
    RT -.-> Logs["Invocation logs: CloudWatch Logs or S3"]
    RT -.-> CT["CloudTrail"]
```

## 1. Amazon Bedrock 是甚麼

| 組件 | 用途 | API 端點（服務前綴） |
| --- | --- | --- |
| 模型目錄 | 用於文字、對話、嵌入、圖片等的無伺服器 FM | `bedrock`（控制平面） |
| Runtime | `Converse`、`ConverseStream`、`InvokeModel`、`InvokeModelWithResponseStream`、`ApplyGuardrail` | `bedrock-runtime` |
| Knowledge Bases | 託管 RAG：從 S3 及其他來源匯入、嵌入、儲存到向量儲存、檢索 | `bedrock-agent`（建立）、`bedrock-agent-runtime`（查詢） |
| Guardrails | 內容過濾、禁止主題、字詞過濾、PII 遮蔽、依據性檢查 | `bedrock`（建立）、`bedrock-runtime`（套用） |
| AgentCore | 代理的 runtime、記憶、gateway、身份與可觀測性 | `bedrock-agentcore` |
| Batch 與 Provisioned Throughput | 以 S3 為輸入的離線作業、以模型單位計的預留容量 | `bedrock` |

模型卡亦列出第二個推論端點 `bedrock-mantle`，為部分模型提供與 OpenAI 及 Anthropic 相容的 API。本頁使用 `bedrock-runtime`，即 AWS SDK 及 AWS CLI 預設呼叫的端點。

## 2. 模型存取

在大部分情況下，舊有的「申請模型存取」步驟已經取消
（[Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)）：

- **許多無伺服器模型的存取權預設已啟用**，適用於該模型支援的所有商業區域。主控台的 Model access 頁面現時只適用於 AWS GovCloud (US)。
- **第三方模型經 AWS Marketplace 銷售。** 首次呼叫時，Bedrock 會在背景開始訂閱並接受供應商的 EULA，最長可能需要 15 分鐘。首次呼叫的呼叫者需要 `aws-marketplace:Subscribe`、`aws-marketplace:Unsubscribe` 及 `aws-marketplace:ViewSubscriptions` 權限，帳戶亦需要有效的付款方式。如欠缺任何前置條件，之後的呼叫會返回 `AccessDeniedException`；修正後請預留最多 2 分鐘。
- **Anthropic 需要一次性的用途表格**（First Time Use，FTU），適用於早於 Claude Opus 4.7 的模型，例如 Claude Sonnet 4.6、Claude Opus 4.6 和 Claude Haiku 4.5。可在主控台或透過 `PutUseCaseForModelAccess` API 提交，每個帳戶提交一次，或在組織的管理帳戶提交一次。經 `bedrock-mantle` 端點存取的 Anthropic 模型不需要此表格。未提交時，`bedrock-runtime` 呼叫會因 `FTUFormNotFilled` 錯誤而失敗
  （[API error codes](https://docs.aws.amazon.com/bedrock/latest/userguide/troubleshooting-api-error-codes.html)）。
- **部分模型需要額外的帳戶層級存取權**，Marketplace 訂閱並不包括。AWS 表示，如完成前置條件後仍收到 `AccessDeniedException`，請聯絡 AWS Sales。
- **要封鎖某個模型，請在 IAM 或 SCP 中拒絕，每個端點各需一條陳述式。** 對 `bedrock-runtime`，請對該 foundation model ARN 拒絕 `bedrock:*`；這涵蓋 `InvokeModel`、`Converse`、串流版本、批次推論，以及經 inference profile 的呼叫。對 `bedrock-mantle`，請拒絕 `bedrock-mantle:CreateInference`、`bedrock-mantle:CountTokens` 及 `bedrock-mantle:CreateFineTuningJob`；這些動作不接受模型 ARN，所以要以 `bedrock-mantle:Model` 條件鍵限定範圍。SCP 不適用於管理帳戶，該帳戶請改用 IAM 政策。只拒絕 `aws-marketplace:Subscribe` 並不能封鎖存取。
  [Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)
  的 "Block access to a model" 一節有完整的雙陳述式範例政策。

:::tip
本頁通篇使用的 Amazon Nova 範例是 Amazon 自家模型，所以不需要 Anthropic 表格，適合用作 IAM 和網絡設定的第一個測試。
:::

## 3. 區域：香港與新加坡

我在 2026/12/24 核實的結果：

| 區域 | 有沒有 Bedrock？ | 依據 |
| --- | --- | --- |
| ap-east-1（香港） | **沒有。** 沒有 `bedrock` 或 `bedrock-runtime` 端點，所有模型表格亦沒有這個區域。 | [Amazon Bedrock endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/bedrock.html)、[Model support by Region](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html) |
| ap-southeast-1（新加坡） | **有。** 列有 `bedrock.ap-southeast-1.amazonaws.com` 及 `bedrock-runtime.ap-southeast-1.amazonaws.com`。 | 同上兩頁 |

不要把 ap-east-1 與 **ap-east-2（台北）** 混淆，後者會出現在 Bedrock 表格中。在香港執行的工作負載必須呼叫其他區域的 Bedrock，通常是新加坡。這帶來三個後果：

1. **延遲。** 每次呼叫都由香港跨到新加坡（甚至更遠，見下文）。
2. **資料駐留。** 提示和回應會在香港以外處理。動工前請先對照你的合規要求。
3. **設定。** 在 Bedrock 用戶端明確設定 `region_name="ap-southeast-1"`。如果 SDK 從環境變數取得 `AWS_REGION=ap-east-1`，呼叫會因端點不存在而失敗。

### 推論選項：In-Region、Geographic 與 Global

模型支援表格列出從來源區域執行每個模型的三種方式
（[Model support by Region](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html)、
[Cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html)）：

| 選項 | 傳入的模型 ID | 執行位置 |
| --- | --- | --- |
| In-Region | 原始模型 ID，例如 `anthropic.claude-sonnet-5` | 只在你呼叫的區域 |
| Geographic 跨區域推論 | 帶地理前綴的 profile：`us.`、`eu.`、`apac.`、`jp.`、`au.`、`ca.`、`in.` | 該地理範圍內任何目的地區域 |
| Global 跨區域推論 | 帶 `global.` 前綴的 profile | 全球任何受支援的商業區域 |

Geographic profile 的跨區域推論價格與 In-Region 相同；Global profile 按來源區域定價，輸入及輸出 token 比 Geographic profile 便宜約 10%
（[Global cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/global-cross-region-inference.html)）。
CloudWatch 指標和 CloudTrail 事件留在來源區域。Provisioned Throughput 只支援 In-Region。

以 ap-southeast-1 為來源區域的部分模型，取自 2026/12/24 的模型支援表格（Yes 代表新加坡列有該選項）：

| 模型 | In-Region | Geo `apac.` | Global |
| --- | --- | --- | --- |
| Anthropic Claude Sonnet 5 | Yes | No | Yes |
| Anthropic Claude Sonnet 4.6 | No | No | Yes |
| Anthropic Claude Haiku 4.5 | No | No | Yes |
| Amazon Nova Pro、Nova Lite、Nova Micro | No | Yes | No |
| Amazon Nova 2 Lite | No | No | Yes |
| Cohere Embed English v3、Embed Multilingual v3 | Yes | No | No |
| Cohere Embed v4 | No | No | Yes |

Titan Text Embeddings V2 沒有列出 ap-southeast-1，為 Knowledge Base 選擇嵌入模型時要留意（第 7 節）。

:::warning
Geographic 和 Global profile 可能把請求轉送到其他區域。從新加坡出發，`apac.amazon.nova-lite-v1:0` profile 列出的目的地區域為：ap-northeast-1（東京）、ap-northeast-2（首爾）、ap-northeast-3（大阪）、ap-south-1（孟買）、ap-southeast-1（新加坡）及 ap-southeast-2（悉尼）
（[Amazon Nova Lite model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-lite.html)）。
`global.` profile 更可能完全離開亞洲。如需單一區域處理，請選擇在你的來源區域支援 In-Region 的模型。
:::

### 查找模型與 profile ID

模型 ID 和 profile 每隔數月就會變動。請用指令查詢，不要從網誌文章（包括這篇）複製 ID：

```bash
# Foundation models offered in Singapore that produce text
aws bedrock list-foundation-models --region ap-southeast-1 \
  --by-output-modality TEXT \
  --query "modelSummaries[].modelId" --output text

# System-defined inference profiles (apac.*, global.*) callable from Singapore
aws bedrock list-inference-profiles --region ap-southeast-1 \
  --type-equals SYSTEM_DEFINED \
  --query "inferenceProfileSummaries[].inferenceProfileId" --output text

# The model ARNs (and so the destination Regions) behind one profile
aws bedrock get-inference-profile --region ap-southeast-1 \
  --inference-profile-identifier apac.amazon.nova-lite-v1:0 \
  --query "models[].modelArn"
```

## 4. IAM：最小權限呼叫

`Converse` 由 `bedrock:InvokeModel` 動作授權，`ConverseStream` 則由 `bedrock:InvokeModelWithResponseStream` 授權；並沒有獨立的 Converse 動作
（[Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)、
[Actions, resources, and condition keys for Amazon Bedrock](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html)）。

透過 inference profile 呼叫時，IAM 會檢查 profile **以及**請求可能被轉送到的每個區域中的 foundation model。AWS 為 Geographic profile 列出三項授權：profile ARN、來源區域的模型，以及所有目的地區域的模型，並加上 `bedrock:InferenceProfileArn` 條件，令模型只能經由該 profile 存取
（[Geographic cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html)、
[Prerequisites for inference profiles](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html)）。

以下政策讓角色從新加坡經 APAC profile 呼叫 Amazon Nova Lite，除此之外甚麼都不能做：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeApacNovaLiteProfile",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream"
      ],
      "Resource": "arn:aws:bedrock:ap-southeast-1:111122223333:inference-profile/apac.amazon.nova-lite-v1:0"
    },
    {
      "Sid": "InvokeNovaLiteOnlyThroughTheProfile",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream"
      ],
      "Resource": [
        "arn:aws:bedrock:ap-northeast-1::foundation-model/amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ap-northeast-2::foundation-model/amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ap-northeast-3::foundation-model/amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ap-south-1::foundation-model/amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ap-southeast-1::foundation-model/amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0"
      ],
      "Condition": {
        "StringEquals": {
          "bedrock:InferenceProfileArn": "arn:aws:bedrock:ap-southeast-1:111122223333:inference-profile/apac.amazon.nova-lite-v1:0"
        }
      }
    }
  ]
}
```

注意事項：

- Foundation model ARN 的帳戶欄位是空的（`::`）。Inference profile ARN 則包含你的帳戶 ID。
- 目的地列表來自模型卡。AWS 新增區域時，請用 `get-inference-profile` 重新檢查，否則新區域會返回 `AccessDeniedException`。
- 如果 SCP 限制了區域，就必須允許該 profile 的所有目的地區域，或為 `bedrock:InferenceProfileArn` 設定例外。

### Global profile

Global profile 需要第三項資源：不帶區域的 foundation model ARN，並以 `aws:RequestedRegion` 等於 `unspecified` 作條件
（[Global cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/global-cross-region-inference.html)）。
以從新加坡呼叫 Claude Haiku 4.5 為例：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "GlobalProfileInSourceRegion",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream"
      ],
      "Resource": "arn:aws:bedrock:ap-southeast-1:111122223333:inference-profile/global.anthropic.claude-haiku-4-5-20251001-v1:0",
      "Condition": {
        "StringEquals": {
          "aws:RequestedRegion": "ap-southeast-1"
        }
      }
    },
    {
      "Sid": "RegionalModelThroughGlobalProfile",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream"
      ],
      "Resource": "arn:aws:bedrock:ap-southeast-1::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0",
      "Condition": {
        "StringEquals": {
          "aws:RequestedRegion": "ap-southeast-1",
          "bedrock:InferenceProfileArn": "arn:aws:bedrock:ap-southeast-1:111122223333:inference-profile/global.anthropic.claude-haiku-4-5-20251001-v1:0"
        }
      }
    },
    {
      "Sid": "GlobalModelThroughGlobalProfile",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream"
      ],
      "Resource": "arn:aws:bedrock:::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0",
      "Condition": {
        "StringEquals": {
          "aws:RequestedRegion": "unspecified",
          "bedrock:InferenceProfileArn": "arn:aws:bedrock:ap-southeast-1:111122223333:inference-profile/global.anthropic.claude-haiku-4-5-20251001-v1:0"
        }
      }
    }
  ]
}
```

如要在整個組織禁止 Global 轉送，可在 `aws:RequestedRegion` 等於 `unspecified` 時拒絕 `bedrock:InvokeModel*`。IAM 基礎（角色、條件鍵、SCP）請參閱
[AWS IAM](/docs/cloud/aws/security-identity/iam)。

## 5. Converse API

`Converse` 為所有支援它的對話模型提供統一的請求和回應格式：包含 `user` 與 `assistant` 角色的 `messages`、可選的 `system` 提示、`inferenceConfig`（`maxTokens`、`temperature`、`topP`、`stopSequences`），以及可選的 `toolConfig` 和 `guardrailConfig`。回應包含 `output.message`、`stopReason` 及 token `usage`
（[Carry out a conversation with the Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html)、
[Converse API reference](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html)）。

範例使用 `apac.amazon.nova-lite-v1:0`，因為它可從新加坡呼叫、流量留在 APAC 之內，而且模型卡顯示它支援用戶端 tool calling。你可換成 `list-inference-profiles` 為你的帳戶返回的任何模型 ID 或 profile ID。

### AWS CLI

```bash
cat > messages.json <<'EOF'
[
  {
    "role": "user",
    "content": [{ "text": "In two sentences, what is an inference profile in Amazon Bedrock?" }]
  }
]
EOF

aws bedrock-runtime converse \
  --region ap-southeast-1 \
  --model-id apac.amazon.nova-lite-v1:0 \
  --messages file://messages.json \
  --inference-config '{"maxTokens": 300, "temperature": 0.2}' \
  --query "output.message.content[0].text" --output text
```

使用 `file://` 可避免巢狀 JSON 的引號問題，在 PowerShell 中尤其有用。

### Python：Converse 與 tool use

Tool use（function calling）是一個迴圈：你在 `toolConfig` 描述工具，模型以 `stopReason` `tool_use` 及一個或多個 `toolUse` 區塊回應，你的程式碼執行函數，再把輸出放進 `user` 訊息中的 `toolResult` 區塊送回
（[Tool use](https://docs.aws.amazon.com/bedrock/latest/userguide/tool-use.html)）。

```python
"""Converse with a client-side tool (function calling).

Example model: the APAC geographic inference profile for Amazon Nova Lite,
called from ap-southeast-1. Check what your account can use with
`aws bedrock list-inference-profiles` before copying the ID.
"""
import boto3

REGION = "ap-southeast-1"
MODEL_ID = "apac.amazon.nova-lite-v1:0"

client = boto3.client("bedrock-runtime", region_name=REGION)

TOOL_CONFIG = {
    "tools": [
        {
            "toolSpec": {
                "name": "get_order_status",
                "description": "Look up the shipping status of an order by its ID.",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "order_id": {
                                "type": "string",
                                "description": "Order ID, for example A-1001",
                            }
                        },
                        "required": ["order_id"],
                    }
                },
            }
        }
    ]
}


def get_order_status(order_id: str) -> dict:
    # Replace with a real lookup. Keep the result small and JSON-serialisable.
    return {"order_id": order_id, "status": "SHIPPED", "carrier": "example-post"}


def ask(question: str) -> str:
    messages = [{"role": "user", "content": [{"text": question}]}]

    for _ in range(5):  # hard stop so a confused model cannot loop forever
        response = client.converse(
            modelId=MODEL_ID,
            system=[{"text": "You are a support assistant. Use the tools for order data."}],
            messages=messages,
            inferenceConfig={"maxTokens": 512, "temperature": 0.2},
            toolConfig=TOOL_CONFIG,
        )
        usage = response["usage"]
        print(f"tokens in={usage['inputTokens']} out={usage['outputTokens']}")

        output_message = response["output"]["message"]
        messages.append(output_message)

        if response["stopReason"] != "tool_use":
            return "".join(block.get("text", "") for block in output_message["content"])

        tool_results = []
        for block in output_message["content"]:
            if "toolUse" not in block:
                continue
            tool_use = block["toolUse"]
            if tool_use["name"] == "get_order_status":
                result = get_order_status(**tool_use["input"])
                tool_results.append(
                    {
                        "toolResult": {
                            "toolUseId": tool_use["toolUseId"],
                            "content": [{"json": result}],
                        }
                    }
                )
            else:
                tool_results.append(
                    {
                        "toolResult": {
                            "toolUseId": tool_use["toolUseId"],
                            "content": [{"text": f"Unknown tool {tool_use['name']}"}],
                            "status": "error",
                        }
                    }
                )
        messages.append({"role": "user", "content": tool_results})

    raise RuntimeError("The tool loop did not finish in 5 turns")


if __name__ == "__main__":
    print(ask("Where is my order A-1001?"))
```

實際使用時容易出錯的地方：

- 在採取行動前先驗證 `tool_use["input"]`。Guardrails **不會**評估工具定義或 `toolUse` 輸入
  （[Use a guardrail with the Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html)）。
- 並非每個模型都支援所有 `toolChoice` 值（`auto`、`any`、`tool`），部分模型亦不接受在 `ConverseStream` 上使用工具。不支援的組合會返回 `ValidationException`。
- 保留完整的訊息歷史，包括 assistant 的 `toolUse` 訊息，否則模型會忘記自己在等待哪個 `toolUseId`。

### Python：ConverseStream

`ConverseStream` 返回一個事件串流：`messageStart`、`contentBlockStart`、`contentBlockDelta`、`contentBlockStop`、`messageStop`，以及最後一個帶 token 用量的 `metadata` 事件。

```python
import boto3

client = boto3.client("bedrock-runtime", region_name="ap-southeast-1")

response = client.converse_stream(
    modelId="apac.amazon.nova-lite-v1:0",  # example ID, check list-inference-profiles
    messages=[
        {"role": "user", "content": [{"text": "Explain VPC interface endpoints in three sentences."}]}
    ],
    inferenceConfig={"maxTokens": 400},
)

for event in response["stream"]:
    if "contentBlockDelta" in event:
        delta = event["contentBlockDelta"]["delta"]
        if "text" in delta:
            print(delta["text"], end="", flush=True)
    elif "messageStop" in event:
        print(f"\nstopReason: {event['messageStop']['stopReason']}")
    elif "metadata" in event:
        usage = event["metadata"]["usage"]
        print(f"tokens in={usage['inputTokens']} out={usage['outputTokens']}")
```

### JavaScript（AWS SDK v3）：ConverseStream

```js
// npm install @aws-sdk/client-bedrock-runtime
import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";

const client = new BedrockRuntimeClient({ region: "ap-southeast-1" });

const command = new ConverseStreamCommand({
  modelId: "apac.amazon.nova-lite-v1:0", // example ID, check list-inference-profiles
  messages: [
    { role: "user", content: [{ text: "Write a haiku about rain in Hong Kong." }] },
  ],
  inferenceConfig: { maxTokens: 200, temperature: 0.5 },
});

const response = await client.send(command);

for await (const event of response.stream) {
  if (event.contentBlockDelta?.delta?.text) {
    process.stdout.write(event.contentBlockDelta.delta.text);
  }
  if (event.metadata?.usage) {
    const { inputTokens, outputTokens } = event.metadata.usage;
    console.log(`\ntokens in=${inputTokens} out=${outputTokens}`);
  }
}
```

把它儲存為 `converse.mjs`（頂層 `await` 需要 ES module），並以 Node.js 18 或以上版本執行。指令和型別定義見
[AWS SDK for JavaScript v3 code examples for Amazon Bedrock Runtime](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_bedrock-runtime_code_examples.html)。

## 6. InvokeModel 與 Converse 的比較

| | `Converse` / `ConverseStream` | `InvokeModel` / `InvokeModelWithResponseStream` |
| --- | --- | --- |
| 請求內容 | 所有支援模型共用一個 Bedrock 格式 | 供應商的原生 JSON，每個模型系列都不同 |
| 切換模型 | 修改 `modelId` | 重寫請求和回應解析 |
| Tool use | 通用格式的 `toolConfig` | 因供應商而異（例如 Anthropic 的 `tools`） |
| Guardrails | `guardrailConfig` 欄位 | `guardrailIdentifier` 及 `guardrailVersion` 請求參數 |
| 嵌入、圖片生成 | 不支援 | 支援 |
| 供應商專屬功能 | 經 `additionalModelRequestFields` 提供 | 可使用所有原生欄位 |
| IAM 動作 | `bedrock:InvokeModel`（串流：`bedrock:InvokeModelWithResponseStream`） | 相同 |

我的原則：對話和代理用 `Converse`，因為一行就能換模型，日誌和測試亦更統一。嵌入、圖片模型以及 `Converse` 尚未提供的原生功能，則用 `InvokeModel`。

## 7. Knowledge Bases（RAG）

Knowledge Base 從資料來源匯入文件，切成區塊（chunk），以嵌入模型產生嵌入，並儲存向量。查詢時，`Retrieve` 返回相符的區塊，`RetrieveAndGenerate` 則再請模型連同引用來源作答
（[Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)）。

- **資料來源：** 常見做法是 S3 bucket，亦有其他連接器。匯入以同步作業形式執行，上載檔案後由你啟動。
- **向量儲存選項**
  （[prerequisites for your vector store](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-setup.html)）：
  Amazon OpenSearch Serverless、Amazon OpenSearch Service 託管叢集、Amazon S3 Vectors、Amazon Aurora PostgreSQL（pgvector）、Amazon Neptune Analytics（GraphRAG）、Pinecone、Redis Enterprise Cloud 及 MongoDB Atlas。主控台可替你快速建立其中部分選項。
- **ap-southeast-1 的嵌入模型：** Cohere Embed English v3 和 Embed Multilingual v3 列為新加坡支援的 Knowledge Base 嵌入模型
  （[supported models and Regions for Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-supported.html)）。
  請審慎選擇嵌入模型：日後更換就要重新嵌入所有內容。

以 boto3 查詢（`bedrock-agent-runtime` 用戶端）：

```python
import boto3

REGION = "ap-southeast-1"
ACCOUNT_ID = "111122223333"
KNOWLEDGE_BASE_ID = "YOUR_KB_ID"  # placeholder, from the console or list-knowledge-bases
MODEL_ARN = (
    f"arn:aws:bedrock:{REGION}:{ACCOUNT_ID}:inference-profile/apac.amazon.nova-lite-v1:0"
)

agent_runtime = boto3.client("bedrock-agent-runtime", region_name=REGION)

response = agent_runtime.retrieve_and_generate(
    input={"text": "What is the refund window for annual plans?"},
    retrieveAndGenerateConfiguration={
        "type": "KNOWLEDGE_BASE",
        "knowledgeBaseConfiguration": {
            "knowledgeBaseId": KNOWLEDGE_BASE_ID,
            "modelArn": MODEL_ARN,
            "retrievalConfiguration": {
                "vectorSearchConfiguration": {"numberOfResults": 5}
            },
        },
    },
)

print(response["output"]["text"])
for citation in response.get("citations", []):
    for ref in citation.get("retrievedReferences", []):
        print("-", ref.get("location", {}).get("s3Location", {}).get("uri"))

# Pass this back as sessionId=... to keep the conversation context.
print("sessionId:", response["sessionId"])
```

這個呼叫的 IAM 權限分三部分
（[Actions, resources, and condition keys for Amazon Bedrock](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html)）：

- `bedrock:RetrieveAndGenerate` 在 Service Authorization Reference 中沒有資源類型，所以只能以 `"Resource": "*"` 授予。同一個動作亦授權 `RetrieveAndGenerateStream`。
- `bedrock:Retrieve` 接受 knowledge base ARN，請把範圍限定在你的 knowledge base。
- 生成用的模型仍需要第 4 節的呼叫權限：inference profile ARN，以及每個目的地區域的 foundation model ARN。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RetrieveFromOneKnowledgeBase",
      "Effect": "Allow",
      "Action": "bedrock:Retrieve",
      "Resource": "arn:aws:bedrock:ap-southeast-1:111122223333:knowledge-base/YOUR_KB_ID"
    },
    {
      "Sid": "RetrieveAndGenerateHasNoResourceType",
      "Effect": "Allow",
      "Action": "bedrock:RetrieveAndGenerate",
      "Resource": "*"
    }
  ]
}
```

請把第 4 節政策中的兩條陳述式加到同一個角色，模型呼叫才會成功。請求和回應格式見
[RetrieveAndGenerate API reference](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent-runtime_RetrieveAndGenerate.html)。

[無伺服器 PDF 問答系統](/docs/cloud/aws/serverless-pdf-qa-architecture)一頁展示了 Knowledge Base 如何融入包含上載、同步及 API 的完整無伺服器架構。

## 8. Guardrails

Guardrail 是可重用、有版本的政策，用於篩查提示和回應
（[Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails.html)）：

| 政策 | 攔截內容 |
| --- | --- |
| Content filters | 仇恨、侮辱、色情、暴力、不當行為及提示攻擊，各自可設定強度 |
| Denied topics | 以自然語言定義的主題，例如投資建議 |
| Word filters | 你自己的字詞清單，以及 AWS 管理的粗言穢語清單 |
| Sensitive information filters | PII 類型及自訂正規表達式，可封鎖或遮蔽 |
| Contextual grounding check | 不以所提供來源為依據，或與查詢無關的回應 |
| Automated Reasoning checks | 與你定義的形式化政策相矛盾的回應 |

Guardrail 有兩種用法：

1. **附加到模型呼叫**：在 `Converse` 使用 `guardrailConfig`（在 `ConverseStream` 則用 `GuardrailStreamConfiguration`）。Guardrail 封鎖時，`stopReason` 為 `guardrail_intervened`，輸出則是你設定的封鎖訊息。
2. **獨立使用** `ApplyGuardrail`，在不呼叫模型的情況下評估任何文字。適用於不支援 guardrail 的模型、來自其他系統的內容，或在 RAG 流程兩端作檢查
   （[Use the ApplyGuardrail API](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-independent-api.html)）。

```python
import boto3

client = boto3.client("bedrock-runtime", region_name="ap-southeast-1")

GUARDRAIL_ID = "YOUR_GUARDRAIL_ID"  # placeholder
GUARDRAIL_VERSION = "1"  # use a numbered version in production, not DRAFT

# 1. Check user input on its own, without calling a model.
check = client.apply_guardrail(
    guardrailIdentifier=GUARDRAIL_ID,
    guardrailVersion=GUARDRAIL_VERSION,
    source="INPUT",
    content=[{"text": {"text": "My card number is 4111 1111 1111 1111"}}],
)
print(check["action"])  # GUARDRAIL_INTERVENED or NONE
for output in check.get("outputs", []):
    print(output["text"])

# 2. Attach the same guardrail to a Converse call.
response = client.converse(
    modelId="apac.amazon.nova-lite-v1:0",  # example ID, check list-inference-profiles
    messages=[{"role": "user", "content": [{"text": "Summarise our refund policy."}]}],
    guardrailConfig={
        "guardrailIdentifier": GUARDRAIL_ID,
        "guardrailVersion": GUARDRAIL_VERSION,
        "trace": "enabled",
    },
)
print(response["stopReason"])  # guardrail_intervened when the guardrail blocks
```

注意事項：

- 如果訊息包含任何 `guardContent` 區塊，就只會評估 `guardContent` 區塊。可藉此只篩查用戶問題，而不篩查冗長的系統提示。
- Guardrails 不評估工具定義或工具輸入（見第 5 節）。
- 呼叫日誌會擷取完整的請求及回應資料，包括被 guardrail 封鎖的提示，請保護好日誌目的地
  （[Model invocation logging](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)）。
- 部分模型不支援 guardrail（包括若干嵌入、重新排序及語音模型等）；呼叫會以 `ValidationException: Guardrail is not supported with the chosen model` 失敗
  （[Supported Regions and models for Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-supported.html)）。
  `ApplyGuardrail` 則不受模型限制。
- 帶 guardrail 的呼叫亦需要對 guardrail ARN 擁有 `bedrock:ApplyGuardrail` 權限。

## 9. Agents 與 AgentCore

- **Amazon Bedrock Agents**（現稱 Agents Classic）讓你在主控台以 action group 和 knowledge base 設定代理。AWS 已不再接受新用戶註冊；現有用戶可繼續使用，AWS 建議新項目改用 AgentCore
  （[Amazon Bedrock Agents](https://docs.aws.amazon.com/bedrock/latest/userguide/agents.html)）。
- **Amazon Bedrock AgentCore** 是一組服務，用於執行以任何框架（Strands Agents、LangGraph、CrewAI、LlamaIndex、OpenAI Agents SDK 等）及任何模型（Bedrock 內外皆可）建立的代理。服務包括 Runtime（具工作階段隔離的無伺服器代理託管）、Memory、Gateway（把 API 和 Lambda 函數轉成 MCP 工具）、Identity、Code Interpreter、Browser、Observability、Evaluations 及 Policy
  （[What is Amazon Bedrock AgentCore?](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html)）。

AgentCore 的區域可用性，於 2026/12/24 在
[Supported AWS Regions for AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html)
核實：

- **ap-east-1（香港）：** 未有列出，所以 AgentCore 在該區域不可用。
- **ap-southeast-1（新加坡）：** Harness、Runtime、Memory、Gateway、Identity、Built-in Tools、Observability、Policy、Evaluations、Optimization、Payments 及 Web Search Tool 可用。AWS Agent Registry、Web Search API、Web Answer 及 payments for agentic e-commerce 不可用。

代理工具方面，請參閱
[Model Context Protocol](/docs/artificial-intelligence/ai-agents/model-context-protocol) 筆記。

## 10. Terraform：guardrail 與呼叫政策

以下設定會建立一個 guardrail、發佈版本 1，並為第 4 節的 APAC Nova Lite profile 建立最小權限政策。資源名稱和參數取自
[aws_bedrock_guardrail](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/bedrock_guardrail)
及
[aws_bedrock_guardrail_version](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/bedrock_guardrail_version)
的 provider 文件。此程式碼僅作示範，未經 `terraform plan` 驗證。

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.6" # 6.6.0 added content_policy_config.tier_config
    }
  }
}

# Bedrock is not available in ap-east-1, so manage it in Singapore.
provider "aws" {
  region = "ap-southeast-1"
}

data "aws_caller_identity" "current" {}

locals {
  profile_id  = "apac.amazon.nova-lite-v1:0"
  model_id    = "amazon.nova-lite-v1:0"
  profile_arn = "arn:aws:bedrock:ap-southeast-1:${data.aws_caller_identity.current.account_id}:inference-profile/${local.profile_id}"

  # Destination Regions of the APAC profile from ap-southeast-1 (check with get-inference-profile).
  destination_regions = [
    "ap-northeast-1",
    "ap-northeast-2",
    "ap-northeast-3",
    "ap-south-1",
    "ap-southeast-1",
    "ap-southeast-2",
  ]
}

resource "aws_bedrock_guardrail" "app" {
  name                      = "app-default"
  description               = "Baseline guardrail for the support assistant"
  blocked_input_messaging   = "Sorry, I cannot help with that request."
  blocked_outputs_messaging = "Sorry, I cannot provide that response."

  content_policy_config {
    filters_config {
      type            = "HATE"
      input_strength  = "HIGH"
      output_strength = "HIGH"
    }
    filters_config {
      type            = "PROMPT_ATTACK"
      input_strength  = "HIGH"
      output_strength = "NONE"
    }
    tier_config {
      tier_name = "CLASSIC"
    }
  }

  sensitive_information_policy_config {
    pii_entities_config {
      type   = "CREDIT_DEBIT_CARD_NUMBER"
      action = "BLOCK"
    }
    pii_entities_config {
      type   = "EMAIL"
      action = "ANONYMIZE"
    }
  }

  word_policy_config {
    managed_word_lists_config {
      type = "PROFANITY"
    }
  }
}

resource "aws_bedrock_guardrail_version" "app" {
  guardrail_arn = aws_bedrock_guardrail.app.guardrail_arn
  description   = "First published version"
}

data "aws_iam_policy_document" "invoke" {
  statement {
    sid       = "InvokeProfile"
    actions   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [local.profile_arn]
  }

  statement {
    sid       = "InvokeModelOnlyThroughProfile"
    actions   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [for r in local.destination_regions : "arn:aws:bedrock:${r}::foundation-model/${local.model_id}"]

    condition {
      test     = "StringEquals"
      variable = "bedrock:InferenceProfileArn"
      values   = [local.profile_arn]
    }
  }

  statement {
    sid       = "UseGuardrail"
    actions   = ["bedrock:ApplyGuardrail"]
    resources = [aws_bedrock_guardrail.app.guardrail_arn]
  }
}

resource "aws_iam_policy" "bedrock_invoke" {
  name   = "bedrock-invoke-nova-lite-apac"
  policy = data.aws_iam_policy_document.invoke.json
}

output "guardrail_id" {
  value = aws_bedrock_guardrail.app.guardrail_id
}

output "guardrail_version" {
  value = aws_bedrock_guardrail_version.app.version
}
```

## 11. 成本、配額與節流

Bedrock 有多種定價模式。由於價格因模型、區域及推論選項而異，我不在此引用價格；請參閱
[Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/) 頁面。

| 模式 | 收費方式 | 適用情況 |
| --- | --- | --- |
| On-demand | 按輸入及輸出 token 計費（部分模型按圖片或請求計費） | 大部分工作負載的預設選擇 |
| Service tiers | Priority、Standard（預設）及 Flex 按需層級，另有 Reserved，按每個請求選擇 | 在受支援模型上以延遲換取價格（[service tiers](https://docs.aws.amazon.com/bedrock/latest/userguide/service-tiers-inference.html)） |
| Batch inference | 在 S3 提交 JSONL 檔案，結果寫入 S3。定價頁面指出部分模型的批次價格比 on-demand 便宜 50%。 | 離線作業：評估、資料充實、補回舊資料（[batch inference](https://docs.aws.amazon.com/bedrock/latest/userguide/batch-inference.html)） |
| Provisioned Throughput | 按模型單位每小時計費，可選無承諾或 1 個月、6 個月期。只限 In-Region。自訂模型必須使用。 | 穩定的大流量、自訂模型（[Provisioned Throughput](https://docs.aws.amazon.com/bedrock/latest/userguide/prov-throughput.html)） |

配額按帳戶和區域計算，以每個模型的每分鐘請求數及每分鐘 token 數衡量，跨區域 profile 另有獨立配額。Global profile 的配額在來源區域管理。提高配額需經 Service Quotas 申請，不會自動調整
（[Quotas for Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/quotas.html)）。

### Prompt caching

對受支援的模型，在一段冗長而穩定的前綴（系統提示、工具定義、文件）之後放置 `cachePoint` 區塊，之後的請求便可從快取讀取這部分，價格更低、延遲更短。預設存活時間為 5 分鐘；部分模型接受 `"ttl": "1h"`，向不支援的模型傳送 `ttl` 會返回 `ValidationException`
（[Prompt caching](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html)）。

```json
{
  "system": [
    { "text": "Long, stable instructions and reference material go here." },
    { "cachePoint": { "type": "default" } }
  ],
  "messages": [
    { "role": "user", "content": [{ "text": "First question about the material." }] }
  ]
}
```

### 重試與逾時

`ThrottlingException`（HTTP 429）代表超出帳戶配額。`ServiceUnavailableException`（503）及模型過載錯誤（529）屬暫時性的容量錯誤。三者都應以指數退避加隨機抖動重試
（[API error codes](https://docs.aws.amazon.com/bedrock/latest/userguide/troubleshooting-api-error-codes.html)）。
AWS SDK 已內建這個機制；只需提高嘗試次數並使用 adaptive 模式，它亦會在用戶端限制請求速率
（[Retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)）：

```python
import boto3
from botocore.config import Config

config = Config(
    retries={"max_attempts": 8, "mode": "adaptive"},
    read_timeout=300,  # long generations can exceed the 60 second default
    connect_timeout=10,
    tcp_keepalive=True,  # see the note on 350 second idle timeouts below
)

client = boto3.client("bedrock-runtime", region_name="ap-southeast-1", config=config)
```

NAT gateway、介面 VPC 端點及 Network Load Balancer 會中斷閒置 350 秒的 TCP 連線。AWS 建議在 SDK 啟用 `tcp_keepalive`，**並**把作業系統的 keep-alive 間隔（Linux 的 `net.ipv4.tcp_keepalive_time`，預設 7200 秒）調低至 350 秒以下；只設定其中一項並不足夠。

重試無法解決配額過小的問題。如果持續被節流，請申請提高配額、以跨區域 profile 分散負載，或把非互動工作移到批次處理。

## 12. 可觀測性與安全

- **模型呼叫日誌**預設停用。按區域啟用後，可把請求及回應內容和中繼資料送到 CloudWatch Logs、S3 或兩者；目的地必須在同一帳戶及區域
  （[Model invocation logging](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)）。
  日誌包含提示和輸出，請視為敏感資料處理。
- **CloudTrail** 以管理事件或資料事件記錄 Bedrock API 呼叫，包括 runtime 呼叫（[Monitor Amazon Bedrock API calls using CloudTrail](https://docs.aws.amazon.com/bedrock/latest/userguide/logging-using-cloudtrail.html)）。
- **PrivateLink：** 為 `com.amazonaws.ap-southeast-1.bedrock-runtime`（以及按需要的 `bedrock`、`bedrock-agent`、`bedrock-agent-runtime`）建立介面 VPC 端點，令流量不經互聯網。可附加端點政策，限制可使用的主體和模型
  （[Interface VPC endpoints](https://docs.aws.amazon.com/bedrock/latest/userguide/vpc-interface-endpoints.html)）。
  ap-east-1 的工作負載仍須經你的跨區域網絡設計（例如 VPC peering 或 Transit Gateway）連到新加坡端點；我未有核實 Bedrock 是否有原生的跨區域 PrivateLink 選項。
- **你的資料：** AWS 表示模型供應商無法存取 Bedrock 日誌或客戶的提示和生成內容
  （[Data protection](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html)）。
  FAQs 亦指出，AWS 及第三方模型供應商不會使用 Bedrock 的輸入或輸出來訓練 Amazon Nova、Amazon Titan 或任何第三方模型，而輸入和輸出亦不會與模型供應商分享（[Amazon Bedrock FAQs](https://aws.amazon.com/bedrock/faqs/)）。

以 AWS CLI 設定日誌的範例（bucket、log group 和角色均為佔位名稱，需要先自行建立）：

```bash
cat > logging-config.json <<'EOF'
{
  "cloudWatchConfig": {
    "logGroupName": "/bedrock/invocations",
    "roleArn": "arn:aws:iam::111122223333:role/bedrock-invocation-logging"
  },
  "s3Config": {
    "bucketName": "example-bedrock-invocation-logs",
    "keyPrefix": "ap-southeast-1/"
  },
  "textDataDeliveryEnabled": true,
  "imageDataDeliveryEnabled": false,
  "embeddingDataDeliveryEnabled": false
}
EOF

aws bedrock put-model-invocation-logging-configuration \
  --region ap-southeast-1 \
  --logging-config file://logging-config.json
```

## 13. 本機測試

單元測試不應呼叫 Bedrock：這會產生費用，需要網絡和憑證，而且模型輸出並不確定。有兩個選擇：

- **moto：** 截至 2026/12/24，moto 文件中 `bedrock-runtime` 只標示 `invoke_model` 已實作；`converse`、`converse_stream` 和 `apply_guardrail` 都未實作，暫時不適用於基於 Converse 的程式碼。
- **botocore Stubber：** 預先排入一個固定回應，並斷言確切的請求參數。它適用於任何操作，而且永不開啟網絡連線。

```python
import boto3
from botocore.stub import Stubber

MODEL_ID = "apac.amazon.nova-lite-v1:0"


def summarise(client, text: str) -> str:
    response = client.converse(
        modelId=MODEL_ID,
        messages=[{"role": "user", "content": [{"text": f"Summarise: {text}"}]}],
    )
    return response["output"]["message"]["content"][0]["text"]


def test_summarise_returns_model_text():
    # Dummy credentials so the test never reads a real profile.
    client = boto3.client(
        "bedrock-runtime",
        region_name="ap-southeast-1",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",
    )
    stubbed_response = {
        "output": {"message": {"role": "assistant", "content": [{"text": "A short summary."}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 12, "outputTokens": 4, "totalTokens": 16},
        "metrics": {"latencyMs": 120},
    }
    expected_params = {
        "modelId": MODEL_ID,
        "messages": [{"role": "user", "content": [{"text": "Summarise: hello"}]}],
    }

    with Stubber(client) as stubber:
        stubber.add_response("converse", stubbed_response, expected_params)
        assert summarise(client, "hello") == "A short summary."
        stubber.assert_no_pending_responses()
```

以 `pytest` 執行。如要模擬節流，可使用
`stubber.add_client_error("converse", service_error_code="ThrottlingException", http_status_code=429)`。
如需在手提電腦上真正呼叫 AWS，請按 [AWS IAM](/docs/cloud/aws/security-identity/iam) 所述使用短期憑證和設定檔。

## 14. 常見錯誤

| 錯誤 | 常見原因 | 解決方法 |
| --- | --- | --- |
| `AccessDeniedException`（403） | IAM 允許 profile，但沒有允許每個目的地區域的模型；SCP 封鎖了某個目的地區域；首次呼叫第三方模型時欠缺 `aws-marketplace` 權限；明確拒絕 | 補上欠缺的 ARN（第 4 節）、修正 SCP、加上 Marketplace 權限並等候最多 2 分鐘 |
| `ValidationException`（400），常見的訊息指該模型不支援 on-demand throughput（錯誤代碼頁面並未記載此字句） | 只經 inference profile 提供的模型，你卻傳入了原始模型 ID。例如 [Claude Haiku 4.5 model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-4-5.html) 在 `bedrock-runtime` 下沒有列出模型 ID 及 In-Region 端點，只有 Geo 及 Global inference ID | 使用 `list-inference-profiles` 返回的 Geo profile ID（例如 `apac.`，視乎模型是否提供）或 `global.` profile ID |
| `ValidationException`（400），其他 | 該模型不支援的 `toolChoice` 或串流工具；guardrail 用於不支援的模型；模型不支援 cache point 上的 `ttl`；訊息次序錯誤 | 查閱模型卡及 Converse API reference |
| `ThrottlingException`（429） | 每分鐘 token 數或請求數超出配額 | Adaptive 重試、提高配額、跨區域 profile、批次處理 |
| `ResourceNotFoundException`（404） | 模型 ID 錯誤、模型在該區域未提供，或 knowledge base、guardrail ID 錯誤；Anthropic 的 `FTUFormNotFilled` 錯誤亦返回 404 | 以 `list-foundation-models` 及 `list-inference-profiles` 核對 ID；提交 Anthropic 用途表格 |
| Could not connect to the endpoint URL | 用戶端區域是沒有 Bedrock 端點的 `ap-east-1` | 把 Bedrock 用戶端區域設為 `ap-southeast-1` |

## 參考資料

- [What is Amazon Bedrock?](https://docs.aws.amazon.com/bedrock/latest/userguide/what-is-bedrock.html)
- [Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)
- [Amazon Bedrock endpoints and quotas (AWS General Reference)](https://docs.aws.amazon.com/general/latest/gr/bedrock.html)
- [Model support by AWS Region in Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html)
- [Amazon Nova Lite model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-lite.html)
- [Increase throughput with cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html)
- [Geographic cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html)
- [Global cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/global-cross-region-inference.html)
- [Prerequisites for inference profiles](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html)
- [Actions, resources, and condition keys for Amazon Bedrock](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html)
- [Carry out a conversation with the Converse API operations](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html)
- [Converse API reference](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html)
- [Use a tool to complete an Amazon Bedrock model response](https://docs.aws.amazon.com/bedrock/latest/userguide/tool-use.html)
- [AWS SDK for JavaScript v3 code examples for Amazon Bedrock Runtime](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_bedrock-runtime_code_examples.html)
- [Retrieve data and generate AI responses with Amazon Bedrock Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)
- [Prerequisites for using a vector store you created for a knowledge base](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-setup.html)
- [Supported models and Regions for Amazon Bedrock Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-supported.html)
- [RetrieveAndGenerate API reference](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent-runtime_RetrieveAndGenerate.html)
- [Detect and filter harmful content by using Amazon Bedrock Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails.html)
- [Include a guardrail with the Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html)
- [Use the ApplyGuardrail API in your application](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-independent-api.html)
- [Supported Regions and models for Amazon Bedrock Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-supported.html)
- [Automate tasks in your application using AI agents (Agents Classic)](https://docs.aws.amazon.com/bedrock/latest/userguide/agents.html)
- [What is Amazon Bedrock AgentCore?](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html)
- [Supported AWS Regions for Amazon Bedrock AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html)
- [Terraform aws_bedrock_guardrail](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/bedrock_guardrail)
- [Terraform aws_bedrock_guardrail_version](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/bedrock_guardrail_version)
- [Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)
- [Service tiers for inference](https://docs.aws.amazon.com/bedrock/latest/userguide/service-tiers-inference.html)
- [Process multiple prompts with batch inference](https://docs.aws.amazon.com/bedrock/latest/userguide/batch-inference.html)
- [Provisioned Throughput](https://docs.aws.amazon.com/bedrock/latest/userguide/prov-throughput.html)
- [Quotas for Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/quotas.html)
- [Prompt caching for faster model inference](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html)
- [Amazon Bedrock API error codes](https://docs.aws.amazon.com/bedrock/latest/userguide/troubleshooting-api-error-codes.html)
- [Claude Haiku 4.5 model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-4-5.html)
- [Retry behavior (AWS SDKs and Tools Reference Guide)](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)
- [Monitor model invocation using CloudWatch Logs and Amazon S3](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)
- [Monitor Amazon Bedrock API calls using CloudTrail](https://docs.aws.amazon.com/bedrock/latest/userguide/logging-using-cloudtrail.html)
- [Use interface VPC endpoints (AWS PrivateLink) with Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/vpc-interface-endpoints.html)
- [Data protection in Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html)
- [Amazon Bedrock FAQs](https://aws.amazon.com/bedrock/faqs/)
