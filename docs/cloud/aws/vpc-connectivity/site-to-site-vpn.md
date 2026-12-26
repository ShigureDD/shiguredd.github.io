---
sidebar_position: 2
description: How to design, deploy, monitor, and troubleshoot AWS Site-to-Site VPN connections between on-premises networks and AWS, with Terraform examples.
author: ShigureDD
tags:
  - AWS
  - Networking
  - VPN
  - Hybrid Connectivity
keywords:
  - AWS Site-to-Site VPN
  - IPsec
  - IKEv2
  - customer gateway
  - virtual private gateway
  - transit gateway
  - BGP
  - ECMP
  - accelerated VPN
  - Terraform
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS Site-to-Site VPN

AWS Site-to-Site VPN creates encrypted IPsec tunnels between your on-premises network (or another cloud) and AWS. It is the fastest way to get private, routed connectivity into your VPCs: you can have it running in minutes, it uses the internet you already have, and it doubles as a backup path for AWS Direct Connect.

This page covers the components, routing choices, tunnel options, high-throughput designs, a Terraform setup, monitoring, and the problems you are most likely to hit. For the VPC basics see [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc), and for the hub that most VPN connections should land on see [AWS Transit Gateway](/docs/cloud/aws/vpc-connectivity/transit-gateway).

Checked against the official docs in December 2026.

## When to use it

- You need encrypted connectivity from a data center, office, or another cloud to one or more VPCs, and you can reach AWS over the internet.
- You need a backup path for Direct Connect, or a stopgap while a Direct Connect circuit is being provisioned.
- You need encryption on top of Direct Connect (private IP VPN, see below).
- Your throughput needs fit within a few tunnels: up to 1.25 Gbps per standard tunnel, up to 5 Gbps per large bandwidth tunnel, and more with ECMP on a transit gateway.

## When not to use it

- You need consistent latency and predictable throughput for large, steady traffic volumes. Use Direct Connect, optionally with a VPN as backup.
- You need remote access for individual users and laptops. Use AWS Client VPN instead.
- You only need to connect VPCs to each other inside AWS. Use VPC peering, Transit Gateway, or AWS PrivateLink rather than VPN tunnels between VPCs.
- Your on-premises device only supports policy-based VPNs and you need many traffic selector pairs. AWS Site-to-Site VPN is route-based; a policy-based device can connect, but each tunnel supports only one security association (SA) pair, so you must use a single 0.0.0.0/0 (or summarized) traffic selector.

## Components

| Component | What it is |
| --- | --- |
| Customer gateway device | The physical or software router or firewall on your side that terminates IPsec. |
| Customer gateway | The AWS resource that describes your device: its public IP address (or private IP for private IP VPN), BGP ASN, and optionally a certificate. |
| Virtual private gateway (VGW) | The VPN concentrator on the AWS side, attached to exactly one VPC. Default Amazon side ASN is 64512 and it cannot be changed after creation. |
| Transit gateway | A Regional hub that can terminate VPN connections and route them to many VPCs. Required for ECMP, accelerated VPN, and large bandwidth tunnels. |
| VPN connection | The link between a customer gateway and a VGW or transit gateway. Every connection has two tunnels. |
| VPN tunnel | An IPsec tunnel with its own AWS public IP address. The two tunnels terminate in different Availability Zones. |

You can change the target gateway of an existing VPN connection, for example from a virtual private gateway to a transit gateway, without recreating the customer gateway.

### Two tunnels per connection

Each VPN connection provides two tunnels so that AWS can perform maintenance on one tunnel endpoint while the other keeps carrying traffic. Configure both tunnels on your device. When traffic flows from AWS to your network, AWS prefers one tunnel; with BGP you influence the choice with AS path prepending or MED, and with ECMP on a transit gateway you can use both tunnels at once.

## Architecture

A resilient design uses two customer gateway devices, each with its own VPN connection (four tunnels in total), terminating on a transit gateway that routes to the workload VPCs.

```mermaid
flowchart LR
  subgraph OnPrem["On-premises 10.100.0.0/16"]
    CGW1["Customer gateway device 1<br/>203.0.113.10"]
    CGW2["Customer gateway device 2<br/>203.0.113.20"]
  end
  subgraph AWS["AWS ap-east-1"]
    VPN1["VPN connection 1<br/>tunnels in AZ a and AZ b"]
    VPN2["VPN connection 2<br/>tunnels in AZ a and AZ b"]
    TGW["Transit gateway<br/>ECMP enabled"]
    VPCA["Prod VPC 10.10.0.0/16"]
    VPCB["Shared services VPC 10.20.0.0/16"]
  end
  CGW1 -- "2 IPsec tunnels, BGP" --> VPN1
  CGW2 -- "2 IPsec tunnels, BGP" --> VPN2
  VPN1 --> TGW
  VPN2 --> TGW
  TGW --> VPCA
  TGW --> VPCB
```

## Routing: static or BGP

| | Static routing | Dynamic routing (BGP) |
| --- | --- | --- |
| How routes are learned | You add routes to the VPN connection and to the device. | Routes are exchanged over BGP sessions inside each tunnel. |
| Failover | Relies on dead peer detection and the device. | BGP withdraws routes when a tunnel goes down. |
| ECMP on transit gateway | Not supported. | Supported. |
| Use when | The device does not support BGP. | Almost always; AWS recommends BGP when the device supports it. |

Things to know:

- If you choose BGP for a connection, you cannot add static routes to that connection.
- On a virtual private gateway, a static route is preferred over a BGP-learned route for an identical prefix.
- BGP multipath with AS path relax is not supported, so ECMP does not work across VPN connections that advertise from different ASNs.
- With a VGW, enable route propagation on the VPC route tables so learned routes appear automatically. With a transit gateway, propagate the VPN attachment into the transit gateway route tables that need the on-premises routes.

## Tunnel options

You can set options per tunnel when you create the connection, or modify them later (modifying a tunnel can interrupt connectivity over that tunnel for up to several minutes, so change one tunnel at a time). The defaults are permissive so that most devices connect; tighten them to match your security standard.

| Option | Default | Notes |
| --- | --- | --- |
| IKE versions | ikev1, ikev2 | Prefer IKEv2 only. AWS strongly recommends IKEv2. |
| Phase 1 DH groups | 2, 14 to 24 | Restrict to strong groups such as 14, 19, 20. |
| Phase 2 DH groups | 2, 5, 14 to 24 | Same advice as phase 1. |
| Encryption algorithms | AES128, AES256, AES128-GCM-16, AES256-GCM-16 | Choose AES256 or AES256-GCM-16. |
| Integrity algorithms | SHA1, SHA2-256, SHA2-384, SHA2-512 | Drop SHA1. |
| Phase 1 lifetime | 28,800 seconds | Range 900 to 28,800. |
| Phase 2 lifetime | 3,600 seconds | Range 900 to 3,600. |
| DPD timeout | 40 seconds | Minimum 30. |
| DPD timeout action | Clear | Clear, None, or Restart. |
| Startup action | Add | Add waits for your device to initiate. Start makes AWS initiate and needs a customer gateway IP address. |
| Inside tunnel CIDR | Assigned from 169.254.0.0/16 | A /30 per tunnel. Some ranges, such as 169.254.169.252/30, are reserved. |
| Pre-shared key | Generated | 8 to 64 characters, cannot start with 0. Can be stored in AWS Secrets Manager. |
| Tunnel logging | Off | Send IKE, IPsec, DPD, and BGP logs to CloudWatch Logs in JSON or text. |
| Tunnel endpoint lifecycle control | Off | Lets you choose when AWS replaces tunnel endpoints during maintenance. |

Authentication uses either a pre-shared key or a private certificate from AWS Private Certificate Authority. AWS also documents post-quantum hybrid key exchange for IKEv2 (RFC 9370 with ML-KEM); check that your device supports it before enabling it.

## Accelerated VPN

An accelerated VPN connection routes traffic from your device to the nearest AWS edge location through AWS Global Accelerator, then across the AWS global network. It helps when your site is far from the AWS Region or your internet path is unstable.

- Supported only on transit gateway attachments, not on virtual private gateways.
- AWS creates and manages two accelerators for the connection; you do not see or manage them.
- You cannot turn acceleration on or off for an existing connection. Create a new connection instead.
- NAT traversal is required, and your device must initiate IKE.
- Not supported over a Direct Connect public virtual interface.
- Not compatible with large bandwidth tunnels.

## Large bandwidth tunnels

Large bandwidth tunnels support up to 5 Gbps per tunnel, compared with up to 1.25 Gbps for a standard tunnel.

- Available only for VPN connections on a transit gateway or AWS Cloud WAN, not on a virtual private gateway.
- Both tunnels of the connection use the same bandwidth setting.
- Not compatible with accelerated VPN.
- The customer gateway must have a fixed IP address.
- You can modify the bandwidth of an existing connection.
- The hourly price is higher than a standard connection.
- Available in ap-east-1 and ap-southeast-1 (the docs list only ap-southeast-4, ca-west-1, eu-central-2, il-central-1, and me-central-1 as unsupported at the time of writing).

## Active/active with ECMP on Transit Gateway

To go beyond a single tunnel, enable `vpn_ecmp_support` on the transit gateway and use BGP on every connection. The transit gateway then spreads flows across all tunnels that advertise the same prefix with equal attributes. For example, two connections with two large bandwidth tunnels each can provide up to 20 Gbps of aggregate bandwidth. Each individual flow still stays on one tunnel, so a single flow is limited to one tunnel's capacity.

Requirements: dynamic routing on every connection, the same ASN advertised by your devices, and ECMP enabled on your devices if you also want balanced traffic from on-premises to AWS.

## Private IP VPN over Direct Connect

Private IP VPN runs IPsec over a Direct Connect transit virtual interface, using private IP addresses (RFC 1918 or RFC 6598) for the tunnel outside addresses instead of public ones. You get Direct Connect's private path plus IPsec encryption.

- Requires a Direct Connect gateway associated with a transit gateway, and a transit virtual interface.
- The outside IP address type of the VPN connection is `PrivateIpv4`; IPv6 outside addresses are not supported.
- Route limits are higher than plain Direct Connect: 5,000 routes from the transit gateway to your device and 1,000 from your device, compared with 200 and 100 on a transit virtual interface.
- Supported in all Regions where Site-to-Site VPN is available.

## Comparison with Direct Connect and Client VPN

| | Site-to-Site VPN | AWS Direct Connect | AWS Client VPN |
| --- | --- | --- | --- |
| Purpose | Network to network | Network to network over a dedicated private connection | Individual users to AWS |
| Transport | IPsec over the internet, or over Direct Connect | Dedicated or hosted connection through a Direct Connect location | TLS from an OpenVPN-based client |
| Encryption | Always (IPsec) | Not by itself; MACsec on dedicated connections, or private IP VPN on top | Always (TLS) |
| Throughput | 1.25 Gbps per standard tunnel, 5 Gbps per large bandwidth tunnel, more with ECMP | Depends on port speed | Per connection, suitable for user traffic |
| Time to deploy | Minutes | Days to weeks (physical provisioning) | Minutes to hours |
| Typical role | Primary for small sites, backup for Direct Connect | Primary for large or latency-sensitive traffic | Remote workforce access |

The Azure equivalent of Site-to-Site VPN is a VPN gateway connection; the concepts (two tunnels or active/active instances, BGP, IPsec policies) map closely.

## Region availability

| Region | Site-to-Site VPN | Accelerated VPN | Large bandwidth tunnels |
| --- | --- | --- | --- |
| ap-east-1 (Hong Kong) | Available | Listed in the VPN FAQ | Available |
| ap-southeast-1 (Singapore) | Available | Listed in the VPN FAQ | Available |

According to the VPN FAQ, Site-to-Site VPN and Private IP VPN are available in all commercial Regions of the standard AWS partition. The China Regions (Beijing and Ningxia) belong to the separate aws-cn partition, which is operated separately; check the Amazon Web Services China documentation for availability there. The feature on this page with Region exclusions is large bandwidth tunnels: at the time of writing they are unavailable in ap-southeast-4, ca-west-1, eu-central-2, il-central-1, and me-central-1. ap-east-1 is an opt-in Region: enable it for the account before you create resources there. Other Regions are not verified on this page; check the official Region tables before you rely on a feature.

## Step-by-step setup with Terraform

The examples below are illustrative. Replace the placeholder IDs, addresses, and ASNs with your own, run `terraform plan`, and review the plan before you apply anything.

### 1. Prerequisites

- An opted-in Region (ap-east-1 in these examples).
- A transit gateway with its route tables already created (see [AWS Transit Gateway](/docs/cloud/aws/vpc-connectivity/transit-gateway)), or a VPC for the VGW option.
- The public IP address of each customer gateway device (static), and an ASN for your side. Use a private ASN such as 65010.
- On-premises CIDRs that do not overlap with your VPC CIDRs.

### 2. Provider and variables

```hcl
terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

variable "transit_gateway_id" {
  type        = string
  description = "Existing transit gateway, for example tgw-0123456789abcdef0"
}

variable "onprem_route_table_id" {
  type        = string
  description = "Transit gateway route table that the VPN attachment is associated with"
}

variable "prod_route_table_id" {
  type        = string
  description = "Transit gateway route table that should learn the on-premises routes"
}
```

### 3. Customer gateway, log group, and VPN connection on a transit gateway

```hcl
resource "aws_customer_gateway" "dc1" {
  bgp_asn     = 65010
  ip_address  = "203.0.113.10"
  type        = "ipsec.1"
  device_name = "dc1-fw-01"

  tags = {
    Name = "dc1-fw-01"
  }
}

# Prefix with /aws/vendedlogs/ to avoid the log group resource policy size limit
resource "aws_cloudwatch_log_group" "vpn" {
  name              = "/aws/vendedlogs/vpn/dc1"
  retention_in_days = 30
}

resource "aws_vpn_connection" "dc1" {
  customer_gateway_id   = aws_customer_gateway.dc1.id
  transit_gateway_id    = var.transit_gateway_id
  type                  = "ipsec.1"
  static_routes_only    = false        # BGP
  tunnel_bandwidth      = "standard"   # "large" for up to 5 Gbps per tunnel
  preshared_key_storage = "SecretsManager"

  tunnel1_ike_versions                 = ["ikev2"]
  tunnel1_phase1_encryption_algorithms = ["AES256"]
  tunnel1_phase1_integrity_algorithms  = ["SHA2-256"]
  tunnel1_phase1_dh_group_numbers      = [14, 19, 20]
  tunnel1_phase2_encryption_algorithms = ["AES256"]
  tunnel1_phase2_integrity_algorithms  = ["SHA2-256"]
  tunnel1_phase2_dh_group_numbers      = [14, 19, 20]
  tunnel1_dpd_timeout_action           = "restart"
  tunnel1_startup_action               = "start"

  tunnel1_log_options {
    cloudwatch_log_options {
      log_enabled       = true
      log_group_arn     = aws_cloudwatch_log_group.vpn.arn
      log_output_format = "json"
    }
  }

  tunnel2_ike_versions                 = ["ikev2"]
  tunnel2_phase1_encryption_algorithms = ["AES256"]
  tunnel2_phase1_integrity_algorithms  = ["SHA2-256"]
  tunnel2_phase1_dh_group_numbers      = [14, 19, 20]
  tunnel2_phase2_encryption_algorithms = ["AES256"]
  tunnel2_phase2_integrity_algorithms  = ["SHA2-256"]
  tunnel2_phase2_dh_group_numbers      = [14, 19, 20]
  tunnel2_dpd_timeout_action           = "restart"
  tunnel2_startup_action               = "start"

  tunnel2_log_options {
    cloudwatch_log_options {
      log_enabled       = true
      log_group_arn     = aws_cloudwatch_log_group.vpn.arn
      log_output_format = "json"
    }
  }

  tags = {
    Name = "vpn-dc1"
  }
}
```

#### Console steps {#console-create-vpn-tgw}

1. Open the Amazon VPC console at https://console.aws.amazon.com/vpc/ and choose Asia Pacific (Hong Kong) ap-east-1 in the Region selector.
2. Choose **Customer gateways**, then **Create customer gateway**. For **Name tag**, enter `dc1-fw-01`. For **BGP ASN**, enter `65010`. For **IP address type**, choose IPv4, and for **IP address**, enter `203.0.113.10`. For **Device**, enter `dc1-fw-01`. Choose **Create customer gateway**.
3. Open the CloudWatch console at https://console.aws.amazon.com/cloudwatch/ in ap-east-1. Choose **Log Management**, then **Actions**, **Create log group**. Enter `/aws/vendedlogs/vpn/dc1` and choose **Create log group**. In the **Retention** column of the new log group, choose the current setting, such as **Never expire**. In **Retention setting**, for **Expire events after**, choose 30 days and choose **Save**.
4. Back in the VPC console, choose **Site-to-Site VPN connections**, then **Create VPN connection**.
5. For **Name tag**, enter `vpn-dc1`. For **Target gateway type**, choose **Transit gateway** and choose your transit gateway.
6. For **Customer gateway**, choose **Existing**, then choose `dc1-fw-01` from **Customer gateway ID**.
7. For **Routing options**, choose **Dynamic (requires BGP)**.
8. For the pre-shared key storage type, choose **Secrets Manager**.
9. For **Tunnel inside IP version**, choose **IPv4**. For **Outside IP address type**, keep **PublicIpv4**.
10. Under **Tunnel options**, choose **Edit tunnel options** for each tunnel. Restrict the IKE version to IKEv2, the phase 1 and phase 2 encryption to AES256, the integrity algorithms to SHA2-256, and the DH groups to 14, 19, and 20. Set the DPD timeout action to restart and the startup action to start. The official console procedure does not list the field names in this panel (not verified against the current console).
11. In the same tunnel options, use the **VPN logging** options to send the tunnel activity log of both tunnels to `/aws/vendedlogs/vpn/dc1` in **json** format.
12. Keep the standard tunnel bandwidth. The console field for large bandwidth tunnels is not covered here (not verified against the current console).
13. Choose **Create VPN connection**. Creation can take a few minutes. The VPN attachment on the transit gateway is created with the connection.

To change tunnel options or logging later, select the connection, choose **Actions**, **Modify VPN tunnel options**, and pick one tunnel under **VPN tunnel outside IP address**. Change one tunnel at a time, because the change interrupts that tunnel for several minutes. If Terraform manages the connection, make these changes in code instead, or the next `terraform apply` reverts them.

### 4. Wire the VPN attachment into the transit gateway route tables

When the transit gateway has default association and propagation disabled (recommended), associate and propagate the VPN attachment explicitly.

```hcl
resource "aws_ec2_transit_gateway_route_table_association" "dc1" {
  transit_gateway_attachment_id  = aws_vpn_connection.dc1.transit_gateway_attachment_id
  transit_gateway_route_table_id = var.onprem_route_table_id
}

# Prod VPCs learn the on-premises prefixes that dc1 advertises over BGP
resource "aws_ec2_transit_gateway_route_table_propagation" "dc1_to_prod" {
  transit_gateway_attachment_id  = aws_vpn_connection.dc1.transit_gateway_attachment_id
  transit_gateway_route_table_id = var.prod_route_table_id
}
```

Then make sure the VPC subnet route tables send on-premises CIDRs (for example 10.100.0.0/16) to the transit gateway.

#### Console steps {#console-tgw-vpn-association}

1. In the Amazon VPC console in ap-east-1, choose **Transit Gateway Attachments** and find the attachment whose resource is `vpn-dc1`.
2. Choose **Transit Gateway Route Tables** and select the on-premises route table. On the **Associations** tab, choose **Create association**, choose the VPN attachment, and choose **Create association**.
3. Select the prod route table and choose **Actions**, **Create propagation**. Choose the VPN attachment and choose **Create propagation**.
4. Choose **Route tables** and select a VPC subnet route table. On the **Routes** tab, choose **Edit routes**, then **Add route**. For **Destination**, enter `10.100.0.0/16`. For **Target**, choose your transit gateway. Choose **Save changes**.
5. After BGP comes up, select the prod transit gateway route table and check that the on-premises prefixes appear as propagated routes.

### 5. Alternative: a single VPC with a virtual private gateway and static routes

Use this only for one VPC, or when the device cannot run BGP.

```hcl
variable "vpc_id" {
  type = string
}

variable "private_route_table_id" {
  type = string
}

resource "aws_vpn_gateway" "this" {
  vpc_id          = var.vpc_id
  amazon_side_asn = 64512

  tags = {
    Name = "vgw-prod"
  }
}

resource "aws_vpn_connection" "static" {
  vpn_gateway_id      = aws_vpn_gateway.this.id
  customer_gateway_id = aws_customer_gateway.dc1.id
  type                = "ipsec.1"
  static_routes_only  = true
}

resource "aws_vpn_connection_route" "onprem" {
  vpn_connection_id      = aws_vpn_connection.static.id
  destination_cidr_block = "10.100.0.0/16"
}

resource "aws_vpn_gateway_route_propagation" "private" {
  vpn_gateway_id = aws_vpn_gateway.this.id
  route_table_id = var.private_route_table_id
}
```

#### Console steps {#console-vgw-static}

1. In the Amazon VPC console in ap-east-1, choose **Virtual private gateways**, then **Create virtual private gateway**.
2. For **Name tag**, enter `vgw-prod`. For **Autonomous System Number (ASN)**, choose **Custom ASN** and enter `64512`. Choose **Create virtual private gateway**.
3. Select `vgw-prod` and choose **Actions**, **Attach to VPC**. For **Available VPCs**, choose your VPC, then choose **Attach to VPC**.
4. Choose **Site-to-Site VPN connections**, then **Create VPN connection**. For **Target gateway type**, choose **Virtual private gateway** and choose `vgw-prod`. For **Customer gateway**, choose **Existing** and choose `dc1-fw-01`.
5. For **Routing options**, choose **Static**. For **Static IP Prefixes**, enter `10.100.0.0/16`. Choose **Create VPN connection**.
6. Choose **Route tables** and select the private route table. On the **Route propagation** tab, choose **Edit route propagation**. Select **Propagate** for `vgw-prod` and choose **Save**.
7. After a tunnel is up, check that the private route table shows 10.100.0.0/16 with `vgw-prod` as the target.

### 6. Configure the on-premises device

AWS publishes sample configurations for many vendors. Download one from the console (VPN connection, Download configuration) or with the CLI:

```bash
# List supported device types and note the VpnConnectionDeviceTypeId
aws ec2 get-vpn-connection-device-types --region ap-east-1

# Download the sample configuration for your connection
aws ec2 get-vpn-connection-device-sample-configuration \
  --vpn-connection-id vpn-0123456789abcdef0 \
  --vpn-connection-device-type-id 1a2b3c4d \
  --internet-key-exchange-version ikev2 \
  --region ap-east-1 \
  --query VpnConnectionDeviceSampleConfiguration \
  --output text > dc1-vpn-config.txt
```

The sample includes the tunnel outside IPs, inside /30 addresses, and BGP neighbors. If you set custom tunnel options, edit the sample so the proposals match exactly.

#### Console steps {#console-download-config}

1. In the Amazon VPC console in ap-east-1, choose **Site-to-Site VPN connections** and select `vpn-dc1`.
2. Choose **Download configuration**.
3. Select the **Vendor**, **Platform**, **Software**, and **IKE version** of your device. If your device is not listed, choose **Generic**.
4. Choose **Download**.
5. Edit the file so its proposals match your tunnel options. The sample specifies AES128, SHA1, and DH group 2 in most Regions. The file also contains the pre-shared keys, so store it as a secret.

### 7. Verify

```bash
aws ec2 describe-vpn-connections \
  --vpn-connection-ids vpn-0123456789abcdef0 \
  --query "VpnConnections[0].VgwTelemetry[].{ip:OutsideIpAddress,status:Status,routes:AcceptedRouteCount,msg:StatusMessage}" \
  --region ap-east-1
```

Both tunnels should show `UP` and, for BGP, a non-zero accepted route count. Then test end to end from an on-premises host to an instance in the VPC, with security groups and network ACLs allowing ICMP.

#### Console steps {#console-verify-vpn}

1. In the Amazon VPC console in ap-east-1, choose **Site-to-Site VPN connections** and select `vpn-dc1`. Check that both tunnels show the status `Up` in the tunnel details (not verified against the current console).
2. Open the CloudWatch console in ap-east-1. Choose **Metrics**, **All metrics**, then the **VPN** namespace and **VPN Tunnel Metrics**. Check that `TunnelState` is 1 for both tunnel IP addresses.
3. For BGP on a transit gateway, select the transit gateway route table that receives the propagation and check that the on-premises prefixes are present.

## Quotas and limits

Values per Region per account, as documented in December 2026.

| Item | Value | Adjustable |
| --- | --- | --- |
| Customer gateways | 50 | Yes |
| Virtual private gateways | 5 | Yes |
| Site-to-Site VPN connections | 50 | Yes |
| VPN connections per virtual private gateway | 10 | Yes |
| Accelerated VPN connections | 10 | Yes |
| Large bandwidth tunnel connections | 50 | Yes |
| Dynamic routes from customer gateway to VGW | 100 | No |
| Routes from VGW to customer gateway | 1,000 | No |
| Dynamic routes from customer gateway to transit gateway | 1,000 | No |
| Routes from transit gateway to customer gateway | 5,000 | No |
| Static routes for a VPN connection on a VGW | 100 | No |
| Bandwidth per standard tunnel | Up to 1.25 Gbps, 140,000 packets per second | No |
| Bandwidth per large bandwidth tunnel | Up to 5 Gbps, 400,000 packets per second | No |
| Maximum MTU / MSS | 1,446 bytes / 1,406 bytes | No |

Other limits: jumbo frames and path MTU discovery are not supported; connections on a virtual private gateway do not support IPv6; and a single connection carries either IPv4 or IPv6 inner traffic, not both.

## Cost notes

Site-to-Site VPN is billed per VPN connection-hour (a partial hour is billed as a full hour) plus standard data transfer out from AWS. Additional charges can apply:

- Large bandwidth tunnel connections have a higher hourly rate.
- Accelerated VPN adds hourly charges for the two managed accelerators and Global Accelerator data transfer premium.
- Public IPv4 address charges apply to the tunnel outside IPs.
- On a transit gateway, the VPN attachment is billed per attachment-hour and per GB processed, on top of the VPN charge.
- CloudWatch Logs ingestion and storage for tunnel logs.

See the AWS VPN pricing page for the current rates in ap-east-1 and ap-southeast-1. A connection you forgot to delete keeps billing even when both tunnels are down.

## Security best practices

- Restrict tunnel options to IKEv2, AES256 or AES256-GCM-16, SHA2, and DH groups 14 or higher. Remove the weak defaults.
- Store pre-shared keys in AWS Secrets Manager, or use certificate authentication with AWS Private Certificate Authority.
- Never commit pre-shared keys to Terraform code or state in plain text; if you set them, mark them sensitive and protect the state backend.
- Filter what the transit gateway or VGW learns: only propagate on-premises routes into the route tables that need them.
- Apply security groups and network ACLs to workload subnets; the VPN does not filter traffic.
- Limit IAM permissions such as `ec2:ModifyVpnTunnelOptions`, `ec2:DeleteVpnConnection`, and `ec2:GetVpnConnectionDeviceSampleConfiguration` (the sample contains the keys).
- Turn on tunnel logging and keep the logs in a central account.

## Monitoring

CloudWatch publishes Site-to-Site VPN metrics in the `AWS/VPN` namespace, retained for 15 months.

| Metric | Meaning |
| --- | --- |
| `TunnelState` | 1 when the tunnel is up (static) or BGP is established (dynamic), 0 otherwise. For the `VpnId` dimension, a value between 0 and 1 means at least one tunnel is not up. |
| `TunnelDataIn` | Bytes received from your side through the tunnel. |
| `TunnelDataOut` | Bytes sent to your side through the tunnel. |

Dimensions are `VpnId` and `TunnelIpAddress`. A useful alarm fires when the minimum `TunnelState` for a connection drops below 1, because that means you have lost redundancy even if traffic still flows.

```hcl
resource "aws_cloudwatch_metric_alarm" "dc1_tunnel_down" {
  alarm_name          = "vpn-dc1-tunnel-down"
  namespace           = "AWS/VPN"
  metric_name         = "TunnelState"
  dimensions          = { VpnId = aws_vpn_connection.dc1.id }
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_description   = "At least one tunnel of vpn-dc1 is down"
}
```

Tunnel logs in CloudWatch Logs show IKE negotiation, IPsec SA, DPD, and BGP events. There is no extra Site-to-Site VPN charge for logging; CloudWatch Logs charges apply. Also enable AWS Health notifications for tunnel endpoint maintenance.

### Console steps {#console-tunnel-alarm}

1. Open the CloudWatch console at https://console.aws.amazon.com/cloudwatch/ in ap-east-1.
2. In the navigation pane, expand **Alarms** and choose **All alarms**. Choose **Create alarm**, then **Select metric**.
3. Choose **VPN**, then **VPN Connection Metrics**. Select `vpn-dc1` and the **TunnelState** metric, then choose **Select metric**.
4. For **Statistic**, choose **Minimum**. For **Period**, choose 5 minutes.
5. For **Whenever**, choose **Lower/Equal** and enter `0.5`. For this metric the connection value is 0, 0.5, or 1, so this matches the Terraform threshold of less than 1.
6. Under **Additional configuration**, set **Datapoints to alarm** to 2 out of 2. Treat missing data as breaching (not verified against the current console).
7. Choose **Next**. Under **Select an SNS topic**, choose an existing list or **New list**, then choose **Next**.
8. Enter `vpn-dc1-tunnel-down` as the alarm name and `At least one tunnel of vpn-dc1 is down` as the description. Choose **Next**.
9. Check the settings and choose **Create alarm**.

## Failover testing

Test failover before production traffic depends on the connection, and repeat it after device changes.

1. Confirm both tunnels are up and BGP routes are learned on both.
2. Start a continuous test (for example ping or a long-running TCP transfer) from on-premises to an instance in the VPC.
3. Bring down tunnel 1 on your device (shut the tunnel interface or clear its IKE and IPsec security associations).
4. Watch `TunnelState` drop to 0.5 for the connection and confirm traffic continues on tunnel 2 with only brief loss.
5. Restore tunnel 1, then repeat for tunnel 2 and for the second customer gateway device.

AWS periodically replaces tunnel endpoints as part of managed maintenance, which is why both tunnels must be configured. With tunnel endpoint lifecycle control turned on, you can accept a pending replacement at a time you choose, for example with `aws ec2 replace-vpn-tunnel --apply-pending-maintenance`, which is also a realistic failover test.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| Phase 1 (IKE) does not come up | IKE version, encryption, integrity, or DH group mismatch; wrong pre-shared key; wrong peer IP | Tunnel logs for the rejected proposal; device proposals versus tunnel options; UDP 500 and 4500 allowed through on-premises firewalls |
| Phase 1 up, phase 2 (IPsec) fails | Phase 2 proposal or PFS group mismatch; policy-based device negotiating more than one SA pair | Use one traffic selector pair per tunnel (0.0.0.0/0 or a summarized range) as in the sample; match phase 2 DH groups |
| Tunnel flaps every few minutes | DPD timeout too aggressive, unstable internet, or NAT changing the source port | DPD settings on both sides; device logs; consider accelerated VPN |
| Tunnel up but BGP down | Wrong inside /30 addresses, ASN mismatch, firewall blocking TCP 179 inside the tunnel | BGP neighbor config from the sample; inside CIDRs |
| BGP up but no traffic | Missing VPC route or transit gateway route, route not propagated, security group or network ACL blocking | Subnet route tables; transit gateway route table association and propagation; security groups |
| Some subnets unreachable | Overlapping CIDRs between on-premises and VPCs | Re-address or use NAT; with overlapping prefixes the most specific route wins, which is rarely what you want |
| One-way traffic or random drops | Asymmetric routing: traffic leaves on one tunnel and returns on the other through a stateful firewall | Use AS path prepending or MED to prefer one tunnel, or enable asymmetric routing support on the firewall |
| Small packets work, large transfers hang | MTU or MSS problem; packets over 1,446 bytes with DF set are dropped | Clamp TCP MSS on the device (1,406 bytes or lower depending on algorithms); fragment before encryption |
| Throughput stuck near 1.25 Gbps | Single standard tunnel limit, or single flow | Large bandwidth tunnels; ECMP across tunnels; more parallel flows |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Configuring only one tunnel | AWS maintenance takes your only tunnel down | Configure and monitor both tunnels |
| One customer gateway device | A device failure means a full outage | Use two devices and two connections |
| Static routing on a transit gateway | No ECMP and slower failover | Use BGP |
| Leaving default tunnel options | Weak algorithms such as SHA1 and DH group 2 stay allowed | Restrict options explicitly |
| Expecting more than 1.25 Gbps from a standard tunnel | Throughput plateaus | Use large bandwidth tunnels or ECMP |
| Overlapping CIDRs | Routes conflict and traffic disappears | Plan IP addressing up front |
| Forgetting MSS clamping | Large packets are dropped silently | Clamp MSS on the device |
| Choosing a VGW for many VPCs | One VGW serves one VPC | Use a transit gateway |

## Production checklist

- [ ] Two customer gateway devices, each with a VPN connection, all four tunnels up.
- [ ] BGP on every connection; ECMP enabled on the transit gateway if you want active/active.
- [ ] Tunnel options restricted to IKEv2, AES256, SHA2, DH group 14 or higher.
- [ ] Pre-shared keys in Secrets Manager or certificate authentication in use.
- [ ] Non-overlapping CIDRs documented for on-premises and every VPC.
- [ ] Transit gateway route table association and propagation reviewed.
- [ ] TCP MSS clamping configured on the devices.
- [ ] Tunnel logs enabled and CloudWatch alarm on `TunnelState` in place.
- [ ] AWS Health notifications routed to the network team.
- [ ] Failover tested for each tunnel and each device.
- [ ] Quotas checked for the planned number of connections and routes.
- [ ] Cost reviewed against the VPN and Transit Gateway pricing pages.

## References

- [What is AWS Site-to-Site VPN?](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPC_VPN.html)
- [How AWS Site-to-Site VPN works](https://docs.aws.amazon.com/vpn/latest/s2svpn/how_it_works.html)
- [Tunnel options for your Site-to-Site VPN connection](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNTunnels.html)
- [Site-to-Site VPN routing options](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNRoutingTypes.html)
- [Static and dynamic routing](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-static-dynamic.html)
- [Accelerated Site-to-Site VPN connections](https://docs.aws.amazon.com/vpn/latest/s2svpn/accelerated-vpn.html)
- [Private IP Site-to-Site VPN with Direct Connect](https://docs.aws.amazon.com/vpn/latest/s2svpn/private-ip-dx.html)
- [Site-to-Site VPN quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html)
- [Monitoring with Amazon CloudWatch](https://docs.aws.amazon.com/vpn/latest/s2svpn/monitoring-cloudwatch-vpn.html)
- [Site-to-Site VPN logs](https://docs.aws.amazon.com/vpn/latest/s2svpn/monitoring-logs.html)
- [Redundant Site-to-Site VPN connections](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-redundant-connection.html)
- [Best practices for a customer gateway device](https://docs.aws.amazon.com/vpn/latest/s2svpn/cgw-best-practice.html)
- [Tunnel endpoint lifecycle control](https://docs.aws.amazon.com/vpn/latest/s2svpn/tunnel-endpoint-lifecycle.html)
- [Troubleshooting your customer gateway device](https://docs.aws.amazon.com/vpn/latest/s2svpn/Troubleshooting.html)
- [AWS VPN pricing](https://aws.amazon.com/vpn/pricing/)
- [AWS VPN FAQs](https://aws.amazon.com/vpn/faqs/)
- [What is AWS Direct Connect?](https://docs.aws.amazon.com/directconnect/latest/UserGuide/Welcome.html)
- [What is AWS Client VPN?](https://docs.aws.amazon.com/vpn/latest/clientvpn-admin/what-is.html)
- [Enable or disable AWS Regions in your account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [get-vpn-connection-device-sample-configuration (AWS CLI)](https://docs.aws.amazon.com/cli/latest/reference/ec2/get-vpn-connection-device-sample-configuration.html)
- [Get started with AWS Site-to-Site VPN](https://docs.aws.amazon.com/vpn/latest/s2svpn/SetUpVPNConnections.html)
- [Modify AWS Site-to-Site VPN tunnel options](https://docs.aws.amazon.com/vpn/latest/s2svpn/modify-vpn-tunnel-options.html)
- [Enable AWS Site-to-Site VPN logs](https://docs.aws.amazon.com/vpn/latest/s2svpn/enable-logs.html)
- [Create Amazon CloudWatch alarms to monitor AWS Site-to-Site VPN tunnels](https://docs.aws.amazon.com/vpn/latest/s2svpn/creating-alarms-vpn.html)
- [View Amazon CloudWatch Logs metrics for AWS Site-to-Site VPN](https://docs.aws.amazon.com/vpn/latest/s2svpn/viewing-metrics.html)
- [Working with log groups and log streams](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html)
- [AWS Site-to-Site VPN attachments in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-vpn-attachments.html)
- [Associate a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/associate-tgw-route-table.html)
- [Enable route propagation to a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/enable-tgw-route-propagation.html)
- [Manage subnet route tables](https://docs.aws.amazon.com/vpc/latest/userguide/WorkWithRouteTables.html)
- [Terraform aws_vpn_connection resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/vpn_connection)
