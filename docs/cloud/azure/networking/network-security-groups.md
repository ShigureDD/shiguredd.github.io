---
sidebar_position: 1.5
description: How Azure network security groups and application security groups filter VNet traffic, with Azure portal steps, Terraform, Azure CLI, verification tools, limits and pitfalls.
author: ShigureDD
tags:
  - Azure
  - Networking
  - NSG
  - Terraform
keywords:
  - Azure network security group
  - NSG
  - application security group
  - ASG
  - service tag
  - effective security rules
  - IP flow verify
  - Azure portal
last_update:
  date: 2026/12/30 GMT+8
  author: ShigureDD
---

# Azure Network Security Groups

A network security group (NSG) is a stateful list of allow and deny rules for traffic to and from resources in an Azure Virtual Network. You attach it to a subnet, a network interface (NIC), or both. An application security group (ASG) is a named group of NICs that NSG rules can target instead of IP addresses.

This page goes deeper than the NSG section of [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network). It covers how rules are evaluated, the default rules, service tags, ASGs, step-by-step setup in the Azure portal, Terraform, the Azure CLI and how to prove which rule allowed or denied a packet.

## When to use it

Use NSGs when:

- You need to allow or deny traffic between subnets, tiers or VMs inside a VNet.
- You want to limit inbound traffic to a subnet to a load balancer, Bastion or one known range.
- You want to restrict outbound traffic to specific Azure services with service tags.

Use something else when:

- You need FQDN filtering, TLS inspection or central logging of all egress. Use Azure Firewall or a network virtual appliance, and keep NSGs for coarse segmentation.
- You need to protect a web app at layer 7. Use Application Gateway WAF or Front Door WAF.
- You need guardrails that application teams cannot override. Use Azure Virtual Network Manager security admin rules.

## Key facts

| Item | Value |
| --- | --- |
| Statefulness | Stateful. Return traffic for an allowed flow needs no rule. |
| Attach to | A subnet, a NIC, or both. |
| Custom rule priority | 100 to 4096. Lower number wins. Processing stops at the first match. |
| Default rule priorities | 65000, 65001, 65500. They cannot be deleted, only overridden. |
| Protocols | TCP, UDP, ICMP, ESP, AH or Any. ESP and AH are not in the portal; use ARM templates. |
| Rule changes | Affect new connections only. Existing connections are not dropped. |
| Cost | NSGs and ASGs are free. Flow logs are billed. |
| NSG flow logs | Retire on September 30, 2027. Use VNet flow logs. |

Checked against the official docs in December 2026.

## How evaluation works

Inbound traffic is checked by the subnet NSG first and then by the NIC NSG. Outbound traffic is checked by the NIC NSG first and then by the subnet NSG. When both NSGs exist, both must allow the traffic. Traffic between VMs in the same subnet follows the same order.

If you use Azure Virtual Network Manager, its security admin rules run before any NSG. An "Allow" admin rule passes the traffic on to the NSGs. "Always allow" and "Deny" admin rules end evaluation.

```mermaid
flowchart LR
    Src(("Source"))
    AVNM["AVNM security admin rules"]
    SubIn["Subnet NSG"]
    NicIn["NIC NSG"]
    VM["VM"]
    Src -->|"inbound"| AVNM --> SubIn --> NicIn --> VM
    VM -->|"outbound"| NicOut["NIC NSG"] --> SubOut["Subnet NSG"] --> AVNM2["AVNM security admin rules"] --> Dst(("Destination"))
```

Other evaluation facts:

- Inbound rules see private IPs. Azure translates public IPs to private IPs before the NSG runs. Outbound rules run before private IPs are translated to public IPs. Write rules with private IPs.
- With no NSG on the subnet or the NIC, outbound traffic from the VM flows freely. Inbound traffic from the internet to a Standard public IP is still blocked, because Standard public IPs are secure by default.
- Traffic to the Azure platform addresses `168.63.129.16` and `169.254.169.254` (DHCP, DNS, IMDS and health monitoring) is not subject to NSG rules by default. To block it on purpose, use the `AzurePlatformDNS`, `AzurePlatformIMDS` and `AzurePlatformLKM` service tags. Load Balancer health probes from `168.63.129.16` are different. NSG rules do evaluate them, so they need the `AzureLoadBalancer` allow above any broad deny.
- Outbound TCP port 25 is blocked by the platform on pay-as-you-go, MSDN, free trial and CSP subscriptions, whatever your NSG says. Enterprise Dev/Test subscriptions block it by default too, and you can request removal.

## Default rules

Every NSG starts with these rules.

| Direction | Name | Priority | Source | Destination | Access |
| --- | --- | --- | --- | --- | --- |
| Inbound | AllowVNetInBound | 65000 | VirtualNetwork | VirtualNetwork | Allow |
| Inbound | AllowAzureLoadBalancerInBound | 65001 | AzureLoadBalancer | Any | Allow |
| Inbound | DenyAllInbound | 65500 | Any | Any | Deny |
| Outbound | AllowVnetOutBound | 65000 | VirtualNetwork | VirtualNetwork | Allow |
| Outbound | AllowInternetOutBound | 65001 | Any | Internet | Allow |
| Outbound | DenyAllOutBound | 65500 | Any | Any | Deny |

Protocol `Any` in these rules means TCP, UDP and ICMP. Two things catch people out:

- `AllowVNetInBound` lets every VM in the VNet, every peered VNet and every connected on-premises range reach every other VM. Segmenting tiers needs your own deny rule below 65000.
- `AllowInternetOutBound` allows all egress to the internet. Whether egress actually works also depends on default outbound access, NAT Gateway and routes.

## Rule properties

| Property | Notes |
| --- | --- |
| Name | Unique in the NSG, up to 80 characters. |
| Priority | 100 to 4096. Two rules in the same direction cannot share a priority. |
| Source and destination | Any, an IP address, a CIDR block, a service tag or an ASG. |
| Protocol | TCP, UDP, ICMP, ESP, AH or Any. |
| Port ranges | A single port (`443`), a range (`10000-10005`) or a comma-separated mix. |
| Direction | Inbound or Outbound. |
| Action | Allow or Deny. |

Augmented rules let one rule hold several IP addresses, ranges and ports. The NSG overview says one rule cannot hold multiple service tags or ASGs, while the limits page lists up to 10 ASGs per rule as source or destination. The two pages disagree, so test before you design around multiple ASGs in one rule.

Leave gaps between priorities (100, 110, 120) so you can insert a rule later without renumbering.

## Service tags

A service tag is a Microsoft-managed group of IP prefixes. Use it instead of hard-coded IP lists.

| Tag | Meaning |
| --- | --- |
| `VirtualNetwork` | The VNet address space, connected on-premises ranges, peered VNets, VNets connected through a gateway, the host virtual IP and prefixes in user-defined routes. It can include default routes, so it is broader than it looks. |
| `AzureLoadBalancer` | The Azure infrastructure load balancer, `168.63.129.16`, used for health probes. It is not the traffic that your load balancer forwards. |
| `Internet` | Addresses outside the VNet that are reachable on the public internet, including Azure-owned public IPs. |
| `AzureCloud` | All Azure datacenter public IPs. No IPv6. |
| `Storage`, `Sql` and others | Service-specific prefixes. `Sql` is outbound only. |
| `GatewayManager` | Management traffic for Azure VPN Gateway and Application Gateway deployments. Inbound only. |

Many tags have regional variants, for example `Storage.EastAsia` or `Storage.SoutheastAsia`. A regional tag allows only that service in that region, which is tighter than the global tag.

## Application security groups

An ASG lets you write "web servers may reach database servers on 1433" instead of maintaining IP lists. You add NICs to the ASG, and rules that name the ASG apply to those NICs.

Constraints from the docs:

- All NICs in an ASG must be in the same VNet as the first NIC added to it.
- When a rule uses ASGs as both source and destination, both ASGs must have NICs in the same VNet.
- Rules that target an ASG apply only to member NICs. A NIC can be in up to 20 ASGs per IP configuration.
- Because `AllowVNetInBound` allows all traffic inside the VNet, add an explicit deny for the tier you want to protect, as in the Microsoft example of `Deny-Database-All` at priority 120 below an allow at 110.

## Subnet or NIC

| Attach to | Good for | Watch out |
| --- | --- | --- |
| Subnet | One policy for every resource in the subnet. Easiest to audit. | Rules apply to all VMs in the subnet, including new ones. |
| NIC | One VM needs a different rule. | Easy to forget. Harder to see the full picture. |
| Both | Rarely needed. | Both must allow. Microsoft advises choosing one level, because the rules can conflict. |

My default is one NSG per subnet, ASGs for roles inside the subnet, and no NIC-level NSGs.

## Step-by-step in the Azure portal

These steps build the same design as the Terraform below in East Asia (Hong Kong). Use Southeast Asia (Singapore) the same way. The labels come from the Microsoft Learn tutorials in the References. I have not clicked through every screen for this page, and the portal changes often, so expect small differences.

### 1. Create the VNet and subnet

1. In the portal search box, enter **Virtual network** and select **Virtual networks**.
2. Select **+ Create**.
3. On the **Basics** tab, set **Subscription**, **Resource group** (`rg-network-eas`), **Name** (`vnet-app-eas`) and **Region** (East Asia).
4. Select **Next** to go to the **Security** tab, then **Next** to the **IP Addresses** tab.
5. Set the address space to `10.10.0.0/16`. Select the default subnet and, in **Edit subnet**, set **Name** to `snet-app`, **Starting address** to `10.10.1.0` and **Subnet size** to `/24`. Enable **Private subnet** if your portal shows it, then select **Save**.
6. Select **Review + create**, then **Create**.

### 2. Create the application security groups

1. Search for **Application security group** and select **Application security groups**.
2. Select **+ Create**.
3. On **Basics**, set **Resource group** (`rg-network-eas`), **Name** (`asg-web`) and **Region** (East Asia).
4. Select **Review + create**, then **Create**.
5. Repeat for `asg-db`.

### 3. Create the NSG

1. Search for **Network security group** and select **Network security groups**. Do not pick the "(classic)" entry.
2. Select **+ Create**.
3. On **Basics**, set **Resource group** (`rg-network-eas`), **Name** (`nsg-snet-app`) and **Region** (East Asia).
4. Select **Review + create**. When you see **Validation passed**, select **Create**.

### 4. Add the rules

1. Open `nsg-snet-app`. Under **Settings**, select **Inbound security rules**, then **+ Add**.
2. Fill in the first rule and select **Add**.

   | Field | Value |
   | --- | --- |
   | **Source** | **IP Addresses** |
   | **Source IP addresses/CIDR ranges** | `10.10.0.0/24` |
   | **Source port ranges** | `*` |
   | **Destination** | **Application security group** |
   | **Destination application security groups** | `asg-web` |
   | **Service** | Custom |
   | **Destination port ranges** | `443` |
   | **Protocol** | TCP |
   | **Action** | Allow |
   | **Priority** | `100` |
   | **Name** | `Allow-Https-From-Lb-To-Web` |

3. Add the remaining inbound rules the same way.

   | Priority | Name | Source | Destination | Port | Action |
   | --- | --- | --- | --- | --- | --- |
   | 110 | Allow-Sql-From-Web-To-Db | ASG `asg-web` | ASG `asg-db` | 1433 | Allow |
   | 120 | Allow-Admin-From-Bastion | `10.10.255.0/26` | `10.10.1.0/24` | 22, 3389 | Allow |
   | 3900 | Allow-AzureLoadBalancer-Inbound | Service tag `AzureLoadBalancer` | Any | `*` | Allow |
   | 4000 | Deny-VNet-Inbound | Service tag `VirtualNetwork` | Any | `*` | Deny |

4. Under **Settings**, select **Outbound security rules**, then **+ Add**. Set **Source** to **Service Tag** with `VirtualNetwork`, **Destination** to **Service Tag** with `Storage.EastAsia`, port `443`, protocol TCP, priority `100`, name `Allow-Storage-EastAsia-Outbound`, then select **Add**. This allow restricts nothing on its own, because the default `AllowInternetOutBound` rule (65001) still allows all egress. To lock egress down, also add an outbound deny to the `Internet` service tag at a lower priority, for example `4000`.

### 5. Associate the NSG with the subnet

1. In `nsg-snet-app`, under **Settings**, select **Subnets**, then **+ Associate**.
2. Select **Virtual network** `vnet-app-eas` and **Subnet** `snet-app`, then **OK**.

To remove it later, open the "..." menu on the subnet row, select **Dissociate**, then **Yes**.

To attach an NSG to a single NIC instead, open the NIC, select **Network security group**, pick the NSG (or **None** to remove it) and select **Save**.

### 6. Add VMs to the ASGs

1. Open the VM. In the **Networking** section, select **Application security groups**.
2. Select **Add application security groups**, pick `asg-web` (or `asg-db` for database VMs), then **Add**.

When you create a VM in a subnet that already has an NSG, set **NIC network security group** to **None** on the **Networking** tab. **Basic** or **Advanced** puts a second NSG on the NIC.

### 7. Verify

- **Effective security rules.** Open the VM, go to **Networking**, select the network interface, then **Effective security rules** under **Help**. It shows the combined subnet NSG, NIC NSG, default rules and AVNM admin rules. The VM must be running. You can download the list as CSV.
- **IP flow verify.** Open **Network Watcher**, select **Network diagnostic tools**, then **IP flow verify**. Pick the VM and NIC under **Target resource**, fill in **Packet details** (protocol, direction, local port, remote IP address and remote port) and select **Verify IP flow**. The result shows **Access allowed** or **Access denied** and the rule name.

IP flow verify needs Network Watcher in the VM's region and tests TCP and UDP only. For ICMP or scale sets, use NSG diagnostics.

## Terraform

This builds on `providers.tf` and `network.tf` from [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network). The `nsg.tf` below replaces the `nsg.tf` on that page. Both use the same resource addresses, so keeping both files creates duplicate resources. I checked it with `terraform validate` on Terraform 1.16 and azurerm 5.16.0. I did not apply it. Run `terraform plan` and review it before any apply.

Do not mix inline `security_rule` blocks on `azurerm_network_security_group` with separate `azurerm_network_security_rule` resources. The provider docs warn that they conflict and overwrite each other. This page uses separate rule resources.

```hcl title="nsg.tf (illustrative)"
resource "azurerm_application_security_group" "web" {
  name                = "asg-web"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

resource "azurerm_application_security_group" "db" {
  name                = "asg-db"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

resource "azurerm_network_security_group" "app" {
  name                = "nsg-snet-app"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

# HTTPS from the Application Gateway subnet to web servers only
resource "azurerm_network_security_rule" "https_lb_to_web" {
  name                                       = "Allow-Https-From-Lb-To-Web"
  priority                                   = 100
  direction                                  = "Inbound"
  access                                     = "Allow"
  protocol                                   = "Tcp"
  source_port_range                          = "*"
  destination_port_range                     = "443"
  source_address_prefix                      = "10.10.0.0/24"
  destination_application_security_group_ids = [azurerm_application_security_group.web.id]
  resource_group_name                        = azurerm_resource_group.net.name
  network_security_group_name                = azurerm_network_security_group.app.name
}

# SQL from web servers to database servers only
resource "azurerm_network_security_rule" "sql_web_to_db" {
  name                                       = "Allow-Sql-From-Web-To-Db"
  priority                                   = 110
  direction                                  = "Inbound"
  access                                     = "Allow"
  protocol                                   = "Tcp"
  source_port_range                          = "*"
  destination_port_range                     = "1433"
  source_application_security_group_ids      = [azurerm_application_security_group.web.id]
  destination_application_security_group_ids = [azurerm_application_security_group.db.id]
  resource_group_name                        = azurerm_resource_group.net.name
  network_security_group_name                = azurerm_network_security_group.app.name
}

# SSH and RDP from the Bastion subnet (augmented rule with two ports)
resource "azurerm_network_security_rule" "admin_from_bastion" {
  name                        = "Allow-Admin-From-Bastion"
  priority                    = 120
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_ranges     = ["22", "3389"]
  source_address_prefix       = "10.10.255.0/26"
  destination_address_prefix  = "10.10.1.0/24"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

# Keep load balancer health probes working above the broad deny below
resource "azurerm_network_security_rule" "allow_lb_probe" {
  name                        = "Allow-AzureLoadBalancer-Inbound"
  priority                    = 3900
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "*"
  source_port_range           = "*"
  destination_port_range      = "*"
  source_address_prefix       = "AzureLoadBalancer"
  destination_address_prefix  = "*"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

# Override AllowVNetInBound (65000) so only the rules above let VNet traffic in
resource "azurerm_network_security_rule" "deny_vnet_inbound" {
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

# Regional service tag: Azure Storage in East Asia only
resource "azurerm_network_security_rule" "storage_out" {
  name                        = "Allow-Storage-EastAsia-Outbound"
  priority                    = 100
  direction                   = "Outbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_range      = "443"
  source_address_prefix       = "VirtualNetwork"
  destination_address_prefix  = "Storage.EastAsia"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_subnet_network_security_group_association" "app" {
  subnet_id                 = azurerm_subnet.app.id
  network_security_group_id = azurerm_network_security_group.app.id
}
```

Each rule needs exactly one source form (`source_address_prefix`, `source_address_prefixes` or `source_application_security_group_ids`) and one destination form. ASG membership is set on the NIC:

```hcl title="nic.tf (illustrative)"
resource "azurerm_network_interface" "web01" {
  name                = "nic-vm-web-01"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name

  ip_configuration {
    name                          = "ipconfig1"
    subnet_id                     = azurerm_subnet.app.id
    private_ip_address_allocation = "Dynamic"
  }
}

# Put the NIC in asg-web so rules that target asg-web apply to it
resource "azurerm_network_interface_application_security_group_association" "web01" {
  network_interface_id          = azurerm_network_interface.web01.id
  application_security_group_id = azurerm_application_security_group.web.id
}
```

## Azure CLI

The commands follow the Microsoft Learn examples. I did not run them for this page.

```bash
# Create the NSG and an ASG
az network nsg create \
  --resource-group rg-network-eas \
  --name nsg-snet-app

az network asg create \
  --resource-group rg-network-eas \
  --name asg-web \
  --location eastasia

# Allow HTTPS from the Application Gateway subnet to the asg-web group
az network nsg rule create \
  --resource-group rg-network-eas \
  --nsg-name nsg-snet-app \
  --name Allow-Https-From-Lb-To-Web \
  --access Allow \
  --protocol Tcp \
  --direction Inbound \
  --priority 100 \
  --source-address-prefix 10.10.0.0/24 \
  --source-port-range "*" \
  --destination-asgs "asg-web" \
  --destination-port-range 443

# Associate the NSG with the subnet
az network vnet subnet update \
  --resource-group rg-network-eas \
  --vnet-name vnet-app-eas \
  --name snet-app \
  --network-security-group nsg-snet-app

# Put a NIC in the ASG
az network nic ip-config update \
  --resource-group rg-network-eas \
  --nic-name nic-vm-web-01 \
  --name ipconfig1 \
  --application-security-groups asg-web

# Show the combined rules that apply to a NIC
az network nic list-effective-nsg \
  --resource-group rg-network-eas \
  --name nic-vm-web-01

# Test one flow: is HTTPS from the LB subnet allowed to the VM?
az network watcher test-ip-flow \
  --direction 'inbound' \
  --protocol 'TCP' \
  --local '10.10.1.4:443' \
  --remote '10.10.0.10:60000' \
  --vm 'vm-web-01' \
  --nic 'nic-vm-web-01' \
  --resource-group 'rg-network-eas' \
  --out 'table'
```

## Flow logs

- **NSG flow logs retire on September 30, 2027.** You can no longer create new ones. After retirement, NSG flow log resources and their traffic analytics are deleted. Records already written to storage stay.
- Use **VNet flow logs** instead. They record allowed and denied flows for the whole VNet and can feed Traffic Analytics. Setup is in [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network).

## Limits

Per subscription per region.

| Resource | Limit |
| --- | --- |
| Network security groups | 5,000 |
| Rules per NSG | 2,000 |
| IP addresses and ranges per source or destination of an NSG | 6,000 each |
| Application security groups | 3,000 |
| ASGs per IP configuration per NIC | 20 |
| ASGs as source or destination in one rule | 10 |
| IP configurations per ASG | 4,000 |
| ASGs across all rules of one NSG | 100 |

## Cost

NSGs, ASGs, rules and service tags are free. VNet flow logs are billed per GB collected, plus storage and optional Traffic Analytics.

## Common pitfalls

| Pitfall | What happens | Fix |
| --- | --- | --- |
| Assuming `AllowVNetInBound` is "just this VNet" | Peered VNets and on-premises can reach every VM | Add a deny for `VirtualNetwork` below your allows |
| Broad deny without a probe allow | Load balancer health probes fail and backends go unhealthy | Allow `AzureLoadBalancer` above the deny |
| NSG on both subnet and NIC | Traffic needs an allow in both, so one forgotten rule blocks it | Use subnet NSGs and ASGs, no NIC NSGs |
| VM created with **Basic** NIC NSG | A second NSG appears on the NIC | Pick **None** when the subnet already has an NSG |
| Rules written with public IPs | Inbound rules never match | NSGs see private IPs; use the private IP or a service tag |
| Inline `security_rule` plus rule resources in Terraform | Rules overwrite each other | Use one style only |
| Removing a rule to cut off a session | Existing connections keep working; only new ones are blocked | Also end the open sessions on the VM |
| Expecting the NSG to block DNS or IMDS | `168.63.129.16` and `169.254.169.254` bypass NSGs by default | Use the `AzurePlatform*` service tags |
| ASG with NICs from two VNets | Azure does not allow it | One ASG per VNet |

## Production checklist

- [ ] One NSG per subnet that supports one, managed in Terraform.
- [ ] ASGs for roles (web, app, db) instead of IP lists.
- [ ] Explicit deny for `VirtualNetwork` inbound below your allows, with an `AzureLoadBalancer` allow above it.
- [ ] No inbound SSH or RDP from `Internet`. Admin access through [Azure Bastion](/docs/cloud/azure/networking/azure-bastion).
- [ ] Outbound restricted with regional service tags where it matters.
- [ ] VNet flow logs on, NSG flow logs migrated before September 30, 2027.
- [ ] Azure Policy denies subnets without an NSG.
- [ ] Changes checked with effective security rules and IP flow verify before closing the ticket.

## Coming from AWS

| AWS | Azure | Difference worth knowing |
| --- | --- | --- |
| Security group | NSG on the NIC, or NSG plus ASG | NSGs have priorities and explicit deny rules. AWS security groups are allow only. |
| Security group referencing another security group | ASG as source or destination | ASGs are limited to one VNet. |
| Network ACL | NSG on the subnet | NACLs are stateless and need return rules. NSGs are stateful. |
| Prefix list | Service tag | Service tags are Microsoft-managed. You cannot edit them. |
| Reachability Analyzer | IP flow verify, effective security rules | IP flow verify checks one packet against NSG rules on one NIC. |
| VPC Flow Logs | VNet flow logs | Written to a storage account; Traffic Analytics for queries. |

## References

- [Network security groups overview](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
- [How network security groups filter network traffic](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-group-how-it-works)
- [Application security groups](https://learn.microsoft.com/en-us/azure/virtual-network/application-security-groups)
- [Virtual network service tags](https://learn.microsoft.com/en-us/azure/virtual-network/service-tags-overview)
- [Create, change, or delete a network security group](https://learn.microsoft.com/en-us/azure/virtual-network/manage-network-security-group)
- [Tutorial: Filter network traffic with a network security group](https://learn.microsoft.com/en-us/azure/virtual-network/tutorial-filter-network-traffic)
- [Create, change, or delete a network interface](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-network-interface)
- [IP flow verify overview](https://learn.microsoft.com/en-us/azure/network-watcher/ip-flow-verify-overview)
- [Effective security rules overview](https://learn.microsoft.com/en-us/azure/network-watcher/effective-security-rules-overview)
- [NSG flow logs overview and retirement](https://learn.microsoft.com/en-us/azure/network-watcher/nsg-flow-logs-overview)
- [Virtual network flow logs](https://learn.microsoft.com/en-us/azure/network-watcher/vnet-flow-logs-overview)
- [Azure Load Balancer health probes](https://learn.microsoft.com/en-us/azure/load-balancer/load-balancer-custom-probe-overview)
- [Azure subscription and service limits: networking](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Terraform azurerm_network_security_group](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/network_security_group)
- [Terraform azurerm_network_security_rule](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/network_security_rule)
