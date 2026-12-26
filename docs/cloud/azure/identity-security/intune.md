---
sidebar_position: 7
description: Manage Windows, macOS, iOS/iPadOS, Android and Linux devices with Microsoft Intune, from enrollment and compliance policies to Conditional Access, app protection and Microsoft Graph automation.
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

Microsoft Intune is Microsoft's cloud service for endpoint management. It enrolls devices, pushes
settings and apps, checks devices against compliance rules and protects work data inside apps. Its
real value for an engineer is the link to Microsoft Entra ID: Intune reports whether a device is
compliant, and Conditional Access uses that signal to allow or block sign-in. This page covers the
parts I set up first in a new tenant, the order I roll them out, and the automation hooks.

| Item | Value |
| --- | --- |
| What it is | Cloud endpoint management: MDM for devices, MAM for apps |
| Admin portal | Microsoft Intune admin center |
| Platforms | Windows, macOS, iOS/iPadOS, Android, Linux, ChromeOS |
| Identity and access | Microsoft Entra ID device identity, compliance state, Conditional Access |
| Automation | Microsoft Graph `deviceManagement` APIs, Microsoft Graph PowerShell |
| Base license | Intune Plan 1, usually through a Microsoft 365 bundle |

Checked against the official docs in December 2026.

Related pages: [Zero Trust on Azure](/docs/cloud/azure/identity-security/zero-trust) explains where
device compliance fits in the wider Conditional Access design.
[Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api) covers tokens and
permissions. [Microsoft Entra ID](/docs/cloud/azure/microsoft-entra-id) covers the tenant, users
and groups that Intune targets.

## What Intune does

### MDM and MAM

Intune has two management models. You can use one or both.

| Model | What you manage | Typical use |
| --- | --- | --- |
| **MDM** (mobile device management) | The whole device: enrollment, settings, apps, encryption, updates, wipe | Corporate laptops and phones |
| **MAM** (mobile application management) | Work data inside apps, through app protection policies | Personal phones (BYOD), contractors |

App protection policies work on devices enrolled in Intune, on devices enrolled in a third party
MDM, and on devices that are not enrolled at all. The last case is called **MAM without
enrollment**. It is the usual answer when staff want Outlook and Teams on a personal phone but do
not want IT to manage the whole phone.

### Supported platforms

Intune supports Android, iOS/iPadOS, Linux, macOS, Windows and ChromeOS. The supported versions
move every year, so check the platform page before you set a minimum OS version.

| Platform | Supported in December 2026 | Notes |
| --- | --- | --- |
| Windows | Windows 11 editions, Windows 365 Cloud PCs, LTSC | Windows 10 reached end of support on October 14, 2025 and is now only "allowed" |
| macOS | macOS 15 and later | macOS 13 and later can still enroll |
| iOS/iPadOS | iOS/iPadOS 18 and later | iOS/iPadOS 16 and later can still enroll. App protection needs iOS 17 or later |
| Android | Android 10 and later for user based methods | Android 8 and later for dedicated and AOSP userless devices |
| Linux | Ubuntu Desktop 24.04 and 26.04 LTS (GNOME), RHEL 9 and 10 | BYOD enrollment for access to work resources in Microsoft Edge |
| ChromeOS | Supported | App protection policies are not supported |

Android device administrator management is deprecated and is no longer available on devices with
Google Mobile Services. Use Android Enterprise instead. Cloned images of devices that are already
enrolled are not supported.

### Licensing

- **Intune Plan 1** is the base license. Most organizations get it inside a Microsoft 365 bundle
  such as Microsoft 365 E3 or E5.
- **Intune Plan 2** and the **Intune Suite** are add-ons on top of Plan 1. They add features such
  as Remote Help and Advanced Analytics.
- Device only licenses exist for shared devices, but they do not support app protection policies,
  Conditional Access or user based features.
- Automatic Windows enrollment and Windows Autopilot also need Microsoft Entra ID P1 or P2.

:::warning

Licensing names and bundles change. Check the official licensing page and your agreement before
you plan a rollout. Do not rely on this summary for purchasing decisions.

:::

## How compliance reaches Conditional Access

```mermaid
flowchart LR
  A["Device enrolls in Intune"] --> B["Device registered or joined in Microsoft Entra ID"]
  B --> C["Intune evaluates compliance policies"]
  C --> D["Compliance state written to the Entra device object"]
  D --> E{"Conditional Access: require compliant device"}
  E -- "Compliant" --> F["Access to Microsoft 365 and other apps"]
  E -- "Not compliant" --> G["Blocked, user sees remediation steps"]
```

1. When a device enrolls, it also registers in Microsoft Entra ID. Windows devices are usually
   Microsoft Entra joined. Phones and personal devices are usually registered.
2. Intune evaluates the compliance policies assigned to the user or the device.
3. Intune reports the result to Microsoft Entra ID as the device compliance state.
4. A Conditional Access policy with the grant control **Require device to be marked as
   compliant** reads that state at sign-in.

Without a compliance policy, this chain does nothing useful. Microsoft's own guidance says to create
a compliance policy and confirm at least one compliant device before you turn the Conditional
Access policy on.

## Prerequisites

| Item | Why it matters |
| --- | --- |
| **MDM authority** set to Intune | Users cannot enroll devices until the MDM authority is set. Options are Intune standalone, co-management with Configuration Manager, or Basic Mobility and Security |
| **Licenses** assigned to users | Users need an Intune license to enroll and to be covered by user targeted policies |
| **MDM user scope** in automatic enrollment | Controls which users' Windows devices enroll automatically. Values are None, Some or All. Needs Microsoft Entra ID P1 or P2 |
| **Apple MDM push certificate** | Required to manage any iOS/iPadOS or macOS device |
| **Apple enrollment program token** | Required for automated device enrollment through Apple Business or Apple School Manager |
| **Managed Google Play connection** | Required for every Android Enterprise option: work profile, fully managed and dedicated |
| **Admin roles** | Use Intune built in roles such as Intune Administrator only where needed. Use scope tags to split regions or teams |

For Windows BYOD, do not put the same users in both the MDM user scope and the MAM user scope. If
both are enabled for a user, the MAM scope wins and the device does not enroll in MDM.

:::danger

The Apple MDM push certificate is valid for 365 days. After it expires there is a 30 day grace
period, then Apple devices stop talking to Intune. Renew it with the **same Apple ID** and choose
**Renew** on the existing certificate. Creating a new certificate instead is widely reported to force
every Apple device to re-enroll. The Microsoft page does not state this, so treat it as unverified,
but do not find out in production.

Microsoft recommends a company email address for the Apple ID, monitored by more than one person,
for example through a distribution list. Never use a personal Apple ID. Put the renewal date in a
team calendar.

:::

To connect Managed Google Play, sign in with an account that has the Intune Administrator role. You
can link the connection to a Microsoft Entra account instead of a Gmail account.

## Enrollment options

| Platform | Corporate owned | Personal (BYOD) |
| --- | --- | --- |
| Windows | Windows Autopilot (user driven or self deploying), Microsoft Entra join with automatic enrollment, bulk enrollment with a provisioning package, Group Policy for hybrid joined devices, co-management with Configuration Manager | Connect a work or school account in Settings, the Company Portal app, or "Allow my organization to manage my device" at a Microsoft 365 app sign-in |
| macOS | Automated device enrollment through Apple Business or Apple School Manager, Apple Configurator | BYOD enrollment through the Company Portal app |
| iOS/iPadOS | Automated device enrollment (supervised), Apple Configurator | Apple User Enrollment, Apple Device Enrollment, or MAM without enrollment |
| Android | Android Enterprise fully managed, corporate owned work profile, dedicated, zero-touch; AOSP for devices without Google Mobile Services | Android Enterprise personally owned work profile, or MAM without enrollment |
| Linux | Not applicable | BYOD enrollment for access to work resources in Microsoft Edge. No admin setup is needed to enable it |

**Enrollment restrictions** stop the wrong devices from enrolling:

- **Device platform restrictions** block by platform, OS version, manufacturer (Android only) or
  ownership. A common setting is to block personally owned Windows enrollment.
- **Device limit restrictions** cap how many devices one user can enroll. The range is 1 to 15.
  They do not apply to shared device scenarios such as Windows Autopilot.

## Core policies

### Compliance policies

A compliance policy is a set of rules a device must meet, for example a minimum OS version,
BitLocker or FileVault on, Secure Boot on, a password set, or a maximum Defender for Endpoint risk
level.

Each policy has **actions for noncompliance**:

- **Mark device noncompliant** is the default action. It cannot be removed, but you can change its
  schedule. A schedule of 3 days gives users a 3 day grace period before Conditional Access blocks
  them.
- Optional actions include sending an email to the user, sending a push notification, remote lock,
  and add device to retire list (an admin must then retire it from the list).
- Schedules range from 0 to 365 days. The admin center accepts quarter day steps. Other decimals
  need Microsoft Graph.

Two tenant wide **compliance policy settings** live under **Endpoint security > Device compliance >
Compliance policy settings**:

| Setting | Default | What I set |
| --- | --- | --- |
| Mark devices with no compliance policy assigned as | Compliant | **Not compliant** once Conditional Access requires compliance, so an unassigned device does not slip through |
| Compliance status validity period (days) | 30 | Keep 30 unless you have a reason. The range is 1 to 120 |

If you assign a compliance policy to a user, Intune checks every device that user enrolls. Device
group assignments are still useful for reporting and for shared devices.

### Configuration profiles and the Settings catalog

Configuration profiles push settings to devices: Wi-Fi, VPN, certificates, restrictions, browser
settings and so on. The **Settings catalog** is the profile type I use by default. It lists the
available settings in one searchable place, so you do not have to find the right template first.
Templates still exist for some scenarios that the Settings catalog does not cover.

### Endpoint security

Endpoint security policies are focused views of security settings, which are easier to review than
a large configuration profile.

| Platform | Endpoint security policy types |
| --- | --- |
| Windows | Antivirus, disk encryption (BitLocker), firewall, endpoint detection and response, attack surface reduction, App Control for Business, account protection |
| macOS | Antivirus, disk encryption (FileVault), firewall, endpoint detection and response |
| Linux | Antivirus, endpoint detection and response |

Do not configure the same setting in an endpoint security policy, a security baseline and a
configuration profile at the same time. Microsoft's guidance is to avoid that overlap, and in my
experience the result is a conflict in the reports that someone has to untangle.

### Windows updates

**Update rings** apply Windows Update client policies to groups of devices. They control deferral
periods, deadlines, restart behavior and the user experience. Create several rings, for example
pilot and broad, and give the pilot ring shorter deferrals.

The Intune Windows update APIs and the separate Windows updates APIs in Microsoft Graph conflict
with each other. Pick one approach for automation.

### Apps

| App type | Notes |
| --- | --- |
| **Win32** | Wrap the installer with the Microsoft Win32 Content Prep Tool (`IntuneWinAppUtil.exe`) into a `.intunewin` file. Supports detection rules, requirements and dependencies. Maximum 30 GB per app. The installer must run silently |
| **Microsoft Store app** | Add the app by its Microsoft Store entry. The publisher handles updates |
| **Line-of-business (LOB)** | Upload `.msi`, `.msix` or `.appx` for Windows, `.pkg` for macOS, `.ipa` for iOS/iPadOS, `.apk` for Android |
| **Managed Google Play** | Approve and assign Android apps through the Managed Google Play connection |

Win32 apps install through the Intune management extension (IME), which checks for new Win32
assignments every hour. Assign apps as **Required** (install automatically), **Available**
(user installs from Company Portal) or **Uninstall**.

The detection rule is the most common source of Win32 failures. If it checks the wrong file,
registry key or MSI product code, Intune reports a failed install even when the app is installed, or
it reinstalls the app on every cycle.

### App protection policies

App protection policies control what users can do with work data inside managed apps such as
Outlook, Teams and Edge: require a PIN, block copy and paste to personal apps, block save as to
personal storage, and wipe work data from the app. Microsoft publishes a data protection framework
with three levels. Level 1 is enterprise basic protection. Start there for BYOD and raise the level
for users who handle sensitive data.

## Assignments

Assignments decide who or what gets a policy.

- **Groups.** Assign to Microsoft Entra user groups or device groups. Use static groups for pilots
  and dynamic groups for broad rings.
- **Include and exclude.** Exclusions win. I keep one exclusion group per policy so I can pull a
  broken device out quickly.
- **Assignment filters.** Filters narrow an assignment by device properties such as OS version,
  manufacturer, model or ownership, in include or exclude mode. They work for managed devices and
  managed apps. A tenant can have up to 200 filters and each filter can be up to 3,072 characters.
  Filters are evaluated when the device enrolls or checks in, with no extra delay. Dynamic groups
  can take a while to update their membership.

User versus device targeting gotchas:

- A policy assigned to a user follows that user to every device they enroll. A policy assigned to a
  device group applies whoever signs in.
- Shared and kiosk devices often have no primary user. Target them with device groups or filters.
- Avoid mixing user and device groups for include and exclude on the same policy. Excluding a device
  group from a user targeted policy can behave differently from what you expect, depending on the
  policy type. Test it in the pilot ring first.

## Conditional Access integration

Conditional Access is a Microsoft Entra ID feature (needs P1 or P2). You can configure it from either
the Entra admin center or the Intune admin center; both open the same node. See
[Conditional Access in Intune](https://learn.microsoft.com/intune/intune-service/protect/conditional-access).
The baseline policy is:

1. Create and assign compliance policies first. Confirm at least one device is compliant.
2. In the Microsoft Entra admin center, create a policy for **All users**. Exclude your emergency
   access (break-glass) accounts and, if you use Microsoft Entra Connect, the Directory
   Synchronization Accounts role.
3. Target **All resources**, set the grant control to **Require device to be marked as compliant**.
4. Set the policy to **Report-only**. Review the sign-in logs and the policy impact for at least a
   week.
5. Switch the policy to **On** after the report shows no unexpected blocks.

The compliant device control does not block Intune enrollment itself, so new devices can still
enroll after the policy is on. Some organizations start with a softer policy: require a compliant
device, a Microsoft Entra hybrid joined device, or MFA. The
[Zero Trust page](/docs/cloud/azure/identity-security/zero-trust) shows how this policy fits with
the other baseline policies.

## Automation with Microsoft Graph

Intune is managed through the Microsoft Graph `deviceManagement` APIs. Using these APIs still
requires Intune licensing in the tenant. Personal Microsoft accounts are not supported.

### Permissions

| Task | Least privileged permission | Delegated | Application |
| --- | --- | --- | --- |
| List managed devices | `DeviceManagementManagedDevices.Read.All` | Yes | Yes |
| Device actions such as sync or retire | `DeviceManagementManagedDevices.PrivilegedOperations.All` | Yes | Yes |
| Read compliance and configuration policies | `DeviceManagementConfiguration.Read.All` | Yes | Yes |
| Create or change compliance and configuration policies | `DeviceManagementConfiguration.ReadWrite.All` | Yes | Yes |
| Manage apps | `DeviceManagementApps.ReadWrite.All` | Yes | Yes |

Use delegated permissions for an admin running a script interactively. Use application permissions
for unattended jobs, with an app registration that has only the permissions the job needs and a
certificate instead of a client secret. See
[App registration](/docs/cloud/azure/identity-security/app-registration) for the setup.

### List managed devices

```bash
# Placeholder token. Get a real one with MSAL or Azure CLI. Never commit tokens.
TOKEN="<access-token>"

curl -s \
  -H "Authorization: Bearer $TOKEN" \
  "https://graph.microsoft.com/v1.0/deviceManagement/managedDevices"
```

The response is paged. Follow `@odata.nextLink` until it is absent.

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

### Create and assign a compliance policy

The request body for a Windows compliance policy. Save it as `windows-compliance.json`.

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

The property names come from the v1.0 `windows10CompliancePolicy` reference. The
`scheduledActionsForRule` block sets the "mark noncompliant" action with a 72 hour grace period.
`scheduledActionsForRule` is a documented relationship of the v1.0
[deviceCompliancePolicy resource](https://learn.microsoft.com/graph/api/resources/intune-deviceconfig-devicecompliancepolicy?view=graph-rest-1.0).
That page describes it as required when you create a per-platform compliance policy, but the v1.0
create example omits it. I have not verified whether the service rejects a create request without
it, so test in a lab tenant first. `osMinimumVersion` is an example value; set it from your own baseline.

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

### Python with an app registration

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

### Infrastructure as code

The official `hashicorp/azurerm` and `hashicorp/azuread` Terraform providers manage Azure resources
and Microsoft Entra objects. I did not find Intune policy resources in them. For Intune as code the
options are:

- The community `deploymenttheory/microsoft365` Terraform provider, which calls Microsoft Graph
  v1.0 and beta. It is community tier, not a Microsoft or HashiCorp product, so pin the version and
  review changes before you upgrade.
- Scripts that export policies from Graph as JSON, keep them in Git, and apply them with
  `Invoke-MgGraphRequest` in a pipeline.

Whichever you use, keep the Entra groups and Conditional Access policies in the same review process
as the Intune policies, because a compliance change can lock users out.

## Remediations

Remediations are pairs of PowerShell scripts that Intune runs on Windows devices on a schedule. The
detection script runs first. The remediation script runs only when detection exits with code 1.

Requirements I checked:

- Users need Windows Enterprise E3 or E5 (included in Microsoft 365 F3, E3 and E5), Windows
  Education A3 or A5 (included in Microsoft 365 A3 and A5), or Windows VDA per user.
- Devices must be enrolled in Intune and run Windows Enterprise, Professional or Education.
- An Intune Service Administrator must confirm the licensing requirement before first use.
- Script output is capped at 2,048 characters. If you enable **Enforce script signature check**,
  save scripts as UTF-8 without a BOM.
- Each script package has **Run this script using the logged-on credentials** and **Run script in
  64-bit PowerShell** options. Turn the first on only when the script needs the user context. Set
  the second to Yes if the script touches 64-bit registry paths. Its default is No.

Detection script. This example checks that the Windows Time service is running.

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

Remediation script.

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

Keep the output short and useful. It shows up in the Intune report and is the first thing you read
when a remediation fails.

## Rollout plan

| Ring | Who | What to enable | Exit criteria |
| --- | --- | --- | --- |
| 0. Lab | IT test devices | Everything, including the compliance policies and the Conditional Access policy in Report-only | Policies apply without conflicts, apps install, devices report compliant |
| 1. Pilot | IT staff and a few volunteers from each department | Enrollment, compliance, configuration, endpoint security, pilot update ring | One to two weeks without unexpected blocks or broken apps |
| 2. Early adopters | About 10 percent of users across platforms | Same policies, app protection for BYOD | Help desk tickets stay low, Report-only shows no surprise blocks |
| 3. Broad | Everyone | Broad update ring, Conditional Access switched to On, "no compliance policy" set to Not compliant | Compliance rate stable, break-glass accounts tested |

Communicate before ring 2. Users need to know why the Company Portal app asks for enrollment and
what IT can and cannot see on a personal device.

## Troubleshooting and pitfalls

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Device is enrolled but Conditional Access says not compliant | Compliance not evaluated yet, the user signed in from a different device record, or the browser did not pass the device identity | Sync the device from Company Portal or the admin center, check the device in Entra ID matches the Intune record, use a supported browser or sign in with the device certificate |
| All Apple devices stop checking in | Apple MDM push certificate expired | Renew with the same Apple ID inside the 30 day grace period. Do not let the grace period run out |
| Users cannot enroll | Enrollment restriction blocks the platform or ownership, device limit reached, missing license, or user not in the MDM user scope | Check the enrollment failure reason, the restriction priority and the user's license |
| Duplicate devices for one machine | Device was re-imaged or re-enrolled without removing the old record | Use device cleanup rules in Intune, and clean stale device objects in Entra ID separately |
| Policy change does not reach the device | Check in interval. After enrollment devices check in often, then about every 8 hours | Trigger a sync. Removing settings after a group change can take 7 hours or more |
| Win32 app shows failed but is installed, or reinstalls every cycle | Wrong detection rule | Fix the detection rule to match exactly what the installer writes |
| Settings show conflict | The same setting is set in two policies with different values | Keep each setting in one policy type. Use the per setting report to find the other policy |
| Automation gets 403 from Graph | Missing permission, no admin consent, or wrong permission type | Check the token's `roles` (application) or `scp` (delegated) claim against the table above |

## Checklist

- [ ] MDM authority set to Intune, licenses assigned, Entra ID P1 or P2 available
- [ ] MDM user scope set to a pilot group, MAM user scope reviewed for Windows BYOD
- [ ] Apple MDM push certificate created with a shared mailbox, renewal date in a team calendar
- [ ] Managed Google Play connected with a Microsoft Entra account
- [ ] Enrollment restrictions block personal Windows enrollment if you do not support it
- [ ] Compliance policies per platform with a grace period that matches your support process
- [ ] "Mark devices with no compliance policy assigned as" set to Not compliant before Conditional Access goes live
- [ ] Settings catalog and endpoint security policies with no overlapping settings
- [ ] Update rings for pilot and broad
- [ ] Win32 apps with tested detection rules
- [ ] App protection policies for BYOD phones
- [ ] Conditional Access "require compliant device" tested in Report-only, break-glass accounts excluded and tested
- [ ] Graph automation uses a least privilege app registration with a certificate
- [ ] Device cleanup rules and Entra stale device cleanup scheduled

## References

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
