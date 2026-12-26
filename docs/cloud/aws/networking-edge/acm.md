---
sidebar_position: 2
description: How I request, validate, renew and monitor TLS certificates with AWS Certificate Manager for CloudFront, load balancers and API Gateway in ap-east-1.
author: ShigureDD
tags:
  - AWS
  - ACM
  - TLS
  - Certificates
  - Terraform
keywords:
  - AWS Certificate Manager
  - ACM
  - DNS validation
  - Route 53
  - AWS Private CA
  - certificate renewal
  - DaysToExpiry
  - Terraform
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS Certificate Manager (ACM)

This is how I handle TLS certificates on AWS: ACM issues and renews public certificates for the load balancers, CloudFront distributions and API Gateway custom domains in front of my workloads, Route 53 holds the DNS validation records, and CloudWatch plus EventBridge tell me when something is about to expire. The edge side of the same setup is in [CloudFront, WAF and S3](/docs/cloud/aws/networking-edge/cloudfront-waf-s3).

Checked against the official docs in December 2026.

## When to use ACM, and when not to

Use ACM when:

- The TLS endpoint is an [integrated service](https://docs.aws.amazon.com/acm/latest/userguide/acm-services.html): Elastic Load Balancing, CloudFront, API Gateway, App Runner, Amplify, Cognito, Elastic Beanstalk, OpenSearch Service, Network Firewall, Nitro Enclaves, or EKS through the AWS Controllers for Kubernetes (ACK).
- You want public certificates without paying per certificate and without running your own renewal jobs.
- You need a private PKI for internal services and are ready to run AWS Private CA.

Think twice when:

- The certificate must live on an EC2 instance, an on-premises server or a container you manage yourself. Exportable public certificates now cover this (see below), but you own the deployment of every renewed certificate.
- You need a certificate valid longer than ACM allows (198 days for public certificates).
- Your domain is only resolvable in a Route 53 private hosted zone. ACM cannot validate private hosted zones.

## Public vs private certificates

| | Public certificate | Private certificate |
| --- | --- | --- |
| Issuer | Amazon Trust Services, trusted by browsers | Your own AWS Private CA |
| Validation | DNS, email or HTTP (domain ownership) | None, the CA is yours |
| Validity | 198 days | You choose (short-lived mode caps at 7 days) |
| Price for the certificate | No additional charge | Private CA monthly fee plus per-certificate fees (see pricing) |
| Typical use | Internet-facing endpoints | Service-to-service TLS, mTLS, internal hostnames |

[AWS Private CA](https://docs.aws.amazon.com/privateca/latest/userguide/ca-usage-mode.html) has two CA usage modes:

- **General-purpose**: certificates with any validity period, billed per CA per month plus tiered per-certificate fees.
- **Short-lived certificate**: certificates valid for up to 7 days, a lower monthly CA fee, and no revocation infrastructure needed because certificates expire quickly.

The [Private CA pricing page](https://aws.amazon.com/private-ca/pricing/) lists the current monthly fees, the pro-rating rules and the 30-day free trial for the first CA in each Region. Private certificates requested through ACM are free while they are only used with integrated services; exporting one triggers the Private CA certificate charge.

## How the pieces fit

```mermaid
flowchart LR
  R53["Route 53 public zone example.com"]
  subgraph USE1["us-east-1"]
    C1["ACM cert www.example.com"]
    CF["CloudFront distribution"]
  end
  subgraph APE1["ap-east-1"]
    C2["ACM cert api.example.com"]
    ALB["Application Load Balancer"]
    EB["EventBridge rule"]
    CW["CloudWatch alarm DaysToExpiry"]
  end
  SNS["SNS topic for on-call"]
  C1 -- "DNS validation CNAME" --> R53
  C2 -- "DNS validation CNAME" --> R53
  C1 --> CF
  C2 --> ALB
  C2 -. "Approaching Expiration event" .-> EB
  C2 -. "metric" .-> CW
  EB --> SNS
  CW --> SNS
```

:::warning Region
A certificate can only be attached to resources in the same Region. CloudFront and edge-optimized API Gateway endpoints require the certificate in **us-east-1**. An ALB, NLB or Regional API Gateway custom domain in Hong Kong needs its certificate in **ap-east-1**. ACM and AWS Private CA both have endpoints in ap-east-1 (Hong Kong, an opt-in Region) and ap-southeast-1 (Singapore).
:::

## Domain validation

ACM supports three [validation methods](https://docs.aws.amazon.com/acm/latest/userguide/domain-ownership-validation.html):

- **DNS validation** (what I use): ACM gives you one CNAME per domain name. Add it once and ACM keeps renewing the certificate for as long as the certificate is in use and the CNAME stays in place. With Route 53 the console or Terraform can create the records for you.
- **Email validation**: approval emails go to the domain's administrative addresses. AWS is deprecating email validation for new public certificates and renewals throughout 2027, and WHOIS contact addresses are no longer used. Move existing certificates to DNS validation with the `UpdateCertificateOptions` API.
- **HTTP validation**: only for certificates used with CloudFront, and not for wildcard names.

A request left in pending validation times out after 72 hours. If you see a CNAME chain longer than 8 hops in your DNS, [DNS validation](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html) fails.

## Managed renewal and what blocks it

ACM renews a certificate automatically when it is [eligible for managed renewal](https://docs.aws.amazon.com/acm/latest/userguide/managed-renewal.html):

- Public certificates that are associated with an AWS service, or exported since they were issued or last renewed.
- Private certificates requested through ACM that are associated with a service or exported.

Not eligible: certificates issued directly with the Private CA `IssueCertificate` API, imported certificates, and certificates that already expired. Certificates issued through the ACM ACME endpoints are renewed by your ACME client, not by managed renewal.

The two blockers I have actually hit:

1. **Deleted validation CNAME.** Someone cleans up "unknown" records in the zone and the next renewal fails.
2. **Unused certificate.** A certificate that is not attached to anything (and not exported) is not renewed. This bites when you create the certificate long before the load balancer.

## Exportable public certificates

Since June 2025 you can [export public certificates](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html) with their private key and use them anywhere, for example on EC2 or in a Kubernetes ingress you run yourself.

- You must enable export when you request the certificate; you cannot turn it on later. Certificates created before June 17, 2025 cannot be exported.
- Exportable certificates use DNS validation and have the same 198-day validity.
- ACM renews them 45 days before expiry, but you must fetch and deploy the renewed certificate yourself.
- When it [launched](https://aws.amazon.com/about-aws/whats-new/2025/06/aws-certificate-manager-public-certificates-use-anywhere/) export was charged per domain; the [current pricing page](https://aws.amazon.com/certificate-manager/pricing/) lists public certificates, including exported ones, at no additional charge, with the `ExportCertificate` API billed above a monthly free allowance per account.

## Shorter validity periods

The CA/Browser Forum passed [Ballot SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/), which reduces the maximum validity of public TLS certificates in steps from March 2026 to March 2029, ending at 47 days. ACM already issues public certificates with a 198-day validity. For certificates attached to AWS services and validated by DNS, the shorter lifetimes are invisible because ACM renews them. They matter for exported and imported certificates, where your own deployment pipeline has to keep up with more frequent renewals. Private CA certificates are not bound by the CA/Browser Forum rules.

## Importing third-party certificates

You can [import](https://docs.aws.amazon.com/acm/latest/userguide/import-certificate.html) a certificate from another CA and attach it to integrated services. ACM never renews imported certificates; you must reimport before expiry. Imported certificates still emit the Approaching Expiration event and the `DaysToExpiry` metric, which is how I track them.

## Step-by-step setup with Terraform

The Terraform below is illustrative and targets the hashicorp/aws provider v6. Review it before using it.

### 1. Providers for both Regions

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

# Default Region for the workload
provider "aws" {
  region = "ap-east-1"
}

# CloudFront certificates must live in us-east-1
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
}

data "aws_route53_zone" "public" {
  name         = "example.com"
  private_zone = false
}
```

Provider v6 also accepts a per-resource `region` argument on `aws_acm_certificate` and `aws_acm_certificate_validation`, so a second provider block is optional. I keep the alias because it makes the Region obvious in reviews.

### 2. Regional certificate for an ALB in ap-east-1

```hcl
resource "aws_acm_certificate" "api" {
  domain_name               = "api.example.com"
  subject_alternative_names = ["api-v2.example.com"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Name = "api-example-com"
  }
}

resource "aws_route53_record" "api_validation" {
  for_each = {
    for dvo in aws_acm_certificate.api.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.record]
  ttl             = 300
  type            = each.value.type
  zone_id         = data.aws_route53_zone.public.zone_id
}

resource "aws_acm_certificate_validation" "api" {
  certificate_arn         = aws_acm_certificate.api.arn
  validation_record_fqdns = [for record in aws_route53_record.api_validation : record.fqdn]
}
```

Reference `aws_acm_certificate_validation.api.certificate_arn` from the HTTPS listener so the listener waits until the certificate is issued.

#### Console steps {#console-request-regional-certificate}

1. Open the ACM console at https://console.aws.amazon.com/acm/home and set the Region selector to Asia Pacific (Hong Kong), ap-east-1.
2. Choose **Request a certificate**.
3. In the **Domain names** section, enter `api.example.com`. Choose **Add another name to this certificate** and enter `api-v2.example.com`.
4. In the **Validation method** section, choose **DNS validation**.
5. Keep the default in the **Key algorithm** section. In **Tags**, add the key `Name` with the value `api-example-com`.
6. Choose **Request**. The new certificate shows the status **Pending validation**.
7. In the certificate list, choose the **Certificate ID**. In the **Domains** section, choose **Create records in Route 53**, then choose **Create records**. A banner reports **Successfully created DNS records**.
8. Wait for the status to change to **Issued**. It can stay **Pending validation** for up to 30 minutes. Each name in **Domains** then shows the status **Success**.

Terraform does not know about a certificate or a validation record created in the console. Use one tool per certificate, or import the console resources into Terraform state before you manage them in code.

### 3. Certificate for CloudFront in us-east-1

```hcl
resource "aws_acm_certificate" "web" {
  provider          = aws.us_east_1
  domain_name       = "www.example.com"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "web_validation" {
  for_each = {
    for dvo in aws_acm_certificate.web.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.record]
  ttl             = 300
  type            = each.value.type
  zone_id         = data.aws_route53_zone.public.zone_id
}

resource "aws_acm_certificate_validation" "web" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.web.arn
  validation_record_fqdns = [for record in aws_route53_record.web_validation : record.fqdn]
}
```

Route 53 is global, so the validation records do not need the alias.

#### Console steps {#console-request-cloudfront-certificate}

1. Open the ACM console at https://console.aws.amazon.com/acm/home and set the Region selector to US East (N. Virginia), us-east-1. CloudFront only offers certificates from this Region.
2. Choose **Request a certificate**. In the **Domain names** section, enter `www.example.com`.
3. In the **Validation method** section, choose **DNS validation**, then choose **Request**.
4. Choose the **Certificate ID**. In the **Domains** section, choose **Create records in Route 53**, then choose **Create records**. The records go into the same `example.com` public zone, because Route 53 is global.
5. Check that the status is **Issued** before you select the certificate in the CloudFront distribution settings.

### 4. Optional: an exportable certificate

```hcl
resource "aws_acm_certificate" "vm" {
  domain_name       = "vm.example.com"
  validation_method = "DNS"

  options {
    export = "ENABLED"
  }

  lifecycle {
    create_before_destroy = true
  }
}
```

The provider documentation for `export` still mentions additional charges; check the ACM pricing page for the current model.

#### Console steps {#console-request-exportable-certificate}

1. Open the ACM console at https://console.aws.amazon.com/acm/home and set the Region selector to Asia Pacific (Hong Kong), ap-east-1.
2. Choose **Request a certificate**. In the **Domain names** section, enter `vm.example.com`.
3. Select the **Enable export** option. You cannot turn it on after the request is made.
4. In the **Validation method** section, choose **DNS validation**, then choose **Request**. Validate it with **Create records in Route 53** as for the regional certificate.
5. When the status is **Issued**, choose **List certificates** and select the checkbox of the certificate. Choose **More actions**, then **Export**. On the certificate detail page you can also choose **Export** directly.
6. Enter and confirm a passphrase for the private key. Download or copy the .pem certificate files.
7. Store the private key like any other secret. Each renewal needs a new export and a new deployment.

### 5. Expiry alarm and EventBridge rule

```hcl
resource "aws_sns_topic" "cert_alerts" {
  name = "acm-certificate-alerts"
}

# DaysToExpiry is published per certificate in the certificate's Region
resource "aws_cloudwatch_metric_alarm" "api_days_to_expiry" {
  alarm_name          = "acm-api-example-com-days-to-expiry"
  namespace           = "AWS/CertificateManager"
  metric_name         = "DaysToExpiry"
  dimensions          = { CertificateArn = aws_acm_certificate.api.arn }
  statistic           = "Minimum"
  period              = 86400
  evaluation_periods  = 1
  threshold           = 30
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.cert_alerts.arn]
}

resource "aws_cloudwatch_event_rule" "acm_expiry" {
  name = "acm-certificate-events"
  event_pattern = jsonencode({
    source = ["aws.acm"]
    "detail-type" = [
      "ACM Certificate Approaching Expiration",
      "ACM Certificate Renewal Action Required",
      "ACM Certificate Expired"
    ]
  })
}

resource "aws_cloudwatch_event_target" "acm_expiry_sns" {
  rule = aws_cloudwatch_event_rule.acm_expiry.name
  arn  = aws_sns_topic.cert_alerts.arn
}
```

The SNS topic also needs a topic policy that lets `events.amazonaws.com` and `cloudwatch.amazonaws.com` publish. Repeat the rule and alarm in us-east-1 for CloudFront certificates, because ACM sends events to the default event bus in the Region of the certificate.

#### Console steps {#console-expiry-alarm-eventbridge}

Do these steps with the Region selector set to Asia Pacific (Hong Kong), ap-east-1. Then repeat them in US East (N. Virginia), us-east-1, for the CloudFront certificate.

Create the SNS topic.

1. Open the Amazon SNS console. In the navigation pane, choose **Topics**, then choose **Create topic**.
2. In the **Details** section, for **Type**, choose **Standard**. Enter the **Name** `acm-certificate-alerts`.
3. Choose **Create topic**.

Create the `DaysToExpiry` alarm.

1. Open the CloudWatch console at https://console.aws.amazon.com/cloudwatch/. In the navigation pane, choose **Alarms**, **All alarms**, then choose **Create alarm**.
2. Choose **Select Metric**. In the search box, enter `DaysToExpiry`. Choose the results until the metric list appears, then select the check box for the `CertificateArn` of `api.example.com`.
3. Choose the **Graphed metrics** tab. Under **Statistic**, choose Minimum. Under **Period**, choose 1 day. Choose **Select metric**.
4. On the **Specify metric and conditions** page, under **Conditions**, set **Whenever metric is** to lower than the threshold and enter 30 under **than...**.
5. Choose **Additional configuration**. Set **Datapoints to alarm** to 1 out of 1. For **Missing data treatment**, choose the option that treats missing data as breaching, to match the Terraform. Choose **Next**.
6. Under **Notification**, select the `acm-certificate-alerts` topic for the ALARM state. Choose **Next**.
7. Enter the name `acm-api-example-com-days-to-expiry` and choose **Next**. Under **Preview and create**, choose **Create alarm**.

Create the EventBridge rule.

1. Open the EventBridge console at https://console.aws.amazon.com/events/. In the navigation pane, choose **Event buses**. Choose the default event bus, then choose **Rules**.
2. Choose **Create rule**, then choose **Advanced Builder**.
3. Enter the **Name** `acm-certificate-events`. For **Event bus**, select **AWS default event bus**. For **Rule type**, choose **Rule with an event pattern**. Choose **Next**.
4. For **Event source**, choose **AWS events or EventBridge partner events**. In the **Creation method** section, choose **Custom pattern (JSON editor)** and paste this pattern into **Event pattern**.

   ```json
   {
     "source": ["aws.acm"],
     "detail-type": [
       "ACM Certificate Approaching Expiration",
       "ACM Certificate Renewal Action Required",
       "ACM Certificate Expired"
     ]
   }
   ```

5. Optionally choose **Test pattern** against a sample event. Choose **Next**.
6. For **Target type**, select **AWS service**. For **Select a target**, choose the SNS topic target (not verified against the current console) and pick `acm-certificate-alerts`. Choose **Next**.
7. Add tags if you want and choose **Next**. Review the rule and choose **Create rule**.

The topic still needs the access policy described above. Check it first if alarms or events never arrive.

### Equivalent AWS CLI (illustrative)

```bash
# Request a DNS-validated certificate in Hong Kong
aws acm request-certificate \
  --region ap-east-1 \
  --domain-name api.example.com \
  --subject-alternative-names api-v2.example.com \
  --validation-method DNS

# Read the validation CNAME and the renewal status
aws acm describe-certificate \
  --region ap-east-1 \
  --certificate-arn arn:aws:acm:ap-east-1:111122223333:certificate/EXAMPLE-ID \
  --query "Certificate.{Status:Status,Renewal:RenewalEligibility,Validation:DomainValidationOptions}"

# List certificates that will expire soon
aws acm list-certificates --region ap-east-1 --certificate-statuses ISSUED
```

#### Console steps {#console-view-certificate-status}

1. Open the ACM console at https://console.aws.amazon.com/acm/ with the Region selector set to Asia Pacific (Hong Kong), ap-east-1. The list shows **Domain name**, **Type**, **Status**, **In use?** and **Renewal eligibility** for each certificate.
2. Choose the **Certificate ID** to open the details.
3. Check **Status** (expect **Issued**), the per-name **Status** in **Domains** (expect **Success**), **In use?**, **Renewal eligibility**, **Renewal status** and **Not after**.
4. The **Domains** section also shows the validation CNAME for each name. Compare it with the record in Route 53 when a renewal fails.
5. Switch the Region selector to US East (N. Virginia), us-east-1, to see the CloudFront certificates. The console only lists certificates of the selected Region.

## Quotas

From the [ACM quotas page](https://docs.aws.amazon.com/acm/latest/userguide/acm-limits.html), per account per Region:

| Quota | Default |
| --- | --- |
| ACM certificates (expired and revoked count; Private CA-signed and ACME certificates excluded) | 2,500 |
| ACM certificates issued per year (last 365 days) | 5,000 |
| Imported certificates | 2,500 |
| Imported certificates per year (last 365 days) | 5,000 |
| Domain names per ACM certificate | 10 (up to 100 on request) |
| Domain names per ACME certificate | 100 (fixed) |
| ACME endpoints | 50 |
| Private CAs | 200 |
| Private certificates per CA (lifetime) | 1,000,000 |

API operations also have per-second rate quotas; batch your `DescribeCertificate` calls in inventory scripts.

## Cost notes

- Public certificates have no additional charge, whether they are used with integrated services, exported, or issued through the ACME protocol ([pricing](https://aws.amazon.com/certificate-manager/pricing/)).
- Each account gets a monthly free allowance of ACME API calls and `ExportCertificate` API calls, then pays per 10,000 calls. Check the pricing page before automating exports at scale.
- Amazon N2 certificates (for mTLS and other non-browser clients) are priced per domain per issuance or renewal.
- Optional ACM plans (Essentials and Pro) are set up at the AWS Organizations level and add organization-wide inventory and certificate actions. Issuing and renewing certificates does not require a plan.
- AWS Private CA is the expensive part: a monthly fee per CA (lower in short-lived mode) plus per-certificate fees. Count your CAs per Region.

## Security best practices

- Prefer DNS validation and protect the validation CNAMEs (Route 53 change permissions, IaC ownership).
- Add CAA records that allow one of `amazon.com`, `amazontrust.com`, `awstrust.com` or `amazonaws.com`, and use `issuewild` for wildcard names ([CAA guidance](https://docs.aws.amazon.com/acm/latest/userguide/setup.html#setup-caa)).
- Limit `acm:ExportCertificate` in IAM; an exported certificate includes the private key.
- Prefer specific names over a wildcard where you can; a leaked wildcard key covers every subdomain at that level.
- Keep certificate transparency logging enabled for public certificates so you can spot unexpected issuance.

## Monitoring and troubleshooting

- **`DaysToExpiry`**: namespace `AWS/CertificateManager`, dimension `CertificateArn`, published twice a day per certificate until it expires ([metrics](https://docs.aws.amazon.com/acm/latest/userguide/cloudwatch-metrics.html)).
- **EventBridge events** ([supported events](https://docs.aws.amazon.com/acm/latest/userguide/supported-events.html)): `ACM Certificate Approaching Expiration` is sent daily, starting 45 days before expiry for private and imported certificates and 30 days for public certificates (adjustable with `PutAccountConfiguration`). `ACM Certificate Renewal Action Required` fires when automatic renewal fails. `ACM Certificate Expired` (not for imported certificates), `ACM Certificate Available` and `ACM Certificate Revoked` are also published.
- **AWS Config rule** [`acm-certificate-expiration-check`](https://docs.aws.amazon.com/config/latest/developerguide/acm-certificate-expiration-check.html): flags certificates expiring within `daysToExpiration` days (default 14). Useful as an organization-wide compliance view; see [Audit and Compliance](/docs/cloud/aws/monitoring-governance/audit-compliance).
- **Renewal status**: `describe-certificate` shows `RenewalEligibility` and `RenewalSummary`, which tells you which domain failed validation.

For dashboards and alarm routing in general, see [CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch).

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Certificate in the wrong Region | Certificate missing from the CloudFront or ALB dropdown | CloudFront needs us-east-1; regional services need the same Region (ap-east-1) |
| CAA record blocks Amazon | Request fails with a CAA error | Allow `amazon.com` (or another Amazon CA domain) in CAA, `issuewild` for wildcards |
| Wildcard scope misunderstood | `*.example.com` does not cover `example.com` or `a.b.example.com` | Add the apex as a SAN; request separate names for deeper levels |
| Validation CNAME deleted | Renewal Action Required event, then expiry | Restore the CNAME and manage it in IaC |
| Certificate not attached | No renewal, certificate expires | Attach it, or delete it if unused |
| Email validation still in use | Renewals wait for someone to click a link | Switch to DNS validation before the 2027 deprecation |
| Imported certificate | No automatic renewal | Track `DaysToExpiry` and reimport on time |
| Exported certificate | Renewed in ACM but old one still deployed | Automate export and deployment after the `ACM Certificate Available` event |
| Private hosted zone only | Validation never completes | Use a public zone for the validation record |

## Production checklist

- [ ] Every certificate uses DNS validation and its CNAMEs are managed in IaC.
- [ ] CloudFront certificates are in us-east-1; regional certificates are in ap-east-1 or ap-southeast-1 next to the resource.
- [ ] CAA records allow an Amazon CA domain.
- [ ] `create_before_destroy` is set on every `aws_acm_certificate`.
- [ ] A `DaysToExpiry` alarm and an EventBridge rule exist in every Region that holds certificates.
- [ ] Imported and exported certificates have an owner and a documented renewal path.
- [ ] Unused certificates are deleted.
- [ ] `acm:ExportCertificate` is restricted.
- [ ] Private CA count and mode are reviewed against the pricing page.

## References

- [What is AWS Certificate Manager?](https://docs.aws.amazon.com/acm/latest/userguide/acm-overview.html)
- [Services integrated with ACM](https://docs.aws.amazon.com/acm/latest/userguide/acm-services.html)
- [Validating domain ownership](https://docs.aws.amazon.com/acm/latest/userguide/domain-ownership-validation.html)
- [DNS validation](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html)
- [Request a public certificate](https://docs.aws.amazon.com/acm/latest/userguide/acm-public-certificates.html)
- [Export a public certificate](https://docs.aws.amazon.com/acm/latest/userguide/export-public-certificate.html)
- [View certificate details](https://docs.aws.amazon.com/acm/latest/userguide/gs-acm-describe.html)
- [List certificates managed by ACM](https://docs.aws.amazon.com/acm/latest/userguide/gs-acm-list.html)
- [Managed certificate renewal](https://docs.aws.amazon.com/acm/latest/userguide/managed-renewal.html)
- [Exportable public certificates](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html)
- [Importing certificates into ACM](https://docs.aws.amazon.com/acm/latest/userguide/import-certificate.html)
- [ACM quotas](https://docs.aws.amazon.com/acm/latest/userguide/acm-limits.html)
- [Supported EventBridge events for ACM](https://docs.aws.amazon.com/acm/latest/userguide/supported-events.html)
- [ACM CloudWatch metrics](https://docs.aws.amazon.com/acm/latest/userguide/cloudwatch-metrics.html)
- [Create a CloudWatch alarm based on a static threshold](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ConsoleAlarms.html)
- [Creating EventBridge rules using the Advanced Builder](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-create-rule-wizard.html)
- [Creating an Amazon SNS topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-topic.html)
- [Setting up ACM, including CAA records](https://docs.aws.amazon.com/acm/latest/userguide/setup.html#setup-caa)
- [AWS Config rule acm-certificate-expiration-check](https://docs.aws.amazon.com/config/latest/developerguide/acm-certificate-expiration-check.html)
- [Choosing a certificate for an API Gateway custom domain](https://docs.aws.amazon.com/apigateway/latest/developerguide/how-to-specify-certificate-for-custom-domain-name.html)
- [AWS Private CA usage modes](https://docs.aws.amazon.com/privateca/latest/userguide/ca-usage-mode.html)
- [ACM endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/acm.html)
- [AWS Certificate Manager pricing](https://aws.amazon.com/certificate-manager/pricing/)
- [AWS Private CA pricing](https://aws.amazon.com/private-ca/pricing/)
- [What's New: ACM public certificates you can use anywhere (June 2025)](https://aws.amazon.com/about-aws/whats-new/2025/06/aws-certificate-manager-public-certificates-use-anywhere/)
- [CA/Browser Forum Ballot SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/)
- [Terraform aws_acm_certificate resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/acm_certificate)
- [Terraform aws_acm_certificate_validation resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/acm_certificate_validation)
