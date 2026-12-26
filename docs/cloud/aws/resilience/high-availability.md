---
sidebar_position: 1
title: High availability on AWS
description: Design highly available workloads on AWS with Multi-AZ by default, N+1 sizing, static stability, zonal shift, multi-Region failover and regular resilience testing.
author: ShigureDD
tags:
  - AWS
  - High Availability
  - Resilience
  - Disaster Recovery
keywords:
  - Multi-AZ
  - Availability Zones
  - static stability
  - zonal shift
  - zonal autoshift
  - Application Recovery Controller
  - Aurora Global Database
  - DynamoDB global tables
  - AWS Fault Injection Service
  - Resilience Hub
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# High availability on AWS

Most outages that hurt are not a whole Region going dark. They are one instance, one Availability Zone (AZ), one bad deploy or one dependency nobody listed. This page is a practical guide to designing workloads on AWS that keep serving through those failures, with examples in ap-east-1 (Hong Kong) as the primary Region and ap-southeast-1 (Singapore) as the standby.

:::note
Facts on this page were checked against AWS documentation on 2026/12/17. Features, defaults and Region support change often, so re-check the linked pages in [References](#references) before you rely on a number.
:::

## What high availability means

Three terms get mixed up:

- **High availability (HA):** the workload keeps serving through common failures (an instance, a node, an AZ) with little or no user-visible downtime. Recovery is automatic and usually stays inside one Region.
- **Fault tolerance:** a stronger goal where users see no interruption at all, because redundant components are already active and absorb the failure.
- **Disaster recovery (DR):** getting back after a larger event, such as a Region-level problem, data corruption or a compromised account. DR is measured by recovery time objective (RTO) and recovery point objective (RPO). The AWS DR whitepaper groups strategies into backup and restore, pilot light, warm standby and multi-site active/active.

HA does not replace backups. A bad deploy or a `DELETE` without a `WHERE` replicates to every AZ and every replica in seconds. Backup and restore is the strategy that protects you from data loss or corruption.

### The nines

Downtime budgets for common targets (365-day year, month as one twelfth of a year, about 730 hours):

| Availability | Downtime per year | Downtime per month |
| --- | --- | --- |
| 99% | 3.65 days | 7.3 hours |
| 99.9% | 8.76 hours | 43.8 minutes |
| 99.95% | 4.38 hours | 21.9 minutes |
| 99.99% | 52.6 minutes | 4.38 minutes |
| 99.999% | 5.26 minutes | 26.3 seconds |

Each extra nine cuts the budget by ten. At 99.99% a single 5-minute manual failover uses the whole month.

### Availability math

The AWS Well-Architected Reliability Pillar gives two rules:

```text
Hard dependencies in series:   A = A1 x A2 x ... x An
  example: 99.99% x 99.99% x 99.99% = 99.97%

Redundant, independent parts:  A = 1 - (1 - A1) x (1 - A2) x ... x (1 - An)
  example: two components at 99.9% = 99.9999%

From operations data:          A = MTBF / (MTBF + MTTR)
```

A worked example with illustrative numbers (assumptions, not AWS SLAs):

```text
Single AZ: ALB 99.99%, one app instance 99.5%, one database 99.5%
  A = 0.9999 x 0.995 x 0.995       = 98.99%     (about 3.7 days down per year)

Multi-AZ: app tier in 3 AZs, database with a standby in a second AZ
  app tier = 1 - 0.005^3           = 99.9999875%
  database = 1 - 0.005^2           = 99.9975%
  A = 0.9999 x 0.999999875 x 0.999975 = 99.987%  (about 66 minutes per year)
```

Two lessons:

1. Redundancy turns the weakest link into the strongest. After the change, the load balancer (a single serial dependency in this model) dominates the downtime, so it becomes the next thing to look at.
2. The parallel formula only holds if failures are **independent**. Two replicas in the same AZ, behind the same misconfigured security group, or rolled out by the same broken pipeline fail together. Failover time also counts: a 60-second database failover is downtime the formula above ignores.

## AWS fault isolation boundaries

AWS gives you layers of isolation. HA design is mostly about placing copies of your workload on the right side of these boundaries.

| Boundary | What it is | Notes for HK and SG |
| --- | --- | --- |
| Region | A separate geographic area with its own set of AZs | ap-east-1 has 3 AZs and is an opt-in Region, so it must be enabled for the account before use. ap-southeast-1 has 3 AZs and is enabled by default. |
| Availability Zone | An isolated location inside a Region, designed so a failure in one AZ does not spread to the others | Spread every tier across all three AZs. |
| Local Zone | An extension of a Region placed close to users, with its own internet connection | Useful for latency. Treat it as one more single location, not as a substitute for Multi-AZ. |

Services also have a scope, which tells you who handles redundancy:

- **Zonal services** live in one AZ: an EC2 instance, a subnet, an EBS volume (by default), an RDS Single-AZ instance. You get HA by running copies in several AZs.
- **Regional services** are spread across AZs by AWS: S3, DynamoDB, SQS, Lambda. You get Multi-AZ resilience without extra work, as long as you do not pick a single-AZ option.
- **Global services** such as IAM, Route 53 and CloudFront have a control plane in a single Region and a data plane that runs outside that Region (in every Region for IAM, at edge locations for Route 53 and CloudFront). According to the AWS Fault Isolation Boundaries whitepaper, the control planes of IAM, Route 53 and CloudFront are in us-east-1, and the control plane of Amazon Application Recovery Controller (ARC) is in us-west-2.

### Control plane, data plane and static stability

- The **control plane** is the set of APIs that create, change and delete resources: launch an instance, edit a DNS record, create an IAM role.
- The **data plane** is what serves traffic: the running instance, the DNS answers, the IAM authentication of each request.

Data planes are simpler and are designed to keep working even if the control plane is impaired. A design is **statically stable** when it keeps working during an impairment without needing any control plane change. In practice:

- Pre-provision capacity in every AZ instead of planning to launch instances during an AZ event. The FIS AZ power interruption scenario models exactly this: EC2 launch calls into the impaired AZ fail.
- Fail over with mechanisms that are already configured, such as Route 53 health checks with failover records or ARC routing controls, instead of editing DNS records during an incident.
- Create IAM roles, secrets, certificates and security groups in the standby Region ahead of time.

## Multi-AZ by layer

| Layer | Service | How to make it Multi-AZ | Watch out for |
| --- | --- | --- | --- |
| DNS | Route 53 | Global data plane. Use health checks with failover or other routing policies. | The SLA credit table starts below 100% for the DNS query data plane. Record changes go through the control plane. |
| Edge | CloudFront | Origin group with a primary and a secondary origin | Fails over only for `GET`, `HEAD` and `OPTIONS` requests. |
| Load balancing | ALB, NLB | Enable subnets in all three AZs | ALB cross-zone load balancing is always on at the load balancer level (can be turned off per target group). NLB cross-zone is off by default. |
| Compute | EC2 Auto Scaling | One group across three AZs, balanced best effort | Balanced best effort launches in another AZ if one AZ fails to launch. |
| Compute | ECS | AZ spread placement strategy | AZ rebalancing is on by default for eligible services since September 5, 2025. |
| Compute | EKS | Node groups in three AZs plus topology spread constraints | Spread on `topology.kubernetes.io/zone`, not only on hostname. |
| Compute | Lambda | Runs in multiple AZs automatically | In a VPC, give the function subnets in multiple AZs. |
| Relational | RDS Multi-AZ DB instance | One standby in another AZ | Failover typically 60 to 120 seconds. |
| Relational | RDS Multi-AZ DB cluster | Writer plus two readable standbys in three AZs | Failover typically under 35 seconds. |
| Relational | Aurora | Storage keeps copies across three AZs. Add a replica in another AZ. | With a replica, failover typically under 60 seconds and often under 30. Without one, recovery typically takes under 10 minutes. |
| NoSQL | DynamoDB | Regional, replicated across three AZs automatically | 99.99% availability SLA for a single-Region table. |
| Cache | ElastiCache (Valkey, Redis OSS) | Multi-AZ with automatic failover to a read replica | The primary endpoint follows the promoted replica. Reader code that uses node endpoints must be updated. |
| Object | S3 | Standard, Intelligent-Tiering, Standard-IA and Glacier classes store data in at least three AZs | S3 One Zone-IA and S3 Express One Zone are single-AZ. |
| Block | EBS | Snapshots, or the newer EBS Multi-AZ volumes | A standard volume lives in one AZ. See below. |
| File | EFS | Regional file system | EFS One Zone can lose data if its AZ is lost. |

Notes on the less obvious rows:

- **Clients must reconnect.** RDS failover changes the DNS record behind the endpoint. The RDS docs recommend a JVM DNS cache TTL of 60 seconds or less, otherwise the app keeps calling the old host after failover.
- **EBS Multi-AZ volumes** are a newer option: synchronous replication to a standby in a second AZ, RPO zero, and failover designed to finish in under 10 seconds 99% of the time. They support gp3 and io2 on Nitro instances, must be created as Multi-AZ (convert an existing volume through a snapshot), and add write latency. AWS lists the Regions where they are not available; ap-east-1 and ap-southeast-1 are not on that list, but check before you plan around them.
- **One-AZ shortcuts.** S3 One Zone-IA, EFS One Zone, a single NAT gateway and a self-managed database on one EC2 instance are all fine for dev. In production they quietly put an AZ back into the serial path.

For EKS, a topology spread constraint keeps replicas balanced across AZs:

```yaml
spec:
  replicas: 3
  template:
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: orders-api
```

`ScheduleAnyway` prefers balance but still schedules pods if an AZ is down. `DoNotSchedule` enforces the skew strictly and can leave pods pending during an AZ outage. See [EKS vs ECS](../compute/eks-vs-ecs.md) for choosing between the two orchestrators.

AWS documents the EKS console **Resources** page for viewing Kubernetes resources only, so apply this manifest with `kubectl apply` or your deployment pipeline.

A typical Multi-AZ layout in ap-east-1:

```mermaid
flowchart TD
  users["Users"] --> r53["Route 53"]
  r53 --> alb["Application Load Balancer"]
  subgraph az1["AZ ap-east-1a"]
    app1["ECS tasks or ASG instances"]
    writer["Aurora writer"]
  end
  subgraph az2["AZ ap-east-1b"]
    app2["ECS tasks or ASG instances"]
    reader["Aurora reader (failover target)"]
  end
  subgraph az3["AZ ap-east-1c"]
    app3["ECS tasks or ASG instances"]
  end
  alb --> app1
  alb --> app2
  alb --> app3
  app1 --> writer
  app2 --> writer
  app3 --> writer
  writer -.->|"shared cluster volume"| reader
```

## Size for losing an AZ (N+1)

Spreading across AZs only helps if the surviving AZs can carry the load. If you run in N AZs and need capacity C at peak, each AZ must hold C / (N - 1):

| AZs | Capacity per AZ | Total provisioned | Overhead |
| --- | --- | --- | --- |
| 2 | 100% of peak | 200% | +100% |
| 3 | 50% of peak | 150% | +50% |

Three AZs are cheaper than two for the same protection. Both ap-east-1 and ap-southeast-1 have three AZs, so design for three.

Do not count on auto scaling to rebuild the missing third during the event. Launches into the impaired AZ fail, every customer in the Region scales out at the same time, and the ARC docs tell you to pre-scale rather than rely on auto scaling when you shift traffic. Keep the N+1 capacity running.

### Zonal shift and zonal autoshift

ARC offers two Multi-AZ recovery tools:

- **Zonal shift:** you move traffic away from one AZ for a supported resource (ALB, NLB, EC2 Auto Scaling groups and EKS, among others). A shift expires after a time you choose, from 1 minute up to 3 days, and can be extended. Use it when your metrics show one AZ misbehaving even if AWS has not declared anything.
- **Zonal autoshift:** AWS starts the shift for you when it detects an AZ impairment. You must configure practice runs, which AWS runs weekly to prove your workload survives losing an AZ.

Zonal shift is available in ap-east-1. Both features assume N+1 capacity; shifting away from an AZ without spare capacity elsewhere just moves the outage.

## Multi-Region

Multi-Region is expensive in money, latency and operational effort. Choose it when a business or regulatory requirement, or an RTO, cannot be met inside one Region. For many workloads, Multi-AZ plus cross-Region backups is the right answer.

| Strategy | Standby Region | Cost | Recovery |
| --- | --- | --- | --- |
| Backup and restore | Backups only | Lowest | Slowest |
| Pilot light | Data replicated, compute off or minimal | Low | Slow |
| Warm standby | Scaled-down full stack running | Medium | Fast |
| Multi-site active/active | Full stack serving traffic | Highest | Fastest |

**Active-passive** (pilot light, warm standby) keeps one Region serving and the other ready. **Active-active** serves from both, which needs data that can be written in two Regions and an answer for write conflicts.

### Example: ap-east-1 primary, ap-southeast-1 standby

**Traffic**

- Route 53 failover records with health checks give a simple, data-plane failover.
- ARC routing controls act as manual on/off switches for each Region. Their state lives in a cluster of five redundant Regional endpoints, so you can flip them during an incident without depending on a single Region.
- ARC Region switch orchestrates the whole runbook as a plan of ordered steps (scale up compute, promote databases, shift traffic) and supports active/passive failover and failback as well as active/active shift-away and return. It is available in both ap-east-1 and ap-southeast-1.

**Data**

- **Aurora Global Database:** a primary cluster in one Region and up to 10 read-only secondary Regions, with ap-east-1 supported for Aurora MySQL and Aurora PostgreSQL (check the versions page). Use **switchover** for planned moves (no data loss) and **failover** for outages, where RPO is typically measured in seconds and RTO can be in the order of minutes.
- **DynamoDB global tables:** two consistency modes. Multi-Region eventual consistency (MREC, the default) replicates asynchronously with last-writer-wins and works in every DynamoDB Region. Multi-Region strong consistency (MRSC) gives RPO zero for acknowledged writes but needs exactly three Regions (three replicas, or two replicas plus a witness) from a supported list. On 2026/12/17 that list includes ap-southeast-1 but not ap-east-1, so a Hong Kong plus Singapore pair uses MREC. The mode cannot be changed after creation.
- **S3 Cross-Region Replication (CRR):** asynchronous object copy to a bucket in another Region. With S3 Replication Time Control, 99.99% of new objects replicate within 15 minutes, backed by an SLA.

**Things that break failovers**

- The standby Region was never deployed with the same IaC, so a parameter, quota or IAM role is missing.
- The runbook needs a control plane action in an impaired Region.
- Nobody has run it since the last architecture change.

## Test it

An untested failover is a hope, not a plan.

- **AWS FIS AZ Availability: Power Interruption.** This scenario simulates a complete power loss in one AZ: zonal EC2, EKS and ECS compute stops, launches into that AZ fail, subnet connectivity is lost, RDS and ElastiCache fail over and EBS volumes stop responding. By default it injects 30 minutes of interruption followed by 30 minutes of recovery symptoms, and targets instances tagged `AzImpairmentPower`. FIS is available in ap-east-1 and ap-southeast-1.
- **Game days.** Write the runbook, run it in staging, then in production at low traffic. Measure time to detect and time to recover, and compare them with your RTO.
- **Zonal autoshift practice runs.** Once configured, they prove every week that you can lose an AZ.
- **AWS Resilience Hub.** Define RTO and RPO targets per application, assess the architecture against them and get recommendations. Available in ap-east-1 and ap-southeast-1.

Release safety matters too: most incidents start with a change. See [zero-downtime rolling deploys](../compute/zero-downtime-rolling-deploy.md).

## Checklist

- Every tier runs in three AZs, including NAT gateways, caches and databases.
- Capacity is N+1: losing one AZ still leaves enough to serve peak.
- No single-AZ storage classes or file systems in production data paths.
- Database failover is tested and apps reconnect (short DNS cache, retries with backoff).
- Health checks test real dependencies, and load balancers remove bad targets.
- Recovery uses data plane mechanisms; nothing needs a control plane call during an incident.
- Zonal shift is enabled for supported resources, and zonal autoshift practice runs pass.
- Backups exist, are copied to a second Region if needed, and restores are tested.
- If multi-Region: the standby is deployed by the same IaC, failover and failback are rehearsed.
- An FIS AZ power interruption experiment has passed in staging.
- RTO and RPO are written down and agreed with the business.

## References

- [AWS Fault Isolation Boundaries whitepaper](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/abstract-and-introduction.html)
- [Static stability](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/static-stability.html)
- [Global services](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/global-services.html)
- [Reliability Pillar: Availability](https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/availability.html)
- [Disaster recovery options in the cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html)
- [AWS Regions](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html)
- [How Local Zones work](https://docs.aws.amazon.com/local-zones/latest/ug/how-local-zones-work.html)
- [Route 53 failover routing](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy-failover.html)
- [Route 53 health checks](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover.html)
- [Route 53 SLA](https://aws.amazon.com/route53/sla/)
- [CloudFront origin failover](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/high_availability_origin_failover.html)
- [How Elastic Load Balancing works](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html)
- [EC2 Auto Scaling AZ distribution](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-availability-zone-balanced.html)
- [Balancing an Amazon ECS service across AZs](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service-rebalancing.html)
- [EKS best practices: applications](https://docs.aws.amazon.com/eks/latest/best-practices/application.html)
- [View Kubernetes resources in the AWS Management Console](https://docs.aws.amazon.com/eks/latest/userguide/view-kubernetes-resources.html)
- [Kubernetes topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Lambda resilience](https://docs.aws.amazon.com/lambda/latest/dg/security-resilience.html)
- [RDS Multi-AZ DB instance failover](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html)
- [RDS Multi-AZ DB clusters](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html)
- [RDS Multi-AZ DB cluster failover](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts-failover.html)
- [Aurora high availability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html)
- [Aurora storage reliability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Overview.StorageReliability.html)
- [Aurora Global Database](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html)
- [Aurora Global Database switchover and failover](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database-disaster-recovery.html)
- [Aurora Global Database supported Regions](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.Aurora_Fea_Regions_DB-eng.Feature.GlobalDatabase.html)
- [DynamoDB resilience](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/disaster-recovery-resiliency.html)
- [DynamoDB global tables](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GlobalTables.html)
- [DynamoDB multi-Region strong consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/global-tables-mrsc.html)
- [ElastiCache Multi-AZ](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html)
- [S3 data durability](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DataDurability.html)
- [S3 storage classes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html)
- [S3 replication](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication.html)
- [EBS volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes.html)
- [EBS Multi-AZ volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-multi-az-volumes.html)
- [EFS features](https://docs.aws.amazon.com/efs/latest/ug/features.html)
- [What is ARC](https://docs.aws.amazon.com/r53recovery/latest/dg/what-is-route53-recovery.html)
- [ARC zonal shift](https://docs.aws.amazon.com/r53recovery/latest/dg/arc-zonal-shift.html)
- [Zonal shift supported resources](https://docs.aws.amazon.com/r53recovery/latest/dg/arc-zonal-shift.resource-types.html)
- [Zonal shift Region availability](https://docs.aws.amazon.com/r53recovery/latest/dg/introduction-regions-zonal.html)
- [ARC zonal autoshift](https://docs.aws.amazon.com/r53recovery/latest/dg/arc-zonal-autoshift.html)
- [ARC routing control Region availability](https://docs.aws.amazon.com/r53recovery/latest/dg/introduction-regions-routing.html)
- [ARC Region switch](https://docs.aws.amazon.com/r53recovery/latest/dg/region-switch.html)
- [Region switch Region availability](https://docs.aws.amazon.com/r53recovery/latest/dg/aws-regions-rs.html)
- [FIS AZ Availability: Power Interruption](https://docs.aws.amazon.com/fis/latest/userguide/az-availability-scenario.html)
- [FIS endpoints](https://docs.aws.amazon.com/general/latest/gr/fis.html)
- [What is AWS Resilience Hub](https://docs.aws.amazon.com/resilience-hub/latest/userguide/what-is.html)
- [Resilience Hub endpoints](https://docs.aws.amazon.com/general/latest/gr/resiliencehub.html)
