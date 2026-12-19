---
sidebar_position: 6
description: Apply Zero Trust on Azure by mapping verify explicitly, least privilege and assume compromise to concrete controls, with a reference architecture, a phased roadmap and Terraform examples.
author: ShigureDD
tags:
  - Azure
  - Zero Trust
  - Microsoft Entra ID
  - Security
  - Terraform
keywords:
  - Zero Trust
  - Conditional Access
  - phishing-resistant MFA
  - break-glass accounts
  - Private Endpoint
  - Azure Policy
  - PIM
  - managed identity
  - azuread_conditional_access_policy
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Zero Trust on Azure

Zero Trust is a security strategy, not a product. It replaces "inside the network means trusted"
with a decision on every access request, based on identity, device, location, workload and data.
This page is how I turn the principles into concrete Azure controls for a typical web app: who can
sign in, how services talk to each other without secrets, how data stays off the public internet,
and how guardrails stop drift.

| Item | Value |
| --- | --- |
| Principles | Verify explicitly, use least privilege access, assume compromise |
| Identity control plane | Microsoft Entra ID (Conditional Access, MFA, PIM) |
| Network controls | Private Endpoints, disabled public access, NSGs, Azure Firewall, Azure Bastion |
| Guardrails and visibility | Azure Policy, Defender for Cloud, Microsoft Sentinel |
| Regions in examples | East Asia (Hong Kong), Southeast Asia (Singapore) |
| Terraform providers used below | hashicorp/azurerm `~> 5.16`, hashicorp/azuread `~> 3.10` |

Checked against the official docs in December 2026.

Related pages: [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication),
[App roles](/docs/cloud/azure/identity-security/app-roles) and
[Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api) cover the identity
pieces used here in more depth.

## The three principles

| Principle | What it means in practice |
| --- | --- |
| **Verify explicitly** | Authenticate and authorize every request using all available signals: user, device, location, application, risk and data sensitivity |
| **Use least privilege access** | Just-in-time and just-enough access, risk-based policies, and data protection, so a compromised identity can do as little as possible |
| **Assume compromise** | Design as if an attacker is already inside: segment, encrypt end to end, monitor, and limit blast radius. Microsoft previously called this "assume breach" |

Microsoft's current guidance organizes the work into technology pillars: **identity, endpoints,
applications, data, infrastructure, network and AI**. These are the technologies in the Microsoft
Security Adoption Framework and the pillars of the Zero Trust Workshop. Older material also listed
visibility, automation and orchestration as a pillar; that work now sits in the security
disciplines that run across all the pillars (security operations, governance), so you still need
it.

## When to use this approach (and when not to)

Use it for every production workload; Zero Trust is the default posture, not an extra feature. What
changes is **how far** you go:

- A small internal tool: security defaults or a few Conditional Access policies, managed identity,
  Key Vault, and public network access disabled on data services.
- A customer-facing system with sensitive data: all of the above plus Private Endpoints
  everywhere, PIM, Defender plans, Sentinel and Azure Policy in deny mode.

Do not treat Zero Trust as a one-off project or buy a tool and call it done. And do not turn on
blocking policies tenant-wide on day one: that is how admins lock themselves out.

## Principles mapped to Azure controls

| Control | Principle | What I do | Licensing note |
| --- | --- | --- | --- |
| Phishing-resistant MFA | Verify explicitly | Passkeys (FIDO2), Windows Hello for Business or certificate-based auth for admins first, then everyone; enforce with Conditional Access authentication strengths | Authentication strengths need Conditional Access (P1) |
| Conditional Access | Verify explicitly | Require MFA, block legacy authentication, require compliant devices for admins, report-only first | Microsoft Entra ID P1; risk-based policies need P2 |
| Security defaults | Verify explicitly | Only for tenants without P1; turn them off when you move to Conditional Access | Free |
| Managed identities and workload identity federation | Least privilege | No client secrets for Azure-hosted code or CI/CD; federated credentials for GitHub Actions | Free |
| Privileged Identity Management (PIM) | Least privilege | No standing Global Administrator; eligible roles with approval and time limits | Needs Entra ID P2 or Entra ID Governance licences; check licensing fundamentals |
| Azure RBAC and management groups | Least privilege | Built-in roles at the narrowest scope; management groups for shared policy and access; avoid Owner at subscription level | Free |
| Private Endpoints and Private Link | Assume compromise | Data services reachable only on private IPs inside your VNet | Billed per endpoint and data processed |
| Disable public network access | Assume compromise | `publicNetworkAccess` disabled on SQL, Storage, Key Vault and others | Free |
| Network segmentation and NSGs | Assume compromise | Separate subnets per tier, deny by default between them | Free |
| Azure Firewall | Assume compromise | Central egress control and filtering for spoke VNets | Billed per deployment and data processed |
| Azure Bastion | Assume compromise | No public RDP or SSH on VMs; connect through Bastion | Billed per hour and data |
| Key Vault with Azure RBAC | Least privilege | RBAC permission model (default for new vaults from API version 2026-02-01), private endpoint, purge protection | Per operation pricing |
| Defender for Cloud and secure score | Assume compromise | Foundational CSPM (free) for posture and secure score; Defender plans for workload protection | Foundational CSPM free; plans paid |
| Microsoft Sentinel | Assume compromise | SIEM and SOAR over Entra, Azure and Defender logs; Microsoft recommends using it in the Defender portal | Billed by data ingestion and retention |
| Azure Policy | Least privilege, assume compromise | Audit first, then deny: public network access, allowed regions, required tags, diagnostics | Free for Azure resources |
| Encryption and data classification (Microsoft Purview) | Assume compromise | Encryption at rest is on by default; TLS 1.2 or later in transit; customer-managed keys where required; Purview to discover and label sensitive data | Purview features depend on licence |

Exact prices change; check the Azure pricing pages before committing.

## Reference architecture

An App Service web app and API in East Asia, Azure SQL behind a Private Endpoint, Entra ID for
users and managed identity for service-to-service calls. A geo-replica in Southeast Asia handles
disaster recovery.

```mermaid
flowchart LR
    U["User with passkey"] -->|"Sign-in, Conditional Access, MFA"| E["Microsoft Entra ID"]
    U -->|"HTTPS"| W["Web app (App Service, East Asia)"]
    W -->|"Access token with app roles"| A["API (App Service, East Asia)"]
    subgraph V["VNet (East Asia)"]
        PE1["Private Endpoint: API"]
        PE2["Private Endpoint: Azure SQL"]
        PE3["Private Endpoint: Key Vault"]
    end
    W -->|"VNet integration"| PE1
    PE1 --> A
    A -->|"VNet integration, managed identity"| PE2
    A -->|"Managed identity"| PE3
    PE2 --> S["Azure SQL (public access disabled)"]
    PE3 --> K["Key Vault (RBAC)"]
    S -.->|"Geo-replication"| S2["Azure SQL geo-replica (Southeast Asia)"]
```

How the pieces line up with the principles:

- **Verify explicitly:** users sign in through Entra ID with Conditional Access; the web app uses
  [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication) or
  Microsoft.Identity.Web; the API validates tokens and checks
  [app roles](/docs/cloud/azure/identity-security/app-roles).
- **Least privilege:** each app has its own managed identity with only the roles it needs (SQL
  database roles, Key Vault Secrets User); no shared secrets.
- **Assume compromise:** the API and SQL have no public endpoints; inbound traffic to the API
  comes through a private endpoint (or [API Management](/docs/cloud/azure/api-management-service)
  in front of it); SQL uses Entra-only authentication. See [Azure SQL](/docs/cloud/azure/azure-sql)
  and [App Service](/docs/cloud/azure/app-service) for the service details.

## Phased adoption roadmap

| Phase | Focus | Concrete steps | Done when |
| --- | --- | --- | --- |
| 0. Prepare | Do not lock yourself out | Create two or more cloud-only break-glass accounts with phishing-resistant credentials; alert on their use; inventory admins and apps | Break-glass accounts tested and monitored |
| 1. Identity basics | Verify explicitly | Conditional Access in report-only: MFA for admins, MFA for all users, block legacy authentication; then enable | Policies enabled, sign-in logs show no unexpected failures |
| 2. Privileged access | Least privilege | PIM for directory and Azure roles; phishing-resistant MFA for admins; remove standing Owner and Global Administrator | No permanent privileged assignments except break-glass |
| 3. Workload identity | Least privilege | Managed identities for apps; workload identity federation for CI/CD; Key Vault with RBAC; remove client secrets | No secrets in app settings or pipelines |
| 4. Network and data | Assume compromise | Private Endpoints for SQL, Storage and Key Vault; disable public network access; NSGs between tiers; Bastion instead of public RDP or SSH | Data services unreachable from the internet |
| 5. Guardrails | Assume compromise | Azure Policy in audit, then deny; management group structure; Defender for Cloud recommendations | New resources cannot drift from the baseline |
| 6. Detect and respond | Assume compromise | Defender plans on critical workloads; Sentinel with Entra and Azure activity data; incident runbooks | Alerts reach a person who acts on them |

Note: Azure now enforces **mandatory MFA** for Azure sign-ins. Phase 1 (from October 2024) covers
the Azure portal, Microsoft Entra admin center and Intune admin center. Phase 2 (gradual
enforcement from October 1, 2025) covers Azure CLI, Azure PowerShell, the Azure mobile app,
infrastructure as code tools and REST API endpoints for create, update and delete operations. User
accounts used in automation must move to managed identities or workload identities.

## Terraform step by step

All examples are illustrative. Run Conditional Access changes from a locked-down pipeline identity
with `Policy.ReadWrite.ConditionalAccess` and `Policy.Read.All` (application permissions), and keep
the state file protected: it describes your security controls.

### Providers and shared resources

```hcl
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
  }
}

provider "azurerm" {
  features {}
}

provider "azuread" {}

variable "break_glass_object_ids" {
  description = "Object IDs of the emergency access accounts, excluded from blocking policies"
  type        = list(string)
  default = [
    "00000000-0000-0000-0000-000000000000",
    "11111111-1111-1111-1111-111111111111",
  ]
}

variable "sql_admin_group_object_id" {
  description = "Object ID of the Entra group that administers Azure SQL"
  type        = string
  default     = "11111111-1111-1111-1111-111111111111"
}

resource "azurerm_resource_group" "app" {
  name     = "rg-contoso-app-eas"
  location = "eastasia"
}
```

### 1. Conditional Access: require MFA for admin roles (report-only first)

```hcl
resource "azuread_conditional_access_policy" "admins_require_mfa" {
  display_name = "CA001 Require MFA for admin roles"
  # Start in report-only, review the sign-in logs, then change to "enabled"
  state = "enabledForReportingButNotEnforced"

  conditions {
    client_app_types = ["all"]

    applications {
      included_applications = ["All"]
    }

    users {
      included_roles = [
        "62e90394-69f5-4237-9190-012177145e10", # Global Administrator
        "e8611ab8-c189-46e8-94e1-60213ab1f814", # Privileged Role Administrator
        "194ae4cb-b126-40b2-bd5b-6091b380977d", # Security Administrator
        "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3", # Application Administrator
      ]
      excluded_users = var.break_glass_object_ids
    }
  }

  grant_controls {
    operator          = "OR"
    built_in_controls = ["mfa"]
  }
}
```

Once MFA for admins is stable, I move admins to a **phishing-resistant authentication strength**
instead of plain MFA. In Terraform that means replacing `built_in_controls` with
`authentication_strength_policy_id` pointing at the authentication strength (IDs start with
`/policies/authenticationStrengthPolicies/`); look up the ID in your tenant rather than copying one.
The azuread provider applies Conditional Access changes slowly by design (about one request per
second), so large policy sets take a while.

### 2. Azure SQL with Entra-only authentication and no public access

```hcl
resource "azurerm_mssql_server" "sql" {
  name                          = "sql-contoso-eas"
  resource_group_name           = azurerm_resource_group.app.name
  location                      = azurerm_resource_group.app.location
  version                       = "12.0"
  minimum_tls_version           = "1.2"
  public_network_access_enabled = false

  azuread_administrator {
    login_username              = "sg-contoso-sql-admins"
    object_id                   = var.sql_admin_group_object_id
    azuread_authentication_only = true
  }
}
```

No `administrator_login` or password: with Entra-only authentication there is no SQL login to leak.

### 3. Private Endpoint and private DNS for Azure SQL

```hcl
resource "azurerm_virtual_network" "app" {
  name                = "vnet-contoso-eas"
  location            = azurerm_resource_group.app.location
  resource_group_name = azurerm_resource_group.app.name
  address_space       = ["10.20.0.0/16"]
}

resource "azurerm_subnet" "private_endpoints" {
  name                            = "snet-private-endpoints"
  resource_group_name             = azurerm_resource_group.app.name
  virtual_network_name            = azurerm_virtual_network.app.name
  address_prefixes                = ["10.20.1.0/24"]
  default_outbound_access_enabled = false
}

resource "azurerm_private_dns_zone" "sql" {
  name                = "privatelink.database.windows.net"
  resource_group_name = azurerm_resource_group.app.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "sql" {
  name                 = "link-sql-vnet-contoso-eas"
  private_dns_zone_id  = azurerm_private_dns_zone.sql.id
  virtual_network_id   = azurerm_virtual_network.app.id
  registration_enabled = false
}

resource "azurerm_private_endpoint" "sql" {
  name                = "pe-sql-contoso-eas"
  location            = azurerm_resource_group.app.location
  resource_group_name = azurerm_resource_group.app.name
  subnet_id           = azurerm_subnet.private_endpoints.id

  private_service_connection {
    name                           = "psc-sql-contoso-eas"
    private_connection_resource_id = azurerm_mssql_server.sql.id
    subresource_names              = ["sqlServer"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "default"
    private_dns_zone_ids = [azurerm_private_dns_zone.sql.id]
  }
}
```

The App Service apps need VNet integration into this VNet (or a peered one) so that
`sql-contoso-eas.database.windows.net` resolves to the private IP.

### 4. Azure Policy: deny public network access on Azure SQL

This uses the built-in policy "Public network access on Azure SQL Database should be disabled"
(definition ID `1b8ca024-1d5c-4dec-8995-b1a932b41780`, effect parameter `Audit`, `Deny` or
`Disabled`, default `Audit`). I run it in `Audit` first, fix what it finds, then switch to `Deny`.

```hcl
resource "azurerm_resource_group_policy_assignment" "deny_sql_public_access" {
  name                 = "deny-sql-public-network-access"
  resource_group_id    = azurerm_resource_group.app.id
  policy_definition_id = "/providers/Microsoft.Authorization/policyDefinitions/1b8ca024-1d5c-4dec-8995-b1a932b41780"

  parameters = jsonencode({
    effect = {
      value = "Deny"
    }
  })
}
```

In a real estate I assign policies at a management group, not per resource group, so every new
subscription inherits them.

## Portal summary

1. **Break-glass first:** create the emergency access accounts, register passkeys, store
   credentials offline, and set an alert on their sign-ins.
2. **Conditional Access:** Entra admin center, Conditional Access, create policies from templates
   in **Report-only**; use the What If tool and the sign-in logs to check impact; then enable.
3. **PIM:** make privileged directory and Azure roles eligible instead of active.
4. **Workloads:** enable managed identities, grant Azure RBAC roles at resource scope, move secrets
   into Key Vault (RBAC model).
5. **Network:** add Private Endpoints, set public network access to disabled, integrate App
   Service with the VNet.
6. **Guardrails and detection:** assign Azure Policy, review Defender for Cloud recommendations
   and secure score, connect data to Sentinel.

## Limits and licensing

| Item | Value or requirement | Source |
| --- | --- | --- |
| Security defaults | Intended for tenants on the free tier; not used together with Conditional Access | Security defaults |
| Conditional Access | Microsoft Entra ID P1 (also included in bundles such as Microsoft 365 Business Premium) | Conditional Access overview |
| Risk-based Conditional Access | Microsoft Entra ID P2 (ID Protection) | Conditional Access overview |
| PIM | Requires Entra ID P2 or Entra ID Governance licences for the users who benefit | Entra ID Governance licensing fundamentals |
| Report-only mode | Evaluates and logs results without enforcing | Report-only mode docs |
| Mandatory Azure MFA | Phase 1 from October 2024 (portals), Phase 2 from October 1, 2025 (CLI, PowerShell, IaC, REST for create, update, delete) | Mandatory MFA docs |
| Key Vault permission model | Azure RBAC is the default for new vaults from API version 2026-02-01 | Key Vault RBAC guide |
| Defender for Cloud | Foundational CSPM is free; Defender CSPM and workload plans are paid | Defender for Cloud overview |

## Cost notes

- Identity controls depend on licences: plan P1 for Conditional Access, P2 for risk-based policies
  and ID Protection, and check PIM licensing before rolling it out.
- Private Endpoints, Azure Firewall, Azure Bastion, Defender plans and Sentinel ingestion all have
  running costs. Sentinel is usually the one that surprises people: control which logs you send.
- Disabling public access, Azure Policy, managed identities and RBAC cost nothing.
- See [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
  and the [Defender for Cloud pricing page](https://azure.microsoft.com/en-us/pricing/details/defender-for-cloud/)
  for current plans.

## Security best practices

- Keep **two or more break-glass accounts**: cloud-only (`*.onmicrosoft.com`), phishing-resistant
  credentials, excluded from blocking Conditional Access policies, monitored, and tested regularly.
- Put every new Conditional Access policy in **report-only** first, then enable it on a schedule.
  Report-only is a step, not a destination.
- Prefer **phishing-resistant MFA** for admins; SMS and voice are the weakest methods.
- No standing privileged access: **PIM** with approval for Global Administrator and Owner.
- **No secrets** for Azure-hosted workloads: managed identity, or workload identity federation for
  external CI/CD.
- Disable public network access on data services and verify DNS resolves to private IPs.
- Use **Azure Policy deny** for the rules you never want broken, and audit for the rest.
- Send Entra sign-in and audit logs plus Azure activity logs to a workspace you monitor.

## Troubleshooting

| Symptom or error | Meaning | Fix |
| --- | --- | --- |
| `AADSTS53003` | Blocked by Conditional Access | Check the sign-in log entry, Conditional Access tab, to see which policy blocked; adjust or use What If |
| `AADSTS53000` | Policy requires a compliant device and the device is not compliant | Enroll the device in Intune (or your MDM) and fix compliance |
| `AADSTS53001` | Policy requires a domain joined device | Use a joined device or change the policy |
| `AADSTS50076` | MFA required (policy, per-user enforcement or location change) | Complete MFA; for scripts, use a managed identity or workload identity instead of a user |
| `AADSTS50079` | User must register for MFA | Register methods; use a Temporary Access Pass for passwordless onboarding |
| `AADSTS50131` | Various Conditional Access failures (device state, suspicious activity, policy decisions) | Read the sign-in log details for the specific reason |
| Azure CLI or Terraform fails with an MFA claims challenge | Mandatory MFA Phase 2 for user accounts | Sign in with MFA, or run automation as a managed identity or service principal with federation |
| App cannot reach SQL after disabling public access | DNS still resolves to the public endpoint, or no VNet integration | Check the private DNS zone link and App Service VNet integration; `nslookup` from the app's console |
| Policy assignment blocks a deployment | Deny effect working as designed | Fix the template (`public_network_access_enabled = false`) or request an exemption |

## Common pitfalls

| Pitfall | What happens | Better approach |
| --- | --- | --- |
| Enabling a blocking policy for all users without testing | Admins and service accounts locked out | Report-only first, What If tool, staged rollout |
| No break-glass accounts, or break-glass accounts not excluded | No way back in when a policy or MFA provider fails | Two or more excluded, monitored emergency accounts |
| Break-glass accounts never tested | Credentials lost or expired when you need them | Test on a schedule and record it |
| Policies left in report-only forever | You think you are protected but nothing is enforced | Set a date to enable each policy |
| Private Endpoint without private DNS | Clients still resolve the public IP and fail | Private DNS zone plus VNet link (or your own DNS forwarding) |
| Disabling public access before the private path works | Outage | Build and test the private path, then disable public access |
| Owner at subscription scope for pipelines | One compromised pipeline owns everything | Narrow scope and narrow roles; separate identities per environment |
| Secrets kept "for now" | They leak and never get rotated | Managed identity and federation from the start |
| Sending every log to Sentinel | Large bill, noisy alerts | Start with identity and control plane logs, add sources with a purpose |

## Production checklist

- [ ] Two or more break-glass accounts, excluded from blocking policies, monitored, tested.
- [ ] Conditional Access enforced (not report-only) for MFA, legacy authentication blocking and admin protection.
- [ ] Admins use phishing-resistant MFA; privileged roles are eligible through PIM.
- [ ] Automation runs as managed identities or federated workload identities, ready for mandatory MFA.
- [ ] No client secrets or connection strings with passwords in app settings or pipelines.
- [ ] Azure SQL, Storage and Key Vault reached through Private Endpoints with public access disabled.
- [ ] Azure SQL uses Entra-only authentication.
- [ ] Key Vault uses the Azure RBAC permission model with purge protection.
- [ ] Azure Policy assigned at management group scope; deny for public network access.
- [ ] Defender for Cloud recommendations reviewed; secure score tracked.
- [ ] Entra and Azure logs collected and alerting reaches an on-call person.
- [ ] No public RDP or SSH; Azure Bastion for VM access.

## References

- [What is Zero Trust?](https://learn.microsoft.com/en-us/security/zero-trust/zero-trust-overview)
- [Zero Trust deployment overview](https://learn.microsoft.com/en-us/security/zero-trust/deploy/overview)
- [Apply Zero Trust principles to Azure infrastructure](https://learn.microsoft.com/en-us/security/zero-trust/azure-infrastructure-overview)
- [Security defaults in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults)
- [What is Conditional Access?](https://learn.microsoft.com/en-us/entra/identity/conditional-access/overview)
- [Conditional Access report-only mode](https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-conditional-access-report-only)
- [Conditional Access What If tool](https://learn.microsoft.com/en-us/entra/identity/conditional-access/what-if-tool)
- [Require phishing-resistant MFA for administrators](https://learn.microsoft.com/en-us/entra/identity/conditional-access/policy-admin-phish-resistant-mfa)
- [Conditional Access authentication strengths](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-strengths)
- [Mandatory Microsoft Entra multifactor authentication](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-mandatory-multifactor-authentication)
- [Manage emergency access accounts](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-emergency-access)
- [What is Privileged Identity Management?](https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-configure)
- [Microsoft Entra ID Governance licensing fundamentals](https://learn.microsoft.com/en-us/entra/id-governance/licensing-fundamentals)
- [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
- [Microsoft Entra built-in roles](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/permissions-reference)
- [Workload identity federation](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation)
- [Managed identities for Azure resources](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/overview)
- [Azure RBAC best practices](https://learn.microsoft.com/en-us/azure/role-based-access-control/best-practices)
- [Management groups overview](https://learn.microsoft.com/en-us/azure/governance/management-groups/overview)
- [Key Vault: Azure RBAC guide](https://learn.microsoft.com/en-us/azure/key-vault/general/rbac-guide)
- [What is a private endpoint?](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-overview)
- [Private endpoint DNS configuration](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-dns)
- [Azure Private Link for Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/private-endpoint-overview?view=azuresql)
- [Network security groups](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
- [What is Azure Firewall?](https://learn.microsoft.com/en-us/azure/firewall/overview)
- [What is Azure Bastion?](https://learn.microsoft.com/en-us/azure/bastion/bastion-overview)
- [What is Microsoft Defender for Cloud?](https://learn.microsoft.com/en-us/azure/defender-for-cloud/defender-for-cloud-introduction)
- [Secure score in Defender for Cloud](https://learn.microsoft.com/en-us/azure/defender-for-cloud/secure-score-security-controls)
- [What is Microsoft Sentinel?](https://learn.microsoft.com/en-us/azure/sentinel/overview)
- [What is Azure Policy?](https://learn.microsoft.com/en-us/azure/governance/policy/overview)
- [Microsoft Purview overview](https://learn.microsoft.com/en-us/purview/purview)
- [Microsoft Entra authentication and authorization error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes)
- [Terraform azuread_conditional_access_policy](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/conditional_access_policy)
- [Terraform azurerm_private_endpoint](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/private_endpoint)
- [Terraform azurerm_mssql_server](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/mssql_server)
- [Terraform azurerm_resource_group_policy_assignment](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/resource_group_policy_assignment)
- [Defender for Cloud pricing](https://azure.microsoft.com/en-us/pricing/details/defender-for-cloud/)
