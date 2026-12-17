---
sidebar_position: 2
description: Run k6 load tests from ECS Fargate inside AWS, model traffic as arrivals per second, set thresholds, and use the results to find real bottlenecks.
author: ShigureDD
tags:
  - AWS
  - k6
  - ECS
  - Performance
keywords:
  - k6
  - load testing
  - stress test
  - ramping-arrival-rate
  - Fargate
  - p95 latency
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# k6 Load Testing on ECS

Before a big promotion campaign, I stress tested the system with k6 running on ECS. The test
found the bottlenecks (connection handling, not CPU). After fixing them, clean throughput went
from **700 to 2,500 visitors per second** with **p95 latency of 165 ms**.

## Why run k6 on ECS (not your laptop)

- Your laptop and office network become the bottleneck long before the system does.
- Running in the same Region keeps network latency realistic and stable.
- Fargate tasks are easy to scale horizontally: run N copies of the same test for N times the load.
- No servers to clean up afterwards.

## 1. Model visitors, not virtual users

For "X visitors per second", use an **arrival-rate** executor. It starts new iterations at a fixed
rate whether or not the system slows down, the way real traffic does.

```js
// load-test.js
import http from 'k6/http';
import { check } from 'k6';

export const options = {
  scenarios: {
    campaign_peak: {
      executor: 'ramping-arrival-rate',
      startRate: 100,
      timeUnit: '1s',
      preAllocatedVUs: 500,
      maxVUs: 5000,
      stages: [
        { target: 1000, duration: '2m' },  // ramp up
        { target: 2500, duration: '5m' },  // peak
        { target: 0, duration: '1m' },     // ramp down
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],     // under 1% errors
    http_req_duration: ['p(95)<500'],   // p95 under 500 ms
  },
};

const BASE_URL = __ENV.BASE_URL;

export default function () {
  const res = http.get(`${BASE_URL}/api/campaign/status`);
  check(res, { 'status is 200': (r) => r.status === 200 });
  // No sleep() here: arrival-rate executors already pace the iterations
}
```

## 2. Package and run on Fargate

```dockerfile
FROM grafana/k6:latest
COPY load-test.js /scripts/load-test.js
ENTRYPOINT ["k6", "run", "/scripts/load-test.js"]
```

```bash
aws ecs run-task \
  --cluster load-test \
  --launch-type FARGATE \
  --count 5 \
  --task-definition k6-runner \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-aaa,subnet-bbb],securityGroups=[sg-k6],assignPublicIp=DISABLED}" \
  --overrides '{"containerOverrides":[{"name":"k6","environment":[{"name":"BASE_URL","value":"https://uat.example.com"}]}]}'
```

With `--count 5`, divide the target rate by 5 in the script (or pass it in as an env var).

## 3. Read the results

| Symptom | Likely cause |
| --- | --- |
| Errors spike, CPU low | Connection pool or DB connection limit reached |
| p95 climbs steadily with rate | Missing cache, slow query, N+1 calls |
| 502/504 at the ALB | Not enough targets, slow health checks, or timeouts too short |
| k6 warns about `dropped_iterations` | Load generator ran out of VUs: raise `maxVUs` or add tasks |

Watch CloudWatch (ALB `TargetResponseTime`, `HTTPCode_Target_5XX_Count`, ECS CPU/memory, DB
connections) next to the k6 output.

## Lessons learned

- **Test the whole path**: CloudFront, WAF, ALB, app and database. WAF rate-based rules can
  block your own load generators, so allow-list them for the test or test the origin directly.
- **Separate "clean" and "noisy" runs.** Report throughput at an error rate you would accept in
  production.
- **Fix, then re-run the same script.** Comparing before and after only means something if the
  test hasn't changed.
- **Protect queues and gates.** For flash traffic, a virtual waiting room that lets users in at a
  controlled rate protects the backend better than scaling alone.
- **Follow AWS's testing policies** and test against UAT or a dedicated environment, never
  unannounced against shared production.

## References

- [k6 ramping-arrival-rate executor](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/ramping-arrival-rate/)
- [k6 thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/)
- [k6 dropped iterations](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/)
- [AWS CLI reference: aws ecs run-task](https://docs.aws.amazon.com/cli/latest/reference/ecs/run-task.html)
- [AWS penetration testing policy](https://aws.amazon.com/security/penetration-testing/)
- [Amazon EC2 testing policy](https://aws.amazon.com/ec2/testing/)
