---
sidebar_position: 7
description: 用 Microsoft Intune 管理 Windows、macOS、iOS/iPadOS、Android 和 Linux 裝置，涵蓋註冊、合規原則、Conditional Access、應用程式保護及 Microsoft Graph 自動化。
author: ShigureDD
tags:
  - Azure
  - Microsoft Entra ID
  - Microsoft Graph
  - Security
keywords:
  - Microsoft Intune
  - MDM
  - MAM
  - app protection policies
  - device compliance
  - Windows Autopilot
  - Conditional Access
  - deviceManagement
  - Microsoft Graph PowerShell
  - Remediations
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Microsoft Intune

Microsoft Intune 是 Microsoft 的雲端端點管理服務。它負責註冊裝置、推送設定和應用程式、按合規規則檢查裝置，
並保護應用程式內的工作資料。對工程師來說，它真正的價值在於與 Microsoft Entra ID 的連結：Intune 回報裝置是否合規，
Conditional Access（條件式存取）再用這個訊號決定允許還是封鎖登入。本頁介紹我在新租用戶中最先設定的部分、
推出的次序，以及自動化的切入點。

| 項目 | 值 |
| --- | --- |
| 甚麼是 Intune | 雲端端點管理：MDM 管理裝置，MAM 管理應用程式 |
| 管理入口 | Microsoft Intune 系統管理中心 |
| 平台 | Windows、macOS、iOS/iPadOS、Android、Linux、ChromeOS |
| 身分與存取 | Microsoft Entra ID 裝置身分、合規狀態、Conditional Access |
| 自動化 | Microsoft Graph `deviceManagement` API、Microsoft Graph PowerShell |
| 基本授權 | Intune Plan 1，通常包含在 Microsoft 365 套裝方案中 |

已於 2026 年 12 月對照官方文件核實。

相關頁面：[Zero Trust on Azure](/docs/cloud/azure/identity-security/zero-trust) 解釋裝置合規在整體
Conditional Access 設計中的位置。[Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
介紹權杖和權限。[Microsoft Entra ID](/docs/cloud/azure/microsoft-entra-id) 介紹 Intune 所針對的租用戶、
使用者和群組。

## Intune 做甚麼

### MDM 與 MAM

Intune 有兩種管理模式，可以只用其一，也可以兩者並用。

| 模式 | 管理範圍 | 典型用途 |
| --- | --- | --- |
| **MDM**（行動裝置管理） | 整部裝置：註冊、設定、應用程式、加密、更新、抹除 | 公司手提電腦和手機 |
| **MAM**（行動應用程式管理） | 應用程式內的工作資料，透過應用程式保護原則 | 個人手機（BYOD）、外判人員 |

應用程式保護原則適用於已註冊 Intune 的裝置、已註冊第三方 MDM 的裝置，以及完全沒有註冊的裝置。最後一種情況稱為
**MAM without enrollment**（免註冊 MAM）。當員工想在個人手機上使用 Outlook 和 Teams，但不想 IT 管理整部手機時，
這通常就是答案。

### 支援的平台

Intune 支援 Android、iOS/iPadOS、Linux、macOS、Windows 和 ChromeOS。支援的版本每年都會變動，
所以設定最低作業系統版本之前，請先查看平台頁面。

| 平台 | 2026 年 12 月支援的版本 | 備註 |
| --- | --- | --- |
| Windows | Windows 11 各版本、Windows 365 Cloud PC、LTSC | Windows 10 已於 2025 年 10 月 14 日終止支援，現在只屬「允許」 |
| macOS | macOS 15 或以上 | macOS 13 或以上仍可註冊 |
| iOS/iPadOS | iOS/iPadOS 18 或以上 | iOS/iPadOS 16 或以上仍可註冊。應用程式保護需要 iOS 17 或以上 |
| Android | 以使用者為基礎的方式需要 Android 10 或以上 | 專用裝置和 AOSP 無使用者裝置需要 Android 8 或以上 |
| Linux | Ubuntu Desktop 24.04 和 26.04 LTS（GNOME）、RHEL 9 和 10 | BYOD 註冊，用於在 Microsoft Edge 存取工作資源 |
| ChromeOS | 支援 | 不支援應用程式保護原則 |

Android 裝置管理員（device administrator）管理已被淘汰，在有 Google Mobile Services 的裝置上已不再提供。
請改用 Android Enterprise。不支援從已註冊裝置複製出來的映像。

### 授權

- **Intune Plan 1** 是基本授權。大部分機構透過 Microsoft 365 套裝方案取得，例如 Microsoft 365 E3 或 E5。
- **Intune Plan 2** 和 **Intune Suite** 是建基於 Plan 1 的附加元件，加入 Remote Help 和 Advanced Analytics
  等功能。
- 共用裝置可以用僅限裝置授權，但它不支援應用程式保護原則、Conditional Access 或以使用者為基礎的功能。
- Windows 自動註冊和 Windows Autopilot 亦需要 Microsoft Entra ID P1 或 P2。

:::warning

授權名稱和套裝方案會改變。規劃推出前，請查看官方授權頁面和你的合約。不要依賴這份摘要作出採購決定。

:::

## 合規狀態如何傳到 Conditional Access

```mermaid
flowchart LR
  A["Device enrolls in Intune"] --> B["Device registered or joined in Microsoft Entra ID"]
  B --> C["Intune evaluates compliance policies"]
  C --> D["Compliance state written to the Entra device object"]
  D --> E{"Conditional Access: require compliant device"}
  E -- "Compliant" --> F["Access to Microsoft 365 and other apps"]
  E -- "Not compliant" --> G["Blocked, user sees remediation steps"]
```

1. 裝置註冊時，亦會在 Microsoft Entra ID 中登記。Windows 裝置通常是 Microsoft Entra joined，
   手機和個人裝置通常是 registered。
2. Intune 評估指派給使用者或裝置的合規原則。
3. Intune 把結果作為裝置合規狀態回報給 Microsoft Entra ID。
4. 授與控制為 **Require device to be marked as compliant** 的 Conditional Access 原則會在登入時讀取該狀態。

沒有合規原則，這條鏈就沒有實際作用。Microsoft 自己的指引是先建立合規原則，並確認至少有一部合規裝置，
然後才開啟 Conditional Access 原則。

## 先決條件

| 項目 | 為何重要 |
| --- | --- |
| **MDM 授權單位**設為 Intune | 未設定 MDM 授權單位之前，使用者無法註冊裝置。選項有 Intune 獨立模式、與 Configuration Manager 共同管理，或 Basic Mobility and Security |
| 已指派給使用者的**授權** | 使用者需要 Intune 授權才能註冊，以及受以使用者為目標的原則涵蓋 |
| 自動註冊中的 **MDM 使用者範圍** | 控制哪些使用者的 Windows 裝置會自動註冊。值為 None、Some 或 All。需要 Microsoft Entra ID P1 或 P2 |
| **Apple MDM 推送憑證** | 管理任何 iOS/iPadOS 或 macOS 裝置都需要 |
| **Apple 註冊計劃權杖** | 透過 Apple Business 或 Apple School Manager 進行自動化裝置註冊時需要 |
| **Managed Google Play 連線** | 所有 Android Enterprise 選項都需要：工作設定檔、完全受管理和專用裝置 |
| **管理員角色** | 只在需要時使用 Intune Administrator 等 Intune 內建角色。用範圍標籤（scope tag）劃分地區或團隊 |

Windows BYOD 方面，不要把同一批使用者同時放進 MDM 使用者範圍和 MAM 使用者範圍。如果兩者都對某使用者啟用，
MAM 範圍優先，裝置不會註冊到 MDM。

:::danger

Apple MDM 推送憑證的有效期為 365 日。到期後有 30 日寬限期，之後 Apple 裝置便會停止與 Intune 通訊。
請用**同一個 Apple ID** 續期，並在現有憑證上選擇 **Renew**。不少人反映改為建立新憑證會令所有 Apple 裝置都要重新註冊。
Microsoft 頁面沒有這樣寫明，所以請視為未經核實，但不要在正式環境中驗證。

Microsoft 建議以公司電郵地址作為 Apple ID，並由多於一人監察，例如透過分發清單。切勿使用個人 Apple ID。
請把續期日期放入團隊日曆。

:::

連接 Managed Google Play 時，請用具有 Intune Administrator 角色的帳戶登入。你可以把連線連結到 Microsoft Entra
帳戶，而不是 Gmail 帳戶。

## 註冊選項

| 平台 | 公司擁有 | 個人（BYOD） |
| --- | --- | --- |
| Windows | Windows Autopilot（使用者驅動或自我部署）、Microsoft Entra join 加自動註冊、以佈建套件大量註冊、以 Group Policy 註冊混合加入裝置、與 Configuration Manager 共同管理 | 在「設定」中連接工作或學校帳戶、Company Portal 應用程式，或在 Microsoft 365 應用程式登入時選擇「Allow my organization to manage my device」 |
| macOS | 透過 Apple Business 或 Apple School Manager 自動化裝置註冊、Apple Configurator | 透過 Company Portal 應用程式進行 BYOD 註冊 |
| iOS/iPadOS | 自動化裝置註冊（受監督）、Apple Configurator | Apple User Enrollment、Apple Device Enrollment，或免註冊 MAM |
| Android | Android Enterprise 完全受管理、公司擁有工作設定檔、專用裝置、零接觸註冊；沒有 Google Mobile Services 的裝置使用 AOSP | Android Enterprise 個人擁有工作設定檔，或免註冊 MAM |
| Linux | 不適用 | BYOD 註冊，用於在 Microsoft Edge 存取工作資源。毋須管理員設定即可啟用 |

**註冊限制**可阻止不應註冊的裝置：

- **裝置平台限制**按平台、作業系統版本、製造商（只限 Android）或擁有權封鎖。常見設定是封鎖個人擁有的
  Windows 註冊。
- **裝置數量限制**限制每位使用者可註冊的裝置數目，範圍為 1 至 15。它不適用於 Windows Autopilot 等共用裝置情境。

## 核心原則

### 合規原則

合規原則是一組裝置必須符合的規則，例如最低作業系統版本、已開啟 BitLocker 或 FileVault、已開啟 Secure Boot、
已設定密碼，或 Defender for Endpoint 風險等級不超過某個上限。

每項原則都有**不合規時的動作**：

- **Mark device noncompliant** 是預設動作。它不能移除，但可以更改排程。排程設為 3 日，即使用者有 3 日寬限期，
  之後 Conditional Access 才會封鎖他們。
- 可選動作包括向使用者發送電郵、發送推送通知、遠端鎖定，以及加入淘汰清單（之後須由管理員從清單中淘汰裝置）。
- 排程範圍為 0 至 365 日。系統管理中心接受以四分之一日為單位。其他小數需要使用 Microsoft Graph。

兩項租用戶層級的**合規原則設定**位於 **Endpoint security > Device compliance > Compliance policy settings**：

| 設定 | 預設值 | 我的設定 |
| --- | --- | --- |
| Mark devices with no compliance policy assigned as | Compliant | 當 Conditional Access 要求合規後設為 **Not compliant**，以免未指派原則的裝置蒙混過關 |
| Compliance status validity period (days) | 30 | 除非有理由，否則保留 30。範圍為 1 至 120 |

如果把合規原則指派給使用者，Intune 會檢查該使用者註冊的每部裝置。指派給裝置群組仍然有助於報告和共用裝置。

### 設定檔與 Settings catalog

設定檔把設定推送到裝置：Wi-Fi、VPN、憑證、限制、瀏覽器設定等。**Settings catalog** 是我預設使用的設定檔類型。
它把可用設定集中在一個可搜尋的地方，你不用先找出合適的範本。部分 Settings catalog 未涵蓋的情境仍然有範本可用。

### 端點安全性

端點安全性原則是針對安全設定的精簡檢視，比一個龐大的設定檔更容易審閱。

| 平台 | 端點安全性原則類型 |
| --- | --- |
| Windows | 防毒、磁碟加密（BitLocker）、防火牆、端點偵測及回應、攻擊面縮減、App Control for Business、帳戶保護 |
| macOS | 防毒、磁碟加密（FileVault）、防火牆、端點偵測及回應 |
| Linux | 防毒、端點偵測及回應 |

不要同時在端點安全性原則、安全性基準和設定檔中設定同一項設定。Microsoft 的指引是避免這種重疊，
而根據我的經驗，結果是報告中出現衝突，需要有人逐一理順。

### Windows 更新

**更新通道（update ring）**把 Windows Update 用戶端原則套用到裝置群組，控制延遲期、期限、重新啟動行為和使用者體驗。
建立多個通道，例如試行和全面，並給試行通道較短的延遲期。

Intune 的 Windows 更新 API 與 Microsoft Graph 中另一套 Windows updates API 互相衝突。自動化時請只選其中一種方式。

### 應用程式

| 應用程式類型 | 備註 |
| --- | --- |
| **Win32** | 用 Microsoft Win32 Content Prep Tool（`IntuneWinAppUtil.exe`）把安裝程式包裝成 `.intunewin` 檔案。支援偵測規則、需求和相依性。每個應用程式上限 30 GB。安裝程式必須能靜默執行 |
| **Microsoft Store 應用程式** | 按 Microsoft Store 項目加入應用程式。由發行者負責更新 |
| **企業營運（LOB）應用程式** | Windows 上載 `.msi`、`.msix` 或 `.appx`，macOS 上載 `.pkg`，iOS/iPadOS 上載 `.ipa`，Android 上載 `.apk` |
| **Managed Google Play** | 透過 Managed Google Play 連線核准和指派 Android 應用程式 |

Win32 應用程式透過 Intune management extension（IME）安裝，IME 每小時檢查一次新的 Win32 指派。
應用程式可指派為 **Required**（自動安裝）、**Available**（使用者從 Company Portal 安裝）或 **Uninstall**。

偵測規則是 Win32 失敗最常見的原因。如果它檢查錯誤的檔案、登錄機碼或 MSI 產品代碼，即使應用程式已安裝，
Intune 也會回報安裝失敗，或在每個週期都重新安裝。

### 應用程式保護原則

應用程式保護原則控制使用者在 Outlook、Teams 和 Edge 等受管理應用程式內可以如何處理工作資料：要求 PIN、
封鎖複製貼上到個人應用程式、封鎖另存到個人儲存空間，以及從應用程式抹除工作資料。Microsoft 發佈了一套分三個等級的
資料保護框架，Level 1 是企業基本保護。BYOD 從這裏開始，處理敏感資料的使用者再提高等級。

## 指派

指派決定誰或甚麼會收到原則。

- **群組。** 指派給 Microsoft Entra 使用者群組或裝置群組。試行用靜態群組，全面推出用動態群組。
- **包含與排除。** 排除優先。我為每項原則保留一個排除群組，以便快速把出問題的裝置抽出來。
- **指派篩選器。** 篩選器按作業系統版本、製造商、型號或擁有權等裝置屬性收窄指派，有包含和排除兩種模式，
  適用於受管理裝置和受管理應用程式。每個租用戶最多 200 個篩選器，每個篩選器最多 3,072 個字元。
  篩選器在裝置註冊或報到時評估，沒有額外延遲。動態群組則可能需要一段時間才更新成員。

以使用者或裝置為目標的陷阱：

- 指派給使用者的原則會跟隨該使用者到他註冊的每部裝置。指派給裝置群組的原則則不論誰登入都會套用。
- 共用和 kiosk 裝置通常沒有主要使用者。請用裝置群組或篩選器作為目標。
- 避免在同一項原則的包含和排除中混用使用者群組和裝置群組。從以使用者為目標的原則中排除裝置群組，
  視乎原則類型，行為可能與預期不同。請先在試行通道測試。

## 與 Conditional Access 整合

Conditional Access 是 Microsoft Entra ID 的功能（需要 P1 或 P2）。你可以在 Entra 系統管理中心或 Intune
系統管理中心設定它，兩者開啟的是同一個節點。請參閱
[Conditional Access in Intune](https://learn.microsoft.com/intune/intune-service/protect/conditional-access)。
基準原則如下：

1. 先建立並指派合規原則。確認至少有一部裝置合規。
2. 在 Microsoft Entra 系統管理中心為 **All users** 建立原則。排除緊急存取（break-glass）帳戶；
   如果使用 Microsoft Entra Connect，亦排除 Directory Synchronization Accounts 角色。
3. 目標設為 **All resources**，授與控制設為 **Require device to be marked as compliant**。
4. 把原則設為 **Report-only**（僅限報告模式）。檢視登入記錄和原則影響最少一星期。
5. 報告顯示沒有意外封鎖後，把原則切換為 **On**。

合規裝置控制不會封鎖 Intune 註冊本身，所以原則開啟後新裝置仍可註冊。有些機構會先用較寬鬆的原則：
要求合規裝置、Microsoft Entra hybrid joined 裝置或 MFA 其中之一。
[Zero Trust 頁面](/docs/cloud/azure/identity-security/zero-trust)說明這項原則如何與其他基準原則配合。

## 以 Microsoft Graph 自動化

Intune 透過 Microsoft Graph `deviceManagement` API 管理。使用這些 API 時，租用戶仍然需要 Intune 授權。
不支援個人 Microsoft 帳戶。

### 權限

| 工作 | 最小權限 | 委派 | 應用程式 |
| --- | --- | --- | --- |
| 列出受管理裝置 | `DeviceManagementManagedDevices.Read.All` | 是 | 是 |
| 同步或淘汰等裝置動作 | `DeviceManagementManagedDevices.PrivilegedOperations.All` | 是 | 是 |
| 讀取合規和設定原則 | `DeviceManagementConfiguration.Read.All` | 是 | 是 |
| 建立或更改合規和設定原則 | `DeviceManagementConfiguration.ReadWrite.All` | 是 | 是 |
| 管理應用程式 | `DeviceManagementApps.ReadWrite.All` | 是 | 是 |

管理員以互動方式執行指令碼時用委派權限。無人值守的工作用應用程式權限，配合只具備該工作所需權限的
app registration，並使用憑證而不是 client secret。設定方法見
[App registration](/docs/cloud/azure/identity-security/app-registration)。

### 列出受管理裝置

```bash
# Placeholder token. Get a real one with MSAL or Azure CLI. Never commit tokens.
TOKEN="<access-token>"

curl -s \
  -H "Authorization: Bearer $TOKEN" \
  "https://graph.microsoft.com/v1.0/deviceManagement/managedDevices"
```

回應會分頁。請一直跟隨 `@odata.nextLink`，直至它不再出現。

### Microsoft Graph PowerShell

```powershell
# Requires the Microsoft.Graph.DeviceManagement module.
Connect-MgGraph -Scopes "DeviceManagementManagedDevices.Read.All" -NoWelcome

$properties = "id,deviceName,operatingSystem,osVersion,complianceState,lastSyncDateTime,userPrincipalName"
$devices = Get-MgDeviceManagementManagedDevice -All -Property $properties

# Devices that are not compliant.
$devices |
    Where-Object { $_.ComplianceState -ne "compliant" } |
    Sort-Object LastSyncDateTime |
    Select-Object DeviceName, OperatingSystem, OsVersion, ComplianceState, LastSyncDateTime, UserPrincipalName |
    Format-Table -AutoSize

# Devices that have not synced for 30 days.
$cutoff = (Get-Date).AddDays(-30)
$devices |
    Where-Object { $_.LastSyncDateTime -lt $cutoff } |
    Select-Object DeviceName, UserPrincipalName, LastSyncDateTime

Disconnect-MgGraph
```

### 建立並指派合規原則

以下是 Windows 合規原則的請求內容。請儲存為 `windows-compliance.json`。

```json
{
  "@odata.type": "#microsoft.graph.windows10CompliancePolicy",
  "displayName": "WIN - Compliance - Baseline",
  "description": "BitLocker, Secure Boot, code integrity and minimum OS build",
  "passwordRequired": true,
  "passwordMinimumLength": 8,
  "osMinimumVersion": "10.0.22631",
  "bitLockerEnabled": true,
  "secureBootEnabled": true,
  "codeIntegrityEnabled": true,
  "storageRequireEncryption": true,
  "scheduledActionsForRule": [
    {
      "ruleName": "PasswordRequired",
      "scheduledActionConfigurations": [
        {
          "actionType": "block",
          "gracePeriodHours": 72,
          "notificationTemplateId": "",
          "notificationMessageCCList": []
        }
      ]
    }
  ]
}
```

屬性名稱來自 v1.0 的 `windows10CompliancePolicy` 參考文件。`scheduledActionsForRule` 區塊設定「標記為不合規」動作，
寬限期為 72 小時。`scheduledActionsForRule` 是 v1.0
[deviceCompliancePolicy 資源](https://learn.microsoft.com/graph/api/resources/intune-deviceconfig-devicecompliancepolicy?view=graph-rest-1.0)
中有文件記載的關聯。該頁面指建立個別平台的合規原則時它是必要屬性，但 v1.0 的建立範例沒有包含它。
我未核實服務會否拒絕沒有它的建立要求，所以請先在實驗租用戶測試。`osMinimumVersion` 是範例值，請按你自己的基準設定。

```powershell
Connect-MgGraph -Scopes "DeviceManagementConfiguration.ReadWrite.All" -NoWelcome

$body = Get-Content -Path ".\windows-compliance.json" -Raw
$policy = Invoke-MgGraphRequest -Method POST `
    -Uri "https://graph.microsoft.com/v1.0/deviceManagement/deviceCompliancePolicies" `
    -Body $body -ContentType "application/json"

# Assign the policy to a pilot group. Placeholder group object ID.
$assignment = @{
    assignments = @(
        @{
            "@odata.type" = "#microsoft.graph.deviceCompliancePolicyAssignment"
            target        = @{
                "@odata.type" = "#microsoft.graph.groupAssignmentTarget"
                groupId       = "00000000-0000-0000-0000-000000000000"
            }
        }
    )
} | ConvertTo-Json -Depth 5

Invoke-MgGraphRequest -Method POST `
    -Uri "https://graph.microsoft.com/v1.0/deviceManagement/deviceCompliancePolicies/$($policy.id)/assign" `
    -Body $assignment -ContentType "application/json"

Disconnect-MgGraph
```

### 用 Python 配合 app registration

```python
"""List Intune managed devices with application permissions.

Needs DeviceManagementManagedDevices.Read.All (application) with admin consent.
Placeholder IDs only. Prefer a certificate credential over a client secret in production.
"""
import os

import msal
import requests

TENANT_ID = "00000000-0000-0000-0000-000000000000"
CLIENT_ID = "00000000-0000-0000-0000-000000000000"
GRAPH = "https://graph.microsoft.com/v1.0"


def get_token() -> str:
    app = msal.ConfidentialClientApplication(
        CLIENT_ID,
        authority=f"https://login.microsoftonline.com/{TENANT_ID}",
        client_credential=os.environ["INTUNE_CLIENT_SECRET"],
    )
    result = app.acquire_token_for_client(scopes=["https://graph.microsoft.com/.default"])
    if "access_token" not in result:
        raise RuntimeError(result.get("error_description", "token request failed"))
    return result["access_token"]


def list_managed_devices() -> list[dict]:
    headers = {"Authorization": f"Bearer {get_token()}"}
    url = f"{GRAPH}/deviceManagement/managedDevices"
    devices: list[dict] = []
    while url:
        response = requests.get(url, headers=headers, timeout=30)
        response.raise_for_status()
        data = response.json()
        devices.extend(data.get("value", []))
        url = data.get("@odata.nextLink")
    return devices


if __name__ == "__main__":
    for device in list_managed_devices():
        print(device.get("deviceName"), device.get("operatingSystem"), device.get("complianceState"))
```

### 基礎架構即程式碼

官方的 `hashicorp/azurerm` 和 `hashicorp/azuread` Terraform provider 管理 Azure 資源和 Microsoft Entra 物件，
我在其中找不到 Intune 原則資源。以程式碼管理 Intune 的選擇有：

- 社群的 `deploymenttheory/microsoft365` Terraform provider，它呼叫 Microsoft Graph v1.0 和 beta。它屬社群級別，
  不是 Microsoft 或 HashiCorp 的產品，所以請鎖定版本，升級前先審閱變更。
- 用指令碼從 Graph 匯出原則為 JSON，存放在 Git，再在 pipeline 中用 `Invoke-MgGraphRequest` 套用。

無論用哪一種，都要把 Entra 群組和 Conditional Access 原則與 Intune 原則放在同一個審閱流程中，
因為一項合規變更就可能把使用者鎖在門外。

## 補救措施（Remediations）

Remediations 是成對的 PowerShell 指令碼，由 Intune 按排程在 Windows 裝置上執行。偵測指令碼先執行。
只有偵測指令碼以代碼 1 結束時，補救指令碼才會執行。

我核實過的需求：

- 使用者需要 Windows Enterprise E3 或 E5（包含在 Microsoft 365 F3、E3 和 E5 中）、Windows Education A3 或 A5
  （包含在 Microsoft 365 A3 和 A5 中），或 Windows VDA 每使用者授權。
- 裝置必須已註冊 Intune，並執行 Windows Enterprise、Professional 或 Education。
- 首次使用前，Intune Service Administrator 必須確認授權需求。
- 指令碼輸出上限為 2,048 個字元。如果啟用 **Enforce script signature check**，請把指令碼儲存為不含 BOM 的 UTF-8。
- 每個指令碼套件都有 **Run this script using the logged-on credentials** 和 **Run script in 64-bit PowerShell**
  選項。只有指令碼需要使用者內容時才開啟第一項。如果指令碼涉及 64 位元登錄路徑，請把第二項設為 Yes，其預設值為 No。

偵測指令碼。這個例子檢查 Windows Time 服務是否正在執行。

```powershell
# Detect: exit 1 when remediation is needed, exit 0 when the device is fine.
$serviceName = "W32Time"

try {
    $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if (-not $service) {
        # Service does not exist on this device: nothing to remediate.
        Write-Output "$serviceName not found, nothing to remediate"
        exit 0
    }
    if ($service.Status -ne "Running") {
        Write-Output "$serviceName is $($service.Status)"
        exit 1
    }
    Write-Output "$serviceName is running"
    exit 0
}
catch {
    Write-Output "Detection failed: $($_.Exception.Message)"
    exit 1
}
```

補救指令碼。

```powershell
# Remediate: start the service and set it to start automatically.
$serviceName = "W32Time"

try {
    Set-Service -Name $serviceName -StartupType Automatic -ErrorAction Stop
    Start-Service -Name $serviceName -ErrorAction Stop
    Write-Output "$serviceName started"
    exit 0
}
catch {
    Write-Output "Remediation failed: $($_.Exception.Message)"
    exit 1
}
```

輸出要簡短而有用。它會顯示在 Intune 報告中，也是補救失敗時你第一樣會看的東西。

## 推出計劃

| 通道 | 對象 | 啟用內容 | 完成準則 |
| --- | --- | --- | --- |
| 0. 實驗室 | IT 測試裝置 | 全部，包括合規原則和處於 Report-only 的 Conditional Access 原則 | 原則套用時沒有衝突、應用程式能安裝、裝置回報合規 |
| 1. 試行 | IT 人員和各部門少數自願者 | 註冊、合規、設定、端點安全性、試行更新通道 | 一至兩星期內沒有意外封鎖或應用程式故障 |
| 2. 早期採用者 | 約 10% 使用者，涵蓋各平台 | 相同原則，加上 BYOD 的應用程式保護 | 服務台個案維持在低水平，Report-only 沒有顯示意外封鎖 |
| 3. 全面 | 所有人 | 全面更新通道、Conditional Access 切換為 On、「no compliance policy」設為 Not compliant | 合規率穩定，已測試 break-glass 帳戶 |

在第 2 個通道之前先做好溝通。使用者需要知道 Company Portal 應用程式為何要求註冊，以及 IT 在個人裝置上能看到和不能看到甚麼。

## 疑難排解與陷阱

| 症狀 | 可能原因 | 解決方法 |
| --- | --- | --- |
| 裝置已註冊，但 Conditional Access 說不合規 | 尚未評估合規、使用者從另一個裝置記錄登入，或瀏覽器沒有傳遞裝置身分 | 從 Company Portal 或系統管理中心同步裝置，檢查 Entra ID 中的裝置與 Intune 記錄是否一致，使用支援的瀏覽器或以裝置憑證登入 |
| 所有 Apple 裝置停止報到 | Apple MDM 推送憑證已過期 | 在 30 日寬限期內用同一個 Apple ID 續期。不要讓寬限期耗盡 |
| 使用者無法註冊 | 註冊限制封鎖了平台或擁有權、已達裝置數量上限、缺少授權，或使用者不在 MDM 使用者範圍內 | 檢查註冊失敗原因、限制的優先次序和使用者的授權 |
| 同一部機器出現重複裝置 | 裝置重新安裝映像或重新註冊時沒有移除舊記錄 | 在 Intune 使用裝置清理規則，並在 Entra ID 另行清理過時的裝置物件 |
| 原則變更沒有到達裝置 | 報到間隔。註冊後裝置會頻密報到，之後約每 8 小時一次 | 觸發同步。群組變更後移除設定可能需要 7 小時或更長時間 |
| Win32 應用程式顯示失敗但其實已安裝，或每個週期都重新安裝 | 偵測規則錯誤 | 修正偵測規則，使其與安裝程式寫入的內容完全吻合 |
| 設定顯示衝突 | 同一項設定在兩項原則中有不同的值 | 每項設定只放在一種原則類型中。用逐項設定報告找出另一項原則 |
| 自動化從 Graph 收到 403 | 缺少權限、未獲管理員同意，或權限類型錯誤 | 對照上表檢查權杖的 `roles`（應用程式）或 `scp`（委派）宣告 |

## 檢查清單

- [ ] MDM 授權單位設為 Intune、已指派授權、具備 Entra ID P1 或 P2
- [ ] MDM 使用者範圍設為試行群組，已檢視 Windows BYOD 的 MAM 使用者範圍
- [ ] 以共用郵箱建立 Apple MDM 推送憑證，續期日期已放入團隊日曆
- [ ] 已用 Microsoft Entra 帳戶連接 Managed Google Play
- [ ] 如果不支援個人 Windows 註冊，註冊限制已將其封鎖
- [ ] 每個平台都有合規原則，寬限期與支援流程相符
- [ ] 在 Conditional Access 上線前，把「Mark devices with no compliance policy assigned as」設為 Not compliant
- [ ] Settings catalog 和端點安全性原則沒有重疊設定
- [ ] 試行和全面更新通道
- [ ] Win32 應用程式的偵測規則已測試
- [ ] BYOD 手機的應用程式保護原則
- [ ] Conditional Access「require compliant device」已在 Report-only 中測試，break-glass 帳戶已排除並測試
- [ ] Graph 自動化使用最小權限、以憑證驗證的 app registration
- [ ] 已排定裝置清理規則和 Entra 過時裝置清理

## 參考資料

- [What is Microsoft Intune?](https://learn.microsoft.com/en-us/intune/fundamentals/what-is-intune)
- [Supported operating systems and browsers in Intune](https://learn.microsoft.com/en-us/intune/fundamentals/ref-supported-platforms)
- [Microsoft Intune licensing](https://learn.microsoft.com/en-us/intune/fundamentals/licensing)
- [Set the mobile device management authority](https://learn.microsoft.com/en-us/intune/fundamentals/setup-mdm-authority)
- [Enroll devices in Microsoft Intune](https://learn.microsoft.com/en-us/intune/device-enrollment/enroll-devices)
- [Enable Windows automatic enrollment](https://learn.microsoft.com/en-us/intune/device-enrollment/windows/enable-automatic-mdm)
- [Enrollment restrictions](https://learn.microsoft.com/en-us/intune/device-enrollment/restrictions)
- [Get an Apple MDM push certificate](https://learn.microsoft.com/en-us/intune/device-enrollment/apple/create-mdm-push-certificate)
- [Set up automated device enrollment for iOS/iPadOS](https://learn.microsoft.com/en-us/intune/device-enrollment/apple/setup-automated-ios)
- [Connect Intune to Managed Google Play](https://learn.microsoft.com/en-us/intune/device-enrollment/android/connect-managed-google-play)
- [Windows Autopilot overview](https://learn.microsoft.com/en-us/autopilot/overview)
- [Device compliance policies in Intune](https://learn.microsoft.com/en-us/intune/device-security/compliance/overview)
- [deviceCompliancePolicy resource type](https://learn.microsoft.com/graph/api/resources/intune-deviceconfig-devicecompliancepolicy?view=graph-rest-1.0)
- [Configure actions for noncompliance](https://learn.microsoft.com/en-us/intune/device-security/compliance/configure-noncompliance-actions)
- [Settings catalog](https://learn.microsoft.com/en-us/intune/device-configuration/settings-catalog/)
- [Endpoint security policies](https://learn.microsoft.com/en-us/intune/device-security/endpoint-security-policies)
- [Windows update management in Intune](https://learn.microsoft.com/en-us/intune/device-updates/windows/)
- [Add apps to Intune](https://learn.microsoft.com/en-us/intune/app-management/deployment/)
- [Win32 app management](https://learn.microsoft.com/en-us/intune/app-management/deployment/win32)
- [Prepare a Win32 app for upload](https://learn.microsoft.com/en-us/intune/app-management/deployment/create-win32-package)
- [App protection policies overview](https://learn.microsoft.com/en-us/intune/app-management/protection/overview)
- [Assignment filters](https://learn.microsoft.com/en-us/intune/fundamentals/filters/overview)
- [Device compliance and Conditional Access in Intune](https://learn.microsoft.com/en-us/intune/device-security/conditional-access-integration/overview)
- [Require a compliant device for all users (Conditional Access)](https://learn.microsoft.com/en-us/entra/identity/conditional-access/policy-all-users-device-compliance)
- [Remediations](https://learn.microsoft.com/en-us/intune/device-management/tools/deploy-remediations)
- [Troubleshoot device profiles](https://learn.microsoft.com/en-us/intune/device-configuration/troubleshoot-device-profiles)
- [Wipe a device](https://learn.microsoft.com/en-us/intune/device-management/actions/wipe)
- [Intune in Microsoft Graph](https://learn.microsoft.com/en-us/graph/api/resources/intune-graph-overview?view=graph-rest-1.0)
- [List managedDevices](https://learn.microsoft.com/en-us/graph/api/intune-devices-manageddevice-list?view=graph-rest-1.0)
- [Create windows10CompliancePolicy](https://learn.microsoft.com/en-us/graph/api/intune-deviceconfig-windows10compliancepolicy-create?view=graph-rest-1.0)
- [Assign deviceCompliancePolicy](https://learn.microsoft.com/en-us/graph/api/intune-deviceconfig-devicecompliancepolicy-assign?view=graph-rest-1.0)
- [Get-MgDeviceManagementManagedDevice](https://learn.microsoft.com/en-us/powershell/module/microsoft.graph.devicemanagement/get-mgdevicemanagementmanageddevice?view=graph-powershell-1.0)
- [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference)
- [deploymenttheory/microsoft365 Terraform provider](https://registry.terraform.io/providers/deploymenttheory/microsoft365/latest)
