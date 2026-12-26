---
sidebar_position: 2
description: Set up the AWS CLI and SDKs on Windows, macOS or Linux with config files, profiles, IAM Identity Center, assume-role and local emulators.
author: ShigureDD
tags:
  - AWS
  - Security
  - Identity
  - CLI
keywords:
  - AWS CLI
  - aws configure
  - ~/.aws/config
  - ~/.aws/credentials
  - AWS profile
  - IAM Identity Center
  - aws sso login
  - aws login
  - assume role
  - credential_process
  - endpoint_url
  - LocalStack
  - moto
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# AWS CLI Config: Connect to AWS from Your Machine

Before the AWS CLI or an AWS SDK can call a service from your laptop, it needs three answers:
**who you are** (credentials), **where to send the request** (Region and endpoint), and
**how to behave** (output format, retries, and so on). All three live in two small text files
under your home folder, plus a few environment variables. This page shows how to set them up
on Windows first, with macOS and Linux paths alongside, and how to keep long-lived secrets off
your disk.

:::note[Not the AWS Config service]
This page is about configuring the **AWS CLI and SDKs** on a developer machine. It is not about
AWS Config, the service that records and evaluates resource configuration for compliance. For
that, see the [AWS Config Developer Guide](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html).
:::

Regions used on this page: **ap-east-1** (Asia Pacific, Hong Kong) as the default and
**ap-southeast-1** (Asia Pacific, Singapore) as the second Region. The example account is
`111122223333`. For IAM basics (principals, policies, roles, temporary credentials), read
[AWS IAM: Identities, Policies, and Least Privilege](/docs/cloud/aws/security-identity/iam) first;
this page does not repeat them.

:::tip[How this page was tested]
Every command with output below was run on Windows 11 on 2026-12-24 with **aws-cli 2.39.0**
against a local [moto](https://docs.getmoto.org/en/latest/docs/server_mode.html) server
(moto 5.2.7) using isolated lab config files and dummy keys. Items that need a real AWS
account (IAM Identity Center sign-in, `aws login`, MFA prompts, a disabled opt-in Region) are
described from the AWS documentation linked in each section.
:::

## 1. Install and Check the AWS CLI

Install AWS CLI version 2 using the official installers from
[Installing or updating to the latest version of the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html).

```powershell
# Windows (64-bit MSI installer)
msiexec.exe /i https://awscli.amazonaws.com/AWSCLIV2.msi
```

```bash
# macOS (pkg installer)
curl "https://awscli.amazonaws.com/AWSCLIV2.pkg" -o "AWSCLIV2.pkg"
sudo installer -pkg AWSCLIV2.pkg -target /

# Linux x86_64
curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
unzip awscliv2.zip
sudo ./aws/install
```

Open a new terminal and check the version:

```powershell
aws --version
```

```text
aws-cli/2.39.0 Python/3.14.8 Windows/11 exe/AMD64
```

:::warning
Some features on this page need a recent CLI. `aws login` needs **2.32.0 or later**
([AWS CLI User Guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)).
If `aws --version` starts with `aws-cli/1.`, you are on version 1, which behaves differently
for Regions and STS endpoints. Uninstall it and install version 2.
:::

## 2. The Two Files: config and credentials

### 2.1 Where They Live

| OS | Config file | Credentials file |
| --- | --- | --- |
| Windows | `%USERPROFILE%\.aws\config` (for example `C:\Users\you\.aws\config`) | `%USERPROFILE%\.aws\credentials` |
| macOS / Linux | `~/.aws/config` | `~/.aws/credentials` |

You can point the CLI and SDKs at other files with `AWS_CONFIG_FILE` and
`AWS_SHARED_CREDENTIALS_FILE` ([file location](https://docs.aws.amazon.com/sdkref/latest/guide/file-location.html)).
The CLI also keeps caches next to them: `sso\cache` for IAM Identity Center tokens,
`cli\cache` for assume-role credentials, and `login\cache` for `aws login` sessions.

### 2.2 What Goes Where

- **config**: everything except secrets. Region, output format, SSO settings, role settings,
  endpoints, retry settings. Safe to share with your team if it holds no keys.
- **credentials**: only secrets, that is `aws_access_key_id`, `aws_secret_access_key` and
  `aws_session_token`. If you use IAM Identity Center or `aws login`, this file can stay empty
  or not exist at all.

Both files use the same INI-like format
([config file format](https://docs.aws.amazon.com/sdkref/latest/guide/file-format.html)), but the
section headers differ:

| Section type | In `config` | In `credentials` |
| --- | --- | --- |
| Default profile | `[default]` | `[default]` |
| Named profile | `[profile dev-sg]` | `[dev-sg]` (no `profile` prefix) |
| IAM Identity Center session | `[sso-session my-sso]` | not allowed |
| Service endpoint group | `[services local-emulators]` | not allowed |

If a setting appears for the same profile in both files, the credentials file wins.

### 2.3 An Annotated Example

This `config` covers the common cases: an IAM Identity Center default profile in Hong Kong, a
second profile in Singapore, a role you assume from it, and a local emulator profile.

```toml
# Windows: %USERPROFILE%\.aws\config    macOS/Linux: ~/.aws/config

# One IAM Identity Center sign-in, shared by every SSO profile below.
# sso_region is where your Identity Center instance lives, not where you work.
[sso-session my-sso]
sso_start_url = https://my-sso-portal.awsapps.com/start
sso_region = ap-southeast-1
sso_registration_scopes = sso:account:access

# Default profile: Identity Center, account 111122223333, Hong Kong.
[default]
sso_session = my-sso
sso_account_id = 111122223333
sso_role_name = DeveloperAccess
region = ap-east-1
output = json

# Same account and sign-in, but Singapore.
[profile dev-sg]
sso_session = my-sso
sso_account_id = 111122223333
sso_role_name = DeveloperAccess
region = ap-southeast-1

# Assume a narrower role, using dev-sg as the source credentials.
[profile app-deploy]
role_arn = arn:aws:iam::111122223333:role/my-app-deploy
source_profile = dev-sg
role_session_name = shiguredd-laptop
duration_seconds = 3600
region = ap-southeast-1

# Local emulator: every call goes to 127.0.0.1. Dummy keys are in the credentials file.
[profile local]
region = ap-east-1
endpoint_url = http://127.0.0.1:5000

# Only the listed services go local; everything else uses the real AWS endpoints.
[profile local-services]
region = ap-east-1
services = local-emulators

[services local-emulators]
s3 =
  endpoint_url = http://127.0.0.1:5000
dynamodb =
  endpoint_url = http://127.0.0.1:5000
```

And the matching `credentials` file holds only the dummy keys for the local profiles:

```toml
# Windows: %USERPROFILE%\.aws\credentials    macOS/Linux: ~/.aws/credentials
# No "profile " prefix in this file.
[local]
aws_access_key_id = test
aws_secret_access_key = test

[local-services]
aws_access_key_id = test
aws_secret_access_key = test
```

You rarely need to type these files by hand. `aws configure`, `aws configure sso`,
`aws login` and `aws configure set` all write them for you:

```powershell
aws configure set region ap-east-1 --profile local
aws configure set endpoint_url http://127.0.0.1:5000 --profile local
```

:::warning[PowerShell 5.1 encodings break the files]
In Windows PowerShell 5.1, `Set-Content -Encoding utf8` writes a UTF-8 byte order mark (BOM),
and `Out-File` or the `>` redirect write UTF-16. I tested both with aws-cli 2.39.0 and both
fail on every command:

```text
aws: [ERROR]: Unable to parse config file: C:\Users\you\.aws\config
```

Use `aws configure set`, an editor that saves UTF-8 without BOM, or write the file like this:

```powershell
$text = "[profile local]`nregion = ap-east-1`nendpoint_url = http://127.0.0.1:5000`n"
[IO.File]::WriteAllText("$env:USERPROFILE\.aws\config", $text, [Text.UTF8Encoding]::new($false))
```

PowerShell 7 writes UTF-8 without BOM by default.
:::

## 3. Precedence and Environment Variables

The CLI looks for **credentials** in this order and stops at the first match
([Configuring settings for the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-configure.html)):

1. Command line options (`--profile`, `--region`, `--endpoint-url`)
2. Environment variables (`AWS_ACCESS_KEY_ID` and friends)
3. Assume role settings in the profile
4. Assume role with web identity
5. IAM Identity Center settings in the config file
6. The credentials file
7. A custom process (`credential_process`)
8. The config file
9. Container credentials (Amazon ECS and similar)
10. Amazon EC2 instance profile (instance metadata)

The SDKs follow the same idea through the
[standardized credential providers](https://docs.aws.amazon.com/sdkref/latest/guide/standardized-credentials.html).
For non-secret settings such as Region the order is simpler: command line, then environment
variable, then the profile in the config file.

One surprise worth seeing for yourself: access key environment variables beat `AWS_PROFILE`.
With `AWS_PROFILE=local` **and** `AWS_ACCESS_KEY_ID` set, the CLI signs with the environment keys:

```text
NAME       : VALUE                    : TYPE             : LOCATION
profile    : local                    : env              : ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE']
access_key : ****************MPLE     : env              :
secret_key : ****************EKEY     : env              :
region     : ap-east-1                : config-file      : C:\Users\you\.aws\config
```

The `--profile` option is explicit, so the CLI skips the environment key check:

```text
NAME       : VALUE                    : TYPE             : LOCATION
profile    : local                    : manual           : --profile
access_key : ****************test     : shared-credentials-file :
secret_key : ****************test     : shared-credentials-file :
region     : ap-east-1                : config-file      : C:\Users\you\.aws\config
```

The environment variables you will actually use
([CLI environment variables](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-envvars.html),
[settings reference](https://docs.aws.amazon.com/sdkref/latest/guide/settings-reference.html)):

| Variable | What it does |
| --- | --- |
| `AWS_PROFILE` | Profile to use instead of `[default]`. `--profile` overrides it. |
| `AWS_REGION` | Region for requests. In CLI v2 it beats `AWS_DEFAULT_REGION` and the profile `region`. |
| `AWS_DEFAULT_REGION` | Older name for the Region. Boto3 reads this one, so set both if you rely on environment variables. |
| `AWS_CONFIG_FILE` | Path of the config file. |
| `AWS_SHARED_CREDENTIALS_FILE` | Path of the credentials file. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | Credentials. Override any profile selected by `AWS_PROFILE`. |
| `AWS_ENDPOINT_URL` | One endpoint for every service (handy for emulators). |
| `AWS_ENDPOINT_URL_<SERVICE>` | Endpoint for one service, for example `AWS_ENDPOINT_URL_S3` or `AWS_ENDPOINT_URL_DYNAMODB`. Beats `AWS_ENDPOINT_URL`. |
| `AWS_IGNORE_CONFIGURED_ENDPOINT_URLS` | `true` ignores every configured custom endpoint. |
| `AWS_CA_BUNDLE` | Certificate bundle for HTTPS validation (corporate TLS inspection). |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | Proxy settings ([proxy guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-proxy.html)). |
| `AWS_EC2_METADATA_DISABLED` | `true` stops lookups to the instance metadata service. |
| `AWS_LOGIN_CACHE_DIRECTORY` | Where `aws login` caches its session. |

:::note[What about AWS_SDK_LOAD_CONFIG?]
You may still see `AWS_SDK_LOAD_CONFIG=1` in old READMEs. Some legacy SDKs, such as the AWS SDK
for Go v1, did not read the shared config file unless you turned it on (the
[STS Regional endpoints support table](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)
still notes this for Go v1). AWS CLI v2 and the current SDKs used on this page read both files
without it.
:::

## 4. Choose an Authentication Method

Prefer short-lived credentials that refresh themselves. The list below is in order of
preference for a developer machine.

```mermaid
flowchart TD
  A["Need AWS access from your machine"] --> B{"Calling a local emulator only?"}
  B -->|Yes| L["local profile with dummy keys and endpoint_url"]
  B -->|No| C{"Does your organization use IAM Identity Center?"}
  C -->|Yes| S["aws configure sso, then aws sso login"]
  C -->|No| D{"Can you sign in to the AWS console?"}
  D -->|Yes| G["aws login, CLI 2.32.0 or later"]
  D -->|No| E{"Do credentials come from a vault or another tool?"}
  E -->|Yes| P["credential_process"]
  E -->|No| K["IAM user access keys, last resort"]
  S --> R["Need another role or account? Add an assume-role profile"]
  G --> R
  P --> R
  K --> R
```

### 4.1 IAM Identity Center (Recommended)

If your company uses IAM Identity Center (formerly AWS SSO), you never store a key. Run the
wizard once; it writes an `sso-session` section and a profile to the config file
([CLI guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)):

```powershell
aws configure sso
# SSO session name: my-sso
# SSO start URL: https://my-sso-portal.awsapps.com/start
# SSO region: ap-southeast-1
# SSO registration scopes: sso:account:access
# (browser opens, you approve, then pick the account and role)
# Default client Region: ap-east-1
# Profile name: default
```

Then sign in whenever the session expires:

```powershell
aws sso login --profile dev-sg
# or sign in once for every profile that shares the session
aws sso login --sso-session my-sso
```

Useful details:

- `--no-browser` prints a URL and code instead of opening a browser, and `--use-device-code`
  uses the device code flow. Both work on `aws configure sso` and `aws sso login`.
- The `[sso-session]` form supports **automatic token refresh**. The older form that puts
  `sso_start_url` directly in a profile is the legacy, non-refreshable configuration.
- `sso_registration_scopes = sso:account:access` is the scope needed to list accounts and roles
  ([SSO credential provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sso-credentials.html)).
- The token is cached in `.aws\sso\cache`. How long it lasts is set by your Identity Center
  administrator ([session duration](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtosessionduration.html)).
- `aws sso logout` removes all cached Identity Center tokens and the temporary credentials
  retrieved with them, across all profiles.

#### Console steps {#console-identity-center-setup}

An administrator sets up IAM Identity Center once in the console. The `aws configure sso` wizard
only reads that setup. These steps create an instance in `ap-southeast-1` (the `sso_region`
above), a user, the `DeveloperAccess` permission set and an assignment to account `111122223333`.

1. Sign in to the AWS Management Console as an administrator. In the Region selector, choose
   **Asia Pacific (Singapore)**. An instance lives in one Region, and moving it later means
   deleting it and creating it again.
2. Open the IAM Identity Center console at https://console.aws.amazon.com/singlesignon/. Under
   **Enable IAM Identity Center**, choose **Enable**. If the console shows **Instance
   configuration** options, choose **Single-Region instance**, and then choose **Enable**.
3. If the account is not in AWS Organizations yet, the **Enable IAM Identity Center with AWS
   Organizations** page appears. Choose **Enable**. This creates an organization with this
   account as the management account, and permission sets need that organization instance. AWS
   warns that a free tier account is upgraded to a paid plan when it creates an organization.
4. In the navigation pane, choose **Users**, and then choose **Add user**. Enter the
   **Username**, keep **Send an email to this user with password setup instructions**, and fill
   in **Email address**, **Confirm email address**, **First name**, **Last name** and **Display
   name**. Choose **Next**, optionally select groups, choose **Next** again, and then choose
   **Add user**. The invitation expires after 7 days.
5. Under **Multi-account permissions**, choose **Permission sets**, and then choose **Create
   permission set**. On the **Select permission set type** page, choose **Predefined permission
   set**. Pick a policy from the **Job function policies** or **Common permission policies**
   list that fits the work, and then choose **Next**.
6. On the **Specify permission set details** page, set **Permission set name** to
   `DeveloperAccess`. This is the role name the user picks in `aws configure sso`, and it becomes
   `sso_role_name`. Adjust **Session duration** if needed, choose **Next**, and then choose
   **Create**.
7. Under **Multi-account permissions**, choose **AWS accounts**. Select the checkbox next to
   account `111122223333`, and then choose **Assign users or groups**.
8. On the **Users** tab, select the user, and then choose **Next**. Select `DeveloperAccess` and
   choose **Next**. Review the page, and then choose **Submit**. The assignment takes a few
   minutes.
9. In the navigation pane, choose **Dashboard**. Under **Settings summary**, copy the AWS access
   portal URL. The default looks like `https://d-xxxxxxxxxx.awsapps.com/start`, and
   `https://my-sso-portal.awsapps.com/start` is a customized one. This is the SSO start URL the
   wizard asks for. **Customize** works only once and cannot be undone.

To check, open the portal URL as the new user, set the password, and confirm that account
`111122223333` shows the `DeveloperAccess` role.

### 4.2 aws login with Console Credentials

`aws login` exists in aws-cli 2.39.0 (`aws login help` describes it as "Login for local
development using AWS Management Console credentials"). It opens a browser, you sign in to the
console as usual (IAM user, federated role, or root), and the CLI gets short-term credentials
plus a refresh token ([CLI guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html),
[login credential provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-login-credentials.html)):

```powershell
aws login                       # updates the default profile
aws login --profile console     # or a named profile
aws login --remote              # no local browser: paste an authorization code instead
aws logout --profile console    # clear the cached session (aws logout --all for every profile)
```

According to the AWS documentation:

- It needs CLI **2.32.0 or later**, and the IAM identity needs the
  `SignInLocalDevelopmentAccess` managed policy (root needs nothing extra).
- The profile gets a `login_session` setting holding the console identity, for example
  `login_session = arn:aws:iam::111122223333:user/username`.
- Short-term credentials last 15 minutes and are refreshed automatically; the whole session lasts
  up to the principal's session duration, at most 12 hours.
- The cache is `~/.aws/login/cache` (Windows `%USERPROFILE%\.aws\login\cache`), overridable with
  `AWS_LOGIN_CACHE_DIRECTORY`.
- SDK support varies. The support table lists, for example, the CLI v2, JavaScript v3, .NET 4.x
  and Boto3 (with CRT) as supported. For a tool that cannot read `login_session`, AWS suggests a
  `credential_process` profile that calls `aws configure export-credentials` (see 4.4).

Prefer IAM Identity Center when your organization has it. `aws login` is a good fit for personal
or small accounts without Identity Center, and it is far better than access keys.

#### Console steps {#console-aws-login-policy}

These steps attach `SignInLocalDevelopmentAccess` to the IAM identity that runs `aws login`. The
root user does not need it. IAM is global, so the Region selector does not apply.

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Policies**. Type `SignInLocalDevelopmentAccess` in the search
   box, and select the radio button next to the policy.
3. Choose **Actions**, and then choose **Attach**.
4. Select the IAM user, group or role that signs in to the console, and then choose **Attach
   policy**.

To check, open that user, group or role in IAM and confirm that `SignInLocalDevelopmentAccess`
is in its list of attached policies. Then run `aws login` again.

### 4.3 Assume-Role Profiles

A role profile says "take the credentials from another profile and call `sts:AssumeRole`"
([CLI guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-role.html),
[assume role provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-assume-role-credentials.html)):

```toml
[profile app-deploy]
role_arn = arn:aws:iam::111122223333:role/my-app-deploy
source_profile = dev-sg
role_session_name = shiguredd-laptop
duration_seconds = 3600
mfa_serial = arn:aws:iam::111122223333:mfa/shiguredd-phone
region = ap-southeast-1
```

| Setting | Meaning |
| --- | --- |
| `role_arn` | Role to assume. |
| `source_profile` | Profile that supplies the starting credentials (SSO, `aws login`, keys, another role). |
| `credential_source` | Use instead of `source_profile` on AWS compute: `Environment`, `Ec2InstanceMetadata` or `EcsContainer`. Not both. |
| `role_session_name` | Shows up in CloudTrail and in the assumed-role ARN. Use something that identifies you. |
| `duration_seconds` | Session length. Default 3600, minimum 900, maximum is the role's maximum session duration. |
| `mfa_serial` | MFA device ARN. When set, the CLI prompts for an MFA code when it assumes the role; the role's trust policy decides whether MFA is required. |
| `external_id` | For third-party roles that require an external ID. |

I ran a role profile like this against moto (with `source_profile = local` and
`endpoint_url = http://127.0.0.1:5000`). The CLI called AssumeRole and signed with the role:

```text
"Arn": "arn:aws:sts::111122223333:assumed-role/my-app-deploy/shiguredd-laptop"
```

The temporary role credentials were cached under `.aws\cli\cache`, and the next call logged
`Credentials for role retrieved from cache.` in `--debug` output. I did not test the MFA prompt.

#### Console steps {#console-create-assume-role}

These steps create `my-app-deploy` with a trust policy that requires MFA, let the source identity
assume it, and set up the `shiguredd-phone` device for `mfa_serial`. IAM is global, so the Region
selector does not apply.

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Roles**, and then choose **Create role**.
3. Choose the **AWS account** role type, and then choose **This account**. For a source identity
   in another account, choose **Another AWS account** and enter its **Account ID**.
4. Select **Require MFA**. This adds a condition to the trust policy that checks for an MFA
   sign-in. Leave **Require external ID** clear unless a third party assumes the role.
5. Choose **Next**. Select the permissions policies that the deployment needs, and then choose
   **Next**.
6. For **Role name**, enter `my-app-deploy`. Optionally add a **Description**. Review the trust
   policy and permissions, and then choose **Create role**.
7. Give the source identity permission to call `sts:AssumeRole` on the role. For an IAM user or
   group, attach a policy like the one below. For the `dev-sg` profile from IAM Identity Center,
   add the same statement to the `DeveloperAccess` permission set instead.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:aws:iam::111122223333:role/my-app-deploy"
    }
  ]
}
```

The console trust policy for **This account** trusts the whole account and relies on the identity
policy from step 7. To trust only one principal, edit the role's trust policy after you create it.

**Assign the MFA device for `mfa_serial`**

An IAM MFA device belongs to an IAM user. AWS recommends passkeys or security keys for console
sign-in, but the CLI prompt asks for a one-time code, so this example uses an authenticator app.

1. In the IAM console navigation pane, choose **Users**, and then choose the IAM user name.
2. Choose the **Security credentials** tab. Under **Multi-factor authentication (MFA)**, choose
   **Assign MFA device**.
3. For **Device name**, enter `shiguredd-phone`. Choose **Authenticator app**, and then choose
   **Next**.
4. Choose **Show QR code** and scan it with the app. If the app cannot scan, choose **Show secret
   key** and type it in.
5. Type two consecutive codes into **MFA code 1** and **MFA code 2**, and then choose **Add MFA**.
6. Under **Multi-factor authentication (MFA)**, copy the device ARN
   `arn:aws:iam::111122223333:mfa/shiguredd-phone` into `mfa_serial`.

To check, run `aws sts get-caller-identity --profile app-deploy`. The CLI asks for an MFA code and
returns the `assumed-role/my-app-deploy` ARN. If the source is the `dev-sg` Identity Center
profile, it has no IAM MFA device of its own. MFA for those users is set in IAM Identity Center,
and I did not verify how a **Require MFA** trust policy treats that session.

### 4.4 credential_process

`credential_process` runs any command that prints credentials as JSON. It is how secret managers
and helper tools plug in ([CLI guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sourcing-external.html),
[process provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-process-credentials.html)).
The command must print this shape on standard output:

```json
{
  "Version": 1,
  "AccessKeyId": "AKIAIOSFODNN7EXAMPLE",
  "SecretAccessKey": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  "SessionToken": "optional-session-token",
  "Expiration": "2026-12-24T12:00:00Z"
}
```

A useful built-in trick: reuse a profile that some SDK cannot read (for example an `aws login`
profile) by letting the CLI export it:

```toml
[profile local-process]
region = ap-east-1
endpoint_url = http://127.0.0.1:5000
credential_process = aws configure export-credentials --profile local
```

Both this profile and one that pointed at a small `.cmd` script printing the JSON above returned
`arn:aws:sts::111122223333:user/moto` against moto, and `aws configure list` showed the source:

```text
access_key : ****************test     : custom-process   :
secret_key : ****************test     : custom-process   :
```

Community tools such as [aws-vault](https://github.com/99designs/aws-vault) (keeps keys in the OS
keychain) and [Granted](https://github.com/fwdcloudsec/granted) (fast profile switching) build on
the same mechanisms. Treat the command line as code: anyone who can edit your config file can
make the CLI run any program.

### 4.5 IAM User Access Keys (Last Resort)

Long-lived access keys never expire on their own, so a leaked key works until someone notices.
AWS recommends temporary credentials instead
([Manage access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html)).
If you really must use one (a personal sandbox account with no Identity Center, for example):

```powershell
aws configure --profile sandbox
# AWS Access Key ID [None]: AKIAIOSFODNN7EXAMPLE
# AWS Secret Access Key [None]: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY
# Default region name [None]: ap-east-1
# Default output format [None]: json
```

Then keep the blast radius small:

- Attach only the permissions you need, and require MFA for sensitive actions by assuming a role
  with `mfa_serial` (4.3) instead of using the key directly.
- Rotate: create a second key, switch your profile to it, check that it works with
  `aws sts get-caller-identity`, set the old key to inactive, then delete it. An IAM user can have
  at most two keys, which is what makes this rotation possible.
- Never commit the credentials file, never put keys in `.env` files that are tracked by Git, and
  never `setx` them as permanent environment variables.

#### Console steps {#console-create-access-key}

These steps create a key for the `sandbox` profile and later retire the old one. IAM is global,
so the Region selector does not apply. Do not create access keys for the root user.

1. Open the IAM console at https://console.aws.amazon.com/iam/.
2. In the navigation pane, choose **Users**. Choose the user name, and then choose the
   **Security credentials** tab.
3. In the **Access keys** section, choose **Create access key**.
4. On the **Access key best practices & alternatives** page, choose **Other**, and then choose
   **Next**.
5. Optionally enter a description tag value, and then choose **Create access key**.
6. On the **Retrieve access keys** page, choose **Show** or **Download .csv file**. This is the
   only time the secret access key is shown. Enter the values in
   `aws configure --profile sandbox`, and then choose **Done**.
7. To rotate, create the second key the same way and switch the profile to it. Check the old
   key's **Last used** value, and then choose **Actions** and **Deactivate**. Later, choose
   **Actions** and **Delete**. The dialog deactivates the key first and then asks you to
   confirm the deletion.

To check, run `aws sts get-caller-identity --profile sandbox`. It returns the IAM user ARN.

## 5. ap-east-1 Is an Opt-in Region

Asia Pacific (Hong Kong) `ap-east-1` launched after March 20, 2019, so it is an **opt-in Region**:
it is disabled in a new account, and your IAM data and credentials are not available there until
you enable it ([Enable or disable AWS Regions](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)).
`ap-southeast-1` (Singapore) is enabled by default.

Enable it once per account in the console (Account page, AWS Regions) or with the CLI, using a
profile that has `account:EnableRegion` permission in a default Region:

```powershell
aws account enable-region --region-name ap-east-1 --profile dev-sg
aws account get-region-opt-status --region-name ap-east-1 --profile dev-sg
```

AWS notes that enabling takes a few minutes for most accounts and sometimes several hours; you
cannot use the Region until the status is `ENABLED`.

### Console steps {#console-enable-opt-in-region}

These steps enable `ap-east-1` for a standalone account.

1. Sign in as the root user, or as an IAM user or role with `account:ListRegions` and
   `account:EnableRegion` permissions.
2. Choose your account name at the top right of the window, and then choose **Account**.
3. On the **Account** page, scroll down to the **AWS Regions** section.
4. Choose **Asia Pacific (Hong Kong)**, and then choose **Enable**.
5. Review the displayed text, and then choose **Enable region**.
6. Wait until the Region is enabled. This usually takes minutes and sometimes hours.

To check, open the Region selector and confirm that **Asia Pacific (Hong Kong)** is listed, or
run the `get-region-opt-status` command above and look for `ENABLED`. In an organization, the
management account can do the same for a member account from the AWS Organizations console
(**AWS accounts**, the account, the **Account settings** tab, then **Regions**).

**The classic failure.** If your profile says `region = ap-east-1` but the account has not enabled
it (or enabling is still in progress), calls are rejected as an authentication problem rather
than a "Region disabled" message, typically:

```text
An error occurred (InvalidClientTokenId) when calling the GetCallerIdentity operation: The security token included in the request is invalid.
```

The same error also means "wrong or deleted key", so check the Region status before you rotate
keys. I could not reproduce this case without a real account; the message above is the one the
[CLI troubleshooting guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-troubleshooting.html)
lists for invalid tokens.

**STS endpoints.** Temporary credentials come from AWS STS, which has a global endpoint
(`sts.amazonaws.com`) and Regional ones (`sts.ap-east-1.amazonaws.com`). Requests to the global
endpoint that originate from opt-in Regions are still served in US East (N. Virginia)
([STS Regional endpoints in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html)).
Per the [SDK support table](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html):

| Tool | `sts_regional_endpoints` setting | Effective default STS endpoint |
| --- | --- | --- |
| AWS CLI v2 | Not supported (ignored) | Regional |
| SDK for Go v2, JavaScript v3, .NET 4.x | Not supported | Regional |
| Boto3 | Supported, default `regional` | Regional |
| AWS CLI v1, SDK for Go v1, JavaScript v2, Java 1.x | Supported, default `legacy` | Global |

The AWS table lists Boto3's default service client target as the global endpoint, but because the
setting itself defaults to `regional`, Boto3 effectively uses the Regional endpoint.

I checked the CLI v2 behaviour with `--debug` (through a dead proxy, so nothing left the machine).
A profile with `region = ap-southeast-1` **and** `sts_regional_endpoints = legacy` still resolved
the Regional endpoint:

```text
botocore.regions - DEBUG - Endpoint provider result: https://sts.ap-southeast-1.amazonaws.com
```

So with current tools the rule is simple: always set `region` in every profile. Only if an old
tool insists on the global endpoint, add `sts_regional_endpoints = regional` to its profile or set
`AWS_STS_REGIONAL_ENDPOINTS=regional`.

## 6. Verify the Connection

Run these after any change. The outputs are from the lab setup: the config from 2.3 plus the
`local-process` profile from 4.4, with profile `local` against moto.

```powershell
aws configure list-profiles
aws configure list
aws sts get-caller-identity
```

```text
default
dev-sg
app-deploy
local
local-services
local-process

NAME       : VALUE                    : TYPE             : LOCATION
profile    : local                    : env              : ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE']
access_key : ****************test     : shared-credentials-file :
secret_key : ****************test     : shared-credentials-file :
region     : ap-east-1                : config-file      : C:\Users\you\.aws\config

{
    "UserId": "AKIAIOSFODNN7EXAMPLE",
    "Account": "111122223333",
    "Arn": "arn:aws:sts::111122223333:user/moto"
}
```

`aws sts get-caller-identity` needs no permissions, so it is the best "am I connected, and as
whom" test. Check that **Account** and **Arn** are what you expect before you run anything
destructive.

Read single settings, or export the resolved credentials for a tool that only understands
environment variables
([export-credentials reference](https://docs.aws.amazon.com/cli/latest/reference/configure/export-credentials.html)):

```powershell
aws configure get region
aws configure get endpoint_url
aws configure export-credentials --format env
aws configure export-credentials --format powershell
```

```text
ap-east-1
http://127.0.0.1:5000
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test
$Env:AWS_ACCESS_KEY_ID="test"
$Env:AWS_SECRET_ACCESS_KEY="test"
```

Other formats are `process` (the default, the JSON shape from 4.4), `env-no-export`,
`windows-cmd` and `fish`. For temporary credentials the output also includes
`AWS_SESSION_TOKEN` and `AWS_CREDENTIAL_EXPIRATION`. Exported values are real secrets when you
use a real profile, so do not paste them anywhere.

When the CLI picks the wrong identity, `--debug` shows which provider won and which endpoint it
called:

```powershell
aws sts get-caller-identity --debug 2>&1 | Select-String "credentials|Endpoint provider result"
```

```text
botocore.credentials - DEBUG - Looking for credentials via: env
botocore.credentials - DEBUG - Looking for credentials via: assume-role
botocore.credentials - DEBUG - Looking for credentials via: assume-role-with-web-identity
botocore.credentials - DEBUG - Looking for credentials via: sso
botocore.credentials - DEBUG - Looking for credentials via: shared-credentials-file
botocore.credentials - INFO - Found credentials in shared credentials file: C:\Users\you\.aws\credentials
botocore.regions - DEBUG - Endpoint provider result: http://127.0.0.1:5000
```

On macOS or Linux, replace `Select-String` with `grep -E`.

## 7. Use the Same Profile from SDKs

The SDKs read the same two files, so one `aws configure sso` or `aws login` serves the CLI and
your code. Each snippet below ran against moto with `AWS_PROFILE=local` and printed the Region and
caller ARN from the profile.

### Python (Boto3)

Tested with boto3 1.45.7 ([credentials guide](https://docs.aws.amazon.com/boto3/latest/guide/credentials.html)).

```python
import boto3

# Same files and profile as the CLI. Region and endpoint_url come from the profile.
session = boto3.Session(profile_name="local")
sts = session.client("sts")
print(session.region_name, sts.get_caller_identity()["Arn"])

s3 = session.client("s3")
print([b["Name"] for b in s3.list_buckets()["Buckets"]])
```

```text
ap-east-1 arn:aws:sts::111122223333:user/moto
['my-app-local-bucket']
```

### .NET

Tested on .NET SDK 10.0.403 with AWSSDK.SecurityToken 4.1.100.1 and AWSSDK.S3 4.1.100.2
([credential and profile resolution](https://docs.aws.amazon.com/sdk-for-net/v4/developer-guide/creds-assign.html)).

```csharp
using Amazon;
using Amazon.Runtime.CredentialManagement;
using Amazon.S3;
using Amazon.SecurityToken;
using Amazon.SecurityToken.Model;

// Explicit profile: credentials and endpoint_url come from [profile local], but the
// Region does not. It still follows AWS_REGION, then AWS_PROFILE or [default], so
// read the profile's region and set it explicitly.
new CredentialProfileStoreChain().TryGetProfile("local", out var local);
var stsConfig = new AmazonSecurityTokenServiceConfig
{
    Profile = new Profile("local"),
    RegionEndpoint = local?.Region,
};
using var sts = new AmazonSecurityTokenServiceClient(stsConfig);
var id = await sts.GetCallerIdentityAsync(new GetCallerIdentityRequest());
Console.WriteLine($"{stsConfig.RegionEndpoint?.SystemName} {id.Arn}");

// Default client: resolves AWS_PROFILE (or [default]) like the CLI does.
// SDK v4 returns null instead of an empty list when there are no buckets.
using var s3 = new AmazonS3Client();
var buckets = await s3.ListBucketsAsync();
Console.WriteLine(string.Join(", ", (buckets.Buckets ?? new()).Select(b => b.BucketName)));
```

```text
ap-east-1 arn:aws:sts::111122223333:user/moto
my-app-local-bucket
```

Setting `Profile` alone is not enough for the Region. Without the `RegionEndpoint` line, a run
with `AWS_PROFILE` set to a Singapore profile signed the STS call for `ap-southeast-1` even though
`[profile local]` says `ap-east-1`. With the line, the first output line stayed
`ap-east-1 arn:aws:sts::111122223333:user/moto` both with `AWS_PROFILE` set to that other profile
and with `AWS_REGION=ap-southeast-1`. The default S3 client still follows `AWS_PROFILE`, as
intended.

For IAM Identity Center profiles, the app must also reference the **AWSSDK.SSO** and
**AWSSDK.SSOOIDC** NuGet packages, otherwise SSO resolution fails at run time
([SSO with the .NET SDK](https://docs.aws.amazon.com/sdk-for-net/v4/developer-guide/sso.html)).

### Go (SDK v2)

Tested on go1.27.5 with aws-sdk-go-v2 v1.51.2, config v1.34.3 and service/sts v1.57.3
([configuring the SDK](https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/configure-gosdk.html)).

```go
package main

import (
	"context"
	"fmt"
	"log"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/sts"
)

func main() {
	ctx := context.Background()

	// Reads ~/.aws/config and ~/.aws/credentials (or AWS_CONFIG_FILE / AWS_SHARED_CREDENTIALS_FILE).
	cfg, err := config.LoadDefaultConfig(ctx, config.WithSharedConfigProfile("local"))
	if err != nil {
		log.Fatal(err)
	}

	out, err := sts.NewFromConfig(cfg).GetCallerIdentity(ctx, &sts.GetCallerIdentityInput{})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(cfg.Region, aws.ToString(out.Arn))
}
```

```text
ap-east-1 arn:aws:sts::111122223333:user/moto
```

`go get` pulled in the SSO and SSO OIDC modules automatically, so Identity Center profiles work
without extra imports.

### Node.js (SDK for JavaScript v3)

Tested on Node.js v24.22.1 with @aws-sdk/client-sts 3.1197.0
([credentials in Node.js](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html),
[credential providers](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-credential-providers/)).

```js
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";

// Run with AWS_PROFILE=local. The default chain reads the same files as the CLI,
// including region and endpoint_url from that profile.
const sts = new STSClient({});

const id = await sts.send(new GetCallerIdentityCommand({}));
console.log(await sts.config.region(), id.Arn);
```

```powershell
$env:AWS_PROFILE = "local"
node index.mjs
```

```text
ap-east-1 arn:aws:sts::111122223333:user/moto
```

:::warning[Node.js and endpoint_url]
In my test with 3.1197.0, passing `profile: "local"` to the client constructor (with
`AWS_PROFILE` unset) picked up the credentials and Region but **not** the profile's
`endpoint_url`: the request went to `https://sts.ap-east-1.amazonaws.com`. Setting
`AWS_PROFILE=local` applied the endpoint. For emulators, set `AWS_PROFILE` or pass `endpoint`
to the client explicitly. `fromIni({ profile })` from `@aws-sdk/credential-providers` is the
explicit way to load a profile's credentials, including SSO and role profiles.
:::

## 8. Local Endpoints and Emulators

Emulators let you develop and test without touching an account. These settings route traffic to
them, from highest to lowest precedence
([service-specific endpoints](https://docs.aws.amazon.com/sdkref/latest/guide/feature-ss-endpoints.html),
[CLI endpoints](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-endpoints.html)):

1. Explicit setting in code or `--endpoint-url` on the command line
2. `AWS_ENDPOINT_URL_<SERVICE>` environment variable
3. `AWS_ENDPOINT_URL` environment variable
4. `endpoint_url` under a service in a `[services]` section
5. `endpoint_url` directly in the profile
6. The normal AWS endpoint

`ignore_configured_endpoint_urls = true` in a profile (or
`AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true`) switches off items 2 to 5, which is handy for a quick
"run this against real AWS" check. An explicit endpoint in code still wins.

### A local profile against moto

[moto](https://docs.getmoto.org/en/latest/docs/server_mode.html) is a Python library that can run
as a server emulating many AWS APIs. Start it in one terminal:

```powershell
python -m pip install "moto[server]"
$env:MOTO_ACCOUNT_ID = "111122223333"
python -m moto.server -H 127.0.0.1 -p 5000
```

With the `local` profile from section 2.3, everything below ran for real:

```powershell
$env:AWS_PROFILE = "local"
aws s3 mb s3://my-app-local-bucket
aws s3 ls
aws dynamodb create-table --table-name my-app-local `
  --attribute-definitions AttributeName=pk,AttributeType=S `
  --key-schema AttributeName=pk,KeyType=HASH `
  --billing-mode PAY_PER_REQUEST `
  --query "TableDescription.[TableName,TableStatus]" --output text
aws dynamodb list-tables
```

```text
make_bucket: my-app-local-bucket
2026-12-24 04:23:25 my-app-local-bucket
my-app-local	ACTIVE
{
    "TableNames": [
        "my-app-local"
    ]
}
```

The `local-services` profile (only S3 and DynamoDB listed in its `[services]` section) worked the
same way for `aws s3 ls`, while every other service would go to real AWS.

To override one service for a single shell, use the per-service variable. With a profile whose
`endpoint_url` pointed at a dead port, setting `AWS_ENDPOINT_URL_S3` fixed S3 only:

```powershell
$env:AWS_ENDPOINT_URL_S3 = "http://127.0.0.1:5000"
aws s3 ls                    # works: S3 uses the variable
aws sts get-caller-identity  # still uses the profile endpoint
```

```text
aws: [ERROR]: Could not connect to the endpoint URL: "http://127.0.0.1:5999/"
```

The refused connection took about 8 seconds to fail. With a low `--cli-connect-timeout` (for
example `2`), or against a host that drops packets instead of refusing them, the message is
`Connect timeout on endpoint URL` instead.

### LocalStack and DynamoDB Local

These were not run here (they need Docker or Java), so the settings come from their docs:

- [LocalStack](https://docs.localstack.cloud/aws/connecting/aws-cli/) listens on port 4566. Its
  docs suggest a `localstack` profile with `endpoint_url = http://localhost.localstack.cloud:4566`
  and the keys `test` / `test`.
- [DynamoDB local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html)
  runs as a JAR, a Maven dependency or a Docker image, uses
  [port 8000 by default](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html),
  and accepts dummy credentials: the SDKs need an access key and Region, but they do not have to
  be valid AWS values ([usage notes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html)).
  The access key ID can contain only letters and digits, so keep them simple, such as `test`.

```toml
[profile localstack]
region = ap-east-1
endpoint_url = http://localhost.localstack.cloud:4566

[profile ddb-local]
region = ap-east-1
services = ddb-local

[services ddb-local]
dynamodb =
  endpoint_url = http://localhost:8000
```

Give every emulator profile its own dummy keys in the credentials file (`test` / `test`). Then a
missing endpoint fails with an invalid token error instead of quietly using your real identity.

## 9. Containers, WSL and Dev Containers

**Docker.** Mount your `.aws` folder read-only and pick the profile with an environment variable.
These snippets were not run here because the Docker daemon was not running.

```powershell
docker run --rm -v "$env:USERPROFILE\.aws:/root/.aws:ro" -e AWS_PROFILE=dev-sg amazon/aws-cli sts get-caller-identity
```

```yaml
services:
  app:
    image: my-app:dev
    environment:
      AWS_PROFILE: dev-sg
      AWS_REGION: ap-southeast-1
    volumes:
      - ~/.aws:/root/.aws:ro
```

Run `aws sso login` or `aws login` on the host first, because the container cannot open your
browser. A read-only mount also stops the container from writing token and role caches; if a
tool needs that, mount read-write or pass short-lived values from
`aws configure export-credentials --format env` instead. Never bake credentials into an image.

**WSL.** Inside WSL you have a separate Linux home with its own `~/.aws`. To reuse the Windows
files, point the variables at them, or link the whole folder so the caches are shared too:

```bash
# Option 1: only the config files
export AWS_CONFIG_FILE=/mnt/c/Users/you/.aws/config
export AWS_SHARED_CREDENTIALS_FILE=/mnt/c/Users/you/.aws/credentials

# Option 2: the whole folder, including sso/cache and login/cache
ln -s /mnt/c/Users/you/.aws ~/.aws
```

With option 1, you still sign in again inside WSL because the token caches stay in the Linux
home. Windows-only paths in `credential_process` will not run from Linux.

**Dev containers.** In a [VS Code dev container](https://code.visualstudio.com/docs/devcontainers/containers),
the same rules apply: add a bind mount for your `.aws` folder in the `mounts` property of
`devcontainer.json` and set `AWS_PROFILE` in the container environment.

## 10. IDE Toolkits

The AWS Toolkits use the same profiles, so you sign in once:

- [AWS Toolkit for VS Code](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/establish-credentials.html):
  supports IAM Identity Center, IAM credentials and external credential processes, and
  [automatically detects credentials](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/setup-credentials.html)
  you already set up with the AWS CLI.
- [AWS Toolkit for JetBrains](https://docs.aws.amazon.com/toolkit-for-jetbrains/latest/userguide/setup-credentials.html):
  reads and can create the shared credentials file.
- [AWS Toolkit for Visual Studio](https://docs.aws.amazon.com/toolkit-for-visual-studio/latest/user-guide/credentials.html):
  supports IAM and IAM Identity Center authentication.

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Unable to locate credentials. You can configure credentials by running "aws login".` (error code `NoCredentials`) | No profile has credentials, `AWS_PROFILE` points to a profile without them, or the files are not where the CLI looks. | Run `aws configure list` and check every row says something other than `<not set>`. Check `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE`. |
| `You must specify a region.` (error code `NoRegion`) | No `region` in the profile and no `AWS_REGION`. | `aws configure set region ap-east-1 --profile <name>`. |
| `The config profile (locl) could not be found` | Typo in `--profile` or `AWS_PROFILE`, or `[locl]` written in config without the `profile` prefix. | `aws configure list-profiles`. In config use `[profile name]`. |
| SSO token expired or `ExpiredToken` | The Identity Center or `aws login` session or a role session ended. | `aws sso login --profile <name>` or `aws login --profile <name>`. |
| `InvalidClientTokenId` with `region = ap-east-1` | ap-east-1 not enabled in that account yet, or a deleted or wrong key. | Check `aws account get-region-opt-status --region-name ap-east-1` from a default Region. See section 5. |
| Resources "missing" | Wrong Region or wrong account. | `aws configure get region` and `aws sts get-caller-identity`. |
| `SignatureDoesNotMatch` or other signature time errors with valid keys | PC clock out of sync (signatures include a timestamp). | Sync the clock in Windows Settings, Time and language, Date and time ([troubleshooting](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-troubleshooting.html)). |
| SSL certificate errors or `Failed to connect to proxy URL` | Corporate proxy or TLS inspection. | Set `HTTPS_PROXY` and `NO_PROXY`, and point `AWS_CA_BUNDLE` (or `ca_bundle` in the profile) at the company root CA bundle. Do not use `--no-verify-ssl` as a fix. |
| `Could not connect to the endpoint URL: "http://127.0.0.1:...` (or `Connect timeout on endpoint URL`) | A stale `endpoint_url` or `AWS_ENDPOINT_URL` still points at a stopped emulator. | `aws configure get endpoint_url`, check `AWS_ENDPOINT_URL*`, or set `AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true`. |
| `Unable to parse config file` | The file was saved with a BOM or as UTF-16 (PowerShell 5.1), or has a syntax error. | Re-save as UTF-8 without BOM (section 2.3). |
| Env keys used instead of your profile | `AWS_ACCESS_KEY_ID` is set in the shell or the system. | `Get-ChildItem Env:AWS_*` (PowerShell) or `printenv` filtered for `AWS_` (macOS/Linux), then remove them. |

## 12. Security Checklist

- No long-lived access keys on the laptop. Use IAM Identity Center or `aws login`, and assume roles
  for elevated work.
- Require MFA for sensitive roles (`mfa_serial` in the role profile, MFA condition in the trust
  policy).
- Grant least privilege, and give each profile only the role it needs. See
  [AWS IAM: Identities, Policies, and Least Privilege](/docs/cloud/aws/security-identity/iam).
- Keep `.aws` out of every repository. Add `.aws/`, `.env` and `*.pem` to `.gitignore` in projects,
  and never copy the credentials file into a project folder.
- Scan for leaked secrets before they reach a remote: [git-secrets](https://github.com/awslabs/git-secrets)
  or [Gitleaks](https://github.com/gitleaks/gitleaks) as a pre-commit hook.
- Never paste credentials, `export-credentials` output or the credentials file into chat tools,
  AI assistants, tickets or screenshots. Output of `aws configure list` is masked; most other
  outputs are not.
- Sign out when you are done: `aws sso logout` (all Identity Center tokens) or
  `aws logout --all` (all `aws login` sessions).
- Keep emulator profiles on dummy keys so a missing `endpoint_url` can never hit real AWS with
  your real identity.

## References

- [AWS CLI: Installing or updating to the latest version](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
- [AWS CLI: Configuring settings (precedence)](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-configure.html)
- [AWS CLI: Configuration and credential file settings](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html)
- [AWS CLI: Environment variables](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-envvars.html)
- [AWS CLI: IAM Identity Center authentication](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)
- [AWS CLI: Login for local development using console credentials](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)
- [AWS CLI: Using an IAM role](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-role.html)
- [AWS CLI: Sourcing credentials with an external process](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sourcing-external.html)
- [AWS CLI: Endpoints](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-endpoints.html)
- [AWS CLI: Using an HTTP proxy](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-proxy.html)
- [AWS CLI: Troubleshooting errors](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-troubleshooting.html)
- [AWS CLI reference: login](https://docs.aws.amazon.com/cli/latest/reference/login/)
- [AWS CLI reference: configure export-credentials](https://docs.aws.amazon.com/cli/latest/reference/configure/export-credentials.html)
- [AWS CLI v2 changelog](https://github.com/aws/aws-cli/blob/v2/CHANGELOG.rst)
- [SDKs and Tools: Shared config and credentials files format](https://docs.aws.amazon.com/sdkref/latest/guide/file-format.html)
- [SDKs and Tools: Location of the shared files](https://docs.aws.amazon.com/sdkref/latest/guide/file-location.html)
- [SDKs and Tools: Standardized credential providers](https://docs.aws.amazon.com/sdkref/latest/guide/standardized-credentials.html)
- [SDKs and Tools: Settings reference](https://docs.aws.amazon.com/sdkref/latest/guide/settings-reference.html)
- [SDKs and Tools: IAM Identity Center credential provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sso-credentials.html)
- [SDKs and Tools: Login credentials provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-login-credentials.html)
- [SDKs and Tools: Assume role credential provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-assume-role-credentials.html)
- [SDKs and Tools: Process credential provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-process-credentials.html)
- [SDKs and Tools: AWS Region](https://docs.aws.amazon.com/sdkref/latest/guide/feature-region.html)
- [SDKs and Tools: Service-specific endpoints](https://docs.aws.amazon.com/sdkref/latest/guide/feature-ss-endpoints.html)
- [SDKs and Tools: AWS STS Regional endpoints](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)
- [AWS Account Management: Enable or disable AWS Regions](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [IAM: Manage AWS STS in an AWS Region](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html)
- [IAM: Manage access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html)
- [IAM Identity Center: Set session duration](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtosessionduration.html)
- [IAM Identity Center: Enable IAM Identity Center](https://docs.aws.amazon.com/singlesignon/latest/userguide/enable-identity-center.html)
- [IAM Identity Center: Add users to your Identity Center directory](https://docs.aws.amazon.com/singlesignon/latest/userguide/addusers.html)
- [IAM Identity Center: Create a permission set](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtocreatepermissionset.html)
- [IAM Identity Center: Assign user or group access to AWS accounts](https://docs.aws.amazon.com/singlesignon/latest/userguide/assignusers.html)
- [IAM Identity Center: Customizing the AWS access portal URL](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtochangeURL.html)
- [IAM: Adding and removing IAM identity permissions](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_manage-attach-detach.html)
- [IAM: Create a role to give permissions to an IAM user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-user.html)
- [IAM: Assign a virtual MFA device in the AWS Management Console](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_mfa_enable_virtual.html)
- [IAM: Update access keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/id-credentials-access-keys-update.html)
- [Boto3: Credentials](https://docs.aws.amazon.com/boto3/latest/guide/credentials.html)
- [AWS SDK for .NET v4: Credential and profile resolution](https://docs.aws.amazon.com/sdk-for-net/v4/developer-guide/creds-assign.html)
- [AWS SDK for .NET v4: IAM Identity Center authentication](https://docs.aws.amazon.com/sdk-for-net/v4/developer-guide/sso.html)
- [AWS SDK for Go v2: Configure the SDK](https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/configure-gosdk.html)
- [AWS SDK for JavaScript v3: Setting credentials in Node.js](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html)
- [AWS SDK for JavaScript v3: @aws-sdk/credential-providers](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-credential-providers/)
- [moto: Server mode](https://docs.getmoto.org/en/latest/docs/server_mode.html)
- [LocalStack: AWS CLI](https://docs.localstack.cloud/aws/connecting/aws-cli/)
- [Amazon DynamoDB: DynamoDB local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html)
- [Amazon DynamoDB: Deploying DynamoDB locally on your computer](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html)
- [Amazon DynamoDB: DynamoDB local usage notes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html)
- [AWS Toolkit for VS Code: Authentication and access](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/establish-credentials.html)
- [AWS Toolkit for VS Code: AWS IAM credentials](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/setup-credentials.html)
- [AWS Toolkit for JetBrains: AWS IAM credentials](https://docs.aws.amazon.com/toolkit-for-jetbrains/latest/userguide/setup-credentials.html)
- [AWS Toolkit for Visual Studio: Authentication and access](https://docs.aws.amazon.com/toolkit-for-visual-studio/latest/user-guide/credentials.html)
- [VS Code: Developing inside a container](https://code.visualstudio.com/docs/devcontainers/containers)
- [AWS Config Developer Guide: What is AWS Config?](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html)
- [aws-vault](https://github.com/99designs/aws-vault)
- [Granted](https://github.com/fwdcloudsec/granted)
- [git-secrets](https://github.com/awslabs/git-secrets)
- [Gitleaks](https://github.com/gitleaks/gitleaks)
