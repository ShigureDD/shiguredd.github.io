---
sidebar_position: 5
description: 為 Azure 開發者而寫的 Microsoft Entra ID（前稱 Azure Active Directory）實用指南，涵蓋租用戶、應用程式註冊、受控識別、RBAC、工作負載身分識別同盟、條件式存取、PIM、External ID、已淘汰工具及 IaC 範例。
author: ShigureDD
tags: [Azure, Entra ID, Identity, Security, RBAC]
keywords:
  - Microsoft Entra ID
  - Azure Active Directory
  - Azure AD
  - 受控識別
  - 應用程式註冊
  - 服務主體
  - DefaultAzureCredential
  - 工作負載身分識別同盟
  - 條件式存取
  - Privileged Identity Management
  - External ID
last_update:
  date: 2026/12/18 GMT+8
  author: ShigureDD
---

# Microsoft Entra ID

Microsoft Entra ID 是 Microsoft 的雲端身分識別與存取管理服務。每個 Azure 訂用帳戶、Microsoft 365 租用戶，以及你為登入而註冊的應用程式，背後都是它的目錄。只要你在 Azure 上部署任何東西，其實就已經在使用它。

本頁聚焦開發者及雲端工程師日常需要知道的內容：租用戶與應用程式如何建模、程式碼應該如何驗證（最好完全不用密鑰）、Azure RBAC 與 Entra 角色的分別，以及哪些舊工具已經淘汰。文中的事實與日期以 2026 年 12 月為準，官方來源請參閱[參考資料](#參考資料)。

## 從 Azure AD 到 Microsoft Entra ID

- Microsoft 於 2023 年 7 月 11 日公開宣布將 Azure Active Directory（Azure AD）更名為 **Microsoft Entra ID**。新名稱自 2023 年 8 月 15 日起陸續出現在 Microsoft 的產品介面，授權及服務方案的顯示名稱則於 2023 年 10 月 1 日更改（例如 Azure AD Premium P1 變成 Microsoft Entra ID P1）。
- 更名在技術上沒有任何改動：登入 URL、API、PowerShell cmdlet 名稱及 Microsoft Authentication Library（MSAL）都照常運作。你仍然會在較舊的文件、SDK 名稱及 Terraform provider 中看到「Azure AD」或 `AzureAD`。
- Microsoft Entra 現在是一個**產品家族**。Entra ID 是核心目錄，相關產品包括 Microsoft Entra ID Governance、ID Protection、External ID、Verified ID、Workload ID、Private Access、Internet Access、Domain Services 及 Agent ID，其中幾項包含在 Microsoft Entra Suite 授權之中。

## 核心概念

| 概念 | 是甚麼 | 開發者重點 |
| --- | --- | --- |
| **租用戶（Tenant）** | 為單一組織而設的專屬 Entra ID 執行個體，以租用戶 ID（GUID，例如 `00000000-0000-0000-0000-000000000000`）及預設網域（例如 `contoso.onmicrosoft.com`）識別。 | 權杖由租用戶簽發。大部分 SDK 及 CLI 呼叫都需要租用戶 ID。 |
| **訂用帳戶（Subscription）** | Azure 資源的計費及資源容器。每個訂用帳戶只信任一個租用戶作為身分識別來源。 | 一個租用戶可擁有多個訂用帳戶；一個訂用帳戶不能同時信任多個租用戶。 |
| **管理群組（Management group）** | 位於訂用帳戶之上的容器，用於大規模套用 Azure Policy 及 RBAC。 | 在符合最小權限的前提下，於最高的範圍指派角色。 |
| **使用者（成員）** | 屬於你組織的帳戶。 | 給人使用，切勿當作自動化用的「服務帳戶」。 |
| **使用者（來賓）** | 透過 B2B 共同作業邀請的外部使用者，以其所屬身分識別提供者驗證。 | 來賓在目錄中顯示為 `UserType = Guest`。 |
| **安全性群組** | 用於授予資源及應用程式存取權的群組。 | 將角色指派給群組，而非個別使用者。 |
| **Microsoft 365 群組** | 附帶共用信箱、行事曆、SharePoint 網站等的群組。 | 亦可用於存取控制，但會附帶協作資源。 |
| **動態成員資格群組** | 根據使用者或裝置屬性的規則自動計算成員。 | 每位屬於該群組的唯一使用者都需要 Microsoft Entra ID P1。 |
| **裝置** | 已註冊、已加入或混合式加入的裝置。 | 裝置狀態可用於條件式存取原則。 |

```mermaid
flowchart TD
    T["Entra ID tenant (contoso.onmicrosoft.com)"] --> MG["Management group"]
    MG --> S1["Subscription A"]
    MG --> S2["Subscription B"]
    S1 --> RG["Resource group"]
    RG --> R["Resources (App Service, Storage, SQL ...)"]
    T --> U["Users, groups, devices"]
    T --> A["App registrations and service principals"]
```

## 應用程式註冊與企業應用程式

這是最多人混淆的部分，因為入口網站會在兩個地方顯示同一個應用程式。

- **應用程式註冊（App registration）= 應用程式物件（Application object）。** 它是你應用程式的全域定義，存在於其**主租用戶（home tenant）**。它包含用戶端 ID（應用程式 ID）、重新導向 URI、認證、應用程式要求的 API 權限，以及它公開的範圍（scope）或應用程式角色。
- **企業應用程式（Enterprise application）= 服務主體（Service principal）。** 它是應用程式在某個特定租用戶內的本地代表。角色指派、同意授權、使用者指派及登入記錄都附加在服務主體上。在入口網站註冊應用程式時，Entra ID 會在主租用戶同時建立應用程式物件及服務主體；若透過 Microsoft Graph 建立應用程式，建立服務主體則是另一個獨立步驟。
- **多租用戶**應用程式只有一個應用程式物件（在主租用戶），但在**每一個**同意使用它的租用戶中都有一個服務主體。**單一租用戶**應用程式（登入對象為 `AzureADMyOrg`）只接受其主租用戶的帳戶。

```mermaid
flowchart LR
    subgraph Home["Home tenant (contoso)"]
        AO["Application object (app registration, client ID)"]
        SP1["Service principal (enterprise app)"]
    end
    subgraph Fabrikam["Customer tenant (fabrikam)"]
        SP2["Service principal (enterprise app)"]
    end
    AO -- "instantiated as" --> SP1
    AO -- "admin consent creates" --> SP2
```

### 應用程式的認證

| 認證 | 運作方式 | 建議 |
| --- | --- | --- |
| 用戶端密碼（Client secret） | 一個共用字串，類似密碼，有到期日。 | 生產環境應避免使用。容易外洩，忘記到期日更會導致服務中斷。 |
| 憑證（Certificate） | 應用程式證明自己持有私密金鑰。 | 比密碼好；金鑰應存放在 Azure Key Vault。 |
| 同盟身分識別認證（Federated identity credential） | 應用程式信任由外部 OpenID Connect（OIDC）簽發者（例如 GitHub Actions 或 Kubernetes）簽發的權杖。 | 在 Azure 以外執行的工作負載首選。沒有需要輪替的密鑰。 |
| 受控識別（Managed Identity） | Azure 為在 Azure 上執行的資源管理認證。 | 在 Azure 上執行的工作負載首選。 |

### 權限與同意

- **委派權限（Delegated permissions，即 scopes）**：應用程式**代表已登入的使用者**行事。實際存取權是應用程式權限與使用者本身權限的交集。
- **應用程式權限（Application permissions，即 app roles）**：應用程式**以自己的身分**行事，沒有使用者在場，例如常駐程式或背景工作。這類權限一定需要**系統管理員同意**。
- **系統管理員同意（Admin consent）** 會為整個租用戶授予權限。部分委派權限亦需要系統管理員同意；很多組織更會完全限制使用者自行同意。
- **重新導向 URI** 必須與應用程式在登入時送出的值完全相符，並須按平台（Web、單頁應用程式、行動及桌面）分別註冊。

## 受控識別（Managed Identity）

受控識別是 Azure 為 Azure 資源在 Entra ID 中管理的身分識別。你的程式碼從平台上的本地端點取得權杖，因此**程式碼及設定中都沒有密鑰**，而且受控識別不會額外收費。

| | 系統指派（System-assigned） | 使用者指派（User-assigned） |
| --- | --- | --- |
| 建立方式 | 在資源（App Service、Function App、VM ...）上啟用 | 建立獨立的 `Microsoft.ManagedIdentity/userAssignedIdentities` 資源 |
| 生命週期 | 與資源綁定；資源刪除時自動刪除 | 獨立存在；資源刪除後仍然保留 |
| 共用 | 只供該資源使用 | 可附加到多個資源 |
| 適用情況 | 簡單的單一資源工作負載 | 部署前預先佈建存取權、多個執行個體共用同一身分識別、藍綠部署 |

以下是 [App Service](/docs/cloud/azure/app-service) Web 應用程式或 [Function App](/docs/cloud/azure/function-app-cron-job) 讀取 Blob 及密碼的典型做法：

1. 在應用程式上啟用系統指派的受控識別，或附加使用者指派的受控識別。
2. 在最窄的範圍授予該身分識別**資料平面**（data plane）角色，例如在儲存體帳戶或容器上授予 **Storage Blob Data Reader**，以及在金鑰保存庫上授予 **Key Vault Secrets User**（當保存庫使用 Azure RBAC 權限模型時）。
3. 在程式碼中，本機使用 `DefaultAzureCredential`，在 Azure 上則使用受控識別認證（見下文）。

```bash
# Enable a system-assigned identity on an App Service app and grant blob read access
az webapp identity assign --name my-app --resource-group my-app-rg

PRINCIPAL_ID=$(az webapp identity show --name my-app --resource-group my-app-rg --query principalId -o tsv)

az role assignment create \
  --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Storage Blob Data Reader" \
  --scope "/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/my-app-rg/providers/Microsoft.Storage/storageAccounts/myappstorage"
```

:::tip
Contributor 及 Owner 角色**不會**授予 Blob 資料或 Key Vault 密碼的存取權。資料存取需要 Storage Blob Data Reader 或 Key Vault Secrets User 等資料平面角色。角色指派可能需要幾分鐘才會生效。
:::

受控識別亦適用於 [Azure SQL](/docs/cloud/azure/azure-sql)（Entra 驗證）及 [API Management](/docs/cloud/azure/api-management-service)（以閘道的身分識別呼叫後端服務）。至於程式碼應該在哪裡執行，請參閱[選擇 Azure 運算服務](/docs/cloud/azure/choose-an-azure-compute-service)。

## Azure RBAC 與 Microsoft Entra 角色

兩套角色系統各自獨立，預設不會重疊。

| | Azure RBAC 角色 | Microsoft Entra 角色 |
| --- | --- | --- |
| 控制對象 | Azure 資源（VM、儲存體、資料庫、訂用帳戶） | 目錄物件（使用者、群組、應用程式、授權、網域） |
| 例子 | Owner、Contributor、Reader、User Access Administrator、Storage Blob Data Reader | Global Administrator、User Administrator、Application Administrator、Conditional Access Administrator |
| 範圍 | 管理群組、訂用帳戶、資源群組、資源 | 租用戶，或管理單位、單一應用程式 |
| 管理位置 | Azure 入口網站、`az role assignment`、ARM、Bicep、Terraform | Microsoft Entra 系統管理中心、Microsoft Graph |

- Global Administrator 預設沒有 Azure 資源的存取權。他們可以**提升存取權（elevate access）**，從而在租用戶所有訂用帳戶的根範圍（`/`）獲得 User Access Administrator。這只應用於復原，完成後應立即移除。
- Owner 及 User Access Administrator 可以指派 Azure 角色（包括 Owner），兩者都應視為特殊權限角色。

## 以 DefaultAzureCredential 從程式碼驗證

Azure Identity 程式庫（.NET 的 `Azure.Identity`、Python 的 `azure-identity`，以及 Java、JavaScript、Go 的對應套件）提供 `DefaultAzureCredential`。它是一條**認證鏈（credential chain）**，會依序嘗試多種認證類型，並使用第一個成功的認證。同一份程式碼因此可以在開發者的電腦上執行（使用你的 Azure CLI 或 IDE 登入），亦可以在 Azure 上執行（使用受控識別）。

### C# 範例

```csharp
// dotnet add package Azure.Identity
// dotnet add package Azure.Storage.Blobs
using Azure.Identity;
using Azure.Storage.Blobs;

var credential = new DefaultAzureCredential();

var blobService = new BlobServiceClient(
    new Uri("https://myappstorage.blob.core.windows.net"),
    credential);

var container = blobService.GetBlobContainerClient("reports");

await foreach (var blob in container.GetBlobsAsync())
{
    Console.WriteLine(blob.Name);
}
```

### Python 範例

```python
# pip install azure-identity azure-storage-blob
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient

credential = DefaultAzureCredential()

blob_service = BlobServiceClient(
    account_url="https://myappstorage.blob.core.windows.net",
    credential=credential,
)

container = blob_service.get_container_client("reports")
for blob in container.list_blobs():
    print(blob.name)
```

### 認證鏈的嘗試順序

.NET 官方文件列出的順序如下：

1. Environment 認證（環境變數中的服務主體資料）
2. Workload Identity 認證（例如 AKS 工作負載身分識別）
3. Managed Identity 認證
4. Visual Studio
5. Visual Studio Code（需要 `Azure.Identity.Broker` 套件）
6. Azure CLI
7. Azure PowerShell
8. Azure Developer CLI
9. 互動式瀏覽器（預設排除）
10. Broker（需要 `Azure.Identity.Broker` 套件）

Python 的順序幾乎相同，但第 4 步是共用權杖快取（Windows），而 Visual Studio Code 及 Broker 認證需要 `azure-identity-broker` 套件。請按你使用的語言及程式庫版本查閱官方的認證鏈文件。

### 生產環境建議

- `DefaultAzureCredential` 在開發時十分方便，但在生產環境中，它的後備（fallback）行為可能令錯誤變得緩慢或難以理解（例如受控識別缺失時，靜靜地改用另一種認證）。Microsoft 的最佳實務是**在生產環境使用確定性（deterministic）的認證**，例如 `ManagedIdentityCredential`。
- 若使用使用者指派的受控識別，請明確傳入其用戶端 ID：

```csharp
using Azure.Identity;

// Client ID of the user-assigned managed identity (placeholder)
var credential = new ManagedIdentityCredential(
    ManagedIdentityId.FromUserAssignedClientId("22222222-2222-2222-2222-222222222222"));
```

- 你亦可以用 `AZURE_TOKEN_CREDENTIALS` 環境變數收窄認證鏈：`prod` 只保留生產用認證（Environment、Workload Identity、Managed Identity），`dev` 只保留開發工具認證，或者直接指定單一認證名稱。在 .NET 中按名稱指定單一認證需要 Azure.Identity 1.15 或以上；Python 則由 azure-identity 1.23.0 起支援此環境變數。
- 認證只需建立**一次**並重複使用；程式庫會按認證執行個體快取權杖。

### 何時改用 MSAL

`DefaultAzureCredential` 用於從你自己的工作負載呼叫 Azure 服務。若你要建立**讓使用者登入**的應用程式（Web 應用程式、SPA、行動或桌面應用程式），或要代表使用者呼叫 Microsoft Graph，請使用 **Microsoft Authentication Library（MSAL）** 或 Microsoft.Identity.Web 等框架封裝。MSAL 取代了已淘汰的 ADAL 程式庫。

## 工作負載身分識別同盟（Workload identity federation）

工作負載身分識別同盟讓在 **Azure 以外**執行的軟件，可以用受信任 OIDC 簽發者的權杖換取 Entra ID 存取權杖。你需要在應用程式註冊或使用者指派的受控識別上設定**同盟身分識別認證**（簽發者 + 主體 + 對象），任何地方都不用儲存用戶端密碼。每個應用程式註冊或使用者指派的受控識別最多只可以有 20 個同盟身分識別認證。

### GitHub Actions

```mermaid
sequenceDiagram
    participant GH as GitHub Actions job
    participant GHO as GitHub OIDC provider
    participant Entra as Microsoft Entra ID
    participant Azure as Azure Resource Manager
    GH->>GHO: Request OIDC token (permissions id-token write)
    GHO-->>GH: JWT (iss token.actions.githubusercontent.com, sub repo:...)
    GH->>Entra: Exchange JWT for access token (audience api://AzureADTokenExchange)
    Entra->>Entra: Match issuer, subject, audience against federated credential
    Entra-->>GH: Entra ID access token
    GH->>Azure: Deploy with access token
```

GitHub 的同盟認證設定值：

- **簽發者（Issuer）**：`https://token.actions.githubusercontent.com`
- **對象（Audience）**：`api://AzureADTokenExchange`（預設值）
- **主體（Subject）**，視乎你想信任甚麼，例如：
  - `repo:my-org/my-app:environment:production`
  - `repo:my-org/my-app:ref:refs/heads/main`
  - `repo:my-org/my-app:pull_request`

:::warning
GitHub 已更改 2026 年 7 月 15 日之後建立的儲存庫的預設主體格式：新儲存庫使用包含擁有者及儲存庫 ID 的不可變格式，例如 `repo:OWNER@OWNER-ID/REPO@REPO-ID:ref:refs/heads/main`。較舊的儲存庫會保留原有格式，除非組織或儲存庫選擇加入；而重新命名或轉移的儲存庫則會改用新格式。建立同盟認證前，請先查看實際權杖中的主體（或 GitHub 文件），否則權杖交換會因主體不符而失敗。
:::

工作流程範例：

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
    environment: production
    steps:
      - uses: actions/checkout@v4

      - name: Azure login (OIDC, no secret)
        uses: azure/login@v3
        with:
          client-id: ${{ vars.AZURE_CLIENT_ID }}
          tenant-id: 00000000-0000-0000-0000-000000000000
          subscription-id: 11111111-1111-1111-1111-111111111111

      - name: Deploy
        run: az webapp deploy --name my-app --resource-group my-app-rg --src-path ./app.zip
```

用戶端 ID、租用戶 ID 及訂用帳戶 ID 都是識別碼而非密鑰，但很多團隊為方便起見仍會把它們存為儲存庫變數或密碼。只授予同盟身分識別流水線所需的 Azure 角色，並使用最窄的範圍。

### AKS 工作負載身分識別

在 Azure Kubernetes Service 上，**Microsoft Entra Workload ID** 使用相同機制：叢集的 OIDC 簽發者為 Kubernetes 服務帳戶權杖簽章，而使用者指派的受控識別（或應用程式註冊）上的同盟身分識別認證會信任 `system:serviceaccount:my-namespace:my-service-account` 之類的主體。Pod 之後使用 Workload Identity 認證，而它已包含在 `DefaultAzureCredential` 之中。仍在使用較舊 Microsoft Entra pod-managed identity 的叢集，有官方文件說明如何遷移到 Workload ID。

## 條件式存取（Conditional Access）、MFA 與通行密鑰

- **條件式存取**是 Entra ID 的原則引擎：「若某使用者或工作負載，從某位置或裝置登入某應用程式，則要求 MFA、合規裝置，或直接封鎖」。它需要 Microsoft Entra ID P1（Microsoft 365 Business Premium 亦包含）。以風險為基礎的原則（登入風險、使用者風險）則需要 Microsoft Entra ID P2（ID Protection）。
- **安全性預設值（Security defaults）** 為沒有條件式存取的租用戶提供免費的基本保護（MFA 註冊、封鎖舊版驗證等）。2019 年 10 月 22 日或之後建立的租用戶預設啟用。若改用條件式存取，便需要停用安全性預設值，並以原則重新建立相關保護。

### Azure 強制 MFA

Microsoft 正分階段為 Azure 管理操作強制執行 MFA：

| 階段 | 開始時間 | 需要 MFA 的範圍 |
| --- | --- | --- |
| 第 1 階段 | 2024 年 10 月（Microsoft 365 系統管理中心由 2025 年 2 月起） | Azure 入口網站、Microsoft Entra 系統管理中心及 Microsoft Intune 系統管理中心的建立、讀取、更新及刪除操作 |
| 第 2 階段 | 2025 年 10 月 1 日起逐步推出 | 透過 Azure CLI、Azure PowerShell、Azure 行動應用程式、IaC 工具、REST API（控制平面）及 Azure SDK 進行的建立、更新及刪除操作；讀取操作不受影響 |

- 租用戶可申請將第 2 階段的強制執行延後至 2026 年 7 月 1 日，因此截至 2026 年 12 月，你應假設強制執行已經生效。
- **工作負載身分識別（受控識別及服務主體）不受影響。** 在指令碼或流水線中充當「服務帳戶」的使用者帳戶必須完成 MFA，因此應遷移到受控識別或工作負載身分識別同盟。
- 緊急存取（break-glass）帳戶同樣必須符合 MFA 要求。Microsoft 建議為這些帳戶使用通行密鑰（FIDO2）或憑證式驗證等防網絡釣魚的方法。
- 資源擁有者密碼認證（ROPC）流程無法滿足 MFA，因此以使用者名稱及密碼登入的指令碼將會失效。

### 通行密鑰與防網絡釣魚 MFA

通行密鑰（FIDO2）、Windows Hello for Business 及憑證式驗證都屬於**防網絡釣魚**（phishing-resistant）的方法。條件式存取的**驗證強度**（authentication strengths）讓你可以為敏感應用程式或系統管理員強制要求這些方法，而不是接受 SMS 等任何 MFA 方法。

## Privileged Identity Management（PIM）

PIM（屬於 Microsoft Entra ID Governance）移除常設的系統管理員權限：

- **即時**（Just-in-time）啟用：使用者只是*符合資格*擔任某角色，有需要時才啟用。
- 設有開始及結束日期的**限時**指派。
- **核准**及**理由**要求，以及啟用時要求 MFA。
- 通知、稽核記錄及**存取權檢閱（access reviews）**，移除不再需要的指派。

PIM 涵蓋 Microsoft Entra 角色及 Azure 資源角色（以及群組成員資格）。它需要 Microsoft Entra ID P2、Microsoft Entra ID Governance，或包含它們的組合（例如 Microsoft Entra Suite）。

## External ID：B2B、客戶與 Azure AD B2C

Microsoft Entra External ID 是外部身分識別的總稱，有兩種租用戶設定：

- **員工租用戶（Workforce tenant，B2B 共同作業）**：將合作夥伴及供應商以來賓身分邀請到你的一般租用戶，讓他們以自己的身分識別存取你的應用程式及資源。
- **外部租用戶（External tenant，CIAM）**：獨立的租用戶設定，供消費者及企業客戶註冊及登入你的應用程式，支援自助註冊、品牌自訂及社交身分識別提供者。

**Azure AD B2C 狀態：** 自 2025 年 5 月 1 日起，新客戶已無法購買 Azure AD B2C。現有客戶可以繼續使用，Microsoft 表示會支援至少到 2030 年 5 月。B2C P2 層級已於 2026 年 3 月 15 日停止提供。新的 CIAM 專案應從 Microsoft Entra External ID 開始。

## 授權一覽

以下只是簡化摘要，並非價格指南。最新詳情請查閱官方的 Microsoft Entra 方案與價格頁面及授權文件。

| 版本 | 主要功能（摘要） |
| --- | --- |
| Microsoft Entra ID Free | 使用者、群組、應用程式註冊、SSO、受控識別、Azure RBAC、安全性預設值 |
| Microsoft Entra ID P1 | 加入條件式存取、動態成員資格群組、混合式身分識別功能等 |
| Microsoft Entra ID P2 | 加入 ID Protection（以風險為基礎的條件式存取）、PIM 及存取權檢閱 |
| Microsoft Entra ID Governance | 在 P1 或 P2 之上的進階治理：生命週期工作流程、權利管理、PIM、存取權檢閱 |
| Microsoft Entra Suite | 以單一授權包含 Private Access、Internet Access、ID Governance、ID Protection 及 Verified ID 進階功能 |

客戶用的 External ID 採用獨立的用量計費模式。工作負載身分識別的進階功能則透過 Microsoft Entra Workload ID 另行授權。

## 已淘汰及已棄用的工具

| 舊項目 | 狀態（截至 2026 年 12 月） | 替代方案 |
| --- | --- | --- |
| Azure AD Graph API（`graph.windows.net`） | 自 2024 年 8 月 31 日起封鎖新應用程式；延長存取已於 2025 年 8 月 31 日結束，API 已淘汰 | Microsoft Graph（`graph.microsoft.com`） |
| MSOnline PowerShell 模組 | 2024 年 3 月 30 日棄用；2025 年 3 月 30 日終止支援；於 2025 年 4 月至 5 月下旬期間淘汰 | Microsoft Graph PowerShell SDK 或 Microsoft Entra PowerShell |
| AzureAD 及 AzureAD-Preview PowerShell 模組 | 2024 年 3 月 30 日棄用；2025 年 3 月 30 日終止支援；2025 年 10 月中旬開始淘汰 | Microsoft Graph PowerShell SDK 或 Microsoft Entra PowerShell |
| ADAL（Azure AD Authentication Library） | 自 2020 年 6 月 30 日起沒有新功能；包括安全性修正在內的所有支援已於 2023 年 6 月 30 日結束 | MSAL |

若你仍有舊指令碼，Microsoft 文件中的 cmdlet 對照表列出了每個 MSOnline 及 AzureAD cmdlet 的替代品。例如列出使用者：

```powershell
# Before (MSOnline, retired)
# Connect-MsolService
# Get-MsolUser -All

# After (Microsoft Graph PowerShell SDK)
Install-Module Microsoft.Graph -Scope CurrentUser
Connect-MgGraph -Scopes "User.Read.All" -TenantId "00000000-0000-0000-0000-000000000000"
Get-MgUser -All -Property "displayName,userPrincipalName,accountEnabled" |
    Select-Object DisplayName, UserPrincipalName, AccountEnabled
```

Microsoft Entra PowerShell 亦為舊有 AzureAD 指令碼提供相容模式（`Enable-EntraAzureADAlias`），有助遷移。請一律要求可行的最小權限 Graph 權限；若只是列出基本使用者資料，`User.ReadBasic.All` 的權限比 `User.Read.All` 低。

## 基礎結構即程式碼範例（Terraform）

以下 Terraform 只作**示範用途**，並未在實際訂用帳戶上以 `terraform plan` 驗證。它假設使用 azurerm provider v5.x 及 azuread provider v3.x；請查閱你所用版本的 provider 文件，因為參數名稱會在主要版本之間改變（例如 v5 的 `azurerm_federated_identity_credential` 使用 `user_assigned_identity_id`）。

它會建立：

- 一個供應用程式使用的使用者指派受控識別，並在儲存體帳戶上授予 Storage Blob Data Reader；
- 一個同盟身分識別認證，讓 GitHub Actions 無需密鑰即可以該身分識別部署；
- 另一個選擇：附帶同盟認證的應用程式註冊及服務主體（若你偏好應用程式註冊而非受控識別）。

```hcl
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.0"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.0"
    }
  }
}

provider "azurerm" {
  features {}
  subscription_id = "11111111-1111-1111-1111-111111111111"
}

provider "azuread" {
  tenant_id = "00000000-0000-0000-0000-000000000000"
}

data "azurerm_resource_group" "app" {
  name = "my-app-rg"
}

data "azurerm_storage_account" "app" {
  name                = "myappstorage"
  resource_group_name = data.azurerm_resource_group.app.name
}

# Option A: user-assigned managed identity
resource "azurerm_user_assigned_identity" "app" {
  name                = "my-app-identity"
  resource_group_name = data.azurerm_resource_group.app.name
  location            = data.azurerm_resource_group.app.location
}

resource "azurerm_role_assignment" "app_blob_reader" {
  scope                = data.azurerm_storage_account.app.id
  role_definition_name = "Storage Blob Data Reader"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_federated_identity_credential" "github_main" {
  name                      = "github-main"
  user_assigned_identity_id = azurerm_user_assigned_identity.app.id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = "https://token.actions.githubusercontent.com"
  subject                   = "repo:my-org/my-app:ref:refs/heads/main"
}

# Option B: app registration and service principal
data "azuread_client_config" "current" {}

resource "azuread_application" "deploy" {
  display_name     = "my-app-deploy"
  owners           = [data.azuread_client_config.current.object_id]
  sign_in_audience = "AzureADMyOrg"
}

resource "azuread_service_principal" "deploy" {
  client_id = azuread_application.deploy.client_id
  owners    = [data.azuread_client_config.current.object_id]
}

resource "azuread_application_federated_identity_credential" "github_production" {
  application_id = azuread_application.deploy.id
  display_name   = "github-production"
  description    = "GitHub Actions production environment"
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "repo:my-org/my-app:environment:production"
}

output "app_identity_client_id" {
  value = azurerm_user_assigned_identity.app.client_id
}

output "deploy_app_client_id" {
  value = azuread_application.deploy.client_id
}
```

執行 Terraform 的身分識別需要建立角色指派的權限（例如在該範圍上擁有 Role Based Access Control Administrator 或 User Access Administrator），若使用選項 B，亦需要在 Entra ID 中建立應用程式的權限。

## 常見陷阱

- **混淆應用程式物件與服務主體。** Azure 角色應指派給服務主體（企業應用程式）的物件 ID，而非應用程式物件的 ID。使用 Azure CLI 時，配合 `--assignee-object-id` 及 `--assignee-principal-type ServicePrincipal` 可避免查找及歧義。
- **以為 Contributor 可以讀取資料。** 控制平面角色不會授予 Blob、佇列、資料表或 Key Vault 的資料存取權，需要另外加入對應的資料平面角色。
- **用戶端密碼到期。** 密碼過期是典型的生產環境事故。應優先使用受控識別或同盟認證；如必須使用密碼，請監控到期日。
- **以真人帳戶充當服務帳戶。** 在強制 MFA 之下，以使用者身分登入的指令碼及流水線會失效，應遷移到工作負載身分識別。
- **同盟認證主體不符。** 主體必須與權杖完全相符（分支、環境或 pull request 的分別，以及較新 GitHub 儲存庫的不可變格式）。
- **在生產環境依賴 `DefaultAzureCredential` 的後備機制。** 使用確定性的認證或 `AZURE_TOKEN_CREDENTIALS`，讓錯誤快速而清晰地浮現。
- **用錯使用者指派的受控識別。** 當資源有多個身分識別時，請明確傳入用戶端 ID，否則 SDK 可能選用系統指派的身分識別或直接失敗。
- **範圍過寬。** 為「先讓它運作」而在訂用帳戶範圍指派 Owner，是最常見的權限提升途徑。應把角色範圍限制在資源群組或資源。
- **呼叫已淘汰的 API。** 仍在使用 `graph.windows.net`、MSOnline、AzureAD 模組或 ADAL 的程式碼及指令碼需要遷移。
- **忽略角色指派的傳播時間。** 新的角色指派可能需要數分鐘才生效，應重試而非立即假設設定錯誤。

## 檢查清單

- [ ] 所有在 Azure 上執行的工作負載都使用受控識別；在支援 Entra 驗證的地方，應用程式設定中沒有連線字串或用戶端密碼。
- [ ] 流水線（GitHub Actions、Azure DevOps 及其他 CI）使用工作負載身分識別同盟，而非儲存的密鑰。
- [ ] 角色指派對人員使用群組、對資料存取使用資料平面角色，並使用最窄的範圍。
- [ ] 生產環境程式碼使用 `ManagedIdentityCredential`（或 `AZURE_TOKEN_CREDENTIALS=prod`），而非依賴完整的 `DefaultAzureCredential` 認證鏈。
- [ ] 條件式存取（或 Free 版的安全性預設值）強制執行 MFA；系統管理員使用防網絡釣魚的方法。
- [ ] 設有兩個緊急存取帳戶，適當地排除於原則之外，以通行密鑰或憑證保護，並受到監控。
- [ ] 特殊權限角色透過 PIM 以「符合資格」方式指派，而非永久指派，並定期進行存取權檢閱。
- [ ] 沒有指令碼使用 MSOnline、AzureAD PowerShell、Azure AD Graph 或 ADAL。
- [ ] 應用程式註冊都有擁有者、沒有未使用的認證，而且只有實際需要的權限。
- [ ] 新的客戶身分識別專案使用 Microsoft Entra External ID，而非 Azure AD B2C。

## 參考資料

- [New name for Azure Active Directory](https://learn.microsoft.com/en-us/entra/fundamentals/new-name)
- [What is Microsoft Entra?](https://learn.microsoft.com/en-us/entra/fundamentals/what-is-entra)
- [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
- [Microsoft Entra plans and pricing](https://www.microsoft.com/en-us/security/business/microsoft-entra-pricing)
- [Application and service principal objects in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity-platform/app-objects-and-service-principals)
- [What are managed identities for Azure resources?](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/overview)
- [Azure roles, Microsoft Entra roles, and classic subscription administrator roles](https://learn.microsoft.com/en-us/azure/role-based-access-control/rbac-and-directory-admin-roles)
- [Rules for dynamic membership groups](https://learn.microsoft.com/en-us/entra/identity/users/groups-dynamic-membership)
- [Credential chains in the Azure Identity library for .NET](https://learn.microsoft.com/en-us/dotnet/azure/sdk/authentication/credential-chains)
- [Credential chains in the Azure Identity library for Python](https://learn.microsoft.com/en-us/azure/developer/python/sdk/authentication/credential-chains)
- [Authentication best practices with the Azure Identity library for .NET](https://learn.microsoft.com/en-us/dotnet/azure/sdk/authentication/best-practices)
- [Configure an app to trust an external identity provider](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-create-trust)
- [Use GitHub Actions to connect to Azure with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [GitHub Docs: OpenID Connect reference](https://docs.github.com/en/actions/reference/security/oidc)
- [GitHub Docs: Configuring OpenID Connect in Azure](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure)
- [azure/login GitHub Action](https://github.com/Azure/login)
- [Use Microsoft Entra Workload ID with Azure Kubernetes Service](https://learn.microsoft.com/en-us/azure/aks/workload-identity-overview)
- [What is Conditional Access?](https://learn.microsoft.com/en-us/entra/identity/conditional-access/overview)
- [Security defaults in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults)
- [Mandatory Microsoft Entra multifactor authentication](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-mandatory-multifactor-authentication)
- [Manage emergency access accounts in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-emergency-access)
- [What is Privileged Identity Management?](https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-configure)
- [Microsoft Entra ID Governance licensing fundamentals](https://learn.microsoft.com/en-us/entra/id-governance/licensing-fundamentals)
- [External ID overview](https://learn.microsoft.com/en-us/entra/external-id/external-identities-overview)
- [What is Azure Active Directory B2C?](https://learn.microsoft.com/en-us/azure/active-directory-b2c/overview)
- [Azure AD B2C FAQ](https://learn.microsoft.com/en-us/azure/active-directory-b2c/faq)
- [Migrate your apps from Azure AD Graph to Microsoft Graph](https://learn.microsoft.com/en-us/graph/migrate-azure-ad-graph-overview)
- [Action required: MSOnline and AzureAD PowerShell retirement, 2025 info and resources](https://techcommunity.microsoft.com/blog/microsoft-entra-blog/action-required-msonline-and-azuread-powershell-retirement---2025-info-and-resou/4364991)
- [Important update: AzureAD PowerShell retirement](https://techcommunity.microsoft.com/blog/microsoft-entra-blog/important-update-azuread-powershell-retirement/4364989)
- [Find Azure AD and MSOnline cmdlets in Microsoft Graph PowerShell](https://learn.microsoft.com/en-us/powershell/microsoftgraph/azuread-msoline-cmdlet-map)
- [Microsoft Entra PowerShell overview](https://learn.microsoft.com/en-us/powershell/entra-powershell/overview)
- [List users (Microsoft Graph API)](https://learn.microsoft.com/en-us/graph/api/user-list)
- [Migrate applications to MSAL](https://learn.microsoft.com/en-us/entra/identity-platform/msal-migration)
- [Terraform azurerm provider: azurerm_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/federated_identity_credential)
- [Terraform azuread provider: azuread_application_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_federated_identity_credential)
