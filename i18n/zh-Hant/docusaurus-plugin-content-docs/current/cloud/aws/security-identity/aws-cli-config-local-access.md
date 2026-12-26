---
sidebar_position: 2
description: 在 Windows、macOS 或 Linux 上設定 AWS CLI 與 SDK，涵蓋設定檔、組態檔案、IAM Identity Center、擔任角色，以及本機模擬器。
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

# AWS CLI 設定：從你的電腦連線 AWS

AWS CLI 或 AWS SDK 要從你的手提電腦呼叫服務之前，需要三個答案：
**你是誰**（憑證）、**請求送去哪裏**（區域與端點），以及
**如何運作**（輸出格式、重試等）。這三樣東西都放在你主目錄下兩個細小的文字檔案裏，
再加上幾個環境變數。本頁先以 Windows 示範設定方法，同時列出 macOS 與 Linux 的路徑，
並說明如何避免把長期有效的密鑰留在磁碟上。

:::note[不是 AWS Config 服務]
本頁講的是在開發者電腦上設定 **AWS CLI 與 SDK**，而不是 AWS Config，即記錄並評估資源設定以符合合規要求的那個服務。
如需了解該服務，請參閱 [AWS Config Developer Guide](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html)。
:::

本頁使用的區域：預設的 **ap-east-1**（亞太區，香港），以及第二個區域
**ap-southeast-1**（亞太區，新加坡）。範例帳戶為 `111122223333`。IAM 基礎知識（主體、政策、角色、臨時憑證）
請先閱讀 [AWS IAM：身分、政策與最小權限](/docs/cloud/aws/security-identity/iam)，本頁不再重複。

:::tip[本頁如何測試]
以下每個附有輸出的指令，都是在 2026-12-24 於 Windows 11 上以 **aws-cli 2.39.0** 執行，
對象是本機的 [moto](https://docs.getmoto.org/en/latest/docs/server_mode.html) 伺服器
（moto 5.2.7），並使用隔離的實驗用組態檔案與測試用金鑰。需要真實 AWS 帳戶的項目
（IAM Identity Center 登入、`aws login`、MFA 提示、未啟用的選擇加入區域）則根據各節所附的 AWS 文件描述。
:::

## 1. 安裝並檢查 AWS CLI

請使用官方安裝程式安裝 AWS CLI 第 2 版，見
[Installing or updating to the latest version of the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)。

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

開啟新的終端機並檢查版本：

```powershell
aws --version
```

```text
aws-cli/2.39.0 Python/3.14.8 Windows/11 exe/AMD64
```

:::warning
本頁部分功能需要較新的 CLI。`aws login` 需要 **2.32.0 或以上**
（[AWS CLI User Guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)）。
如果 `aws --version` 以 `aws-cli/1.` 開頭，代表你用的是第 1 版，它在區域與 STS 端點方面的行為不同。
請解除安裝並改裝第 2 版。
:::

## 2. 兩個檔案：config 與 credentials

### 2.1 檔案位置

| 作業系統 | Config 檔案 | Credentials 檔案 |
| --- | --- | --- |
| Windows | `%USERPROFILE%\.aws\config`（例如 `C:\Users\you\.aws\config`） | `%USERPROFILE%\.aws\credentials` |
| macOS / Linux | `~/.aws/config` | `~/.aws/credentials` |

你可以用 `AWS_CONFIG_FILE` 與 `AWS_SHARED_CREDENTIALS_FILE` 讓 CLI 與 SDK 改用其他檔案
（[檔案位置](https://docs.aws.amazon.com/sdkref/latest/guide/file-location.html)）。
CLI 也會在旁邊保存快取：`sso\cache` 存放 IAM Identity Center 權杖，
`cli\cache` 存放擔任角色取得的憑證，`login\cache` 存放 `aws login` 工作階段。

### 2.2 甚麼放在哪裏

- **config**：密鑰以外的一切。區域、輸出格式、SSO 設定、角色設定、
  端點、重試設定。只要裏面沒有金鑰，可以安全地與團隊分享。
- **credentials**：只放密鑰，即 `aws_access_key_id`、`aws_secret_access_key` 與
  `aws_session_token`。如果你使用 IAM Identity Center 或 `aws login`，這個檔案可以留空，
  甚至完全不存在。

兩個檔案都使用相同的類 INI 格式
（[共用組態與憑證檔案格式](https://docs.aws.amazon.com/sdkref/latest/guide/file-format.html)），但
區段標題不同：

| 區段類型 | 在 `config` 中 | 在 `credentials` 中 |
| --- | --- | --- |
| 預設設定檔 | `[default]` | `[default]` |
| 具名設定檔 | `[profile dev-sg]` | `[dev-sg]`（沒有 `profile` 前綴） |
| IAM Identity Center 工作階段 | `[sso-session my-sso]` | 不允許 |
| 服務端點群組 | `[services local-emulators]` | 不允許 |

如果同一個設定檔的同一項設定同時出現在兩個檔案中，以 credentials 檔案為準。

### 2.3 附註解的範例

以下 `config` 涵蓋常見情況：位於香港的 IAM Identity Center 預設設定檔、位於新加坡的
第二個設定檔、一個從它擔任的角色，以及一個本機模擬器設定檔。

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

對應的 `credentials` 檔案只存放本機設定檔所用的測試用金鑰：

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

你很少需要手動輸入這些檔案。`aws configure`、`aws configure sso`、
`aws login` 與 `aws configure set` 都會替你寫入：

```powershell
aws configure set region ap-east-1 --profile local
aws configure set endpoint_url http://127.0.0.1:5000 --profile local
```

:::warning[PowerShell 5.1 的編碼會弄壞檔案]
在 Windows PowerShell 5.1 中，`Set-Content -Encoding utf8` 會寫入 UTF-8 位元組順序標記（BOM），
而 `Out-File` 或 `>` 重新導向會寫入 UTF-16。我用 aws-cli 2.39.0 測試過這兩種情況，
所有指令都會失敗：

```text
aws: [ERROR]: Unable to parse config file: C:\Users\you\.aws\config
```

請使用 `aws configure set`、可儲存為無 BOM UTF-8 的編輯器，或者這樣寫入檔案：

```powershell
$text = "[profile local]`nregion = ap-east-1`nendpoint_url = http://127.0.0.1:5000`n"
[IO.File]::WriteAllText("$env:USERPROFILE\.aws\config", $text, [Text.UTF8Encoding]::new($false))
```

PowerShell 7 預設寫入無 BOM 的 UTF-8。
:::

## 3. 優先次序與環境變數

CLI 按以下次序尋找**憑證**，找到第一個符合的便停止
（[Configuring settings for the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-configure.html)）：

1. 命令列選項（`--profile`、`--region`、`--endpoint-url`）
2. 環境變數（`AWS_ACCESS_KEY_ID` 等）
3. 設定檔中的擔任角色設定
4. 使用 Web 身分擔任角色
5. config 檔案中的 IAM Identity Center 設定
6. credentials 檔案
7. 自訂程序（`credential_process`）
8. config 檔案
9. 容器憑證（Amazon ECS 等）
10. Amazon EC2 執行個體設定檔（執行個體中繼資料）

SDK 透過
[標準化憑證提供者](https://docs.aws.amazon.com/sdkref/latest/guide/standardized-credentials.html)
遵循相同的概念。至於區域這類非機密設定，次序較簡單：命令列，然後環境變數，
最後是 config 檔案中的設定檔。

有一個值得親眼看看的意外：存取金鑰環境變數的優先次序高於 `AWS_PROFILE`。
當 `AWS_PROFILE=local` **與** `AWS_ACCESS_KEY_ID` 同時設定時，CLI 會用環境變數中的金鑰簽署：

```text
NAME       : VALUE                    : TYPE             : LOCATION
profile    : local                    : env              : ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE']
access_key : ****************MPLE     : env              :
secret_key : ****************EKEY     : env              :
region     : ap-east-1                : config-file      : C:\Users\you\.aws\config
```

`--profile` 選項屬於明確指定，所以 CLI 會跳過環境變數金鑰的檢查：

```text
NAME       : VALUE                    : TYPE             : LOCATION
profile    : local                    : manual           : --profile
access_key : ****************test     : shared-credentials-file :
secret_key : ****************test     : shared-credentials-file :
region     : ap-east-1                : config-file      : C:\Users\you\.aws\config
```

你實際會用到的環境變數
（[CLI 環境變數](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-envvars.html)、
[設定參考](https://docs.aws.amazon.com/sdkref/latest/guide/settings-reference.html)）：

| 變數 | 用途 |
| --- | --- |
| `AWS_PROFILE` | 取代 `[default]` 所使用的設定檔。`--profile` 會覆寫它。 |
| `AWS_REGION` | 請求的區域。在 CLI v2 中，它優先於 `AWS_DEFAULT_REGION` 與設定檔的 `region`。 |
| `AWS_DEFAULT_REGION` | 區域的舊名稱。Boto3 讀取這一個，所以如果你依賴環境變數，兩個都要設定。 |
| `AWS_CONFIG_FILE` | config 檔案的路徑。 |
| `AWS_SHARED_CREDENTIALS_FILE` | credentials 檔案的路徑。 |
| `AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY`、`AWS_SESSION_TOKEN` | 憑證。會覆寫 `AWS_PROFILE` 選取的任何設定檔。 |
| `AWS_ENDPOINT_URL` | 所有服務共用的單一端點（方便使用模擬器）。 |
| `AWS_ENDPOINT_URL_<SERVICE>` | 單一服務的端點，例如 `AWS_ENDPOINT_URL_S3` 或 `AWS_ENDPOINT_URL_DYNAMODB`。優先於 `AWS_ENDPOINT_URL`。 |
| `AWS_IGNORE_CONFIGURED_ENDPOINT_URLS` | 設為 `true` 時忽略所有已設定的自訂端點。 |
| `AWS_CA_BUNDLE` | HTTPS 驗證所用的憑證套件（公司 TLS 檢查）。 |
| `HTTPS_PROXY`、`HTTP_PROXY`、`NO_PROXY` | Proxy 設定（[proxy 指南](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-proxy.html)）。 |
| `AWS_EC2_METADATA_DISABLED` | 設為 `true` 時停止查詢執行個體中繼資料服務。 |
| `AWS_LOGIN_CACHE_DIRECTORY` | `aws login` 快取工作階段的位置。 |

:::note[那 AWS_SDK_LOAD_CONFIG 呢？]
你可能仍會在舊的 README 中看到 `AWS_SDK_LOAD_CONFIG=1`。部分舊版 SDK，例如 AWS SDK
for Go v1，除非你開啟這個選項，否則不會讀取共用 config 檔案
（[STS 區域端點支援表](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)
仍為 Go v1 註明這點）。AWS CLI v2 與本頁使用的現行 SDK 不需要它也會讀取兩個檔案。
:::

## 4. 選擇身分驗證方式

優先使用會自動更新的短期憑證。以下清單按開發者電腦的建議次序排列。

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

### 4.1 IAM Identity Center（建議）

如果你的公司使用 IAM Identity Center（前稱 AWS SSO），你完全不需要儲存金鑰。執行一次
精靈，它會在 config 檔案寫入一個 `sso-session` 區段與一個設定檔
（[CLI 指南](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)）：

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

之後每當工作階段過期便重新登入：

```powershell
aws sso login --profile dev-sg
# or sign in once for every profile that shares the session
aws sso login --sso-session my-sso
```

實用細節：

- `--no-browser` 會印出網址與代碼而不開啟瀏覽器，`--use-device-code`
  則使用裝置代碼流程。兩者都適用於 `aws configure sso` 與 `aws sso login`。
- `[sso-session]` 形式支援**自動更新權杖**。把 `sso_start_url` 直接寫在設定檔中的
  舊形式屬於傳統、不可更新的設定。
- `sso_registration_scopes = sso:account:access` 是列出帳戶與角色所需的範圍
  （[SSO 憑證提供者](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sso-credentials.html)）。
- 權杖快取在 `.aws\sso\cache`。有效時間由你的 Identity Center
  管理員設定（[工作階段時長](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtosessionduration.html)）。
- `aws sso logout` 會移除所有設定檔中已快取的 Identity Center 權杖，以及用這些權杖
  取得的臨時憑證。

#### 主控台步驟 {#console-identity-center-setup}

管理員只需在主控台設定 IAM Identity Center 一次。`aws configure sso` 精靈只會讀取這些設定。
以下步驟在 `ap-southeast-1`（即上文的 `sso_region`）建立執行個體、一個使用者、
`DeveloperAccess` 權限集，並把它指派到帳戶 `111122223333`。

1. 以管理員身分登入 AWS Management Console。在區域選擇器中選擇
   **Asia Pacific (Singapore)**。執行個體只存在於一個區域，日後要搬遷便必須刪除並重新建立。
2. 開啟 IAM Identity Center 主控台 https://console.aws.amazon.com/singlesignon/。在
   **Enable IAM Identity Center** 下選擇 **Enable**。如果主控台顯示 **Instance
   configuration** 選項，選擇 **Single-Region instance**，然後選擇 **Enable**。
3. 如果帳戶尚未加入 AWS Organizations，會出現 **Enable IAM Identity Center with AWS
   Organizations** 頁面。選擇 **Enable**。這會建立一個組織，並把此帳戶設為管理帳戶，而權限集
   需要這個組織執行個體。AWS 提醒，免費方案帳戶建立組織後會升級為付費方案。
4. 在導覽窗格中選擇 **Users**，然後選擇 **Add user**。輸入 **Username**，保留
   **Send an email to this user with password setup instructions**，並填寫
   **Email address**、**Confirm email address**、**First name**、**Last name** 與
   **Display name**。選擇 **Next**，按需要選擇群組，再選擇 **Next**，然後選擇
   **Add user**。邀請在 7 天後失效。
5. 在 **Multi-account permissions** 下選擇 **Permission sets**，然後選擇 **Create
   permission set**。在 **Select permission set type** 頁面選擇 **Predefined permission
   set**。從 **Job function policies** 或 **Common permission policies** 清單中選擇
   符合工作需要的政策，然後選擇 **Next**。
6. 在 **Specify permission set details** 頁面，把 **Permission set name** 設為
   `DeveloperAccess`。使用者在 `aws configure sso` 中選擇的角色就是這個名稱，它也會成為
   `sso_role_name`。按需要調整 **Session duration**，選擇 **Next**，然後選擇
   **Create**。
7. 在 **Multi-account permissions** 下選擇 **AWS accounts**。勾選帳戶 `111122223333`
   旁的核取方塊，然後選擇 **Assign users or groups**。
8. 在 **Users** 分頁選擇該使用者，然後選擇 **Next**。選擇 `DeveloperAccess`，再選擇
   **Next**。檢查頁面內容，然後選擇 **Submit**。指派需時數分鐘。
9. 在導覽窗格中選擇 **Dashboard**。在 **Settings summary** 下複製 AWS 存取入口網站網址
   （AWS access portal URL）。預設網址類似 `https://d-xxxxxxxxxx.awsapps.com/start`，而
   `https://my-sso-portal.awsapps.com/start` 是自訂後的網址。這就是精靈要求的 SSO start
   URL。**Customize** 只能使用一次，而且無法復原。

檢查方法是以新使用者身分開啟入口網站網址，設定密碼，並確認帳戶 `111122223333` 顯示
`DeveloperAccess` 角色。

### 4.2 使用主控台憑證的 aws login

aws-cli 2.39.0 有 `aws login` 指令（`aws login help` 形容它為「Login for local
development using AWS Management Console credentials」）。它會開啟瀏覽器，你像平常一樣登入
主控台（IAM 使用者、聯合角色或根使用者），CLI 便取得短期憑證與一個更新權杖
（[CLI 指南](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)、
[登入憑證提供者](https://docs.aws.amazon.com/sdkref/latest/guide/feature-login-credentials.html)）：

```powershell
aws login                       # updates the default profile
aws login --profile console     # or a named profile
aws login --remote              # no local browser: paste an authorization code instead
aws logout --profile console    # clear the cached session (aws logout --all for every profile)
```

根據 AWS 文件：

- 需要 CLI **2.32.0 或以上**，而 IAM 身分需要
  `SignInLocalDevelopmentAccess` 受管政策（根使用者不需額外設定）。
- 設定檔會加入一個 `login_session` 設定，記錄主控台身分，例如
  `login_session = arn:aws:iam::111122223333:user/username`。
- 短期憑證有效 15 分鐘並會自動更新；整個工作階段最長為主體的工作階段時長，
  上限 12 小時。
- 快取位於 `~/.aws/login/cache`（Windows 為 `%USERPROFILE%\.aws\login\cache`），可用
  `AWS_LOGIN_CACHE_DIRECTORY` 覆寫。
- SDK 支援程度不一。支援表列出 CLI v2、JavaScript v3、.NET 4.x
  與 Boto3（需 CRT）等為支援。對於無法讀取 `login_session` 的工具，AWS 建議使用
  呼叫 `aws configure export-credentials` 的 `credential_process` 設定檔（見 4.4）。

如果你的組織有 IAM Identity Center，請優先使用它。`aws login` 適合沒有 Identity Center 的
個人或小型帳戶，而且遠比存取金鑰好。

#### 主控台步驟 {#console-aws-login-policy}

以下步驟把 `SignInLocalDevelopmentAccess` 附加到執行 `aws login` 的 IAM 身分。根使用者
不需要此政策。IAM 是全域服務，所以區域選擇器並不適用。

1. 開啟 IAM 主控台 https://console.aws.amazon.com/iam/。
2. 在導覽窗格中選擇 **Policies**。在搜尋方塊輸入 `SignInLocalDevelopmentAccess`，並選取
   該政策旁的選項按鈕。
3. 選擇 **Actions**，然後選擇 **Attach**。
4. 選取用來登入主控台的 IAM 使用者、群組或角色，然後選擇 **Attach policy**。

檢查方法是在 IAM 中開啟該使用者、群組或角色，確認 `SignInLocalDevelopmentAccess` 出現在
已附加的政策清單中。然後再次執行 `aws login`。

### 4.3 擔任角色設定檔

角色設定檔的意思是「從另一個設定檔取得憑證，然後呼叫 `sts:AssumeRole`」
（[CLI 指南](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-role.html)、
[擔任角色提供者](https://docs.aws.amazon.com/sdkref/latest/guide/feature-assume-role-credentials.html)）：

```toml
[profile app-deploy]
role_arn = arn:aws:iam::111122223333:role/my-app-deploy
source_profile = dev-sg
role_session_name = shiguredd-laptop
duration_seconds = 3600
mfa_serial = arn:aws:iam::111122223333:mfa/shiguredd-phone
region = ap-southeast-1
```

| 設定 | 意思 |
| --- | --- |
| `role_arn` | 要擔任的角色。 |
| `source_profile` | 提供起始憑證的設定檔（SSO、`aws login`、金鑰或另一個角色）。 |
| `credential_source` | 在 AWS 運算資源上取代 `source_profile`：`Environment`、`Ec2InstanceMetadata` 或 `EcsContainer`。兩者不可同時使用。 |
| `role_session_name` | 會出現在 CloudTrail 與擔任角色 ARN 中。請用能識別你的名稱。 |
| `duration_seconds` | 工作階段長度。預設 3600，最少 900，上限為角色的最長工作階段時長。 |
| `mfa_serial` | MFA 裝置 ARN。設定後，CLI 擔任角色時會提示輸入 MFA 代碼；是否必須使用 MFA 由角色的信任政策決定。 |
| `external_id` | 用於要求外部 ID 的第三方角色。 |

我用類似的角色設定檔對 moto 執行過（`source_profile = local` 加上
`endpoint_url = http://127.0.0.1:5000`）。CLI 呼叫了 AssumeRole，並以該角色簽署：

```text
"Arn": "arn:aws:sts::111122223333:assumed-role/my-app-deploy/shiguredd-laptop"
```

臨時角色憑證快取在 `.aws\cli\cache`，下一次呼叫時 `--debug` 輸出記錄了
`Credentials for role retrieved from cache.`。我沒有測試 MFA 提示。

#### 主控台步驟 {#console-create-assume-role}

以下步驟建立信任政策要求 MFA 的 `my-app-deploy`，讓來源身分可以擔任它，並為 `mfa_serial`
設定 `shiguredd-phone` 裝置。IAM 是全域服務，所以區域選擇器並不適用。

1. 開啟 IAM 主控台 https://console.aws.amazon.com/iam/。
2. 在導覽窗格中選擇 **Roles**，然後選擇 **Create role**。
3. 選擇 **AWS account** 角色類型，然後選擇 **This account**。如果來源身分在另一個帳戶，
   選擇 **Another AWS account** 並輸入其 **Account ID**。
4. 選取 **Require MFA**。這會在信任政策中加入檢查 MFA 登入的條件。除非由第三方擔任角色，
   否則不要選取 **Require external ID**。
5. 選擇 **Next**。選取部署所需的權限政策，然後選擇 **Next**。
6. 在 **Role name** 輸入 `my-app-deploy`。可選擇填寫 **Description**。檢查信任政策與權限，
   然後選擇 **Create role**。
7. 授權來源身分對該角色呼叫 `sts:AssumeRole`。對 IAM 使用者或群組，附加類似下面的政策。
   對來自 IAM Identity Center 的 `dev-sg` 設定檔，則把相同的陳述式加入 `DeveloperAccess`
   權限集。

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

選擇 **This account** 時，主控台產生的信任政策會信任整個帳戶，並依賴第 7 步的身分政策。
如果只想信任單一主體，請在建立角色後編輯其信任政策。

**為 `mfa_serial` 指派 MFA 裝置**

IAM MFA 裝置屬於 IAM 使用者。AWS 建議主控台登入使用通行金鑰或安全金鑰，但 CLI 提示要求的是
一次性代碼，所以這個例子使用驗證器應用程式。

1. 在 IAM 主控台的導覽窗格中選擇 **Users**，然後選擇該 IAM 使用者名稱。
2. 選擇 **Security credentials** 分頁。在 **Multi-factor authentication (MFA)** 下選擇
   **Assign MFA device**。
3. 在 **Device name** 輸入 `shiguredd-phone`。選擇 **Authenticator app**，然後選擇
   **Next**。
4. 選擇 **Show QR code**，並用應用程式掃描。如果應用程式無法掃描，選擇
   **Show secret key** 並手動輸入。
5. 在 **MFA code 1** 與 **MFA code 2** 輸入兩個連續的代碼，然後選擇 **Add MFA**。
6. 在 **Multi-factor authentication (MFA)** 下，把裝置 ARN
   `arn:aws:iam::111122223333:mfa/shiguredd-phone` 複製到 `mfa_serial`。

檢查方法是執行 `aws sts get-caller-identity --profile app-deploy`。CLI 會要求輸入 MFA 代碼，
並傳回 `assumed-role/my-app-deploy` ARN。如果來源是 `dev-sg` 這個 Identity Center 設定檔，
它本身沒有 IAM MFA 裝置。這類使用者的 MFA 在 IAM Identity Center 中設定，而我沒有驗證
**Require MFA** 信任政策會如何處理這種工作階段。

### 4.4 credential_process

`credential_process` 會執行任何以 JSON 印出憑證的指令。密鑰管理工具與輔助工具都是這樣接入的
（[CLI 指南](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sourcing-external.html)、
[程序提供者](https://docs.aws.amazon.com/sdkref/latest/guide/feature-process-credentials.html)）。
該指令必須在標準輸出印出以下格式：

```json
{
  "Version": 1,
  "AccessKeyId": "AKIAIOSFODNN7EXAMPLE",
  "SecretAccessKey": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  "SessionToken": "optional-session-token",
  "Expiration": "2026-12-24T12:00:00Z"
}
```

一個實用的內建技巧：讓 CLI 匯出某些 SDK 無法讀取的設定檔（例如 `aws login`
設定檔），藉此重用它：

```toml
[profile local-process]
region = ap-east-1
endpoint_url = http://127.0.0.1:5000
credential_process = aws configure export-credentials --profile local
```

這個設定檔，以及另一個指向會印出上述 JSON 的細小 `.cmd` 腳本的設定檔，對 moto 都傳回
`arn:aws:sts::111122223333:user/moto`，而 `aws configure list` 顯示了來源：

```text
access_key : ****************test     : custom-process   :
secret_key : ****************test     : custom-process   :
```

[aws-vault](https://github.com/99designs/aws-vault)（把金鑰存放在作業系統鑰匙圈）與
[Granted](https://github.com/fwdcloudsec/granted)（快速切換設定檔）等社群工具都建立在
相同機制之上。請把這行指令當作程式碼看待：任何能修改你 config 檔案的人，都能讓 CLI 執行任何程式。

### 4.5 IAM 使用者存取金鑰（最後手段）

長期存取金鑰不會自行過期，所以洩漏的金鑰在有人察覺之前都能使用。
AWS 建議改用臨時憑證
（[Manage access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html)）。
如果你真的必須使用（例如沒有 Identity Center 的個人沙盒帳戶）：

```powershell
aws configure --profile sandbox
# AWS Access Key ID [None]: AKIAIOSFODNN7EXAMPLE
# AWS Secret Access Key [None]: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY
# Default region name [None]: ap-east-1
# Default output format [None]: json
```

然後盡量縮小影響範圍：

- 只附加你需要的權限；對敏感操作，透過帶有 `mfa_serial` 的角色要求 MFA
  （4.3），而不是直接使用金鑰。
- 輪換：建立第二把金鑰，把設定檔切換過去，用
  `aws sts get-caller-identity` 確認可用，將舊金鑰設為停用，然後刪除。每個 IAM 使用者
  最多可有兩把金鑰，這正是輪換得以進行的原因。
- 絕不提交 credentials 檔案，絕不把金鑰放進被 Git 追蹤的 `.env` 檔案，
  也絕不用 `setx` 把它們設為永久環境變數。

#### 主控台步驟 {#console-create-access-key}

以下步驟為 `sandbox` 設定檔建立金鑰，並在之後淘汰舊金鑰。IAM 是全域服務，所以區域選擇器
並不適用。不要為根使用者建立存取金鑰。

1. 開啟 IAM 主控台 https://console.aws.amazon.com/iam/。
2. 在導覽窗格中選擇 **Users**。選擇使用者名稱，然後選擇 **Security credentials** 分頁。
3. 在 **Access keys** 區段選擇 **Create access key**。
4. 在 **Access key best practices & alternatives** 頁面選擇 **Other**，然後選擇
   **Next**。
5. 可選擇輸入描述標籤值，然後選擇 **Create access key**。
6. 在 **Retrieve access keys** 頁面選擇 **Show** 或 **Download .csv file**。這是唯一一次
   顯示秘密存取金鑰的機會。把數值輸入
   `aws configure --profile sandbox`，然後選擇 **Done**。
7. 輪換時，用相同方法建立第二把金鑰，並把設定檔切換過去。查看舊金鑰的 **Last used** 數值，
   然後選擇 **Actions** 與 **Deactivate**。之後再選擇 **Actions** 與 **Delete**。對話方塊會
   先停用金鑰，然後要求你確認刪除。

檢查方法是執行 `aws sts get-caller-identity --profile sandbox`。它會傳回 IAM 使用者的 ARN。

## 5. ap-east-1 是選擇加入區域

亞太區（香港）`ap-east-1` 於 2019 年 3 月 20 日之後推出，所以是**選擇加入區域（opt-in Region）**：
新帳戶預設停用它，在你啟用之前，你的 IAM 資料與憑證在該區域都無法使用
（[Enable or disable AWS Regions](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)）。
`ap-southeast-1`（新加坡）則預設啟用。

每個帳戶只需在主控台（Account 頁面的 AWS Regions）或用 CLI 啟用一次，所用的設定檔需在
預設區域中擁有 `account:EnableRegion` 權限：

```powershell
aws account enable-region --region-name ap-east-1 --profile dev-sg
aws account get-region-opt-status --region-name ap-east-1 --profile dev-sg
```

AWS 表示大部分帳戶的啟用需時數分鐘，有時需要數小時；在狀態變為 `ENABLED` 之前，
你無法使用該區域。

### 主控台步驟 {#console-enable-opt-in-region}

以下步驟為獨立帳戶啟用 `ap-east-1`。

1. 以根使用者登入，或以擁有 `account:ListRegions` 與 `account:EnableRegion` 權限的
   IAM 使用者或角色登入。
2. 選擇視窗右上角的帳戶名稱，然後選擇 **Account**。
3. 在 **Account** 頁面向下捲動到 **AWS Regions** 區段。
4. 選擇 **Asia Pacific (Hong Kong)**，然後選擇 **Enable**。
5. 檢查顯示的文字，然後選擇 **Enable region**。
6. 等待區域啟用完成。通常需時數分鐘，有時需要數小時。

檢查方法是開啟區域選擇器，確認清單中有 **Asia Pacific (Hong Kong)**，或執行上面的
`get-region-opt-status` 指令並確認結果為 `ENABLED`。在組織中，管理帳戶也可以從
AWS Organizations 主控台為成員帳戶完成相同操作（**AWS accounts**、該帳戶、
**Account settings** 分頁，然後是 **Regions**）。

**典型失敗情況。** 如果你的設定檔寫著 `region = ap-east-1`，但帳戶尚未啟用該區域
（或啟用仍在進行中），呼叫會被當作身分驗證問題拒絕，而不是顯示「區域已停用」，通常是：

```text
An error occurred (InvalidClientTokenId) when calling the GetCallerIdentity operation: The security token included in the request is invalid.
```

同一個錯誤也代表「金鑰錯誤或已刪除」，所以在輪換金鑰之前，先檢查區域狀態。
沒有真實帳戶我無法重現這個情況；上面的訊息是
[CLI 疑難排解指南](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-troubleshooting.html)
針對無效權杖列出的訊息。

**STS 端點。** 臨時憑證來自 AWS STS，它有一個全域端點
（`sts.amazonaws.com`）與多個區域端點（`sts.ap-east-1.amazonaws.com`）。從選擇加入區域
發往全域端點的請求，仍由美國東部（維吉尼亞北部）處理
（[STS Regional endpoints in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_region-endpoints.html)）。
根據 [SDK 支援表](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sts-regionalized-endpoints.html)：

| 工具 | `sts_regional_endpoints` 設定 | 實際預設 STS 端點 |
| --- | --- | --- |
| AWS CLI v2 | 不支援（忽略） | 區域 |
| SDK for Go v2、JavaScript v3、.NET 4.x | 不支援 | 區域 |
| Boto3 | 支援，預設 `regional` | 區域 |
| AWS CLI v1、SDK for Go v1、JavaScript v2、Java 1.x | 支援，預設 `legacy` | 全域 |

AWS 的表格把 Boto3 用戶端的預設目標列為全域端點，但由於該設定本身預設為 `regional`，
Boto3 實際使用區域端點。

我用 `--debug` 檢查過 CLI v2 的行為（經由一個無效的 proxy，所以沒有任何請求離開電腦）。
一個設定了 `region = ap-southeast-1` **與** `sts_regional_endpoints = legacy` 的設定檔，
解析出的仍然是區域端點：

```text
botocore.regions - DEBUG - Endpoint provider result: https://sts.ap-southeast-1.amazonaws.com
```

所以使用現行工具時規則很簡單：每個設定檔都要設定 `region`。只有當舊工具堅持使用全域端點時，
才在它的設定檔加入 `sts_regional_endpoints = regional`，或設定
`AWS_STS_REGIONAL_ENDPOINTS=regional`。

## 6. 驗證連線

每次修改後都執行以下指令。輸出來自實驗環境：第 2.3 節的 config 加上第 4.4 節的
`local-process` 設定檔，並以設定檔 `local` 對 moto 執行。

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

`aws sts get-caller-identity` 不需要任何權限，所以是測試「我是否已連線，以甚麼身分」的最佳方法。
執行任何具破壞性的操作之前，先確認 **Account** 與 **Arn** 符合預期。

讀取單一設定，或為只懂環境變數的工具匯出已解析的憑證
（[export-credentials 參考](https://docs.aws.amazon.com/cli/latest/reference/configure/export-credentials.html)）：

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

其他格式包括 `process`（預設，即 4.4 的 JSON 格式）、`env-no-export`、
`windows-cmd` 與 `fish`。如果是臨時憑證，輸出還會包括
`AWS_SESSION_TOKEN` 與 `AWS_CREDENTIAL_EXPIRATION`。使用真實設定檔時，匯出的值是真正的密鑰，
所以不要貼到任何地方。

當 CLI 選錯身分時，`--debug` 會顯示哪個提供者勝出，以及呼叫了哪個端點：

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

在 macOS 或 Linux 上，把 `Select-String` 換成 `grep -E`。

## 7. 在 SDK 中使用相同的設定檔

SDK 讀取相同的兩個檔案，所以一次 `aws configure sso` 或 `aws login` 便可同時供 CLI 與
你的程式使用。以下每段程式碼都在 `AWS_PROFILE=local` 下對 moto 執行過，並印出設定檔中的區域與
呼叫者 ARN。

### Python (Boto3)

以 boto3 1.45.7 測試（[憑證指南](https://docs.aws.amazon.com/boto3/latest/guide/credentials.html)）。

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

在 .NET SDK 10.0.403 上以 AWSSDK.SecurityToken 4.1.100.1 與 AWSSDK.S3 4.1.100.2 測試
（[憑證與設定檔解析](https://docs.aws.amazon.com/sdk-for-net/v4/developer-guide/creds-assign.html)）。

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

只設定 `Profile` 並不能決定區域。拿走 `RegionEndpoint` 那一行後，把 `AWS_PROFILE` 設為一個新加坡
設定檔再執行，STS 呼叫會以 `ap-southeast-1` 簽署，即使 `[profile local]` 寫的是 `ap-east-1`。
加上那一行後，無論 `AWS_PROFILE` 設為那個設定檔，還是設定了 `AWS_REGION=ap-southeast-1`，
第一行輸出都維持 `ap-east-1 arn:aws:sts::111122223333:user/moto`。預設的 S3 用戶端則照舊
跟隨 `AWS_PROFILE`，這是刻意的。

使用 IAM Identity Center 設定檔時，應用程式還必須參考 **AWSSDK.SSO** 與
**AWSSDK.SSOOIDC** NuGet 套件，否則 SSO 解析會在執行時失敗
（[.NET SDK 的 SSO](https://docs.aws.amazon.com/sdk-for-net/v4/developer-guide/sso.html)）。

### Go (SDK v2)

在 go1.27.5 上以 aws-sdk-go-v2 v1.51.2、config v1.34.3 與 service/sts v1.57.3 測試
（[設定 SDK](https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/configure-gosdk.html)）。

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

`go get` 自動拉入了 SSO 與 SSO OIDC 模組，所以 Identity Center 設定檔不需額外 import 便能使用。

### Node.js (SDK for JavaScript v3)

在 Node.js v24.22.1 上以 @aws-sdk/client-sts 3.1197.0 測試
（[Node.js 中的憑證](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html)、
[憑證提供者](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-credential-providers/)）。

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

:::warning[Node.js 與 endpoint_url]
在我用 3.1197.0 的測試中，把 `profile: "local"` 傳給用戶端建構函式（同時
`AWS_PROFILE` 未設定）會取得憑證與區域，但**不會**套用設定檔的
`endpoint_url`：請求送往了 `https://sts.ap-east-1.amazonaws.com`。設定
`AWS_PROFILE=local` 則會套用該端點。使用模擬器時，請設定 `AWS_PROFILE`，或明確把 `endpoint`
傳給用戶端。`@aws-sdk/credential-providers` 的 `fromIni({ profile })` 是明確載入設定檔憑證
的方法，包括 SSO 與角色設定檔。
:::

## 8. 本機端點與模擬器

模擬器讓你無需接觸帳戶便能開發與測試。以下設定可把流量導向模擬器，按優先次序由高至低排列
（[服務專用端點](https://docs.aws.amazon.com/sdkref/latest/guide/feature-ss-endpoints.html)、
[CLI 端點](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-endpoints.html)）：

1. 程式碼中的明確設定，或命令列上的 `--endpoint-url`
2. `AWS_ENDPOINT_URL_<SERVICE>` 環境變數
3. `AWS_ENDPOINT_URL` 環境變數
4. `[services]` 區段中某個服務底下的 `endpoint_url`
5. 直接寫在設定檔中的 `endpoint_url`
6. 一般的 AWS 端點

在設定檔中設定 `ignore_configured_endpoint_urls = true`（或
`AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true`）會關閉第 2 至 5 項，方便快速
「對真實 AWS 執行一次」檢查。程式碼中的明確端點仍然優先。

### 對 moto 使用本機設定檔

[moto](https://docs.getmoto.org/en/latest/docs/server_mode.html) 是一個 Python 程式庫，可以作為
伺服器執行，模擬許多 AWS API。在一個終端機中啟動它：

```powershell
python -m pip install "moto[server]"
$env:MOTO_ACCOUNT_ID = "111122223333"
python -m moto.server -H 127.0.0.1 -p 5000
```

配合第 2.3 節的 `local` 設定檔，以下全部真實執行過：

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

`local-services` 設定檔（其 `[services]` 區段只列出 S3 與 DynamoDB）執行 `aws s3 ls` 時效果相同，
而其他所有服務都會送往真實 AWS。

要在單一 shell 中覆寫某個服務，請使用服務專用變數。在一個 `endpoint_url`
指向無效連接埠的設定檔中，設定 `AWS_ENDPOINT_URL_S3` 只修正了 S3：

```powershell
$env:AWS_ENDPOINT_URL_S3 = "http://127.0.0.1:5000"
aws s3 ls                    # works: S3 uses the variable
aws sts get-caller-identity  # still uses the profile endpoint
```

```text
aws: [ERROR]: Could not connect to the endpoint URL: "http://127.0.0.1:5999/"
```

實測被拒絕的連線約 8 秒後才報錯。若把 `--cli-connect-timeout` 設得很低（例如 `2`），
或主機丟棄封包而非拒絕連線，訊息會變成 `Connect timeout on endpoint URL`。

### LocalStack 與 DynamoDB Local

這兩者沒有在這裏執行（它們需要 Docker 或 Java），所以設定取自它們的文件：

- [LocalStack](https://docs.localstack.cloud/aws/connecting/aws-cli/) 監聽連接埠 4566。其
  文件建議使用一個 `localstack` 設定檔，設定 `endpoint_url = http://localhost.localstack.cloud:4566`
  以及金鑰 `test` / `test`。
- [DynamoDB local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html)
  可以 JAR、Maven 相依套件或 Docker 映像執行，
  [預設使用連接埠 8000](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html)，
  並接受測試用憑證：SDK 需要存取金鑰與區域，但不必是有效的 AWS 值
  （[使用注意事項](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html)），
  存取金鑰 ID 只能包含英文字母與數字，所以建議使用 `test` 這類簡單的值。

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

在 credentials 檔案中為每個模擬器設定檔提供各自的測試用金鑰（`test` / `test`）。這樣一來，
缺少端點時會以無效權杖錯誤失敗，而不會靜靜地使用你的真實身分。

## 9. 容器、WSL 與 Dev Containers

**Docker。** 以唯讀方式掛載你的 `.aws` 資料夾，並用環境變數選擇設定檔。
由於 Docker daemon 沒有運行，這些片段沒有在這裏執行。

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

請先在主機上執行 `aws sso login` 或 `aws login`，因為容器無法開啟你的
瀏覽器。唯讀掛載也會阻止容器寫入權杖與角色快取；如果某個工具需要寫入，請以讀寫方式掛載，
或改為傳入 `aws configure export-credentials --format env` 產生的短期值。絕不要把憑證封裝進映像。

**WSL。** 在 WSL 內你有一個獨立的 Linux 主目錄，有自己的 `~/.aws`。要重用 Windows 的
檔案，可以把變數指向它們，或連結整個資料夾，讓快取也能共用：

```bash
# Option 1: only the config files
export AWS_CONFIG_FILE=/mnt/c/Users/you/.aws/config
export AWS_SHARED_CREDENTIALS_FILE=/mnt/c/Users/you/.aws/credentials

# Option 2: the whole folder, including sso/cache and login/cache
ln -s /mnt/c/Users/you/.aws ~/.aws
```

使用選項 1 時，你仍需在 WSL 內重新登入，因為權杖快取留在 Linux 主目錄。
`credential_process` 中的 Windows 專用路徑無法在 Linux 中執行。

**Dev containers。** 在 [VS Code dev container](https://code.visualstudio.com/docs/devcontainers/containers)
中規則相同：在 `devcontainer.json` 的 `mounts` 屬性加入你 `.aws` 資料夾的 bind mount，
並在容器環境中設定 `AWS_PROFILE`。

## 10. IDE 工具組

AWS Toolkit 使用相同的設定檔，所以只需登入一次：

- [AWS Toolkit for VS Code](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/establish-credentials.html)：
  支援 IAM Identity Center、IAM 憑證與外部憑證程序，並會
  [自動偵測你已用 AWS CLI 設定的憑證](https://docs.aws.amazon.com/toolkit-for-vscode/latest/userguide/setup-credentials.html)。
- [AWS Toolkit for JetBrains](https://docs.aws.amazon.com/toolkit-for-jetbrains/latest/userguide/setup-credentials.html)：
  讀取並可建立共用 credentials 檔案。
- [AWS Toolkit for Visual Studio](https://docs.aws.amazon.com/toolkit-for-visual-studio/latest/user-guide/credentials.html)：
  支援 IAM 與 IAM Identity Center 身分驗證。

## 11. 疑難排解

| 症狀 | 可能原因 | 解決方法 |
| --- | --- | --- |
| `Unable to locate credentials. You can configure credentials by running "aws login".`（錯誤代碼 `NoCredentials`） | 沒有任何設定檔有憑證、`AWS_PROFILE` 指向沒有憑證的設定檔，或檔案不在 CLI 尋找的位置。 | 執行 `aws configure list`，確認每一列都不是 `<not set>`。檢查 `AWS_CONFIG_FILE` 與 `AWS_SHARED_CREDENTIALS_FILE`。 |
| `You must specify a region.`（錯誤代碼 `NoRegion`） | 設定檔中沒有 `region`，也沒有 `AWS_REGION`。 | `aws configure set region ap-east-1 --profile <name>`。 |
| `The config profile (locl) could not be found` | `--profile` 或 `AWS_PROFILE` 打錯字，或在 config 中寫了沒有 `profile` 前綴的 `[locl]`。 | `aws configure list-profiles`。在 config 中使用 `[profile name]`。 |
| SSO 權杖過期或 `ExpiredToken` | Identity Center、`aws login` 或角色工作階段已結束。 | `aws sso login --profile <name>` 或 `aws login --profile <name>`。 |
| `region = ap-east-1` 時出現 `InvalidClientTokenId` | 該帳戶尚未啟用 ap-east-1，或金鑰已刪除或錯誤。 | 從預設區域執行 `aws account get-region-opt-status --region-name ap-east-1` 檢查。見第 5 節。 |
| 資源「不見了」 | 區域或帳戶錯誤。 | `aws configure get region` 與 `aws sts get-caller-identity`。 |
| 金鑰有效但出現 `SignatureDoesNotMatch` 或其他簽署時間錯誤 | 電腦時鐘不同步（簽署包含時間戳記）。 | 在 Windows 設定的「時間與語言」、「日期和時間」中同步時鐘（[疑難排解](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-troubleshooting.html)）。 |
| SSL 憑證錯誤或 `Failed to connect to proxy URL` | 公司 proxy 或 TLS 檢查。 | 設定 `HTTPS_PROXY` 與 `NO_PROXY`，並把 `AWS_CA_BUNDLE`（或設定檔中的 `ca_bundle`）指向公司根 CA 套件。不要用 `--no-verify-ssl` 作為解決方法。 |
| `Could not connect to the endpoint URL: "http://127.0.0.1:...`（或 `Connect timeout on endpoint URL`） | 過時的 `endpoint_url` 或 `AWS_ENDPOINT_URL` 仍指向已停止的模擬器。 | `aws configure get endpoint_url`、檢查 `AWS_ENDPOINT_URL*`，或設定 `AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true`。 |
| `Unable to parse config file` | 檔案以 BOM 或 UTF-16 儲存（PowerShell 5.1），或有語法錯誤。 | 重新儲存為無 BOM 的 UTF-8（第 2.3 節）。 |
| 使用了環境變數金鑰而非你的設定檔 | shell 或系統中設定了 `AWS_ACCESS_KEY_ID`。 | `Get-ChildItem Env:AWS_*`（PowerShell）或用 `printenv` 篩選 `AWS_`（macOS/Linux），然後移除。 |

## 12. 安全檢查清單

- 手提電腦上不放長期存取金鑰。使用 IAM Identity Center 或 `aws login`，需要提升權限的工作則擔任角色。
- 敏感角色要求 MFA（角色設定檔中的 `mfa_serial`，以及信任政策中的 MFA 條件）。
- 授予最小權限，並只給每個設定檔它所需的角色。見
  [AWS IAM：身分、政策與最小權限](/docs/cloud/aws/security-identity/iam)。
- 讓 `.aws` 遠離所有儲存庫。在專案的 `.gitignore` 加入 `.aws/`、`.env` 與 `*.pem`，
  絕不把 credentials 檔案複製到專案資料夾。
- 在密鑰推送到遠端之前掃描洩漏：以 [git-secrets](https://github.com/awslabs/git-secrets)
  或 [Gitleaks](https://github.com/gitleaks/gitleaks) 作為 pre-commit hook。
- 絕不把憑證、`export-credentials` 輸出或 credentials 檔案貼到聊天工具、
  AI 助理、工單或螢幕截圖中。`aws configure list` 的輸出會遮蔽；其他大部分輸出則不會。
- 用完後登出：`aws sso logout`（所有 Identity Center 權杖）或
  `aws logout --all`（所有 `aws login` 工作階段）。
- 模擬器設定檔一律使用測試用金鑰，這樣缺少 `endpoint_url` 時也絕不會用你的真實身分存取真實 AWS。

## 參考資料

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
