---
sidebar_position: 1
description: "A hands-on guide to Amazon Bedrock covering model access, Region availability for ap-east-1 and ap-southeast-1, least-privilege IAM for inference profiles, the Converse API with tool use, Knowledge Bases, Guardrails, AgentCore, Terraform, cost, quotas and common errors."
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

# Amazon Bedrock: Models, Converse API, RAG, Guardrails and Agents

Amazon Bedrock is a fully managed, serverless service that gives you API access to foundation
models (FMs) from Amazon and third-party providers such as Anthropic, Meta, Mistral AI, Cohere
and OpenAI. You do not manage GPUs or endpoints: you call an API with a model ID, pay per token
(or per image, or per hour of reserved capacity), and Bedrock runs the model
([What is Amazon Bedrock?](https://docs.aws.amazon.com/bedrock/latest/userguide/what-is-bedrock.html)).
Around the model APIs, Bedrock adds managed building blocks: Knowledge Bases for retrieval
augmented generation (RAG), Guardrails for content safety, and Amazon Bedrock AgentCore for
running agents in production.

This page is the practical subset I use when wiring Bedrock into an application. All examples use
the placeholder account `111122223333` and the Regions I work in: **ap-east-1 (Hong Kong)** as the
default and **ap-southeast-1 (Singapore)** as the second Region. Read section 3 before anything
else, because Bedrock is not available in Hong Kong. All facts were checked against AWS
documentation on 2026/12/24. The model catalog changes often, so treat every model ID here as an
example and confirm it with the commands in section 3.

For a full reference architecture that uses Bedrock for document Q&A, see
[Serverless PDF Q&A](/docs/cloud/aws/serverless-pdf-qa-architecture).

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

## 1. What Amazon Bedrock is

| Building block | What it does | API endpoint (service prefix) |
| --- | --- | --- |
| Model catalog | Serverless FMs for text, chat, embeddings, images and more | `bedrock` (control plane) |
| Runtime | `Converse`, `ConverseStream`, `InvokeModel`, `InvokeModelWithResponseStream`, `ApplyGuardrail` | `bedrock-runtime` |
| Knowledge Bases | Managed RAG: ingest from S3 and other sources, embed, store in a vector store, retrieve | `bedrock-agent` (build), `bedrock-agent-runtime` (query) |
| Guardrails | Content filters, denied topics, word filters, PII masking, grounding checks | `bedrock` (build), `bedrock-runtime` (apply) |
| AgentCore | Runtime, memory, gateway, identity and observability for agents | `bedrock-agentcore` |
| Batch and Provisioned Throughput | Offline jobs from S3, reserved capacity in model units | `bedrock` |

Model cards also list a second inference endpoint, `bedrock-mantle`, that serves OpenAI and
Anthropic compatible APIs for some models. This page uses `bedrock-runtime`, which is what the AWS
SDKs and the AWS CLI call by default.

## 2. Model access

The old "request model access" step is gone for most cases
([Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)):

- **Access to many serverless models is enabled by default** in all commercial Regions where the model
  is supported. The Model access page in the console now applies only to AWS GovCloud (US).
- **Third-party models are sold through AWS Marketplace.** The first time you invoke one, Bedrock
  starts the subscription in the background and accepts the provider EULA. This can take up to 15
  minutes. The caller needs `aws-marketplace:Subscribe`, `aws-marketplace:Unsubscribe` and
  `aws-marketplace:ViewSubscriptions` for that first call, and the account needs a valid payment
  method. If a prerequisite is missing, later calls return `AccessDeniedException`; after you fix
  it, allow up to 2 minutes.
- **Anthropic needs a one-time use-case form** (First Time Use, FTU) for models older than Claude
  Opus 4.7, for example Claude Sonnet 4.6, Claude Opus 4.6 and Claude Haiku 4.5. Submit it in the
  console or with the `PutUseCaseForModelAccess` API, once per account or once at the
  organization's management account. The form does not apply to Anthropic models accessed through
  the `bedrock-mantle` endpoint. Without it, `bedrock-runtime` calls fail with the
  `FTUFormNotFilled` error
  ([API error codes](https://docs.aws.amazon.com/bedrock/latest/userguide/troubleshooting-api-error-codes.html)).
- **Some models need additional account-level access** that a Marketplace subscription does not
  grant. AWS tells you to contact AWS Sales if you still get `AccessDeniedException` after
  completing the prerequisites.
- **To block a model, deny it in IAM or an SCP, with one statement per endpoint.** For
  `bedrock-runtime`, deny `bedrock:*` on the foundation model ARN; this covers `InvokeModel`,
  `Converse`, the streaming variants, batch inference and calls through inference profiles. For
  `bedrock-mantle`, deny `bedrock-mantle:CreateInference`, `bedrock-mantle:CountTokens` and
  `bedrock-mantle:CreateFineTuningJob`; these actions take no model ARN, so scope them with the
  `bedrock-mantle:Model` condition key. SCPs do not apply to the management account, so use an IAM
  policy there. Denying `aws-marketplace:Subscribe` alone does not block access. The "Block access
  to a model" section of
  [Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)
  has a complete two-statement example policy.

:::tip
The Amazon Nova example used throughout this page is an Amazon model, so it does not need the
Anthropic form. That makes it a convenient first test of IAM and networking.
:::

## 3. Regions: Hong Kong and Singapore

What I verified on 2026/12/24:

| Region | Bedrock available? | Evidence |
| --- | --- | --- |
| ap-east-1 (Hong Kong) | **No.** No `bedrock` or `bedrock-runtime` endpoint, and the Region is absent from every model table. | [Amazon Bedrock endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/bedrock.html), [Model support by Region](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html) |
| ap-southeast-1 (Singapore) | **Yes.** `bedrock.ap-southeast-1.amazonaws.com` and `bedrock-runtime.ap-southeast-1.amazonaws.com` are listed. | Same two pages |

Do not confuse ap-east-1 with **ap-east-2 (Taipei)**, which does appear in Bedrock tables. A
workload that runs in Hong Kong has to call Bedrock in another Region, usually Singapore. That has
three consequences:

1. **Latency.** Every call crosses from Hong Kong to Singapore (and possibly further, see below).
2. **Data residency.** Prompts and responses are processed outside Hong Kong. Check this against
   your compliance requirements before you build.
3. **Configuration.** Set `region_name="ap-southeast-1"` on the Bedrock client explicitly. If your
   SDK picks up `AWS_REGION=ap-east-1` from the environment, the call fails because the endpoint
   does not exist.

### Inference options: In-Region, Geographic and Global

The model support table lists three ways to run each model from a source Region
([Model support by Region](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html),
[Cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html)):

| Option | Model ID you pass | Where it runs |
| --- | --- | --- |
| In-Region | The bare model ID, for example `anthropic.claude-sonnet-5` | Only in the Region you call |
| Geographic cross-Region inference | A profile with a geography prefix: `us.`, `eu.`, `apac.`, `jp.`, `au.`, `ca.`, `in.` | Any destination Region in that geography |
| Global cross-Region inference | A profile with the `global.` prefix | Any supported commercial Region worldwide |

Cross-Region inference costs the same as in-Region for Geographic profiles; Global profiles are
priced from the source Region and are about 10% cheaper on input and output tokens than Geographic
profiles
([Global cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/global-cross-region-inference.html)).
CloudWatch metrics and CloudTrail events stay in the source Region. Provisioned Throughput works
only in-Region.

Selected models with ap-southeast-1 as the source Region, from the model support table on
2026/12/24 (Yes means the option is listed for Singapore):

| Model | In-Region | Geo `apac.` | Global |
| --- | --- | --- | --- |
| Anthropic Claude Sonnet 5 | Yes | No | Yes |
| Anthropic Claude Sonnet 4.6 | No | No | Yes |
| Anthropic Claude Haiku 4.5 | No | No | Yes |
| Amazon Nova Pro, Nova Lite, Nova Micro | No | Yes | No |
| Amazon Nova 2 Lite | No | No | Yes |
| Cohere Embed English v3, Embed Multilingual v3 | Yes | No | No |
| Cohere Embed v4 | No | No | Yes |

Titan Text Embeddings V2 is not listed for ap-southeast-1, which matters when you pick an
embedding model for a Knowledge Base (section 7).

:::warning
Geographic and Global profiles can route a request to another Region. From Singapore, the
`apac.amazon.nova-lite-v1:0` profile lists these destination Regions: ap-northeast-1 (Tokyo),
ap-northeast-2 (Seoul), ap-northeast-3 (Osaka), ap-south-1 (Mumbai), ap-southeast-1 (Singapore)
and ap-southeast-2 (Sydney)
([Amazon Nova Lite model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-lite.html)).
`global.` profiles can leave Asia entirely. If you need single-Region processing, pick a model with
In-Region support in your source Region.
:::

### Finding model and profile IDs

Model IDs and profiles change every few months. Look them up instead of copying IDs from blog
posts (including this one):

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

## 4. IAM: least-privilege invocation

`Converse` is authorized by the `bedrock:InvokeModel` action and `ConverseStream` by
`bedrock:InvokeModelWithResponseStream`; there are no separate Converse actions
([Request access to models](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html),
[Actions, resources, and condition keys for Amazon Bedrock](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html)).

When you call through an inference profile, IAM checks the profile **and** the foundation model in
every Region the request can be routed to. AWS documents three grants for a Geographic profile:
the profile ARN, the model in the source Region, and the model in all destination Regions, with a
`bedrock:InferenceProfileArn` condition so the model can only be reached through that profile
([Geographic cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html),
[Prerequisites for inference profiles](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html)).

This policy lets a role call Amazon Nova Lite through the APAC profile from Singapore, and
nothing else:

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

Notes:

- Foundation model ARNs have an empty account field (`::`). Inference profile ARNs include your
  account ID.
- The destination list comes from the model card. Re-check it with `get-inference-profile` when
  AWS adds Regions, or the new Region returns `AccessDeniedException`.
- If an SCP restricts Regions, it must allow every destination Region of the profile, or carve out
  an exception for `bedrock:InferenceProfileArn`.

### Global profiles

Global profiles need a third resource: a Region-less foundation model ARN, matched with
`aws:RequestedRegion` set to `unspecified`
([Global cross-Region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/global-cross-region-inference.html)).
For Claude Haiku 4.5 from Singapore:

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

To forbid Global routing across an organization, deny `bedrock:InvokeModel*` when
`aws:RequestedRegion` equals `unspecified`. For IAM fundamentals (roles, condition keys, SCPs), see
[AWS IAM](/docs/cloud/aws/security-identity/iam).

## 5. The Converse API

`Converse` gives you one request and response shape for every chat model that supports it:
`messages` with `user` and `assistant` roles, an optional `system` prompt, `inferenceConfig`
(`maxTokens`, `temperature`, `topP`, `stopSequences`), and optional `toolConfig` and
`guardrailConfig`. The response contains `output.message`, a `stopReason` and token `usage`
([Carry out a conversation with the Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html),
[Converse API reference](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html)).

The examples use `apac.amazon.nova-lite-v1:0` because it is callable from Singapore, keeps traffic
inside APAC, and supports client-side tool calling according to its model card. Swap in any model
ID or profile ID that `list-inference-profiles` returns for your account.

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

Using `file://` avoids quoting problems with nested JSON, especially in PowerShell.

### Python: Converse with tool use

Tool use (function calling) is a loop: you describe tools in `toolConfig`, the model answers with
`stopReason` `tool_use` and one or more `toolUse` blocks, your code runs the function, and you
send the output back as a `toolResult` block in a `user` message
([Tool use](https://docs.aws.amazon.com/bedrock/latest/userguide/tool-use.html)).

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

Things that bite in practice:

- Validate `tool_use["input"]` before you act on it. Guardrails do **not** evaluate tool
  definitions or `toolUse` input
  ([Use a guardrail with the Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html)).
- Not every model supports every `toolChoice` value (`auto`, `any`, `tool`), and some models
  reject tools on `ConverseStream`. Unsupported combinations return `ValidationException`.
- Keep the full message history, including the assistant `toolUse` message, or the model loses
  track of which `toolUseId` it is waiting for.

### Python: ConverseStream

`ConverseStream` returns an event stream: `messageStart`, `contentBlockStart`,
`contentBlockDelta`, `contentBlockStop`, `messageStop` and a final `metadata` event with token
usage.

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

### JavaScript (AWS SDK v3): ConverseStream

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

Save it as `converse.mjs` (top-level `await` needs an ES module) and run it with Node.js 18 or
later. The command and type definitions are in the
[AWS SDK for JavaScript v3 code examples for Amazon Bedrock Runtime](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_bedrock-runtime_code_examples.html).

## 6. InvokeModel vs Converse

| | `Converse` / `ConverseStream` | `InvokeModel` / `InvokeModelWithResponseStream` |
| --- | --- | --- |
| Request body | One Bedrock schema for all supporting models | The provider's native JSON, different per model family |
| Switching models | Change `modelId` | Rewrite the request and response parsing |
| Tool use | `toolConfig` in a common format | Provider-specific (for example Anthropic `tools`) |
| Guardrails | `guardrailConfig` field | `guardrailIdentifier` and `guardrailVersion` request parameters |
| Embeddings, image generation | Not supported | Supported |
| Provider-only features | Exposed through `additionalModelRequestFields` | Full access to every native field |
| IAM action | `bedrock:InvokeModel` (stream: `bedrock:InvokeModelWithResponseStream`) | Same |

My rule: use `Converse` for chat and agents, because it lets you change models with one line and
makes logging and tests uniform. Use `InvokeModel` for embeddings, image models, and native
features that `Converse` does not expose yet.

## 7. Knowledge Bases (RAG)

A Knowledge Base ingests documents from a data source, splits them into chunks, embeds them with
an embedding model, and stores the vectors. At query time, `Retrieve` returns matching chunks and
`RetrieveAndGenerate` also asks a model to answer with citations
([Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base.html)).

- **Data source:** an S3 bucket is the common choice; other connectors exist. Ingestion runs as a
  sync job that you start after uploading files.
- **Vector store options**
  ([prerequisites for your vector store](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-setup.html)):
  Amazon OpenSearch Serverless, Amazon OpenSearch Service managed clusters, Amazon S3 Vectors,
  Amazon Aurora PostgreSQL (pgvector), Amazon Neptune Analytics (GraphRAG), Pinecone, Redis
  Enterprise Cloud and MongoDB Atlas. The console can quick-create some of these for you.
- **Embedding model in ap-southeast-1:** Cohere Embed English v3 and Embed Multilingual v3 are
  listed as supported Knowledge Base embedding models in Singapore
  ([supported models and Regions for Knowledge Bases](https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-supported.html)).
  Choose the embedding model carefully: changing it later means re-embedding everything.

Querying with boto3 (the `bedrock-agent-runtime` client):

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

IAM for this call has three parts
([Actions, resources, and condition keys for Amazon Bedrock](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html)):

- `bedrock:RetrieveAndGenerate` has no resource type in the Service Authorization Reference, so it
  can only be granted on `"Resource": "*"`. The same action also authorizes
  `RetrieveAndGenerateStream`.
- `bedrock:Retrieve` takes the knowledge base ARN, so scope it to your knowledge base.
- The generation model still needs the invoke permissions from section 4: the inference profile
  ARN and the foundation model ARNs in every destination Region.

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

Add the two statements from the section 4 policy to the same role so the model call succeeds. The
request and response shapes are in the
[RetrieveAndGenerate API reference](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent-runtime_RetrieveAndGenerate.html).

The [Serverless PDF Q&A](/docs/cloud/aws/serverless-pdf-qa-architecture) page shows how a
Knowledge Base fits into a full serverless architecture with upload, sync and an API.

## 8. Guardrails

A guardrail is a reusable, versioned policy that screens prompts and responses
([Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails.html)):

| Policy | What it catches |
| --- | --- |
| Content filters | Hate, insults, sexual, violence, misconduct, and prompt attacks, each with a strength level |
| Denied topics | Topics you define in natural language, such as investment advice |
| Word filters | Your own word list and an AWS-managed profanity list |
| Sensitive information filters | PII types and custom regex, either blocked or masked |
| Contextual grounding check | Responses not grounded in the provided source or not relevant to the query |
| Automated Reasoning checks | Responses that contradict a formal policy you define |

You can use a guardrail in two ways:

1. **Attached to a model call** with `guardrailConfig` on `Converse` (or
   `GuardrailStreamConfiguration` on `ConverseStream`). When the guardrail blocks, `stopReason`
   is `guardrail_intervened` and the output is your configured blocked message.
2. **Standalone** with `ApplyGuardrail`, which evaluates any text without calling a model. Use it
   for models that do not support guardrails, for content from other systems, or for checks at
   both ends of a RAG pipeline
   ([Use the ApplyGuardrail API](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-independent-api.html)).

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

Gotchas:

- If a message contains any `guardContent` block, only the `guardContent` blocks are evaluated.
  Use this to screen the user question but not a long system prompt.
- Guardrails do not evaluate tool definitions or tool input (see section 5).
- Invocation logs capture full request and response data, including prompts a guardrail blocked,
  so protect the log destination
  ([Model invocation logging](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)).
- Some models do not support guardrails (several embedding, rerank and speech models, among
  others); the call fails with `ValidationException: Guardrail is not supported with the chosen
  model`
  ([Supported Regions and models for Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-supported.html)).
  `ApplyGuardrail` works regardless of the model.
- Calling with a guardrail also needs `bedrock:ApplyGuardrail` on the guardrail ARN.

## 9. Agents and AgentCore

- **Amazon Bedrock Agents** (now called Agents Classic) let you configure an agent with action
  groups and knowledge bases in the console. AWS no longer accepts new sign-ups for it; existing
  users can keep using it, and AWS points new builds to AgentCore
  ([Amazon Bedrock Agents](https://docs.aws.amazon.com/bedrock/latest/userguide/agents.html)).
- **Amazon Bedrock AgentCore** is a set of services for running agents built with any framework
  (Strands Agents, LangGraph, CrewAI, LlamaIndex, OpenAI Agents SDK and others) and any model,
  inside or outside Bedrock. The services include Runtime (serverless agent hosting with session
  isolation), Memory, Gateway (turns APIs and Lambda functions into MCP tools), Identity, Code
  Interpreter, Browser, Observability, Evaluations and Policy
  ([What is Amazon Bedrock AgentCore?](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html)).

AgentCore Region availability, checked on 2026/12/24 in
[Supported AWS Regions for AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html):

- **ap-east-1 (Hong Kong):** not listed, so AgentCore is not available there.
- **ap-southeast-1 (Singapore):** available for Harness, Runtime, Memory, Gateway, Identity,
  Built-in Tools, Observability, Policy, Evaluations, Optimization, Payments and the Web Search
  Tool. Not available for AWS Agent Registry, the Web Search API, Web Answer, or payments for
  agentic e-commerce.

For agent tooling itself, see the
[Model Context Protocol](/docs/artificial-intelligence/ai-agents/model-context-protocol) note.

## 10. Terraform: guardrail and invocation policy

This configuration creates a guardrail, publishes version 1, and builds a least-privilege policy
for the APAC Nova Lite profile from section 4. Resource names and arguments are from the
[aws_bedrock_guardrail](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/bedrock_guardrail)
and
[aws_bedrock_guardrail_version](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/bedrock_guardrail_version)
provider docs. This code is illustrative, not validated with `terraform plan`.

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

## 11. Cost, quotas and throttling

Bedrock has several pricing modes. I do not quote prices here because they differ by model,
Region and inference option; use the
[Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/) page.

| Mode | How you pay | When to use it |
| --- | --- | --- |
| On-demand | Per input and output token (per image or per request for some models) | Default for most workloads |
| Service tiers | Priority, Standard (default) and Flex on-demand tiers, plus Reserved, selected per request | Trade latency for price on supported models ([service tiers](https://docs.aws.amazon.com/bedrock/latest/userguide/service-tiers-inference.html)) |
| Batch inference | Submit a JSONL file in S3, results land in S3. The pricing page states that select models are 50% cheaper than on-demand in batch. | Offline jobs: evaluation, enrichment, back-filling ([batch inference](https://docs.aws.amazon.com/bedrock/latest/userguide/batch-inference.html)) |
| Provisioned Throughput | Hourly per model unit, no commitment or 1-month or 6-month terms. In-Region only. Required for custom models. | Steady high volume, custom models ([Provisioned Throughput](https://docs.aws.amazon.com/bedrock/latest/userguide/prov-throughput.html)) |

Quotas are per account and Region, measured in requests per minute and tokens per minute per
model, with separate quotas for cross-Region profiles. Global profile quotas are managed in the
source Region. Increases are requested through Service Quotas and are not automatic
([Quotas for Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/quotas.html)).

### Prompt caching

For supported models, put a `cachePoint` block after a long, stable prefix (system prompt, tool
definitions, a document) so that later requests read it from the cache at a lower price and with
lower latency. The default time to live is 5 minutes; some models accept `"ttl": "1h"`, and
sending `ttl` to a model that does not support it returns `ValidationException`
([Prompt caching](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html)).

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

### Retries and timeouts

`ThrottlingException` (HTTP 429) means you exceeded an account quota. `ServiceUnavailableException`
(503) and the model overloaded error (529) are transient capacity errors. All three should be
retried with exponential backoff and jitter
([API error codes](https://docs.aws.amazon.com/bedrock/latest/userguide/troubleshooting-api-error-codes.html)).
The AWS SDKs already do this; raise the attempt count and use adaptive mode, which also
rate-limits the client
([Retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)):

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

NAT gateways, interface VPC endpoints and Network Load Balancers drop TCP connections that stay
idle for 350 seconds. AWS recommends enabling `tcp_keepalive` in the SDK **and** lowering the OS
keep-alive interval (Linux `net.ipv4.tcp_keepalive_time`, default 7200 seconds) below 350 seconds;
one setting alone is not enough.

Retries do not fix a quota that is too small. If throttling is constant, request a quota increase,
spread load with a cross-Region profile, or move non-interactive work to batch.

## 12. Observability and security

- **Model invocation logging** is disabled by default. Enable it per Region to send request and
  response bodies and metadata to CloudWatch Logs, S3, or both; the destination must be in the
  same account and Region
  ([Model invocation logging](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)).
  The logs contain prompts and outputs, so treat them as sensitive data.
- **CloudTrail** records Bedrock API calls, including runtime calls, as management or data
  events ([Monitor Amazon Bedrock API calls using CloudTrail](https://docs.aws.amazon.com/bedrock/latest/userguide/logging-using-cloudtrail.html)).
- **PrivateLink:** create interface VPC endpoints for `com.amazonaws.ap-southeast-1.bedrock-runtime`
  (and `bedrock`, `bedrock-agent`, `bedrock-agent-runtime` as needed) to keep traffic off the
  internet. Attach an endpoint policy to limit which principals and models can be used
  ([Interface VPC endpoints](https://docs.aws.amazon.com/bedrock/latest/userguide/vpc-interface-endpoints.html)).
  A workload in ap-east-1 still has to reach the Singapore endpoint through your inter-Region
  network design (for example VPC peering or Transit Gateway); I have not verified a native
  cross-Region PrivateLink option for Bedrock.
- **Your data:** AWS states that model providers have no access to Bedrock logs or to customer
  prompts and completions
  ([Data protection](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html)).
  The FAQs add that AWS and third-party model providers do not use inputs to or outputs from
  Bedrock to train Amazon Nova, Amazon Titan or any third-party models, and that inputs and outputs
  are not shared with model providers ([Amazon Bedrock FAQs](https://aws.amazon.com/bedrock/faqs/)).

Example logging configuration with the AWS CLI (bucket, log group and role are placeholders you
create first):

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

## 13. Local testing

Unit tests should not call Bedrock: it costs money, needs network and credentials, and model output
is not deterministic. Two options:

- **moto:** as of 2026/12/24, the moto documentation for `bedrock-runtime` marks only
  `invoke_model` as implemented; `converse`, `converse_stream` and `apply_guardrail` are not. It is
  not useful for Converse-based code yet.
- **botocore Stubber:** queue a canned response and assert the exact request parameters. It works
  for any operation and never opens a network connection.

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

Run it with `pytest`. To simulate throttling, use
`stubber.add_client_error("converse", service_error_code="ThrottlingException", http_status_code=429)`.
For credentials and profiles when you do call AWS from a laptop, use short-lived credentials as
described in [AWS IAM](/docs/cloud/aws/security-identity/iam).

## 14. Common errors

| Error | Typical cause | Fix |
| --- | --- | --- |
| `AccessDeniedException` (403) | IAM allows the profile but not the model in every destination Region; an SCP blocks a destination Region; missing `aws-marketplace` permissions on the first call of a third-party model; an explicit deny | Add the missing ARNs (section 4), fix the SCP, add the Marketplace permissions and wait up to 2 minutes |
| `ValidationException` (400), commonly seen with a message saying on-demand throughput is not supported for the model (wording not documented on the error codes page) | You passed a bare model ID for a model that is only offered through an inference profile. For example, the [Claude Haiku 4.5 model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-4-5.html) lists no model ID and no In-Region endpoint for `bedrock-runtime`, only Geo and Global inference IDs | Use a Geo profile ID (for example `apac.`, where the model offers one) or a `global.` profile ID from `list-inference-profiles` |
| `ValidationException` (400), other | Unsupported `toolChoice` or tools on streaming for that model; guardrail on an unsupported model; `ttl` on a cache point the model does not support; malformed message order | Check the model card and the Converse API reference |
| `ThrottlingException` (429) | Tokens or requests per minute over quota | Adaptive retries, quota increase, cross-Region profile, batch |
| `ResourceNotFoundException` (404) | Wrong model ID, a model not offered in that Region, or a wrong knowledge base or guardrail ID; the Anthropic `FTUFormNotFilled` error also returns 404 | Check IDs with `list-foundation-models` and `list-inference-profiles`; submit the Anthropic use-case form |
| Could not connect to the endpoint URL | Client Region is `ap-east-1`, where Bedrock has no endpoint | Set the Bedrock client Region to `ap-southeast-1` |

## References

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
