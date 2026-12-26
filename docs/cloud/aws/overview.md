---
sidebar_position: 1
description: Overview of my AWS notes, covering compute, serverless, databases, edge networking and DevOps, with a map of how the services fit together.
author: ShigureDD
tags:
  - AWS
  - Cloud
keywords:
  - AWS
  - EKS
  - ECS
  - Lambda
  - DocumentDB
  - CloudFront
  - Terraform
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# AWS Overview

These notes come from running production web platforms on AWS: a Next.js / NestJS website and
CMS, a high-traffic promotion system, serverless notification services and migrated legacy jobs.
Each page covers one topic, explains why I made the decisions I did, and lists the gotchas I hit.

## How the pieces fit

```mermaid
flowchart LR
    User((User)) --> CF[CloudFront + WAF]
    CF -->|static assets| S3[(S3)]
    CF -->|dynamic| ALB[Application Load Balancer]
    ALB --> APP[Containers on EKS / ECS]
    APP --> RDS[(RDS MySQL)]
    APP --> DOCDB[(DocumentDB)]
    APP --> REDIS[(Redis)]
    APIGW[API Gateway] --> LAMBDA[Lambda - Go]
    EC2[EC2 scheduled jobs] --> RDS
    GH[GitHub Actions] -->|Terraform / OIDC| AWS{{AWS account}}
```

## Sections

| Section | What's inside |
| --- | --- |
| [Compute & Containers](./compute/eks-vs-ecs.md) | Choosing between EKS and ECS, re-platforming, and zero-downtime rolling deploys |
| [Serverless](./serverless/lambda-go-api-gateway-terraform.md) | A Go Lambda behind an API Gateway HTTP API, all in Terraform |
| [Databases](./databases/mongodb-to-documentdb-migration.md) | Migrating MongoDB to Amazon DocumentDB, connection pooling, parity checks |
| [Networking & Edge](./networking-edge/cloudfront-waf-s3.md) | CloudFront + WAF + S3 with Origin Access Control and cache policies |
| [DevOps & Testing](./devops/terraform-github-actions-ec2.md) | Terraform + GitHub Actions with OIDC, and [k6 load testing on ECS](./devops/k6-load-testing-on-ecs.md) |
| [Serverless PDF Q&A](./serverless-pdf-qa-architecture.md) | A reference architecture for a Bedrock-powered document Q&A system |
| [Amazon Bedrock](./ai-ml/bedrock.md) | Foundation models, the Converse API, Knowledge Bases, Guardrails, Agents, IAM and cost |

## Principles I keep coming back to

- **Infrastructure as code first.** Terraform for anything that lives longer than a test, and code
  review for infrastructure changes too.
- **Measure before you scale.** A load test tells you where the real bottleneck is. It's often a
  connection pool, not CPU.
- **Fail closed.** Missing configuration should stop the service, not silently fall back to a
  default that points at the wrong environment.
- **Least privilege everywhere.** Use short-lived credentials (OIDC, IAM roles), never long-lived
  access keys in CI.

## References

- [AWS Well-Architected Framework](https://docs.aws.amazon.com/wellarchitected/latest/framework/framework.html)
- [Overview of Amazon Web Services (whitepaper)](https://docs.aws.amazon.com/whitepapers/latest/aws-overview/introduction.html)
- [Choosing an AWS container service](https://docs.aws.amazon.com/decision-guides/latest/decision-guides/choosing-aws-container-service.html)
- [Security best practices in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)
