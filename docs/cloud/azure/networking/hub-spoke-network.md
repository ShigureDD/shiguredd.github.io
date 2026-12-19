---
sidebar_position: 3
description: Design an Azure hub and spoke network with VNet peering, gateway transit, Azure Firewall and UDRs, or with Virtual WAN, and manage it at scale with Azure Virtual Network Manager. Includes Terraform, limits and costs.
author: ShigureDD
tags:
  - Azure
  - Networking
  - Hub and spoke
  - Virtual WAN
  - Azure Firewall
keywords:
  - Azure hub and spoke
  - VNet peering
  - global VNet peering
  - gateway transit
  - Azure Firewall
  - user-defined routes
  - Azure Virtual WAN
  - routing intent
  - secured virtual hub
  - Azure Virtual Network Manager
  - Terraform azurerm
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Hub and spoke: peering, Virtual WAN and Network Manager

Once you have more than a couple of VNets, you need a plan for how they reach each other, on-premises
and the internet. On Azure that plan is almost always **hub and spoke**: shared services (gateway,
firewall, DNS) live in a hub, workloads live in spokes, and traffic between spokes or out to the
internet goes through the hub where you can inspect it.

There are two ways to build the hub:

1. **Self-managed hub**: a normal VNet that you peer spokes to, with a VPN or ExpressRoute gateway,
   Azure Firewall (or an NVA) and user-defined routes (UDRs) that force traffic through it.
2. **Azure Virtual WAN**: a Microsoft-managed virtual hub that handles transit routing for you, with
   routing intent to send traffic through a firewall.

**Azure Virtual Network Manager (AVNM)** sits on top of either and creates the peerings and security
rules for you across subscriptions. This is the setup I use: a self-managed hub per region with Azure
Firewall, spokes peered with gateway transit, and AVNM once the number of spokes gets past what I want
to maintain by hand. Examples use **East Asia (Hong Kong)** for the hub and **Southeast Asia
(Singapore)** for a second-region spoke.

:::note[Checked against the official docs]

Limits, SKUs and feature status on this page were checked against Microsoft Learn on 2026/12/19.
Some pieces (disable peering route propagation, Virtual WAN hubs in AVNM) are in preview, and Azure
networking limits change often, so check the linked pages before you design around a number.

:::

## When to use it (and when not to)

Use hub and spoke when:

- You have several workloads or environments that need **shared connectivity** (one VPN or
  ExpressRoute gateway, one firewall, one DNS setup) instead of each VNet building its own.
- You need **central inspection and egress control**: spoke-to-spoke, spoke-to-on-premises and
  spoke-to-internet traffic all go through a firewall you own.
- Different teams own different spokes and you want a clear boundary between platform and workload.

Look elsewhere when:

- You have one or two VNets with no on-premises connection. A single VNet with good subnets and NSGs
  (see [Virtual network](/docs/cloud/azure/networking/virtual-network)) is simpler and cheaper.
- Every VNet must talk to every other VNet with no inspection: an AVNM **mesh** (connected group)
  does that without a hub.
- You only need admin access to VMs: [Azure Bastion](/docs/cloud/azure/networking/azure-bastion)
  in the hub (or per spoke) covers that without any of the routing work.

## Architecture

```mermaid
flowchart LR
    OP["On-premises 10.200.0.0/16"]
    subgraph Hub["Hub VNet 10.0.0.0/16 (East Asia)"]
        GW["VPN Gateway (GatewaySubnet)"]
        FW["Azure Firewall (AzureFirewallSubnet)"]
    end
    subgraph SA["Spoke A 10.1.0.0/16 (East Asia)"]
        A["Workload subnets"]
    end
    subgraph SB["Spoke B 10.2.0.0/16 (Southeast Asia)"]
        B["Workload subnets"]
    end
    NET["Internet"]
    OP ==>|"IPsec + BGP"| GW
    GW -->|"UDR on GatewaySubnet"| FW
    A -->|"Peering + UDR 0.0.0.0/0 and 10.0.0.0/8"| FW
    B -->|"Global peering + UDR"| FW
    FW --> NET
```

The spokes are not peered with each other. Spoke A reaches spoke B only because its UDR sends
`10.0.0.0/8` to the firewall, and the firewall (in the hub, which is peered with both) forwards it.
The gateway setup is covered in [VPN Gateway: site-to-site](/docs/cloud/azure/networking/vpn-gateway-site-to-site).

## Key concepts

### VNet peering is not transitive

- **Local peering** connects VNets in the same region; **global peering** connects VNets in
  different regions. Both use the Microsoft backbone and private IPs. Latency between VMs in locally
  peered VNets is the same as inside one VNet.
- Peering is **non-transitive**. If spoke A peers with the hub and the hub peers with spoke B, A and B
  still can't talk. You either peer them directly, put them in the same AVNM connected group, or route
  through an NVA or firewall in the hub with UDRs (service chaining).
- A peering has two halves, one created on each VNet. Both must exist and be `Connected` before
  traffic flows.
- Address spaces of peered VNets **must not overlap**. Plan the address space for the whole estate up
  front; re-addressing a spoke later means rebuilding it.
- Global peering has a few constraints the local kind doesn't, for example resources can't reach the
  frontend IP of a **Basic** internal load balancer across a global peering. Use Standard load
  balancers.

### Gateway transit

Gateway transit lets spokes use the hub's VPN or ExpressRoute gateway instead of deploying their own.

| Setting | Hub side peering (hub to spoke) | Spoke side peering (spoke to hub) |
| --- | --- | --- |
| Terraform argument | `allow_gateway_transit = true` | `use_remote_gateways = true` |
| ARM property | `allowGatewayTransit` | `useRemoteGateways` |
| Forwarded traffic | `allow_forwarded_traffic = true` | `allow_forwarded_traffic = true` |

Rules worth remembering:

- Works with **local and global** peering.
- Works with all VPN Gateway SKUs **except Basic**.
- A VNet can use **one** gateway: its own or a remote one. A spoke with `use_remote_gateways = true`
  can't have its own gateway, and the setting fails if the hub has no gateway yet.
- On-premises learns spoke prefixes through the hub gateway's BGP advertisements. On a large estate,
  **advertised gateway prefixes** (`summarizedGatewayPrefixes`) on the hub can summarise them so
  on-premises sees fewer routes.

### Forcing traffic through the hub firewall

Peering alone gives spokes a direct path to the hub and nothing else. To inspect traffic you add
**UDRs** (route tables) with next hop type `VirtualAppliance` pointing at the firewall's private IP:

| Route table on | Routes | BGP route propagation |
| --- | --- | --- |
| Each spoke workload subnet | `0.0.0.0/0` and `10.0.0.0/8` to the firewall | **Disabled**, so on-premises routes from the gateway don't bypass the firewall |
| `GatewaySubnet` in the hub | Each spoke prefix to the firewall | **Enabled** (required on the GatewaySubnet) |
| `AzureFirewallSubnet` | Usually none; add `0.0.0.0/0` to `Internet` only if on-premises advertises a default route | Default |

Azure picks the route with the **longest prefix match**, and for equal prefixes a UDR beats a BGP
route, which beats a system route. That matters in two places:

- Peering creates a system route for each peered VNet's full prefix. In a spoke, the hub route
  (`10.0.0.0/16`) is more specific than your `10.0.0.0/8` UDR, so **spoke to hub traffic goes direct**,
  not through the firewall. Usually fine for shared services; add a specific UDR if you need it
  inspected.
- On the GatewaySubnet, the UDR for `10.1.0.0/16` has the same length as the peering route, so the UDR
  wins and return traffic from on-premises goes through the firewall. That keeps the path symmetric.

The **disable peering route propagation** setting on route tables (public preview) suppresses peering
system routes so one summarised UDR wins. During the preview the firewall or NVA next hop must be in
the same VNet as the source NIC, so it doesn't yet replace per-prefix routes in spokes. Treat it as
something to watch, not something to build on.

If you use an NVA instead of Azure Firewall, enable **IP forwarding** on its NICs and put it in its own
subnet, not in the subnet whose traffic it inspects.

### The hub firewall

- **Azure Firewall** needs a subnet named exactly **`AzureFirewallSubnet`**, at least **/26**. NSGs
  aren't supported on it. One Azure Firewall per VNet.
- SKUs: **Basic** (up to 250 Mbps, small environments), **Standard** (up to 30 Gbps, the usual
  choice), **Premium** (up to 100 Gbps, adds TLS inspection, IDPS and URL filtering). Deploy across
  zones 1, 2 and 3.
- Manage rules in a **Firewall Policy** (not classic rules). Network rules for IP and port, application
  rules for FQDNs, DNAT rules for inbound.
- By default Azure Firewall sends internet-bound traffic straight out to the internet. To route it
  through an on-premises edge firewall or NVA instead (**forced tunnelling**), enable the **Firewall
  Management NIC**: management traffic then uses a separate `AzureFirewallManagementSubnet` (at least
  /26) with its own public IP, and you add a `0.0.0.0/0` route on `AzureFirewallSubnet` pointing to the
  VPN gateway or NVA (or learn it over BGP with gateway route propagation enabled). In Terraform that is
  the `management_ip_configuration` block on `azurerm_firewall`; adding it later forces the firewall to
  be recreated, so decide on day one. With forced tunnelling, DNAT (inbound from the internet) doesn't
  work because of asymmetric routing, and internet-bound traffic is SNATed to a firewall private IP
  unless you change the SNAT private IP ranges. Secured Virtual WAN hubs support forced tunnelling
  through routing intent.
- The number of firewall public IPs sets the SNAT port budget for everything that egresses through
  it. If spokes open many outbound connections, add public IPs (up to 250) or attach a NAT gateway.

### Azure Virtual WAN

Virtual WAN replaces the self-managed hub VNet with a **virtual hub** that Microsoft runs. You connect
VNets, VPN sites, ExpressRoute circuits and P2S users to it, and it handles transit.

| | Basic Virtual WAN | Standard Virtual WAN |
| --- | --- | --- |
| Hub type | Basic hub | Standard hub |
| Site-to-site VPN | Yes | Yes |
| ExpressRoute, point-to-site | No | Yes |
| VNet-to-VNet transit through the hub | No | Yes |
| Hub-to-hub (inter-hub) transit | No | Yes, hubs are connected in a full mesh |
| Azure Firewall or NVA in the hub | No | Yes |
| Gateway scale units | Can't be adjusted | Adjustable |
| Upgrade path | Can upgrade to Standard | Can't downgrade to Basic |

Points that change how you design:

- **Branch-to-branch** traffic (between VPN sites, ExpressRoute and P2S users) is enabled by default
  as a Virtual WAN setting and flows through the hubs.
- The **hub address space** needs at least /24 (Microsoft recommends /23 or larger) and **can't be
  changed after creation**. Azure Firewall in the hub needs a /22 or larger hub space.
- **Routing infrastructure units** size the hub router: the default 2 units give 3 Gbps and 2,000 VMs
  across connected VNets; each extra unit adds 1 Gbps and 1,000 VMs. Scaling out can take up to
  25 minutes, so set a floor before a migration, not during it.
- **Routing intent** is how you force traffic through a security solution in the hub. A hub has at
  most one **Internet** policy and one **Private** policy, each with one next hop (Azure Firewall, a
  supported NVA, or a SaaS security solution). The Internet policy advertises `0.0.0.0/0` to spokes and
  branches. The Private policy sends branch-to-branch, branch-to-VNet, VNet-to-branch and inter-hub
  traffic through the next hop; by default it covers the RFC 1918 supernets
  (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`).
- Routing intent needs a clean **defaultRouteTable** (no custom route tables, no static routes with a
  VNet connection next hop), and **changes to the defaultRouteTable when you enable it can't be
  undone**. Snapshot the hub routing config first.
- A **secured virtual hub** is a hub with Azure Firewall managed through Azure Firewall Manager. You
  don't write UDRs, but you **must configure routing intent** to inspect inter-hub and branch-to-branch
  traffic, even within one hub.

### Azure Virtual Network Manager

AVNM manages connectivity and security for VNets across management groups and subscriptions (its
**scope**). The building blocks:

- **Network groups**: sets of VNets, with static membership or dynamic membership driven by Azure
  Policy (for example "every VNet tagged `env=prod`"). Cross-tenant scopes only work with static
  membership.
- **Connectivity configurations**:
  - **Hub and spoke**: AVNM creates the peerings between a hub VNet and every spoke in a network group,
    with **Use hub as a gateway** (gateway transit) on by default in the portal. Optional **direct
    connectivity** puts spokes in a connected group so they talk directly without the hub (same
    region, unless you enable global mesh). The hub can also be a Virtual WAN hub (preview).
  - **Mesh**: every VNet in the group can reach every other through a **connected group**. Regional by
    default; enable **global mesh** for cross-region. Overlapping address spaces are allowed in a
    mesh, but traffic to the overlapping ranges is dropped.
  - Hub and spoke and mesh configurations can coexist. The **delete existing peerings** option
    removes peerings that don't match the configuration, which is great for drift and dangerous on day
    one.
- **Security admin rules**: Allow, Always Allow and Deny rules evaluated **before NSGs**. Always Allow
  and Deny end evaluation, so a platform team can block (for example) inbound RDP from the internet
  estate-wide and workload teams can't override it with an NSG. A plain **Allow** rule doesn't end
  evaluation: the NSG is still evaluated next and can deny the traffic.
- **Routing configurations** and **IPAM** (IP address pools) for UDR management and address planning
  at scale.

Configurations only take effect after you **deploy** them to target regions. Treat a deployment like a
change to production routing. AVNM also doesn't send spoke traffic through a hub firewall just because
the firewall exists: you still need UDRs (or AVNM routing configurations) for that.

### Global peering across East Asia and Southeast Asia

East Asia and Southeast Asia are an Azure region pair and both have three availability zones. A spoke
in Singapore can peer with a hub in Hong Kong over global peering and still use the hub gateway, as in
the Terraform below. For real multi-region designs I put a **hub in each region**, peer the hubs, and
keep spokes on their local hub: cross-region hairpinning through one firewall adds latency and a
single regional dependency. Virtual WAN does this for you with one hub per region in a full mesh.

## Self-managed hub or Virtual WAN?

| Question | Self-managed hub VNet | Virtual WAN (Standard) |
| --- | --- | --- |
| Who runs transit routing | You (UDRs, peering settings) | Microsoft (hub router, routing intent) |
| Spoke-to-spoke | Through firewall or NVA with UDRs, or AVNM direct connectivity | Through the hub, optionally inspected with routing intent |
| Many branches, branch-to-branch | Possible with Route Server and NVAs, but it's your problem | Built in |
| Multi-region | One hub per region, you peer hubs and manage routes | Hubs in a full mesh automatically |
| Third-party NVA choice | Anything that runs on a VM | Only NVAs supported in the hub, or in a spoke |
| Custom services in the hub (DNS resolver, Bastion, domain controllers) | Yes, it's a normal VNet | No, put them in a shared services spoke |
| Change hub address space later | Yes (VNet rules apply) | No |
| Cost shape | Gateway and firewall hours, peering data | Hub hours, hub data processing, scale units, plus firewall |
| Good fit | A few regions, strong in-house networking, need full control | Many branches or regions, SD-WAN, want managed transit |

My default: **self-managed hub** for one or two regions with a handful of sites, **Virtual WAN** once
branches, regions or branch-to-branch requirements grow. AVNM is useful with either.

## Step by step with Terraform

The code below is **illustrative**: current `azurerm` v5 syntax (`~> 5.16`, checked against the
provider docs in December 2026). It assumes the hub VNet, `GatewaySubnet` and VPN Gateway from
[VPN Gateway: site-to-site](/docs/cloud/azure/networking/vpn-gateway-site-to-site) already exist in
the same configuration (`azurerm_virtual_network.hub`, `azurerm_virtual_network_gateway.hub`,
`azurerm_subnet.gateway`). Review and plan it in your own pipeline; don't apply it blindly.

### 1. Provider and spokes

```hcl
terraform {
  required_version = ">= 1.9"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }
}

provider "azurerm" {
  features {}
}

locals {
  spokes = {
    a = { location = "eastasia", address_space = "10.1.0.0/16", app_prefix = "10.1.1.0/24" }
    b = { location = "southeastasia", address_space = "10.2.0.0/16", app_prefix = "10.2.1.0/24" }
  }
}

resource "azurerm_resource_group" "spokes" {
  name     = "rg-net-spokes"
  location = "eastasia"
}

resource "azurerm_virtual_network" "spoke" {
  for_each            = local.spokes
  name                = "vnet-spoke-${each.key}-${each.value.location}"
  location            = each.value.location
  resource_group_name = azurerm_resource_group.spokes.name
  address_space       = [each.value.address_space]
}

resource "azurerm_subnet" "app" {
  for_each                        = local.spokes
  name                            = "snet-app"
  resource_group_name             = azurerm_resource_group.spokes.name
  virtual_network_name            = azurerm_virtual_network.spoke[each.key].name
  address_prefixes                = [each.value.app_prefix]
  default_outbound_access_enabled = false # egress goes through the hub firewall
}
```

### 2. Azure Firewall in the hub

```hcl
resource "azurerm_subnet" "firewall" {
  name                 = "AzureFirewallSubnet" # exact name required
  resource_group_name  = azurerm_resource_group.net.name
  virtual_network_name = azurerm_virtual_network.hub.name
  address_prefixes     = ["10.0.0.0/26"] # /26 minimum
}

resource "azurerm_public_ip" "firewall" {
  name                = "pip-afw-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  sku                 = "Standard"
  allocation_method   = "Static"
  zones               = ["1", "2", "3"]
}

resource "azurerm_firewall_policy" "hub" {
  name                     = "afwp-hub-eastasia"
  location                 = azurerm_resource_group.net.location
  resource_group_name      = azurerm_resource_group.net.name
  sku                      = "Standard"
  threat_intelligence_mode = "Deny"
}

resource "azurerm_firewall" "hub" {
  name                = "afw-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  sku_name            = "AZFW_VNet"
  sku_tier            = "Standard"
  firewall_policy_id  = azurerm_firewall_policy.hub.id
  zones               = ["1", "2", "3"]

  ip_configuration {
    name                 = "ipconfig1"
    subnet_id            = azurerm_subnet.firewall.id
    public_ip_address_id = azurerm_public_ip.firewall.id
  }
}

locals {
  firewall_private_ip = azurerm_firewall.hub.ip_configuration[0].private_ip_address
}
```

### 3. Firewall rules

Azure Firewall denies everything that no rule allows. Start narrow:

```hcl
resource "azurerm_firewall_policy_rule_collection_group" "core" {
  name               = "rcg-core"
  firewall_policy_id = azurerm_firewall_policy.hub.id
  priority           = 200

  network_rule_collection {
    name     = "allow-east-west"
    priority = 200
    action   = "Allow"

    rule {
      name                  = "spoke-a-to-spoke-b-https"
      protocols             = ["TCP"]
      source_addresses      = ["10.1.0.0/16"]
      destination_addresses = ["10.2.0.0/16"]
      destination_ports     = ["443"]
    }

    rule {
      name                  = "onprem-to-spokes-https"
      protocols             = ["TCP"]
      source_addresses      = ["10.200.0.0/16"]
      destination_addresses = ["10.1.0.0/16", "10.2.0.0/16"]
      destination_ports     = ["443"]
    }
  }

  application_rule_collection {
    name     = "allow-egress"
    priority = 300
    action   = "Allow"

    rule {
      name              = "os-updates"
      source_addresses  = ["10.1.0.0/16", "10.2.0.0/16"]
      destination_fqdns = ["*.ubuntu.com"]
      protocols {
        type = "Https"
        port = 443
      }
    }
  }
}
```

### 4. Peerings with gateway transit

Each spoke needs two peering resources: hub to spoke (allows gateway transit) and spoke to hub (uses
the remote gateway).

```hcl
resource "azurerm_virtual_network_peering" "hub_to_spoke" {
  for_each                     = local.spokes
  name                         = "peer-hub-to-spoke-${each.key}"
  resource_group_name          = azurerm_resource_group.net.name
  virtual_network_name         = azurerm_virtual_network.hub.name
  remote_virtual_network_id    = azurerm_virtual_network.spoke[each.key].id
  allow_virtual_network_access = true
  allow_forwarded_traffic      = true
  allow_gateway_transit        = true
}

resource "azurerm_virtual_network_peering" "spoke_to_hub" {
  for_each                     = local.spokes
  name                         = "peer-spoke-${each.key}-to-hub"
  resource_group_name          = azurerm_resource_group.spokes.name
  virtual_network_name         = azurerm_virtual_network.spoke[each.key].name
  remote_virtual_network_id    = azurerm_virtual_network.hub.id
  allow_virtual_network_access = true
  allow_forwarded_traffic      = true # traffic forwarded by the firewall from other spokes
  use_remote_gateways          = true

  # use_remote_gateways fails if the hub gateway doesn't exist yet
  depends_on = [azurerm_virtual_network_gateway.hub, azurerm_virtual_network_peering.hub_to_spoke]
}
```

### 5. Route tables

Route tables are regional, so each spoke gets its own in its own region.

```hcl
resource "azurerm_route_table" "spoke" {
  for_each                      = local.spokes
  name                          = "rt-spoke-${each.key}"
  location                      = each.value.location
  resource_group_name           = azurerm_resource_group.spokes.name
  bgp_route_propagation_enabled = false # don't let gateway routes bypass the firewall

  route {
    name                   = "default-to-firewall"
    address_prefix         = "0.0.0.0/0"
    next_hop_type          = "VirtualAppliance"
    next_hop_in_ip_address = local.firewall_private_ip
  }

  route {
    name                   = "private-to-firewall"
    address_prefix         = "10.0.0.0/8" # other spokes and on-premises
    next_hop_type          = "VirtualAppliance"
    next_hop_in_ip_address = local.firewall_private_ip
  }
}

resource "azurerm_subnet_route_table_association" "app" {
  for_each       = local.spokes
  subnet_id      = azurerm_subnet.app[each.key].id
  route_table_id = azurerm_route_table.spoke[each.key].id
}

resource "azurerm_route_table" "gateway" {
  name                          = "rt-gatewaysubnet"
  location                      = azurerm_resource_group.net.location
  resource_group_name           = azurerm_resource_group.net.name
  bgp_route_propagation_enabled = true # must stay enabled on GatewaySubnet

  dynamic "route" {
    for_each = local.spokes
    content {
      name                   = "spoke-${route.key}-to-firewall"
      address_prefix         = route.value.address_space
      next_hop_type          = "VirtualAppliance"
      next_hop_in_ip_address = local.firewall_private_ip
    }
  }
}

resource "azurerm_subnet_route_table_association" "gateway" {
  subnet_id      = azurerm_subnet.gateway.id
  route_table_id = azurerm_route_table.gateway.id
}
```

No `0.0.0.0/0` route on the GatewaySubnet: that is unsupported and breaks the gateway.

### 6. Verify

```bash
# Read-only checks
az network vnet peering list -g rg-net-spokes --vnet-name vnet-spoke-a-eastasia \
  --query "[].{name:name, state:peeringState, sync:peeringSyncLevel, remoteGw:useRemoteGateways}" -o table
az network nic show-effective-route-table -g rg-net-spokes -n <vm-nic-name> -o table
az network watcher show-next-hop -g rg-net-spokes --vm <vm-name> \
  --source-ip 10.1.1.4 --dest-ip 10.2.1.4
```

Effective routes on a spoke VM should show `0.0.0.0/0` and `10.0.0.0/8` with next hop
`VirtualAppliance`, the hub prefix as `VNetPeering`, and no on-premises routes from the gateway.

## Quotas and limits

| Item | Value | Notes |
| --- | --- | --- |
| Peerings per VNet | 650 | The same limits page lists up to 1,000 VNets peered to the hub in an AVNM hub and spoke configuration; check both before planning near either number |
| VPN gateways per VNet | 1 | Spokes using gateway transit can't have their own |
| UDRs per route table | 1,000 | Per-spoke routes on the GatewaySubnet count against this |
| Azure Firewalls per VNet | 1 | |
| `AzureFirewallSubnet` minimum | /26 | No NSGs |
| Azure Firewall throughput | Basic 250 Mbps, Standard 30 Gbps, Premium 100 Gbps | |
| Azure Firewall public IPs | 250 | Shared between DNAT and SNAT |
| Network rule combinations | 20,000 unique source and destination combinations | Use IP Groups and summarised prefixes |
| Virtual WAN hub address space | /24 minimum, /23 recommended, /22 for Azure Firewall | Can't be changed after creation |
| Virtual WAN hub router (default) | 3 Gbps and 2,000 VMs (2 routing infrastructure units) | +1 Gbps and +1,000 VMs per extra unit, hub router up to 50 Gbps |
| Virtual WAN S2S VPN per hub | 1,000 branch connections, 20 Gbps aggregate | 2 Gbps per connection, 1 Gbps per tunnel |
| Virtual WAN VNet connections per hub | 500 minus the total number of hubs (without routing intent) | |
| Routes a Virtual WAN hub accepts | 10,000 | |
| AVNM connected group size | 250 VNets default | 3,000 by registering the high-scale connected group feature (supported regions only), 5,000 by request |
| AVNM connected groups per VNet | 2 | Up to 1,000 by request |
| AVNM security admin rules | 100 admin rules per AVNM instance | Plus 20,000 IP prefixes combined per instance |

## Cost notes

No prices here because they change; use the linked pricing pages and the Azure pricing calculator.

- **VNet peering** charges for ingress **and** egress data at **both ends**, so traffic that goes
  spoke to hub to spoke is billed on every hop. Global peering is priced by zone (East Asia and
  Southeast Asia are both in Zone 2) and costs more than local peering. Peerings created by AVNM are
  billed the same way.
- Routing spoke-to-spoke through the firewall means you pay **peering data twice plus firewall data
  processing**. That is the price of inspection; for chatty, trusted pairs, AVNM direct connectivity
  is cheaper.
- **Azure Firewall** bills a fixed amount per deployment hour (by SKU) plus a charge per GB processed.
  Basic is much cheaper but limited to 250 Mbps.
- **Virtual WAN Standard** bills per hub deployment hour, hub data processing, gateway scale units
  (S2S and P2S scale units are 500 Mbps each, ExpressRoute scale units 2 Gbps), connection units, and
  extra routing infrastructure units. VPN and ExpressRoute data transfer is billed separately at the
  normal rates.
- **AVNM** bills per managed VNet per hour (virtual network-based pricing). Older instances may still
  be on subscription-based pricing until you switch.
- One hub gateway and one hub firewall shared by many spokes is the main saving of hub and spoke. A
  firewall per spoke defeats the purpose.

## Security best practices

- Default deny at the firewall; allow east-west and egress flows explicitly. Turn on threat
  intelligence in **Deny** mode.
- Keep NSGs on every spoke subnet anyway. The firewall controls traffic between zones; NSGs control
  traffic inside a spoke and are your last line if a route is wrong.
- Use **AVNM security admin rules** for estate-wide guardrails (for example deny inbound RDP and SSH
  from the internet) that workload teams can't override.
- Give each spoke its own subscription or at least resource group, and keep peering, route table and
  firewall policy write permissions with the platform team.
- Disable default outbound access on spoke subnets so nothing reaches the internet without going
  through the firewall.
- Use Azure Firewall Premium if you need TLS inspection or IDPS; Standard doesn't do either.

## Monitoring and troubleshooting

### Firewall metrics and logs

| Signal | Alert on |
| --- | --- |
| `FirewallHealth` | Below 100 percent |
| `SNATPortUtilization` | Sustained high values: add public IPs or a NAT gateway |
| `Throughput`, `DataProcessed` | Close to the SKU ceiling |
| `FirewallLatencyPng` | Rising latency at peak (Microsoft suggests keeping it within 20 ms) |
| `NetworkRuleHit`, `ApplicationRuleHit` | Unexpected drops to zero after a change |

Send firewall diagnostics to Log Analytics in **resource-specific** mode and query the
`AZFWNetworkRule`, `AZFWApplicationRule`, `AZFWNatRule` and `AZFWThreatIntel` tables:

```kusto
AZFWNetworkRule
| where Action == "Deny"
| summarize count() by SourceIp, DestinationIp, DestinationPort, bin(TimeGenerated, 15m)
| order by count_ desc
```

For flow visibility in spokes, use **VNet flow logs** (with traffic analytics if you want the
dashboards) rather than NSG flow logs.

### Troubleshooting table

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| Peering stuck `Initiated` | Only one half created | Create the peering on the other VNet |
| `peeringSyncLevel` not `FullyInSync` | Address space changed on one side | Sync the peering after the change |
| `use_remote_gateways` fails | Hub has no gateway yet, or spoke has its own | Deploy the hub gateway first; remove the spoke gateway |
| Spoke A can't reach spoke B | No route through the firewall, or no firewall rule | Effective routes on the NIC, `AZFWNetworkRule` denies |
| Spoke traffic to on-premises bypasses firewall | BGP route propagation still enabled on the spoke route table | Set `bgp_route_propagation_enabled = false` |
| Return traffic from on-premises dropped | Asymmetric path: no GatewaySubnet UDR | Add spoke prefixes to the GatewaySubnet route table |
| Spoke to hub traffic not inspected | Peering route is more specific than the UDR | Add a UDR for the hub prefix (or specific subnets) |
| Firewall can't reach the internet | On-premises advertises `0.0.0.0/0` over BGP | UDR `0.0.0.0/0` to `Internet` on `AzureFirewallSubnet` |
| Random outbound failures at scale | SNAT port exhaustion | `SNATPortUtilization`, more public IPs or a NAT gateway |
| Virtual WAN spokes don't learn routes | Custom route tables conflict with routing intent | defaultRouteTable prerequisites for routing intent |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Assuming peering is transitive | Spokes can't reach each other or on-premises | Gateway transit for on-premises, firewall plus UDRs or AVNM for spoke-to-spoke |
| Overlapping spoke address spaces | Peering refuses, or AVNM mesh drops traffic | Central address plan (AVNM IPAM helps) |
| Forgetting `allow_forwarded_traffic` on the spoke side | Traffic forwarded by the firewall is dropped | Enable it on both halves |
| UDR on spokes but not on GatewaySubnet | Asymmetric routing, the firewall drops return traffic | Route spoke prefixes on GatewaySubnet to the firewall |
| `0.0.0.0/0` UDR on GatewaySubnet | Unsupported, breaks the gateway | Only spoke prefixes there |
| Virtual WAN hub sized /24 and later adding a firewall | Hub address space can't be changed | /23 or larger from the start, /22 for Azure Firewall |
| Enabling routing intent without a snapshot | defaultRouteTable changes can't be undone | Export the routing config first |
| AVNM "delete existing peerings" on first deployment | Removes peerings you still need | Deploy without it, compare, then enable |
| One firewall in one region for all regions | Latency and a regional single point of failure | Hub per region |
| Spoke subnets with default outbound access | Workloads bypass the firewall to the internet | `default_outbound_access_enabled = false` plus `0.0.0.0/0` UDR |

## Production checklist

- [ ] Address plan for all regions, spokes and on-premises documented, with no overlaps
- [ ] Hub per region; hubs peered (or Virtual WAN hubs in one Standard Virtual WAN)
- [ ] Gateway transit on every spoke peering; no gateways in spokes
- [ ] Azure Firewall (Standard or Premium) across zones 1, 2 and 3, managed by Firewall Policy
- [ ] Spoke route tables with `0.0.0.0/0` and private ranges to the firewall, BGP propagation disabled
- [ ] GatewaySubnet route table with spoke prefixes to the firewall, BGP propagation enabled
- [ ] Default outbound access disabled on spoke subnets; NSGs on every spoke subnet
- [ ] Firewall diagnostics in resource-specific mode, alerts on health, SNAT and throughput
- [ ] VNet flow logs on hub and spokes
- [ ] AVNM network groups and security admin rules for estate-wide guardrails (when spokes grow)
- [ ] Virtual WAN only: hub /23 or larger, routing intent configured, routing infrastructure units sized
- [ ] Peerings, route tables and firewall policy managed in Terraform, with write access limited to the platform team

## Coming from AWS

| AWS concept | Azure equivalent | Difference worth knowing |
| --- | --- | --- |
| VPC peering | VNet peering | Also non-transitive; global peering works across regions and supports gateway transit |
| Transit Gateway | Self-managed hub VNet, or a Virtual WAN hub | A hub VNet does no transit on its own; you add a firewall or NVA and UDRs |
| Transit Gateway route tables | UDRs, Virtual WAN hub route tables, routing intent | UDRs live on subnets, not on the hub |
| Cloud WAN | Virtual WAN plus AVNM | Virtual WAN meshes hubs; AVNM handles policy-driven membership |
| Inspection VPC with Network Firewall | Azure Firewall in the hub, or a secured virtual hub | Firewall sits in the hub itself, no separate inspection VNet needed |
| Sharing a Transit Gateway with RAM | AVNM scope over management groups and subscriptions | Peering across subscriptions needs permissions on both VNets |
| Security groups at scale via Firewall Manager | AVNM security admin rules | Evaluated before NSGs; Deny and Always Allow rules can't be overridden by an NSG, plain Allow rules can still be denied by one |

## References

- [Virtual network peering](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-peering-overview)
- [Configure VPN gateway transit for virtual network peering](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-peering-gateway-transit)
- [Hub-spoke network topology in Azure](https://learn.microsoft.com/en-us/azure/architecture/networking/architecture/hub-spoke)
- [Virtual network traffic routing](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-udr-overview)
- [Choose the right Azure Firewall SKU](https://learn.microsoft.com/en-us/azure/firewall/choose-firewall-sku)
- [Azure Firewall forced tunneling](https://learn.microsoft.com/en-us/azure/firewall/forced-tunneling)
- [Azure Firewall Management NIC](https://learn.microsoft.com/en-us/azure/firewall/management-nic)
- [Azure Firewall monitoring data reference](https://learn.microsoft.com/en-us/azure/firewall/monitor-firewall-reference)
- [What is Azure Virtual WAN?](https://learn.microsoft.com/en-us/azure/virtual-wan/virtual-wan-about)
- [Virtual WAN FAQ](https://learn.microsoft.com/en-us/azure/virtual-wan/virtual-wan-faq)
- [Virtual hub settings](https://learn.microsoft.com/en-us/azure/virtual-wan/hub-settings)
- [Configure Virtual WAN hub routing intent and routing policies](https://learn.microsoft.com/en-us/azure/virtual-wan/how-to-routing-policies)
- [What is a secured virtual hub?](https://learn.microsoft.com/en-us/azure/firewall-manager/secured-virtual-hub)
- [What is Azure Virtual Network Manager?](https://learn.microsoft.com/en-us/azure/virtual-network-manager/overview)
- [AVNM connectivity configuration](https://learn.microsoft.com/en-us/azure/virtual-network-manager/concept-connectivity-configuration)
- [AVNM security admin rules](https://learn.microsoft.com/en-us/azure/virtual-network-manager/concept-security-admins)
- [Azure Virtual Network Manager FAQ](https://learn.microsoft.com/en-us/azure/virtual-network-manager/faq)
- [Virtual network flow logs](https://learn.microsoft.com/en-us/azure/network-watcher/vnet-flow-logs-overview)
- [Azure subscription and service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Azure regions list](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [Virtual Network pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network/)
- [Virtual WAN pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-wan/)
- [Azure Virtual Network Manager pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network-manager/)
- [Azure Firewall pricing](https://azure.microsoft.com/en-us/pricing/details/azure-firewall/)
- [Terraform azurerm_virtual_network_peering](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/virtual_network_peering)
- [Terraform azurerm_firewall](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/firewall)
