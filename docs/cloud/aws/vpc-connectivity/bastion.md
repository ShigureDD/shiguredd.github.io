---
sidebar_position: 4
description: Reach private EC2 instances and databases without public SSH or RDP, using Session Manager, EC2 Instance Connect Endpoint or a hardened bastion host.
author: ShigureDD
tags:
  - AWS
  - Networking
  - Security
  - Systems Manager
  - Terraform
keywords:
  - bastion host
  - jump host
  - AWS Systems Manager Session Manager
  - port forwarding
  - EC2 Instance Connect Endpoint
  - VPC endpoints
  - SSH
  - RDP
  - CloudTrail
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Bastion and secure admin access

This is how I give engineers shell access to private EC2 instances and a path to private databases
without opening SSH (22) or RDP (3389) to the internet. My default is **AWS Systems Manager Session
Manager**; **EC2 Instance Connect Endpoint (EICE)** covers the cases where a native SSH or RDP
client is needed; a classic EC2 bastion is the last resort. It builds on the subnet layout in
[Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc). Examples use **ap-east-1 (Hong Kong)**.

Checked against the official docs in December 2026.

## Why public SSH or RDP is a risk

- Any instance with port 22 or 3389 open to `0.0.0.0/0` is scanned and brute-forced within minutes
  of getting a public IP.
- SSH keys get copied, shared and never rotated. When someone leaves, you rarely know which
  servers still trust their key.
- Access is tied to a network location and a key file, not to an identity, so there is no clean
  audit trail of who did what.
- Every public IPv4 address is billed hourly, including the one on a bastion.

The options below move authentication to IAM and keep instances in private subnets with no
inbound management ports from the internet.

## Options

| | Session Manager | EC2 Instance Connect Endpoint | Classic EC2 bastion |
| --- | --- | --- | --- |
| Inbound ports on the instance | None | 22 or 3389 from the endpoint security group only | 22 or 3389 from the bastion |
| Public IP needed | No | No | Yes, on the bastion |
| Authentication | IAM (`ssm:StartSession`) | IAM (`ec2-instance-connect:OpenTunnel`) plus SSH key or Windows password | SSH key on the bastion and on the target |
| Agent on the instance | SSM Agent (preinstalled on many AWS AMIs) | None (EC2 Instance Connect package only if the CLI pushes a temporary key) | None |
| Network path from instance | SSM endpoints: interface VPC endpoints or NAT | None outbound; the endpoint reaches the instance inside the VPC | Bastion needs an internet gateway |
| Port forwarding to RDS and others | Yes (`AWS-StartPortForwardingSessionToRemoteHost`) | TCP tunnel to instances in the VPC | Yes (SSH `-L`) |
| Session logging | Shell sessions to S3 or CloudWatch Logs (not port forwarding or SSH sessions) | API calls in CloudTrail; no session content | Only what you build on the bastion |
| Cost | No extra charge for Session Manager itself on EC2; pay for interface endpoints or NAT | No additional charge; cross-AZ data transfer applies | Instance, EBS, public IPv4 |
| Main limits | Agent must be registered and healthy | 1 endpoint per VPC, 20 concurrent connections per endpoint, 1 hour maximum connection | You patch, harden and monitor it |

## Which one to choose

```mermaid
flowchart TD
    A{"Need admin access to a private instance or database?"} --> B{"Can the instance run SSM Agent and reach SSM endpoints?"}
    B -->|Yes| SSM["Session Manager: shell and port forwarding"]
    B -->|No| C{"Native SSH or RDP to instances in one VPC is enough?"}
    C -->|Yes| EICE["EC2 Instance Connect Endpoint"]
    C -->|No| D{"Tool needs a long-lived jump host?"}
    D -->|Yes| BAS["Hardened EC2 bastion with IP allowlist"]
    D -->|No| VPN["Private network path such as Site-to-Site VPN"]
```

Many teams end up with both Session Manager (default for shells and database tunnels) and one EICE
per VPC (break-glass, or tools that insist on plain SSH).

## Session Manager

How it works: SSM Agent on the instance opens an outbound HTTPS connection to Systems Manager. Your
CLI or the console connects to Systems Manager with IAM credentials, and the service relays the
session. Nothing connects inbound to the instance.

What you need:

1. **SSM Agent** running on the instance (preinstalled on many AWS-provided AMIs, including Amazon
   Linux 2023 and Windows Server AMIs; check your AMI).
2. **Instance permissions**: an instance profile with the AWS managed policy
   `AmazonSSMManagedInstanceCore`, or the account-level Default Host Management Configuration.
3. **A network path** to the Systems Manager endpoints: either NAT, or interface VPC endpoints for
   `ssm`, `ssmmessages` and `ec2messages` in the private subnets, with a security group that allows
   HTTPS (443) from the instance subnets and private DNS turned on.
4. **The Session Manager plugin** for the AWS CLI on your own machine.

About `ec2messages`: from SSM Agent version 3.3.40.0, the agent uses the `ssmmessages` endpoint
instead of `ec2messages` when it is available. I still create `ec2messages` in ap-east-1 because
older agents and some AMIs need it, and the cost of one extra endpoint is small compared with a
broken fleet. If you send session logs to CloudWatch Logs without internet access, add a `logs`
interface endpoint too; logging to S3 works through the S3 gateway endpoint.

Session settings worth changing in Session Manager preferences:

- **Idle timeout**: default 20 minutes; can be set between 1 and 60 minutes.
- **KMS encryption** of session data with your own KMS key, on top of the TLS used for the
  connection.
- **Session logging** to an S3 bucket and/or CloudWatch Logs. Logging is not available for port
  forwarding or SSH sessions, because their data is encrypted end to end inside the session.
- **Run As** (Linux) to start sessions as a named OS user instead of the default `ssm-user`.

## EC2 Instance Connect Endpoint

EICE is an identity-aware TCP proxy. You create one endpoint in a subnet; it gets a network interface
there and can reach instances in the VPC subject to route tables and security groups. Users run the
AWS CLI, which authenticates with IAM and opens a tunnel through the endpoint to port 22 or 3389.

Things to know:

- **Quotas** (not adjustable): 5 endpoints per account per Region, 1 per VPC, 1 per subnet,
  20 concurrent connections per endpoint.
- **Maximum connection time**: 1 hour (3,600 seconds). You can lower it with the
  `ec2-instance-connect:maxTunnelDuration` IAM condition.
- **For management traffic only**: high-volume transfers are throttled. Use S3 or another path for
  file transfer.
- **Security groups**: the endpoint security group needs outbound 22 or 3389 to the instance
  security group, and the instance security group needs inbound from the endpoint security group.
  Inbound traffic to the endpoint itself is always allowed; you control who connects with IAM.
- **Client IP preservation**: off by default in the AWS docs, IPv4 only, not supported through a
  Transit Gateway. The Terraform resource defaults `preserve_client_ip` to `true`, so set it
  explicitly. With it off, instance security groups must allow the endpoint security group (or the
  VPC range), which is what I want anyway.
- **Region availability**: the EC2 Instance Connect service endpoints are listed for both ap-east-1
  and ap-southeast-1 in the AWS General Reference. I have not found a separate per-Region feature
  table for EICE, so confirm in the console before relying on it in ap-east-1.

## Classic EC2 bastion (when you really need one)

Some third-party tools only know "SSH to a jump host". If you must run one:

- Put it in a public subnet behind a security group that allows 22 only from your office range
  (for example `203.0.113.0/24`), never `0.0.0.0/0`.
- Run it in an Auto Scaling group with min, max and desired set to 1 across AZs, so a failed
  instance or AZ is replaced automatically.
- Require IMDSv2, use a minimal AMI, patch it with Patch Manager, and disable password login.
- Install SSM Agent on it as well, so you can still reach it if the SSH path breaks.
- Send its auth logs to CloudWatch Logs and alert on logins.

Honestly, once Session Manager port forwarding is in place, I have not needed a classic bastion for
new environments.

## Step-by-step setup with Terraform

The following is illustrative. It assumes the VPC from the [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc)
page and takes its IDs as variables. Review it and run `terraform plan` in your own account; I did
not apply this exact code for this page.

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

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  type    = string
  default = "10.20.0.0/16"
}

variable "private_subnet_ids" {
  description = "Private app subnets, one per AZ"
  type        = list(string)
}

# 1. Instance profile so SSM Agent can register the instance
data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ssm_instance" {
  name               = "ssm-managed-instance"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.ssm_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "ssm" {
  name = "ssm-managed-instance"
  role = aws_iam_role.ssm_instance.name
}

# 2. Interface endpoints for Systems Manager (no NAT required)
resource "aws_security_group" "ssm_endpoints" {
  name        = "ssm-endpoints"
  description = "HTTPS from the VPC to Systems Manager interface endpoints"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "ssm_endpoints_https" {
  security_group_id = aws_security_group.ssm_endpoints.id
  cidr_ipv4         = var.vpc_cidr
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_endpoint" "ssm" {
  for_each = toset(["ssm", "ssmmessages", "ec2messages"]) # add "logs" for CloudWatch session logs

  vpc_id              = var.vpc_id
  service_name        = "com.amazonaws.ap-east-1.${each.key}"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = var.private_subnet_ids
  security_group_ids  = [aws_security_group.ssm_endpoints.id]
  private_dns_enabled = true
  tags                = { Name = "ssm-${each.key}" }
}

# 3. EC2 Instance Connect Endpoint and security groups
resource "aws_security_group" "eice" {
  name        = "eice"
  description = "EC2 Instance Connect Endpoint"
  vpc_id      = var.vpc_id
}

resource "aws_security_group" "admin_target" {
  name        = "admin-target"
  description = "Attach to instances that accept SSH from the EICE"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "eice_to_ssh" {
  security_group_id            = aws_security_group.eice.id
  referenced_security_group_id = aws_security_group.admin_target.id
  from_port                    = 22
  to_port                      = 22
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_ingress_rule" "ssh_from_eice" {
  security_group_id            = aws_security_group.admin_target.id
  referenced_security_group_id = aws_security_group.eice.id
  from_port                    = 22
  to_port                      = 22
  ip_protocol                  = "tcp"
}

resource "aws_ec2_instance_connect_endpoint" "this" {
  subnet_id          = var.private_subnet_ids[0]
  security_group_ids = [aws_security_group.eice.id]
  preserve_client_ip = false # AWS default; the Terraform default is true
  tags               = { Name = "eice" }
}
```

An IAM policy for engineers (illustrative, placeholder account and endpoint IDs). It allows Session
Manager only on instances tagged `Environment = prod`, database port forwarding, ending only their
own sessions, and SSH through the EICE to the app subnets for at most one hour.

`OpenTunnel` alone is enough when engineers bring their own key (the `ssh -i ... open-tunnel` example
below). Running `aws ec2-instance-connect ssh` without `--private-key-file` instead pushes a temporary
public key, which also needs `ec2-instance-connect:SendSSHPublicKey` (scoped with `ec2:osuser`) and
`ec2:DescribeInstances`. The `EiceSendSshPublicKey` statement covers that; drop it if engineers always
use their own keys.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "StartSessionOnTaggedInstances",
      "Effect": "Allow",
      "Action": "ssm:StartSession",
      "Resource": "arn:aws:ec2:ap-east-1:111122223333:instance/*",
      "Condition": {
        "StringEquals": { "ssm:resourceTag/Environment": "prod" }
      }
    },
    {
      "Sid": "AllowedSessionDocuments",
      "Effect": "Allow",
      "Action": "ssm:StartSession",
      "Resource": [
        "arn:aws:ssm:ap-east-1::document/AWS-StartPortForwardingSessionToRemoteHost",
        "arn:aws:ssm:ap-east-1:111122223333:document/SSM-SessionManagerRunShell"
      ]
    },
    {
      "Sid": "ManageOwnSessions",
      "Effect": "Allow",
      "Action": ["ssm:TerminateSession", "ssm:ResumeSession"],
      "Resource": "arn:aws:ssm:*:*:session/${aws:userid}-*"
    },
    {
      "Sid": "EiceTunnel",
      "Effect": "Allow",
      "Action": "ec2-instance-connect:OpenTunnel",
      "Resource": "arn:aws:ec2:ap-east-1:111122223333:instance-connect-endpoint/eice-0123456789abcdef0",
      "Condition": {
        "NumericEquals": { "ec2-instance-connect:remotePort": "22" },
        "IpAddress": { "ec2-instance-connect:privateIpAddress": "10.20.16.0/20" },
        "NumericLessThanEquals": { "ec2-instance-connect:maxTunnelDuration": "3600" }
      }
    },
    {
      "Sid": "EiceSendSshPublicKey",
      "Effect": "Allow",
      "Action": "ec2-instance-connect:SendSSHPublicKey",
      "Resource": "arn:aws:ec2:ap-east-1:111122223333:instance/*",
      "Condition": {
        "StringEquals": { "ec2:osuser": "ec2-user" }
      }
    },
    {
      "Sid": "Describe",
      "Effect": "Allow",
      "Action": ["ec2:DescribeInstances", "ec2:DescribeInstanceConnectEndpoints"],
      "Resource": "*"
    }
  ]
}
```

### Console steps {#console-setup-admin-access}

1. Open the IAM console at https://console.aws.amazon.com/iam/. Choose **Roles**, then **Create role**.
2. For **Trusted entity type**, choose **AWS service**. Under **Use case**, choose **EC2**, then choose **Next**.
3. On the **Add permissions** page, use the **Search** field to find **AmazonSSMManagedInstanceCore** and select the check box next to it. Choose **Next**.
4. For **Role name**, enter `ssm-managed-instance`, then choose **Create role**. The console also creates an instance profile with the same name (not verified against the current console). Choose this role when you launch instances that Systems Manager should manage.
5. Open the Amazon EC2 console at https://console.aws.amazon.com/ec2/ and choose Asia Pacific (Hong Kong) ap-east-1 in the Region selector. Choose **Security Groups**, then **Create security group**. Enter `ssm-endpoints` as the name and `HTTPS from the VPC to Systems Manager interface endpoints` as the description. For **VPC**, choose your VPC.
6. Under **Inbound rules**, choose **Add rule**. Set **Type** to HTTPS and **Source** to `10.20.0.0/16`. Under **Outbound rules**, delete the default rule that allows all outbound traffic, so the group matches the Terraform code. Choose **Create security group**.
7. Open the Amazon VPC console at https://console.aws.amazon.com/vpc/ in ap-east-1. Choose **Endpoints**, then **Create endpoint**.
8. For **Type**, choose **AWS services**. For **Service name**, choose `com.amazonaws.ap-east-1.ssm`. For **VPC**, choose your VPC.
9. Keep **Additional settings**, **Enable DNS name** selected. For **Subnets**, select the private app subnet in each Availability Zone. For **IP address type**, choose **IPv4**. For **Security groups**, choose `ssm-endpoints`. For **Policy**, keep **Full access**.
10. Choose **Add new tag** and add the key `Name` with the value `ssm-ssm`. Choose **Create endpoint**.
11. Repeat steps 7 to 10 for `com.amazonaws.ap-east-1.ssmmessages` and `com.amazonaws.ap-east-1.ec2messages`. Add `com.amazonaws.ap-east-1.logs` too if you send session logs to CloudWatch Logs.
12. In the EC2 console, create a security group named `admin-target` with the description `Attach to instances that accept SSH from the EICE`, in your VPC, with no inbound rules.
13. Create a security group named `eice` with the description `EC2 Instance Connect Endpoint`. Under **Outbound rules**, delete the default rule. Choose **Add rule**, set **Type** to **SSH**, and choose the `admin-target` security group as the destination. Choose **Create security group**.
14. Select `admin-target` and add an inbound rule with **Type** set to **SSH** and the `eice` security group as the **Source**. The labels of the edit rules dialog are not covered by the procedure used here (not verified against the current console).
15. In the VPC console, choose **Endpoints**, then **Create endpoint**. For **Name tag**, enter `eice`. For **Type**, choose **EC2 Instance Connect Endpoint**.
16. Under **Network settings**, for **VPC**, choose your VPC. Expand **Additional settings** and leave **Preserve Client IP** cleared. For **Security groups**, choose `eice`. For **Subnet**, choose the first private app subnet. For **IP address type**, choose **IPv4**. Choose **Create endpoint**.
17. Wait until the endpoint status changes from **Pending** to **Available**.
18. In the IAM console, choose **Policies**, then **Create policy**. In the **Policy editor** section, choose **JSON** and paste the engineer policy above with your own account ID and endpoint ID. Choose **Next**.
19. Type a **Policy Name**, for example `engineer-admin-access`, and a **Description**. Choose **Create policy**, then attach the policy to the group or role that your engineers use.

The console leaves **Preserve Client IP** cleared by default, while the Terraform resource defaults `preserve_client_ip` to `true`. If Terraform manages these resources, use the console only to inspect them, because console changes show up as drift on the next `terraform plan`.

## Connecting (CLI)

Illustrative commands with placeholder IDs. Session Manager needs the Session Manager plugin
installed locally.

```bash
# Shell on a private instance, no SSH key and no open port
aws ssm start-session --region ap-east-1 --target i-0123456789abcdef0

# Forward local port 5432 to a private RDS endpoint through an SSM-managed instance
aws ssm start-session --region ap-east-1 \
  --target i-0123456789abcdef0 \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters '{"host":["mydb.example.ap-east-1.rds.amazonaws.com"],"portNumber":["5432"],"localPortNumber":["5432"]}'
# then: psql -h localhost -p 5432 -U app_user appdb

# SSH through the EC2 Instance Connect Endpoint. Without --private-key-file the CLI pushes a temporary
# key (needs SendSSHPublicKey and EC2 Instance Connect on the instance)
aws ec2-instance-connect ssh --region ap-east-1 \
  --instance-id i-0123456789abcdef0 --os-user ec2-user --connection-type eice

# Plain OpenSSH with your own key, using open-tunnel as the proxy
ssh -i my-key.pem ec2-user@i-0123456789abcdef0 \
  -o ProxyCommand='aws ec2-instance-connect open-tunnel --instance-id i-0123456789abcdef0'

# RDP to a Windows instance: open a local listener on 13389, then point the RDP client at localhost:13389
aws ec2-instance-connect open-tunnel --region ap-east-1 \
  --instance-id i-0123456789abcdef0 --remote-port 3389 --local-port 13389
```

On Windows PowerShell, the JSON in `--parameters` needs different quoting; the shorthand form
`host="mydb.example.ap-east-1.rds.amazonaws.com",portNumber="5432",localPortNumber="5432"` is easier.

### Console steps {#console-connect}

1. To open a shell with Session Manager, open the AWS Systems Manager console at https://console.aws.amazon.com/systems-manager/ in ap-east-1.
2. Choose **Session Manager**, then **Start session**.
3. Optionally enter a description in **Reason for session**. For **Target instances**, choose the option button next to `i-0123456789abcdef0`.
4. Choose **Start session**. A shell opens in the browser.
5. To use SSH through the EC2 Instance Connect Endpoint instead, open the Amazon EC2 console at https://console.aws.amazon.com/ec2/ in ap-east-1 and choose **Instances**.
6. Select the instance and choose **Connect**. Choose the **EC2 Instance Connect** tab.
7. For **Connection type**, choose **Connect using a Private IP**, then choose **Private IPv4 address**.
8. For **EC2 Instance Connect Endpoint**, choose `eice-0123456789abcdef0`. For **Username**, keep `ec2-user` or enter the user name of your AMI.
9. For **Max tunnel duration (seconds)**, enter a value up to `3600` that your IAM policy allows. Choose **Connect**. A terminal opens in the browser.

The console cannot forward local ports. Database port forwarding, plain OpenSSH with your own key, and RDP through `open-tunnel` need the CLI commands above.

## Quotas

| Item | Value | Adjustable |
| --- | --- | --- |
| EC2 Instance Connect Endpoints per account per Region | 5 | No |
| EC2 Instance Connect Endpoints per VPC | 1 | No |
| EC2 Instance Connect Endpoints per subnet | 1 | No |
| Concurrent connections per EC2 Instance Connect Endpoint | 20 | No |
| Maximum EICE connection duration | 1 hour | Can be lowered with IAM, not raised |
| Session Manager idle timeout | 20 minutes default, 1 to 60 minutes | Yes, in preferences |
| Interface VPC endpoints per VPC | 50 | Yes |

## Cost notes

No exact prices; check the pricing pages for your Region.

- **Session Manager** on EC2 instances has no additional charge. The cost is the network path:
  three interface endpoints (`ssm`, `ssmmessages`, `ec2messages`) are billed per hour per AZ plus per
  GB. In a VPC that already has NAT gateways, using NAT instead of endpoints can be cheaper for a
  small fleet; endpoints win on isolation (no internet path needed). Sessions to hybrid and
  multicloud nodes (on-premises servers registered with Systems Manager) are billed per session
  from September 30, 2026.
- **EC2 Instance Connect Endpoint**: no additional charge; cross-AZ data transfer is billed if the
  endpoint and instance are in different AZs.
- **Classic bastion**: EC2 instance, EBS, public IPv4 address, and your time patching it.
- **Session logs**: S3 storage or CloudWatch Logs ingestion and storage.

## Security best practices

- Remove all inbound 22 and 3389 rules from `0.0.0.0/0`. AWS Config managed rules or Security Hub
  controls can flag them.
- Scope `ssm:StartSession` with resource tags and allowed documents; do not grant `ssm:*`.
- Prefer port forwarding to databases over running database clients on the instance.
- Turn on KMS encryption and session logging for shell sessions; keep logs in a bucket that admins
  cannot delete from.
- Limit EICE with `remotePort`, `privateIpAddress` and `maxTunnelDuration` conditions.
- Keep the `AmazonSSMManagedInstanceCore` instance role minimal; put application permissions in a
  separate policy.
- Use VPC endpoint policies on the SSM endpoints if you need to restrict which accounts can be
  reached through them.

## Monitoring and auditing

- **CloudTrail** records `StartSession`, `ResumeSession` and `TerminateSession` for Session Manager
  and the EICE `OpenTunnel` and `CreateInstanceConnectEndpoint` calls, with the IAM identity.
  Send CloudTrail to a central account.
- **EventBridge** can react to Session Manager session events, for example to notify a channel when
  someone opens a shell in production.
- **Session logs** in S3 or CloudWatch Logs show the commands and output of shell sessions.
- **Fleet Manager / managed nodes** view shows which instances are online in Systems Manager; an
  instance missing there is the first thing to check when `start-session` fails.

Troubleshooting `start-session`:

| Symptom | Likely cause |
| --- | --- |
| `TargetNotConnected` | Agent not running, instance profile missing, or no path to the SSM endpoints |
| Instance never appears as managed | Endpoint security group does not allow 443 from the instance subnet, or private DNS is off |
| Works with NAT, fails with endpoints | Custom DNS server cannot resolve the endpoint private DNS names; forward `amazonaws.com` queries to the Route 53 Resolver |
| `SessionManagerPlugin is not found` | Session Manager plugin not installed on your machine |

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Interface endpoints without `enableDnsHostnames` | Agent still tries public endpoints | Enable both VPC DNS attributes and `private_dns_enabled` |
| Forgetting `ec2messages` for older agents | Some instances never register | Create it, or upgrade SSM Agent to 3.3.40.0 or later |
| Expecting session logs for port forwarding | Empty logs for database tunnels | Logging covers shell sessions only; audit tunnels via CloudTrail and database logs |
| Terraform `preserve_client_ip` default | Connections fail because instance SG does not allow the client IP | Set `preserve_client_ip = false` and allow the endpoint SG |
| Second EICE in the same VPC | Creation fails | Only 1 per VPC; share it |
| Using EICE for file copies | Slow or throttled transfers | Use S3 for bulk data |
| Long EICE sessions | Disconnected after one hour | Expected; reconnect, or use Session Manager |
| Bastion SG open to `0.0.0.0/0` "temporarily" | Brute-force attempts in logs | Allowlist office ranges or remove the bastion |

## Production checklist

- [ ] No security group allows 22 or 3389 from `0.0.0.0/0`
- [ ] Instances have SSM Agent and `AmazonSSMManagedInstanceCore` (or Default Host Management Configuration)
- [ ] `ssm`, `ssmmessages`, `ec2messages` interface endpoints (or NAT) in every private VPC
- [ ] Session Manager preferences: idle timeout, KMS encryption, S3 or CloudWatch logging
- [ ] IAM policies scoped by tag and document; engineers can only end their own sessions
- [ ] One EICE per VPC with `preserve_client_ip = false` and IAM conditions
- [ ] CloudTrail and session logs delivered to a central account
- [ ] Break-glass procedure documented and tested
- [ ] Classic bastion removed, or hardened and allowlisted if still required

## References

- [AWS Systems Manager Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html)
- [Start a session (including port forwarding)](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html)
- [Improve the security of EC2 instances by using VPC endpoints for Systems Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-create-vpc.html)
- [Configure instance permissions required for Systems Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-instance-permissions.html)
- [Logging session activity](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-logging.html)
- [Specify an idle session timeout value](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-preferences-timeout.html)
- [Turn on KMS key encryption of session data](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-preferences-enable-encryption.html)
- [Auditing session activity](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-auditing.html)
- [Connect to your instances using EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/connect-with-ec2-instance-connect-endpoint.html)
- [Quotas for EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/eice-quotas.html)
- [Security groups for EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/eice-security-groups.html)
- [Grant permissions to use EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/permissions-for-ec2-instance-connect-endpoint.html)
- [Connect to an instance using EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/connect-using-eice.html)
- [AWS CLI reference: ec2-instance-connect ssh](https://docs.aws.amazon.com/cli/latest/reference/ec2-instance-connect/ssh.html)
- [AWS Systems Manager endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/ssm.html)
- [EC2 Instance Connect endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/ec2-instance-connect.html)
- [AWS Systems Manager pricing](https://aws.amazon.com/systems-manager/pricing/)
- [Create a role to delegate permissions to an AWS service](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-service.html)
- [Create IAM policies (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_create-console.html)
- [Create a security group for your Amazon EC2 instance](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/creating-security-group.html)
- [Access an AWS service using an interface VPC endpoint](https://docs.aws.amazon.com/vpc/latest/privatelink/create-interface-endpoint.html)
- [Create an EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/create-ec2-instance-connect-endpoints.html)
- [Terraform: aws_ec2_instance_connect_endpoint](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ec2_instance_connect_endpoint)
