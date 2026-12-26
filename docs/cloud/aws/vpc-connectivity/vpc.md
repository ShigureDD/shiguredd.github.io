---
sidebar_position: 1
description: Design an Amazon VPC for production with non-overlapping CIDRs, three-tier subnets across three AZs, NAT, VPC endpoints, Flow Logs and Block Public Access.
author: ShigureDD
tags:
  - AWS
  - Networking
  - VPC
  - Terraform
keywords:
  - Amazon VPC
  - CIDR planning
  - subnets
  - NAT gateway
  - Regional NAT gateway
  - VPC endpoints
  - security groups
  - network ACL
  - VPC Flow Logs
  - VPC Block Public Access
  - VPC peering
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Amazon VPC

This is the VPC layout I use as a starting point for production workloads on AWS: one VPC per
environment, a CIDR that does not collide with anything else, three subnet tiers spread across three
Availability Zones, NAT for outbound traffic, VPC endpoints to keep AWS API traffic private, and
Flow Logs from day one. The examples use **ap-east-1 (Hong Kong)**; everything on this page also
applies to **ap-southeast-1 (Singapore)**.

Checked against the official docs in December 2026.

## When to use this, and when not to

Use this design when:

- You run EC2, ECS, EKS, RDS, ElastiCache or Lambda-in-VPC workloads that need private networking.
- You expect to connect the VPC to other VPCs or to an on-premises network later.
- You want a repeatable baseline that a Terraform module can stamp out per environment.

You probably do not need a custom VPC when:

- The workload is fully serverless and never touches private resources (API Gateway, Lambda
  outside a VPC, DynamoDB, S3). Adding a VPC there only adds NAT and endpoint cost.
- It is a short-lived sandbox. The default VPC is fine for experiments, but do not let it become
  production.

## Mental model

| Concept | What it is | Notes |
| --- | --- | --- |
| Region | A geographic area, for example `ap-east-1` | A VPC lives in exactly one Region. ap-east-1 is an opt-in Region, so it must be enabled on the account first. |
| Availability Zone (AZ) | One or more isolated data centers inside a Region | ap-east-1 and ap-southeast-1 each have 3 AZs. |
| VPC | Your private network with one or more CIDR blocks | Spans all AZs in the Region. |
| Subnet | A slice of the VPC CIDR in a single AZ | A subnet never spans AZs. "Public" or "private" depends only on its route table. |
| Route table | Rules that decide where traffic from a subnet goes | Public subnet: `0.0.0.0/0` to an internet gateway. Private subnet: `0.0.0.0/0` to a NAT gateway, or no default route at all. |

## Architecture

```mermaid
flowchart TB
    Internet((Internet)) --> IGW[Internet gateway]
    subgraph VPC["VPC 10.20.0.0/16 in ap-east-1"]
        subgraph Public["Public subnets, one per AZ"]
            ALB[Application Load Balancer]
            NAT["NAT gateway per AZ"]
        end
        subgraph App["Private app subnets, one per AZ"]
            APP["ECS / EKS / EC2"]
        end
        subgraph Data["Isolated data subnets, one per AZ"]
            DB[("RDS / ElastiCache")]
        end
        S3EP["S3 gateway endpoint"]
    end
    IGW --> ALB
    ALB --> APP
    APP --> DB
    APP -->|"0.0.0.0/0"| NAT
    NAT --> IGW
    APP --> S3EP
    S3EP --> S3[(Amazon S3)]
```

- **Public tier**: only things that must be reachable from, or reach directly to, the internet:
  load balancers and zonal NAT gateways. No application instances.
- **Private app tier**: application compute. Outbound internet goes through NAT; AWS APIs go
  through VPC endpoints where it makes sense.
- **Isolated data tier**: databases and caches. No route to the internet at all.

## CIDR planning

Get this right first. Changing a VPC CIDR later is painful, and overlapping ranges block peering,
Transit Gateway routing and VPN.

1. **Use RFC 1918 space** (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`). A VPC IPv4 block
   can be between `/16` and `/28`.
2. **Never overlap** with other VPCs, other accounts or the on-premises network. Keep a simple
   allocation table (or use IPAM, below). For example: `10.20.0.0/16` prod, `10.21.0.0/16`
   staging, `10.22.0.0/16` dev, and leave `10.0.0.0/12` to the office network.
3. **Size subnets for growth.** AWS reserves 5 addresses in every subnet (the first four and the
   last), so a `/24` gives 251 usable addresses. EKS with the VPC CNI and Lambda-in-VPC consume
   addresses quickly, so give the app tier larger subnets (for example `/20`).
4. **Secondary CIDRs**: you can add more IPv4 blocks to a VPC (5 by default, adjustable up to 50)
   when you run out, but it is better not to need them.
5. **Amazon VPC IP Address Manager (IPAM)**: once you have several accounts, IPAM can allocate
   non-overlapping CIDRs from pools and track usage across an AWS Organization. IPAM has a Free
   Tier for a single Region and account, and a paid Advanced Tier for multiple Regions or accounts
   and private IPv4 management; see the VPC pricing page.

A layout that fits in `10.20.0.0/16`:

| Tier | AZ a | AZ b | AZ c |
| --- | --- | --- | --- |
| Public | `10.20.0.0/24` | `10.20.1.0/24` | `10.20.2.0/24` |
| Private app | `10.20.16.0/20` | `10.20.32.0/20` | `10.20.48.0/20` |
| Isolated data | `10.20.64.0/24` | `10.20.65.0/24` | `10.20.66.0/24` |

Unused space stays inside the `/16`: two small gaps (`10.20.3.0` to `10.20.15.255` after the public
tier and `10.20.67.0` to `10.20.79.255` after the data tier) and one large block, `10.20.80.0` to
`10.20.255.255`, for later tiers.

## Internet access: IGW, NAT gateway and egress-only IGW

- **Internet gateway (IGW)**: one per VPC. A subnet is public when its route table sends
  `0.0.0.0/0` to the IGW.
- **NAT gateway (zonal)**: lives in one public subnet in one AZ and lets private subnets make
  outbound IPv4 connections. For resilience, create **one NAT gateway per AZ** and point each
  private route table at the NAT gateway in the same AZ. One shared NAT gateway is cheaper, but if
  its AZ fails every AZ loses outbound access, and traffic from the other AZs pays cross-AZ data
  transfer.
- **Regional NAT gateway**: launched November 2025 in all commercial Regions (so including
  ap-east-1 and ap-southeast-1). A single NAT gateway that spans AZs: it does not need a public
  subnet, automatically expands to AZs where you have network interfaces (expansion can take up
  to 60 minutes, during which traffic is handled cross-zone), and supports more IP addresses per AZ
  than a zonal one. It is public only (no private NAT) and is not available in constrained AZs. It
  removes the "one per AZ" bookkeeping; I still compare cost and behavior against zonal NAT for each
  environment before switching.
- **Egress-only internet gateway**: the IPv6 equivalent of NAT for outbound-only access. IPv6
  addresses are globally unique, so instead of translating, the egress-only IGW lets
  connections out and blocks connections initiated from the internet.

NAT gateway facts worth knowing (zonal):

- Bandwidth starts at 5 Gbps and scales to 100 Gbps; packet rate 1 million pps scaling to
  10 million pps.
- Up to 55,000 simultaneous connections to each unique destination per IP address. Add
  secondary IPv4 addresses (up to 8 per NAT gateway) if you hit port allocation errors.
- You cannot attach a security group to a NAT gateway. Control traffic with security groups on the
  instances and with NACLs (allow ephemeral ports `1024-65535` for return traffic).
- Traffic arriving over a VPC peering connection, or over a VPN or Direct Connect attached with a
  virtual private gateway, cannot use the NAT gateway. Traffic from a Transit Gateway can.

## Security groups vs network ACLs

| | Security group | Network ACL |
| --- | --- | --- |
| Attached to | Network interface (instance, ALB, endpoint, RDS) | Subnet |
| State | Stateful: return traffic is allowed automatically | Stateless: return traffic (ephemeral ports) must be allowed explicitly |
| Rule types | Allow only | Allow and deny |
| Evaluation | All rules are evaluated together | Rules evaluated in number order; first match wins |
| References | Can reference other security groups | CIDR ranges only |
| Default quota | 60 inbound and 60 outbound rules per group | 20 rules per NACL (adjustable up to 40) |

My rule of thumb: do almost everything with security groups that reference each other (ALB SG to
app SG to DB SG). Keep NACLs at the default "allow all" unless you need an explicit deny, for
example blocking a known bad range, or a compliance requirement for subnet-level filtering.

## VPC endpoints

| Type | Services | Cost | How it works |
| --- | --- | --- | --- |
| Gateway endpoint | Amazon S3 and DynamoDB only | No additional charge | A prefix-list route in your route tables |
| Interface endpoint (AWS PrivateLink) | Most AWS services (ECR, SSM, Secrets Manager, CloudWatch Logs, STS and more) | Billed per hour per AZ plus per GB processed | An ENI with a private IP in each subnet you choose |

The cost angle: every byte that leaves through a NAT gateway is billed as NAT data processing. If
private workloads pull container images or read and write S3 heavily, an S3 gateway endpoint is
free and usually removes a large part of the NAT bill. For other services, an interface endpoint
pays off only when traffic volume is high enough to outweigh its hourly charge per AZ; check the
PrivateLink pricing page against your own traffic.

Interface endpoints with private DNS need both `enableDnsSupport` and `enableDnsHostnames` turned on
in the VPC.

## DNS

- `enableDnsSupport` (on by default) lets instances use the Amazon Route 53 Resolver at the VPC
  base address plus two.
- `enableDnsHostnames` (off by default for VPCs you create) gives instances DNS hostnames and is
  needed for private hosted zones and interface endpoint private DNS. Turn both on.
- For hybrid DNS, use **Route 53 Resolver endpoints**: an **inbound** endpoint lets on-premises
  DNS servers resolve VPC and private hosted zone names, and an **outbound** endpoint plus
  forwarding rules lets the VPC resolve on-premises domains. Each IP address (ENI) in a Resolver
  endpoint handles up to about 10,000 UDP queries per second. The real figure is lower for slow
  target name servers or large responses, and can drop to about 1,500 when connection tracking applies
  (restrictive security group rules, or a Network Load Balancer in front). Place the IP addresses in
  at least two AZs, watch the per-IP CloudWatch metrics, and add IP addresses when any ENI passes about
  50% of its capacity.
- Separately, traffic to link-local services (the VPC Resolver at base plus two, the Instance Metadata
  Service, Amazon Time Sync NTP and the Windows licensing service) is limited to 1,024 packets per
  second in aggregate, and this quota cannot be increased. Busy hosts should cache DNS answers locally.

See [Site-to-Site VPN](/docs/cloud/aws/vpc-connectivity/site-to-site-vpn) for the network side of
hybrid connectivity.

## VPC Flow Logs

Flow Logs capture IP traffic metadata for network interfaces in a VPC, subnet or ENI, and publish it
to CloudWatch Logs, S3 or Amazon Data Firehose. They are collected outside the traffic path, so they
do not affect throughput or latency. I enable them on every VPC with `traffic_type = "ALL"`:
rejected traffic tells you about security group mistakes, and accepted traffic is what you need
during an incident.

For cost, send long-term flow logs to S3 and use CloudWatch Logs with short retention only for
what you query often. Both are billed as vended logs; see the CloudWatch pricing page.

## VPC Block Public Access

VPC Block Public Access (BPA), launched November 2024 in all Regions where Amazon VPC is offered, is
an account-level and Region-level switch that blocks internet traffic through internet gateways and
egress-only internet gateways:

- **Bidirectional**: blocks traffic in both directions.
- **Ingress-only**: blocks inbound internet traffic but still allows outbound through NAT gateways
  and egress-only internet gateways.

You can then add **exclusions** (up to 50 per account per Region) for specific VPCs or subnets that
legitimately need internet access, such as the public subnets of an internet-facing VPC. It is a
good guardrail for accounts that should never be internet-facing, for example a data account.

## Connecting VPCs: peering vs Transit Gateway

**VPC peering** connects two VPCs privately, in the same or different Regions and accounts. It has
no hourly charge, but it is **not transitive**: if A peers with B and B peers with C, A cannot reach
C through B, and A cannot use B's internet gateway, NAT gateway or VPN. CIDRs must not overlap.

Peering is fine for two or three VPCs. Move to [Transit Gateway](/docs/cloud/aws/vpc-connectivity/transit-gateway)
when:

- You have more than a handful of VPCs and the full mesh of peering connections gets hard to manage.
- You need transitive routing, for example many VPCs sharing one VPN or one inspection VPC.
- You want centralized egress or route table segmentation between environments.

## Step-by-step setup with Terraform

The following is illustrative. Review it, adapt names and CIDRs, and run `terraform plan` in your own
account; I did not apply this exact code for this page.

```hcl
terraform {
  required_version = ">= 1.5"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0" # 6.24.0 added Regional NAT gateway support
    }
  }
}

provider "aws" {
  region = "ap-east-1" # opt-in Region: enable it on the account first
}

data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  name = "prod"
  cidr = "10.20.0.0/16"
  azs  = slice(data.aws_availability_zones.available.names, 0, 3)
}

resource "aws_vpc" "main" {
  cidr_block           = local.cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${local.name}-vpc" }
}

# Public tier: 10.20.0.0/24, 10.20.1.0/24, 10.20.2.0/24
resource "aws_subnet" "public" {
  count             = 3
  vpc_id            = aws_vpc.main.id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(local.cidr, 8, count.index)
  tags              = { Name = "${local.name}-public-${count.index}", Tier = "public" }
}

# Private app tier: 10.20.16.0/20, 10.20.32.0/20, 10.20.48.0/20
resource "aws_subnet" "app" {
  count             = 3
  vpc_id            = aws_vpc.main.id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(local.cidr, 4, count.index + 1)
  tags              = { Name = "${local.name}-app-${count.index}", Tier = "app" }
}

# Isolated data tier: 10.20.64.0/24, 10.20.65.0/24, 10.20.66.0/24
resource "aws_subnet" "data" {
  count             = 3
  vpc_id            = aws_vpc.main.id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(local.cidr, 8, count.index + 64)
  tags              = { Name = "${local.name}-data-${count.index}", Tier = "data" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.name}-igw" }
}

# One zonal NAT gateway per AZ
resource "aws_eip" "nat" {
  count  = 3
  domain = "vpc"
  tags   = { Name = "${local.name}-nat-${count.index}" }
}

resource "aws_nat_gateway" "zonal" {
  count         = 3
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id
  tags          = { Name = "${local.name}-nat-${count.index}" }

  depends_on = [aws_internet_gateway.main]
}

# Route tables
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
  tags = { Name = "${local.name}-public" }
}

resource "aws_route_table_association" "public" {
  count          = 3
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "app" {
  count  = 3
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.zonal[count.index].id # same-AZ NAT
  }
  tags = { Name = "${local.name}-app-${count.index}" }
}

resource "aws_route_table_association" "app" {
  count          = 3
  subnet_id      = aws_subnet.app[count.index].id
  route_table_id = aws_route_table.app[count.index].id
}

# Data tier: local routes only, no internet
resource "aws_route_table" "data" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.name}-data" }
}

resource "aws_route_table_association" "data" {
  count          = 3
  subnet_id      = aws_subnet.data[count.index].id
  route_table_id = aws_route_table.data.id
}

# S3 gateway endpoint: no additional charge, keeps S3 traffic off the NAT gateway
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.ap-east-1.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = concat(aws_route_table.app[*].id, [aws_route_table.data.id])
  tags              = { Name = "${local.name}-s3" }
}

# VPC Flow Logs to CloudWatch Logs
resource "aws_cloudwatch_log_group" "flow" {
  name              = "/vpc/${local.name}/flow-logs"
  retention_in_days = 30
}

data "aws_iam_policy_document" "flow_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "flow" {
  name               = "${local.name}-vpc-flow-logs"
  assume_role_policy = data.aws_iam_policy_document.flow_assume.json
}

data "aws_iam_policy_document" "flow_write" {
  statement {
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogGroups",
      "logs:DescribeLogStreams",
    ]
    resources = ["${aws_cloudwatch_log_group.flow.arn}:*"]
  }
}

resource "aws_iam_role_policy" "flow" {
  name   = "write-flow-logs"
  role   = aws_iam_role.flow.id
  policy = data.aws_iam_policy_document.flow_write.json
}

resource "aws_flow_log" "vpc" {
  vpc_id                   = aws_vpc.main.id
  traffic_type             = "ALL"
  log_destination_type     = "cloud-watch-logs"
  log_destination          = aws_cloudwatch_log_group.flow.arn
  iam_role_arn             = aws_iam_role.flow.arn
  max_aggregation_interval = 60
}
```

To use a **Regional NAT gateway** instead of three zonal ones, replace the `aws_eip.nat` and
`aws_nat_gateway.zonal` resources with a single gateway (auto mode) and point all three app route
tables at it. The `availability_mode` argument needs hashicorp/aws 6.24.0 or later (the constraint
above already requires it), and the provider then also calls `ec2:DescribeAvailabilityZones`, so the
role that runs Terraform needs that permission.

```hcl
resource "aws_nat_gateway" "regional" {
  vpc_id            = aws_vpc.main.id
  availability_mode = "regional" # no subnet_id or allocation_id
  tags              = { Name = "${local.name}-nat-regional" }

  depends_on = [aws_internet_gateway.main]
}

# in aws_route_table.app:
#   nat_gateway_id = aws_nat_gateway.regional.id
```

Illustrative CLI checks after `terraform apply` (placeholder IDs):

```bash
aws ec2 describe-subnets --region ap-east-1 \
  --filters Name=vpc-id,Values=vpc-0123456789abcdef0 \
  --query "Subnets[].{az:AvailabilityZone,cidr:CidrBlock,name:Tags[?Key=='Name']|[0].Value}" \
  --output table

aws ec2 describe-nat-gateways --region ap-east-1 \
  --filter Name=vpc-id,Values=vpc-0123456789abcdef0 \
  --query "NatGateways[].{id:NatGatewayId,state:State,mode:AvailabilityMode}"

# Turn on VPC Block Public Access (ingress-only) for an account that should not accept inbound internet traffic
aws ec2 modify-vpc-block-public-access-options --region ap-east-1 \
  --internet-gateway-block-mode block-ingress
```

### Console steps {#console-create-vpc}

The **VPC and more** wizard builds most of this layout in one pass. It only knows public and private subnets, so the data tier is created as a second set of private subnets and then cut off from the NAT gateways by hand.

1. Open the Amazon VPC console at https://console.aws.amazon.com/vpc/ and choose **Asia Pacific (Hong Kong) ap-east-1** in the Region selector. The same steps work in ap-southeast-1.
2. On the VPC dashboard, choose **Create VPC**. For **Resources to create**, choose **VPC and more**.
3. Keep **Name tag auto-generation** selected and enter `prod`. For **IPv4 CIDR block**, enter `10.20.0.0/16`. Leave **Tenancy** as **Default**.
4. For **Number of Availability Zones (AZs)**, choose 3. Expand **Customize AZs** if you want specific zones.
5. For **Number of public subnets**, choose 3. For **Number of private subnets**, choose 6, which gives two private subnets per AZ (not verified against the current console).
6. Expand **Customize subnets CIDR blocks**. Enter `10.20.0.0/24`, `10.20.1.0/24` and `10.20.2.0/24` for the public subnets. For the private subnets, enter `10.20.16.0/20`, `10.20.32.0/20` and `10.20.48.0/20` for the app tier and `10.20.64.0/24`, `10.20.65.0/24` and `10.20.66.0/24` for the data tier, one of each per AZ.
7. For **NAT gateways**, choose the option that creates a NAT gateway in each of the 3 AZs. Leave **Egress only internet gateway** off, because this page uses IPv4 only.
8. For **VPC endpoints**, choose **S3 Gateway**. Leave both **DNS options** enabled. This matches `enable_dns_support` and `enable_dns_hostnames` in the Terraform.
9. Check the **Preview** pane, then choose **Create VPC**. Wait for the creation to finish.
10. In the navigation pane, choose **Subnets**. Select each data subnet (`10.20.64.0/24`, `10.20.65.0/24` and `10.20.66.0/24`) and open the **Route table** tab to see its route table.
11. In the navigation pane, choose **Route tables**, select that route table and open the **Subnet associations** tab. Continue only if **Explicit subnet associations** lists data subnets alone. If an app subnet shares the table, create a separate route table for the data subnets first. Then, on each data subnet's **Route table** tab, choose **Edit route table association**, select it for **Route table ID** and choose **Save**.
12. For each data route table, choose **Actions**, **Edit routes**. Choose **Remove** next to the `0.0.0.0/0` route that points to a NAT gateway, then choose **Save changes**. Keep the `local` route and the S3 prefix list route.
13. In the navigation pane, choose **Endpoints** and select the S3 gateway endpoint. Choose **Actions**, **Manage route tables**. Make sure the three app route tables and the data route tables are selected, then choose **Modify route tables**.
14. Open the CloudWatch console at https://console.aws.amazon.com/cloudwatch/ in the same Region. In the navigation pane, choose **Log Management**, then choose **Actions**, **Create log group**. Enter `/vpc/prod/flow-logs` and choose **Create log group**.
15. In the log group list, find `/vpc/prod/flow-logs`. In the **Retention** column, choose the current setting, such as **Never Expire**. In **Retention setting**, for **Expire events after**, choose 30 days and then choose **Save**.
16. Back in the VPC console, choose **Your VPCs** and select the checkbox for the new VPC. Choose **Actions**, **Create flow log**.
17. For **Filter**, choose **All**. For **Maximum aggregation interval**, choose 1 minute (not verified against the current console). For **Destination**, choose **Send to CloudWatch Logs**. For **Destination log group**, choose `/vpc/prod/flow-logs`.
18. For **Service access**, choose an existing IAM service role that can publish to CloudWatch Logs, such as `prod-vpc-flow-logs`, or choose to create a new service role. For **Log record format**, keep **AWS default format**. Choose **Create flow log**.
19. Verify the result. Select the VPC in **Your VPCs** and open the **Resource map** tab. The public subnets should route to the internet gateway, each app subnet to the NAT gateway in its own AZ, and the data subnets nowhere outside the VPC except the S3 endpoint. In **NAT gateways**, all three gateways should be available.

To use a Regional NAT gateway instead, choose **NAT gateways**, then **Create NAT gateway**. For **Availability mode**, choose **Regional**, which needs no subnet. Choose the `prod` VPC, name it `prod-nat-regional`, complete the remaining configuration and choose **Create NAT gateway**. Then use **Actions**, **Edit routes** on each app route table to point `0.0.0.0/0` at the new gateway before you delete the zonal ones.

The wizard applies its own Name tags, and its route table layout can differ from the single `prod-data` table in the Terraform. A VPC built in the console is not in Terraform state. If Terraform manages the VPC, change the code instead, because console edits show up as drift on the next `terraform plan`.

### Console steps {#console-block-public-access}

1. Open the Amazon VPC console at https://console.aws.amazon.com/vpc/ in ap-east-1. BPA is set per Region, so repeat these steps in ap-southeast-1 if you use it.
2. Create exclusions before you turn BPA on, so excluded VPCs keep working. In the navigation pane, choose **Settings**. In the **Block public access** tab, under **Exclusions**, choose **Create exclusions**.
3. Choose a block direction. **Bidirectional** allows all internet traffic for the excluded VPC or subnet. **Egress-only** allows outbound traffic only, and it applies when the account mode is **Bidirectional**. Choose the VPC or subnet, then choose **Create exclusions**.
4. Wait for the **Exclusion status** to change to **Active**. Refresh the table if needed.
5. Choose **Edit public access settings**. Choose **Turn on block public access** and **Ingress-only**, then choose **Save changes**.
6. Wait for the **Status** to change to **On**. It can take a few minutes.

If the settings page shows **Managed by Declarative Policy**, an AWS Organizations declarative policy controls BPA and you cannot change it at the account level.

## Quotas

Default values per account per Region unless noted. Check Service Quotas in your own account; some
can be raised.

| Resource | Default | Adjustable |
| --- | --- | --- |
| VPCs per Region | 5 | Yes |
| Subnets per VPC | 200 | Yes |
| IPv4 CIDR blocks per VPC | 5 | Yes, up to 50 |
| Internet gateways per Region | 5 (one per VPC) | Yes |
| NAT gateways per AZ | 5 | Yes |
| Regional NAT gateways per VPC | 5 | See quotas page |
| Elastic IP addresses per Region | 5 | Yes |
| Inbound or outbound rules per security group | 60 each | Yes |
| Security groups per network interface | 5 | Yes, up to 16 |
| Rules per network ACL | 20 | Yes, up to 40 |
| Routes per route table | 500 | Yes, up to 1,000 |
| Gateway VPC endpoints per Region | 20 | Yes (max 255 per VPC) |
| Interface VPC endpoints per VPC | 50 | Yes |
| Active VPC peering connections per VPC | 50 | Yes, up to 125 |
| VPC BPA exclusions per account per Region | 50 | See quotas page |
| Route 53 Resolver endpoints per Region | 4 | Yes |
| IP addresses (ENIs) per Resolver endpoint | 6 | Yes |
| UDP queries per second per Resolver endpoint IP address | Up to 10,000 (varies) | Add IP addresses to scale |
| Packets per second to link-local services (VPC Resolver, IMDS, NTP) | 1,024 | No |

Note the Elastic IP quota: three zonal NAT gateways per VPC across two environments already needs
six EIPs, more than the default 5.

## Cost notes

No exact prices here; they change and differ by Region. Check the pricing pages for ap-east-1 and
ap-southeast-1.

- **The VPC itself, subnets, route tables, security groups and NACLs** have no charge.
- **NAT gateway**: billed per hour plus per GB processed. Three zonal NAT gateways triple the
  hourly part. A Regional NAT gateway is billed per hour for each AZ it is active in, plus per GB,
  so it is not automatically cheaper. Cross-AZ traffic to a NAT gateway also pays data transfer.
- **Public IPv4 addresses** (including the EIPs on NAT gateways and public IPs on instances) are
  billed hourly; see the VPC pricing page.
- **Gateway endpoints** (S3, DynamoDB): no additional charge. Usually the cheapest cost
  optimization in a VPC.
- **Interface endpoints**: billed per hour per AZ plus per GB processed.
- **Flow Logs**: billed as vended logs on the destination (CloudWatch Logs or S3).
- **VPC peering**: no hourly charge; data transfer across AZs or Regions is billed.

## Security best practices

- Keep application and data resources in private subnets; only load balancers and NAT go public.
- Turn on VPC Block Public Access for accounts that should never be internet-facing.
- Use security group references instead of CIDR ranges between tiers.
- Do not open SSH or RDP to `0.0.0.0/0`. Use Session Manager or EC2 Instance Connect Endpoint; see
  [Bastion and secure admin access](/docs/cloud/aws/vpc-connectivity/bastion).
- Restrict gateway and interface endpoints with endpoint policies (for example, only your own S3
  buckets).
- Enable Flow Logs on every VPC and keep them in a central logging account.
- Do not use the default VPC for production; consider deleting default VPCs in Regions you do not use.

## Monitoring and troubleshooting

- **VPC Flow Logs**: look for `REJECT` records to find security group or NACL mistakes.
- **Reachability Analyzer**: checks whether a path exists between two resources and tells you which
  component (route table, security group, NACL) blocks it, without sending packets.
- **NAT gateway CloudWatch metrics**: `ErrorPortAllocation` (port exhaustion, add IPs or spread
  destinations), `PacketsDropCount`, `ActiveConnectionCount`, `BytesOutToDestination`.
- **DNS issues**: confirm `enableDnsSupport` and `enableDnsHostnames`, and check whether a custom DHCP
  option set points instances at a DNS server that cannot resolve AWS names.

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Overlapping CIDRs with another VPC or on-premises | Peering, TGW or VPN routes cannot be added or traffic goes the wrong way | Plan CIDRs centrally (IPAM) before creating VPCs |
| App subnets too small | EKS pods or Lambda functions fail with IP exhaustion | Use `/20` or larger for the app tier; add a secondary CIDR if needed |
| Single NAT gateway for all AZs | One AZ outage breaks outbound access everywhere; cross-AZ data charges | One zonal NAT per AZ, or a Regional NAT gateway |
| Private subnets send S3 traffic through NAT | High NAT data processing cost | Add the S3 gateway endpoint to private route tables |
| NACL without ephemeral port rule | Outbound connections time out | Allow return traffic on `1024-65535`, or leave NACLs at default |
| Interface endpoint private DNS not resolving | SDK calls go to public endpoints or fail | Enable `enableDnsHostnames` and `enableDnsSupport` |
| Expecting peering to be transitive | VPC A cannot reach C via B | Add a direct peering or move to Transit Gateway |
| Default EIP quota | NAT gateway creation fails | Request an Elastic IP quota increase before rollout |

## Production checklist

- [ ] CIDR allocated from a central plan and does not overlap with any VPC or on-premises range
- [ ] ap-east-1 opt-in enabled on the account (if using Hong Kong)
- [ ] Three subnet tiers across three AZs; app subnets sized for growth
- [ ] `enableDnsSupport` and `enableDnsHostnames` on
- [ ] NAT per AZ or Regional NAT gateway; EIP quota checked
- [ ] S3 (and DynamoDB if used) gateway endpoints on private route tables
- [ ] Interface endpoints only where traffic or isolation requirements justify them
- [ ] Flow Logs enabled with retention set
- [ ] VPC Block Public Access configured where appropriate
- [ ] No SSH or RDP open to the internet
- [ ] Everything defined in Terraform and reviewed through `terraform plan`

## References

- [What is Amazon VPC?](https://docs.aws.amazon.com/vpc/latest/userguide/what-is-amazon-vpc.html)
- [Amazon VPC quotas](https://docs.aws.amazon.com/vpc/latest/userguide/amazon-vpc-limits.html)
- [Subnet CIDR blocks](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html)
- [NAT gateway basics](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html)
- [Regional NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html)
- [Pricing for NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-pricing.html)
- [Egress-only internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/egress-only-internet-gateway.html)
- [Gateway endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html)
- [Logging IP traffic using VPC Flow Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html)
- [Block public access to VPCs and subnets](https://docs.aws.amazon.com/vpc/latest/userguide/security-vpc-bpa.html)
- [DNS attributes for your VPC](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-dns.html)
- [What is Route 53 Resolver?](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resolver.html)
- [Route 53 quotas (Resolver endpoint quotas)](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/DNSLimitations.html)
- [Resolver endpoint scaling](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/best-practices-resolver-endpoint-scaling.html)
- [Amazon DNS server and DNS quotas](https://docs.aws.amazon.com/vpc/latest/userguide/AmazonDNS-concepts.html)
- [VPC peering basics](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html)
- [What is IPAM?](https://docs.aws.amazon.com/vpc/latest/ipam/what-it-is-ipam.html)
- [What is Reachability Analyzer?](https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html)
- [AWS Regions (opt-in status)](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html)
- [Amazon VPC pricing](https://aws.amazon.com/vpc/pricing/)
- [AWS PrivateLink pricing](https://aws.amazon.com/privatelink/pricing/)
- [What's New: AWS NAT Gateway now supports regional availability (November 2025)](https://aws.amazon.com/about-aws/whats-new/2025/11/aws-nat-gateway-regional-availability/)
- [What's New: VPC Block Public Access (November 2024)](https://aws.amazon.com/about-aws/whats-new/2024/11/block-public-access-amazon-virtual-private-cloud/)
- [Create a VPC](https://docs.aws.amazon.com/vpc/latest/userguide/create-vpc.html)
- [Manage subnet route tables](https://docs.aws.amazon.com/vpc/latest/userguide/WorkWithRouteTables.html)
- [Gateway endpoints for Amazon S3](https://docs.aws.amazon.com/vpc/latest/privatelink/vpc-endpoints-s3.html)
- [Create a flow log that publishes to CloudWatch Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs-cwl-create-flow-log.html)
- [Working with log groups and log streams](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html)
- [VPC BPA basics](https://docs.aws.amazon.com/vpc/latest/userguide/security-vpc-bpa-basics.html)
- [Terraform: aws_nat_gateway](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/nat_gateway)
- [Terraform AWS provider 6.24.0 changelog (Regional NAT gateway support)](https://github.com/hashicorp/terraform-provider-aws/blob/v6.24.0/CHANGELOG.md)
