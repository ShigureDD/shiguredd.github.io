---
sidebar_position: 2
description: Build a production site-to-site VPN on Azure VPN Gateway with zone-redundant AZ SKUs, active-active tunnels, BGP, a custom IPsec policy, monitoring and Terraform.
author: ShigureDD
tags:
  - Azure
  - Networking
  - VPN Gateway
  - Hybrid
keywords:
  - Azure VPN Gateway
  - site-to-site VPN
  - VpnGw2AZ
  - GatewaySubnet
  - local network gateway
  - active-active
  - BGP
  - APIPA
  - IPsec IKE policy
  - Terraform azurerm
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# VPN Gateway: site-to-site

This is the setup I use to connect an office or data centre to an Azure hub VNet: a route-based,
zone-redundant **VPN Gateway** (`VpnGw2AZ` or larger) in active-active mode, BGP for routing, a
custom IPsec/IKE policy that matches the on-premises device exactly, and alerts on tunnel and BGP
state. Examples use **East Asia (Hong Kong)** as the hub region.

:::note[Checked against the official docs]

SKUs, limits, defaults and retirement dates on this page were checked against Microsoft Learn on
2026/12/19. VPN Gateway changed a lot in 2025 and 2026 (AZ SKU consolidation, Basic public IP
retirement, Gen2 upgrades), so confirm against the linked pages before you design around a number.

:::

## When to use it (and when not to)

Use a VPN Gateway site-to-site (S2S) connection when:

- You need encrypted connectivity from on-premises or another cloud to Azure **over the internet**,
  quickly and cheaply.
- Your aggregate bandwidth fits a VPN SKU (roughly 650 Mbps to 10 Gbps aggregate, see the SKU table).
- You want a **backup path** for ExpressRoute (both gateways can coexist in one VNet).
- You run a classic self-managed hub and spoke network and the hub needs on-premises connectivity.

Look elsewhere when:

- You need predictable latency, an SLA on the circuit itself or more than about 10 Gbps: use
  **ExpressRoute** (optionally with VPN as backup).
- You have many branches (more than 100 S2S tunnels) or want branch-to-branch transit managed for you:
  use **Azure Virtual WAN** (see [Hub and spoke](/docs/cloud/azure/networking/hub-spoke-network)).
- Individual users need access from laptops: that is **point-to-site (P2S)**, covered briefly below.
- Admins only need RDP/SSH to VMs: use [Azure Bastion](/docs/cloud/azure/networking/azure-bastion)
  instead of building a VPN for it.

## Architecture

```mermaid
flowchart LR
    subgraph OnPrem["On-premises (Hong Kong office)"]
        LAN["LAN 10.200.0.0/16"]
        DEV["VPN device 203.0.113.10 (ASN 65050)"]
    end
    subgraph Hub["Azure East Asia: hub VNet 10.0.0.0/16"]
        subgraph GWS["GatewaySubnet 10.0.1.0/26"]
            GW0["VPN Gateway instance 0"]
            GW1["VPN Gateway instance 1"]
        end
        APP["Workload subnets"]
    end
    LAN --- DEV
    DEV ==>|"IPsec tunnel 1 + BGP"| GW0
    DEV ==>|"IPsec tunnel 2 + BGP"| GW1
    GW0 --> APP
    GW1 --> APP
```

Each gateway instance has its own public IP. The on-premises device builds one tunnel to each, and
BGP decides which paths are used. If one instance is patched or fails, traffic moves to the other.

## Key concepts

### Route-based vs policy-based

| | Route-based | Policy-based |
| --- | --- | --- |
| IKE version | IKEv2 (and IKEv1) | IKEv1 only |
| SKUs | All except Basic for most features | **Basic only** |
| BGP, active-active, P2S IKEv2/OpenVPN, ExpressRoute coexistence | Yes | No |
| Created with | Portal, CLI, PowerShell, IaC | CLI or PowerShell only (since 2023/10/01) |
| Conversion | Can't convert from policy-based; delete and recreate | |

Always pick **route-based**. If the on-premises device only does policy-based (traffic selector) VPN,
keep the gateway route-based and enable **`PolicyBasedTrafficSelectors`** on the connection
(`use_policy_based_traffic_selectors` in Terraform) instead of creating a policy-based gateway.

### Gateway SKUs in December 2026

New gateways use the **AZ SKUs**. Since 2025/11/01 you can't create the non-AZ `VpnGw1` to `VpnGw5`
SKUs. Existing non-AZ gateways are being migrated (migration window September 2025 to September 2026)
and the old SKUs are scheduled for deprecation after September 2026; after the rollout reaches a
gateway, configuration changes are blocked until it is migrated. Same-family migration with a
Standard public IP has no downtime, and Microsoft reduced AZ SKU prices as part of the change.
The **Basic** VPN SKU is not being retired, but it is not meant for production.

| SKU | S2S tunnels (max) | Aggregate throughput benchmark | P2S IKEv2/OpenVPN connections | BGP | Zone redundant |
| --- | --- | --- | --- | --- | --- |
| Basic | 10 | 100 Mbps | Not supported (SSTP only, 128) | No | No |
| VpnGw1AZ | 30 | 650 Mbps | 250 | Yes | Yes |
| VpnGw2AZ | 30 | 1 Gbps (Gen1), 1.25 Gbps (Gen2) | 500 | Yes | Yes |
| VpnGw3AZ | 30 | 1.25 Gbps (Gen1), 2.5 Gbps (Gen2) | 1,000 | Yes | Yes |
| VpnGw4AZ | 100 | 5 Gbps | 5,000 | Yes | Yes |
| VpnGw5AZ | 100 | 10 Gbps | 10,000 | Yes | Yes |

Notes from the SKU page:

- Throughput figures are aggregate benchmarks, not guarantees. A single tunnel tops out well below
  the aggregate (Microsoft lists about 2.3 Gbps per tunnel with `GCMAES256` on the largest SKUs), so
  spread traffic across tunnels if you need more.
- More than 100 S2S tunnels means Virtual WAN, not a bigger VPN Gateway.
- New gateways need **Standard SKU public IPs**. Basic SKU public IPs are retired; gateways that still
  use one must migrate.
- Gen1 gateways with Standard public IPs are scheduled to be upgraded to Gen2 automatically (Microsoft
  says around the end of March 2027). Choose `Generation2` for new gateways.
- Legacy `Standard` and `HighPerformance` SKUs were deprecated on 2026/06/30.

### GatewaySubnet

- The subnet must be named exactly **`GatewaySubnet`**.
- Size **/27 or larger** for every SKU except Basic (which allows /29). I use **/26**: it leaves room
  for ExpressRoute coexistence and future gateway features, and you can't resize it while the gateway
  is deployed without pain.
- Deploy nothing else in it. **NSGs on the GatewaySubnet and a UDR for 0.0.0.0/0 are not supported.**
- Keep **BGP route propagation enabled** on any route table attached to the GatewaySubnet.

### Local network gateway and connection

- The **local network gateway (LNG)** represents the on-premises side: the device public IP (or FQDN),
  the on-premises prefixes (for static routing) and, with BGP, the device ASN and BGP peer IP.
- The **connection** ties the VPN Gateway to the LNG with a shared key, the IKE version (IKEv2 is the
  default; you can't change it after creation) and optionally a **custom IPsec/IKE policy**.
- Defaults if you don't set a policy: IKE Main Mode SA lifetime is fixed at 28,800 seconds, Quick
  Mode SA lifetime defaults to 27,000 seconds and 102,400,000 KB, and DPD timeout is 45 seconds
  (configurable from 9 to 3,600). With a custom policy, **both sides must match exactly**; Azure
  doesn't negotiate down to a "close enough" proposal.

### Active-active and zone redundancy

- Gateways are **active-standby by default**. In active-active mode each instance gets its own public
  IP and every connection has two tunnels. The on-premises device must accept and use both.
- Active-active doesn't change the gateway price (you pay for the extra Standard public IP).
- Active-active with P2S needs a **third public IP**.
- Azure doesn't guarantee symmetric routing across the two tunnels, so stateful on-premises firewalls
  must tolerate asymmetric flows or you must steer them with BGP attributes.
- All AZ SKUs are **zone redundant** in regions with availability zones when you use zone-redundant
  Standard public IPs (`zones = ["1", "2", "3"]`). East Asia and Southeast Asia both list three
  availability zones on the Azure regions list.

### BGP and APIPA

- BGP needs a route-based, non-Basic gateway. The default Azure ASN is **65515**. Your on-premises ASN
  must differ from it, and these ASNs are reserved: public 8074, 8075, 12076; private 65515, 65517,
  65518, 65519, 65520. 32-bit ASNs are supported.
- The on-premises BGP peer IP must not be the device public IP or inside the VNet address space. A
  loopback address works. Don't add the peer /32 to the LNG address space: Azure adds a host route
  over the tunnel itself.
- If the device peers from an **APIPA** address (169.254.x.x, common on cloud firewalls and some
  appliances), configure custom Azure APIPA BGP addresses in **169.254.21.0 to 169.254.22.255**, unique
  per gateway instance. With APIPA, **the Azure gateway does not initiate BGP; the device must**.
- NAT rules are not supported with APIPA BGP addresses.
- VPN Gateway doesn't advertise a default route to BGP peers. If you need forced tunnelling, that is a
  separate configuration.

### Coexistence with ExpressRoute

A VNet can hold one VPN gateway and one ExpressRoute gateway. Coexistence needs a route-based,
non-Basic VPN gateway and a GatewaySubnet of /27 or larger. For transit routing between the
ExpressRoute and VPN paths, keep the VPN gateway on ASN **65515**. The usual pattern is ExpressRoute as
primary and S2S VPN as an encrypted backup path over the internet.

### Point-to-site in one paragraph

P2S runs on the same gateway (OpenVPN, IKEv2 or SSTP; Microsoft Entra ID, certificate or RADIUS
authentication) and the connection limits are in the SKU table. I keep user VPN on its own address
pool and treat it as a separate design decision; for admin access to VMs, Azure Bastion is usually
simpler and easier to audit.

## Step by step with Terraform

The code below is **illustrative**: it shows current `azurerm` v5 syntax (`~> 5.16`, checked against
the provider docs in December 2026, where `enable_bgp` became `bgp_enabled`). Review and plan it in your
own pipeline; don't apply it blindly.

### 1. Provider and inputs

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
  # subscription_id comes from ARM_SUBSCRIPTION_ID in CI
}

variable "vpn_shared_key" {
  type      = string
  sensitive = true
}

resource "azurerm_resource_group" "net" {
  name     = "rg-net-hub-eastasia"
  location = "eastasia"
}
```

### 2. Hub VNet and GatewaySubnet

```hcl
resource "azurerm_virtual_network" "hub" {
  name                = "vnet-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  address_space       = ["10.0.0.0/16"]
}

resource "azurerm_subnet" "gateway" {
  name                 = "GatewaySubnet" # exact name required
  resource_group_name  = azurerm_resource_group.net.name
  virtual_network_name = azurerm_virtual_network.hub.name
  address_prefixes     = ["10.0.1.0/26"] # /27 minimum, /26 leaves headroom
}
```

### 3. Zone-redundant public IPs (one per instance)

```hcl
resource "azurerm_public_ip" "vpn" {
  for_each            = toset(["pip-vgw-hub-1", "pip-vgw-hub-2"])
  name                = each.key
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  sku                 = "Standard"
  allocation_method   = "Static"
  zones               = ["1", "2", "3"]
}
```

### 4. VPN Gateway (route-based, AZ SKU, active-active, BGP)

```hcl
resource "azurerm_virtual_network_gateway" "hub" {
  name                = "vgw-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name

  type          = "Vpn"
  vpn_type      = "RouteBased"
  sku           = "VpnGw2AZ"
  generation    = "Generation2"
  active_active = true
  bgp_enabled   = true

  bgp_settings {
    asn = 65515 # Azure default; keep it if you plan ExpressRoute coexistence
  }

  ip_configuration {
    name                          = "ipconfig1"
    public_ip_address_id          = azurerm_public_ip.vpn["pip-vgw-hub-1"].id
    private_ip_address_allocation = "Dynamic"
    subnet_id                     = azurerm_subnet.gateway.id
  }

  ip_configuration {
    name                          = "ipconfig2"
    public_ip_address_id          = azurerm_public_ip.vpn["pip-vgw-hub-2"].id
    private_ip_address_allocation = "Dynamic"
    subnet_id                     = azurerm_subnet.gateway.id
  }
}
```

Expect gateway creation to take 45 minutes or more. If the device needs APIPA BGP, add custom
addresses per instance inside `bgp_settings`:

```hcl
  bgp_settings {
    asn = 65515
    peering_addresses {
      ip_configuration_name = "ipconfig1"
      apipa_addresses       = ["169.254.21.1"]
    }
    peering_addresses {
      ip_configuration_name = "ipconfig2"
      apipa_addresses       = ["169.254.22.1"]
    }
  }
```

### 5. Local network gateway

```hcl
resource "azurerm_local_network_gateway" "hk_office" {
  name                = "lng-hk-office"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  gateway_address     = "203.0.113.10" # device public IP (documentation range)

  # With BGP the on-premises prefixes are learned dynamically.
  # For static routing, list them here instead, e.g. ["10.200.0.0/16"].

  bgp_settings {
    asn                 = 65050
    bgp_peering_address = "10.200.255.1" # loopback on the device, not its public IP
  }
}
```

### 6. Connection with a custom IPsec/IKE policy

```hcl
resource "azurerm_virtual_network_gateway_connection" "hk_office" {
  name                = "cn-hk-office"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name

  type                       = "IPsec"
  virtual_network_gateway_id = azurerm_virtual_network_gateway.hub.id
  local_network_gateway_id   = azurerm_local_network_gateway.hk_office.id
  shared_key                 = var.vpn_shared_key
  connection_protocol        = "IKEv2"
  bgp_enabled                = true
  dpd_timeout_seconds        = 45

  ipsec_policy {
    dh_group         = "DHGroup14"
    ike_encryption   = "AES256"
    ike_integrity    = "SHA256"
    ipsec_encryption = "GCMAES256"
    ipsec_integrity  = "GCMAES256" # must match the GCMAES encryption choice
    pfs_group        = "PFS2048"
    sa_lifetime      = 27000
    sa_datasize      = 102400000
  }
}
```

Then download the device configuration script from the portal (or build it from the
[validated devices list](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-devices)),
configure **two tunnels** (one per gateway public IP) and **two BGP neighbours** (the gateway's BGP
peer IPs, shown in `bgp_settings` outputs or the portal), and clamp TCP MSS on the tunnel interfaces.

### 7. Verify

```bash
# Read-only checks
az network vpn-connection show -g rg-net-hub-eastasia -n cn-hk-office --query connectionStatus
az network vnet-gateway list-bgp-peer-status -g rg-net-hub-eastasia -n vgw-hub-eastasia -o table
az network vnet-gateway list-learned-routes -g rg-net-hub-eastasia -n vgw-hub-eastasia -o table
az network vnet-gateway list-advertised-routes -g rg-net-hub-eastasia -n vgw-hub-eastasia \
  --peer 10.200.255.1 -o table
```

## Quotas and limits

| Item | Value | Notes |
| --- | --- | --- |
| VPN gateways per VNet | 1 | Plus one ExpressRoute gateway for coexistence |
| S2S tunnels per gateway | 30 (VpnGw1AZ to VpnGw3AZ), 100 (VpnGw4AZ, VpnGw5AZ), 10 (Basic) | Beyond 100, use Virtual WAN |
| Aggregate throughput | 650 Mbps to 10 Gbps by SKU | Benchmarks, not guarantees |
| Single tunnel throughput | About 2.3 Gbps observed (GCMAES256, largest SKUs) | Per Microsoft's SKU page |
| GatewaySubnet size | /27 or larger (/29 for Basic only) | Name must be `GatewaySubnet` |
| Custom APIPA BGP range | 169.254.21.0 to 169.254.22.255 | Unique per instance |
| DPD timeout | 45 s default, 9 to 3,600 s | Per connection |
| IKE Main Mode SA lifetime | 28,800 s | Fixed |
| IPsec Quick Mode SA lifetime | 27,000 s default (minimum 300 s), 102,400,000 KB | Custom policy can change it |
| Recommended TCP MSS clamp | 1,360 bytes (IPv4), 1,340 bytes (IPv6) | 1,250 when the path also crosses an ExpressRoute gateway |

## Cost notes

- You pay an **hourly charge per gateway SKU** for as long as the gateway is provisioned, whether or
  not traffic flows, plus **egress data transfer**. See the
  [VPN Gateway pricing page](https://azure.microsoft.com/en-us/pricing/details/vpn-gateway/).
- The pricing page includes the first 10 S2S tunnels (and the first 128 P2S connections) in the gateway
  price; additional tunnels and connections are billed per hour.
- Active-active costs the same gateway price as active-standby; you pay for the second (and for P2S
  the third) Standard public IP.
- AZ SKU prices were reduced as part of the SKU consolidation, so there is little reason to stay on
  a non-AZ SKU.
- A gateway is not something you spin up per test: creation takes 45 minutes or more and it bills by
  the hour. Share one hub gateway across spokes with gateway transit instead of one gateway per VNet.

## Security best practices

- Use **IKEv2** with a custom policy: AES256 or GCMAES256, SHA256 or better, DH group 14 or higher,
  PFS on. Avoid DES, 3DES, MD5, SHA1 and DH groups 1 and 2 unless a legacy device forces them.
- Generate **long random shared keys** per connection, keep them in Key Vault or your pipeline secret
  store, and rotate them on a schedule (both sides at once).
- Restrict what on-premises can reach: the gateway extends routing, not trust. Filter with NSGs on
  workload subnets, or send traffic through Azure Firewall in the hub (UDRs on the GatewaySubnet to the
  firewall, since NSGs on the GatewaySubnet are not supported).
- Advertise only the prefixes you mean to share, and use BGP filters on the device so a mistake on
  either side doesn't blackhole or hijack routes.
- Lock down who can change gateways and connections with Azure RBAC, and alert on writes through the
  Activity Log.

## Monitoring and troubleshooting

### Metrics and alerts

Useful platform metrics (names as in the VPN Gateway monitoring reference):

| Metric | Alert on |
| --- | --- |
| `TunnelAverageBandwidth`, `AverageBandwidth` | Sustained use near the SKU benchmark |
| `TunnelEgressBytes`, `TunnelIngressBytes` | Drops to zero during business hours |
| `TunnelEgressPacketDropCount`, `TunnelIngressPacketDropCount` | Any sustained non-zero value |
| `TunnelEgressPacketDropTSMismatch`, `TunnelIngressPacketDropTSMismatch` | Non-zero: traffic selector mismatch |
| `BgpPeerStatus` | Value 0 (peer down) for any peer |
| `BgpRoutesAdvertised`, `BgpRoutesLearned` | Sudden changes in route count |
| `MmsaCount`, `QmsaCount` | Unexpected zero: IKE or IPsec SAs not up |

### Diagnostic logs

Send the gateway's diagnostic settings to a Log Analytics workspace. Categories:
`GatewayDiagnosticLog`, `TunnelDiagnosticLog`, `RouteDiagnosticLog`, `IKEDiagnosticLog` and
`P2SDiagnosticLog`. Tunnel flaps show up as `TunnelConnected` and `TunnelDisconnected` events with
the instance (`GatewayTenantWorker_IN_0` or `_IN_1`):

```kusto
AzureDiagnostics
| where Category == "TunnelDiagnosticLog"
| project TimeGenerated, OperationName, remoteIP_s, instance_s, Resource, ResourceGroup
| sort by TimeGenerated asc
```

### Packet capture

VPN Gateway supports packet capture at **gateway** or **connection** level with a 5-tuple filter and
TCP flags (one filter at a time). Run it for at least 600 seconds around a reconnect, then stop it
with a SAS URL to a storage container and open the file in Wireshark.

```bash
az network vpn-connection packet-capture start -g rg-net-hub-eastasia -n cn-hk-office
az network vpn-connection packet-capture stop -g rg-net-hub-eastasia -n cn-hk-office \
  --sas-url "https://<storage-account>.blob.core.windows.net/<container>?<sas-token>"
```

The gateway also answers a health probe at `https://<gateway-public-ip>:8081/healthprobe` (port 8083
for the second active-active IP); Basic gateways don't respond. Gateways don't reply to ICMP on their
local address, so don't use ping to the gateway as a health check.

### Troubleshooting table

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| Tunnel never comes up | Shared key or peer IP mismatch | Key on both sides, LNG `gateway_address`, device peer set to both gateway IPs |
| Phase 1 fails | IKE version or proposal mismatch | IKEv2 on both sides; DH group, encryption and integrity identical; `IKEDiagnosticLog` |
| Phase 2 fails or rekey drops traffic | PFS or traffic selector mismatch | PFS group matches; `PolicyBasedTrafficSelectors` for policy-based devices; TS mismatch metrics |
| Tunnel up, no traffic | Routing | Effective routes on the VM NIC, BGP learned and advertised routes, on-premises return route |
| Only one tunnel carries traffic | Device ignores the second instance | Both tunnels and both BGP sessions configured on the device |
| BGP never establishes with APIPA | Device waits for Azure to initiate | Make the device initiate BGP; addresses inside 169.254.21.0 to 169.254.22.255 |
| Large transfers stall, small ones work | MTU/MSS | Clamp TCP MSS to 1,360 bytes (IPv4) on the device |
| Random drops through a firewall | Asymmetric routing across tunnels | Firewall state sync or BGP AS path prepending to prefer one path |
| Changes rejected on an old gateway | Non-AZ SKU after migration rollout | Migrate to the AZ SKU |
| Everything looks right but stuck | Gateway state | Reset the gateway (each instance in turn) as a last resort; it drops tunnels briefly |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| GatewaySubnet sized /28 or /29 | Blocks non-Basic SKUs and coexistence | /27 minimum, /26 preferred |
| NSG or 0.0.0.0/0 UDR on GatewaySubnet | Unsupported, breaks the gateway | Filter at workload subnets or the firewall |
| On-premises public IP inside LNG prefixes | Tunnel traffic loops into the tunnel | Keep device public IP out of `address_space` |
| Overlapping address space with on-premises | Routes conflict, traffic blackholes | Plan non-overlapping ranges up front; NAT rules only as a last resort |
| Same ASN on both sides or a reserved ASN | BGP never comes up | Unique private ASN on-premises, avoid the reserved list |
| Policy-based gateway created for an old device | No BGP, no active-active, can't convert | Route-based gateway with policy-based traffic selectors |
| Custom IPsec policy on one side only | Negotiation fails or falls back unexpectedly | Same policy on gateway connection and device |
| Treating the throughput benchmark as per tunnel | Single flows hit the per-tunnel ceiling | Spread flows, larger SKU, or ExpressRoute |
| Creating gateways per environment for testing | Hourly cost and 45+ minute deploys | One shared hub gateway with gateway transit |

## Production checklist

- [ ] Route-based gateway on an AZ SKU (`VpnGw2AZ` or larger), `Generation2`
- [ ] Zone-redundant Standard public IPs, active-active enabled
- [ ] `GatewaySubnet` /26 (at least /27), nothing else in it, no NSG, no 0.0.0.0/0 UDR
- [ ] Non-overlapping address plan for Azure and on-premises documented
- [ ] BGP with unique ASNs; APIPA only where the device requires it, device initiates BGP
- [ ] IKEv2 with a custom IPsec/IKE policy matched on both sides
- [ ] Shared keys stored in a secret store with a rotation plan
- [ ] TCP MSS clamping configured on the device
- [ ] Both tunnels tested by failing one (or resetting one instance) during a maintenance window
- [ ] Diagnostic logs to Log Analytics, alerts on `BgpPeerStatus`, tunnel bandwidth and packet drops
- [ ] Non-AZ or Basic-IP gateways migrated
- [ ] Gateway, LNG and connection managed in Terraform, shared key out of state where possible

## Coming from AWS

| AWS concept | Azure equivalent | Difference worth knowing |
| --- | --- | --- |
| Virtual private gateway or Transit Gateway VPN attachment | VPN Gateway (virtual network gateway) in `GatewaySubnet` | You choose and pay for a SKU, and it takes 45+ minutes to deploy |
| Customer gateway | Local network gateway | LNG also carries on-premises prefixes for static routing |
| VPN connection with two tunnels | Connection; two tunnels when active-active | Active-standby gives one tunnel by default |
| Tunnel options (IKE, DH groups, DPD) | IPsec/IKE policy and DPD on the connection | Custom policy must match the device exactly |
| Inside tunnel CIDRs (169.254.x.x/30) | Custom APIPA BGP addresses | Azure range is 169.254.21.0 to 169.254.22.255 |
| Direct Connect | ExpressRoute | VPN and ExpressRoute gateways can coexist in one VNet |
| Client VPN | Point-to-site on the same gateway | Same gateway, separate address pool |

## References

- [What is Azure VPN Gateway?](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpngateways)
- [About gateway SKUs](https://learn.microsoft.com/en-us/azure/vpn-gateway/about-gateway-skus)
- [VPN Gateway SKU consolidation and migration](https://learn.microsoft.com/en-us/azure/vpn-gateway/gateway-sku-consolidation)
- [VPN Gateway configuration settings](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-gateway-settings)
- [About active-active VPN gateways](https://learn.microsoft.com/en-us/azure/vpn-gateway/about-active-active-gateways)
- [About zone-redundant virtual network gateways](https://learn.microsoft.com/en-us/azure/vpn-gateway/about-zone-redundant-vnet-gateways)
- [Configure BGP for VPN Gateway](https://learn.microsoft.com/en-us/azure/vpn-gateway/bgp-howto)
- [Configure custom IPsec/IKE connection policies](https://learn.microsoft.com/en-us/azure/vpn-gateway/ipsec-ike-policy-howto)
- [About VPN devices and IPsec/IKE parameters](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-devices)
- [Configure ExpressRoute and S2S coexisting connections](https://learn.microsoft.com/en-us/azure/expressroute/how-to-configure-coexisting-gateway-portal)
- [VPN Gateway monitoring data reference](https://learn.microsoft.com/en-us/azure/vpn-gateway/monitor-vpn-gateway-reference)
- [Troubleshoot VPN Gateway using diagnostic logs](https://learn.microsoft.com/en-us/azure/vpn-gateway/troubleshoot-vpn-with-azure-diagnostics)
- [Configure packet capture for VPN gateways](https://learn.microsoft.com/en-us/azure/vpn-gateway/packet-capture)
- [Troubleshoot: an S2S VPN connection can't connect](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-troubleshoot-site-to-site-cannot-connect)
- [VPN Gateway FAQ](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-vpn-faq)
- [Azure subscription and service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Azure regions list](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [VPN Gateway pricing](https://azure.microsoft.com/en-us/pricing/details/vpn-gateway/)
- [Terraform azurerm_virtual_network_gateway](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/virtual_network_gateway)
- [Terraform azurerm_virtual_network_gateway_connection](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/virtual_network_gateway_connection)
