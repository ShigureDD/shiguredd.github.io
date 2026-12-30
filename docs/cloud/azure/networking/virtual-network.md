---
sidebar_position: 1
description: How to design an Azure Virtual Network with subnets, NSGs, route tables, NAT Gateway, private endpoints and private DNS, with Terraform examples and verified limits.
author: ShigureDD
tags:
  - Azure
  - Networking
  - Virtual Network
  - NSG
  - Terraform
keywords:
  - Azure Virtual Network
  - VNet
  - subnet
  - network security group
  - user-defined route
  - NAT Gateway
  - default outbound access
  - private endpoint
  - private DNS zone
  - DNS Private Resolver
  - VNet flow logs
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Azure Virtual Network

An Azure Virtual Network (VNet) is the private network that your VMs, AKS nodes, private endpoints and VNet-integrated PaaS services live in. It is regional, it spans all availability zones in that region, and it is free: you pay for what you put in it and for some traffic, not for the VNet itself.

This page covers the parts I set up on every project: address planning, subnets, network security groups (NSGs), route tables, explicit outbound with NAT Gateway, private endpoints with private DNS, and flow logs. Connecting VNets together is covered in [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network), on-premises connectivity in [Site-to-site VPN](/docs/cloud/azure/networking/vpn-gateway-site-to-site), and admin access to VMs in [Azure Bastion](/docs/cloud/azure/networking/azure-bastion).

## When to use it

Use a VNet when:

- You run VMs, VM scale sets, AKS, or any service that needs a private IP.
- You want PaaS services (Storage, SQL, Key Vault and so on) reachable only over private IPs through private endpoints.
- You need to connect Azure to on-premises over VPN or ExpressRoute.
- You need to control egress (fixed outbound IPs, firewall inspection) or east-west traffic between tiers.

You may not need one when:

- The workload is fully serverless or PaaS with public endpoints, and you protect it with identity, firewalls on the service and Front Door or App Gateway. Many teams add a VNet later, when the first private dependency appears.
- You only need a single App Service talking to public APIs. VNet integration adds subnet planning and DNS work that you may not need yet.

## Key facts

| Item | Value |
| --- | --- |
| Scope | One region, spans all availability zones in the region. Cannot span regions; use peering. |
| Recommended address space | RFC 1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`); RFC 6598 `100.64.0.0/10` is also treated as private |
| Ranges you cannot use | `224.0.0.0/4`, `255.255.255.255/32`, `127.0.0.0/8`, `169.254.0.0/16`, `168.63.129.16/32` |
| Reserved IPs per subnet | 5 (first four and the last address) |
| Subnet size | IPv4 `/29` smallest, `/2` largest; IPv6 subnets must be exactly `/64` |
| Layer 2 | Not supported. No broadcast, multicast, GRE or IP-in-IP. |
| Default outbound | VNets created with API versions released after March 31, 2026 get private subnets by default (no implicit internet egress) |
| VNet cost | No charge for the VNet or subnets. Peering, NAT Gateway, private endpoints, public IPs and flow logs are billed. |

Checked against the official docs in December 2026.

## Architecture

A typical single-region workload VNet looks like this:

```mermaid
flowchart LR
    Internet((Internet))
    subgraph VNet["vnet-app-eas 10.10.0.0/16"]
        App["snet-app 10.10.1.0/24<br/>NSG + NAT Gateway"]
        Data["snet-data 10.10.2.0/24<br/>NSG"]
        PE["snet-pe 10.10.3.0/24<br/>private endpoints"]
        Bas["AzureBastionSubnet 10.10.255.0/26"]
    end
    NAT["NAT Gateway<br/>static public IP"]
    DNS["Private DNS zone<br/>privatelink.blob.core.windows.net"]
    SA[("Storage account<br/>public access disabled")]
    App --> NAT --> Internet
    App --> Data
    App --> PE
    PE -.->|"private link"| SA
    DNS -.->|"VNet link"| VNet
    Bas -->|"SSH / RDP"| App
```

## Core building blocks

### Address space and subnets

- Plan the address space for the whole estate before you create the first VNet. Peered VNets cannot overlap, and changing a range later means touching every peering and on-premises route.
- Give each environment and region its own non-overlapping block, for example `10.10.0.0/16` for production East Asia (Hong Kong) and `10.20.0.0/16` for production Southeast Asia (Singapore).
- Azure reserves 5 IPs per subnet. In `10.10.1.0/24`, `10.10.1.0` is the network address, `10.10.1.1` the default gateway, `10.10.1.2` and `10.10.1.3` map Azure DNS, and `10.10.1.255` is reserved as broadcast.
- You can resize a subnet only if nothing is deployed in it. Size subnets for growth (AKS nodes and pods, scale sets, private endpoints) up front.
- Some services need a fixed subnet name or size: `AzureBastionSubnet` (`/26` or larger), `GatewaySubnet`, `AzureFirewallSubnet`.

### Subnet delegation

Delegation lets a PaaS service inject resources into a subnet you own (for example App Service VNet integration or DNS Private Resolver endpoints). A delegated subnet:

- Can be used only by that service.
- Cannot host private endpoints.
- Must have its delegation removed before the subnet or VNet can be deleted.

### Network security groups

An NSG is a stateful allow/deny list evaluated on the 5-tuple (source, source port, destination, destination port, protocol). Attach it to a subnet, a NIC, or both.

- Custom rule priority is 100 to 4096. Lower number wins and processing stops at the first match.
- Inbound traffic is evaluated by the subnet NSG and then the NIC NSG; outbound in the reverse order.
- Removing a rule does not drop existing connections; only new connections are affected.
- Use service tags (`VirtualNetwork`, `AzureLoadBalancer`, `Internet`, `Storage.EastAsia` and so on) and application security groups (ASGs) instead of hard-coded IP lists.

Default rules that every NSG contains:

| Direction | Name | Priority | Source | Destination | Access |
| --- | --- | --- | --- | --- | --- |
| Inbound | AllowVNetInBound | 65000 | VirtualNetwork | VirtualNetwork | Allow |
| Inbound | AllowAzureLoadBalancerInBound | 65001 | AzureLoadBalancer | Any | Allow |
| Inbound | DenyAllInbound | 65500 | Any | Any | Deny |
| Outbound | AllowVnetOutBound | 65000 | VirtualNetwork | VirtualNetwork | Allow |
| Outbound | AllowInternetOutBound | 65001 | Any | Internet | Allow |
| Outbound | DenyAllOutBound | 65500 | Any | Any | Deny |

Note that `VirtualNetwork` includes peered VNets and on-premises ranges learned through a gateway, so `AllowVNetInBound` is broader than it looks. Add explicit deny rules between tiers when you need segmentation.

If you use Azure Virtual Network Manager, its security admin rules are evaluated before NSG rules. "Deny" and "Always allow" admin rules end evaluation; "Allow" admin rules continue to the NSG.

For portal steps, application security groups, effective security rules and IP flow verify, see [Azure Network Security Groups](./network-security-groups.md).

### Routing and route tables

- Every subnet gets system routes: the VNet address space, `0.0.0.0/0` to Internet, and `None` (drop) routes for some private ranges. Peering, gateways and service endpoints add more.
- Azure picks the route by longest prefix match. If prefixes are equal, user-defined routes (UDRs) beat BGP routes, and BGP routes beat system routes.
- A UDR with next hop `VirtualAppliance` sends traffic to a firewall or NVA. Put the NVA in a different subnet from the workloads it inspects, and enable IP forwarding on its NIC.
- A route table can use service tags as the address prefix (up to 25 per route table).
- A `0.0.0.0/0` UDR to a virtual appliance or a VPN/ExpressRoute gateway overrides NAT Gateway for internet traffic.

### Outbound connectivity and NAT Gateway

For years, VMs without a public IP got implicit internet egress through a Microsoft-owned IP ("default outbound access"). That is ending:

- For VNets created with API versions released after March 31, 2026, subnets default to private (`defaultOutboundAccess = false`). Existing VNets keep their behaviour, and tools that still call older API versions keep the old default.
- In a private subnet, VMs need an explicit method to reach the internet: NAT Gateway (recommended), Standard Load Balancer outbound rules, a Standard public IP on the NIC, or a firewall/NVA through a UDR.
- Changing an existing subnet to private only takes effect for VMs after they are stopped and deallocated.
- Windows activation and Windows Update need explicit egress from a private subnet.

NAT Gateway gives a subnet a fixed set of outbound public IPs with no inbound exposure:

| | Standard | StandardV2 |
| --- | --- | --- |
| Zones | Zonal or "no zone" | Zone-redundant across all zones in the region |
| Public IPs | Up to 16 IPv4 | Up to 16 IPv4 and 16 IPv6 |
| Throughput | 50 Gbps per gateway | 100 Gbps per gateway, 1 Gbps per connection |
| Public IP SKU | Standard | StandardV2 |
| Flow logs | No | Yes |
| Upgrade | Not in place; create a StandardV2 gateway and swap | n/a |

Both SKUs are the same price, attach to up to 800 subnets, and cannot span VNets. One subnet can have only one NAT gateway. TCP idle timeout defaults to 4 minutes and can be raised to 120; UDP is fixed at 4 minutes. StandardV2 is not available in a few regions (Canada East, India South Central, Sweden South, West India at the time of writing), and East Asia and Southeast Asia are not on that list.

### Private endpoints, service endpoints and private DNS

| | Private endpoint (Private Link) | Service endpoint |
| --- | --- | --- |
| How it works | A NIC with a private IP from your subnet, mapped to one resource | Subnet traffic to the service uses the Azure backbone and your private source IP |
| Destination IP | Private IP in your VNet | Service public IP |
| Reachable from on-premises and peered VNets | Yes | No |
| DNS changes | Yes, private DNS zone such as `privatelink.blob.core.windows.net` | No |
| Data exfiltration control | Scoped to a single resource | Scoped to the service, unless you add service endpoint policies |
| Cost | Billed per hour plus data processed | No extra charge |

Microsoft recommends private endpoints. When you create one:

1. Create the private DNS zone for that service (for Blob storage, `privatelink.blob.core.windows.net`).
2. Link the zone to every VNet that resolves the name (in hub and spoke, usually the hub where the DNS resolver lives).
3. Attach the zone to the private endpoint with a DNS zone group so the A record is managed for you.
4. Disable public network access on the target resource.

For name resolution between on-premises and Azure, use Azure DNS Private Resolver. Its inbound and outbound endpoints each need a dedicated subnet delegated to `Microsoft.Network/dnsResolvers`, between `/28` and `/24`.

### Peering in one paragraph

VNet peering connects two VNets over the Microsoft backbone, in the same region or across regions, across subscriptions and even across Entra tenants. Peering is not transitive, address spaces cannot overlap, and you create a link on each side. There is no charge for the peering itself; data transfer across it is billed. The hub and spoke design built on peering is covered in [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network).

## Step-by-step setup with Terraform

This example creates a VNet in East Asia with an app subnet (private, NAT Gateway, NSG), a private endpoint subnet, and a Blob storage private endpoint with its private DNS zone. It is illustrative: review names, sizes and rules before you use it, and run `terraform plan` before any apply.

### 1. Provider

azurerm v5 no longer registers resource providers by default, so list the ones you need.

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
    "Microsoft.Network",
    "Microsoft.Storage",
  ]

  features {}
}

variable "subscription_id" {
  type = string
}

variable "location" {
  type    = string
  default = "eastasia" # East Asia (Hong Kong); use "southeastasia" for Singapore
}
```

### 2. VNet and subnets

`default_outbound_access_enabled` defaults to `true` in the azurerm provider, so set it to `false` explicitly to get private subnets.

```hcl title="network.tf (illustrative)"
resource "azurerm_resource_group" "net" {
  name     = "rg-network-eas"
  location = var.location
}

resource "azurerm_virtual_network" "app" {
  name                = "vnet-app-eas"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  address_space       = ["10.10.0.0/16"]
}

resource "azurerm_subnet" "app" {
  name                            = "snet-app"
  resource_group_name             = azurerm_resource_group.net.name
  virtual_network_name            = azurerm_virtual_network.app.name
  address_prefixes                = ["10.10.1.0/24"]
  default_outbound_access_enabled = false
}

resource "azurerm_subnet" "pe" {
  name                              = "snet-pe"
  resource_group_name               = azurerm_resource_group.net.name
  virtual_network_name              = azurerm_virtual_network.app.name
  address_prefixes                  = ["10.10.3.0/24"]
  default_outbound_access_enabled   = false
  private_endpoint_network_policies = "Enabled" # let NSGs and UDRs apply to private endpoints
}
```

### 3. NSG

```hcl title="nsg.tf (illustrative)"
resource "azurerm_network_security_group" "app" {
  name                = "nsg-snet-app"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

# Allow HTTPS only from the load balancer subnet; everything else from the VNet is denied below
resource "azurerm_network_security_rule" "app_https_from_lb" {
  name                        = "Allow-Https-From-Lb"
  priority                    = 100
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_range      = "443"
  source_address_prefix       = "10.10.0.0/24"
  destination_address_prefix  = "10.10.1.0/24"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_network_security_rule" "app_ssh_from_bastion" {
  name                        = "Allow-Ssh-From-Bastion"
  priority                    = 110
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_range      = "22"
  source_address_prefix       = "10.10.255.0/26"
  destination_address_prefix  = "10.10.1.0/24"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_network_security_rule" "app_deny_vnet" {
  name                        = "Deny-VNet-Inbound"
  priority                    = 4000
  direction                   = "Inbound"
  access                      = "Deny"
  protocol                    = "*"
  source_port_range           = "*"
  destination_port_range      = "*"
  source_address_prefix       = "VirtualNetwork"
  destination_address_prefix  = "*"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_subnet_network_security_group_association" "app" {
  subnet_id                 = azurerm_subnet.app.id
  network_security_group_id = azurerm_network_security_group.app.id
}
```

### 4. NAT Gateway

StandardV2 is zone-redundant, so `zones` must be omitted, and it needs a StandardV2 public IP.

```hcl title="nat.tf (illustrative)"
resource "azurerm_public_ip" "nat" {
  name                = "pip-nat-app-eas"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  allocation_method   = "Static"
  sku                 = "StandardV2"
}

resource "azurerm_nat_gateway" "app" {
  name                    = "ng-app-eas"
  location                = azurerm_resource_group.net.location
  resource_group_name     = azurerm_resource_group.net.name
  sku_name                = "StandardV2"
  idle_timeout_in_minutes = 4
}

resource "azurerm_nat_gateway_public_ip_association" "app" {
  nat_gateway_id       = azurerm_nat_gateway.app.id
  public_ip_address_id = azurerm_public_ip.nat.id
}

resource "azurerm_subnet_nat_gateway_association" "app" {
  subnet_id      = azurerm_subnet.app.id
  nat_gateway_id = azurerm_nat_gateway.app.id
}
```

### 5. Private endpoint for Blob storage

```hcl title="private-endpoint.tf (illustrative)"
resource "azurerm_storage_account" "data" {
  name                          = "stappdataeas001" # must be globally unique
  resource_group_name           = azurerm_resource_group.net.name
  location                      = azurerm_resource_group.net.location
  account_tier                  = "Standard"
  account_replication_type      = "ZRS"
  public_network_access_enabled = false
}

resource "azurerm_private_dns_zone" "blob" {
  name                = "privatelink.blob.core.windows.net"
  resource_group_name = azurerm_resource_group.net.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "blob_app" {
  name                = "link-vnet-app-eas"
  private_dns_zone_id = azurerm_private_dns_zone.blob.id
  virtual_network_id  = azurerm_virtual_network.app.id
}

resource "azurerm_private_endpoint" "blob" {
  name                = "pe-stappdataeas001-blob"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  subnet_id           = azurerm_subnet.pe.id

  private_service_connection {
    name                           = "psc-stappdataeas001-blob"
    private_connection_resource_id = azurerm_storage_account.data.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "default"
    private_dns_zone_ids = [azurerm_private_dns_zone.blob.id]
  }
}
```

### 6. VNet flow logs (optional but recommended)

Network Watcher is created automatically per region, by default as `NetworkWatcher_<region>` in `NetworkWatcherRG`. The flow log storage account must be in the same region as the VNet.

```hcl title="flow-logs.tf (illustrative)"
data "azurerm_network_watcher" "eas" {
  name                = "NetworkWatcher_eastasia"
  resource_group_name = "NetworkWatcherRG"
}

resource "azurerm_storage_account" "flowlogs" {
  name                     = "stflowlogseas001"
  resource_group_name      = azurerm_resource_group.net.name
  location                 = azurerm_resource_group.net.location
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

resource "azurerm_network_watcher_flow_log" "vnet_app" {
  name                 = "fl-vnet-app-eas"
  network_watcher_name = data.azurerm_network_watcher.eas.name
  resource_group_name  = data.azurerm_network_watcher.eas.resource_group_name
  target_resource_id   = azurerm_virtual_network.app.id
  storage_account_id   = azurerm_storage_account.flowlogs.id
  enabled              = true

  retention_policy {
    enabled = true
    days    = 30
  }
}
```

### Azure CLI equivalents

Useful for quick checks and for fixing an existing subnet:

```bash
# Make an existing subnet private (VMs must be deallocated for it to take effect)
az network vnet subnet update \
  --resource-group rg-network-eas \
  --vnet-name vnet-app-eas \
  --name snet-app \
  --default-outbound false

# Show the routes actually applied to a NIC
az network nic show-effective-route-table \
  --resource-group rg-app-eas \
  --name nic-vm-app-01 \
  --output table

# Show the NSG rules actually applied to a NIC (subnet + NIC NSGs combined)
az network nic list-effective-nsg \
  --resource-group rg-app-eas \
  --name nic-vm-app-01
```

## Quotas and limits

Per subscription per region, Azure Resource Manager networking. Microsoft has raised most networking defaults to their maximum, so these are hard limits unless noted.

| Resource | Limit |
| --- | --- |
| Virtual networks | 1,000 |
| Subnets per VNet | 3,000 |
| Peerings per VNet | 650 |
| Private IP addresses per VNet | 65,536 |
| DNS servers per VNet | 20 |
| NSGs | 5,000 |
| Rules per NSG | 2,000 |
| Application security groups | 3,000 |
| Route tables | 600 |
| Routes per route table | 1,000 |
| Routes with a service tag per route table | 25 |
| Public IPs per NAT gateway | 16 IPv4 (StandardV2: plus 16 IPv6) |
| Subnets per NAT gateway | 800 |
| NAT gateways | 100 for pay-as-you-go, 1,000 for EA and CSP, 15 for free trial (Standard and StandardV2 share the quota) |
| Private DNS zones per subscription | 1,000 |
| VNet links per private DNS zone | 1,000 (100 with autoregistration) |
| DNS Private Resolvers per VNet | 1 |
| Standard public IPv4 addresses | Varies by offer (for example 20 for pay-as-you-go, 1,000 for EA); raise through support |

## Cost notes

- The VNet, subnets, NSGs, route tables and ASGs are free.
- Peering is billed per GB of data in and out; global (cross-region) peering costs more than in-region.
- NAT Gateway is billed per hour plus per GB processed, and each public IP is billed separately.
- Private endpoints are billed per hour plus per GB processed. One endpoint per resource per sub-resource adds up quickly in big estates.
- VNet flow logs are billed per GB collected (the first 5 GB per month per subscription is free), plus storage and optional traffic analytics.
- See [Virtual Network pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network/) and [NAT Gateway pricing](https://azure.microsoft.com/en-us/pricing/details/azure-nat-gateway/) for current rates in your region.

## Security best practices

- Make every new subnet private and add egress deliberately through NAT Gateway or a firewall.
- Attach an NSG to every subnet that supports one, and keep inbound rules narrow (source subnet or ASG, single port).
- Do not expose SSH or RDP to the internet. Use [Azure Bastion](/docs/cloud/azure/networking/azure-bastion) or Defender for Cloud just-in-time access.
- Prefer private endpoints over service endpoints, and disable public network access on the target resource.
- Remember that `VirtualNetwork` in an NSG includes peered VNets and on-premises ranges.
- Use Azure Policy to deny subnets without NSGs and public IPs on NICs where they are not needed.
- Enable VNet flow logs on production VNets.

## Monitoring and troubleshooting

- **VNet flow logs** record allowed and denied flows at 1-minute intervals to a storage account, and can feed Traffic Analytics in Log Analytics.
- **NSG flow logs are retiring on September 30, 2027.** New NSG flow logs cannot be created since mid-2025; migrate existing ones to VNet flow logs. After retirement, NSG flow log resources are deleted, but records already in storage stay.
- **Network Watcher** tools: IP flow verify (which NSG rule allows or denies a packet), next hop, effective routes and effective security rules, connection troubleshoot and packet capture.
- Azure's default gateway does not answer ping; test VM-to-VM instead.
- Service endpoints carry TCP only, so `ping` and `tracert` do not show the real path to the service.

## Common pitfalls

| Pitfall | What happens | Fix |
| --- | --- | --- |
| Overlapping address spaces | Peering or VPN cannot be created later | Plan a global IP plan before the first VNet |
| Subnet too small | Cannot resize while resources are deployed | Size for growth; AKS and private endpoints use many IPs |
| Relying on default outbound access | New VNets have no internet egress; old ones lose it when Microsoft retires it | Add NAT Gateway or a firewall route explicitly |
| Terraform subnet left at default | azurerm sets `default_outbound_access_enabled = true` | Set it to `false` |
| Private endpoint without DNS | Clients still resolve the public IP and fail (public access disabled) | Private DNS zone, VNet link and DNS zone group |
| Private DNS zone linked only to one spoke | Other VNets and on-premises cannot resolve | Link to the hub and use DNS Private Resolver |
| `0.0.0.0/0` UDR to a firewall | NAT Gateway is bypassed; the firewall must SNAT | Decide which device owns egress |
| Expecting transitive peering | Spoke-to-spoke traffic fails | Route through a hub firewall or use Virtual WAN |
| Outbound SMTP on port 25 | Blocked on pay-as-you-go and most non-EA subscriptions | Use an SMTP relay service |

## Production checklist

- [ ] Global IP plan with non-overlapping ranges per region and environment.
- [ ] Subnets sized for growth, including special subnets (`AzureBastionSubnet`, `GatewaySubnet`, resolver subnets).
- [ ] All subnets private; explicit egress through NAT Gateway or firewall.
- [ ] NSG on every subnet; no inbound SSH or RDP from the internet.
- [ ] Private endpoints for data services, public access disabled, private DNS zones linked centrally.
- [ ] DNS Private Resolver or equivalent for hybrid name resolution.
- [ ] VNet flow logs enabled and NSG flow logs migrated.
- [ ] Azure Policy guardrails for NSGs, public IPs and private DNS.
- [ ] Network resources in Terraform, with plan reviewed in CI.

## Coming from AWS

| AWS concept | Azure equivalent | Difference worth knowing |
| --- | --- | --- |
| VPC | Virtual Network | Both regional. Azure subnets are not tied to one zone; they span all zones. |
| Subnet (per AZ) | Subnet (zone-spanning) | No public/private subnet type; "public" comes from routes and IPs. |
| Security group | NSG (plus ASG) | NSGs have allow and deny rules with priorities, and attach to subnets or NICs. |
| Network ACL | NSG on the subnet | NSGs are stateful; there is no stateless equivalent. |
| Route table | Route table (UDR) | Azure has implicit system routes; you add UDRs to override them. |
| Internet gateway | System route to Internet plus a public IP or NAT | There is no gateway resource to attach. |
| NAT gateway | NAT Gateway | Azure's is attached to subnets, not placed in a public subnet. |
| VPC endpoint (interface) | Private endpoint | Azure needs private DNS zones that you manage. |
| VPC endpoint (gateway) | Service endpoint | Service endpoints exist for many services, not only Storage. |
| Route 53 Resolver endpoints | DNS Private Resolver | Inbound and outbound endpoints need delegated subnets. |
| VPC Flow Logs | VNet flow logs | Written to a storage account; Traffic Analytics for queries. |

## References

- [What is Azure Virtual Network?](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-overview)
- [Azure Virtual Network FAQ](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-faq)
- [Network security groups overview](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
- [Virtual network traffic routing](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-udr-overview)
- [Default outbound access in Azure](https://learn.microsoft.com/en-us/azure/virtual-network/ip-services/default-outbound-access)
- [What is Azure NAT Gateway?](https://learn.microsoft.com/en-us/azure/nat-gateway/nat-overview)
- [Virtual network service endpoints](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-service-endpoints-overview)
- [Azure private endpoint DNS integration](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-dns)
- [What is Azure DNS Private Resolver?](https://learn.microsoft.com/en-us/azure/dns/dns-private-resolver-overview)
- [Subnet delegation overview](https://learn.microsoft.com/en-us/azure/virtual-network/subnet-delegation-overview)
- [Virtual network peering](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-peering-overview)
- [Virtual network flow logs](https://learn.microsoft.com/en-us/azure/network-watcher/vnet-flow-logs-overview)
- [NSG flow logs overview and retirement](https://learn.microsoft.com/en-us/azure/network-watcher/nsg-flow-logs-overview)
- [Azure subscription and service limits: networking](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Virtual Network pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network/)
- [Azure NAT Gateway pricing](https://azure.microsoft.com/en-us/pricing/details/azure-nat-gateway/)
- [Terraform azurerm_subnet](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/subnet)
- [Terraform azurerm 5.0 upgrade guide](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/guides/5.0-upgrade-guide)
