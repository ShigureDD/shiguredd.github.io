---
sidebar_position: 4
description: Bouncy Castle（BouncyCastle.Cryptography 2.x）在舊版 IIS 伺服器（Windows Server 2008 R2、2012、2012 R2）上能為 HTTPS 解決甚麼、不能解決甚麼；如何先嘗試 SChannel、一個會真正驗證憑證的 .NET Framework TLS 1.3 / 1.2 客戶端、CSR 與 PFX 工具，以及退場計劃。
author: ShigureDD
tags:
  - .net
  - C#
  - Security
  - TLS
  - IIS
keywords:
  - bouncy castle tls .net framework
  - BouncyCastle.Cryptography
  - BouncyCastle.Crypto.dll
  - tls 1.2 windows server 2008 r2
  - tls 1.3 windows server 2012 r2
  - SchUseStrongCrypto SystemDefaultTlsVersions
  - TlsClientProtocol DefaultTlsClient
  - iis https legacy server
last_update:
  date: 2026/12/21 GMT+8
  author: ShigureDD
---

# 在舊版 IIS 伺服器上用 Bouncy Castle 處理 HTTPS

一個跑在 Windows Server 2008 R2、2012 或 2012 R2 上的舊 ASP.NET 應用程式，某天呼叫合作夥伴 API、
支付閘道或雲端服務時開始失敗，錯誤訊息通常是「The request was aborted: Could not create SSL/TLS
secure channel.」。原因是對方現在要求 TLS 1.2 加上 ECDHE 金鑰交換和 AES-GCM，或者 TLS 1.3，而這些
伺服器上的 Windows TLS 堆疊（SChannel）不是預設關閉了，就是根本不支援。於是有人建議「用
BouncyCastle.Crypto 就好」，它是一個以受控 C# 寫成、不依賴 SChannel 的 TLS 函式庫。

本頁寫給在這類伺服器上維護 .NET Framework 4.x 應用程式的開發者，說明 Bouncy Castle 能解決甚麼、
不能解決甚麼，以及真的需要時如何安全地使用。工作次序是：**先嘗試 SChannel，只把仍然失敗的呼叫交給
Bouncy Castle，最後才搬離舊作業系統**（但一定要搬）。

## Bouncy Castle 能解決與不能解決的問題

| 情境 | Bouncy Castle 有幫助嗎？ | 原因，以及替代做法 |
| --- | --- | --- |
| 連入 IIS 網站繫結的 HTTPS | **不能** | HTTP.sys（核心模式）和 SChannel（在 LSASS 內）在任何受控程式碼執行之前已終結 TLS，受控函式庫無法插入 IIS 的 HTTPS 繫結。 |
| 確實需要以現代 TLS 提供連入 HTTPS | 間接而言，不能 | 在 IIS 前面終結 TLS：放在受支援主機上的反向代理（例如 [nginx](/docs/reverse-proxy/nginx)）、較新 Windows Server 上的 IIS Application Request Routing（ARR），或者雲端負載平衡器（Azure Application Gateway 或 Front Door、AWS ALB）。 |
| 應用程式碼發出的連出 HTTPS 呼叫 | **可以** | 在 `TcpClient` 串流上使用 Bouncy Castle TLS 客戶端。HTTP 要自己處理，詳見下文。 |
| 為 IIS 憑證產生金鑰對、CSR 和 PFX | **可以** | 做得到，但 `certreq.exe` 和 IIS 管理員本身已能原生完成，並把私密金鑰保存在 Windows 憑證存放區。 |

前端代理與 IIS 之間仍然是 HTTP，或者 SChannel 支援的舊 TLS。這一段要放在私有網絡內。

## 先嘗試 SChannel

這些伺服器上大部分「could not create SSL/TLS secure channel」錯誤是設定問題，而不是缺少功能。
在加入第二套 TLS 堆疊之前，先把設定修好。

### 檢查伺服器支援甚麼

截至 2026 年 12 月，根據 Microsoft 的 SChannel 文件（請按你的更新程度自行核實）：

| 作業系統 | TLS 1.2 | TLS 1.3 | 值得注意的加密套件缺口 |
| --- | --- | --- | --- |
| Windows Server 2008 R2 SP1 | 支援，但**預設關閉** | 不支援 | 沒有 ECDHE_RSA 配 AES-GCM（ECDHE_RSA 只能配 AES-CBC）。有 ECDHE_ECDSA 配 AES-GCM，但只在對方伺服器使用 ECDSA 憑證時才有用。KB3042058 加入了少數 RSA 和 DHE_RSA 的 GCM 套件（請在你的版本上核實）。 |
| Windows Server 2012 | 預設開啟 | 不支援 | 與 2008 R2 相同：沒有 ECDHE_RSA 配 AES-GCM，有 ECDHE_ECDSA 配 AES-GCM（只限 ECDSA 憑證），KB3042058 同樣適用（請核實）。 |
| Windows Server 2012 R2 | 預設開啟 | 不支援 | 沒有 ECDHE_RSA 配 AES-GCM。有 ECDHE_ECDSA 配 AES-GCM（只限 ECDSA 憑證）。DHE_RSA 配 AES-GCM 由較後的更新 KB2919355 加入（請核實）。 |
| Windows Server 2016 / 2019 | 預設開啟 | 不支援 | 有 ECDHE_RSA 配 AES-GCM。 |
| Windows Server 2022 及之後 | 預設開啟 | **支援** | SChannel 由此版本開始支援 TLS 1.3。 |

所以，如果對方使用 RSA 憑證，而且只接受 `TLS_ECDHE_RSA_WITH_AES_*_GCM_*` 或 TLS 1.3，那麼在 2008 R2、
2012 或 2012 R2 上改任何登錄值都沒有用。這種情況下，Bouncy Castle（或者放在較新主機上的代理）是在這台
機器上唯一的解決方法。如果對方仍接受其他 TLS 1.2 套件，只要把 SChannel 打開並讓 .NET 使用它就可以。

快速測試方法：完成以下設定後，在伺服器上用 PowerShell 3.0 或之後的版本（Windows Server 2012 及之後，
或已安裝 WMF 3.0 或之後版本的 2008 R2）對該端點執行 `Invoke-WebRequest -UseBasicParsing`。Windows Server
2008 R2 內附的是 PowerShell 2.0，沒有 `Invoke-WebRequest`，請改用 `WebClient`：

```powershell
# PowerShell 2.0, the default on Windows Server 2008 R2. 3072 is SecurityProtocolType.Tls12.
[Net.ServicePointManager]::SecurityProtocol = 3072
(New-Object Net.WebClient).DownloadString('https://api.example.com/v1/status')
```

兩種測試都經過 SChannel，所以能顯示作業系統是否可以完成交握，但不能證明你的應用程式也可以：PowerShell
有它自己的 .NET 預設值，你的應用程式的 `targetFramework` 和程式碼仍然有影響。PowerShell 2.0 執行於
.NET 2.0/3.5 執行階段，所以在安裝 .NET Framework 3.5 的 TLS 1.2 更新（見下文第 3 步）之前，`3072` 那一行
會失敗。

### 在 SChannel 啟用 TLS 1.2

Windows Server 2008 R2 SP1 的 SChannel 有 TLS 1.2，但預設停用。為客戶端和伺服器兩個角色都打開它，
然後重新開機。Windows Server 2012 及之後的版本已預設開啟 TLS 1.2，可以跳過這一步。

```powershell
# Run as Administrator, then reboot. Windows Server 2008 R2 SP1 only;
# 2012 and later already have TLS 1.2 enabled.
$base = 'HKLM:\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.2'
foreach ($side in 'Client', 'Server') {
    New-Item -Path "$base\$side" -Force | Out-Null
    New-ItemProperty -Path "$base\$side" -Name 'Enabled' -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path "$base\$side" -Name 'DisabledByDefault' -Value 0 -PropertyType DWord -Force | Out-Null
}
```

在 2008 R2 SP1 和 2012 上經 WinHTTP（而不是 .NET `HttpWebRequest`）呼叫 HTTPS 的應用程式，還需要安裝
KB3140245 的更新並設定 `DefaultSecureProtocols` 登錄值，才會預設提供 TLS 1.2。另外請安裝這台伺服器能取得的最後一批
累積更新，之後有好幾個修正都涉及 SChannel。

### 讓 .NET Framework 使用它

SChannel 提供 TLS 1.2 還不夠，.NET Framework 也要主動要求使用它。

1. **執行 .NET Framework 4.8**（最少 4.6.2）。4.8 是 2008 R2、2012 和 2012 R2 能安裝的最新版本；
   4.8.1 需要 Windows Server 2022 或之後的版本。
2. **以 4.7 或之後的版本為目標。** `targetFramework` 為 4.7 或以上時，`ServicePointManager.SecurityProtocol`
   預設為 `SystemDefault`，由作業系統決定，不改程式碼也能用上 TLS 1.2。ASP.NET 的對應設定是
   `web.config` 中的 `httpRuntime` 元素：

   ```xml
   <system.web>
     <compilation targetFramework="4.8" />
     <httpRuntime targetFramework="4.8" />
   </system.web>
   ```

   提高 `httpRuntime targetFramework` 不只是 TLS 開關：它也會關閉好幾項 ASP.NET 相容性（quirks）行為，
   例如請求驗證、編碼和非同步處理方面的行為。請為應用程式做回歸測試；如果暫時無法接受這些改動，就改用
   第 3 步的登錄值。

3. **設定 .NET 登錄值**，讓無法重新指定目標版本的應用程式也使用強式加密和作業系統預設的通訊協定。
   64 位元和 32 位元的機碼都要設定：

   ```powershell
   # Run as Administrator. Affects every .NET Framework 4.x app on the machine.
   foreach ($path in 'HKLM:\SOFTWARE\Microsoft\.NETFramework\v4.0.30319',
                     'HKLM:\SOFTWARE\WOW6432Node\Microsoft\.NETFramework\v4.0.30319') {
       New-ItemProperty -Path $path -Name 'SchUseStrongCrypto' -Value 1 -PropertyType DWord -Force | Out-Null
       New-ItemProperty -Path $path -Name 'SystemDefaultTlsVersions' -Value 1 -PropertyType DWord -Force | Out-Null
   }
   ```

   .NET Framework 3.5 的應用程式改為讀取 `v2.0.50727` 底下的同名值，但前提是已安裝 .NET Framework 3.5 的
   TLS 1.2 支援更新（2008 R2 SP1 為 KB3154518，2012 為 KB3154519，2012 R2 為 KB3154520；之後的 .NET Framework
   彙總更新已包含它）。按個別應用程式設定的對應方法是
   AppContext 開關 `Switch.System.Net.DontEnableSchUseStrongCrypto` 和
   `Switch.System.Net.DontEnableSystemDefaultTlsVersions`（設為 `false`），詳見參考資料中 Microsoft 的
   TLS 最佳做法頁面。

4. **新程式碼不要寫死通訊協定。** 在程式碼庫中搜尋 `SecurityProtocol =`；像 `SecurityProtocolType.Tls`
   這種舊寫法會把應用程式鎖死在 TLS 1.0，並蓋過以上所有設定。如果應用程式以 4.6.x 為目標而暫時無法
   重新指定，就以加入 TLS 1.2 的方式處理，而不是取代整個清單：

   ```csharp
   // Only for apps that target .NET Framework 4.6.x and cannot be retargeted yet.
   ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
   ```

如果完成以上步驟後呼叫成功，就到此為止，直接跳到本頁最後的退場計劃。如果交握仍因表格中的加密套件
缺口而失敗，請繼續閱讀。

## 選擇正確的套件

NuGet 上名字帶「BouncyCastle」的套件有好幾個，只有一個是現行版本。

| | 舊版套件 | 現行套件 |
| --- | --- | --- |
| NuGet ID | `BouncyCastle`（1.8.x，最後版本 1.8.9）、`BouncyCastle.Crypto.dll`、`Portable.BouncyCastle`（最後版本 1.9.0） | `BouncyCastle.Cryptography` |
| 截至 2026 年 12 月的狀態 | `BouncyCastle`：專案自己的舊套件，已在 nuget.org 標示為淘汰，改用 `BouncyCastle.Cryptography`。`BouncyCastle.Crypto.dll` 和 `Portable.BouncyCastle`：第三方上載或分支，無人維護。它們都不會再有安全修正。 | 由 Legion of the Bouncy Castle 維護 |
| 組件 | `BouncyCastle.Crypto.dll` | `BouncyCastle.Cryptography.dll` |
| TLS API | `Org.BouncyCastle.Crypto.Tls`，最高 TLS 1.2（1.8.x） | `Org.BouncyCastle.Tls`，支援 TLS 1.2 和 TLS 1.3 |
| 目標框架 | 視乎套件 | `net461`、`netstandard2.0`、`net6.0` |

大家說「BouncyCastle.Crypto」時，通常指的是舊的 `BouncyCastle.Crypto.dll` 組件。請改用
**`BouncyCastle.Cryptography`**。截至 2026 年 12 月，nuget.org 上的最新版本是 **2.7.0**（套件簽署日期
為 2026 年 7 月 30 日）。它的版本資訊列出了 TLS 1.3 的混合後量子金鑰交換（ML-KEM）、ML-DSA 和 SLH-DSA，
以及 ASN.1 解析器的強化。.NET Framework 4.6.2 至 4.8 的應用程式會使用其中的 `net461` 組建。

### 安裝

使用 `packages.config` 的專案，在套件管理員主控台執行：

```powershell
Install-Package BouncyCastle.Cryptography -Version 2.7.0
```

SDK 樣式或使用 PackageReference 的專案：

```xml
<PackageReference Include="BouncyCastle.Cryptography" Version="2.7.0" />
```

請在組建機器上還原套件，不要在舊伺服器上做。nuget.org 本身也要求 TLS 1.2，這是舊機器不應充當組建代理
的另一個原因。

### 從 1.8.x 套件遷移

- **先移除舊套件。** 兩個組件都在相同的 `Org.BouncyCastle.*` 命名空間定義型別，同時參考會出現型別不明確
  的錯誤（CS0433）。也要檢查間接參考：有些較舊的函式庫會引入 `BouncyCastle` 或 `Portable.BouncyCastle`。
- **TLS API 搬了位置，也改了設計。** `Org.BouncyCastle.Crypto.Tls` 變成 `Org.BouncyCastle.Tls`。加密功能
  現在經由 `TlsCrypto` 物件提供（`Org.BouncyCastle.Tls.Crypto.Impl.BC` 中的 `BcTlsCrypto`），所以
  `DefaultTlsClient` 的建構函式需要傳入它，而 `TlsAuthentication.NotifyServerCertificate` 現在收到的是
  `TlsServerCertificate`。舊的 TLS 程式碼無法直接編譯，請參照下面的範例移植。
- **2.0 也改動了其他 API。** 過時的成員已被移除，集合型別也改為泛型，所以非 TLS 的程式碼（憑證、PEM、
  PKCS#12）也可能出現編譯錯誤。請修正它們，不要為此鎖定舊套件。

## 用 Bouncy Castle TLS 客戶端發出 HTTPS 呼叫

在 .NET Framework 上，`HttpClient`、`HttpWebRequest` 和 `WebClient` 一律使用 SChannel，沒有任何開關可以
換成其他 TLS 堆疊。要用 Bouncy Castle，就要自己開 TCP 連線、用 `TlsClientProtocol` 完成 TLS 交握，再在
得到的串流上自行寫出 HTTP 請求。這條路徑要保持精簡：只用於 SChannel 連不上的端點，其他一切繼續用
`HttpClient`。

以下程式碼以 .NET Framework 4.6.2 或之後版本為目標，使用 C# 7.3 語法，並已針對 BouncyCastle.Cryptography
2.7.0（`net461` 組建）編譯。它分為三部分：客戶端設定、憑證驗證，以及一個最小的 HTTP/1.0 客戶端，它會拒絕無法證明完整的回應。

### 客戶端設定

`DefaultTlsClient` 提供合理的預設值。這個子類別把版本限制為 TLS 1.3 和 1.2、把加密套件限制為具前向保密的
AEAD 套件、送出 SNI，並接上真正的憑證驗證。

```csharp
using System.Collections.Generic;
using System.Text;
using Org.BouncyCastle.Tls;
using Org.BouncyCastle.Tls.Crypto;

namespace LegacyTls
{
    // TLS client settings for one connection: versions, SNI and server authentication.
    public sealed class ModernTlsClient : DefaultTlsClient
    {
        private readonly string _host;

        public ModernTlsClient(TlsCrypto crypto, string host)
            : base(crypto)
        {
            _host = host;
        }

        protected override ProtocolVersion[] GetSupportedVersions()
        {
            // Offer TLS 1.3 first and fall back to TLS 1.2. Nothing older.
            return ProtocolVersion.TLSv13.DownTo(ProtocolVersion.TLSv12);
        }

        protected override int[] GetSupportedCipherSuites()
        {
            // Forward secrecy and AEAD only. The base class default also offers
            // RSA key exchange and CBC suites, which most API gateways no longer need.
            return TlsUtilities.GetSupportedCipherSuites(Crypto, new[]
            {
                CipherSuite.TLS_AES_128_GCM_SHA256,
                CipherSuite.TLS_AES_256_GCM_SHA384,
                CipherSuite.TLS_CHACHA20_POLY1305_SHA256,
                CipherSuite.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
                CipherSuite.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
                CipherSuite.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
                CipherSuite.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
                CipherSuite.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
                CipherSuite.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
            });
        }

        protected override IList<ServerName> GetSniServerNames()
        {
            // SNI needs the ASCII (punycode) host name, see Uri.IdnHost.
            return new List<ServerName>
            {
                new ServerName(NameType.host_name, Encoding.ASCII.GetBytes(_host))
            };
        }

        public override TlsAuthentication GetAuthentication()
        {
            return new WindowsTrustAuthentication(_host);
        }
    }
}
```

如果某個合作夥伴端點回傳 `handshake_failure` 警示，它可能只提供這份清單以外的套件。放寬清單之前先查清楚
對方支援甚麼，也絕對不要為了消除錯誤而加入沒有前向保密的套件。

### 正確驗證伺服器憑證

:::warning
網上很多 Bouncy Castle TLS 範例的 `NotifyServerCertificate` 方法是空的。這等於接受**任何**憑證，網絡
路徑上的任何人都可以讀取和竄改流量。不要把這種程式碼放上正式環境。
:::

Bouncy Castle 不會替你檢查伺服器憑證。如果憑證鏈不受信任或名稱不符，`NotifyServerCertificate` 必須擲出
例外。下面的類別把憑證鏈交給 Windows 憑證存放區處理（與 SChannel 使用相同的根憑證和撤銷檢查），然後按
RFC 9525 用憑證的 subjectAltName DNS 項目比對主機名稱。

```csharp
using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Org.BouncyCastle.Asn1;
using Org.BouncyCastle.Asn1.X509;
using Org.BouncyCastle.Tls;
using Org.BouncyCastle.X509.Extension;
// System.Security.Cryptography.X509Certificates has types with the same names.
using BcCertificateRequest = Org.BouncyCastle.Tls.CertificateRequest;
using BcX509Certificate = Org.BouncyCastle.X509.X509Certificate;
using BcX509CertificateParser = Org.BouncyCastle.X509.X509CertificateParser;

namespace LegacyTls
{
    // Validates the server certificate chain against the Windows trust store
    // and checks the host name against the subjectAltName dNSName entries.
    public sealed class WindowsTrustAuthentication : TlsAuthentication
    {
        private const string ServerAuthOid = "1.3.6.1.5.5.7.3.1";
        private readonly string _host;

        public WindowsTrustAuthentication(string host)
        {
            _host = host;
        }

        public void NotifyServerCertificate(TlsServerCertificate serverCertificate)
        {
            Certificate chain = serverCertificate.Certificate;
            if (chain == null || chain.IsEmpty)
                throw new TlsFatalAlert(AlertDescription.bad_certificate);

            byte[] leafDer = chain.GetCertificateAt(0).GetEncoded();
            var intermediates = new List<X509Certificate2>();

            try
            {
                using (var leaf = new X509Certificate2(leafDer))
                using (var x509Chain = new X509Chain())
                {
                    X509ChainPolicy policy = x509Chain.ChainPolicy;
                    policy.RevocationMode = X509RevocationMode.Online;
                    policy.RevocationFlag = X509RevocationFlag.ExcludeRoot;
                    policy.UrlRetrievalTimeout = TimeSpan.FromSeconds(10);
                    policy.VerificationFlags = X509VerificationFlags.NoFlag;
                    policy.ApplicationPolicy.Add(new Oid(ServerAuthOid));

                    // Intermediates sent by the server help Windows build the path.
                    for (int i = 1; i < chain.Length; i++)
                    {
                        var intermediate = new X509Certificate2(chain.GetCertificateAt(i).GetEncoded());
                        intermediates.Add(intermediate);
                        policy.ExtraStore.Add(intermediate);
                    }

                    if (!x509Chain.Build(leaf))
                    {
                        string reasons = string.Join(", ",
                            x509Chain.ChainStatus.Select(s => s.Status.ToString()));
                        // Log reasons with your logger, then fail the handshake.
                        throw new TlsFatalAlert(AlertDescription.certificate_unknown,
                            new Exception("Certificate chain rejected: " + reasons));
                    }
                }
            }
            finally
            {
                // X509Certificate2 holds a native handle; release it in long-running services.
                foreach (X509Certificate2 intermediate in intermediates)
                    intermediate.Dispose();
            }

            if (!HostNameMatcher.Matches(leafDer, _host))
                throw new TlsFatalAlert(AlertDescription.certificate_unknown,
                    new Exception("Certificate does not match host " + _host));
        }

        public TlsCredentials GetClientCredentials(BcCertificateRequest certificateRequest)
        {
            // No client certificate. Return credentials here for mutual TLS.
            return null;
        }
    }

    public static class HostNameMatcher
    {
        // RFC 9525: match DNS-ID (subjectAltName dNSName) only, never the subject CN.
        public static bool Matches(byte[] certificateDer, string host)
        {
            BcX509Certificate cert = new BcX509CertificateParser().ReadCertificate(certificateDer);
            Asn1OctetString sanValue = cert.GetExtensionValue(X509Extensions.SubjectAlternativeName);
            if (sanValue == null)
                return false;

            GeneralNames names = GeneralNames.GetInstance(
                X509ExtensionUtilities.FromExtensionValue(sanValue));

            foreach (GeneralName name in names.GetNames())
            {
                if (name.TagNo != GeneralName.DnsName)
                    continue;

                string pattern = DerIA5String.GetInstance(name.Name).GetString();
                if (MatchesPattern(pattern, host))
                    return true;
            }
            return false;
        }

        public static bool MatchesPattern(string pattern, string host)
        {
            pattern = pattern.TrimEnd('.').ToLowerInvariant();
            host = host.TrimEnd('.').ToLowerInvariant();

            if (!pattern.StartsWith("*.", StringComparison.Ordinal))
                return string.Equals(pattern, host, StringComparison.Ordinal);

            // Wildcard: "*" must be the whole left-most label and covers exactly one label.
            string suffix = pattern.Substring(1);              // ".example.com"
            if (suffix.IndexOf('*') >= 0 || suffix.Count(c => c == '.') < 2)
                return false;                                   // reject "*.com" and nested wildcards
            if (!host.EndsWith(suffix, StringComparison.Ordinal))
                return false;

            string firstLabel = host.Substring(0, host.Length - suffix.Length);
            return firstLabel.Length > 0 && firstLabel.IndexOf('.') < 0;
        }
    }
}
```

值得留意的地方：

- **別名。** `System.Security.Cryptography.X509Certificates` 有自己的 `X509Certificate`（所有 .NET Framework
  版本都有）和 `CertificateRequest`（4.7.2 及之後），所以用 `using` 別名避免名稱不明確的錯誤。
- **撤銷檢查。** `X509RevocationMode.Online` 會讓 Windows 向憑證機構取得 CRL 或 OCSP 回應。如果伺服器
  連不上這些網址，憑證鏈會以 `RevocationStatusUnknown` 或 `OfflineRevocation` 失敗。請在防火牆放行這些
  憑證機構網址，而不是改用 `NoCheck`。
- **根憑證存放區。** 關閉了自動根憑證更新的舊伺服器可能缺少較新的根憑證機構，錯誤會是 `PartialChain`
  或 `UntrustedRoot`。請經你平常的憑證管理流程匯入缺少的根憑證，不要在程式碼中處理。
- **主機名稱。** 萬用字元只配對一個標籤，`*.example.com` 不會配對 `example.com` 或 `a.b.example.com`，
  而主體 CN 會被忽略。下面的 HTTP 客戶端會拒絕以 IP 位址連線。
- **釋放資源。** `X509Certificate2` 持有原生控制代碼，所以中繼憑證會在 `finally` 中釋放。對一個連續執行
  幾個星期的 IIS 工作者處理序來說，這很重要。

### 最小的 HTTPS 客戶端

`TlsClientProtocol` 包裝 `NetworkStream`。`Connect` 返回後交握已經完成，`protocol.Stream` 上傳送的就是
明文 HTTP。客戶端送出 HTTP/1.0 請求，一直讀到伺服器關閉連線，然後才判斷回應是否完整。把它藏在介面後面，
日後要刪除也很容易。

```csharp
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.Tls;
using Org.BouncyCastle.Tls.Crypto.Impl.BC;

namespace LegacyTls
{
    public interface ILegacyHttpsClient
    {
        LegacyHttpResponse Get(Uri uri);
    }

    public sealed class LegacyHttpResponse
    {
        public int StatusCode { get; set; }
        public IDictionary<string, string> Headers { get; set; }
        public byte[] Body { get; set; }
    }

    // Minimal HTTP/1.0 GET over a Bouncy Castle TLS connection. HTTP/1.0 means the
    // server must not answer with chunked encoding, and the connection closes after it.
    // Keep it behind ILegacyHttpsClient so it can be deleted after the OS upgrade.
    public sealed class BouncyCastleHttpsClient : ILegacyHttpsClient
    {
        private const int MaxResponseBytes = 4 * 1024 * 1024;
        private static readonly Encoding Latin1 = Encoding.GetEncoding(28591);
        private readonly TimeSpan _timeout;
        private readonly int _timeoutMs;

        // timeout bounds the whole call: when it expires, a timer closes the socket,
        // which aborts a blocked connect, handshake or read.
        public BouncyCastleHttpsClient(TimeSpan timeout)
        {
            if (timeout < TimeSpan.FromMilliseconds(1) || timeout.TotalMilliseconds > int.MaxValue - 1)
                throw new ArgumentOutOfRangeException(nameof(timeout));
            _timeout = timeout;
            _timeoutMs = (int)Math.Ceiling(timeout.TotalMilliseconds);
        }

        public LegacyHttpResponse Get(Uri uri)
        {
            if (uri.Scheme != Uri.UriSchemeHttps)
                throw new ArgumentException("Only https URIs are supported.", nameof(uri));
            if (uri.HostNameType != UriHostNameType.Dns)
                throw new ArgumentException("Use a DNS host name, not an IP address.", nameof(uri));

            // ASCII (punycode) host without a trailing dot, for SNI and name matching.
            string host = uri.IdnHost.TrimEnd('.');
            int watchdogFired = 0;

            // On .NET Framework, new TcpClient() opens an IPv4 socket, so IPv6-only hosts fail.
            // For those, resolve the host and use new TcpClient(address.AddressFamily).
            using (var tcp = new TcpClient())
            using (new Timer(_ =>
                   {
                       Interlocked.Exchange(ref watchdogFired, 1);
                       // An exception escaping a Timer callback would crash w3wp.
                       try { tcp.Close(); } catch (Exception) { }
                   },
                   null, _timeout, Timeout.InfiniteTimeSpan))
            {
                try
                {
                    // Bounded separately: the DNS lookup inside ConnectAsync ignores the socket close.
                    Task connect = tcp.ConnectAsync(host, uri.Port);
                    if (!((IAsyncResult)connect).AsyncWaitHandle.WaitOne(_timeout))
                        throw new TimeoutException("TCP connect to " + host + " timed out.");
                    connect.GetAwaiter().GetResult(); // throws the SocketException itself, not AggregateException

                    // Backstop in case the thread pool is too busy to run the timer on time.
                    tcp.SendTimeout = _timeoutMs;
                    tcp.ReceiveTimeout = _timeoutMs;

                    return Exchange(tcp, uri, host);
                }
                catch (Exception ex) when (Volatile.Read(ref watchdogFired) == 1 && !(ex is TimeoutException))
                {
                    throw new TimeoutException("HTTPS call did not finish within " + _timeout + ".", ex);
                }
            }
        }

        private static LegacyHttpResponse Exchange(TcpClient tcp, Uri uri, string host)
        {
            var protocol = new TlsClientProtocol(tcp.GetStream());
            try
            {
                var crypto = new BcTlsCrypto(new SecureRandom());
                protocol.Connect(new ModernTlsClient(crypto, host));

                string hostHeader = uri.IsDefaultPort ? host : host + ":" + uri.Port;
                string request =
                    "GET " + uri.PathAndQuery + " HTTP/1.0\r\n" +
                    "Host: " + hostHeader + "\r\n" +
                    "Accept: application/json\r\n" +
                    "User-Agent: legacy-bc-client/1.0\r\n" +
                    "Connection: close\r\n" +
                    "\r\n";

                byte[] requestBytes = Encoding.ASCII.GetBytes(request);
                Stream tls = protocol.Stream;
                tls.Write(requestBytes, 0, requestBytes.Length);
                tls.Flush();

                bool closeNotifyReceived;
                byte[] raw = ReadToEnd(tls, out closeNotifyReceived);
                return Parse(raw, closeNotifyReceived);
            }
            finally
            {
                // Best effort: a failure here must not hide the original exception.
                try { protocol.Close(); }
                catch (IOException) { }
                catch (ObjectDisposedException) { }
            }
        }

        private static byte[] ReadToEnd(Stream tls, out bool closeNotifyReceived)
        {
            closeNotifyReceived = false;
            using (var buffer = new MemoryStream())
            {
                var chunk = new byte[8192];
                try
                {
                    while (true)
                    {
                        int read = tls.Read(chunk, 0, chunk.Length);
                        if (read <= 0)
                        {
                            // Bouncy Castle returns 0 only after the server's close_notify.
                            // Do not override RequiresCloseNotify() in ModernTlsClient to return
                            // false, or a plain TCP close would also return 0 here.
                            closeNotifyReceived = true;
                            break;
                        }
                        buffer.Write(chunk, 0, read);
                        if (buffer.Length > MaxResponseBytes)
                            throw new InvalidDataException("Response too large.");
                    }
                }
                catch (TlsNoCloseNotifyException)
                {
                    // TCP closed without close_notify: the response may be truncated.
                    // Parse accepts it only if the body length matches Content-Length.
                }
                return buffer.ToArray();
            }
        }

        // Internal so unit tests can feed it captured responses.
        internal static LegacyHttpResponse Parse(byte[] raw, bool closeNotifyReceived)
        {
            int start = 0;
            while (true)
            {
                int headerEnd = IndexOfHeaderEnd(raw, start);
                if (headerEnd < 0)
                    throw new InvalidDataException("Incomplete HTTP response headers.");

                // Header bytes are ASCII; Latin-1 maps every byte to one char, so nothing is lost.
                string[] lines = Latin1.GetString(raw, start, headerEnd - start)
                    .Split(new[] { "\r\n" }, StringSplitOptions.None);
                int status = ParseStatusLine(lines[0]);
                Dictionary<string, string> headers = ParseHeaders(lines);
                int bodyStart = headerEnd + 4;

                if (status < 200)
                {
                    // Interim 1xx response (for example 100 Continue): the real one follows.
                    start = bodyStart;
                    continue;
                }

                if (headers.ContainsKey("Transfer-Encoding"))
                    throw new NotSupportedException("Transfer-Encoding is not supported by this minimal client.");

                int available = raw.Length - bodyStart;
                int expected;
                string contentLength;
                if (status == 204 || status == 304)
                {
                    expected = 0;
                }
                else if (headers.TryGetValue("Content-Length", out contentLength))
                {
                    if (!int.TryParse(contentLength, NumberStyles.None, CultureInfo.InvariantCulture, out expected))
                        throw new InvalidDataException("Bad Content-Length: " + contentLength);
                }
                else if (closeNotifyReceived)
                {
                    expected = available; // the body ends at the authenticated TLS close
                }
                else
                {
                    throw new InvalidDataException(
                        "No Content-Length and no close_notify: the response may be truncated.");
                }

                if (available != expected)
                    throw new InvalidDataException("Body has " + available + " bytes, expected " + expected +
                        ". The response is truncated or malformed.");

                var body = new byte[expected];
                Buffer.BlockCopy(raw, bodyStart, body, 0, expected);
                return new LegacyHttpResponse { StatusCode = status, Headers = headers, Body = body };
            }
        }

        private static int IndexOfHeaderEnd(byte[] data, int start)
        {
            for (int i = start; i + 3 < data.Length; i++)
            {
                if (data[i] == '\r' && data[i + 1] == '\n' && data[i + 2] == '\r' && data[i + 3] == '\n')
                    return i;
            }
            return -1;
        }

        private static int ParseStatusLine(string line)
        {
            // "HTTP/1.1 200 OK": version, space, three-digit code, optional reason phrase.
            int status;
            if (line.Length < 12 || !line.StartsWith("HTTP/1.", StringComparison.Ordinal) || line[8] != ' '
                || !int.TryParse(line.Substring(9, 3), NumberStyles.None, CultureInfo.InvariantCulture, out status)
                || status < 100 || status > 599 || (line.Length > 12 && line[12] != ' '))
                throw new InvalidDataException("Bad status line: " + line);
            return status;
        }

        private static Dictionary<string, string> ParseHeaders(string[] lines)
        {
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++)
            {
                string line = lines[i];
                int colon = line.IndexOf(':');
                // RFC 9112: no folded continuation lines, no whitespace before the colon.
                if (colon <= 0 || line[0] == ' ' || line[0] == '\t'
                    || line[colon - 1] == ' ' || line[colon - 1] == '\t')
                    throw new InvalidDataException("Bad header line: " + line);

                string name = line.Substring(0, colon);
                string value = line.Substring(colon + 1).Trim(' ', '\t');
                string existing;
                // Repeated fields are joined with ", ". A repeated Content-Length then
                // fails to parse as a number, so the response is rejected.
                headers[name] = headers.TryGetValue(name, out existing) ? existing + ", " + value : value;
            }
            return headers;
        }
    }
}
```

只在 SChannel 失敗的地方使用它，並像其他相依項目一樣註冊：

```csharp
ILegacyHttpsClient client = new BouncyCastleHttpsClient(TimeSpan.FromSeconds(30));
LegacyHttpResponse response = client.Get(new Uri("https://api.example.com/v1/status"));
if (response.StatusCode != 200)
    throw new InvalidOperationException("Status API returned " + response.StatusCode);

// JSON is UTF-8 (RFC 8259). For other media types, read the charset from Content-Type.
string json = Encoding.UTF8.GetString(response.Body);
```

### 注意事項與限制

- **回應長度（不要移除）。** 只有在長度得到證明時才會傳回內文：內文必須等於 `Content-Length`；如果沒有
  `Content-Length`，伺服器必須以 TLS close_notify 結束連線。有些伺服器不送 close_notify 就直接關閉 TCP，
  Bouncy Castle 會把這種情況報告為 `TlsNoCloseNotifyException`。網絡路徑上的攻擊者切斷連線也會造成同樣
  結果，所以客戶端把這種回應視為可能被截斷，除非內文與 `Content-Length` 相符，否則擲出例外。被靜靜截斷
  的 JSON 或支付回應比一個錯誤更糟。不要在 TLS 客戶端覆寫 `RequiresCloseNotify()` 令它傳回 `false`，
  否則單純的 TCP 關閉看起來就會像正常的串流結束。
- **逾時。** 建構函式的逾時限制整個呼叫。期限一到，計時器會關閉 Socket，中止卡住的連線、交握或讀取
  （即使伺服器每次只送一個位元組），呼叫會擲出 `TimeoutException`。連線等待另有上限，因為 DNS 查詢不會
  察覺 Socket 已關閉。同樣長度的 Socket 傳送與接收逾時只是後備，以防執行緒集區太忙而未能準時執行計時器。
  沒有逾時的話，卡住的呼叫可能令 IIS 工作執行緒永遠卡住。
- **只支援 IPv4。** 在 .NET Framework 上，`new TcpClient()` 開的是 IPv4 Socket，只有 IPv6 的端點會
  連線失敗。需要 IPv6 的話，先解析主機，再用 `new TcpClient(address.AddressFamily)`。
- **HTTP 解析。** 請求行寫的是 `HTTP/1.0`，所以伺服器不得以 chunked 傳輸編碼回應；如果仍然收到任何
  `Transfer-Encoding` 標頭，客戶端會擲出例外。它在原始位元組上分開標頭和內文，把內文保留為 `byte[]`（請用
  你預期的字元集解碼），把標頭放進不分大小寫的字典，拒絕格式錯誤或摺疊的標頭行以及重複的 `Content-Length`
  值，並略過中途的 1xx 回應。回應很大或需要串流處理，就表示你不應該手寫這部分。
- **其他方法。** 要發 POST，加上 `Content-Type` 和 `Content-Length` 標頭（HTTP/1.0 沒有 chunked 請求內文），
  並在空行之後寫入內文位元組。
- **不重用連線。** 每次呼叫都是新的 TCP 連線和完整交握。每分鐘幾次沒有問題，每秒幾百次就不行。
- **執行緒安全。** `BouncyCastleHttpsClient` 不保存每次呼叫的狀態，所以可以共用一個實例。
- **測試。** 作者在 2026 年 12 月 21 日以 BouncyCastle.Cryptography 2.7.0 測試，在一部 Windows 11 電腦上
  以 C# 7.3 為 .NET Framework 4.8 組建，對本機 SChannel（`SslStream`）測試伺服器執行。客戶端成功協商
  TLS 1.3 和 TLS 1.2，以警示 46（`certificate_unknown`）拒絕不受信任的自簽憑證，接受有和沒有
  close_notify 的完整回應，並在內文過短、沒有 `Content-Length` 又沒有 close_notify、出現
  `Transfer-Encoding` 時擲出例外；伺服器每次只送一個位元組地滴送回應，或在交握期間這樣滴送 TLS 記錄，
  超過期限時則擲出 `TimeoutException`。它沒有在 Windows Server 2008 R2、2012 或
  2012 R2 上測試，也沒有對正式環境的 API 測試。依賴它之前，請在實際的舊伺服器上對真正的端點測試。

## 為 IIS 繫結產生 CSR 和 PFX

這部分不會改變 IIS 能提供的 TLS 版本（那仍然是 SChannel 的事），只在你想用程式碼產生金鑰和 CSR 時有用，
例如在部署工具中。原生做法 `certreq.exe` 或 IIS 管理員的「伺服器憑證」頁面更簡單，而且私密金鑰會以不可
匯出的方式保存在電腦存放區。

### 產生金鑰和 CSR

對舊伺服器而言，RSA 3072 金鑰配 SHA-256 最穩妥。ECDSA P-256 憑證較小也較快，但 IIS 7.5 和較舊客戶端的
支援參差不齊，選用前請先測試（ECDSA 要改用 EC 金鑰對產生器和 `SHA256WITHECDSA`，這裏不示範）。

```csharp
using System.IO;
using Org.BouncyCastle.Asn1;
using Org.BouncyCastle.Asn1.Nist;
using Org.BouncyCastle.Asn1.Pkcs;
using Org.BouncyCastle.Asn1.X509;
using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.Crypto.Generators;
using Org.BouncyCastle.Crypto.Operators;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Math;
using Org.BouncyCastle.Pkcs;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.Utilities.IO.Pem;

namespace LegacyTls
{
    public static class CsrTool
    {
        // Writes an encrypted private key and a CSR with a subjectAltName extension.
        public static void CreateCsr(string keyPath, string csrPath, char[] keyPassword)
        {
            var random = new SecureRandom();

            var keyGen = new RsaKeyPairGenerator();
            keyGen.Init(new RsaKeyGenerationParameters(BigInteger.ValueOf(65537), random, 3072, 100));
            AsymmetricCipherKeyPair keyPair = keyGen.GenerateKeyPair();

            var subject = new X509Name("CN=www.example.com, O=Example Ltd, C=HK");

            var extensions = new X509ExtensionsGenerator();
            extensions.AddExtension(X509Extensions.SubjectAlternativeName, false,
                new GeneralNames(new[]
                {
                    new GeneralName(GeneralName.DnsName, "www.example.com"),
                    new GeneralName(GeneralName.DnsName, "example.com")
                }));

            var extensionRequest = new AttributePkcs(
                PkcsObjectIdentifiers.Pkcs9AtExtensionRequest,
                new DerSet(extensions.Generate()));

            var csr = new Pkcs10CertificationRequest(
                new Asn1SignatureFactory("SHA256WITHRSA", keyPair.Private, random),
                subject,
                keyPair.Public,
                new DerSet(extensionRequest));

            // Encrypted PKCS#8 (PBES2): PBKDF2 with HMAC-SHA256, 600,000 iterations, AES-256-CBC.
            // Not PemWriter.WriteObject(key, "AES-256-CBC", ...): that legacy OpenSSL format
            // derives the key from the password with a single MD5 round.
            var salt = new byte[16];
            random.NextBytes(salt);
            EncryptedPrivateKeyInfo encryptedKey = EncryptedPrivateKeyInfoFactory.CreateEncryptedPrivateKeyInfo(
                NistObjectIdentifiers.IdAes256Cbc, PkcsObjectIdentifiers.IdHmacWithSha256,
                keyPassword, salt, 600000, random, keyPair.Private);

            using (var writer = new StreamWriter(keyPath))
                new PemWriter(writer).WriteObject(new PemObject("ENCRYPTED PRIVATE KEY", encryptedKey.GetEncoded()));

            using (var writer = new StreamWriter(csrPath))
                new PemWriter(writer).WriteObject(new PemObject("CERTIFICATE REQUEST", csr.GetEncoded()));
        }
    }
}
```

私密金鑰以加密的 PKCS#8 寫出（PBES2，配 PBKDF2 和 AES-256）。避免使用較舊的
`PemWriter.WriteObject(key, "AES-256-CBC", ...)` 多載：它寫出的是舊式 OpenSSL 格式，由密碼推導金鑰只做
一輪 MD5，暴力破解成本很低。無論如何都要把金鑰檔案當作機密處理：不要放在共用磁碟，也不要放進版本控制。
只把 `.csr` 檔案交給憑證機構。

用 `certreq.exe` 的原生做法需要一個 INF 檔案（你的作業系統版本支援哪些語法，請查閱 `certreq` 文件）。
`KeySpec = 1` 在 2008 R2 上很重要：IIS 7.5 可以繫結金鑰缺少這個設定的憑證，然後交握會失敗。如果在那裏
仍然失敗，再加上 `ProviderName = "Microsoft RSA SChannel Cryptographic Provider"` 和 `ProviderType = 12`。

```ini
[NewRequest]
Subject = "CN=www.example.com, O=Example Ltd, C=HK"
KeyAlgorithm = RSA
KeyLength = 3072
; KeySpec 1 is AT_KEYEXCHANGE, which SChannel expects for a CryptoAPI key.
KeySpec = 1
; 0xa0 = digitalSignature + keyEncipherment.
KeyUsage = 0xa0
HashAlgorithm = SHA256
MachineKeySet = TRUE
Exportable = FALSE
RequestType = PKCS10

[Extensions]
2.5.29.17 = "{text}"
_continue_ = "dns=www.example.com&"
_continue_ = "dns=example.com"
```

```powershell
certreq -new request.inf www.example.com.csr
# After the CA returns the certificate:
certreq -accept www.example.com.cer
```

### 建立 PFX

憑證機構發回憑證後，把它與中繼憑證和私密金鑰合併：

```csharp
using System.IO;
using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.OpenSsl;
using Org.BouncyCastle.Pkcs;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.X509;

namespace LegacyTls
{
    public static class PfxTool
    {
        private sealed class Password : IPasswordFinder
        {
            private readonly char[] _value;
            public Password(char[] value) { _value = value; }
            public char[] GetPassword() { return (char[])_value.Clone(); }
        }

        // Combines the CA-issued certificate, its intermediate and the private key into a PFX.
        public static void CreatePfx(string keyPath, char[] keyPassword,
            string certPath, string intermediatePath, string pfxPath, char[] pfxPassword)
        {
            AsymmetricKeyParameter privateKey;
            using (var reader = new StreamReader(keyPath))
            {
                object pem = new PemReader(reader, new Password(keyPassword)).ReadObject();
                privateKey = pem is AsymmetricCipherKeyPair pair ? pair.Private : (AsymmetricKeyParameter)pem;
            }

            var parser = new X509CertificateParser();
            X509Certificate cert;
            X509Certificate intermediate;
            using (var s = File.OpenRead(certPath))
                cert = parser.ReadCertificate(s);
            using (var s = File.OpenRead(intermediatePath))
                intermediate = parser.ReadCertificate(s);

            Pkcs12Store store = new Pkcs12StoreBuilder().Build();
            store.SetKeyEntry("www.example.com",
                new AsymmetricKeyEntry(privateKey),
                new[] { new X509CertificateEntry(cert), new X509CertificateEntry(intermediate) });

            using (var output = File.Create(pfxPath))
                store.Save(output, pfxPassword, new SecureRandom());
        }
    }
}
```

在 2.7.0 中，`Pkcs12StoreBuilder` 預設使用較舊的 PKCS#12 保護方式：金鑰用 3DES，憑證用 40 位元 RC2，
完整性 MAC 用 SHA-1（已用上面程式碼寫出的 PFX 檢查過）。以今天的標準而言這並不強，但這正是
Windows Server 2008 R2 至 2012 R2 能匯入的格式；較新的 AES 格式 PFX 在這些
版本上可能匯入失敗（請在你的伺服器上核實）。由於保護較弱，請使用夠長的隨機 PFX 密碼、經安全通道複製
檔案，並在匯入後刪除。

### 匯入與繫結

在 Windows Server 2012 或之後的版本（IIS 8 及之後，支援 SNI）：

```powershell
# Run as Administrator.
$pfxPassword = Read-Host -AsSecureString -Prompt 'PFX password'
# Import-PfxCertificate returns every certificate in the file; keep the one with the key.
$cert = Import-PfxCertificate -FilePath 'C:\certs\www.example.com.pfx' `
    -CertStoreLocation 'Cert:\LocalMachine\My' -Password $pfxPassword |
    Where-Object { $_.HasPrivateKey } | Select-Object -First 1

Import-Module WebAdministration
New-WebBinding -Name 'Default Web Site' -Protocol https -Port 443 -HostHeader 'www.example.com' -SslFlags 1

# Attach the certificate to the SNI binding (hostname:port).
netsh http add sslcert "hostnameport=www.example.com:443" "certhash=$($cert.Thumbprint)" "appid={4dc3e181-e14b-4a21-b022-59fc669b0914}" "certstorename=MY"
```

在 Windows Server 2008 R2（IIS 7.5、PowerShell 2.0、不支援 SNI）上，用 `certutil` 匯入、加入網站繫結，
並以每個 IP 位址和連接埠一張憑證的方式繫結：

```powershell
# Run as Administrator. certutil prompts for the PFX password.
# NoExport keeps the private key non-exportable; certutil marks it exportable otherwise.
certutil -importPFX My C:\certs\www.example.com.pfx NoExport

# Pick exactly one certificate, even if older renewals with the same subject remain.
$cert = Get-ChildItem Cert:\LocalMachine\My |
    Where-Object { $_.Subject -like 'CN=www.example.com*' -and $_.HasPrivateKey } |
    Sort-Object NotAfter -Descending | Select-Object -First 1
$thumb = $cert.Thumbprint

# IIS site binding. IIS 7.5 has no SNI, so no -HostHeader and no -SslFlags.
Import-Module WebAdministration
New-WebBinding -Name 'Default Web Site' -Protocol https -Port 443 -IPAddress '*'

# Attach the certificate to the IP:port binding in HTTP.sys.
netsh http add sslcert "ipport=0.0.0.0:443" "certhash=$thumb" "appid={4dc3e181-e14b-4a21-b022-59fc669b0914}" "certstorename=MY"
```

`appid` 的 GUID 是 IIS 使用的那一個；對 HTTP.sys 而言任何 GUID 都可以。你也可以在 IIS 管理員完成這兩步
（先到「伺服器憑證」，再到「繫結」），一次性操作的話這樣較不容易出錯。

## 安全與營運

- **這是第二套 TLS 堆疊。** Bouncy Castle 是純受控程式碼，不會使用 Windows 群組原則、SChannel 的加密套件
  次序或 FIPS 模式設定；除非你自己寫程式碼（如上），否則它完全不檢查憑證。安全審查和滲透測試人員需要
  知道這條路徑存在。
- **保持更新。** Bouncy Castle 曾經有真實的漏洞，例如 CVE-2024-29857（精心構造的 F2m 曲線參數導致 CPU
  使用過高）、CVE-2024-30171（RSA 時序旁路攻擊，即「Marvin」攻擊）和 CVE-2024-30172（精心構造的 Ed25519
  簽章導致無限迴圈）。GitHub 安全公告列出的修正版本是 `BouncyCastle.Cryptography` 2.3.1。已淘汰的 1.8.x
  套件不會得到這類修正。請把套件納入相依項目掃描，並與其他 NuGet 套件一起更新。
- **FIPS。** `BouncyCastle.Cryptography` 沒有經過 FIPS 驗證。Bouncy Castle 另有一個 .NET 的 FIPS 組建，
  並有自己的驗證證書（目前狀態請到 bouncycastle.org 查閱）。如果有 FIPS 要求，使用任何一個之前都要先與
  合規團隊商量。
- **效能。** 受控加密比 SChannel 慢，而且範例每次呼叫都做完整交握。請量度舊伺服器的 CPU 用量，這類伺服器
  通常規格不高。
- **記錄。** 失敗時記錄協商版本、端點和憑證鏈狀態，但絕不記錄請求內文、帶權杖的標頭或金鑰資料。統計
  Bouncy Castle 路徑的使用次數，你就知道何時可以移除它。
- **範圍。** 只對設定檔中指名的端點使用，不要讓所有連出流量都經過它。

## 退場計劃

Bouncy Castle 只是爭取時間，不會令不受支援的伺服器變得安全。截至 2026 年 12 月，根據 Microsoft 生命週期
頁面：

| 產品 | 延伸支援結束 | 延伸安全性更新（ESU） |
| --- | --- | --- |
| Windows Server 2008 R2 | 2020 年 1 月 14 日 | 2023 年 1 月 10 日結束（Azure 上為 2024 年 1 月 9 日） |
| Windows Server 2012 / 2012 R2 | 2023 年 10 月 10 日 | 2026 年 10 月 13 日結束 |
| Windows Server 2016 | 2027 年 1 月 12 日 | 是否提供 ESU 請向 Microsoft 查詢 |
| .NET Framework 4.6.2、4.7、4.7.1 | 2027 年 1 月 12 日 | 不適用 |
| .NET Framework 4.8 / 4.8.1 | 跟隨所在的 Windows 版本 | 不適用 |
| .NET 10（LTS） | 2028 年 11 月 14 日 | 不適用 |

換言之，本頁討論的三個伺服器版本都已不受支援，而 Windows Server 2016 也會在 2027 年 1 月跟上。計劃如下：

1. 把應用程式搬到受支援的 Windows Server（2022 或 2025）。2022 及之後的 SChannel 支援 TLS 1.3 和現代
   TLS 1.2 套件，也支援 .NET Framework 4.8.1，所以 TLS 方面不需要改程式碼。
2. 如果本來就要重寫，可以移植到 .NET 10（LTS，支援至 2028 年 11 月 14 日）。它在 Windows 上使用作業系統的
   TLS 堆疊，也能在 Linux 上執行。
3. 刪除 Bouncy Castle 路徑：移除 `BouncyCastleHttpsClient`，把 `ILegacyHttpsClient` 的註冊改回
   `HttpClient`，移除套件，並確認「Bouncy Castle 使用次數」維持在零。

## 檢查清單

- [ ] 已啟用 SChannel TLS 1.2（2008 R2），伺服器已更新到能更新的最新程度。
- [ ] 已安裝 .NET Framework 4.8，應用程式以 4.7 或之後版本為目標，沒有寫死 `SecurityProtocol`。
- [ ] 兩個登錄檢視都已設定 `SchUseStrongCrypto` 和 `SystemDefaultTlsVersions`。
- [ ] Bouncy Castle 只用於仍然失敗的端點，並藏在 `ILegacyHttpsClient` 後面。
- [ ] 已移除舊的 `BouncyCastle` / `BouncyCastle.Crypto.dll` / `Portable.BouncyCastle` 參考；使用 `BouncyCastle.Cryptography` 2.7.0 或之後版本。
- [ ] 會驗證伺服器憑證鏈、撤銷狀態和主機名稱；沒有接受所有憑證的程式碼。
- [ ] 已設定整體逾時；回應大小有上限；已驗證內文長度（`Content-Length` 或 close_notify）；會拒絕 `Transfer-Encoding`。
- [ ] 套件已納入相依項目掃描並定期更新。
- [ ] 以現代 TLS 提供的連入流量由代理或負載平衡器處理，而不是舊伺服器上的 IIS。
- [ ] 遷移到受支援 Windows Server 或 .NET 10 已有日期，Bouncy Castle 路徑也有移除工單。

相關頁面：[使用 nginx 作為反向代理](/docs/reverse-proxy/nginx) 和
[.NET 服務生命週期](/docs/dotNet/service-lifetimes)。

## 參考資料

- [Bouncy Castle (bouncycastle.org)](https://www.bouncycastle.org/)
- [Bouncy Castle C# .NET release notes (bouncycastle.org)](https://www.bouncycastle.org/stable/nuget/csharp/release_notes)
- [bc-csharp source repository (GitHub)](https://github.com/bcgit/bc-csharp)
- [bc-csharp TLS implementation, crypto/src/tls (GitHub)](https://github.com/bcgit/bc-csharp/tree/master/crypto/src/tls)
- [BouncyCastle.Cryptography package (nuget.org)](https://www.nuget.org/packages/BouncyCastle.Cryptography)
- [BouncyCastle legacy package (nuget.org)](https://www.nuget.org/packages/BouncyCastle)
- [GHSA-8xfc-gm6g-vgpv, CVE-2024-29857 (GitHub Advisory Database)](https://github.com/advisories/GHSA-8xfc-gm6g-vgpv)
- [GHSA-v435-xc8x-wvr9, CVE-2024-30171 (GitHub Advisory Database)](https://github.com/advisories/GHSA-v435-xc8x-wvr9)
- [GHSA-m44j-cfrm-g8qc, CVE-2024-30172 (GitHub Advisory Database)](https://github.com/advisories/GHSA-m44j-cfrm-g8qc)
- [Transport Layer Security (TLS) best practices with .NET Framework (Microsoft Learn)](https://learn.microsoft.com/dotnet/framework/network-programming/tls)
- [TLS registry settings (Microsoft Learn)](https://learn.microsoft.com/windows-server/security/tls/tls-registry-settings)
- [Protocols in TLS/SSL (Schannel SSP) (Microsoft Learn)](https://learn.microsoft.com/windows/win32/secauthn/protocols-in-tls-ssl--schannel-ssp-)
- [TLS cipher suites in Windows 7 and Windows Server 2008 R2 (Microsoft Learn)](https://learn.microsoft.com/windows/win32/secauthn/tls-cipher-suites-in-windows-7)
- [TLS cipher suites in Windows 8 and Windows Server 2012 (Microsoft Learn)](https://learn.microsoft.com/windows/win32/secauthn/tls-cipher-suites-in-windows-8)
- [TLS cipher suites in Windows 8.1 and Windows Server 2012 R2 (Microsoft Learn)](https://learn.microsoft.com/windows/win32/secauthn/tls-cipher-suites-in-windows-8-1)
- [Update to default cipher suite priority order, KB3042058 (Microsoft Support)](https://support.microsoft.com/help/3042058)
- [Update to enable TLS 1.1 and TLS 1.2 as default secure protocols in WinHTTP, KB3140245 (Microsoft Support)](https://support.microsoft.com/help/3140245)
- [Windows PowerShell system requirements (Microsoft Learn)](https://learn.microsoft.com/powershell/scripting/windows-powershell/install/windows-powershell-system-requirements)
- [.NET Framework system requirements (Microsoft Learn)](https://learn.microsoft.com/dotnet/framework/get-started/system-requirements)
- [certreq (Microsoft Learn)](https://learn.microsoft.com/windows-server/administration/windows-commands/certreq_1)
- [certutil (Microsoft Learn)](https://learn.microsoft.com/windows-server/administration/windows-commands/certutil)
- [Import-PfxCertificate (Microsoft Learn)](https://learn.microsoft.com/powershell/module/pki/import-pfxcertificate)
- [Using the Application Request Routing module (Microsoft Learn)](https://learn.microsoft.com/iis/extensions/planning-for-arr/using-the-application-request-routing-module)
- [Windows Server 2008 R2 lifecycle (Microsoft Learn)](https://learn.microsoft.com/lifecycle/products/windows-server-2008-r2)
- [Windows Server 2012 lifecycle (Microsoft Learn)](https://learn.microsoft.com/lifecycle/products/windows-server-2012)
- [Windows Server 2012 R2 lifecycle (Microsoft Learn)](https://learn.microsoft.com/lifecycle/products/windows-server-2012-r2)
- [Windows Server 2016 lifecycle (Microsoft Learn)](https://learn.microsoft.com/lifecycle/products/windows-server-2016)
- [.NET Framework lifecycle (Microsoft Learn)](https://learn.microsoft.com/lifecycle/products/microsoft-net-framework)
- [.NET support policy (dotnet.microsoft.com)](https://dotnet.microsoft.com/platform/support/policy/dotnet-core)
- [RFC 8446: The Transport Layer Security (TLS) Protocol Version 1.3 (RFC Editor)](https://www.rfc-editor.org/rfc/rfc8446)
- [RFC 9112: HTTP/1.1, message syntax and length (RFC Editor)](https://www.rfc-editor.org/rfc/rfc9112)
- [RFC 9525: Service Identity in TLS (RFC Editor)](https://www.rfc-editor.org/rfc/rfc9525)
