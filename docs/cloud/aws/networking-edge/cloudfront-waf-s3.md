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
  date: 2026/12/17 GMT+8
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

### Console steps {#console-origin-access-control}

CloudFront is a global service, so its console has no Region to choose. The bucket stays in its own Region.

1. Open the Amazon S3 console at https://console.aws.amazon.com/s3/. In the navigation pane, choose **General purpose buckets**, then choose `my-site-assets`. Check that Block Public Access is on and that **Amazon S3 Object Ownership** is **Bucket owner enforced**, the default for new buckets. OAC requires this setting.
2. Open the CloudFront console at https://console.aws.amazon.com/cloudfront/v4/home. In the navigation pane, choose **Origin access**, then choose **Create control setting**.
3. In the **Details** pane, enter the **Name** `my-site-assets-oac`. In the **Settings** pane, keep **Sign requests (recommended)**. From the **Origin type** dropdown, choose S3. Choose **Create**.
4. In the navigation pane, choose **Distributions**, then choose `EDFDVBD6EXAMPLE`. On the **Origins** tab, select the S3 origin and choose **Edit**.
5. For **Origin access**, choose **Origin access control settings (recommended)**. From the **Origin access control** dropdown, choose `my-site-assets-oac`. Choose **Save changes**.
6. Go back to `my-site-assets` in the S3 console. On the **Permissions** tab, under **Bucket policy**, choose **Edit**. Paste the JSON above into **Policy** and choose **Save changes**.
7. Wait until **Last modified** on the distribution shows a date instead of **Deploying**. Then check that an object loads through the distribution domain and that a direct request to the S3 object URL returns 403.

OAC only works with the S3 bucket endpoint. A bucket configured as a website endpoint must be a custom origin and cannot use OAC.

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

### Console steps {#console-cache-behaviors-invalidation}

If Terraform or CloudFormation manages the distribution, make these changes in code instead. The next apply reverts console edits.

1. Open the CloudFront console at https://console.aws.amazon.com/cloudfront/v4/home. Choose **Distributions**, then choose `EDFDVBD6EXAMPLE`.
2. On the **Behaviors** tab, choose **Create behavior**.
3. For **Path pattern**, enter `/_next/static/*`. For **Origin or origin group**, choose the S3 origin. For **Viewer protocol policy**, choose **Redirect HTTP to HTTPS**.
4. In the **Cache key and origin requests** section, make sure that **Cache policy and origin request policy** is chosen. For **Cache policy**, choose `CachingOptimized`. Choose **Save changes**.
5. Repeat steps 2 to 4 for `/uploads/*` with the S3 origin and a long TTL cache policy.
6. Repeat steps 2 to 4 for `/api/*` with the ALB origin and the cache policy `CachingDisabled`. Also attach an origin request policy that forwards only the headers and cookies the app needs.
7. Select the default behavior with the path pattern `*` and choose **Edit**. Point it at the ALB origin with a short TTL or `CachingDisabled`. Choose **Save changes**.
8. Check the order on the **Behaviors** tab. CloudFront compares the request path with the path patterns in list order and always uses the default behavior last. Wait until **Last modified** shows a date instead of **Deploying**.

Invalidate files after a deploy.

1. On the distribution, choose the **Invalidations** tab, then choose **Create invalidation**.
2. Enter one path per line, here `/index.html` and `/en/*`.
3. Choose **Create invalidation**. An invalidation cannot be cancelled after it starts.
4. To run the same paths again later, select an earlier invalidation and choose **View details**. Choose **Copy to new**, then choose **Create invalidation**.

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

Pricing note: by default WAF is billed per web ACL, per rule and per million requests. CloudFront
[flat-rate pricing plans](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
bundle WAF and DDoS protection into one monthly price, and require a web ACL on the distribution.

### Console steps {#console-waf-web-acl}

These steps use the standard AWS WAF console. AWS also offers a new console at https://console.aws.amazon.com/wafv2-pro, where a web ACL is called a protection pack and the labels differ. If Terraform manages the web ACL, change the rules in code, because the next apply reverts console edits.

Create the web ACL.

1. Open the AWS WAF console at https://console.aws.amazon.com/wafv2/homev2. In the navigation pane, choose **web ACLs**, then choose **Create web ACL**.
2. Enter the **Name** `my-site-web-acl`. Keep or change the **CloudWatch metric name**. You cannot change either one after creation.
3. For **Resource type**, choose Amazon CloudFront distributions. The Region is fixed to US East (N. Virginia), us-east-1.
4. Under **Associated AWS resources - optional**, choose **Add AWS resources**. Select `EDFDVBD6EXAMPLE` and choose **Add**. Choose **Next**.
5. Choose **Add rules**, then **Add managed rule groups**. Expand the AWS managed rule groups. In the **Action** column, turn on **Add to web ACL** for `AWSManagedRulesAmazonIpReputationList`, `AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet`. The console shows display names such as Core rule set. The managed rule groups list maps them to these API names.
6. For `AWSManagedRulesCommonRuleSet`, choose **Edit** and override the rule actions to Count. Choose **Save rule**. Then choose **Add rules** to return to the **Add rules and rule groups** page.
7. For the rate-based rule, choose **Add rules**, **Add my own rules and rule groups**, **Rule builder**, then **Rule visual editor**.
8. Enter the **Name** `rate-limit-login` and choose the rate-based rule type (not verified against the current console). Set the **Rate limit** and the **Evaluation window**. The default window is 300 seconds and the lowest limit is 10. Set **Request aggregation** to the source IP address.
9. Under **Scope of inspection and rate limiting**, add a scope-down statement that matches the login path. For **Action**, choose Block. Choose **Add rule**.
10. Keep Allow as the default action of the web ACL. Choose **Next**.
11. On the **Set rule priority** page, move the rules into the order of the list above, with the IP reputation group first. Choose **Next**.
12. On the **Configure metrics** page, keep the defaults and choose **Next**. On the **Review and create web ACL** page, choose **Create web ACL**.

Turn on logging.

1. Create the log destination first. Its name must begin with `aws-waf-logs-`, for example `aws-waf-logs-my-site`.
2. In the AWS WAF console, choose `my-site-web-acl`. On the **Logging and metrics** tab, choose **Enable logging**.
3. Choose the logging destination type and the destination. Optionally add filters under **Filter logs**. Choose **Enable logging**.

You can also attach an existing web ACL from the CloudFront side. Choose the distribution, then the **Security** tab. In the **Web Application Firewall (WAF)** section, choose **Edit**, then **Enable security protections**. Choose **Use existing WAF configuration**, select `my-site-web-acl` in the **Choose a web ACL** table, and save the change. Check the result on the **Security** tab.

## 4. Lock the origin down

CloudFront doesn't help if attackers can reach the ALB directly:

- Allow ALB inbound traffic only from the AWS-managed prefix list
  `com.amazonaws.global.cloudfront.origin-facing`.
- Add a secret custom header in CloudFront and require it in an ALB listener rule.
- Or keep the ALB off the internet entirely: with
  [CloudFront VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html),
  CloudFront reaches an internal ALB in a private subnet.

### Console steps {#console-lock-origin}

Restrict the ALB security group to CloudFront. Set the Region selector to the Region of the ALB, for example Asia Pacific (Hong Kong), ap-east-1.

1. Open the Amazon VPC console at https://console.aws.amazon.com/vpc/. In the navigation pane, choose **Managed Prefix Lists**. In the search field, add the **Owner ID: AWS** filter and note the ID of `com.amazonaws.global.cloudfront.origin-facing`.
2. In the navigation pane, choose **Security groups** and select the ALB security group. On the **Inbound rules** tab, choose **Edit inbound rules**.
3. Choose **Add rule**. Choose the HTTPS type. For the source, choose **Custom** and select the prefix list.
4. Choose **Delete** on any HTTP or HTTPS rule with the source **Anywhere-IPv4**. Choose **Save rules**.
5. The CloudFront prefix list has a weight of 55. It counts as 55 rules against the default quota of 60 inbound rules per security group, so put other rules in a separate security group.

Add the secret header in CloudFront.

1. In the CloudFront console, choose `EDFDVBD6EXAMPLE`. On the **Origins** tab, select the ALB origin and choose **Edit**.
2. Choose **Add custom header**. Enter the **Header Name** `X-Origin-Verify` and a long random **Value**. Treat the value as a credential.
3. Choose **Save changes**.

Require the header on the ALB, in the Region of the ALB.

1. Open the Amazon EC2 console at https://console.aws.amazon.com/ec2/. In the navigation pane, choose **Load Balancers** and select the ALB.
2. On the **Listeners and rules** tab, choose the text in the **Protocol:Port** column of the HTTPS listener.
3. On the **Rules** tab, choose **Add rule**. Choose **Add condition**, then **HTTP header**. Enter `X-Origin-Verify` as the **HTTP header name** and the secret as the **HTTP header value**.
4. For **Routing action**, choose **Forward to target groups** and select the target group of the app. Choose **Next**.
5. For **Priority**, enter 1. Choose **Next**. On the **Review and create** page, choose **Create**.
6. On the **Rules** tab, in the **Listener rules** section, select the default rule. Choose **Actions**, then **Edit rule**. Under **Default action**, choose **Return fixed response**. Set **Response code** to 403, **Content type** to text/plain and **Response body** to `Access denied`, then save.
7. Check that a direct request to the ALB DNS name returns 403 with `Access denied`, while the site still works through CloudFront.

With VPC origins the ALB has no internet-facing listener, so these steps are not needed.

## Checklist

- [ ] Bucket private, OAC configured, Block Public Access on
- [ ] Hashed static assets cached for a long time; HTML short or uncached
- [ ] WAF in us-east-1, managed rules tuned in Count mode first, then Block
- [ ] Rate-based rules on auth/OTP endpoints
- [ ] ALB only reachable from CloudFront
- [ ] HTTPS everywhere (ACM cert for CloudFront also lives in us-east-1)

## References

- [Restrict access to an Amazon S3 origin (Origin Access Control)](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)
- [Adding a bucket policy by using the Amazon S3 console](https://docs.aws.amazon.com/AmazonS3/latest/userguide/add-bucket-policy.html)
- [Update a distribution](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HowToUpdateDistribution.html)
- [Cache behavior settings](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesCacheBehavior.html)
- [Create cache policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cache-key-create-cache-policy.html)
- [Invalidate files](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Invalidation_Requests.html)
- [Origin settings](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesOrigin.html)
- [Restrict access to Application Load Balancers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/restrict-access-to-load-balancer.html)
- [Restrict access with CloudFront VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)
- [Locations and IP address ranges of CloudFront edge servers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/LocationsOfEdgeServers.html)
- [Control the cache key with a cache policy](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/controlling-the-cache-key.html)
- [Requirements for using SSL/TLS certificates with CloudFront](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html)
- [Enable AWS WAF for distributions](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/WAF-one-click.html)
- [CloudFront flat-rate pricing plans](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
- [AWS WAF managed rule groups list](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html)
- [AWS WAF rate-based rule statement](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)
- [Rate-based rule high-level settings in AWS WAF](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based-high-level-settings.html)
- [Creating a protection pack (web ACL) in AWS WAF](https://docs.aws.amazon.com/waf/latest/developerguide/web-acl-creating.html)
- [Overriding rule group actions in AWS WAF](https://docs.aws.amazon.com/waf/latest/developerguide/web-acl-rule-group-override-options.html)
- [Configuring logging for a protection pack (web ACL)](https://docs.aws.amazon.com/waf/latest/developerguide/logging-management-configure.html)
- [AWS-managed prefix lists](https://docs.aws.amazon.com/vpc/latest/userguide/working-with-aws-managed-prefix-lists.html)
- [Configure security group rules](https://docs.aws.amazon.com/vpc/latest/userguide/working-with-security-group-rules.html)
- [Add a listener rule for your Application Load Balancer](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/add-rule.html)
- [Edit a listener rule for your Application Load Balancer](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-rule.html)
