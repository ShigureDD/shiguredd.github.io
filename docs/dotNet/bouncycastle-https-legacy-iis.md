---
sidebar_position: 4
description: What Bouncy Castle (BouncyCastle.Cryptography 2.x) can and cannot fix for HTTPS on legacy IIS servers (Windows Server 2008 R2, 2012, 2012 R2), how to try SChannel first, a validating TLS 1.3 / 1.2 client for .NET Framework, CSR and PFX tooling, and an exit plan.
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

# Bouncy Castle for HTTPS on Legacy IIS Servers

An old ASP.NET app on Windows Server 2008 R2, 2012 or 2012 R2 starts failing when it calls a partner
API, a payment gateway or a cloud service. The error is usually "The request was aborted: Could not
create SSL/TLS secure channel." The remote side now requires TLS 1.2 with ECDHE key exchange and
AES-GCM, or TLS 1.3, and the Windows TLS stack (SChannel) on these servers either has it switched off
or does not have it at all. Someone suggests "just use BouncyCastle.Crypto", a TLS library written in
managed C# that does not depend on SChannel.

This page is for developers who maintain .NET Framework 4.x apps on those servers. It explains what
Bouncy Castle can and cannot fix, and how to use it safely when you do need it. The order of work is:
**try SChannel first, use Bouncy Castle only for the calls that still fail, and move off the old OS
last** (but do move).

## What Bouncy Castle Can and Cannot Fix

| Scenario | Bouncy Castle helps? | Why, and what to do instead |
| --- | --- | --- |
| Inbound HTTPS to a site bound in IIS | **No** | HTTP.sys (kernel mode) and SChannel (in LSASS) terminate TLS before any managed code runs. A managed library cannot plug into an IIS HTTPS binding. |
| Inbound HTTPS with modern TLS, if you really need it | Indirectly, no | Terminate TLS in front of IIS: a reverse proxy on a supported host (for example [nginx](/docs/reverse-proxy/nginx)), IIS Application Request Routing (ARR) on a newer Windows Server, or a cloud load balancer (Azure Application Gateway or Front Door, AWS ALB). |
| Outbound HTTPS calls from your app code | **Yes** | Use the Bouncy Castle TLS client over a `TcpClient` stream. You must speak HTTP yourself, see below. |
| Key pair, CSR and PFX for the IIS certificate | **Yes** | Works, but `certreq.exe` and IIS Manager already do this natively and keep the key in the Windows store. |

A front proxy still talks to IIS over HTTP or over the old TLS that SChannel supports. Keep that hop
on a private network.

## Try SChannel First

Most "could not create SSL/TLS secure channel" errors on these servers are configuration, not missing
features. Fix configuration before you add a second TLS stack.

### Check What the Server Supports

As of December 2026, based on the Microsoft SChannel documentation (verify against your patch level):

| OS | TLS 1.2 | TLS 1.3 | Notable cipher gaps |
| --- | --- | --- | --- |
| Windows Server 2008 R2 SP1 | Supported, **off by default** | No | No ECDHE_RSA with AES-GCM (ECDHE_RSA only with AES-CBC). ECDHE_ECDSA with AES-GCM is present, but only helps if the remote server has an ECDSA certificate. KB3042058 added some RSA and DHE_RSA GCM suites (verify on your build). |
| Windows Server 2012 | On by default | No | Same as 2008 R2: no ECDHE_RSA with AES-GCM, ECDHE_ECDSA with AES-GCM present (ECDSA certificates only), KB3042058 applies (verify). |
| Windows Server 2012 R2 | On by default | No | No ECDHE_RSA with AES-GCM. ECDHE_ECDSA with AES-GCM present (ECDSA certificates only). DHE_RSA with AES-GCM came with a later update, KB2919355 (verify). |
| Windows Server 2016 / 2019 | On by default | No | ECDHE_RSA with AES-GCM available. |
| Windows Server 2022 and later | On by default | **Yes** | TLS 1.3 in SChannel starts here. |

So if the remote side has an RSA certificate and only allows `TLS_ECDHE_RSA_WITH_AES_*_GCM_*` or TLS 1.3,
no registry change will help on 2008 R2, 2012 or 2012 R2. That is the case where Bouncy Castle (or a
proxy on a newer host) is the only fix on the box. If the remote side still accepts other TLS 1.2
suites, SChannel can do it once it is turned on and .NET is allowed to use it.

A quick test from the server itself, after the changes below: on PowerShell 3.0 or later (Windows
Server 2012 and later, or 2008 R2 with WMF 3.0 or later installed), run
`Invoke-WebRequest -UseBasicParsing` against the endpoint. Windows Server 2008 R2 ships PowerShell 2.0,
which has no `Invoke-WebRequest`; use `WebClient` there:

```powershell
# PowerShell 2.0, the default on Windows Server 2008 R2. 3072 is SecurityProtocolType.Tls12.
[Net.ServicePointManager]::SecurityProtocol = 3072
(New-Object Net.WebClient).DownloadString('https://api.example.com/v1/status')
```

Both tests go through SChannel, so they show whether the OS can complete the handshake. They do not
prove that your app will: PowerShell has its own .NET defaults, so your app's `targetFramework` and
code still matter. PowerShell 2.0 runs on the .NET 2.0/3.5 runtime, so the `3072` line fails until the
.NET Framework 3.5 TLS 1.2 update (see step 3 below) is installed.

### Enable TLS 1.2 in SChannel

On Windows Server 2008 R2 SP1, TLS 1.2 is in SChannel but disabled. Turn it on for both client and
server roles, then reboot. Windows Server 2012 and later already have TLS 1.2 on, so skip this there.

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

Apps that call HTTPS through WinHTTP (not .NET `HttpWebRequest`) on 2008 R2 SP1 and on 2012 also need
the update from KB3140245 and the `DefaultSecureProtocols` registry value before they offer TLS 1.2 by
default. Install the last cumulative updates the server can get as well; several later fixes touched
SChannel.

### Let .NET Framework Use It

SChannel offering TLS 1.2 is not enough; the .NET Framework also has to ask for it.

1. **Run .NET Framework 4.8** (4.6.2 at the very least). 4.8 is the newest version for 2008 R2, 2012
   and 2012 R2; 4.8.1 needs Windows Server 2022 or later.
2. **Target 4.7 or later.** With `targetFramework` 4.7+, `ServicePointManager.SecurityProtocol` defaults
   to `SystemDefault`, so the OS decides and you get TLS 1.2 without code changes. For ASP.NET this is
   the `httpRuntime` element in `web.config`:

   ```xml
   <system.web>
     <compilation targetFramework="4.8" />
     <httpRuntime targetFramework="4.8" />
   </system.web>
   ```

   Raising `httpRuntime targetFramework` is not only a TLS switch: it also turns off several ASP.NET
   compatibility (quirks) behaviours, for example in request validation, encoding and async handling.
   Regression-test the app, or use the registry values in step 3 if you cannot take those changes yet.

3. **Set the .NET registry values** so apps that cannot be retargeted still use strong crypto and the OS
   default protocols. Set both the 64-bit and the 32-bit keys:

   ```powershell
   # Run as Administrator. Affects every .NET Framework 4.x app on the machine.
   foreach ($path in 'HKLM:\SOFTWARE\Microsoft\.NETFramework\v4.0.30319',
                     'HKLM:\SOFTWARE\WOW6432Node\Microsoft\.NETFramework\v4.0.30319') {
       New-ItemProperty -Path $path -Name 'SchUseStrongCrypto' -Value 1 -PropertyType DWord -Force | Out-Null
       New-ItemProperty -Path $path -Name 'SystemDefaultTlsVersions' -Value 1 -PropertyType DWord -Force | Out-Null
   }
   ```

   Apps on .NET Framework 3.5 read the same values under `v2.0.50727` instead, but only once the .NET
   Framework 3.5 TLS 1.2 support update is installed (KB3154518 on 2008 R2 SP1, KB3154519 on 2012,
   KB3154520 on 2012 R2; later .NET Framework rollups include it). The per-app equivalents
   are the AppContext switches `Switch.System.Net.DontEnableSchUseStrongCrypto` and
   `Switch.System.Net.DontEnableSystemDefaultTlsVersions` (set to `false`), described in the Microsoft
   TLS best practices page in the references.

4. **Do not hard-code the protocol** in new code. Search the code base for `SecurityProtocol =`; an old
   line such as `SecurityProtocolType.Tls` pins the app to TLS 1.0 and overrides everything above. If an
   app targets 4.6.x and cannot be retargeted yet, add TLS 1.2 instead of replacing the list:

   ```csharp
   // Only for apps that target .NET Framework 4.6.x and cannot be retargeted yet.
   ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
   ```

If the call works after this, stop here and go straight to the exit plan at the end of this page. If
the handshake still fails because of the cipher gap in the table, read on.

## Choose the Right Package

There are several NuGet packages with "BouncyCastle" in the name. Only one is current.

| | Legacy packages | Current package |
| --- | --- | --- |
| NuGet ID | `BouncyCastle` (1.8.x, last 1.8.9), `BouncyCastle.Crypto.dll`, `Portable.BouncyCastle` (last 1.9.0) | `BouncyCastle.Cryptography` |
| Status as of December 2026 | `BouncyCastle`: the project's own old package, marked deprecated on nuget.org in favour of `BouncyCastle.Cryptography`. `BouncyCastle.Crypto.dll` and `Portable.BouncyCastle`: third-party uploads or forks, unmaintained. None of them get security fixes. | Maintained by the Legion of the Bouncy Castle |
| Assembly | `BouncyCastle.Crypto.dll` | `BouncyCastle.Cryptography.dll` |
| TLS API | `Org.BouncyCastle.Crypto.Tls`, up to TLS 1.2 (1.8.x) | `Org.BouncyCastle.Tls`, TLS 1.2 and TLS 1.3 |
| Target frameworks | Varies by package | `net461`, `netstandard2.0`, `net6.0` |

When people say "BouncyCastle.Crypto" they usually mean the old `BouncyCastle.Crypto.dll` assembly.
Use **`BouncyCastle.Cryptography`** instead. As of December 2026 the latest version on nuget.org is
**2.7.0** (package signed 30 July 2026). Its release notes list hybrid post-quantum key exchange
(ML-KEM) for TLS 1.3, ML-DSA and SLH-DSA, and hardening of the ASN.1 parser. The `net461` build is
the one a .NET Framework 4.6.2 to 4.8 app uses.

### Install

For projects that use `packages.config`, in the Package Manager Console:

```powershell
Install-Package BouncyCastle.Cryptography -Version 2.7.0
```

For SDK-style or PackageReference projects:

```xml
<PackageReference Include="BouncyCastle.Cryptography" Version="2.7.0" />
```

Restore on a build machine, not on the old server. nuget.org itself requires TLS 1.2, which is one more
reason the old box should not be your build agent.

### Migrating From the 1.8.x Packages

- **Remove the old package first.** Both assemblies define types in the same `Org.BouncyCastle.*`
  namespaces, so referencing both gives ambiguous type errors (CS0433). Check transitive references too:
  some older libraries pull in `BouncyCastle` or `Portable.BouncyCastle`.
- **The TLS API moved and changed.** `Org.BouncyCastle.Crypto.Tls` became `Org.BouncyCastle.Tls`. Crypto
  is now behind a `TlsCrypto` object (`BcTlsCrypto` in `Org.BouncyCastle.Tls.Crypto.Impl.BC`), so
  `DefaultTlsClient` takes it in its constructor, and `TlsAuthentication.NotifyServerCertificate` now
  receives a `TlsServerCertificate`. Old TLS code will not compile as is; port it using the sample below.
- **Other APIs changed in 2.0 too.** Obsolete members were removed and collection types moved to
  generics, so expect some compile errors in non-TLS code (certificates, PEM, PKCS#12). Fix them, do not
  pin the old package.

## Outbound HTTPS With the Bouncy Castle TLS Client

On .NET Framework, `HttpClient`, `HttpWebRequest` and `WebClient` always use SChannel. There is no
switch to give them another TLS stack. To use Bouncy Castle you open a TCP connection, run the TLS
handshake with `TlsClientProtocol`, and write the HTTP request on the resulting stream yourself. Keep
that path small: use it only for the endpoints SChannel cannot reach and leave everything else on
`HttpClient`.

The code below targets .NET Framework 4.6.2 or later, uses C# 7.3 syntax, and was compiled against
BouncyCastle.Cryptography 2.7.0 (`net461` build). It has three parts: client settings, certificate
validation and a minimal HTTP/1.0 client that refuses responses it cannot prove are complete.

### Client Settings

`DefaultTlsClient` supplies sensible defaults. The subclass limits versions to TLS 1.3 and 1.2, limits
cipher suites to forward-secret AEAD suites, sends SNI and plugs in real certificate validation.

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

If a partner endpoint fails with a `handshake_failure` alert, it may only offer suites outside this
list. Check what it supports before you widen the list, and never add suites without forward secrecy
just to make an error go away.

### Validate the Server Certificate Properly

:::warning
Many Bouncy Castle TLS samples on the internet have an empty `NotifyServerCertificate` method. That
accepts **any** certificate, so anyone on the network path can read and change the traffic. Do not
ship that.
:::

Bouncy Castle does not check the server certificate for you. `NotifyServerCertificate` must throw if
the chain is not trusted or the name does not match. The class below hands the chain to the Windows
certificate store (the same roots and revocation checks SChannel would use) and then checks the host
name against the certificate's subjectAltName DNS entries, following RFC 9525.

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

Points worth knowing:

- **Aliases.** `System.Security.Cryptography.X509Certificates` has its own `X509Certificate` (in every
  .NET Framework version) and `CertificateRequest` (4.7.2 and later), so the `using` aliases avoid
  ambiguous name errors.
- **Revocation.** `X509RevocationMode.Online` makes Windows fetch CRLs or OCSP responses from the CA.
  If the server cannot reach them, the chain fails with `RevocationStatusUnknown` or
  `OfflineRevocation`. Allow those CA URLs through the firewall rather than switching to `NoCheck`.
- **Root store.** Old servers with automatic root updates turned off may not have newer root CAs. The
  error is then `PartialChain` or `UntrustedRoot`. Import the missing root through your normal
  certificate management, not in code.
- **Host names.** Wildcards match exactly one label, `*.example.com` does not match `example.com` or
  `a.b.example.com`, and the subject CN is ignored. Connecting by IP address is rejected by the HTTP
  client below.
- **Disposal.** `X509Certificate2` holds a native handle, so the intermediates are disposed in
  `finally`. That matters in an IIS worker process that runs for weeks.

### A Minimal HTTPS Client

`TlsClientProtocol` wraps the `NetworkStream`. After `Connect` returns, the handshake is done and
`protocol.Stream` carries plaintext HTTP. The client sends HTTP/1.0, reads until the server closes,
and only then decides whether the response is complete. Hiding it behind an interface makes it easy
to delete later.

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

Use it only where SChannel fails, and register it like any other dependency:

```csharp
ILegacyHttpsClient client = new BouncyCastleHttpsClient(TimeSpan.FromSeconds(30));
LegacyHttpResponse response = client.Get(new Uri("https://api.example.com/v1/status"));
if (response.StatusCode != 200)
    throw new InvalidOperationException("Status API returned " + response.StatusCode);

// JSON is UTF-8 (RFC 8259). For other media types, read the charset from Content-Type.
string json = Encoding.UTF8.GetString(response.Body);
```

### Notes and Limits

- **Response length (do not remove).** A body is returned only when its length is proven: it must
  equal `Content-Length`, or, when there is no `Content-Length`, the server must have ended the
  connection with a TLS close_notify. Some servers close TCP without close_notify, which Bouncy Castle
  reports as `TlsNoCloseNotifyException`. An attacker on the network path can cause the same thing by
  cutting the connection, so the client treats such a response as possibly truncated and throws unless
  the body matches `Content-Length`. A silently truncated JSON or payment response is worse than an
  error. Do not override `RequiresCloseNotify()` in the TLS client to return `false`: a plain TCP
  close would then look like a clean end of stream.
- **Timeouts.** The constructor's timeout bounds the whole call. When it expires, a timer closes the
  socket, which aborts a blocked connect, handshake or read, even if the server drips one byte at a
  time, and the call throws `TimeoutException`. The connect wait has its own limit because the DNS
  lookup does not notice the close. Socket send and receive timeouts of the same length are only a
  backstop in case the thread pool is too busy to run the timer on time. Without a timeout, a stuck
  call can block an IIS worker thread forever.
- **IPv4 only.** On .NET Framework, `new TcpClient()` opens an IPv4 socket, so an IPv6-only endpoint
  fails. Resolve the host and use `new TcpClient(address.AddressFamily)` if you need IPv6.
- **HTTP parsing.** The request line says `HTTP/1.0`, so servers must not reply with chunked transfer
  coding, and the client throws if any `Transfer-Encoding` header arrives anyway. It splits headers
  from the body on the raw bytes, keeps the body as `byte[]` (decode it with the charset you expect),
  puts headers in a case-insensitive dictionary, rejects malformed or folded header lines and
  repeated `Content-Length` values, and skips interim 1xx responses. Large or streamed responses are a
  sign you should not be doing this by hand.
- **Other methods.** For POST, add `Content-Type` and `Content-Length` headers (HTTP/1.0 has no chunked
  request bodies) and write the body bytes after the blank line.
- **No connection reuse.** Each call is a new TCP connection and a full handshake. That is fine for a
  few calls a minute, not for hundreds per second.
- **Thread safety.** `BouncyCastleHttpsClient` holds no per-call state, so one instance can be shared.
- **Testing.** Tested by the author on 21 December 2026 with BouncyCastle.Cryptography 2.7.0, built as
  C# 7.3 for .NET Framework 4.8 on a Windows 11 machine, against a local SChannel (`SslStream`) test
  server. The client negotiated TLS 1.3 and TLS 1.2, rejected an untrusted self-signed certificate
  with alert 46 (`certificate_unknown`), accepted complete responses with and without close_notify,
  and threw on a short body, on a missing `Content-Length` without close_notify, on
  `Transfer-Encoding`, and with `TimeoutException` on a server that dripped the response, or a TLS
  record during the handshake, one byte at a time past the deadline. It was not tested on Windows
  Server 2008 R2, 2012 or 2012 R2, or against a production API. Test it against your real endpoint from the
  actual old server before you rely on it.

## CSR and PFX for an IIS Binding

This part does not change which TLS versions IIS can serve (that is still SChannel). It only helps if
you want to create the key and CSR in code, for example in a deployment tool. The native options,
`certreq.exe` or the Server Certificates page in IIS Manager, are simpler and keep the private key
non-exportable in the machine store.

### Create a Key and CSR

An RSA 3072 key with SHA-256 is the safest choice for old servers. ECDSA P-256 certificates are smaller
and faster, but support in IIS 7.5 and in older clients is patchy; test before you choose them (for
ECDSA you would use an EC key pair generator and `SHA256WITHECDSA`, not shown here).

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

The private key is written as encrypted PKCS#8 (PBES2 with PBKDF2 and AES-256). Avoid the older
`PemWriter.WriteObject(key, "AES-256-CBC", ...)` overload: it writes the legacy OpenSSL format, whose
password-to-key step is a single MD5 round and cheap to brute-force. Treat the key file as a secret
anyway: keep it off shared drives and out of source control. Send only the `.csr` file to the CA.

The native equivalent with `certreq.exe` uses an INF file (check the `certreq` documentation for the
syntax your OS version supports). `KeySpec = 1` matters on 2008 R2: IIS 7.5 can bind a certificate
whose key lacks it, and the handshake then fails. If it still fails there, also set
`ProviderName = "Microsoft RSA SChannel Cryptographic Provider"` and `ProviderType = 12`.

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

### Build the PFX

When the CA returns the certificate, combine it with the intermediate certificate and the private key:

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

In 2.7.0, `Pkcs12StoreBuilder` defaults to the older PKCS#12 protection: 3DES for the key, 40-bit RC2
for the certificates and a SHA-1 integrity MAC (checked on a PFX written by the code above). That is
weak by today's standards but is what Windows Server 2008 R2 to 2012 R2 can
import; newer AES-based PFX files may fail to import on those versions (verify on your server).
Because the protection is weak, use a long random PFX password, copy the file over a secure channel,
and delete it after import.

### Import and Bind

On Windows Server 2012 or later (IIS 8 and later, which supports SNI):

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

On Windows Server 2008 R2 (IIS 7.5, PowerShell 2.0, no SNI), import with `certutil`, add the site
binding and bind one certificate per IP address and port:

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

The `appid` GUID is the one IIS uses; any GUID works for HTTP.sys. You can also do both steps in IIS
Manager (Server Certificates, then Bindings), which is less error prone for a one-off.

## Security and Operations

- **It is a second TLS stack.** Bouncy Castle is pure managed code. It does not use Windows group
  policy, the SChannel cipher order or FIPS mode settings, and it checks nothing about the certificate
  unless you write the code (as above). Security reviews and pen tests need to know this path exists.
- **Keep it patched.** Bouncy Castle has had real vulnerabilities, for example CVE-2024-29857
  (crafted F2m curve parameters cause excessive CPU use), CVE-2024-30171 (RSA timing side channel, the
  "Marvin" attack) and CVE-2024-30172 (crafted Ed25519 signature causes an infinite loop). The GitHub
  advisories list `BouncyCastle.Cryptography` 2.3.1 as the fixed version. The deprecated 1.8.x
  packages will not get such fixes. Add the package to your dependency scanning and update it with
  the rest of your NuGet packages.
- **FIPS.** `BouncyCastle.Cryptography` is not FIPS validated. Bouncy Castle has a separate FIPS build
  for .NET with its own validation certificate (check its current status on bouncycastle.org). If you
  have a FIPS requirement, talk to compliance before using either.
- **Performance.** Managed crypto is slower than SChannel, and the sample does a full handshake per
  call. Measure CPU on the old server, which is often small.
- **Logging.** Log the negotiated version, the endpoint and the chain status on failure, never the
  request body, headers with tokens, or key material. Count how often the Bouncy Castle path is used, so
  you know when it can be removed.
- **Scope.** Use it for named endpoints only, from configuration. Do not route all outbound traffic
  through it.

## Exit Plan

Bouncy Castle buys time; it does not make an unsupported server safe. As of December 2026, per the
Microsoft lifecycle pages:

| Product | End of extended support | Extended Security Updates (ESU) |
| --- | --- | --- |
| Windows Server 2008 R2 | 14 January 2020 | Ended 10 January 2023 (9 January 2024 on Azure) |
| Windows Server 2012 / 2012 R2 | 10 October 2023 | Ended 13 October 2026 |
| Windows Server 2016 | 12 January 2027 | Check Microsoft for any ESU offer |
| .NET Framework 4.6.2, 4.7, 4.7.1 | 12 January 2027 | Not applicable |
| .NET Framework 4.8 / 4.8.1 | Follows the Windows version it runs on | Not applicable |
| .NET 10 (LTS) | 14 November 2028 | Not applicable |

So all three servers this page is about are out of support, and Windows Server 2016 follows in January
2027. The plan:

1. Move the app to a supported Windows Server (2022 or 2025). On 2022 and later, SChannel has TLS 1.3
   and modern TLS 1.2 suites, and .NET Framework 4.8.1 is supported, so no code change is needed for TLS.
2. If you are rewriting anyway, port to .NET 10 (LTS, supported to 14 November 2028), which uses the OS
   TLS stack on Windows and runs on Linux too.
3. Delete the Bouncy Castle path: remove `BouncyCastleHttpsClient`, switch the `ILegacyHttpsClient`
   registrations back to `HttpClient`, remove the package, and check the "Bouncy Castle used" counter
   stays at zero.

## Checklist

- [ ] SChannel TLS 1.2 enabled (2008 R2) and the server patched as far as it can go.
- [ ] .NET Framework 4.8 installed, app targets 4.7 or later, no hard-coded `SecurityProtocol`.
- [ ] `SchUseStrongCrypto` and `SystemDefaultTlsVersions` set in both registry views.
- [ ] Bouncy Castle used only for endpoints that still fail, behind `ILegacyHttpsClient`.
- [ ] Old `BouncyCastle` / `BouncyCastle.Crypto.dll` / `Portable.BouncyCastle` references removed; `BouncyCastle.Cryptography` 2.7.0 or later.
- [ ] Server certificate chain, revocation and host name are validated; no accept-all code.
- [ ] Overall timeout set; response size capped; body length verified (`Content-Length` or close_notify); `Transfer-Encoding` refused.
- [ ] Package covered by dependency scanning and updated regularly.
- [ ] Inbound modern TLS handled by a proxy or load balancer, not by IIS on the old server.
- [ ] Migration to a supported Windows Server or .NET 10 has a date, and the Bouncy Castle path a removal ticket.

Related: [Reverse Proxy with nginx](/docs/reverse-proxy/nginx) and
[.NET Service Lifetimes](/docs/dotNet/service-lifetimes).

## References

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
