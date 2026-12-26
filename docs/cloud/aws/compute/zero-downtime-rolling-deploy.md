---
sidebar_position: 2
description: How to get zero-downtime rolling deployments on Kubernetes (EKS) and ECS behind an ALB, using readiness checks, preStop hooks, graceful shutdown and connection draining.
author: ShigureDD
tags:
  - AWS
  - EKS
  - ECS
  - Deployment
keywords:
  - rolling update
  - graceful shutdown
  - SIGTERM
  - preStop
  - deregistration delay
  - NestJS
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Zero-Downtime Rolling Deploys

A rolling deploy replaces old pods or tasks with new ones a few at a time. It only has zero
downtime if **every request in flight finishes** and **no new request reaches a container that
is shutting down**. On a production website, I verified this with a load test running
during the deploy: 2,012 requests, 0 errors.

## The shutdown race

```mermaid
sequenceDiagram
    participant Orchestrator
    participant Pod as Old Pod / Task
    participant LB as ALB
    Orchestrator->>Pod: SIGTERM (and remove from endpoints)
    Orchestrator->>LB: Deregister target
    Note over LB: Deregistration is not instant:<br/>new requests can still arrive
    LB-->>Pod: Request (still routed!)
    Pod-->>LB: Connection refused (502 to the user)
```

The fix: **keep serving for a few seconds after `SIGTERM`**, then drain and exit.

## Kubernetes (EKS)

```yaml
apiVersion: apps/v1
kind: Deployment
spec:
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1          # add one new pod before removing an old one
      maxUnavailable: 0    # never drop below desired capacity
  template:
    spec:
      terminationGracePeriodSeconds: 60
      containers:
        - name: web
          readinessProbe:            # only route traffic once the app is ready
            httpGet: { path: /health, port: 3000 }
            periodSeconds: 5
            failureThreshold: 2
          lifecycle:
            preStop:                 # wait for the LB to stop sending traffic
              exec:
                command: ["sleep", "15"]
```

- `maxUnavailable: 0` + `maxSurge: 1` keeps full capacity during the rollout.
- `preStop` runs **before** `SIGTERM` is sent. The sleep gives the load balancer time to
  deregister the pod. (The image needs a `sleep` binary. Distroless images may not have one. The
  built-in `preStop: { sleep: { seconds: 15 } }` lifecycle action, stable since Kubernetes 1.34,
  avoids that.)
- `terminationGracePeriodSeconds` must be longer than the preStop sleep plus your drain time.
- If you use the AWS Load Balancer Controller with IP targets, also tune the target group's
  **deregistration delay** (the default of 300 s is usually far too long for a web app).

The EKS console only displays Kubernetes resources, so apply these settings with `kubectl` or your
GitOps tool. For a target group that the AWS Load Balancer Controller created, set the deregistration
delay with the `alb.ingress.kubernetes.io/target-group-attributes` annotation instead of the EC2 console.

## ECS

```json
{
  "deploymentConfiguration": {
    "minimumHealthyPercent": 100,
    "maximumPercent": 200,
    "deploymentCircuitBreaker": { "enable": true, "rollback": true }
  }
}
```

- `minimumHealthyPercent: 100` starts new tasks before stopping old ones.
- The circuit breaker rolls back automatically if new tasks keep failing health checks.
- Set the container `stopTimeout` (seconds between `SIGTERM` and `SIGKILL`) to cover the drain.
  On Fargate the default is 30 s and the maximum is 120 s.
- Set the ALB **deregistration delay** to just above your longest normal request.
- Besides rolling updates, the ECS deployment controller now also has built-in blue/green, linear
  and canary strategies with ALB traffic shifting and alarm-based rollback, if you need them.

### Console steps {#console-ecs-rolling-deploy}

Set the stop timeout in a new task definition revision first, then point the service at that revision.

1. Open the Amazon ECS console at https://console.aws.amazon.com/ecs/v2. In the Region selector on
   the navigation bar, choose **Asia Pacific (Hong Kong)** (`ap-east-1`).
2. In the navigation pane, choose **Task definitions**. Choose your task definition, select the
   current revision, and then choose **Create new revision**, **Create new revision**.
3. Select the `web` container. Expand **Container timeouts** and enter a **Stop timeout** that covers
   your drain time, for example `60` seconds. Fargate allows up to 120.
4. Verify the information, and then choose **Update** to create the revision.
5. In the navigation pane, choose **Clusters** and choose your cluster. In the **Services** section,
   select the check box next to the service, and then choose **Update**.
6. For **Task definition**, choose the task definition family and the new revision.
7. Expand **Deployment options**. For **Deployment strategy**, choose **Rolling update**. Enter `100`
   for **Min running tasks %** and `200` for **Max running tasks %**.
8. Expand **Deployment failure detection**. Select **Use the Amazon ECS deployment circuit breaker**
   and **Rollback on failures**.
9. Choose **Update**.
10. Watch the service until the new tasks run the new revision and the old tasks have stopped. A load
    test running during the deploy should show 0 errors.

To set the deregistration delay on the target group that the service uses, follow these steps.

1. Open the Amazon EC2 console at https://console.aws.amazon.com/ec2/ in the same Region.
2. In the navigation pane, under **Load Balancing**, choose **Target Groups**.
3. Choose the name of the target group to open its details page.
4. On the **Attributes** tab, choose **Edit**.
5. In the **Target deregistration management** pane, enter a new value for **Deregistration delay**.
   Use a value just above your longest normal request, for example `30` seconds.
6. Choose **Save changes**. Check that the **Attributes** tab shows the new value.

If Terraform or CloudFormation manages the service or the target group, make these changes in code
instead. A console edit becomes drift, and the next `terraform apply` sets the value back to the code.

## Application side (NestJS example)

```ts
// main.ts
const app = await NestFactory.create(AppModule);
app.enableShutdownHooks(); // run onModuleDestroy / beforeApplicationShutdown on SIGTERM
await app.listen(3000);
```

```ts
// Close shared resources last, after the HTTP server stops accepting requests
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await this.pool.end(); // let in-flight queries finish, then close connections
  }
}
```

## Checklist

- [ ] Readiness check reflects real readiness (dependencies connected, warm-up done)
- [ ] preStop sleep (Kubernetes) or a deregistration delay (ALB) covers propagation
- [ ] App handles `SIGTERM`: stops accepting, drains, closes pools, exits
- [ ] Grace period / `stopTimeout` > sleep + drain
- [ ] Verified with a load test running **during** a deploy (target: 0 errors)

## References

- [Kubernetes container lifecycle hooks (preStop)](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Kubernetes Pod lifecycle and termination](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
- [Kubernetes Deployments (rolling update strategy)](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [NestJS lifecycle events and shutdown hooks](https://docs.nestjs.com/fundamentals/lifecycle-events)
- [Amazon ECS task definition parameters (stopTimeout, health checks)](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html)
- [Amazon ECS deployment circuit breaker](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html)
- [Amazon ECS blue/green deployments](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-type-blue-green.html)
- [Edit target group attributes for an Application Load Balancer (deregistration delay)](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html)
- [Updating an Amazon ECS service](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/update-service-console-v2.html)
- [Updating an Amazon ECS task definition using the console](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/update-task-definition-console-v2.html)
- [Creating an Amazon ECS task definition using the console (Container timeouts)](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/create-task-definition.html)
- [View Kubernetes resources in the AWS Management Console](https://docs.aws.amazon.com/eks/latest/userguide/view-kubernetes-resources.html)
- [AWS Load Balancer Controller ingress annotations (target-group-attributes)](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/guide/ingress/annotations/)
