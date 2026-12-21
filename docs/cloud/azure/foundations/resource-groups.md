---
sidebar_position: 1
description: How the Azure resource hierarchy works (tenant, management groups, subscriptions, resource groups) and how to slice, name, tag, lock, deploy, move and delete resource groups, with Terraform, Bicep and Azure CLI examples and verified limits.
author: ShigureDD
tags:
  - Azure
  - Resource Groups
  - Governance
  - Terraform
keywords:
  - Azure resource group
  - Azure resource hierarchy
  - management group
  - subscription
  - Azure Policy
  - resource lock
  - tag inheritance
  - deployment stacks
  - Bicep targetScope
  - move resources
  - delete resource group
  - node resource group
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Resource groups and the Azure resource hierarchy

Every Azure resource lives in exactly one resource group, every resource group lives in exactly one subscription, and every subscription hangs off a management group tree that belongs to one Microsoft Entra ID tenant. That hierarchy decides who can touch what, which policies apply, where the bill lands and what disappears when someone deletes a container.

This page covers the parts I settle on every project before any VNet or VM exists: the hierarchy, how to slice resource groups, naming and tagging, locks and budgets, deployment scopes in Terraform, Bicep and the Azure CLI, and the sharp edges of moving and deleting resource groups. Zonal and zone-redundant deployment is covered in [Availability zones](/docs/cloud/azure/foundations/availability-zones), and the network that usually sits in a shared resource group in [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network) and [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network).

## When to use it

You always use resource groups; Azure Resource Manager does not let you create a resource without one. The real decisions are:

- How many subscriptions you need and how they sit under management groups.
- How you split one workload into resource groups (per app, per environment, per lifecycle).
- Which controls (RBAC, Azure Policy, locks, budgets) you attach at which level.
- Whether you deploy with Terraform, Bicep or deployment stacks, and at which scope.

## Key facts

| Item | Value |
| --- | --- |
| Management scopes | Management group, subscription, resource group, resource. Lower levels inherit settings from higher levels. |
| Resource groups per resource | Exactly one. Resource groups cannot be nested. |
| Resource group location | Stores the resource group's metadata. Cannot be changed after creation. Resources inside can be in other regions. |
| Management group depth | Root plus up to six levels (excluding the subscription level). 10,000 management groups per tenant. |
| Resource groups per subscription | 980 |
| Resources per resource group | 800 per resource type (some types are exempt) |
| Deployment history | 800 per resource group, older entries are deleted automatically as you approach the limit |
| Tags | 50 per resource, resource group or subscription. Resources do not inherit tags from the resource group. |
| Locks | `CanNotDelete` or `ReadOnly`, inherited by child scopes, 20 per unique scope |
| Resource group name | 1 to 90 characters: letters, digits, underscores, hyphens, periods and parentheses. Cannot end with a period. |
| Cost | Resource groups, subscriptions and management groups are free |

Checked against the official docs in December 2026.

## Architecture

```mermaid
flowchart TD
  T["Microsoft Entra ID tenant"] --> R["Tenant root group"]
  R --> P["mg-platform"]
  R --> L["mg-landingzones"]
  P --> SC["sub-connectivity"]
  L --> SP["sub-contoso-prod"]
  L --> SN["sub-contoso-nonprod"]
  SC --> RGH["rg-hub-network-prod-eastasia-001"]
  SP --> RGW["rg-contoso-web-prod-eastasia-001"]
  SP --> RGD["rg-contoso-data-prod-eastasia-001"]
  RGW --> A1["App Service plan and web app"]
  RGD --> A2["Azure SQL and Key Vault"]
```

RBAC role assignments, Azure Policy assignments and budgets can be attached at every level from management group down. Locks can be attached at subscription, resource group and resource level, but not on management groups. Anything attached higher up flows down to every subscription, resource group and resource underneath.

## Core building blocks

### Tenant and management groups

The tenant is your Microsoft Entra ID directory (see [Microsoft Entra ID](/docs/cloud/azure/microsoft-entra-id)). All subscriptions in a management group tree trust the same tenant.

Every tenant has one root management group, shown as **Tenant root group**. Its ID is the tenant ID, it cannot be moved or deleted, and new subscriptions land under it by default. Below the root you can build up to six levels of management groups; each management group or subscription has exactly one parent. The Cloud Adoption Framework (CAF) recommends keeping the tree to three or four levels and setting a default management group for new subscriptions so they do not land in the root.

The Azure landing zone (ALZ) reference tree looks like this: Tenant root group, an intermediate root (for example `mg-contoso`), then **Platform** (Security, Management, Connectivity, Identity), **Landing zones** (Corp, Online), **Sandboxes** and **Decommissioned**. I use it as a starting point and remove what a small organisation does not need.

### Subscriptions

A subscription is a billing, quota and access boundary. It is where:

- Invoices and cost reports are split by default.
- Service quotas (vCPUs per region, public IPs and so on) are counted.
- Resource providers are registered.
- The blast radius of a compromised Owner account usually ends.

My rule: separate subscriptions for production and non-production at minimum, and a separate subscription for shared platform pieces (hub network, firewall, DNS). Inside a subscription, resource groups do the finer slicing.

### Resource groups

A resource group is a lifecycle and management container:

- **One home per resource.** A resource belongs to exactly one resource group. Resources in different resource groups can still talk to each other (a web app in one group can use a database in another).
- **Shared lifecycle.** Deleting a resource group deletes everything in it. Put things in the same group when you deploy, update and delete them together.
- **Location means metadata.** The resource group location is where Azure stores the metadata about the resources, which matters for compliance. Resources can live in other regions than their resource group, but Microsoft recommends keeping them in the same region.
- **Control plane routing.** Control plane operations for the resources are routed through the resource group's location. Resource Manager uses availability zones and a backup region to fail over its own control plane transparently, but that only covers management operations. Your running resources (the data plane) keep working or fail according to their own zone and region design.
- **No nesting.** There is no resource group inside a resource group; use naming, tags or more subscriptions instead.
- **Immutable location.** You cannot change a resource group's location after creation. In Terraform a location change forces a new resource group, which means a destroy.

### Where governance attaches

| Control | Management group | Subscription | Resource group | Resource |
| --- | --- | --- | --- | --- |
| Azure RBAC role assignment | Yes | Yes | Yes | Yes |
| Azure Policy assignment | Yes | Yes | Yes | Yes |
| Resource lock | No | Yes | Yes | Yes |
| Budget (Cost Management) | Yes | Yes | Yes | No (filter by resource or tag inside a budget instead) |
| Tags | No | Yes | Yes | Yes |

All of these inherit downwards except tags. Management groups cannot be tagged at all.

## How I slice resource groups

### By application, environment and lifecycle

The default I use is one resource group per workload component per environment per region, for example:

- `rg-contoso-web-prod-eastasia-001` for the App Service plan, web app and its Application Insights.
- `rg-contoso-data-prod-eastasia-001` for the Azure SQL server and database, which live longer than any web app deployment.
- `rg-contoso-web-dev-eastasia-001` in the non-production subscription.

The test: if you would ever delete one part without the other, they belong in different resource groups. Databases and Key Vaults usually outlive app tiers, so they get their own group.

### Shared resource groups

Shared things that many workloads depend on go in their own resource groups, usually in a platform subscription:

- Hub VNet, Azure Firewall, VPN gateway, Bastion: `rg-hub-network-prod-eastasia-001`.
- Private DNS zones: `rg-dns-prod-eastasia-001`.
- Log Analytics workspace: `rg-monitoring-prod-eastasia-001`.

Spoke VNets usually live with the workload team in their own subscription. See [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network).

### Subscription or resource group?

| Question | Use a separate subscription | A resource group is enough |
| --- | --- | --- |
| Do you need separate invoices or chargeback? | Yes, cleanest split | Tags and cost analysis by resource group can work |
| Will the workload hit regional quotas? | Yes, quotas are per subscription | No |
| Different security owners or compliance regimes? | Yes | No |
| Is it production versus non-production? | Yes | No |
| Same team, same environment, different lifecycle? | No | Yes |

## Naming and tagging

### Naming

I follow the CAF pattern of resource type, workload, environment, region and instance:

```text
rg-<workload>-<environment>-<region>-<instance>
rg-contoso-web-prod-eastasia-001
```

CAF abbreviations are `rg` for resource groups and `mg` for management groups. Because the resource group location cannot change, putting the region in the name is safe.

### Tagging

Resources do **not** inherit tags from their resource group or subscription. Tag names are case-insensitive and tag values are case-sensitive, so decide on `Environment=prod` versus `environment=Prod` once and enforce it.

My minimum tag set: `Environment`, `Owner`, `CostCenter`, `Application`. I put them on the resource group and then let Azure Policy copy them down with the built-in policy **Inherit a tag from the resource group if missing** (definition ID `ea3f2387-9b95-492a-a190-fcdc54f7b070`, `modify` effect, one `tagName` parameter, one assignment per tag). A sibling built-in policy, **Inherit a tag from the resource group**, adds or replaces the value. Existing resources are fixed with a remediation task. Other useful built-ins: **Require a tag on resource groups** and **Add a tag to resource groups**.

Policies with the `modify` effect need a managed identity and a location on the assignment, and that identity needs the roles listed in the definition (Contributor for this one).

## Step-by-step setup

### Terraform

```hcl title="providers.tf (illustrative)"
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }
}

provider "azurerm" {
  subscription_id = "00000000-0000-0000-0000-000000000000"

  features {
    resource_group {
      # Default is true: refuse to delete a resource group that still contains
      # resources Terraform does not manage.
      prevent_deletion_if_contains_resources = true
    }
  }
}
```

```hcl title="resource-group.tf (illustrative)"
locals {
  tags = {
    Environment = "prod"
    Owner       = "platform-team"
    CostCenter  = "cc-1234"
    Application = "contoso-web"
  }
}

resource "azurerm_resource_group" "web" {
  name     = "rg-contoso-web-prod-eastasia-001"
  location = "eastasia"
  tags     = local.tags
}

resource "azurerm_management_lock" "web" {
  name       = "lock-cannotdelete"
  scope      = azurerm_resource_group.web.id
  lock_level = "CanNotDelete"
  notes      = "Production web tier. Remove the lock through a change request."
}

data "azurerm_policy_definition" "inherit_tag" {
  # Inherit a tag from the resource group if missing
  name = "ea3f2387-9b95-492a-a190-fcdc54f7b070"
}

resource "azurerm_resource_group_policy_assignment" "inherit_tag" {
  for_each = toset(keys(local.tags))

  name                 = "inherit-tag-${lower(each.key)}"
  resource_group_id    = azurerm_resource_group.web.id
  policy_definition_id = data.azurerm_policy_definition.inherit_tag.id
  location             = azurerm_resource_group.web.location

  identity {
    type = "SystemAssigned"
  }

  parameters = jsonencode({
    tagName = { value = each.key }
  })
}

# The policy definition lists Contributor in roleDefinitionIds, so the
# assignment identity needs Contributor on the resource group to apply the
# modify effect and run remediation tasks.
resource "azurerm_role_assignment" "inherit_tag" {
  for_each = azurerm_resource_group_policy_assignment.inherit_tag

  scope                = azurerm_resource_group.web.id
  role_definition_name = "Contributor"
  principal_id         = each.value.identity[0].principal_id
}

resource "azurerm_consumption_budget_resource_group" "web" {
  name              = "budget-contoso-web-prod"
  resource_group_id = azurerm_resource_group.web.id
  amount            = 500
  time_grain        = "Monthly"

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    enabled        = true
    operator       = "GreaterThan"
    threshold      = 80
    threshold_type = "Forecasted"
    contact_emails = ["platform-team@contoso.com"]
  }
}
```

Notes:

- `prevent_deletion_if_contains_resources` has been on by default since azurerm 3.0. Leave it on; it stops `terraform destroy` from wiping resources that someone created by hand in the portal.
- Changing `location` on `azurerm_resource_group` forces replacement. Treat that plan output as a stop sign.
- The lock also blocks Terraform from deleting things in the group, which is the point. Remove it in a separate, reviewed change before decommissioning.

### Bicep

A resource group is created from a subscription-scope deployment, and the resources inside it are deployed through a module scoped to that group.

```bicep title="main.bicep (illustrative)"
targetScope = 'subscription'

param location string = 'eastasia'
param tags object = {
  Environment: 'prod'
  Owner: 'platform-team'
  CostCenter: 'cc-1234'
  Application: 'contoso-web'
}

resource rg 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: 'rg-contoso-web-prod-eastasia-001'
  location: location
  tags: tags
}

module web 'web.bicep' = {
  name: 'web'
  scope: rg
  params: {
    location: location
    tags: tags
  }
}
```

```bicep title="web.bicep (illustrative)"
targetScope = 'resourceGroup'

param location string
param tags object

resource lock 'Microsoft.Authorization/locks@2020-05-01' = {
  name: 'lock-cannotdelete'
  properties: {
    level: 'CanNotDelete'
    notes: 'Production web tier.'
  }
}

// App Service plan, web app and so on go here.
```

`targetScope` accepts four values: `resourceGroup` (the default), `subscription`, `managementGroup` and `tenant`. A module can target another resource group, even in another subscription, with `scope: resourceGroup(otherSubscriptionId, otherResourceGroupName)`.

### Deployment modes and deployment stacks

Resource group deployments run in **incremental** mode by default: resources in the template are created or updated, anything else in the group is left alone. Two things still surprise people:

- A redeployed resource gets its whole definition replaced. Properties you leave out are reset, and tags in the template replace the tags on the resource.
- **Complete** mode deletes resources in the group that are not in the template. Microsoft no longer recommends it and says it will be gradually deprecated; it is not supported at subscription scope or in the portal, and a lock on the group blocks its deletes.

If you want "delete what is no longer in the template" behaviour, use a **deployment stack** (`Microsoft.Resources/deploymentStacks`). A stack can live at resource group, subscription or management group scope, tracks the resources it manages, decides what happens to removed resources (`actionOnUnmanage`) and can add a deny assignment (`denyDelete` or `denyWriteAndDelete`) so nobody changes managed resources outside the stack. Microsoft suggests placing the stack at subscription scope while deploying into the resource group, so that people with rights on the group cannot edit the stack itself.

### Azure CLI

```bash title="resource-groups.sh (illustrative)"
# Create a resource group with tags
az group create \
  --name rg-contoso-web-prod-eastasia-001 \
  --location eastasia \
  --tags Environment=prod Owner=platform-team CostCenter=cc-1234 Application=contoso-web

# Add a delete lock
az lock create \
  --name lock-cannotdelete \
  --lock-type CanNotDelete \
  --resource-group rg-contoso-web-prod-eastasia-001

# Deploy a Bicep file as a deployment stack with a deny assignment
az stack group create \
  --name stack-contoso-web \
  --resource-group rg-contoso-web-prod-eastasia-001 \
  --template-file web.bicep \
  --action-on-unmanage detachAll \
  --deny-settings-mode denyDelete

# Validate a move before doing it
az resource invoke-action \
  --action validateMoveResources \
  --ids "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-contoso-old" \
  --request-body "{\"resources\": [\"<resource-id>\"], \"targetResourceGroup\": \"/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-contoso-web-prod-eastasia-001\"}"

# Move resources to another resource group
az resource move \
  --destination-group rg-contoso-web-prod-eastasia-001 \
  --ids "<resource-id-1>" "<resource-id-2>"

# Delete a resource group, force-deleting its VMs
az group delete \
  --name rg-contoso-sandbox-dev-eastasia-001 \
  --force-deletion-types Microsoft.Compute/virtualMachines \
  --yes
```

## Moving resources

Moving between resource groups or subscriptions is possible but not free of risk:

- **Validate first** with `validateMoveResources` (above). It catches dependency and support problems before anything is locked.
- **Both groups are locked during the move**, for up to four hours. Resources keep running, but you cannot create, update or delete anything in the source or target group until the move ends.
- **Resource IDs change.** Anything that references the old ID (scripts, Terraform state, alerts, dashboards, RBAC assignments on the resource) needs updating. In Terraform, plan for `terraform state rm` and `import`, or `moved` handling, after the move.
- **Same tenant only.** The target subscription must trust the same Entra ID tenant and have the resource provider registered.
- **Dependent resources move together.** For cross-subscription moves, dependent resources must be in the same resource group and move together; only top-level resources are listed in the request.
- **Some types cannot move.** For example AKS clusters (`Microsoft.ContainerService/managedClusters`), Databricks workspaces, Application Gateways and Azure Firewalls cannot move between resource groups or subscriptions. VMs, managed disks, VNets, Key Vaults, App Service apps and plans, SQL servers, storage accounts and container registries can, with type-specific conditions. Always check the move support table for the exact type.

If a type cannot move, the fix is redeploy and migrate, which is one more reason to get resource group boundaries right at the start.

## Deleting resource groups

Deleting a resource group deletes every resource in it, and it cannot be undone. Before deleting:

- **Remove locks** on the group and on any resource in it. A `CanNotDelete` lock on a single resource blocks the whole group delete; Azure does not do a partial delete.
- **Remove backup data.** Recovery Services vaults with protected items or backup data block deletion.
- **Know the order.** Azure deletes child resources first, then resources that manage other resources, then the rest. Transient errors (5xx, 429, 408) are retried for up to 15 minutes.
- **Force deletion** speeds up VM and VM scale set clean-up: `az group delete --force-deletion-types Microsoft.Compute/virtualMachines` (accepted types are `Microsoft.Compute/virtualMachines`, `Microsoft.Compute/virtualMachineScaleSets` and `Microsoft.Databricks/workspaces`). Do not use it when you want to reuse the VM's disks.
- **Key Vault soft-delete.** Soft-delete is always on and cannot be disabled. A deleted vault keeps its name reserved for the retention period (7 to 90 days, default 90, set only at creation), so recreating `kv-contoso-prod` right after deleting the group fails until you purge it. With purge protection enabled you cannot purge at all until retention ends. Use unique names in test environments, and turn on purge protection in production.

## Managed resource groups

Some services create and own a resource group for you:

| Service | Managed resource group | What to know |
| --- | --- | --- |
| AKS | `MC_<resourceGroup>_<cluster>_<location>` by default, or a custom name via `--node-resource-group` | Holds node VM scale sets, load balancers and disks. Created and deleted with the cluster. The custom name must be a new group in the same subscription and cannot be changed later. Modifying resources in it directly is unsupported. |
| AKS node resource group lockdown | Same group | `az aks create` or `az aks update` with `--nrg-lockdown-restriction-level ReadOnly` adds a deny assignment so users cannot change it. Preconfigured on AKS Automatic. |
| Azure Databricks | Workspace managed resource group | Locked and owned by the service. Delete the workspace, not the group. |
| Azure Managed Applications | Managed resource group | Locked; the publisher manages it. Delete the managed application instead. |

Apply your tagging and cost policies with these groups in mind; for AKS see [AKS pods](/docs/cloud/azure/containers-aks/aks-pods).

## Quotas and limits

| Limit | Value |
| --- | --- |
| Management groups per Entra ID tenant | 10,000 |
| Management group depth | Root plus 6 levels (excluding subscriptions) |
| Subscriptions per management group | Unlimited |
| Resource groups per subscription | 980 |
| Resources per resource group | 800 per resource type (some types exempt) |
| Deployments in resource group history | 800 (auto-cleanup starts above 700) |
| Deployments in subscription or management group history | 800 |
| Resources per deployment / per template | 800 |
| Template size | 4 MB |
| Template parameters | 256 |
| Locks per unique scope | 20 |
| Tags per resource, resource group or subscription | 50 |
| Tag name / value length | 512 / 256 characters (storage accounts: 128 for names) |
| Azure role assignments per subscription | 5,000 |
| Azure role assignments per management group | 500 |

Deployment history clean-up deletes old entries when the count passes 700 and stops at 600. It needs `Microsoft.Resources/deployments/delete` permission and is blocked by a `CanNotDelete` lock on the group, which leads to the pitfall below.

## Cost notes

- Management groups, subscriptions, resource groups, tags, locks and Azure Policy (for Azure resources) are free.
- Cost Management supports budgets and cost analysis at resource group scope. A resource group per workload per environment gives you a cost report without any tagging, which is the cheapest chargeback model I know.
- Tags are what you need once costs cross resource groups (shared hub network, shared Log Analytics), so set them from day one.

## Security and governance best practices

- **Assign RBAC at the narrowest useful scope.** App teams get Contributor on their resource groups, not on the subscription. Platform teams get rights at the management group. Prefer Entra ID groups over individual users.
- **Use Azure Policy for guardrails**: allowed locations (for example `eastasia` and `southeastasia`), required tags, denied SKUs. Assign at management group level so new subscriptions inherit them.
- **Lock production state, not everything.** `CanNotDelete` on resource groups holding databases, Key Vaults and hub networks. Avoid `ReadOnly` unless you have read the gotchas below.
- **Locks override RBAC.** Even an Owner cannot delete a locked resource without removing the lock first. Creating and deleting locks needs `Microsoft.Authorization/locks/*` (Owner or User Access Administrator).
- **Locks protect the control plane only.** A `CanNotDelete` lock on a storage account or SQL server does not stop someone deleting blobs or tables through the data plane.
- **Locks do not block subscription cancellation.**

### Lock gotchas

| Lock | Side effect |
| --- | --- |
| `ReadOnly` on a storage account | Blocks listing keys (a POST), blocks RBAC assignments and blob container creation through the control plane |
| `ReadOnly` on a resource group with an App Service plan | Blocks scaling up or out |
| `ReadOnly` on a resource group with a VM | Blocks start and restart |
| `ReadOnly` on a resource group | Blocks moving resources in or out |
| `CanNotDelete` on a resource group | Blocks automatic deployment history clean-up, so deployments fail once history reaches 800 |
| `CanNotDelete` on the Azure Backup restore point resource group | Breaks backups |
| `CanNotDelete` anywhere | Also blocks deleting RBAC role assignments at that scope |

## Monitoring and troubleshooting

- **Activity log** at subscription or resource group scope shows who created, changed, deleted or moved what. Send it to Log Analytics for retention beyond 90 days.
- **Deployment history** (`az deployment group list --resource-group <name>`) shows each deployment's inputs, outputs and errors.
- **Azure Resource Graph** answers "which resources have no `Owner` tag" or "which resource groups are empty" across subscriptions.
- **Policy compliance** shows non-compliant resources per assignment; remediation tasks fix `modify` and `deployIfNotExists` policies for existing resources.
- **Delete fails with `ScopeLocked`**: find locks with `az lock list --resource-group <name>`.
- **Deployments fail with a quota of 800**: check for a `CanNotDelete` lock blocking history clean-up, then delete old deployments manually.

## Common pitfalls

| Pitfall | What happens | Fix |
| --- | --- | --- |
| Database in the same resource group as the app tier | Cleaning up an old app deletes the database | Separate resource groups by lifecycle |
| Relying on resource group tags for cost reports | Resources have no tags; cost by tag is empty | Assign "Inherit a tag from the resource group if missing" and run remediation |
| `CanNotDelete` lock on a busy resource group | Deployments start failing at 800 history entries | Delete old deployments or lock individual resources instead |
| `ReadOnly` lock to "protect" production | VMs cannot restart, App Service cannot scale, keys cannot be listed | Use `CanNotDelete`, plus RBAC and Policy |
| Wrong resource group location | Cannot change it; metadata in the wrong region for compliance | Decide location up front; recreate and move resources if needed |
| Moving resources without validation | Groups locked for hours, then failure on an unsupported type | Run `validateMoveResources` and check the support table first |
| Everything in one subscription | Quotas, invoices and blast radius shared by prod and dev | Separate subscriptions per environment and for platform |
| Editing the AKS node resource group | Changes are lost or break the cluster | Treat `MC_` groups as read-only; enable node resource group lockdown |
| Recreating a deleted Key Vault with the same name | Fails because the name is soft-deleted | Purge (if allowed) or use a new name |
| Complete mode deployment against a shared group | Resources not in the template are deleted | Use incremental mode or a deployment stack |

## Production checklist

- [ ] Management group tree in place with a default management group for new subscriptions (not the root).
- [ ] Separate subscriptions for production, non-production and shared platform.
- [ ] Resource groups split by workload, environment, region and lifecycle; data stores separate from app tiers.
- [ ] Naming follows `rg-<workload>-<environment>-<region>-<instance>`.
- [ ] Required tags on every resource group, inherited to resources by Azure Policy with remediation.
- [ ] Allowed locations and required tag policies assigned at management group level.
- [ ] RBAC assigned to Entra ID groups at resource group scope for app teams.
- [ ] `CanNotDelete` locks on production data, Key Vault and network resource groups; no blanket `ReadOnly`.
- [ ] Budgets with forecast alerts on each production resource group or subscription.
- [ ] Terraform `prevent_deletion_if_contains_resources` left at `true`; deployment stacks or incremental mode for Bicep.
- [ ] Key Vault purge protection enabled in production.
- [ ] Activity log exported to Log Analytics.

## Coming from AWS

| AWS concept | Azure equivalent | Difference worth knowing |
| --- | --- | --- |
| AWS account | Subscription (closer) or resource group | A subscription is the billing, quota and isolation boundary like an account. A resource group is a lighter container inside it with no AWS equivalent as a mandatory parent. |
| AWS Resource Groups and tag-based groups | Resource group plus tags | AWS Resource Groups are optional saved queries over tags. Azure resource groups are mandatory, every resource is in exactly one, and deleting the group deletes the resources. |
| CloudFormation stack | Resource group deployment or deployment stack | A stack tracks its own resources; deleting it deletes them. In Azure the resource group gives lifecycle, and deployment stacks add tracking and deny settings. |
| AWS Organizations OUs | Management groups | Both are hierarchical containers for accounts or subscriptions. Management groups allow root plus six levels and can carry RBAC and budgets as well as policy. |
| Service control policies (SCPs) | Azure Policy (plus RBAC deny assignments) | SCPs limit which IAM actions principals can perform. Azure Policy evaluates resource properties (deny, audit, modify) rather than identity permissions; who can act is RBAC's job. |
| `DeletionPolicy` / termination protection | Resource locks, deployment stack deny settings | Locks apply to everyone including Owners, and inherit down the hierarchy. |
| Tag policies | Azure Policy tag definitions | Azure Policy can also copy tags from the resource group with `modify`. |

For the AWS side of availability design, see [High availability on AWS](/docs/cloud/aws/resilience/high-availability).

## References

- [What is Azure Resource Manager?](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/overview)
- [Azure subscription and service limits, quotas, and constraints](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [What are Azure management groups?](https://learn.microsoft.com/en-us/azure/governance/management-groups/overview)
- [Lock your resources to protect your infrastructure](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/lock-resources)
- [Use tags to organize your Azure resources](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/tag-resources)
- [Tutorial: Manage tag governance with Azure Policy](https://learn.microsoft.com/en-us/azure/governance/policy/tutorials/govern-tags)
- [Azure Resource Manager deployment modes](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/deployment-modes)
- [Deployment stacks](https://learn.microsoft.com/en-us/azure/azure-resource-manager/bicep/deployment-stacks)
- [Move Azure resources to a new resource group or subscription](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/move-resource-group-and-subscription)
- [Azure resource types for move operations](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/move-support-resources)
- [Azure Resource Manager resource group and resource deletion](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/delete-resource-group)
- [Automatic deletions from deployment history](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/deployment-history-deletions)
- [Resource management group design area (Azure landing zones)](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/landing-zone/design-area/resource-org-management-groups)
- [Abbreviation recommendations for Azure resources](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations)
- [Define your naming convention](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming)
- [Fully managed resource group (AKS node resource group lockdown)](https://learn.microsoft.com/en-us/azure/aks/node-resource-group-lockdown)
- [Azure Key Vault soft-delete overview](https://learn.microsoft.com/en-us/azure/key-vault/general/soft-delete-overview)
- [az group (Azure CLI reference)](https://learn.microsoft.com/en-us/cli/azure/group?view=azure-cli-latest)
- [azurerm_resource_group (Terraform Registry)](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/resource_group)
- [azurerm features block (Terraform Registry)](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/guides/features-block)
