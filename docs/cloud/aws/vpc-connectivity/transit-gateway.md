---
sidebar_position: 3
description: How to design and run AWS Transit Gateway as a Regional network hub, with segmentation, centralized egress and inspection, inter-Region peering, sharing, monitoring, and Terraform examples.
author: ShigureDD
tags:
  - AWS
  - Networking
  - Transit Gateway
  - Hybrid Connectivity
keywords:
  - AWS Transit Gateway
  - hub and spoke
  - transit gateway route table
  - appliance mode
  - centralized egress
  - AWS Network Firewall
  - inter-Region peering
  - AWS RAM
  - AWS Cloud WAN
  - Terraform
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS Transit Gateway

AWS Transit Gateway is a Regional virtual router that connects VPCs, VPN connections, Direct Connect gateways, SD-WAN appliances, and other transit gateways through one hub. Instead of a mesh of VPC peering connections, every network attaches once to the transit gateway, and route tables on the transit gateway decide who can talk to whom.

This page covers the building blocks, segmentation with route tables, centralized egress and inspection, inter-Region peering between ap-east-1 and ap-southeast-1, sharing across accounts, monitoring, cost, and a Terraform setup. For VPC fundamentals see [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc), for on-premises connectivity see [AWS Site-to-Site VPN](/docs/cloud/aws/vpc-connectivity/site-to-site-vpn), and for administrative access patterns see [Bastion hosts](/docs/cloud/aws/vpc-connectivity/bastion).

Checked against the official docs in December 2026.

## When to use it

- You have more than a handful of VPCs, or VPCs in several accounts, that need to reach each other or shared services.
- You want one place to attach on-premises connectivity (Site-to-Site VPN or Direct Connect) and reach every VPC.
- You need segmentation, such as prod and non-prod isolated from each other but both reaching shared services.
- You want centralized internet egress or centralized traffic inspection.
- You need more VPN throughput through ECMP, or large bandwidth VPN tunnels.

## When not to use it

- You have two or three VPCs that rarely change. VPC peering is simpler and has no per-GB processing charge.
- You only need to expose a single service to other VPCs. AWS PrivateLink exposes the service without routing whole networks.
- You run a large global network across many Regions and want policy-driven segmentation managed in one place. Evaluate AWS Cloud WAN (see the comparison below).
- Your VPC CIDRs overlap and you cannot re-address. A transit gateway routes by destination prefix; overlapping networks need NAT or PrivateLink.

## How it works

### Attachments

An attachment connects a resource to the transit gateway. Each attachment is both a source and a destination of traffic.

| Attachment type | Use |
| --- | --- |
| VPC | Connects a VPC through one subnet per Availability Zone. |
| VPN | Site-to-Site VPN connection terminating on the transit gateway. |
| Direct Connect gateway | Connects Direct Connect through a transit virtual interface. |
| Peering | Connects to another transit gateway, in the same or another Region or account. |
| Connect | GRE tunnels with BGP to SD-WAN or virtual appliances, running over a VPC or Direct Connect attachment. |
| Network function | Connects AWS Network Firewall or Gateway Load Balancer directly to the transit gateway. |

Other attachment types exist, such as VPN Concentrator and Client VPN endpoint attachments. One VPC can have only one attachment to a given transit gateway.

### VPC attachments and Availability Zones

When you attach a VPC, you choose one subnet in each Availability Zone. The transit gateway places a network interface in each subnet, using one IP address. Resources in an Availability Zone can reach the transit gateway only if the attachment has a subnet in that same zone, so include every zone your workloads use.

AWS recommends a dedicated small subnet (for example a /28) per Availability Zone for the attachment, with an open network ACL, and applying filtering on the workload subnets instead.

### Route tables, association, and propagation

- Every attachment is associated with exactly one transit gateway route table. The associated table decides where traffic coming from that attachment goes.
- An attachment can propagate its routes into one or more route tables. Propagation adds the VPC CIDRs, or the BGP routes from VPN, Direct Connect, and Connect attachments.
- You can add static routes, including blackhole routes that drop traffic to a prefix.
- If you keep the defaults, a default route table is created and every attachment is associated with it and propagates to it, which gives a flat any-to-any network. For segmentation, disable default association and propagation and manage route tables explicitly.
- Propagated routes cannot be filtered; control them by choosing which route tables an attachment propagates into.

Route evaluation, in short: the most specific prefix wins. For the same prefix, static routes beat propagated routes, and among propagated routes VPC routes are preferred over Direct Connect gateway routes, which are preferred over Connect and then VPN routes. The full order is in the route table documentation.

VPC route tables still need routes that point to the transit gateway; the transit gateway does not change VPC routing for you.

### MTU and ECMP

- Maximum MTU is 8,500 bytes for VPC, Direct Connect, Connect, and peering attachments, and 1,500 bytes for VPN attachments.
- ECMP works for VPN attachments (when VPN ECMP support is enabled), Connect attachments, and Direct Connect gateway attachments. It is not supported for VPC or peering attachments, and not across different attachment types.

## Architecture

The following design uses one transit gateway in ap-east-1 with separate route tables for prod, non-prod, shared services, and the egress and inspection path, plus a peering attachment to a transit gateway in ap-southeast-1.

```mermaid
flowchart LR
  ONPREM["On-premises<br/>10.100.0.0/16"] -- "Site-to-Site VPN" --> TGW
  subgraph HK["ap-east-1"]
    TGW(("Transit gateway<br/>ASN 64600"))
    PROD["Prod VPC<br/>10.10.0.0/16"]
    NONPROD["Non-prod VPC<br/>10.30.0.0/16"]
    SHARED["Shared services VPC<br/>10.20.0.0/16"]
    INSPECT["Inspection<br/>AWS Network Firewall"]
    EGRESS["Egress VPC<br/>NAT gateways"]
  end
  subgraph SG["ap-southeast-1"]
    TGW2(("Transit gateway<br/>ASN 64601"))
    DR["DR VPC<br/>10.64.0.0/16"]
  end
  PROD --- TGW
  NONPROD --- TGW
  SHARED --- TGW
  TGW --> INSPECT --> EGRESS --> INTERNET["Internet"]
  TGW -- "Peering, static routes" --- TGW2
  TGW2 --- DR
```

## Segmentation design

A common pattern uses five route tables:

| Route table | Associated attachments | Propagations and static routes |
| --- | --- | --- |
| prod | Prod VPCs | Shared services, on-premises VPN; 0.0.0.0/0 to inspection or egress; blackhole 10.30.0.0/16 (non-prod) |
| non-prod | Non-prod VPCs | Shared services; 0.0.0.0/0 to inspection or egress; blackhole 10.10.0.0/16 (prod) |
| shared | Shared services VPC | Prod, non-prod, on-premises VPN |
| on-prem | VPN and Direct Connect gateway attachments | Prod, shared services |
| egress-inspection | Inspection or egress VPC attachment | Prod, non-prod, shared services (so traffic returns to each spoke) |

Not propagating prod and non-prod into each other's route table is not enough on its own. Both send 0.0.0.0/0 to the inspection or egress attachment, and the egress-inspection route table knows every spoke CIDR, so prod to non-prod traffic would hairpin through the egress or inspection VPC and come back to the other spoke. The blackhole routes are the primary isolation control: the more specific blackhole prefix wins over 0.0.0.0/0 and the transit gateway drops the traffic. If you inspect east-west traffic instead, enforce the isolation with firewall rules in the inspection VPC as well.

## Centralized egress

Instead of a NAT gateway in every VPC, spoke VPCs send 0.0.0.0/0 to the transit gateway, and the transit gateway sends it to an egress VPC that has NAT gateways and an internet gateway.

- In the egress VPC, the transit gateway attachment subnets route 0.0.0.0/0 to a NAT gateway in the same Availability Zone, and the public subnets route the spoke CIDRs back to the transit gateway.
- Keep NAT gateways in every Availability Zone you use to avoid cross-zone dependencies.
- Centralized egress reduces the number of NAT gateways, but every byte now also incurs transit gateway data processing. Compare both costs for your traffic volume before you commit.
- Interface VPC endpoints can be centralized in the shared services VPC in the same way, using Route 53 private hosted zones for DNS.

## Centralized inspection with appliance mode and AWS Network Firewall

To inspect east-west (VPC to VPC) or north-south (internet) traffic, route it through firewalls attached to the transit gateway.

- **Network Firewall network function attachment.** AWS Network Firewall can attach directly to a transit gateway. AWS provisions the firewall endpoints in a service-managed VPC and creates the attachment with appliance mode enabled, so you do not manage an inspection VPC. You send traffic to it with static transit gateway routes.
- **Inspection VPC.** Alternatively, deploy Network Firewall endpoints, or third-party appliances behind Gateway Load Balancer, in your own inspection VPC attached to the transit gateway.
- **Appliance mode.** For an inspection VPC, enable appliance mode on its VPC attachment. Without it, the transit gateway may send the two directions of a flow to appliances in different Availability Zones, and stateful firewalls drop the return traffic. Appliance mode keeps a flow on the same Availability Zone attachment for its lifetime.

Typical routing: spoke route tables send 0.0.0.0/0 (and, for east-west inspection, the other spoke CIDRs) to the inspection attachment; the inspection attachment's route table has the spoke routes propagated so traffic returns to the right VPC after inspection.

## Inter-Region peering: ap-east-1 to ap-southeast-1

Transit gateway peering connects two transit gateways, in the same or different Regions and accounts.

- Peering attachments support static routes only. Add static routes in each side's route tables pointing to the peering attachment.
- The accepter side must accept the peering attachment.
- Use a unique ASN for each transit gateway.
- Inter-Region peering traffic is encrypted with AES-256 at the virtual network layer as it travels between Regions.
- Peering does not support resolving public or private IPv4 DNS host names to private IPv4 addresses across the peering by using the Route 53 Resolver in the other Region; plan DNS separately (for example Route 53 Resolver endpoints and forwarding rules).
- Peering to an opt-in Region such as ap-east-1 works when the accepter account has opted in to that Region.

## Sharing with AWS RAM

Create the transit gateway in a central network account and share it with other accounts or your whole organization through AWS Resource Access Manager. Spoke accounts then create VPC attachments to the shared transit gateway.

- Keep `auto_accept_shared_attachments` disabled so the network account approves each attachment, or enable it deliberately if a pipeline controls who can attach.
- Route tables stay in the owner account; an account that the transit gateway is shared with cannot create, modify, or delete its route tables.
- The VPC owner pays the hourly charge for its VPC attachment.

## AWS Cloud WAN as an alternative

AWS Cloud WAN builds a global network from a central network policy: you define segments and Regions, and Cloud WAN creates and connects the core network edges for you, with routing between Regions driven by the policy.

| Choose Transit Gateway when | Choose Cloud WAN when |
| --- | --- |
| You operate in one or a few Regions | You operate in many Regions and want one policy for all of them |
| You want fine-grained control of each route table | You want segments defined declaratively and managed centrally |
| You need a Region where Cloud WAN is not available | All your Regions are supported by Cloud WAN |
| Static inter-Region routing is acceptable | You want inter-Region routing handled by the network policy instead of static routes |

At the time of writing, the Cloud WAN Region list includes ap-southeast-1 but does not list ap-east-1 (Hong Kong). For workloads in Hong Kong, check the current Cloud WAN Region list before you plan a design around it. The Azure equivalent of Transit Gateway is a hub VNet or Azure Virtual WAN hub.

## Region availability

| Region | Transit Gateway | Inter-Region peering | Connect | AWS Cloud WAN |
| --- | --- | --- | --- | --- |
| ap-east-1 (Hong Kong) | Available | Available | Available | Not listed |
| ap-southeast-1 (Singapore) | Available | Available | Available | Available |

ap-east-1 is an opt-in Region: enable it for the account before you create resources there. Feature availability in other Regions is not verified on this page.

## Step-by-step setup with Terraform

The examples below are illustrative. Replace placeholder IDs and CIDRs, run `terraform plan`, and review the plan before you apply anything.

### 1. Prerequisites

- A central network account, with ap-east-1 enabled (and ap-southeast-1 if you peer).
- Non-overlapping VPC CIDRs. In these examples: prod 10.10.0.0/16, shared services 10.20.0.0/16, non-prod 10.30.0.0/16, ap-southeast-1 10.64.0.0/16.
- A dedicated /28 attachment subnet in each Availability Zone of each VPC.

### 2. Provider and the transit gateway

Disable default route table association and propagation so that no attachment lands in a flat routing domain by accident.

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

provider "aws" {
  alias  = "sg"
  region = "ap-southeast-1"
}

variable "prod_vpc_id" { type = string }
variable "prod_tgw_subnet_ids" { type = list(string) }     # one /28 per AZ
variable "shared_vpc_id" { type = string }
variable "shared_tgw_subnet_ids" { type = list(string) }   # one /28 per AZ
variable "organization_arn" {
  type    = string
  default = "arn:aws:organizations::111122223333:organization/o-exampleorgid"
}

resource "aws_ec2_transit_gateway" "hub" {
  description                     = "Hong Kong network hub"
  amazon_side_asn                 = 64600
  default_route_table_association = "disable"
  default_route_table_propagation = "disable"
  auto_accept_shared_attachments  = "disable"
  dns_support                     = "enable"
  vpn_ecmp_support                = "enable"

  tags = {
    Name = "tgw-hk-hub"
  }
}
```

#### Console steps {#console-create-tgw}

1. Open the Amazon VPC console at https://console.aws.amazon.com/vpc/ and choose Asia Pacific (Hong Kong) ap-east-1 in the Region selector.
2. In the navigation pane, choose **Transit Gateways**, then choose **Create transit gateway**.
3. For **Name tag**, enter `tgw-hk-hub`. For **Description**, enter `Hong Kong network hub`.
4. For **Amazon side Autonomous System Number (ASN)**, enter `64600`.
5. Keep **DNS support** and **VPN ECMP support** selected.
6. Clear **Default route table association** and **Default route table propagation**. The console selects both by default, so a transit gateway created with the defaults gives the flat any-to-any network described above.
7. Under **Configure cross-account sharing options**, keep **Auto accept shared attachments** cleared.
8. Choose **Create transit gateway**. The state starts as `pending`. Wait until it is `available`.

If Terraform manages this transit gateway, use the console only to inspect it. A setting changed in the console shows up as drift in the next `terraform plan` and is reverted on apply.

### 3. VPC attachments

```hcl
resource "aws_ec2_transit_gateway_vpc_attachment" "prod" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  vpc_id             = var.prod_vpc_id
  subnet_ids         = var.prod_tgw_subnet_ids

  transit_gateway_default_route_table_association = false
  transit_gateway_default_route_table_propagation = false

  tags = {
    Name = "tgw-attach-prod"
  }
}

resource "aws_ec2_transit_gateway_vpc_attachment" "shared" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  vpc_id             = var.shared_vpc_id
  subnet_ids         = var.shared_tgw_subnet_ids

  transit_gateway_default_route_table_association = false
  transit_gateway_default_route_table_propagation = false

  tags = {
    Name = "tgw-attach-shared"
  }
}
```

For an inspection or egress VPC attachment, add `appliance_mode_support = "enable"`.

#### Console steps {#console-create-tgw-vpc-attachment}

1. In the Amazon VPC console in ap-east-1, choose **Transit Gateway Attachments** in the navigation pane, then choose **Create transit gateway attachment**.
2. For **Name tag**, enter `tgw-attach-prod`.
3. For **Transit gateway ID**, choose the ID of `tgw-hk-hub`.
4. For **Attachment type**, choose **VPC**.
5. Keep **DNS Support** selected. Select **Appliance mode support** only for an inspection or egress VPC attachment.
6. For **VPC ID**, choose the prod VPC. For **Subnet IDs**, select the dedicated /28 attachment subnet in each Availability Zone.
7. Choose **Create transit gateway attachment**.
8. Repeat the steps for the shared services VPC with the name `tgw-attach-shared`.
9. Check that both attachments reach the `available` state. Because default association and propagation are off on the transit gateway, the new attachments are not associated with any route table yet.

### 4. Route tables, associations, propagations, and a blackhole route

```hcl
resource "aws_ec2_transit_gateway_route_table" "prod" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  tags               = { Name = "tgw-rt-prod" }
}

resource "aws_ec2_transit_gateway_route_table" "shared" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  tags               = { Name = "tgw-rt-shared" }
}

# Each attachment is associated with exactly one route table
resource "aws_ec2_transit_gateway_route_table_association" "prod" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.prod.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id
}

resource "aws_ec2_transit_gateway_route_table_association" "shared" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.shared.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.shared.id
}

# Prod learns shared services, shared services learns prod
resource "aws_ec2_transit_gateway_route_table_propagation" "shared_to_prod" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.shared.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id
}

resource "aws_ec2_transit_gateway_route_table_propagation" "prod_to_shared" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.prod.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.shared.id
}

# Drop anything from prod towards the non-prod range
resource "aws_ec2_transit_gateway_route" "prod_block_nonprod" {
  destination_cidr_block         = "10.30.0.0/16"
  blackhole                      = true
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id
}
```

In each VPC, add subnet routes for the other networks (for example 10.20.0.0/16 in prod) with the transit gateway as the target, using `aws_route` with `transit_gateway_id`.

#### Console steps {#console-tgw-route-tables}

1. In the Amazon VPC console in ap-east-1, choose **Transit Gateway Route Tables**, then choose **Create transit gateway route table**.
2. For **Name tag**, enter `tgw-rt-prod`. For **Transit gateway ID**, choose `tgw-hk-hub`. Choose **Create transit gateway route table**. Repeat with the name `tgw-rt-shared`.
3. Select `tgw-rt-prod`. On the **Associations** tab, choose **Create association**, choose the `tgw-attach-prod` attachment, and choose **Create association**. Associate `tgw-rt-shared` with `tgw-attach-shared` the same way.
4. Select `tgw-rt-prod` and choose **Actions**, **Create propagation**. On the **Create propagation** page, choose the `tgw-attach-shared` attachment and choose **Create propagation**. Then select `tgw-rt-shared` and create a propagation for `tgw-attach-prod`.
5. Select `tgw-rt-prod` and choose **Actions**, **Create static route**. Enter `10.30.0.0/16` as the CIDR, choose **Blackhole**, and choose **Create static route**.
6. Select `tgw-rt-prod` again and review its associations, propagations, and routes. Expect a propagated route for 10.20.0.0/16 and a blackhole route for 10.30.0.0/16.
7. For the VPC side, choose **Route tables** in the navigation pane and select the route table of the prod workload subnets. On the **Routes** tab, choose **Edit routes**, then **Add route**. For **Destination**, enter `10.20.0.0/16`. For **Target**, choose the transit gateway `tgw-hk-hub`. Choose **Save changes**. Add the return route for 10.10.0.0/16 in the shared services VPC the same way.

### 5. Share the transit gateway with the organization

```hcl
resource "aws_ram_resource_share" "tgw" {
  name                      = "tgw-hk-hub"
  allow_external_principals = false
}

resource "aws_ram_resource_association" "tgw" {
  resource_arn       = aws_ec2_transit_gateway.hub.arn
  resource_share_arn = aws_ram_resource_share.tgw.arn
}

resource "aws_ram_principal_association" "org" {
  principal          = var.organization_arn
  resource_share_arn = aws_ram_resource_share.tgw.arn
}
```

Sharing with an organization requires resource sharing with AWS Organizations to be enabled in AWS RAM.

#### Console steps {#console-share-tgw}

1. In the organization management account, open the AWS RAM console at https://console.aws.amazon.com/ram/home. On the **Settings** page, select **Enable sharing with AWS Organizations** and choose **Save settings**. This is a one-time step.
2. In the network account, open the AWS RAM console and choose Asia Pacific (Hong Kong) ap-east-1 in the Region selector at the upper right.
3. Choose **Create resource share**.
4. On **Step 1: Specify resource share details**, enter `tgw-hk-hub` for **Name**. Under **Resources**, use **Select resource type** to choose transit gateways, then select `tgw-hk-hub`. Choose **Next**.
5. On **Step 2: Associate a managed permission with each resource type**, keep the default managed permission and choose **Next**.
6. On **Step 3: Grant access to principals**, choose **Allow sharing only within your organization**. This matches `allow_external_principals = false`. Under **Principals**, choose the principal type **Organization**, enter the organization ID `o-exampleorgid`, and choose **Add**. Check that it appears under **Selected principals**, then choose **Next**.
7. On **Step 4: Review and create**, choose **Create resource share**.
8. Within an organization that has sharing enabled, the spoke accounts receive no invitation. They see `tgw-hk-hub` in the VPC console in ap-east-1 and can create VPC attachments to it.

### 6. Inter-Region peering to ap-southeast-1

```hcl
resource "aws_ec2_transit_gateway" "sg" {
  provider                        = aws.sg
  description                     = "Singapore network hub"
  amazon_side_asn                 = 64601
  default_route_table_association = "disable"
  default_route_table_propagation = "disable"

  tags = {
    Name = "tgw-sg-hub"
  }
}

resource "aws_ec2_transit_gateway_peering_attachment" "hk_sg" {
  transit_gateway_id      = aws_ec2_transit_gateway.hub.id
  peer_transit_gateway_id = aws_ec2_transit_gateway.sg.id
  peer_region             = "ap-southeast-1"

  tags = {
    Name = "tgw-peer-hk-sg"
  }
}

resource "aws_ec2_transit_gateway_peering_attachment_accepter" "sg" {
  provider                      = aws.sg
  transit_gateway_attachment_id = aws_ec2_transit_gateway_peering_attachment.hk_sg.id

  tags = {
    Name = "tgw-peer-hk-sg"
  }
}

# Peering supports static routes only
resource "aws_ec2_transit_gateway_route" "prod_to_sg" {
  destination_cidr_block         = "10.64.0.0/16"
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_peering_attachment.hk_sg.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id

  depends_on = [aws_ec2_transit_gateway_peering_attachment_accepter.sg]
}
```

On the ap-southeast-1 side, associate the peering attachment with a route table and add the return static routes (10.10.0.0/16 and 10.20.0.0/16) towards the peering attachment. On the ap-east-1 side, associate the peering attachment with a route table that knows how to reach the local VPCs.

#### Console steps {#console-tgw-peering}

1. In the Amazon VPC console, choose Asia Pacific (Singapore) ap-southeast-1 in the Region selector. Create `tgw-sg-hub` with the steps in [Console steps for the transit gateway](#console-create-tgw), using the description `Singapore network hub` and the ASN `64601`. Copy its transit gateway ID.
2. Switch the Region selector back to ap-east-1. Choose **Transit Gateway Attachments**, then choose **Create transit gateway attachment**.
3. For **Name tag**, enter `tgw-peer-hk-sg`. For **Transit gateway ID**, choose `tgw-hk-hub`. For **Attachment type**, choose **Peering Connection**.
4. For **Account**, choose **My account**. For **Region**, choose ap-southeast-1. For **Transit gateway (accepter)**, enter the ID of `tgw-sg-hub`.
5. Choose **Create transit gateway attachment**. The attachment waits in the `pendingAcceptance` state until the accepter accepts it.
6. Switch to ap-southeast-1. Choose **Transit Gateway Attachments**, select the pending peering attachment, and choose **Actions**, **Accept transit gateway attachment**.
7. Back in ap-east-1, associate the peering attachment with a route table that can reach the local VPCs. Then select `tgw-rt-prod`, choose **Actions**, **Create static route**, enter `10.64.0.0/16` as the CIDR, choose **Active**, choose the peering attachment, and choose **Create static route**.
8. In ap-southeast-1, associate the peering attachment with a route table and add static routes for 10.10.0.0/16 and 10.20.0.0/16 that point to the peering attachment.
9. Check that the peering attachment is `available` in both Regions and that each side has its static routes.

### 7. Transit gateway flow logs

```hcl
variable "flow_log_bucket_arn" {
  type    = string
  default = "arn:aws:s3:::example-network-logs-111122223333"
}

resource "aws_flow_log" "tgw" {
  transit_gateway_id       = aws_ec2_transit_gateway.hub.id
  log_destination_type     = "s3"
  log_destination          = var.flow_log_bucket_arn
  max_aggregation_interval = 60   # must be 60 for transit gateway flow logs
}
```

#### Console steps {#console-tgw-flow-logs}

1. In the Amazon VPC console in ap-east-1, choose **Transit gateways** in the navigation pane and select `tgw-hk-hub`.
2. Choose **Actions**, **Create flow log**.
3. For **Destination**, choose **Send to an S3 bucket**. For **S3 bucket ARN**, enter `arn:aws:s3:::example-network-logs-111122223333`. Do not use `AWSLogs` as a subfolder name, because it is reserved.
4. For **Log record format**, choose **AWS default format**. For **Log file format**, choose **Text** or **Parquet**.
5. Optionally, choose **Hive-compatible S3 prefix** and select **Enable**, and partition the logs **Every 1 hour (60 mins)**.
6. Choose **Create flow log**. Check that log objects arrive in the bucket after a few minutes.

The documented console procedure has no aggregation interval field for transit gateway flow logs. The interval is 60 seconds, as in the Terraform example.

### 8. Verify

```bash
# Routes the prod route table would use for a destination
aws ec2 search-transit-gateway-routes \
  --transit-gateway-route-table-id tgw-rtb-0123456789abcdef0 \
  --filters "Name=type,Values=static,propagated" \
  --region ap-east-1

# Attachment state
aws ec2 describe-transit-gateway-attachments \
  --filters "Name=transit-gateway-id,Values=tgw-0123456789abcdef0" \
  --query "TransitGatewayAttachments[].{id:TransitGatewayAttachmentId,type:ResourceType,state:State}" \
  --region ap-east-1
```

Then test end to end: from prod to shared services (should work), from prod to non-prod (should fail), and from prod to ap-southeast-1.

#### Console steps {#console-verify-tgw}

1. In the Amazon VPC console in ap-east-1, choose **Transit Gateway Attachments**. Check that every attachment of `tgw-hk-hub` is in the `available` state.
2. Choose **Transit Gateway Route Tables** and select `tgw-rt-prod`. Review its associations, propagations, and routes, and confirm the blackhole route for 10.30.0.0/16.
3. Repeat for `tgw-rt-shared`, and in ap-southeast-1 for the route table associated with the peering attachment.

## Quotas and limits

Values per account per Region, as documented in December 2026.

| Item | Value | Adjustable |
| --- | --- | --- |
| Transit gateways per account | 5 | Yes |
| CIDR blocks per transit gateway | 5 | No |
| Route tables per transit gateway | 20 | Yes |
| Total routes per transit gateway | 10,000 | Contact your account team |
| Attachments per transit gateway | 5,000 | Yes |
| Transit gateways per VPC | 5 | No |
| Peering attachments per transit gateway | 50 | Yes |
| Pending peering attachments per transit gateway | 10 | Yes |
| Peering attachments between two transit gateways | 1 | No |
| Connect peers per Connect attachment | 4 (up to 5 Gbps each) | No |
| Direct Connect gateways per transit gateway | 20 | No |
| Transit gateways per Direct Connect gateway | 6 | No |
| Bandwidth per VPC attachment per Availability Zone | Up to 100 Gbps in each direction | Contact your account team |
| Packets per second per VPC attachment per Availability Zone | Up to 7,500,000 | Contact your account team |
| Static routes for a prefix to a single attachment | 1 | No |

Check the quota page and Service Quotas console for the current values and whether a quota can be raised.

## Cost notes

Transit Gateway is billed on two dimensions, plus standard data transfer:

- **Per attachment-hour** for each attachment. The VPC owner pays for a VPC attachment, the transit gateway owner pays for VPN and Connect attachments, the Direct Connect gateway owner pays for Direct Connect gateway attachments, and each side pays for its peering attachment.
- **Per GB of data processed**, charged for data sent to the transit gateway from VPC, Direct Connect, VPN, and Network Firewall attachments. There is no data processing charge for data sent from a peering attachment, but inter-Region data transfer charges apply.
- Optional features such as 1:1 NAT have their own charges.

Practical tips:

- Centralized egress trades NAT gateway hours for transit gateway processing; model both for your traffic.
- Heavy, steady traffic between two VPCs can be cheaper over VPC peering, which has no processing charge.
- Delete unused attachments; they bill every hour even with no traffic.
- Use cost allocation tags on attachments to charge traffic back to teams.

See the Transit Gateway pricing page for the current rates in ap-east-1 and ap-southeast-1.

## Security best practices

- Disable default route table association and propagation, and build segmentation explicitly.
- Add blackhole routes for environments that must never talk to each other.
- Keep `auto_accept_shared_attachments` disabled unless attachment creation is controlled by a pipeline.
- Share the transit gateway only within your organization (`allow_external_principals = false`).
- Restrict IAM actions such as `ec2:CreateTransitGatewayRoute`, `ec2:ReplaceTransitGatewayRoute`, `ec2:EnableTransitGatewayRouteTablePropagation`, and `ec2:AcceptTransitGatewayVpcAttachment` to the network team.
- Inspect north-south and sensitive east-west traffic with AWS Network Firewall, and enable appliance mode for inspection VPCs.
- Keep security groups and network ACLs on workload subnets; the transit gateway routes, it does not filter by port.
- Enable transit gateway flow logs and send them to a central log archive account.

## Monitoring and troubleshooting

- **CloudWatch metrics** in the `AWS/TransitGateway` namespace include `BytesIn`, `BytesOut`, `PacketsIn`, `PacketsOut`, `PacketDropCountNoRoute`, and `PacketDropCountBlackhole`. Alarm on unexpected increases in dropped packets.
- **Transit gateway flow logs** capture traffic through the transit gateway to CloudWatch Logs, Amazon S3, or Amazon Data Firehose. They are not real time; allow a delay before records appear.
- **AWS Global Networks for Transit Gateways** (the Network Manager console) gives a topology view, route analysis, and events across Regions for registered transit gateways.
- **Route Analyzer** in Network Manager analyzes the routing path between a source and a destination in your transit gateway route tables, before or without sending traffic. It does not work with intra-Region peering.

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| Attachment created but no traffic | No VPC subnet route to the transit gateway | VPC route tables in both VPCs |
| Traffic from one VPC dropped | Attachment not associated with a route table, or destination not propagated | Association and propagation of both attachments |
| Some instances unreachable | Attachment has no subnet in that Availability Zone | Attachment subnets cover every workload zone |
| Return traffic dropped through firewall | Appliance mode not enabled, asymmetric flow | Enable appliance mode on the inspection VPC attachment |
| Prod can reach non-prod | Default route table still in use, missing blackhole route so traffic hairpins through the egress or inspection VPC, or summary route too broad | Default association and propagation disabled; blackhole routes in each isolated route table |
| Cross-Region traffic fails | Missing static route on one side, peering not accepted, peering attachment not associated | Static routes on both transit gateways; peering state |
| Large packets dropped | MTU mismatch, for example VPN at 1,500 bytes or peering migration | MTU settings and MSS clamping |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Leaving default association and propagation on | Every new attachment can reach every other attachment | Disable both and manage route tables |
| One attachment subnet missing for an Availability Zone | Workloads in that zone cannot reach the transit gateway | Attach one subnet per zone in use |
| Putting workloads in the attachment subnets | Network ACL changes for workloads break transit routing | Use dedicated /28 attachment subnets |
| No appliance mode for stateful inspection | Asymmetric flows are dropped | Enable appliance mode |
| Expecting dynamic routing over peering | Routes never appear | Add static routes on both sides |
| Overlapping CIDRs across accounts | Routes conflict | Use a central IP address plan, for example Amazon VPC IPAM |
| Ignoring data processing cost | Bills grow with traffic | Model per-GB charges; use VPC peering for heavy pairs |
| Creating extra transit gateways for high availability | Adds cost and complexity | One transit gateway per Region is highly available by design |

## Production checklist

- [ ] Transit gateway in a central network account, shared through AWS RAM within the organization.
- [ ] Default route table association and propagation disabled.
- [ ] Route tables defined for each segment, with blackhole routes between isolated environments.
- [ ] Dedicated /28 attachment subnets in every Availability Zone in use.
- [ ] Appliance mode enabled for inspection and egress VPC attachments.
- [ ] Unique ASN per transit gateway; static routes configured for each peering.
- [ ] VPC route tables updated for every reachable network.
- [ ] Flow logs and CloudWatch alarms on dropped packets enabled.
- [ ] Quotas checked for attachments, routes, and route tables.
- [ ] Cost model reviewed for attachments and data processing.
- [ ] Connectivity tests documented for allowed and blocked paths.

## References

- [What is AWS Transit Gateway?](https://docs.aws.amazon.com/vpc/latest/tgw/what-is-transit-gateway.html)
- [How transit gateways work](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html)
- [Transit gateway route tables](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-route-tables.html)
- [Transit gateway VPC attachments](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-vpc-attachments.html)
- [Transit gateway peering attachments](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering.html)
- [Example: appliance in a shared services VPC and appliance mode](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html#transit-gateway-appliance-support)
- [Example: isolated VPCs with shared services](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html#transit-gateway-isolated-shared-resources)
- [Transit gateway design best practices](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-best-design-practices.html)
- [Work with transit gateways (including sharing)](https://docs.aws.amazon.com/vpc/latest/tgw/working-with-transit-gateways.html)
- [Transit Gateway Flow Logs](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-flow-logs.html)
- [Transit gateway quotas](https://docs.aws.amazon.com/vpc/latest/tgw/transit-gateway-quotas.html)
- [AWS Transit Gateway pricing](https://aws.amazon.com/transit-gateway/pricing/)
- [AWS Transit Gateway FAQs](https://aws.amazon.com/transit-gateway/faqs/)
- [What is AWS Cloud WAN?](https://docs.aws.amazon.com/network-manager/latest/cloudwan/what-is-cloudwan.html)
- [What is AWS Global Networks for Transit Gateways?](https://docs.aws.amazon.com/network-manager/latest/tgwnm/what-are-global-networks.html)
- [What is AWS Network Firewall?](https://docs.aws.amazon.com/network-firewall/latest/developerguide/what-is-aws-network-firewall.html)
- [Centralized egress to internet (AWS whitepaper)](https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/centralized-egress-to-internet.html)
- [Shareable AWS resources (AWS RAM)](https://docs.aws.amazon.com/ram/latest/userguide/shareable.html)
- [Enable or disable AWS Regions in your account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [Create a transit gateway in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/create-tgw.html)
- [Create a VPC attachment in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/create-vpc-attachment.html)
- [Create a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/create-tgw-route-table.html)
- [Associate a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/associate-tgw-route-table.html)
- [Enable route propagation to a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/enable-tgw-route-propagation.html)
- [Create a static route in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-create-static-route.html)
- [View transit gateway route tables using AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/view-tgw-route-tables.html)
- [Create a peering attachment in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering-create.html)
- [Accept or reject a peering attachment request in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering-accept-reject.html)
- [Add a route to a transit gateway route table using AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering-add-route.html)
- [Create an AWS Transit Gateway Flow Logs record that publishes to Amazon S3](https://docs.aws.amazon.com/vpc/latest/tgw/flowlog-s3-create.html)
- [Manage subnet route tables](https://docs.aws.amazon.com/vpc/latest/userguide/WorkWithRouteTables.html)
- [Sharing your AWS resources (AWS RAM)](https://docs.aws.amazon.com/ram/latest/userguide/getting-started-sharing.html)
- [Creating a resource share in AWS RAM](https://docs.aws.amazon.com/ram/latest/userguide/working-with-sharing-create.html)
- [Terraform aws_ec2_transit_gateway resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ec2_transit_gateway)
