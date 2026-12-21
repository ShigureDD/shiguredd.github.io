---
sidebar_position: 2
description: How Azure geographies, regions, region pairs and availability zones work, how to build zonal and zone-redundant deployments with Terraform, Bicep and the Azure CLI, and how I design HA in Hong Kong with DR in Singapore.
author: ShigureDD
tags:
  - Azure
  - Availability Zones
  - Reliability
  - High Availability
  - Disaster Recovery
  - Terraform
keywords:
  - Azure availability zones
  - zone redundancy
  - zone-redundant
  - zonal deployment
  - Azure region pairs
  - logical zone mapping
  - availabilityZoneMappings
  - ZRS
  - GZRS
  - availability set
  - proximity placement group
  - composite SLA
  - East Asia
  - Southeast Asia
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Regions, availability zones and zone redundancy

Every Azure resource lives in a region, and in most regions you also decide how it uses availability zones. That decision is easy to skip on day one and expensive to change later: several services only let you pick zones at creation time, and a zonal disk or a zonal NAT gateway can quietly turn a "highly available" design into one that fails with a single datacenter.

This page is how I think about geographies, regions, region pairs and zones, which services need you to switch zone redundancy on, how to do it in Terraform, Bicep and the Azure CLI, and how I split high availability (HA) inside Hong Kong (`eastasia`) from disaster recovery (DR) in Singapore (`southeastasia`). Resource organisation is covered in [Resource groups](/docs/cloud/azure/foundations/resource-groups), and the network side in [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network).

## When to use it

Use availability zones when:

- The workload is production and must survive the loss of one datacenter (power, cooling or network failure) without a regional failover.
- You run VMs, VM scale sets, AKS, App Service, SQL Database or Storage in a region that has zones (both `eastasia` and `southeastasia` do).
- You need a higher VM SLA than an availability set gives (99.99% for two or more VMs across two or more zones, compared with 99.95%).
- You want Microsoft's zone-by-zone update rollout to work in your favour.

Use a second region as well when you must survive a full-region outage, a regional control-plane problem, or a mistake that hits every zone at once. Zones do not protect you from those.

## Key facts

| Item | Value |
| --- | --- |
| Availability zone | A logical group of one or more physically separate datacenters with independent power, cooling and networking |
| Zones per AZ region | At least three. East Asia and Southeast Asia have three each. |
| Distance between zones | Typically several kilometres apart, usually within 100 km |
| Inter-zone latency target | Round trip under about 2 ms on the network links |
| Inter-zone data transfer | Not charged within the same region, for private or public IPs |
| Zone numbers | Logical (1, 2, 3) and mapped to physical zones per subscription when the subscription is created |
| Deployment types | Zone-redundant, zonal, nonzonal (regional) |
| VM SLA | 99.99% for 2+ VMs across 2+ zones; 99.95% in an availability set; single VM 99.9% with Premium SSD or Ultra Disk on every disk |
| Region pair for Hong Kong | East Asia (`eastasia`) is paired with Southeast Asia (`southeastasia`) |
| Region pairs | Fixed by Microsoft; you can't choose your own. Many newer regions are nonpaired. |

Checked against the official docs in December 2026.

## Architecture

A zone-redundant web tier in Hong Kong looks like this. Each box in a zone is a VM scale set instance; the public IP, load balancer, SQL database and storage account are zone-redundant platform resources.

```mermaid
flowchart TB
    Users((Users))
    PIP["Public IP (zone-redundant)"]
    LB["Standard Load Balancer or App Gateway v2"]
    subgraph Region["East Asia (eastasia)"]
        subgraph Z1["Zone 1"]
            VM1["VMSS instance"]
        end
        subgraph Z2["Zone 2"]
            VM2["VMSS instance"]
        end
        subgraph Z3["Zone 3"]
            VM3["VMSS instance"]
        end
    end
    SQL[("SQL Database (zone-redundant)")]
    ST[("Storage account (ZRS)")]
    Users --> PIP --> LB
    LB --> VM1
    LB --> VM2
    LB --> VM3
    VM1 --> SQL
    VM2 --> SQL
    VM3 --> SQL
    VM1 --> ST
```

For DR I add a smaller copy of the same stack in Southeast Asia, covered in [HA in Hong Kong, DR in Singapore](#ha-hong-kong-dr-singapore).

## Core building blocks

### Geographies, regions and data residency

- A **geography** is a market (for example Asia Pacific, which contains both East Asia and Southeast Asia) that contains one or more regions. It is the boundary Microsoft uses for data residency commitments.
- A **region** is a set of datacenters in a metropolitan area. Azure has more than 70 regions. Each geography has at least one region with availability zones.
- Data residency is mostly about which regions you deploy to and which replication you turn on. Geo-redundant options (GRS, GZRS, SQL geo-replication, backup cross-region restore) copy data to the paired or chosen secondary region. For a Hong Kong workload that means data in Singapore, so check that against your data residency requirements before you enable it.

### Region pairs and nonpaired regions

East Asia and Southeast Asia are a region pair. A pair gives you:

- A recovery order in a broad outage (one region in each pair is prioritised).
- Sequential platform updates, so both regions of a pair are not updated at the same time.
- Data residency: almost all regions are in the same geography as their pair; the regions list documents the exceptions.

A pair does **not** give you automatic HA or DR. You still build and test your own failover. Microsoft advises not to rely on Microsoft-managed failover between pairs as your primary DR approach; for example, Microsoft-managed failover of GRS storage only happens in catastrophic situations. Plan your own failover, such as customer-managed storage account failover. Many newer regions (for example Malaysia West, Indonesia Central and New Zealand North) are nonpaired. For those you choose the secondary region yourself and replicate with service features such as object replication, SQL failover groups or your own pipelines.

### Logical and physical zones

Zone numbers are per subscription. Logical zone 1 in subscription A may be physical zone 2 in subscription B. The mapping is assigned when the subscription is created, and it doesn't change when Microsoft adds new zones to a region.

This matters when two subscriptions must be zone-aligned, for example a hub firewall in one subscription and an app in another, or a vendor appliance you want in the "same zone" as your VMs. Check the mapping instead of matching numbers:

```bash
az account list-locations \
  --query "[?availabilityZoneMappings].{availabilityZoneMappings: availabilityZoneMappings, displayName: displayName, name: name}"
```

Each entry lists a `logicalZone` and a `physicalZone` (physical zones are named like `eastasia-az1`). For several subscriptions at once, use the Check Zone Peers API, which needs the `Microsoft.Resources/AvailabilityZonePeering` feature registered on the subscription.

### Deployment types

| Type | What it means | Survives a zone outage? |
| --- | --- | --- |
| Zone-redundant | Azure spreads the resource or its replicas across multiple zones | Yes, by design |
| Zonal | You pin the resource to one zone you choose | No. You need copies in other zones and your own failover. |
| Nonzonal (regional) | Azure places it in any zone, with no guarantee | No. It can go down in an outage of any zone. |

Some services are zone-redundant automatically in AZ regions, some need a setting, and some only offer zonal resources (a single VM or a managed disk). I prefer zone-redundant everywhere I can, and use zonal only when latency or a service limit forces me to, with one copy per zone.

### Service support and how to enable it

| Service | Zone support | How to enable | Notes |
| --- | --- | --- | --- |
| Virtual Machines | Zonal | Pick a zone per VM | Spread 2+ VMs across zones. A zonal VM can't be made nonzonal; a nonzonal VM can be moved to a zone (it must be stopped). Zone resilience for VMs is preview only. |
| VM Scale Sets (Flexible) | Zone-spanning or zonal | `zones = ["1","2","3"]` at creation | Best-effort balance by default; strict balancing is optional. Each instance and its disks still live in one zone. |
| Managed disks | Zonal (LRS) or zone-redundant (ZRS) | `Premium_ZRS` or `StandardSSD_ZRS` | ZRS only for Premium SSD and Standard SSD, not Premium SSD v2 or Ultra Disk |
| Public IP (Standard) | Zonal or zone-redundant | `zones = ["1","2","3"]` or omit | Former nonzonal Standard IPs are now zone-redundant in AZ regions. StandardV2 is always zone-redundant. Zone setting can't change after creation. |
| Standard Load Balancer | Per frontend | Inherits the public IP's zones (public) or set per frontend (internal) | Microsoft recommends zone-redundant frontends even for single-zone backends |
| Application Gateway v2 | Zone-redundant or zonal | Omit `zones` (uses all zones) or list 2+ zones | v2 SKUs only. Minimum 2 instances. Can't go from zone-redundant to zonal without a new gateway. |
| NAT Gateway | StandardV2 zone-redundant; Standard zonal or nonzonal | Use StandardV2 | A zonal Standard NAT gateway takes egress down for the whole subnet if its zone fails |
| Storage accounts | ZRS, GZRS, RA-GZRS | `account_replication_type = "ZRS"` | Archive tier isn't supported with ZRS or GZRS. GZRS needs an AZ region that has a pair. |
| SQL Database | Zone-redundant | `zone_redundant = true` | vCore General Purpose (standard-series Gen5), Business Critical, Hyperscale and DTU Premium. Not Basic or Standard. Hyperscale only at creation. |
| App Service | Zone-redundant plan | `zone_balancing_enabled = true` | Premium v2, v3 and v4 (check v4 per region). Minimum 2 instances. |
| AKS | Control plane automatic; node pools zonal or zone-spanning | `zones` on each node pool at creation | Zone count can't change after the pool is created; add a new pool and migrate |
| Container Registry | Zone-redundant automatically | Nothing to set | All tiers in AZ regions. The `zoneRedundancy` property is a legacy field and can show Disabled. |
| Key Vault | Zone-redundant automatically | Nothing to set | Standard and Premium in AZ regions |

### SLAs and composite SLA reasoning

An SLA is per service. Your workload's availability is roughly the product of the SLAs of everything on the request path, because any one of them failing breaks the request.

For example, if the request path is a load balancer, a VM scale set across zones and a database, and each has a 99.99% SLA:

```text
0.9999 x 0.9999 x 0.9999 = 0.9997  (about 99.97%)
```

99.97% allows about 13 minutes of downtime in a 730-hour month, while 99.99% allows about 4.4 minutes. Two lessons I take from this:

- Every extra serial dependency lowers the total. A nonzonal component in the middle caps the whole chain.
- Redundant parallel paths raise it. Two independent regions behind a global entry point fail only if both fail.

The numbers above are for illustration. Take the real values for each service and tier from the [Microsoft SLA document](https://www.microsoft.com/licensing/docs/view/Service-Level-Agreements-SLA-for-Online-Services), because many SLAs depend on the SKU and on zone redundancy being enabled.

### Availability sets, zones and proximity placement groups

- **Availability sets** spread VMs across fault domains (up to 3) and update domains (up to 20) inside one datacenter. The counts are set at creation and can't change. They give 99.95% and lower latency than zones, but do not protect against a datacenter failure. I only use them in regions without zones or for legacy workloads; Microsoft recommends VM Scale Sets with Flexible orchestration instead.
- **Availability zones** protect against datacenter failure at the cost of up to about 2 ms between zones.
- **Proximity placement groups (PPG)** keep VMs physically close for the lowest latency. You can give a PPG a zone only at creation, with an intent (the VM sizes you plan to use), and only one zone. A PPG gives no capacity guarantee, and allocations can fail with `OverconstrainedAllocationRequest` when the constraints are too tight. A PPG is per zone, so for HA you need one PPG per zone and an application that tolerates losing one of them.

### AKS and zonal disks

The AKS control plane is zone-resilient by default. Node pools are not: you set `zones` when you create each pool.

- **Zone-spanning** pool: one pool with `--zones 1 2 3`. Simple and the default choice.
- **Zone-aligned** pools: one pool per zone. Use this when you need per-zone scaling, and enable `--balance-similar-node-groups` on the cluster autoscaler.
- Spread replicas with a topology spread constraint on `topology.kubernetes.io/zone`:

```yaml title="deployment-spread.yaml (illustrative)"
spec:
  replicas: 3
  template:
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app: contoso-web
```

The classic pitfall is storage. An LRS managed disk lives in one zone and can't attach to a node in another zone, so a pod with an LRS persistent volume is pinned to that zone and stays Pending if the zone is down. On Kubernetes 1.29 and later, the default AKS storage classes use ZRS managed disks for PVCs, which avoids this. If you create your own storage class, use a ZRS SKU unless you deliberately want zone-aligned storage:

```yaml title="storageclass-zrs.yaml (illustrative)"
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: managed-csi-premium-zrs
provisioner: disk.csi.azure.com
parameters:
  skuName: Premium_ZRS
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
```

More on pods and scheduling is in [AKS pods](/docs/cloud/azure/containers-aks/aks-pods).

### HA in Hong Kong, DR in Singapore {#ha-hong-kong-dr-singapore}

I treat these as two separate problems:

| Concern | HA (inside `eastasia`) | DR (to `southeastasia`) |
| --- | --- | --- |
| Failure covered | One zone or datacenter | Whole region, or a regional service issue |
| Mechanism | Zone-redundant services and zone-spanning compute | A second deployment and data replication |
| Data | Synchronous (ZRS, zone-redundant SQL) | Asynchronous (GZRS, SQL geo-replication or failover groups, backups) |
| Failover | Automatic, inside the service | Usually a decision plus a runbook or automation |
| Typical cost | Small (extra instances, ZRS premium) | Larger (second region, idle or warm capacity) |

A design I use often:

- **Hong Kong (primary)**: zone-redundant public IP, Application Gateway v2 or Front Door, VMSS Flexible or AKS across zones 1, 2 and 3, zone-redundant SQL Database, ZRS storage, zone-redundant Key Vault and Container Registry (automatic).
- **Singapore (secondary)**: the same infrastructure deployed from the same Terraform with a different `location`, scaled down, with SQL geo-replication or a failover group and GZRS or object replication for blobs.
- **Global entry**: Azure Front Door or Traffic Manager to switch traffic between regions.
- **Data residency check**: Singapore is outside Hong Kong, so confirm that replicating there is allowed for the data you hold.

### Testing zone failures

Microsoft doesn't send you a notification for a zone outage, so you need your own signals and your own tests:

- **Azure Chaos Studio** has an "Availability Zone Down" experiment template (Experiments classic) that disables autoscale and shuts down VM scale set instances in the zones you pick, using the "VMSS Shutdown (version 2.0)" fault. Experiments classic is being replaced by Chaos Studio Workspaces, which has compute zone down scenarios; use Workspaces for new tests.
- **Resource Health** shows the health of individual resources, and **Service Health** shows platform incidents and planned maintenance for your subscriptions and regions. Create alerts on both.

## Step-by-step setup with Terraform

This example builds the zone-redundant pieces of the web tier in East Asia: public IP, Standard Load Balancer, a zone-spanning VM scale set, a zone-redundant App Service plan, a zone-redundant SQL database, ZRS storage and a zone-spanning AKS node pool. It is illustrative: it assumes the VNet, SQL logical server and AKS cluster already exist, so review names and sizes and run `terraform plan` before any apply.

### 1. Provider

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
  subscription_id = var.subscription_id

  resource_providers_to_register = [
    "Microsoft.Compute",
    "Microsoft.ContainerService",
    "Microsoft.Network",
    "Microsoft.Sql",
    "Microsoft.Storage",
    "Microsoft.Web",
  ]

  features {}
}

variable "subscription_id" {
  type = string # for example "00000000-0000-0000-0000-000000000000"
}

variable "location" {
  type    = string
  default = "eastasia" # East Asia (Hong Kong); "southeastasia" for the Singapore DR copy
}

variable "zones" {
  type    = list(string)
  default = ["1", "2", "3"]
}

resource "azurerm_resource_group" "web" {
  name     = "rg-contoso-web-eas"
  location = var.location
}
```

### 2. Zone-redundant public IP and load balancer

The load balancer frontend inherits the public IP's zone setting, so the zones go on the public IP.

```hcl title="lb.tf (illustrative)"
resource "azurerm_public_ip" "web" {
  name                = "pip-contoso-web-eas"
  location            = azurerm_resource_group.web.location
  resource_group_name = azurerm_resource_group.web.name
  allocation_method   = "Static"
  sku                 = "Standard"
  zones               = var.zones # zone-redundant; changing this recreates the IP
}

resource "azurerm_lb" "web" {
  name                = "lbe-contoso-web-eas"
  location            = azurerm_resource_group.web.location
  resource_group_name = azurerm_resource_group.web.name
  sku                 = "Standard"

  frontend_ip_configuration {
    name                 = "fe-public"
    public_ip_address_id = azurerm_public_ip.web.id
  }
}

resource "azurerm_lb_backend_address_pool" "web" {
  name            = "be-web"
  loadbalancer_id = azurerm_lb.web.id
}

# Add azurerm_lb_probe and azurerm_lb_rule for your ports.
```

For Application Gateway v2, leave `zones` unset to let it use all zones in the region, or list two or more zones. A single zone pins the gateway.

### 3. Zone-spanning VM scale set (Flexible)

`platform_fault_domain_count = 1` is max spreading, which Microsoft recommends for most zone-spanning scale sets. `zone_balance` is strict balancing and can only be set at creation.

```hcl title="vmss.tf (illustrative)"
variable "app_subnet_id" {
  type = string # from the VNet module
}

variable "admin_ssh_public_key" {
  type = string
}

resource "azurerm_orchestrated_virtual_machine_scale_set" "web" {
  name                        = "vmss-contoso-web-eas"
  location                    = azurerm_resource_group.web.location
  resource_group_name         = azurerm_resource_group.web.name
  sku_name                    = "Standard_D2s_v5"
  instances                   = 3
  platform_fault_domain_count = 1
  zones                       = var.zones
  zone_balance                = false # true = strict balancing, set at creation only

  os_profile {
    linux_configuration {
      admin_username                  = "azureuser"
      disable_password_authentication = true

      admin_ssh_key {
        username   = "azureuser"
        public_key = var.admin_ssh_public_key
      }
    }
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "Premium_LRS" # each instance's disk stays in its own zone
  }

  network_interface {
    name    = "nic-web"
    primary = true

    ip_configuration {
      name                                   = "ipconfig1"
      primary                                = true
      subnet_id                              = var.app_subnet_id
      load_balancer_backend_address_pool_ids = [azurerm_lb_backend_address_pool.web.id]
    }
  }
}
```

### 4. Zone-redundant App Service plan

```hcl title="appservice.tf (illustrative)"
resource "azurerm_service_plan" "web" {
  name                   = "asp-contoso-web-eas"
  location               = azurerm_resource_group.web.location
  resource_group_name    = azurerm_resource_group.web.name
  os_type                = "Linux"
  sku_name               = "P1v3"
  worker_count           = 3 # at least 2; a multiple of the zone count keeps it even
  zone_balancing_enabled = true
}
```

### 5. Zone-redundant SQL database and ZRS storage

The azurerm docs describe `zone_redundant` for Premium and Business Critical; Microsoft also supports General Purpose (standard-series Gen5), so check the provider version you use if you want General Purpose.

```hcl title="data.tf (illustrative)"
variable "sql_server_id" {
  type = string # existing azurerm_mssql_server in eastasia
}

resource "azurerm_mssql_database" "orders" {
  name                 = "sqldb-orders"
  server_id            = var.sql_server_id
  sku_name             = "BC_Gen5_2"
  zone_redundant       = true
  storage_account_type = "GeoZone" # backups; use "Zone" to keep backup copies in eastasia only
}

resource "azurerm_storage_account" "data" {
  name                     = "stcontosodataeas01"
  location                 = azurerm_resource_group.web.location
  resource_group_name      = azurerm_resource_group.web.name
  account_tier             = "Standard"
  account_replication_type = "ZRS" # "GZRS" adds an async copy in southeastasia
}
```

### 6. Zone-spanning AKS node pool

Changing `zones` later makes the provider rotate the pool through `temporary_name_for_rotation`, which recreates the nodes, so get it right first time.

```hcl title="aks-nodepool.tf (illustrative)"
variable "aks_cluster_id" {
  type = string
}

resource "azurerm_kubernetes_cluster_node_pool" "user" {
  name                        = "user1"
  kubernetes_cluster_id       = var.aks_cluster_id
  vm_size                     = "Standard_D4s_v5"
  zones                       = var.zones
  auto_scaling_enabled        = true
  min_count                   = 3
  max_count                   = 9
  temporary_name_for_rotation = "user1tmp"
}
```

### Bicep equivalent

Bicep uses a `zones` array on zonal resources and `zoneRedundant` on the App Service plan.

```bicep title="zone-redundant.bicep (illustrative)"
param location string = 'eastasia'

resource pip 'Microsoft.Network/publicIPAddresses@2026-05-01' = {
  name: 'pip-contoso-web-eas'
  location: location
  sku: {
    name: 'Standard'
    tier: 'Regional'
  }
  zones: [
    '1'
    '2'
    '3'
  ]
  properties: {
    publicIPAllocationMethod: 'Static'
  }
}

resource plan 'Microsoft.Web/serverfarms@2025-03-01' = {
  name: 'asp-contoso-web-eas'
  location: location
  kind: 'linux'
  sku: {
    name: 'P1v3'
    capacity: 3
  }
  properties: {
    reserved: true
    zoneRedundant: true
  }
}
```

### Azure CLI equivalents

```bash
# Logical to physical zone mapping for this subscription
az account list-locations \
  --query "[?name=='eastasia'].availabilityZoneMappings" \
  --output json

# Which zones a VM size is offered in (restrictions are per subscription)
az vm list-skus --location eastasia --size Standard_D4s_v5 --zone --output table

# Which VM sizes AKS accepts in a region
az aks list-vm-skus --location eastasia --size Standard_D4s_v5 --all --output table

# Zone-redundant Standard public IP
az network public-ip create \
  --resource-group rg-contoso-web-eas \
  --name pip-contoso-web-eas \
  --sku Standard \
  --zone 1 2 3

# Zone-redundant App Service plan
az appservice plan create \
  --resource-group rg-contoso-web-eas \
  --name asp-contoso-web-eas \
  --sku P1v3 \
  --is-linux \
  --number-of-workers 3 \
  --zone-redundant

# Turn on zone redundancy for an existing SQL database (General Purpose, Premium or Business Critical)
az sql db update \
  --resource-group rg-contoso-data-eas \
  --server sql-contoso-eas \
  --name sqldb-orders \
  --zone-redundant true

# Zone-spanning AKS node pool
az aks nodepool add \
  --resource-group rg-contoso-aks-eas \
  --cluster-name aks-contoso-eas \
  --name user1 \
  --node-count 3 \
  --zones 1 2 3

# ZRS storage account
az storage account create \
  --resource-group rg-contoso-data-eas \
  --name stcontosodataeas01 \
  --location eastasia \
  --sku Standard_ZRS \
  --kind StorageV2
```

## Quotas and limits

| Item | Limit or rule |
| --- | --- |
| Zones in an AZ region | At least three |
| VM size availability | Some sizes are offered only in some zones, and restrictions can differ per subscription. Check with `az vm list-skus --zone`. |
| Compute quota | vCPU quotas are per region and VM family, not per zone |
| Availability set | Up to 3 fault domains and 20 update domains, fixed at creation |
| Proximity placement group zone | One zone, set only at creation and only with an intent |
| App Service zone-redundant plan | Minimum 2 instances (the platform enforces 2 if you ask for fewer) |
| Application Gateway v2 zone-redundant | Minimum 2 instances |
| AKS node pool zones | Fixed at creation; create a new pool to change them |
| SQL Database Hyperscale | Zone redundancy only at creation |
| Public IP zone setting | Can't change after creation; zone-redundant IPs need a region with three zones |
| ZRS managed disks | Premium SSD and Standard SSD only |

## Cost notes

- **Inter-zone traffic is free.** Azure doesn't charge for data transfer between zones in the same region, with private or public IPs. Cross-region traffic (for example replication to Singapore) is billed.
- **Instance counts are the real cost.** Zone redundancy usually needs at least two or three instances, and to keep full capacity after losing one of three zones you need about 50% headroom (for example 6 instances where 4 would carry the load). App Service charges for the 2-instance minimum even if you asked for 1.
- **No extra charge** for zone redundancy itself on App Service Premium v2 to v4, Application Gateway v2, AKS node placement, Key Vault, Container Registry and NAT Gateway. Zonal and nonzonal VMs cost the same.
- **SQL Database**: zone redundancy adds a charge on General Purpose; Premium and Business Critical include it; Hyperscale includes it when there are enough replicas, and needs zone- or geo-zone-redundant backup storage.
- **ZRS costs more than LRS** for storage accounts and managed disks; GZRS costs more again. ZRS disks also have slightly higher write latency than LRS.
- See [Azure Storage pricing](https://azure.microsoft.com/en-us/pricing/details/storage/blobs/) and [Bandwidth pricing](https://azure.microsoft.com/en-us/pricing/details/bandwidth/) for current rates in your region.

## Security and governance best practices

- Make zones a review item: every new resource either has a zone setting or a written reason why it doesn't.
- Use Azure Policy to audit or deny resources without zone settings where your standard requires them (for example public IPs, App Service plans and SQL databases).
- Keep zones in Terraform variables, not hard-coded per resource, and remember that logical numbers differ between subscriptions.
- Put the DR region decision (and the data residency sign-off for replicating to Singapore) in your landing zone design, not in individual projects.
- Use managed identities and private endpoints in both regions so the DR copy has the same security posture; see [Zero Trust on Azure](/docs/cloud/azure/identity-security/zero-trust) and [Microsoft Entra ID](/docs/cloud/azure/microsoft-entra-id).
- Grant Chaos Studio experiment identities only the roles they need, and run experiments in a non-production subscription first.

## Monitoring and troubleshooting

- **Service Health alerts** on your subscriptions and regions (East Asia and Southeast Asia) for incidents, planned maintenance and health advisories.
- **Resource Health alerts** on critical resources, so you hear about a degraded VM, gateway or database even when there is no published incident.
- **Per-zone dashboards**: split metrics by zone where the service exposes it (VMSS instances, AKS nodes by `topology.kubernetes.io/zone`), so you can see one zone going bad.
- `kubectl get nodes -L topology.kubernetes.io/zone` shows which zone each AKS node is in; Pending pods with volume node affinity errors usually mean an LRS disk pinned to another zone.
- If a deployment fails with an allocation error in one zone, check `az vm list-skus --zone` for restrictions and consider a different size or zone.
- Run a zone-down experiment at least once before go-live and after major changes.

## Common pitfalls

| Pitfall | What happens | Fix |
| --- | --- | --- |
| Assuming zone numbers match across subscriptions | "Zone 1" in two subscriptions is in different datacenters, so cross-subscription zone alignment is wrong | Check `availabilityZoneMappings` or the Check Zone Peers API |
| LRS disks on AKS or VMs | A pod or VM can't move to another zone, and stays Pending or down during the outage | Use ZRS disks or replicate data at the application layer |
| Nonzonal or zonal Standard NAT gateway | One zone failure removes outbound internet for the whole subnet | Use NAT Gateway StandardV2, or one subnet and one NAT gateway per zone |
| Zonal public IP in front of zone-spanning backends | The frontend is a single point of failure | Use a zone-redundant public IP and frontend |
| Setting zones after creation | AKS node pools, Hyperscale databases and public IPs can't be changed in place | Decide zones at creation; recreate and migrate if you got it wrong |
| One instance per zone at peak load | Losing a zone overloads the survivors | Over-provision or autoscale with headroom |
| App Service plan in a scale unit without zones | Zone redundancy can't be enabled on the plan | Create the plan in a new resource group in a zone-capable region and redeploy |
| Relying on the region pair for DR | Nothing fails over automatically | Build and test your own DR plan |
| GZRS or SQL geo-replication turned on without review | Data is copied to another region | Confirm data residency rules first |
| Archive tier on a ZRS account | Not supported | Use an LRS or GRS account for archive data |

## Production checklist

- [ ] Primary region has availability zones (East Asia: yes) and the DR region is agreed (Southeast Asia).
- [ ] Every production resource is zone-redundant, or zonal with copies in other zones and a documented failover.
- [ ] Public IPs, load balancer frontends and App Gateway v2 are zone-redundant.
- [ ] NAT Gateway is StandardV2, or one per zone.
- [ ] Compute spans zones 1, 2 and 3 with enough headroom to lose one zone.
- [ ] AKS node pools created with zones, topology spread constraints set, and persistent volumes on ZRS.
- [ ] SQL Database and storage accounts use zone-redundant options (ZRS or GZRS as agreed).
- [ ] Logical zone mapping checked for any cross-subscription zone alignment.
- [ ] Composite SLA calculated for the request path and accepted by the business.
- [ ] Service Health and Resource Health alerts configured.
- [ ] Zone-down experiment run and DR failover tested, with results recorded.

## Coming from AWS

The AWS side is covered in [High availability on AWS](/docs/cloud/aws/resilience/high-availability).

| AWS concept | Azure equivalent | Difference worth knowing |
| --- | --- | --- |
| AZ name (`ap-east-1a`) | Logical zone number (1, 2, 3) | Both are per account or subscription and can point to different physical locations |
| AZ ID (`ape1-az1`) | Physical zone from `availabilityZoneMappings` (for example `eastasia-az1`) | AWS shows AZ IDs everywhere; in Azure you query them with the CLI or the Check Zone Peers API |
| Subnet per AZ | Subnet spans all zones | You choose zones on resources, not on subnets |
| Multi-AZ by choosing subnets (ALB, ASG) | `zones` on the resource, or automatic zone redundancy | Several Azure services are zone-redundant automatically in AZ regions |
| Cross-AZ data transfer charge | No inter-zone data transfer charge | Zone-spanning designs don't add traffic cost on Azure |
| EBS volume (AZ-scoped) | Managed disk LRS (zonal) or ZRS | Azure can replicate a disk across zones with ZRS |
| S3 (multi-AZ by default) | Storage account with ZRS | Azure defaults are often LRS, so choose ZRS explicitly |
| RDS Multi-AZ | SQL Database zone redundancy | Free on Premium and Business Critical, charged on General Purpose |
| Auto Scaling group across AZs | VM Scale Set (Flexible) with zones | Strict zone balancing is an option set at creation |
| No region pairs | Region pairs (East Asia and Southeast Asia) | Pairs affect update order, recovery priority and GRS targets, not automatic failover |

## References

- [What are availability zones?](https://learn.microsoft.com/en-us/azure/reliability/availability-zones-overview)
- [Azure services with availability zone support](https://learn.microsoft.com/en-us/azure/reliability/availability-zones-service-support)
- [What are Azure regions?](https://learn.microsoft.com/en-us/azure/reliability/regions-overview)
- [List of Azure regions](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [Azure region pairs and nonpaired regions](https://learn.microsoft.com/en-us/azure/reliability/regions-paired)
- [Zonal resources and zone resiliency](https://learn.microsoft.com/en-us/azure/reliability/availability-zones-zonal-resource-resiliency)
- [Subscriptions - List Locations (REST API)](https://learn.microsoft.com/en-us/rest/api/resources/subscriptions/list-locations?view=rest-resources-2022-12-01)
- [Reliability in Azure Virtual Machines](https://learn.microsoft.com/en-us/azure/reliability/reliability-virtual-machines)
- [Reliability in Azure Virtual Machine Scale Sets](https://learn.microsoft.com/en-us/azure/reliability/reliability-virtual-machine-scale-sets)
- [Redundancy options for managed disks](https://learn.microsoft.com/en-us/azure/virtual-machines/disks-redundancy)
- [Availability sets overview](https://learn.microsoft.com/en-us/azure/virtual-machines/availability-set-overview)
- [Proximity placement groups](https://learn.microsoft.com/en-us/azure/virtual-machines/co-location)
- [Public IP addresses in Azure](https://learn.microsoft.com/en-us/azure/virtual-network/ip-services/public-ip-addresses)
- [Reliability in Azure Load Balancer](https://learn.microsoft.com/en-us/azure/reliability/reliability-load-balancer)
- [Reliability in Azure Application Gateway v2](https://learn.microsoft.com/en-us/azure/reliability/reliability-application-gateway-v2)
- [Reliability in Azure NAT Gateway](https://learn.microsoft.com/en-us/azure/reliability/reliability-nat-gateway)
- [Azure Storage redundancy](https://learn.microsoft.com/en-us/azure/storage/common/storage-redundancy)
- [Reliability in Azure SQL Database](https://learn.microsoft.com/en-us/azure/reliability/reliability-sql-database)
- [Reliability in Azure App Service](https://learn.microsoft.com/en-us/azure/reliability/reliability-app-service)
- [Reliability in Azure Kubernetes Service](https://learn.microsoft.com/en-us/azure/reliability/reliability-aks)
- [Configure availability zones in AKS](https://learn.microsoft.com/en-us/azure/aks/reliability-availability-zones-configure)
- [Zone redundancy in Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/zone-redundancy)
- [Reliability in Azure Key Vault](https://learn.microsoft.com/en-us/azure/reliability/reliability-key-vault)
- [Simulate zone down on VM scale sets with Chaos Studio](https://learn.microsoft.com/en-us/azure/chaos-studio/chaos-studio-tutorial-availability-zone-down-portal)
- [Chaos Studio fault and action library](https://learn.microsoft.com/en-us/azure/chaos-studio/chaos-studio-fault-library)
- [Service Level Agreements for Online Services](https://www.microsoft.com/licensing/docs/view/Service-Level-Agreements-SLA-for-Online-Services)
- [Recommendations for defining reliability targets](https://learn.microsoft.com/en-us/azure/well-architected/reliability/metrics)
- [Bandwidth pricing](https://azure.microsoft.com/en-us/pricing/details/bandwidth/)
- [Azure Blob Storage pricing](https://azure.microsoft.com/en-us/pricing/details/storage/blobs/)
- [Terraform azurerm_orchestrated_virtual_machine_scale_set](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/orchestrated_virtual_machine_scale_set)
- [Terraform azurerm_service_plan](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/service_plan)
- [Terraform azurerm_kubernetes_cluster_node_pool](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/kubernetes_cluster_node_pool)
- [Bicep reference: Microsoft.Web/serverfarms](https://learn.microsoft.com/en-us/azure/templates/microsoft.web/serverfarms)
