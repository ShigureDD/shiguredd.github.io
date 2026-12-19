---
sidebar_position: 4
description: How to give admins SSH and RDP access to Azure VMs through Azure Bastion without public IPs on the VMs, covering SKUs, subnet and NSG rules, native client, Terraform and verified limits.
author: ShigureDD
tags:
  - Azure
  - Networking
  - Bastion
  - Security
  - Terraform
keywords:
  - Azure Bastion
  - AzureBastionSubnet
  - Bastion SKU
  - Bastion Developer
  - Bastion Premium
  - native client
  - az network bastion ssh
  - session recording
  - private-only Bastion
  - jump box
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Azure Bastion

Azure Bastion is a managed jump host. You deploy it into a VNet, and admins open SSH or RDP sessions to VMs over TLS on port 443, either in the Azure portal or from their own SSH and RDP clients. The VMs need no public IP, and you never open port 22 or 3389 to the internet.

This page covers choosing a SKU, the `AzureBastionSubnet` and NSG rules, reaching VMs in peered VNets, the native client, and a Terraform setup. The VNet basics are in [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network), and the hub where Bastion usually lives is in [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network).

## When to use it

Use Azure Bastion when:

- Admins need interactive SSH or RDP to VMs that have no public IP.
- You want to retire self-managed jump box VMs, with their patching, hardening and public IPs.
- You want audit logs of who connected to which VM, and optionally session recordings (Premium).
- Admins work from the internet, and you do not want to give everyone VPN access to the whole network.

Consider something else when:

- Admins already reach Azure over [Site-to-site VPN](/docs/cloud/azure/networking/vpn-gateway-site-to-site) or ExpressRoute and can connect to private IPs directly. Bastion still adds auditing, but it is no longer the only path.
- You only need occasional access to a few VMs. Defender for Cloud just-in-time (JIT) VM access opens a port for a limited time from one source IP, without a Bastion host (it requires Defender for Servers Plan 2).
- You only need command execution, not a shell. Run Command on the VM or a configuration management tool may be enough.
- The VM is a dev or test box. The free Developer SKU may be all you need.

## Key facts

| Item | Value |
| --- | --- |
| SKUs | Developer, Basic, Standard, Premium. You can upgrade but not downgrade. |
| Dedicated subnet | Named exactly `AzureBastionSubnet`, `/26` or larger, no other resources in it |
| Public IP | Standard SKU, static allocation (not needed for Developer or private-only Premium) |
| Client access | TLS on port 443 to the Bastion host; Bastion connects to VMs on 22 or 3389 (custom ports on Standard and above) |
| Scale | Basic is fixed at 2 instances; Standard and Premium scale from 2 to 50 instances |
| Peered VNets | Basic, Standard and Premium reach VMs in peered VNets; Developer does not |
| Deployment time | About 10 minutes for dedicated SKUs; Developer is available in seconds |
| Availability zones | Zone support (zonal or zone-redundant) is still in preview for Basic, Standard and Premium; the supported region list includes East Asia but not Southeast Asia at the time of writing, and the zone choice cannot be changed after deployment |
| Billing | Paid SKUs are billed per hour from the moment of deployment, plus outbound data transfer; Developer is free |

Checked against the official docs in December 2026.

## Architecture

The common pattern is one Bastion host in the hub VNet serving VMs in the hub and in every peered spoke:

```mermaid
flowchart LR
    Admin(["Admin browser or native client"])
    PIP["Standard public IP"]
    subgraph Hub["vnet-hub-eas 10.0.0.0/16"]
        Bastion["Azure Bastion Standard<br/>AzureBastionSubnet 10.0.255.0/26"]
        HubVM["snet-mgmt VM 10.0.1.4"]
    end
    subgraph Spoke["vnet-app-eas 10.10.0.0/16 (peered)"]
        AppVM["snet-app VM 10.10.1.4"]
    end
    OnPrem(["On-premises admins"])
    Admin -->|"HTTPS 443"| PIP --> Bastion
    Bastion -->|"SSH 22 / RDP 3389"| HubVM
    Bastion -->|"SSH 22 / RDP 3389 over peering"| AppVM
    OnPrem -.->|"VPN or ExpressRoute, private-only Premium"| Bastion
```

The dotted path is the Premium private-only option: no public IP, and admins reach the Bastion host's private IP over [Site-to-site VPN](/docs/cloud/azure/networking/vpn-gateway-site-to-site) or ExpressRoute.

## Choosing a SKU

| Feature | Developer | Basic | Standard | Premium |
| --- | --- | --- | --- | --- |
| Price | Free | Hourly | Hourly | Hourly |
| Dedicated host, `AzureBastionSubnet` and public IP | No (shared infrastructure) | Yes | Yes | Yes |
| Concurrent connections | One VM at a time | Yes | Yes | Yes |
| VMs in peered VNets | No | Yes | Yes | Yes |
| Host scaling | No | Fixed 2 instances | 2 to 50 instances | 2 to 50 instances |
| Native client (your own SSH or RDP client) | No | No | Yes | Yes |
| Connect by IP address (on-premises or non-Azure targets) | No | No | Yes | Yes |
| Custom inbound port on the VM | No | No | Yes | Yes |
| Shareable link | No | No | Yes | Yes |
| File upload and download (native client) | No | No | Yes | Yes |
| Disable copy and paste | No | No | Yes | Yes |
| Session recording | No | No | No | Yes |
| Private-only deployment | No | No | No | Yes |

How I choose:

- **Developer** for personal dev and test VMs in a single VNet. It needs no subnet or public IP, and it is available in East Asia and Southeast Asia.
- **Standard** as the default for shared environments. The native client alone justifies it: admins keep their own terminal, file transfer through the native client, and Entra ID login.
- **Premium** when you must record sessions or must not expose any public endpoint. Microsoft recommends Premium for production workloads.
- **Basic** only when cost matters more than the native client. Moving from Basic to Standard later is an in-place upgrade.

Kerberos authentication and SSH keys stored in Key Vault are listed by Microsoft as available on all SKUs, but the Terraform provider documents `kerberos_enabled` as Standard and Premium only. Test on your SKU before relying on it.

## Subnet and NSG requirements

### AzureBastionSubnet

- The name must be exactly `AzureBastionSubnet`, and the prefix `/26` or larger. Hosts deployed on a `/27` before November 2, 2021 keep working, but Microsoft recommends growing the subnet to `/26` so host scaling is not limited.
- Do not put anything else in the subnet.
- The Bastion host must be in the same resource group as the VNet that holds the subnet.
- **User-defined routes are not supported** on `AzureBastionSubnet`. A forced-tunneling `0.0.0.0/0` route towards a firewall or on-premises breaks Bastion.
- Do not link private DNS zones whose names are exactly `management.azure.com`, `blob.core.windows.net`, `core.windows.net`, `vaultcore.windows.net`, `vault.azure.net` or `azure.com` to the Bastion VNet. Zones such as `privatelink.blob.core.windows.net` are fine.
- If you move the VNet to another resource group, you must delete the Bastion host first.

### NSG rules

An NSG on `AzureBastionSubnet` is optional, but if you add one it must contain all of these rules, or the host stops working or cannot be updated:

| Direction | Name | Source | Destination | Ports |
| --- | --- | --- | --- | --- |
| Inbound | AllowHttpsInbound | Internet (or your admin ranges) | Any | 443 |
| Inbound | AllowGatewayManagerInbound | GatewayManager | Any | 443 |
| Inbound | AllowAzureLoadBalancerInbound | AzureLoadBalancer | Any | 443 |
| Inbound | AllowBastionHostCommunication | VirtualNetwork | VirtualNetwork | 8080, 5701 |
| Outbound | AllowSshRdpOutbound | Any | VirtualNetwork | 22, 3389 |
| Outbound | AllowAzureCloudOutbound | Any | AzureCloud | 443 |
| Outbound | AllowBastionCommunication | VirtualNetwork | VirtualNetwork | 8080, 5701 |
| Outbound | AllowHttpOutbound | Any | Internet | 80 |

On the target VM subnets, allow 22 and 3389 (or your custom ports) inbound from the `AzureBastionSubnet` prefix only. For a private-only Premium deployment, allow 443 inbound to `AzureBastionSubnet` from the ranges your admins come from.

### Peered VNets and permissions

- One Bastion host reaches VMs in its own VNet and in directly peered VNets, in the same region or another region, and across subscriptions in the same Entra tenant. It does not work across tenants.
- To connect, a user needs **Reader** on the VM, on the VM's NIC (including its private IP), on the Bastion host, and on the target VNet if the VM is in a peered VNet. Login to the OS is a separate permission.
- Bastion is not supported inside a Virtual WAN hub. Deploy it in a spoke VNet and use IP-based connection to reach other VNets.

## Native client and Entra ID login

With Standard or Premium and **native client support** enabled (`tunneling_enabled` in Terraform), admins connect from their own machine with Azure CLI 2.32 or later and the `bastion` extension.

```bash
az extension add --name bastion

# SSH to a Linux VM with an SSH key
az network bastion ssh \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-app-01 \
  --auth-type ssh-key \
  --username azureuser \
  --ssh-key ~/.ssh/id_ed25519

# SSH with Microsoft Entra ID (VM needs the AADSSHLoginForLinux extension)
az network bastion ssh \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-app-01 \
  --auth-type AAD

# RDP from a Windows client (opens mstsc)
az network bastion rdp \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-win-01

# Open a local tunnel (for scp, VS Code Remote SSH or any TCP client)
az network bastion tunnel \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-app-01 \
  --resource-port 22 \
  --port 2222
```

Notes:

- Use `--target-ip-address 10.10.1.4` instead of `--target-resource-id` when IP-based connection is enabled. Entra ID authentication and custom ports are not supported on IP-based connections.
- From a Windows client, `az network bastion ssh` to a Windows VM is not supported; use `tunnel` and your SSH client instead.
- Entra ID login works for both SSH and RDP through the native client, but only for SSH in the portal. Linux VMs need the `AADSSHLoginForLinux` extension and at least 1 GB of memory; users need the **Virtual Machine Administrator Login** or **Virtual Machine User Login** role.
- Native client sessions are not recorded, even on Premium with session recording enabled.

## Step-by-step setup with Terraform

This example adds a Standard Bastion host to an existing hub VNet in East Asia, with the required NSG and native client enabled. It is illustrative: review names and address ranges, and run `terraform plan` before any apply.

### 1. Provider and existing hub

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
  ]

  features {}
}

variable "subscription_id" {
  type = string
}

data "azurerm_resource_group" "hub" {
  name = "rg-hub-eas"
}

data "azurerm_virtual_network" "hub" {
  name                = "vnet-hub-eas"
  resource_group_name = data.azurerm_resource_group.hub.name
}
```

### 2. Subnet and public IP

```hcl title="bastion-network.tf (illustrative)"
resource "azurerm_subnet" "bastion" {
  name                 = "AzureBastionSubnet" # exact name required
  resource_group_name  = data.azurerm_resource_group.hub.name
  virtual_network_name = data.azurerm_virtual_network.hub.name
  address_prefixes     = ["10.0.255.0/26"] # /26 or larger
}

resource "azurerm_public_ip" "bastion" {
  name                = "pip-bas-hub-eas"
  location            = data.azurerm_resource_group.hub.location
  resource_group_name = data.azurerm_resource_group.hub.name
  allocation_method   = "Static"
  sku                 = "Standard"
}
```

### 3. NSG with the required rules

```hcl title="bastion-nsg.tf (illustrative)"
resource "azurerm_network_security_group" "bastion" {
  name                = "nsg-AzureBastionSubnet"
  location            = data.azurerm_resource_group.hub.location
  resource_group_name = data.azurerm_resource_group.hub.name

  # Inbound
  security_rule {
    name                       = "AllowHttpsInbound"
    priority                   = 120
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "Internet" # narrow to admin ranges if you can
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "AllowGatewayManagerInbound"
    priority                   = 130
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "GatewayManager"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "AllowAzureLoadBalancerInbound"
    priority                   = 140
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "AzureLoadBalancer"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "AllowBastionHostCommunication"
    priority                   = 150
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_ranges    = ["8080", "5701"]
    source_address_prefix      = "VirtualNetwork"
    destination_address_prefix = "VirtualNetwork"
  }

  # Outbound
  security_rule {
    name                       = "AllowSshRdpOutbound"
    priority                   = 100
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_ranges    = ["22", "3389"]
    source_address_prefix      = "*"
    destination_address_prefix = "VirtualNetwork"
  }

  security_rule {
    name                       = "AllowAzureCloudOutbound"
    priority                   = 110
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "*"
    destination_address_prefix = "AzureCloud"
  }

  security_rule {
    name                       = "AllowBastionCommunication"
    priority                   = 120
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_ranges    = ["8080", "5701"]
    source_address_prefix      = "VirtualNetwork"
    destination_address_prefix = "VirtualNetwork"
  }

  security_rule {
    name                       = "AllowHttpOutbound"
    priority                   = 130
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_range     = "80"
    source_address_prefix      = "*"
    destination_address_prefix = "Internet"
  }
}

resource "azurerm_subnet_network_security_group_association" "bastion" {
  subnet_id                 = azurerm_subnet.bastion.id
  network_security_group_id = azurerm_network_security_group.bastion.id
}
```

### 4. Bastion host

```hcl title="bastion.tf (illustrative)"
resource "azurerm_bastion_host" "hub" {
  name                = "bas-hub-eas"
  location            = data.azurerm_resource_group.hub.location
  resource_group_name = data.azurerm_resource_group.hub.name
  sku                 = "Standard"
  scale_units         = 2 # 2 to 50 on Standard and Premium

  tunneling_enabled  = true # native client support
  ip_connect_enabled = true # connect by private IP
  file_copy_enabled  = true # file upload and download through the native client
  copy_paste_enabled = true

  ip_configuration {
    name                 = "ipconfig"
    subnet_id            = azurerm_subnet.bastion.id
    public_ip_address_id = azurerm_public_ip.bastion.id
  }

  # For Premium: sku = "Premium" and session_recording_enabled = true.
  # Private-only deployment is chosen at creation time and cannot be added
  # to an existing host. The provider exports private_only_enabled so you
  # can check it after deployment.

  depends_on = [azurerm_subnet_network_security_group_association.bastion]
}
```

### Azure CLI equivalents

Read-only checks that are safe to run against an existing deployment:

```bash
# Show SKU, scale units and enabled features
az network bastion show \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --query "{sku:sku.name, scaleUnits:scaleUnits, tunneling:enableTunneling, ipConnect:enableIpConnect}"

# Confirm the subnet prefix and that no route table is attached
az network vnet subnet show \
  --resource-group rg-hub-eas \
  --vnet-name vnet-hub-eas \
  --name AzureBastionSubnet \
  --query "{prefix:addressPrefix, routeTable:routeTable.id, nsg:networkSecurityGroup.id}"
```

## Quotas and limits

| Item | Value |
| --- | --- |
| `AzureBastionSubnet` size | `/26` or larger |
| Instances per host | Basic: 2 (fixed). Standard and Premium: 2 to 50. |
| Concurrent sessions per instance (Microsoft test workloads) | Light: 25, Medium: 20, Heavy: 2 |
| Developer SKU | One VM connection at a time; same VNet only |
| Maximum screen resolution (portal RDP) | 1920 x 1080 |

Session counts per instance depend heavily on what users do; a heavy session (for example video playback over RDP) uses far more capacity than an SSH shell. Watch the session metric and scale out before users hit the limit.

## Cost notes

- Developer is free.
- Basic, Standard and Premium are billed per hour, based on the SKU and the number of instances (scale units). Billing starts when the host is deployed, whether or not anyone connects.
- Outbound data transfer is billed after the first 5 GB per month.
- One shared Bastion host in the hub is usually cheaper than one per spoke. A host per VNet makes sense only for strict isolation or cross-tenant cases.
- Deleting a Bastion host in non-production environments outside working hours saves money, but redeploying takes about 10 minutes.
- See [Azure Bastion pricing](https://azure.microsoft.com/en-us/pricing/details/azure-bastion/) for current rates in your region.

## Security best practices

- Remove public IPs from VMs and deny inbound 22 and 3389 from everywhere except `AzureBastionSubnet`.
- Narrow the `AllowHttpsInbound` source from `Internet` to your admin egress ranges where possible.
- Grant Reader on Bastion and the VMs only to the admin groups that need it, and use Entra ID login with the VM login roles instead of shared local accounts.
- Use Premium session recording for privileged access to regulated systems, and store recordings in a storage account with immutability and restricted access.
- Turn off copy and paste, file transfer and shareable links (Standard and above) unless they are needed.
- Combine with Defender for Cloud JIT if you also have other access paths to VMs.
- Consider private-only Premium when all admins already reach Azure over VPN or ExpressRoute.

## Monitoring and troubleshooting

- Send the `BastionAuditLogs` diagnostic log category to a Log Analytics workspace. Records land in the `MicrosoftAzureBastionAuditLogs` table and show who connected, from where, to which target, and for how long.
- Track the **Session Count** metric per host to plan scale units.
- If connections fail after a network change, check first for a route table on `AzureBastionSubnet`, a missing NSG rule from the table above, and a newly linked private DNS zone with one of the restricted names.
- "Target not reachable" for a peered VM usually means the peering is missing, the user lacks Reader on the peered VNet, or the VM subnet NSG blocks the Bastion subnet range.
- For native client errors, update Azure CLI and the `bastion` extension, and confirm native client support is enabled on the host.

## Common pitfalls

| Pitfall | What happens | Fix |
| --- | --- | --- |
| Subnet named anything other than `AzureBastionSubnet` | Deployment fails | Use the exact name |
| Subnet smaller than `/26` | Deployment fails or scaling is blocked | Use `/26` or larger |
| Route table with `0.0.0.0/0` on `AzureBastionSubnet` | Bastion stops working | Do not attach UDRs to the Bastion subnet |
| NSG missing GatewayManager or AzureCloud rules | Host cannot be managed or updated | Add all eight required rules |
| Developer SKU for a hub | Cannot reach peered VNets | Use Basic or higher |
| Basic SKU and admins expect `az network bastion ssh` | Native client is not available | Upgrade to Standard (in place) |
| User has Reader on the VM only | Connection fails | Also grant Reader on the NIC, the Bastion host and the peered VNet |
| Bastion placed in a Virtual WAN hub | Not supported | Deploy in a spoke VNet with IP-based connection |
| Expecting native client sessions to be recorded | Only portal sessions are recorded | Enforce portal access for recorded systems |

## Production checklist

- [ ] SKU chosen deliberately (Standard or Premium for shared environments).
- [ ] `AzureBastionSubnet` is `/26` or larger, with no route table.
- [ ] NSG on the Bastion subnet contains all required rules; VM subnets allow 22 and 3389 only from the Bastion subnet.
- [ ] No public IPs on VMs.
- [ ] Reader roles assigned to admin groups on VMs, NICs, the Bastion host and peered VNets.
- [ ] Entra ID login configured for VMs where supported.
- [ ] Copy and paste, file transfer and shareable links set according to policy.
- [ ] `BastionAuditLogs` sent to Log Analytics; session recording on Premium if required.
- [ ] Session Count alert and scale units reviewed.
- [ ] Bastion managed in Terraform alongside the hub VNet.

## Coming from AWS

| AWS concept | Azure equivalent | Difference worth knowing |
| --- | --- | --- |
| Bastion host EC2 instance in a public subnet | Azure Bastion | Managed service; no OS to patch, but it needs its own subnet. |
| Systems Manager Session Manager | Azure Bastion (and Run Command) | Session Manager needs an agent and no inbound path; Bastion needs no agent but connects to SSH or RDP on the VM. |
| EC2 Instance Connect Endpoint | Azure Bastion native client (`az network bastion ssh` and `tunnel`) | Similar "private IP only, tunnel through a managed endpoint" model. |
| Session Manager session logging to S3 | Bastion session recording to Blob storage | Bastion recording is Premium only and does not cover native client sessions. |
| IAM permission `ssm:StartSession` | Reader on the VM, NIC, Bastion host and VNet, plus VM login roles | Azure separates network reachability (Reader) from OS login (VM login roles). |

## References

- [What is Azure Bastion?](https://learn.microsoft.com/en-us/azure/bastion/bastion-overview)
- [Azure Bastion SKU comparison](https://learn.microsoft.com/en-us/azure/bastion/bastion-sku-comparison)
- [About Azure Bastion configuration settings](https://learn.microsoft.com/en-us/azure/bastion/configuration-settings)
- [Working with NSG access and Azure Bastion](https://learn.microsoft.com/en-us/azure/bastion/bastion-nsg)
- [Azure Bastion FAQ](https://learn.microsoft.com/en-us/azure/bastion/bastion-faq)
- [VNet peering and Azure Bastion](https://learn.microsoft.com/en-us/azure/bastion/vnet-peering)
- [Configure Bastion for native client connections](https://learn.microsoft.com/en-us/azure/bastion/native-client)
- [Connect to a VM using Bastion and a Linux native client](https://learn.microsoft.com/en-us/azure/bastion/connect-vm-native-client-linux)
- [Connect to a VM using Bastion and the Windows native client](https://learn.microsoft.com/en-us/azure/bastion/connect-vm-native-client-windows)
- [Deploy Bastion as private-only](https://learn.microsoft.com/en-us/azure/bastion/private-only-deployment)
- [Configure Bastion session recording](https://learn.microsoft.com/en-us/azure/bastion/session-recording)
- [Monitoring data reference for Azure Bastion](https://learn.microsoft.com/en-us/azure/bastion/monitor-bastion-reference)
- [Reliability in Azure Bastion](https://learn.microsoft.com/en-us/azure/reliability/reliability-bastion)
- [Just-in-time machine access](https://learn.microsoft.com/en-us/azure/defender-for-cloud/just-in-time-access-overview)
- [Log in to a Linux VM in Azure by using Microsoft Entra ID and OpenSSH](https://learn.microsoft.com/en-us/entra/identity/devices/howto-vm-sign-in-azure-ad-linux)
- [Azure Bastion pricing](https://azure.microsoft.com/en-us/pricing/details/azure-bastion/)
- [Terraform azurerm_bastion_host](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/bastion_host)
