---
sidebar_position: 1
description: How to run nginx as a reverse proxy in 2026, covering proxy_pass, headers, load balancing, WebSockets, TLS, HTTP/3, caching, rate limiting, Docker and debugging, plus what changed in nginx 1.30.
author: ShigureDD
tags:
  - nginx
  - Reverse Proxy
  - DevOps
keywords:
  - nginx reverse proxy
  - proxy_pass
  - nginx load balancing
  - nginx websocket
  - nginx tls
  - nginx http3
  - nginx acme
  - ingress-nginx retirement
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Reverse Proxy with nginx

A **reverse proxy** sits in front of your applications and receives every client request first.
It decides which backend handles the request, forwards it, and sends the response back. Clients
only ever talk to the proxy.

A forward proxy is the opposite: it sits in front of clients (for example a corporate proxy) and
makes requests to the internet on their behalf.

I put nginx in front of almost every self-hosted app because one small config file gives me:

- **One entry point** for many apps, routed by domain name or path.
- **TLS termination**, so apps can speak plain HTTP on a private network.
- **Load balancing** and health-based failover across several app instances.
- **Caching, compression and rate limiting** without touching application code.
- **Hidden backends**: app ports are never exposed to the internet.

## Versions in December 2026

nginx ships two branches from [nginx.org](https://nginx.org/en/download.html):

| Branch | Series | Notes |
| --- | --- | --- |
| Mainline | 1.31.x | New features and fixes first. nginx recommends it for most users. |
| Stable | 1.30.x | Branched from 1.29 mainline in 2026. Only critical fixes are backported. |

Both branches received security releases in December 2026, so check the download page and
upgrade before copying a version number from any blog (including this one). Linux distribution
packages often lag behind. I install from the official nginx.org package repositories or use the
official `nginx` Docker image.

### What changed in the 1.29 mainline series (now in 1.30 stable)

These are the changes that matter most for reverse proxying:

- **HTTP/1.1 and keepalive to upstreams by default.** `proxy_http_version` now defaults to `1.1`
  and upstream connections are kept alive. Older versions defaulted to HTTP/1.0 with a new TCP
  connection per request. If a legacy backend breaks, set `proxy_http_version 1.0;`.
- **HTTP/2 to upstreams.** `proxy_http_version 2;` lets nginx talk HTTP/2 to the backend
  (added in 1.29.4). gRPC still uses the separate `grpc_pass`.
- **Sticky sessions in open source.** The `sticky` directive (`cookie`, `route`, `learn`) used
  to be NGINX Plus only. It is now in the open source upstream module (added in 1.29.6). State
  sync across a cluster of nginx instances is still a Plus feature.
- **Native ACME.** The `ngx_http_acme_module` (released in 2025 as a separate dynamic module)
  gets and renews Let's Encrypt certificates inside nginx, with no Certbot cron job.

Separately, the **community Kubernetes `ingress-nginx` controller reached end of life in March
2026**. It no longer gets fixes or security patches. nginx itself is not affected. See
[Kubernetes](#kubernetes-and-ingress-nginx) below.

:::tip Config that works everywhere
I still write `proxy_http_version 1.1;` and an explicit `keepalive` in my configs. It is the
default on 1.30+, but the same file then behaves the same on older distro packages.
:::

## Files and commands

```text
/etc/nginx/nginx.conf        # main file: worker settings, http block, includes
/etc/nginx/conf.d/*.conf     # one file per site or app (official packages)
/var/log/nginx/access.log    # access log
/var/log/nginx/error.log     # error log
```

```bash
nginx -t            # test the config, always run before reload
nginx -T            # test and print the full merged config
nginx -s reload     # graceful reload: old workers finish their requests
nginx -V            # version and compile options (check for http_v3_module etc.)
```

Contexts nest like this: `http` > `server` (one per domain/port) > `location` (one per path).
Most proxy directives can be set at any of the three levels and are inherited downwards.

## A minimal reverse proxy

An app listening on port 3000, published as `app.example.com`:

```nginx title="/etc/nginx/conf.d/app.conf"
server {
    listen 80;
    server_name app.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Why the headers matter:

| Header | Without it |
| --- | --- |
| `Host` | nginx sends the upstream address (`127.0.0.1:3000`), so the app builds wrong absolute URLs. |
| `X-Real-IP` / `X-Forwarded-For` | Every request looks like it came from nginx; logs and rate limits in the app are useless. |
| `X-Forwarded-Proto` | The app thinks the request was HTTP and may redirect HTTPS users in a loop. |

Tell your framework to trust these headers only from the proxy (for example `trust proxy` in
Express, `ProxyFix` in Flask, `--forwarded-allow-ips` in Uvicorn, `SECURE_PROXY_SSL_HEADER` in
Django, `ForwardedHeaders` middleware in ASP.NET Core).

### The trailing slash in proxy_pass

This is the gotcha I see most often. Whether `proxy_pass` has a URI part changes the path sent
upstream:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:3000;    # /api/users  ->  /api/users
}

location /api/ {
    proxy_pass http://127.0.0.1:3000/;   # /api/users  ->  /users   (prefix replaced)
}
```

Rule: with no URI after the host, the original path is passed unchanged. With a URI (even just
`/`), the part that matched the `location` is replaced by that URI. Keep the slashes consistent
on both sides, or you get `//users` or `/apiusers`.

## Load balancing with upstream

```nginx
upstream api_backend {
    zone api_backend 64k;          # shared memory, needed for resolve, sticky and stats

    least_conn;                    # default is round robin
    server 10.0.1.10:8080 weight=2;
    server 10.0.1.11:8080 max_fails=3 fail_timeout=30s;
    server 10.0.1.12:8080 backup;  # only used when the others are down

    keepalive 32;                  # idle connections kept open per worker
}

server {
    listen 80;
    server_name api.example.com;

    location / {
        proxy_pass http://api_backend;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Retry another server on connection errors and timeouts
        proxy_next_upstream error timeout http_502 http_503;
        proxy_next_upstream_tries 2;
    }
}
```

| Method | Directive | Use when |
| --- | --- | --- |
| Round robin | (default) | Requests cost about the same. |
| Least connections | `least_conn;` | Some requests are slow (reports, uploads). |
| IP hash | `ip_hash;` | You need simple stickiness and clients have stable IPs. |
| Generic hash | `hash $request_uri consistent;` | Cache-friendly routing; `consistent` limits reshuffling. |
| Random | `random two least_conn;` | Many nginx instances balancing the same pool. |
| Sticky cookie | `sticky cookie srv_id expires=1h;` | Session affinity per browser (open source since 1.29.x). |

Open source nginx only does **passive** health checks: a server is marked down after
`max_fails` failed requests within `fail_timeout`. Active health checks (`health_check`) are an
NGINX Plus feature. Be careful with `proxy_next_upstream` on non-idempotent requests: nginx does
not retry `POST` by default, and I keep it that way.

## WebSockets and Server-Sent Events

WebSockets need the `Upgrade` and `Connection` headers passed through. The `map` keeps normal
requests working on the same location:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name chat.example.com;

    location /ws/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_read_timeout 1h;     # default is 60s, idle sockets get closed
    }

    location /events {
        proxy_pass http://127.0.0.1:4000;
        proxy_buffering off;       # send each SSE event immediately
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

`proxy_buffering off` is also what you want for streaming LLM responses token by token. An app can
turn buffering off per response by sending `X-Accel-Buffering: no`.

## TLS termination

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name app.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name app.example.com;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Notes:

- `http2 on;` is the current syntax. The old `listen 443 ssl http2;` form is deprecated.
- Only add HSTS once HTTPS works for every subdomain, because browsers cache it for the whole
  `max-age`.
- For cipher choices I follow the Mozilla SSL Configuration Generator "intermediate" profile
  instead of hand-picking ciphers.

### Certificates: native ACME or Certbot

With the native module, nginx requests and renews the certificate itself. The module is packaged
separately (load it with `load_module`), needs a `resolver` to reach the CA, and needs a port 80
listener for the HTTP-01 challenge:

```nginx
load_module modules/ngx_http_acme_module.so;

http {
    resolver 1.1.1.1 8.8.8.8 valid=300s;

    acme_shared_zone zone=ngx_acme_shared:1M;

    acme_issuer letsencrypt {
        uri         https://acme-v02.api.letsencrypt.org/directory;
        contact     admin@example.com;
        state_path  /var/lib/nginx/acme-letsencrypt;
        accept_terms_of_service;
    }

    server {
        listen 443 ssl;
        server_name app.example.com;

        acme_certificate      letsencrypt;
        ssl_certificate       $acme_certificate;
        ssl_certificate_key   $acme_certificate_key;
        ssl_certificate_cache max=2;

        location / {
            proxy_pass http://127.0.0.1:3000;
        }
    }

    server {
        listen 80;   # required to answer ACME HTTP-01 challenges
        server_name app.example.com;
        # see the ngx_http_acme_module docs for combining this with an HTTPS redirect
    }
}
```

Test against the Let's Encrypt staging directory
(`https://acme-staging-v02.api.letsencrypt.org/directory`) first to avoid rate limits, and keep
`state_path` on a persistent volume in Docker so the account key survives restarts.

If you prefer the classic route, Certbot with `certbot --nginx` (or `certbot certonly --webroot`)
still works and is what most older guides use.

## HTTP/3 (QUIC)

HTTP/3 runs over UDP, so it needs its own `listen ... quic` line, an `Alt-Svc` header that tells
browsers it exists, and UDP 443 open in your firewall or security group:

```nginx
server {
    listen 443 quic reuseport;   # reuseport only once per address:port across all servers
    listen 443 ssl;
    http2 on;
    server_name app.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;
    ssl_protocols TLSv1.3;       # QUIC requires TLS 1.3

    add_header Alt-Svc 'h3=":443"; ma=86400' always;

    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

Check `nginx -V` for `--with-http_v3_module`. The official nginx.org packages and Docker image
include it. Browsers always connect with HTTP/1.1 or HTTP/2 first and switch to HTTP/3 only
after seeing `Alt-Svc`.

## Timeouts, body size and buffering

The defaults are fine for a typical JSON API but cause most "random" errors in real apps:

```nginx
client_max_body_size 50m;     # default 1m; larger uploads get 413 Request Entity Too Large

proxy_connect_timeout 5s;     # default 60s; fail fast when a backend is down
proxy_send_timeout    60s;
proxy_read_timeout    60s;    # time between two reads, not total; raise for slow reports

proxy_buffers 16 16k;         # response buffering; big headers or cookies may need
proxy_buffer_size 16k;        # a larger proxy_buffer_size ("upstream sent too big header")
```

## Caching responses

nginx can cache upstream responses on disk, which takes a lot of load off slow backends:

```nginx
proxy_cache_path /var/cache/nginx/api levels=1:2 keys_zone=api_cache:10m
                 max_size=1g inactive=60m use_temp_path=off;

server {
    listen 80;
    server_name api.example.com;

    location /public/ {
        proxy_pass http://api_backend;
        proxy_cache api_cache;
        proxy_cache_valid 200 301 10m;
        proxy_cache_valid 404 1m;
        proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
        proxy_cache_background_update on;
        proxy_cache_lock on;   # only one request fills a missing entry
        add_header X-Cache-Status $upstream_cache_status always;
    }
}
```

nginx respects `Cache-Control` and `Set-Cookie` from the upstream by default, so responses with
cookies are not cached. Never cache anything personalised without a cache key that includes the
user. `X-Cache-Status` (`HIT`, `MISS`, `STALE`, `BYPASS`) makes debugging easy.

## Rate limiting

```nginx
limit_req_zone $binary_remote_addr zone=api_limit:10m rate=10r/s;
limit_conn_zone $binary_remote_addr zone=per_ip:10m;

server {
    listen 80;
    server_name api.example.com;

    location /api/ {
        limit_req zone=api_limit burst=20 nodelay;
        limit_req_status 429;     # default is 503
        limit_conn per_ip 20;
        proxy_pass http://api_backend;
    }

    location = /login {
        limit_req zone=api_limit burst=5;
        proxy_pass http://api_backend;
    }
}
```

`burst` allows short spikes; `nodelay` serves the burst immediately instead of queueing it. A
10 MB zone holds roughly 160,000 IP addresses. Rate limits per IP only work if nginx sees the real
client IP, which leads to the next section.

## Real client IP behind a load balancer or CDN

When nginx sits behind an AWS ALB, CloudFront, Cloudflare or another proxy, `$remote_addr` is the
load balancer, not the user. The realip module fixes that, but only trust addresses you control:

```nginx
set_real_ip_from 10.0.0.0/16;       # your VPC / load balancer subnets
real_ip_header   X-Forwarded-For;
real_ip_recursive on;               # skip trusted addresses from the right
```

Never use `set_real_ip_from 0.0.0.0/0`: anyone could then fake their IP with a header and bypass
your rate limits.

## Running nginx in Docker Compose

```yaml title="compose.yaml"
services:
  proxy:
    image: nginx:stable-alpine
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"     # HTTP/3
    volumes:
      - ./nginx/conf.d:/etc/nginx/conf.d:ro
      - ./certs:/etc/nginx/certs:ro
    depends_on:
      - app
    restart: unless-stopped

  app:
    build: .
    expose:
      - "3000"            # reachable by nginx, not published on the host
```

```nginx title="nginx/conf.d/app.conf"
# conf.d files are included inside the http block, so this is http context
resolver 127.0.0.11 valid=10s;   # Docker's embedded DNS

upstream app {
    zone app 64k;
    server app:3000 resolve;   # re-resolve the container name when its IP changes
}

server {
    listen 80;

    location / {
        proxy_pass http://app;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Without `resolve`, nginx looks up `app` once at startup. If the app container is recreated with
a new IP, nginx keeps sending traffic to the old one and returns 502 until you reload it. The
`resolve` parameter on `server` (with a `zone` and a `resolver`) has been in open source nginx
since 1.27.3.

## Debugging

Add upstream timing to the access log. It answers "is it nginx or the app?" in seconds:

```nginx
log_format upstream_time '$remote_addr "$request" $status '
                         'rt=$request_time urt=$upstream_response_time '
                         'uct=$upstream_connect_time ua=$upstream_addr '
                         'cache=$upstream_cache_status';

access_log /var/log/nginx/access.log upstream_time;
```

| Status | Usual cause | First thing I check |
| --- | --- | --- |
| 502 Bad Gateway | Backend down, wrong port, or nginx cannot connect | `error.log`, then `curl` the backend from the nginx host. On RHEL-based systems, SELinux: `setsebool -P httpd_can_network_connect 1`. |
| 504 Gateway Timeout | Backend slower than `proxy_read_timeout` | `urt=` in the log; fix the slow query or raise the timeout for that location only. |
| 413 Request Entity Too Large | Upload bigger than `client_max_body_size` | Raise it in the `server` or `location`. |
| 499 (log only) | Client closed the connection before nginx answered | Usually a slow backend plus an impatient client or load balancer timeout. |
| Redirect loop | App does not see HTTPS | `X-Forwarded-Proto` header and the app's trusted proxy setting. |
| 404 on sub-paths | Trailing slash mismatch in `proxy_pass` | See [the trailing slash section](#the-trailing-slash-in-proxy_pass). |

Also useful: `server_tokens off;` hides the version in error pages and the `Server` header, and
`curl -I -H "Host: app.example.com" http://127.0.0.1/` tests a virtual host before DNS points
to the server.

## Kubernetes and ingress-nginx

There are two different projects with "nginx" and "ingress" in the name:

| Project | Maintainer | Status (Dec 2026) |
| --- | --- | --- |
| `kubernetes/ingress-nginx` | Kubernetes community | Retired in March 2026, repository archived, no more security fixes |
| NGINX Ingress Controller (`nginx/kubernetes-ingress`) | F5 NGINX | Maintained |

If a cluster still runs the community controller, plan a migration. The Kubernetes project
recommends moving to the **Gateway API** (`Gateway` + `HTTPRoute`) with an implementation such as
NGINX Gateway Fabric, Envoy Gateway, Istio or your cloud's managed gateway. The SIG Network tool
`ingress2gateway` converts existing Ingress manifests as a starting point. Annotations like
`nginx.ingress.kubernetes.io/configuration-snippet` have no direct equivalent and need manual
work.

On a managed cloud you may not need nginx at the edge at all. On AWS, for example, an Application
Load Balancer already does TLS termination, host and path routing and health checks; I keep
nginx for caching, complex rewrites or when the same setup must run on a single VM.

## nginx vs other reverse proxies

| Proxy | Strength | I pick it when |
| --- | --- | --- |
| nginx | Fast, very mature, huge amount of examples, also serves static files | Default choice for VMs and containers |
| Caddy | Automatic HTTPS out of the box, very short config | Small self-hosted setups where I want zero cert work |
| Traefik | Discovers routes from Docker labels and Kubernetes resources | Many containers that come and go |
| HAProxy | Strong L4/L7 load balancing, active health checks, detailed stats in open source | Pure load balancing, TCP services |
| Envoy | Dynamic config over APIs, base of many gateways and service meshes | Kubernetes gateways and service mesh |

## Checklist

- [ ] `nginx -t` passes and reloads are done with `nginx -s reload`, not a restart.
- [ ] `Host`, `X-Forwarded-For` and `X-Forwarded-Proto` are set, and the app trusts them only from the proxy.
- [ ] `proxy_pass` trailing slashes match the intended path mapping.
- [ ] HTTP redirects to HTTPS; TLS 1.2+ only; HSTS added after HTTPS works everywhere.
- [ ] Certificates renew automatically (native ACME or Certbot) and renewal is monitored.
- [ ] `client_max_body_size` and timeouts are set per app, not left at defaults blindly.
- [ ] Real client IP is restored only from trusted load balancer ranges.
- [ ] Rate limits on login and expensive endpoints return 429.
- [ ] Access log includes upstream timing.
- [ ] `server_tokens off;` and nginx is on a currently supported 1.30.x or 1.31.x release.
- [ ] No community `ingress-nginx` left in any Kubernetes cluster.

## References

- [nginx: Download (mainline and stable versions)](https://nginx.org/en/download.html)
- [nginx: CHANGES](https://nginx.org/en/CHANGES)
- [ngx_http_proxy_module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
- [ngx_http_upstream_module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html)
- [ngx_http_acme_module](https://nginx.org/en/docs/http/ngx_http_acme_module.html)
- [nginx: QUIC and HTTP/3](https://nginx.org/en/docs/quic.html)
- [WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)
- [Mozilla SSL Configuration Generator](https://ssl-config.mozilla.org/)
- [Kubernetes Gateway API](https://gateway-api.sigs.k8s.io/)
