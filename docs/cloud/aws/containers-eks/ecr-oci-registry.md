---
sidebar_position: 3
description: Use Amazon ECR as the OCI registry for container images and Helm charts on EKS, with authentication, tag immutability, lifecycle policies, scanning, pull through cache, replication, signing and private endpoints.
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

# Amazon ECR for images and Helm charts

This is the setup I use for the registry side of EKS: one private Amazon ECR registry per account
holds both container images and Helm charts as OCI artifacts, repositories are immutable with
lifecycle rules, images are scanned and signed, third-party images come through pull through
cache, and everything is replicated from ap-east-1 (Hong Kong) to ap-southeast-1 (Singapore) for
DR. The Azure version of this page is [Azure Container Registry for images and Helm charts](/docs/cloud/azure/containers-aks/acr-oci-registry).
How the charts are deployed is covered in [Helm on Amazon EKS](/docs/cloud/aws/containers-eks/helm-on-eks).

Checked against the official docs in December 2026.

| Item | Value (December 2026) |
| --- | --- |
| Artifact types | Container images, Helm charts and other OCI artifacts, signatures as OCI referrers |
| Registry URL format | `111122223333.dkr.ecr.ap-east-1.amazonaws.com` |
| Auth token lifetime | 12 hours (regional token from `get-login-password`) |
| Tag mutability settings | `MUTABLE`, `IMMUTABLE`, `IMMUTABLE_WITH_EXCLUSION`, `MUTABLE_WITH_EXCLUSION` |
| Helm requirement in the ECR docs | Helm 3.9 or later (Helm 4 also works with OCI registries) |

## What it is and when to use it

Amazon ECR is AWS's managed OCI registry. A private registry exists per account per Region, and
contains repositories; each repository holds images or other OCI artifacts such as Helm charts.
Amazon ECR Public (`public.ecr.aws`) is a separate service for publishing artifacts publicly.

Use ECR when:

- Your clusters run on EKS or ECS and you want pulls authorized by IAM (node role, Fargate pod execution role) with no registry passwords in the cluster.
- You want charts and images in one place, with the same IAM, encryption, replication and lifecycle controls.
- You need private pulls inside a VPC with no internet path (VPC endpoints).

When not to:

- Publishing open source images or charts for anyone: use ECR Public or another public registry.
- If most consumers are outside AWS and cannot use IAM credentials, a registry with simpler token auth may be easier.

## Architecture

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

## OCI artifacts in ECR

- **Images**: standard Docker and OCI image manifests.
- **Helm charts**: `helm push` stores a chart as an OCI artifact. The repository name must match the chart name: pushing `web-api-0.3.0.tgz` to `oci://111122223333.dkr.ecr.ap-east-1.amazonaws.com/charts` writes to the repository `charts/web-api`, tag `0.3.0`. Create the repository first (or use a repository creation template with create on push).
- **Signatures and other referrers**: signatures from AWS Signer or Notation are stored next to the image they sign. They count against the images per repository quota.

Repository layout I use: `web-api` for the image and `charts/web-api` for the chart, so IAM
policies, lifecycle rules and replication filters can treat images and charts differently.

## Authentication

| Who pulls or pushes | How it authenticates |
| --- | --- |
| Developer or CI, Docker | `aws ecr get-login-password` piped to `docker login`, or the Amazon ECR credential helper |
| Developer or CI, Helm | `aws ecr get-login-password` piped to `helm registry login` |
| EKS managed and self-managed nodes (kubelet) | The **node IAM role** (for example `AmazonEC2ContainerRegistryReadOnly` or an equivalent policy). EKS Pod Identity is not used for image pulls |
| EKS Fargate pods | The Fargate **pod execution role** |
| Another AWS account | Repository policy in the registry account plus IAM permissions in the pulling account |

```bash
# illustrative
aws ecr get-login-password --region ap-east-1 \
  | helm registry login --username AWS --password-stdin 111122223333.dkr.ecr.ap-east-1.amazonaws.com

aws ecr get-login-password --region ap-east-1 \
  | docker login --username AWS --password-stdin 111122223333.dkr.ecr.ap-east-1.amazonaws.com
```

Notes from the docs:

- The token from `get-login-password` (GetAuthorizationToken) is valid for 12 hours and only for the registry in that Region. Long CI jobs and long-lived build agents must log in again.
- The docs also describe a newer global bearer token from AWS Sign-In (`aws signin create-bearer-token`, permission `signin:CreateBearerToken`) that works across Regions in a partition; I still use the regional token in pipelines.
- Helm 4 expects only the host name in `helm registry login` (no `oci://` prefix or path).

## Push and install charts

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

Always pass `--version` (or a digest): without it Helm resolves the latest semver tag, which makes
deploys non-reproducible.

## Tag immutability

With `IMMUTABLE`, pushing an existing tag fails, so `1.4.2` always means the same image and
`0.3.0` always means the same chart. The newer `IMMUTABLE_WITH_EXCLUSION` setting keeps the
repository immutable but lets matching tags (for example `latest` or `dev-*`) be overwritten.
Exclusion filters are `WILDCARD` patterns of up to 128 characters with at most two `*`.

```bash
# illustrative
aws ecr put-image-tag-mutability --repository-name web-api \
  --image-tag-mutability IMMUTABLE_WITH_EXCLUSION \
  --image-tag-mutability-exclusion-filters filterType=WILDCARD,filter=latest \
  --region ap-east-1
```

## Lifecycle policies

Lifecycle rules expire (delete) or archive images by count or age. Selection supports
`tagStatus` (`tagged`, `untagged`, `any`), tag patterns or prefixes, and count types such as
`imageCountMoreThan`, `sinceImagePushed`, `sinceImagePulled` and `sinceImageTransitioned`.
Rules are evaluated and applied within 24 hours, not instantly. Archived images move to a
lower-cost archive storage class and must be restored before they can be pulled.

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

Keep enough history to roll back: a Helm rollback re-applies an old revision, and that revision
still points at an old image tag. If the lifecycle policy already deleted it, the rollback ends in
`ImagePullBackOff`.

## Scanning

| | Basic scanning | Enhanced scanning |
| --- | --- | --- |
| Engine | AWS native scanning | Amazon Inspector |
| Triggers | Scan on push or manual | Scan on push and continuous rescans as new CVEs appear |
| Coverage | Operating system package CVEs | OS packages and programming language packages |
| Results | ECR console and API | Inspector, ECR and EventBridge events |
| Cost | Included with ECR | Billed by Amazon Inspector |

Enhanced scanning is a registry-level setting. Amazon Inspector lists service endpoints in both
ap-east-1 and ap-southeast-1. Scanning applies to container images; do not expect findings for
Helm chart artifacts.

## Pull through cache

Pull through cache rules let nodes pull upstream images through your private registry, for example
`111122223333.dkr.ecr.ap-east-1.amazonaws.com/docker-hub/library/nginx:1.29`. ECR creates the
cached repository on first pull and checks the upstream for updates at most once every 24 hours.

| Upstream | Authentication |
| --- | --- |
| Amazon ECR Public, Kubernetes container registry (`registry.k8s.io`), Quay | None required |
| Docker Hub, GitHub Container Registry, Microsoft Azure Container Registry, GitLab Container Registry (SaaS), Chainguard | Secrets Manager secret whose name starts with `ecr-pullthroughcache/` |
| Another Amazon ECR private registry | IAM role |

Why I use it: Docker Hub rate limits stop hitting the cluster, upstream images get scanned and
replicated like my own, and private nodes do not need internet access after the first pull. Be
aware that the first pull of a new image through a VPC endpoint-only network still needs ECR to
reach the upstream, and the registry is limited to 50 pull through cache rules.

## Replication and cross-account access

- **Cross-Region replication** is a registry-level configuration: rules choose destination Regions and accounts, with optional repository prefix filters. I replicate everything from ap-east-1 to ap-southeast-1 so the DR cluster pulls locally.
- Only images pushed **after** replication is configured are copied, unless you run replication backfill. Repository settings (lifecycle, immutability, policies) are not copied; use repository creation templates for that.
- If the destination repository has tag immutability and the tag already exists, the image is replicated without the tag.
- Both ap-east-1 and ap-southeast-1 must be usable by the account; ap-east-1 is an opt-in Region and must be enabled first. Replication does not cross partitions.
- **Cross-account pulls**: the registry account adds a repository policy that allows the other account (or its node role) `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer` and `ecr:BatchCheckLayerAvailability`; the pulling role also needs `ecr:GetAuthorizationToken` in its own IAM policy. Cross-account replication instead needs a registry policy in the destination account.

## Signing

ECR supports two signing paths with AWS Signer:

- **Managed signing**: ECR signs images automatically on push with an AWS Signer profile. This is the path the docs recommend.
- **Manual signing**: sign with the Notation CLI and the AWS Signer plugin in CI.

Verification happens in the cluster: an admission controller (for example Kyverno or Ratify with
the AWS Signer plugin) rejects unsigned images. AWS Signer lists endpoints in both ap-east-1 and
ap-southeast-1; I did not verify managed signing support per Region, so check before relying on it.

## Private networking

For nodes in private subnets without a NAT gateway, create:

| Endpoint | Type | Purpose |
| --- | --- | --- |
| `com.amazonaws.ap-east-1.ecr.api` | Interface | ECR API calls, including authorization tokens |
| `com.amazonaws.ap-east-1.ecr.dkr` | Interface | Docker and OCI registry API (manifests) |
| `com.amazonaws.ap-east-1.s3` | Gateway | Image layers are served from Amazon S3 |
| `com.amazonaws.ap-east-1.logs` | Interface (optional) | Only if nodes or pods send logs to CloudWatch Logs |

Enable private DNS on the interface endpoints, allow HTTPS (443) from node security groups, and
make sure the S3 gateway endpoint policy allows the ECR layer bucket. Repeat in ap-southeast-1.

## Step by step setup

Illustrative Terraform (hashicorp/aws `>= 6.24, < 7.0`):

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

The Docker Hub secret holds a Docker Hub username and access token; create it outside Terraform
state (or with a secret value that never lands in state). The placeholder account in the
repository policy stands for the workload account.

CLI checks after `terraform apply`:

```bash
# illustrative
aws ecr describe-repositories --repository-names web-api charts/web-api --region ap-east-1
aws ecr describe-registry --region ap-east-1
aws ecr describe-pull-through-cache-rules --region ap-east-1
aws ecr describe-image-scan-findings --repository-name web-api --image-id imageTag=1.4.2 --region ap-east-1
```

## Limits

Default quotas per Region from the ECR service quotas page (most are adjustable):

| Quota | Default |
| --- | --- |
| Registered repositories | 100,000 (adjustable) |
| Images per repository | 100,000 (adjustable, signatures count) |
| Tags per image | 1,000 |
| Layer size | 52,000 MiB |
| Layer part size | 5 MiB to 10 MiB, up to 4,200 parts |
| Lifecycle policy | 30,720 characters, 50 rules |
| Pull through cache rules per registry | 50 |
| GetAuthorizationToken | 500 requests per second |
| BatchGetImage | 2,000 requests per second |
| GetDownloadUrlForLayer | 3,000 requests per second |
| PutImage | 10 requests per second |
| Replication | Up to 25 unique destinations, 100 filters per rule |
| Basic scanning | 100,000 scans per 24 hours; one scan per image per 24 hours |

## Cost notes

- ECR bills for storage (per GB-month) and data transfer. Pulls from EKS in the same Region do not pay data transfer out to the internet, but cross-Region replication and pulls from another Region do pay transfer charges.
- Pull through cache stores the cached images in your registry, so they bill as normal storage.
- Archived images move to a cheaper storage class but have retrieval behaviour to plan for.
- Enhanced scanning is billed by Amazon Inspector per image scanned and rescanned.
- Interface VPC endpoints bill per hour per AZ plus data processed; the S3 gateway endpoint has no hourly charge. They are usually cheaper than pulling layers through a NAT gateway.
- I do not quote prices here; see [Amazon ECR pricing](https://aws.amazon.com/ecr/pricing/) and [Amazon Inspector pricing](https://aws.amazon.com/inspector/pricing/).

## Security best practices

- Use immutable tags (with exclusions only for convenience tags) and deploy by version or digest.
- Encrypt repositories with KMS where policy requires customer-managed keys.
- Give CI a push role scoped to specific repositories; give nodes pull-only permissions.
- Turn on enhanced scanning with continuous rescans and route findings to EventBridge.
- Sign images (managed signing or Notation) and verify in the cluster.
- Use pull through cache for upstream images instead of pulling directly from the internet.
- Private clusters pull through VPC endpoints with restrictive endpoint policies.
- Keep repository policies explicit about which accounts or roles can pull; avoid `"Principal": "*"`.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 Unauthorized` on `helm push`, `helm pull` or `docker pull` | Token expired (12 hours) or obtained for another Region | Log in again with `get-login-password` for the registry's Region |
| `403 Forbidden` / `denied: User ... is not authorized to perform: ecr:...` | IAM policy or repository policy missing the action | Add `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:BatchCheckLayerAvailability` (pull) or the upload actions (push) |
| `helm push` fails with `name unknown` / repository not found | Repository name does not match `charts/CHART_NAME` | Create `charts/web-api` before pushing |
| `tag invalid: The image tag ... already exists ... cannot be overwritten` | Tag immutability | Bump the chart `version` or image tag |
| Pods in `ImagePullBackOff` | Node role missing ECR permissions, image deleted by lifecycle, wrong Region, missing VPC endpoints | `kubectl describe pod`; check endpoints and lifecycle rules |
| Image pull hangs in a private cluster | No S3 gateway endpoint, so layer downloads time out | Add the S3 gateway endpoint to the node route tables |
| Pull through cache returns not found on first pull | Upstream credentials missing or no route to the upstream | Check the Secrets Manager secret and network path |
| Image missing in ap-southeast-1 | Pushed before replication was configured | Run replication backfill or push again |
| `UPGRADE FAILED: another operation is in progress` | Helm release stuck, not a registry issue | See [Helm on Amazon EKS](/docs/cloud/aws/containers-eks/helm-on-eks) |
| `CrashLoopBackOff` or `Pending` after a successful pull | Application or scheduling problem | See [Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods) |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Using `latest` in production | Non-reproducible deploys and rollbacks | Immutable version tags or digests |
| Lifecycle rules that delete old releases too fast | Rollbacks fail with `ImagePullBackOff` | Keep enough tagged versions for your rollback window |
| Expecting Pod Identity to authorize image pulls | Kubelet uses the node role | Grant pull permissions to the node role |
| Forgetting the S3 gateway endpoint | Layer downloads fail in private subnets | Add the S3 gateway endpoint |
| Chart repository name does not match the chart | `helm push` fails | Repository `charts/CHART_NAME` |
| Expecting existing images to replicate | Only new pushes replicate | Replication backfill |
| Docker Hub pulls straight from nodes | Rate limits and no scanning | Pull through cache rule |

## Production checklist

- [ ] Separate repositories for images and charts, created by Terraform.
- [ ] Tag immutability on (exclusions only where needed); deploys pin versions or digests.
- [ ] Lifecycle policies keep enough releases for rollback and expire untagged images.
- [ ] Enhanced scanning with continuous rescans; findings routed to alerts.
- [ ] Image signing and in-cluster verification.
- [ ] Pull through cache rules for Docker Hub, ECR Public and other upstreams.
- [ ] Replication from ap-east-1 to ap-southeast-1, with backfill for existing images.
- [ ] VPC endpoints (`ecr.api`, `ecr.dkr`, S3 gateway) in both Regions for private nodes.
- [ ] Repository and registry policies reviewed for cross-account access.
- [ ] CI pushes with a scoped role via OIDC; nodes have pull-only permissions.

## References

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
- [Helm: Use OCI-based registries](https://helm.sh/docs/topics/registries/)
- [Terraform: aws_ecr_repository](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_repository)
- [Terraform: aws_ecr_lifecycle_policy](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_lifecycle_policy)
- [Terraform: aws_ecr_replication_configuration](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_replication_configuration)
- [Terraform: aws_ecr_pull_through_cache_rule](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ecr_pull_through_cache_rule)
- [Amazon ECR pricing](https://aws.amazon.com/ecr/pricing/)
