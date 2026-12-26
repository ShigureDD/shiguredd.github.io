---
sidebar_position: 1
description: A practical guide to AWS IAM covering principals, policy anatomy, evaluation logic, roles and temporary credentials, workload identities, IAM Access Analyzer, Terraform, and Region notes for ap-east-1 and ap-southeast-1.
author: ShigureDD
tags:
  - AWS
  - IAM
  - Security
  - Identity
  - Terraform
keywords:
  - AWS IAM
  - IAM policy
  - least privilege
  - IAM roles
  - STS
  - GitHub Actions OIDC
  - IAM Access Analyzer
  - permissions boundary
  - SCP
  - RCP
last_update:
  date: 2026/12/18 GMT+8
  author: ShigureDD
---

# AWS IAM: Identities, Policies, and Least Privilege

AWS Identity and Access Management (IAM) answers two questions for every AWS API call:
**who is calling** (authentication) and **are they allowed to do this** (authorization).
Every request is evaluated against four things: *who* (the principal), *what* (the action),
*which resource*, and *under which conditions* (source network, MFA, tags, Region, and so on).

A few properties shape how you work with it:

- **IAM is global.** Users, roles, and policies are not tied to a Region. The IAM API has a
  single endpoint located in US East (N. Virginia), so IAM calls are always made to `us-east-1`
  ([condition keys reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)).
- **IAM is free.** AWS offers IAM at no additional charge
  ([IAM FAQs](https://aws.amazon.com/iam/faqs/)). Some features built on top of it, such as
  IAM Access Analyzer unused access and internal access analyzers, are paid (see section 9).
- **Everything is denied by default.** A request is allowed only if some policy explicitly allows
  it and no policy explicitly denies it.

This page is the reference I wish I had when I started untangling IAM in multi-account setups. All
examples use placeholder values (account `123456789012`, `my-app`, `my-bucket-example`) and the
Regions I work in: **ap-east-1 (Hong Kong)** as the default and **ap-southeast-1 (Singapore)**.
For the hands-on Lambda example that these roles plug into, see
[Go on AWS Lambda + API Gateway with Terraform](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform).
Every source I checked is listed under [References](#references).

## 1. Principals: who can make a request

| Principal | What it is | When to use it |
| --- | --- | --- |
| Root user | The identity created with the account. Full, unrestrictable access to that account. | Only for the few tasks that require it. Lock it down (section 3). |
| IAM user | A long-lived identity with a password and/or access keys. | Last resort, for cases that truly need long-term credentials. |
| IAM group | A collection of IAM users that share policies. Not a principal by itself. | Grouping the IAM users you cannot avoid. |
| IAM role | An identity with permissions but no long-term credentials. Anyone allowed by its trust policy can assume it and receive temporary credentials. | Workloads, cross-account access, federated humans. |
| Federated identity | A user from an external IdP (IAM Identity Center, SAML 2.0, OIDC) who gets temporary credentials by assuming a role. | All human access. |
| Service principal | An AWS service such as `lambda.amazonaws.com` or `ec2.amazonaws.com` acting on your behalf. | Appears in role trust policies and resource-based policies. |

AWS's own best practices are clear about the direction
([IAM best practices](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)):

- **Humans** should use federation with an identity provider and get **temporary credentials**.
  In practice that means IAM Identity Center (with its own directory or an external IdP such as
  Entra ID or Okta) and permission sets, not IAM users.
- **Workloads** should use **IAM roles** and temporary credentials: instance profiles, Lambda
  execution roles, ECS task roles, EKS Pod Identity, OIDC federation for CI, and IAM Roles Anywhere
  for servers outside AWS.
- **IAM users with access keys** are the exception. If you must have them, rotate keys, scope them
  tightly, and monitor last used information.

:::tip Region note for IAM Identity Center
IAM Identity Center is available in both ap-east-1 and ap-southeast-1. ap-east-1 is an
**opt-in Region**: if you deploy the Identity Center instance there, every member account must also
enable ap-east-1, and Identity Center emails for that Region are sent through Amazon SES in Asia
Pacific (Seoul). ap-southeast-1 is enabled by default and sends emails locally
([Identity Center Regions](https://docs.aws.amazon.com/singlesignon/latest/userguide/regions.html)).
If your organization does not already enable Hong Kong everywhere, Singapore is the simpler home
Region for Identity Center. Users who sign in there can still work with resources in ap-east-1,
as long as each target account has Hong Kong enabled.
:::

## 2. The root user

The root user can do anything in its account, and IAM policies cannot restrict it (SCPs can
restrict root in member accounts). Treat it as break-glass only.

- **MFA is enforced.** AWS began requiring MFA for root users of AWS Organizations management
  accounts in May 2024, expanded it to standalone account root users in June 2024 (together with
  FIDO2 passkey support), and extended it to member accounts from spring 2025 for customers who
  have not adopted centralized root access
  ([AWS Security Blog, Nov 15, 2024](https://aws.amazon.com/blogs/security/secure-by-design-aws-enhances-centralized-security-controls-as-mfa-requirements-expand/)).
  The IAM User Guide now states that MFA is enforced for root users by default
  ([root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html)).
- **Prefer passkeys or security keys.** AWS recommends phishing-resistant FIDO2 authenticators for
  root ([enable MFA for root](https://docs.aws.amazon.com/IAM/latest/UserGuide/enable-mfa-for-root.html)).
  The root user and each IAM user can register up to eight MFA devices of any type
  ([MFA in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_mfa.html)),
  so register a backup.
- **Never create root access keys.** If they exist, delete them.

### Centralized root access for member accounts

Since November 15, 2024, organizations can centrally manage root access
([AWS News Blog](https://aws.amazon.com/blogs/aws/centrally-managing-root-access-for-customers-using-aws-organizations/)).
It is available at no extra cost. Once enabled, you can remove the root password, access keys,
signing certificates, and MFA devices from member accounts, and new accounts created through
AWS Organizations have no root credentials by default.

When you need a root-only action in a member account, call `sts:AssumeRoot` from the management
account or the IAM delegated administrator account. The session is scoped to a task policy
(`TaskPolicyArn`) and lasts at most 900 seconds
([AssumeRoot API](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRoot.html)).
Supported tasks include auditing or deleting root credentials, allowing password recovery,
and unlocking an S3 bucket policy or SQS queue policy that denies everyone.

Enable it from the management account
([enable centralized root access](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-enable-root-access.html)):

```powershell
aws organizations enable-aws-service-access --service-principal iam.amazonaws.com
aws iam enable-organizations-root-credentials-management
aws iam enable-organizations-root-sessions
```

#### Console steps {#console-enable-centralized-root-access}

Sign in to the management account. IAM is global, so the Region selector does not apply.

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Root access management**, and then choose **Enable**.
   If the page shows **Root access management is disabled**, enable trusted access for IAM in
   AWS Organizations first. This is the console form of `enable-aws-service-access`.
3. In the Capabilities to enable section, select **Root credentials management** and
   **Privileged root actions in member accounts**. They match the two `aws iam` commands above.
4. (Optional) Enter the account ID of the **Delegated administrator**. AWS recommends an account
   intended for security or management purposes.
5. Choose **Enable**. Open **Root access management** again and check that both capabilities are
   enabled.

## 3. Anatomy of a policy

An IAM policy is a JSON document made of one or more statements
([policy elements](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements.html)):

| Element | Purpose |
| --- | --- |
| `Version` | Policy language version. Always `"2012-10-17"`, the current version ([Version](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_version.html)). Omitting it falls back to an old version that does not support policy variables. |
| `Statement` | One statement or an array of them. |
| `Sid` | Optional label for the statement. Useful in reviews and logs. |
| `Effect` | `Allow` or `Deny`. |
| `Action` / `NotAction` | API actions, such as `s3:GetObject`. Wildcards are allowed. |
| `Resource` / `NotResource` | ARNs the statement applies to. |
| `Condition` | Optional conditions using operators (`StringEquals`, `ArnLike`, `IpAddress`, `Bool`, ...) and condition keys. |
| `Principal` | Only in resource-based policies and trust policies: who the statement applies to. |

:::warning Be careful with NotAction
`"Effect": "Allow"` combined with `NotAction` allows **every action except the listed ones**,
including actions in services launched later. AWS warns that it can grant more permissions than
you intended ([NotAction](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_notaction.html)).
`NotAction` is most useful with `"Effect": "Deny"`, for example to exempt global services from a
Region restriction.
:::

### A least-privilege example

This identity-based policy lets a deploy role list one prefix and read or write objects only under
`deploy/` in one bucket:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListDeployPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::my-bucket-example",
      "Condition": {
        "StringLike": {
          "s3:prefix": ["deploy/*"]
        }
      }
    },
    {
      "Sid": "ReadWriteDeployObjects",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::my-bucket-example/deploy/*"
    }
  ]
}
```

Note the two resource forms: `s3:ListBucket` applies to the bucket ARN, while object actions apply
to `bucket/key` ARNs. Mixing them up is the most common reason a "correct" S3 policy still returns
`AccessDenied`.

### Useful condition keys

All of these are global condition keys documented in the
[condition keys reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html):

- **`aws:PrincipalOrgID`**: compare the caller's AWS Organizations ID, for example
  `o-exampleorgid`. In a resource-based policy this is far easier to maintain than listing account
  IDs, and it automatically covers new accounts.
- **`aws:SourceVpce`**: require that the request came through a specific VPC endpoint.
  Good for "this bucket is reachable only from our VPC".
- **`aws:SourceIp`**: works only for public IP ranges and is **not present** when the request comes
  through a VPC endpoint. In service-to-service calls, network context is redacted, so a `Deny`
  on this key can block AWS services acting for you unless you exclude them with
  `aws:PrincipalIsAWSService`. Use it sparingly, and prefer `aws:SourceVpce` or `aws:VpcSourceIp`
  for private traffic.
- **`aws:RequestedRegion`**: restrict which Regions can be called. Remember that IAM and other
  global services are always called in `us-east-1`, so a blanket "deny everything outside
  ap-east-1 and ap-southeast-1" will break IAM unless you exempt global services with `NotAction`.
- **`aws:MultiFactorAuthPresent`**: this key is **missing** for requests signed with long-term
  access keys. AWS recommends `BoolIfExists` rather than `Bool`; for example
  `"Effect": "Deny"` with `"BoolIfExists": {"aws:MultiFactorAuthPresent": "false"}`
  denies any request not authenticated with MFA.
- **`aws:PrincipalTag/key`** and **`aws:ResourceTag/key`**: the building blocks of
  attribute-based access control (ABAC), where access is granted when principal and resource tags
  match ([ABAC](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction_attribute-based-access-control.html)).

A Region guardrail that keeps global services working looks like this (as an SCP or identity policy):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideApprovedRegions",
      "Effect": "Deny",
      "NotAction": [
        "iam:*",
        "organizations:*",
        "sts:*",
        "support:*",
        "cloudfront:*",
        "route53:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": ["ap-east-1", "ap-southeast-1"]
        }
      }
    }
  ]
}
```

The exemption list above is an illustrative starting point, not a complete list of global
services. Test it against your own workloads before attaching it to an OU.

## 4. Policy types

IAM supports several policy types
([policies and permissions](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html)).
The most important distinction: some policies **grant** permissions, others only **limit** the
maximum permissions.

| Policy type | Attached to | Grants or limits | Notes |
| --- | --- | --- | --- |
| AWS managed policy | Users, groups, roles | Grants | Maintained by AWS. Convenient but usually broader than you need. |
| Customer managed policy | Users, groups, roles | Grants | Reusable and versioned. Your default choice. |
| Inline policy | One user, group, or role | Grants | Deleted with the identity. Good for a strict one-to-one relationship. |
| Resource-based policy | A resource (S3 bucket, KMS key, SQS queue, role trust policy, ...) | Grants | Has a `Principal`. The way to grant cross-account access without assuming a role. |
| Permissions boundary | A user or role | Limits | Caps what identity-based policies can grant. Does not grant anything by itself ([boundaries](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html)). |
| Service control policy (SCP) | Organization root, OU, or account | Limits principals | Never grants. Does not affect the management account or service-linked roles ([SCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html)). |
| Resource control policy (RCP) | Organization root, OU, or account | Limits resources | Never grants. Launched November 13, 2024 for S3, STS, KMS, SQS, and Secrets Manager; the supported service list has grown since ([RCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html)). |
| Session policy | Passed when assuming a role or federating | Limits | The session gets the intersection of the role's policies and the session policy. |
| Access control list (ACL) | Some resources, such as S3 buckets and objects | Grants | Legacy, not JSON. For S3, AWS recommends keeping ACLs disabled ([S3 Object Ownership](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html)). |

SCPs and RCPs are complementary data-perimeter tools. SCPs answer "what can **my principals** do",
RCPs answer "who can touch **my resources**", for example "no principal outside
`o-exampleorgid` may read any S3 bucket in this OU". RCPs require all features enabled in
AWS Organizations, do not apply to resources in the management account, and do not restrict
service-linked roles.

## 5. How AWS evaluates a request

The rules, from the
[policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html):

1. **Default is implicit deny.** (The root user is the exception: it has full access, although SCPs
   can still restrict it in member accounts.)
2. **An explicit `Deny` in any applicable policy wins.** Nothing can override it.
3. Every applicable *limiting* policy (RCPs, SCPs, permissions boundary, session policy) must allow
   the action. A missing allow in any of them is an implicit deny.
4. Within one account, an `Allow` in **either** an identity-based policy **or** a resource-based
   policy is enough. Two exceptions: role trust policies and KMS key policies must explicitly allow
   the principal.

```mermaid
flowchart TD
    Start["Request arrives: start with implicit deny"] --> ExplicitDeny{"Explicit Deny in any applicable policy?"}
    ExplicitDeny -->|Yes| Deny["Deny"]
    ExplicitDeny -->|No| RCP{"RCPs allow? (if in an organization)"}
    RCP -->|No| Implicit["Implicit deny"]
    RCP -->|Yes| SCP{"SCPs allow? (if in an organization)"}
    SCP -->|No| Implicit
    SCP -->|Yes| RBP{"Resource-based policy allows?"}
    RBP -->|Yes| Allow["Allow"]
    RBP -->|No| IBP{"Identity-based policy allows?"}
    IBP -->|No| Implicit
    IBP -->|Yes| PB{"Permissions boundary allows? (if set)"}
    PB -->|No| Implicit
    PB -->|Yes| SP{"Session policy allows? (if used)"}
    SP -->|No| Implicit
    SP -->|Yes| Allow
```

This is the simplified single-account flow. One nuance: when a resource-based policy names a role
ARN (rather than a specific role session), the permissions boundary and session policy still
limit the result.

**Cross-account requests are stricter.** The identity-based policy in the calling account **and**
the resource-based policy (or role trust policy) in the resource account must both allow the
action. SCPs on the caller's side and RCPs on the resource's side still apply
([cross-account evaluation](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html)).

## 6. Roles and temporary credentials

A role has two independent policies:

- **Trust policy** (a resource-based policy on the role): **who** may assume the role.
- **Permissions policies** (identity-based): **what** the role can do once assumed.

When a trusted principal calls `sts:AssumeRole`, AWS STS returns an access key ID, secret access
key, and session token that expire. Key limits from the
[IAM and STS quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) and
[using roles](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use.html):

- A role's maximum session duration is configurable from 1 to 12 hours (default 1 hour).
- `DurationSeconds` can be as low as 900 seconds (15 minutes).
- **Role chaining** (using one role's credentials to assume another role) limits the session to
  1 hour, regardless of the role's maximum.
- A session policy can be up to 2,048 characters plus up to 10 managed policy ARNs.

### Cross-account role example

The role lives in account `123456789012`. The trust policy lets a CI role in another account
(shown as `TOOLING_ACCOUNT_ID`) assume it, but only from inside your organization:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowToolingCiRole",
      "Effect": "Allow",
      "Principal": {
        "AWS": "arn:aws:iam::TOOLING_ACCOUNT_ID:role/my-app-ci"
      },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": {
          "aws:PrincipalOrgID": "o-exampleorgid"
        }
      }
    }
  ]
}
```

The CI role in the tooling account also needs an identity-based policy that allows
`sts:AssumeRole` on `arn:aws:iam::123456789012:role/my-app-deployer`. Then:

```powershell
aws sts assume-role `
  --role-arn arn:aws:iam::123456789012:role/my-app-deployer `
  --role-session-name my-app-deploy `
  --duration-seconds 900 `
  --region ap-east-1
```

Always confirm which identity you ended up with:

```powershell
aws sts get-caller-identity --region ap-east-1
```

#### Console steps {#console-create-cross-account-role}

Sign in to account `123456789012`. IAM is global, so the Region selector does not apply. The
**AWS account** role type only offers the **Require external ID** and **Require MFA** options,
so use **Custom trust policy** to keep the `aws:PrincipalOrgID` condition.

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Roles**, and then choose **Create role**.
3. Choose the **Custom trust policy** role type.
4. In the **Custom trust policy** section, paste the trust policy above. Replace
   `TOOLING_ACCOUNT_ID` with the real tooling account ID.
5. Resolve any security warnings, errors, or general warnings from policy validation, and then
   choose **Next**.
6. Select the permissions policies the deployer needs, for example a customer managed policy
   built from the least-privilege example in section 3. Choose **Next**.
7. For **Role name**, enter `my-app-deployer`. (Optional) Enter a **Description**.
8. Check the **Step 1: Select trusted entities** section, and then choose **Create role**.
9. Sign in to the tooling account and choose **Roles**, then `my-app-ci`. On the **Permissions**
   tab, choose **Add permissions**, and then choose **Create inline policy**. Choose the **JSON**
   option and allow `sts:AssumeRole` on `arn:aws:iam::123456789012:role/my-app-deployer`.
   Choose **Next**, enter a policy name, and choose **Create policy**.
10. Run the `aws sts assume-role` and `aws sts get-caller-identity` commands above from the CI job.
    The trusted principal is a CI role, so the test belongs there.

To test from the console instead, the trust policy must also trust a principal that signs in to
the console. That principal chooses its user name on the navigation bar, then **Switch role**.
On the **Switch Role** page, it enters `123456789012` and `my-app-deployer`, and then chooses
**Switch Role**. The root user cannot switch roles.

### The confused deputy problem

If you let a third party (or an AWS service) act in your account, make sure it cannot be tricked
into acting for someone else ([confused deputy](https://docs.aws.amazon.com/IAM/latest/UserGuide/confused-deputy.html)):

- **Third-party roles:** require an external ID in the trust policy with the `sts:ExternalId`
  condition key. The vendor supplies a unique value per customer
  ([third-party access](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html)).
  External IDs can be 2 to 1,224 characters.
- **AWS service principals:** in resource-based policies, add `aws:SourceArn` and/or
  `aws:SourceAccount` (or `aws:SourceOrgID`) so the service can act only for your resources.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::VENDOR_ACCOUNT_ID:root" },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": { "sts:ExternalId": "my-app-unique-external-id" }
      }
    }
  ]
}
```

### STS endpoints, opt-in Regions, and ap-east-1

This is where Hong Kong differs from Singapore
([STS Regions](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html),
[opt-in Regions](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)):

- **ap-east-1 is an opt-in Region**, disabled by default. `sts.ap-east-1.amazonaws.com` becomes
  active only after the Region is enabled in the account. **ap-southeast-1** is enabled by default
  and `sts.ap-southeast-1.amazonaws.com` is active out of the box.
- **Use Regional STS endpoints.** Requests to the global endpoint (`sts.amazonaws.com`) are now
  served in-Region for default-enabled Regions, but not for opt-in Regions such as ap-east-1, where
  they are handled in `us-east-1`. AWS CLI v2 already uses Regional endpoints; for SDKs the setting
  is `sts_regional_endpoints` / `AWS_STS_REGIONAL_ENDPOINTS`
  ([SDK reference](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)).
- **Global-endpoint session tokens.** By default, tokens issued by the global endpoint are only
  valid in Regions enabled by default, so they **do not work in Hong Kong**. Tokens from Regional
  endpoints are valid in all Regions. If something must keep using the global endpoint, switch the
  account to version 2 tokens (longer, valid in all Regions)
  ([manage STS in a Region](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_enable-regions.html)):

```powershell
aws iam set-security-token-service-preferences --global-endpoint-token-version v2Token
```

#### Console steps {#console-sts-token-version}

The setting applies to the whole account. IAM is global, so the Region selector does not apply.
You need a policy that allows `iam:SetSecurityTokenServicePreferences`.

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Account settings**.
3. Find **Session Tokens from the STS endpoints** in the **Security Token Service (STS)**
   section. The **Global endpoint** entry shows "Valid only in AWS Regions enabled by default".
   Choose **Change**.
4. In the **Change region compatibility** dialog box, select **All AWS Regions**. Then choose
   **Save changes**.
5. Check that the **Global endpoint** entry no longer says "Valid only in AWS Regions enabled by
   default". Version 2 tokens are longer, so check any system that stores session tokens.

- **Cross-account into ap-east-1:** when you assume a role and then call ap-east-1, the account that
  owns the role must also have ap-east-1 enabled.

## 7. Workload identities

Give every workload its own role and let the platform deliver temporary credentials.

| Workload | Mechanism | Notes |
| --- | --- | --- |
| EC2 | Instance profile | Require IMDSv2 (`HttpTokens=required`). By default an instance accepts both IMDSv1 and IMDSv2 ([IMDS](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html)). |
| Lambda | Execution role | Grants the function access to AWS services, for example CloudWatch Logs ([execution role](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html)). |
| ECS | Task role and task execution role | **Task role**: what your application code can call ([task role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html)). **Task execution role**: what the ECS/Fargate agent needs to pull images from ECR, send logs to CloudWatch Logs, and fetch secrets ([task execution role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)). Do not merge them. |
| EKS | EKS Pod Identity (or IRSA) | AWS recommends EKS Pod Identity whenever possible. IRSA still matters for EKS Anywhere, ROSA, and self-managed Kubernetes on EC2 ([EKS service accounts](https://docs.aws.amazon.com/eks/latest/userguide/service-accounts.html), [Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)). |
| GitHub Actions | OIDC federation | No stored keys; see below. |
| On-premises or other clouds | IAM Roles Anywhere | Exchanges X.509 certificates from your CA for temporary credentials ([Roles Anywhere](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)). |

Enforce IMDSv2 on an existing instance:

```powershell
aws ec2 modify-instance-metadata-options `
  --instance-id i-0123456789abcdef0 `
  --http-tokens required `
  --region ap-east-1
```

### Console steps {#console-require-imdsv2}

Before you require IMDSv2, check that the `MetadataNoToken` CloudWatch metric for the instance
shows zero IMDSv1 calls.

1. Open the Amazon EC2 console at https://console.aws.amazon.com/ec2/.
2. In the Region selector on the navigation bar, choose Asia Pacific (Hong Kong) `ap-east-1`.
   Choose Asia Pacific (Singapore) `ap-southeast-1` for instances there.
3. In the navigation pane, choose **Instances**, and then select `i-0123456789abcdef0`.
4. Choose **Actions**, **Instance settings**, **Modify instance metadata options**.
5. For **Instance metadata service**, choose **Enable**. For **IMDSv2**, choose **Required**.
6. Choose **Save**.
7. Open **Modify instance metadata options** again and check that **IMDSv2** shows **Required**.

If a declarative policy in AWS Organizations sets the metadata options, you cannot change them in
the account, in the console or the CLI.

### GitHub Actions with OIDC

GitHub issues a signed OIDC token for each workflow run; AWS STS exchanges it for role credentials
through `sts:AssumeRoleWithWebIdentity`
([GitHub docs](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)).
The trust policy must check:

- `token.actions.githubusercontent.com:aud` equals `sts.amazonaws.com` (when you use the official
  action), and
- `token.actions.githubusercontent.com:sub` matches the repository and branch or environment.
  Without a `sub` condition, **any** GitHub repository could assume your role.

:::warning[GitHub has two subject formats]
On github.com, repositories created after July 15, 2026, and repositories renamed or transferred
after that date, use an **immutable** subject that embeds the owner ID and repository ID:
`repo:OWNER@OWNER-ID/REPO@REPO-ID:ref:refs/heads/main`. Repositories created before that date keep
the legacy `repo:OWNER/REPO:ref:refs/heads/main` format unless the organization or repository opts
in. GitHub Enterprise Server does not use the immutable format
([GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)).

Match the exact format your repository emits. A trust policy written for the legacy format stops
working after a rename, a transfer, or an opt-in. If you need a wildcard (for example
`StringLike` on `repo:example-org@123456/my-app@456789:ref:refs/heads/release/*`), keep the owner
and repository segments exact. Never let a wildcard replace the IDs or the repository name. The
IDs are the `owner.id` and `id` fields of the repository in the GitHub REST API.
:::

You no longer need to maintain a certificate thumbprint for GitHub. AWS validates the
JWKS endpoint's TLS certificate with its own library of trusted root CAs, and falls back to
thumbprints only when it cannot
([OIDC thumbprints](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc_verify-thumbprint.html)).

The workflow side needs `id-token: write` and the official action
([configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials),
currently on v6):

```yaml
name: deploy
on:
  push:
    branches: [main]

permissions:
  id-token: write   # required to request the OIDC token
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::123456789012:role/my-app-github-deploy
          aws-region: ap-east-1
      - run: aws sts get-caller-identity
```

For supply-chain hardening, consider pinning the action to a full commit SHA instead of a tag.
If `aws-region` is ap-east-1, the account must have that Region enabled.

## 8. IAM Access Analyzer

IAM Access Analyzer turns "who can access what" into findings
([what is IAM Access Analyzer](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html),
[pricing](https://aws.amazon.com/iam/access-analyzer/pricing/)):

| Capability | What it does | Cost |
| --- | --- | --- |
| External access analyzer | Finds resources shared publicly or with other accounts outside your zone of trust. Regional: create one in each Region you use (for example both ap-east-1 and ap-southeast-1). | No additional charge |
| Internal access analyzer | Finds which roles and users inside your organization can reach selected critical resources. Announced June 17, 2025 for S3 buckets, DynamoDB tables, and RDS snapshots ([AWS News Blog](https://aws.amazon.com/blogs/aws/verify-internal-access-to-critical-aws-resources-with-new-iam-access-analyzer-capabilities/)). | Paid, per resource monitored per Region per month |
| Unused access analyzer | Flags unused roles, access keys, passwords, and permissions. Roles and users are global, so one analyzer covers all Regions. | Paid, per IAM role or user per month |
| Policy validation | Checks policies against IAM grammar and best practices. | No additional charge |
| Custom policy checks | `CheckNoNewAccess`, `CheckAccessNotGranted`, `CheckNoPublicAccess`: automated reasoning checks you can run in CI ([custom policy checks](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-custom-policy-checks.html)). | Paid |
| Policy generation | Generates a starting policy from a role's CloudTrail activity ([policy generation](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-generation.html)). | See pricing page |

IAM also shows **last accessed information** for users, roles, groups, and policies. Service-level
data covers a tracking period of at least 400 days, and recent activity appears within about four
hours ([last accessed information](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_last-accessed.html)).
It is the fastest way to find permissions you can safely remove.

## 9. Terraform: GitHub OIDC role with a permissions boundary

The example below creates the GitHub OIDC provider, a deploy role whose trust policy is scoped to
one repository and branch, a least-privilege permissions policy, and a permissions boundary.
It targets the AWS provider 6.x line (v6.75.0 was the latest release when I checked the
[Terraform Registry](https://registry.terraform.io/providers/hashicorp/aws/latest)).

:::note
This code is illustrative. It has not been validated with `terraform plan` against a real
account. Review names, ARNs, and conditions before using it.
:::

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

# One OIDC provider per account. For GitHub, AWS validates the TLS certificate
# with its trusted CA library, so thumbprint_list is optional.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "github_trust" {
  statement {
    sid     = "GitHubOidcMainBranch"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Never omit the sub condition. Keep only the format your repository emits:
    # immutable (created, renamed, or transferred after July 15, 2026, or opted in)
    # or legacy (older repositories). 123456 and 456789 are placeholder IDs.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:example-org@123456/my-app@456789:ref:refs/heads/main", # immutable
        # "repo:example-org/my-app:ref:refs/heads/main",             # legacy
      ]
    }
  }
}

# The boundary caps what any policy attached to the role can ever grant.
data "aws_iam_policy_document" "boundary" {
  statement {
    sid       = "AllowAppBucketOnly"
    effect    = "Allow"
    actions   = ["s3:ListBucket", "s3:GetObject", "s3:PutObject"]
    resources = [
      "arn:aws:s3:::my-bucket-example",
      "arn:aws:s3:::my-bucket-example/*",
    ]
  }

  statement {
    sid       = "DenyIamChanges"
    effect    = "Deny"
    actions   = ["iam:*"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "boundary" {
  name   = "my-app-deploy-boundary"
  policy = data.aws_iam_policy_document.boundary.json
}

resource "aws_iam_role" "github_deploy" {
  name                 = "my-app-github-deploy"
  assume_role_policy   = data.aws_iam_policy_document.github_trust.json
  permissions_boundary = aws_iam_policy.boundary.arn
  max_session_duration = 3600
}

data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "ListDeployPrefix"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::my-bucket-example"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["deploy/*"]
    }
  }

  statement {
    sid       = "ReadWriteDeployObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["arn:aws:s3:::my-bucket-example/deploy/*"]
  }
}

resource "aws_iam_policy" "deploy" {
  name   = "my-app-github-deploy"
  policy = data.aws_iam_policy_document.deploy.json
}

resource "aws_iam_role_policy_attachment" "deploy" {
  role       = aws_iam_role.github_deploy.name
  policy_arn = aws_iam_policy.deploy.arn
}
```

To scope a role to a GitHub environment instead of a branch, use a `sub` value such as
`repo:example-org@123456/my-app@456789:environment:production` (immutable format) or
`repo:example-org/my-app:environment:production` (legacy format), and protect that environment
with required reviewers.

### Console steps {#console-github-oidc-role}

These steps build the same provider, policies, and role by hand. IAM is global, so the Region
selector does not apply. If Terraform already manages these resources, do not edit them in the
console. Terraform reports the changes as drift and reverts them on the next `terraform apply`.

Create the OIDC provider:

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Identity providers**, and then choose **Add provider**.
3. For **Configure provider**, choose **OpenID Connect**.
4. For **Provider URL**, enter `https://token.actions.githubusercontent.com`. For **Audience**,
   enter `sts.amazonaws.com`.
5. Choose **Add provider**. Each provider URL can exist only once per account, so reuse an
   existing GitHub provider if IAM reports one.

Create the boundary and the permissions policy:

6. In the navigation pane, choose **Policies**, and then choose **Create policy**.
7. In the **Policy editor** section, choose the **JSON** option and paste the boundary policy
   below. Resolve any validation findings, and then choose **Next**.
8. On the **Review and create** page, enter `my-app-deploy-boundary` for **Policy Name**. Choose
   **Create policy**.
9. Repeat steps 6 to 8 with the least-privilege example from section 3 and the name
   `my-app-github-deploy`. That JSON grants the same statements as `data.aws_iam_policy_document.deploy`.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowAppBucketOnly",
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetObject", "s3:PutObject"],
      "Resource": [
        "arn:aws:s3:::my-bucket-example",
        "arn:aws:s3:::my-bucket-example/*"
      ]
    },
    {
      "Sid": "DenyIamChanges",
      "Effect": "Deny",
      "Action": "iam:*",
      "Resource": "*"
    }
  ]
}
```

Create the role:

10. In the navigation pane, choose **Roles**, and then choose **Create role**.
11. Choose the **Custom trust policy** role type. In the **Custom trust policy** section, paste
    the trust policy below. Keep the `sub` value in the format your repository emits.
12. Resolve any validation findings, and then choose **Next**.
13. Select `my-app-github-deploy`. Open the **Permissions boundary** section, choose **Use a
    permissions boundary to control the maximum role permissions**, and select
    `my-app-deploy-boundary`. Choose **Next**.
14. For **Role name**, enter `my-app-github-deploy`. Choose **Create role**.
15. Run the workflow from section 7. The `aws sts get-caller-identity` step prints an
    `assumed-role/my-app-github-deploy` ARN when the trust policy matches.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "GitHubOidcMainBranch",
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:example-org@123456/my-app@456789:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

The **Web identity** trusted entity type is an alternative. It asks for **Identity provider**,
**Audience**, **GitHub organization**, **GitHub repository**, and **GitHub branch**, and the
last two default to a wildcard when left empty. Always fill them, and check the generated `sub`
condition against the format your repository emits. The console keeps the default maximum
session duration of 1 hour, which matches `max_session_duration = 3600`.

## 10. CLI checks (PowerShell)

The AWS CLI v2 commands I run most when debugging IAM. On Windows PowerShell, inline JSON is a
quoting nightmare, so keep policies in files and pass them with `file://`. Use the backtick for
line continuation.

```powershell
# Who am I? Run this first, every time.
aws sts get-caller-identity --region ap-east-1

# Validate a policy file against IAM grammar and best practices (no additional charge).
aws accessanalyzer validate-policy `
  --policy-type IDENTITY_POLICY `
  --policy-document file://policy.json `
  --region ap-east-1

# Would this role be allowed to do these actions on this object?
aws iam simulate-principal-policy `
  --policy-source-arn arn:aws:iam::123456789012:role/my-app-github-deploy `
  --action-names s3:PutObject s3:DeleteObject `
  --resource-arns arn:aws:s3:::my-bucket-example/deploy/app.zip `
  --query "EvaluationResults[].[EvalActionName,EvalDecision]" `
  --output table
```

`simulate-principal-policy` evaluates the principal's identity-based policies, SCPs, and the inputs
you provide. AWS notes that simulator results can differ from your live environment, so treat it
as a quick sanity check, not a replacement for testing the real call
([simulate-principal-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/iam/simulate-principal-policy.html)).
Validation via `validate-policy` accepts `IDENTITY_POLICY`, `RESOURCE_POLICY`,
`SERVICE_CONTROL_POLICY`, and `RESOURCE_CONTROL_POLICY`
([validate-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/accessanalyzer/validate-policy.html)).

### Console steps {#console-validate-and-simulate-policy}

IAM is global, so the Region selector does not apply.

Check who you are:

1. Choose your user name on the navigation bar in the upper right. It typically looks like
   `username@account_ID_number_or_alias`, which shows the identity and the account.

Validate a policy:

2. Open the IAM console at https://console.aws.amazon.com/iam/. Choose **Policies**, and then
   choose **Create policy**. For an existing customer managed policy, choose its name, and then
   choose **Edit**.
3. In the policy editor, choose the **JSON** tab and paste the content of `policy.json`.
4. In the policy validation pane below the policy, review the **Security**, **Errors**,
   **Warnings**, and **Suggestions** tabs. Each tab name shows the number of findings. Choose
   **Learn more** next to a finding for the cause and the fix.
5. Leave without choosing **Create policy** if you only wanted the check. The console shows
   these findings for managed policies and for user or role inline policies, but not for inline
   group policies.

Simulate a principal:

6. In the navigation pane, choose **Policy simulator**. The standalone simulator at
   https://policysim.aws.amazon.com/ is no longer maintained.
7. In Principal mode, select the role `my-app-github-deploy`. The side panel lists its attached
   policies and its permissions boundary.
8. Add the actions `s3:PutObject` and `s3:DeleteObject`, and enter the resource ARN
   `arn:aws:s3:::my-bucket-example/deploy/app.zip`.
9. Run the simulation (not verified against the current console). Each result row shows allowed,
   implicitly denied, or explicitly denied, with a short explanation. Expect `s3:PutObject`
   allowed and `s3:DeleteObject` implicitly denied.

Exclude the boundary in the side panel and run again to see whether the boundary causes a deny.
Use Custom mode to test a draft policy before you attach it. Custom policies are not saved.

## 11. Common pitfalls

- **`"Action": "*"` with `"Resource": "*"`.** That is administrator access. Start from an
  AWS managed policy if you must, then narrow it with last accessed information and policy
  generation.
- **Long-lived access keys in code, CI variables, or laptops.** A string like
  `AKIAIOSFODNN7EXAMPLE` in a repository is an incident. Use roles, OIDC, or IAM Identity Center.
- **Unused users, keys, and roles piling up.** Review last accessed information or run an unused
  access analyzer, then delete.
- **`"Principal": {"AWS": "*"}` in a resource-based policy** without a narrowing condition
  (`aws:PrincipalOrgID`, `aws:SourceVpce`, ...) makes the resource public. External access findings
  will flag it.
- **GitHub OIDC trust without a `sub` condition.** Every repository on GitHub could assume the role.
- **A `sub` value in the wrong GitHub format.** New, renamed, transferred, or opted-in repositories
  emit the immutable `OWNER@OWNER-ID/REPO@REPO-ID` subject, so a legacy-format trust policy denies
  them. Check which format the repository uses before you write the condition.
- **Broad `iam:PassRole`.** Passing a role to a service (EC2, Lambda, ECS) lets that service act with
  the role's permissions. Restrict `iam:PassRole` to specific role ARNs and, where possible, the
  `iam:PassedToService` condition key ([PassRole](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)).
- **Forgetting that ap-east-1 is opt-in.** STS, Identity Center, and cross-account calls into Hong
  Kong fail until the Region is enabled in each account involved. Global-endpoint session tokens are
  not valid there unless you switch to v2 tokens.
- **Region guardrails that break IAM.** `aws:RequestedRegion` for IAM calls is always `us-east-1`;
  exempt global services with `NotAction`.
- **Hitting policy size limits.** Managed policies are limited to 6,144 characters, inline policies
  to 2,048 (users), 5,120 (groups), or 10,240 (roles) in aggregate, and role trust policies to
  2,048 by default (up to 8,192 via quota increase). A role can have 20 managed policies attached by
  default ([quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html)).
  Hitting these limits usually means the role is doing too much.
- **`Bool` with `aws:MultiFactorAuthPresent`.** Long-term keys do not include the key at all; use
  `BoolIfExists`.

## 12. Checklist

- [ ] Root user: MFA (passkey or security key) registered with a backup device, no access keys.
- [ ] Multi-account: centralized root access enabled, member root credentials removed.
- [ ] Humans sign in through IAM Identity Center or an external IdP; no IAM users for people.
- [ ] Every workload has its own role (instance profile, Lambda execution role, ECS task role,
      EKS Pod Identity); IMDSv2 required on EC2.
- [ ] CI uses OIDC federation with `aud` and `sub` conditions; no stored access keys.
- [ ] Policies are scoped to specific actions and ARNs; no `NotAction` with `Allow`.
- [ ] Cross-account and third-party trust uses `aws:PrincipalOrgID`, `sts:ExternalId`,
      `aws:SourceArn`, or `aws:SourceAccount` as appropriate.
- [ ] SCPs and RCPs define the organization's guardrails and data perimeter.
- [ ] Permissions boundaries are applied where teams can create their own roles.
- [ ] External access analyzers exist in every Region you use (ap-east-1 and ap-southeast-1).
- [ ] Unused access is reviewed regularly (last accessed information or unused access analyzer).
- [ ] Policies are validated in CI with `aws accessanalyzer validate-policy`.
- [ ] SDKs and tools use Regional STS endpoints; ap-east-1 is enabled wherever it is used.

## References

- [What is IAM?](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction.html)
- [Security best practices in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)
- [AWS account root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html)
- [Enable MFA for the root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/enable-mfa-for-root.html)
- [AWS Multi-factor authentication in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_mfa.html)
- [Enable centralized root access for member accounts](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-enable-root-access.html)
- [Create a role using custom trust policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-custom.html)
- [Create a role to give permissions to an IAM user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-user.html)
- [Switch from a user to an IAM role (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_switch-role-console.html)
- [Adding and removing IAM identity permissions](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_manage-attach-detach.html)
- [Create IAM policies (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_create-console.html)
- [Create an OpenID Connect (OIDC) identity provider in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)
- [Create a role for OpenID Connect federation (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html)
- [Validate policies with IAM Access Analyzer](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-validation.html)
- [IAM policy testing with the IAM policy simulator](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_testing-policies.html)
- [How to simulate policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/policies_policy-simulator-how-to.html)
- [AssumeRoot API reference](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRoot.html)
- [IAM JSON policy elements reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements.html)
- [IAM JSON policy elements: Version](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_version.html)
- [IAM JSON policy elements: NotAction](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_notaction.html)
- [AWS global condition context keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)
- [Define permissions based on attributes with ABAC](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction_attribute-based-access-control.html)
- [Policies and permissions in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html)
- [Permissions boundaries for IAM entities](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html)
- [Service control policies (SCPs)](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html)
- [Resource control policies (RCPs)](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html)
- [Controlling ownership of objects and disabling ACLs for your bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html)
- [Policy evaluation logic: explicit and implicit denies](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html)
- [Cross-account policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html)
- [Methods to assume a role](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use.html)
- [IAM and AWS STS quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html)
- [The confused deputy problem](https://docs.aws.amazon.com/IAM/latest/UserGuide/confused-deputy.html)
- [Access to AWS accounts owned by third parties](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html)
- [Grant a user permissions to pass a role to an AWS service](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)
- [AWS STS Regions and endpoints](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html)
- [Manage AWS STS in an AWS Region](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_enable-regions.html)
- [Enable or disable AWS Regions in your account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [AWS STS Regionalized endpoints (SDKs and Tools Reference)](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)
- [IAM Identity Center Region availability](https://docs.aws.amazon.com/singlesignon/latest/userguide/regions.html)
- [Configure the Instance Metadata Service options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html)
- [Modify instance metadata options for existing instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)
- [Lambda execution role](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html)
- [Amazon ECS task IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html)
- [Amazon ECS task execution IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)
- [Grant Kubernetes workloads access to AWS using service accounts (EKS)](https://docs.aws.amazon.com/eks/latest/userguide/service-accounts.html)
- [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- [What is IAM Roles Anywhere?](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)
- [Obtain the thumbprint for an OIDC identity provider](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc_verify-thumbprint.html)
- [Using IAM Access Analyzer](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html)
- [IAM Access Analyzer custom policy checks](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-custom-policy-checks.html)
- [IAM Access Analyzer policy generation](https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-generation.html)
- [Refine permissions using last accessed information](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_last-accessed.html)
- [IAM Access Analyzer pricing](https://aws.amazon.com/iam/access-analyzer/pricing/)
- [IAM FAQs](https://aws.amazon.com/iam/faqs/)
- [AWS CLI: accessanalyzer validate-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/accessanalyzer/validate-policy.html)
- [AWS CLI: iam simulate-principal-policy](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/iam/simulate-principal-policy.html)
- [AWS CLI: iam set-security-token-service-preferences](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/iam/set-security-token-service-preferences.html)
- [AWS News Blog: Centrally managing root access (Nov 2024)](https://aws.amazon.com/blogs/aws/centrally-managing-root-access-for-customers-using-aws-organizations/)
- [AWS Security Blog: MFA requirements expand (Nov 2024)](https://aws.amazon.com/blogs/security/secure-by-design-aws-enhances-centralized-security-controls-as-mfa-requirements-expand/)
- [AWS What's New: Resource control policies (Nov 2024)](https://aws.amazon.com/about-aws/whats-new/2024/11/resource-control-policies-restrict-access-aws-resources/)
- [AWS News Blog: IAM Access Analyzer internal access findings (Jun 2025)](https://aws.amazon.com/blogs/aws/verify-internal-access-to-critical-aws-resources-with-new-iam-access-analyzer-capabilities/)
- [GitHub Docs: Configuring OpenID Connect in Amazon Web Services](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [GitHub Docs: OpenID Connect reference (immutable subject claims)](https://docs.github.com/en/actions/reference/security/oidc)
- [aws-actions/configure-aws-credentials](https://github.com/aws-actions/configure-aws-credentials)
- [Terraform Registry: AWS provider](https://registry.terraform.io/providers/hashicorp/aws/latest)
