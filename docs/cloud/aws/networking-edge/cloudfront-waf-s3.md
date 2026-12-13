---
sidebar_position: 1
description: Put CloudFront in front of S3 and your app with Origin Access Control, AWS WAF managed rules, rate limiting and sensible cache policies.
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
  date: 2026/12/14 GMT+8
  author: ShigureDD
---

# CloudFront + WAF + S3

This is the edge setup I use for a Next.js website and CMS: CloudFront serves static assets
from S3 and proxies dynamic requests to the app behind an ALB, and AWS WAF filters traffic before
it reaches either.

```mermaid
flowchart LR
    U((Users)) --> WAF[AWS WAF web ACL]
    WAF --> CF[CloudFront distribution]
    CF -->|"/_next/static/*, /uploads/*"| S3[(S3 bucket - private)]
    CF -->|"default (*)"| ALB["ALB to app on EKS / ECS"]
```

## 1. Keep the bucket private with Origin Access Control

Use **Origin Access Control (OAC)**, the successor to Origin Access Identity (OAI). The bucket stays
fully private (Block Public Access on), and only your distribution can read it:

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

## 2. Cache behaviors

| Path pattern | Origin | Cache policy | Notes |
| --- | --- | --- | --- |
| `/_next/static/*` | S3 | Long TTL (e.g. `CachingOptimized`) | File names are content-hashed, so cache them for a long time |
| `/uploads/*` | S3 | Long TTL | CMS media; version the file names on change |
| `/api/*` | ALB | `CachingDisabled` | Forward the needed headers/cookies with an origin request policy |
| `*` (default) | ALB | Short TTL or disabled | HTML pages; honor `Cache-Control` from the app |

- Only forward the headers, cookies and query strings that the origin actually needs. Every
  extra key you forward lowers the cache hit ratio.
- After a deploy, invalidate only what changed:
  `aws cloudfront create-invalidation --distribution-id <id> --paths "/index.html" "/en/*"`.

## 3. AWS WAF

:::warning Region
A web ACL for CloudFront must be created with scope `CLOUDFRONT` in **us-east-1**, even if
the rest of your stack lives elsewhere (for example ap-east-1).
:::

A good starting rule set:

1. `AWSManagedRulesAmazonIpReputationList`: blocks known malicious IPs.
2. `AWSManagedRulesCommonRuleSet`: OWASP-style protections. Start in **Count** mode and
   check for false positives (large CMS form posts often trigger `SizeRestrictions_BODY`).
3. `AWSManagedRulesKnownBadInputsRuleSet`: Log4j-style payloads and similar.
4. A **rate-based rule** per IP on sensitive paths (login, OTP, search).

Turn on WAF logging (to CloudWatch Logs, S3 or Firehose) so you can tune rules from real data.

## 4. Lock the origin down

CloudFront doesn't help if attackers can reach the ALB directly:

- Allow ALB inbound traffic only from the AWS-managed prefix list
  `com.amazonaws.global.cloudfront.origin-facing`.
- Add a secret custom header in CloudFront and require it in an ALB listener rule.

## Checklist

- [ ] Bucket private, OAC configured, Block Public Access on
- [ ] Hashed static assets cached for a long time; HTML short or uncached
- [ ] WAF in us-east-1, managed rules tuned in Count mode first, then Block
- [ ] Rate-based rules on auth/OTP endpoints
- [ ] ALB only reachable from CloudFront
- [ ] HTTPS everywhere (ACM cert for CloudFront also lives in us-east-1)
