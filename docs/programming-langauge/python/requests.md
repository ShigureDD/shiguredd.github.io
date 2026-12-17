---
sidebar_position: 8
description: Requests for synchronous HTTP in Python, covering sessions, timeouts, retries, streaming, TLS and when to use httpx or aiohttp instead.
author: ShigureDD
tags:
  - Python
  - Requests
keywords:
  - requests
  - python http client
  - requests session
  - requests retry
  - timeout
  - httpx
  - aiohttp
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Requests

Requests is the long-standing synchronous HTTP client for Python. It is a good fit for scripts, CLIs, data pipelines and Django or Flask apps that call other APIs one request at a time. Pick httpx or aiohttp instead when you need `async`/`await` (for example inside [FastAPI](./fastapi.md) handlers), HTTP/2, or thousands of concurrent requests.

## Current versions

| Item | Value |
| --- | --- |
| Latest release | 2.34.2 (2026-05-14) |
| Minimum Python | 3.10 (Python 3.9 support dropped in 2.33.0) |
| Type hints | Shipped inline since 2.34.0, no separate `types-requests` needed |
| Underlying transport | urllib3 |

Checked against the official docs in December 2026.

## Install

```bash
uv add requests
# or
pip install requests
```

See [uv](./uv.md) for project setup.

## Basic requests

```python
import requests

resp = requests.get(
    "https://api.github.com/repos/psf/requests",
    params={"per_page": 5},
    headers={"Accept": "application/vnd.github+json"},
    timeout=10,
)
resp.raise_for_status()
data = resp.json()
print(data["stargazers_count"])

created = requests.post(
    "https://httpbin.org/post",
    json={"name": "demo", "tags": ["a", "b"]},  # sets Content-Type: application/json
    timeout=10,
)
print(created.status_code, created.json()["json"])
```

- `params` builds and encodes the query string.
- `json=` serialises the body; `data=` sends form-encoded data; `files=` sends multipart uploads.
- `resp.text` is decoded text, `resp.content` is raw bytes, `resp.json()` parses JSON.

## Authentication

```python
from requests.auth import HTTPBasicAuth

requests.get("https://example.com/api", auth=HTTPBasicAuth("user", "pass"), timeout=10)

token = "read-from-env-or-secret-store"
requests.get(
    "https://example.com/api",
    headers={"Authorization": f"Bearer {token}"},
    timeout=10,
)
```

Load tokens from environment variables or a secret manager, never from source code.

## Timeouts

:::warning
Requests has no default timeout. Without `timeout=`, a call can hang forever if the server stops responding. Set a timeout on every request.
:::

```python
# (connect timeout, read timeout) in seconds
requests.get("https://example.com", timeout=(3.05, 27))
```

The read timeout is the maximum wait between bytes, not the total download time.

## Sessions and connection pooling

```python
with requests.Session() as session:
    session.headers.update({"User-Agent": "my-tool/1.0"})
    for page in range(1, 4):
        r = session.get("https://httpbin.org/get", params={"page": page}, timeout=10)
        r.raise_for_status()
```

A `Session` reuses TCP and TLS connections, keeps cookies and shares default headers. Use one session per service you call rather than module-level `requests.get` in a loop.

## Retries with backoff

Requests does not retry by default. Mount an `HTTPAdapter` with a urllib3 `Retry` policy:

```python
import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

retry = Retry(
    total=5,
    backoff_factor=0.5,                 # 0.5s, 1s, 2s, 4s ...
    status_forcelist=[429, 500, 502, 503, 504],
    allowed_methods=["GET", "HEAD", "OPTIONS", "PUT", "DELETE"],
    respect_retry_after_header=True,
)

session = requests.Session()
adapter = HTTPAdapter(max_retries=retry, pool_connections=10, pool_maxsize=10)
session.mount("https://", adapter)
session.mount("http://", adapter)

resp = session.get("https://httpbin.org/status/503", timeout=10)
```

POST is left out of `allowed_methods` on purpose: retrying a non-idempotent request can create duplicates unless the API supports idempotency keys.

## Streaming downloads

```python
from pathlib import Path

url = "https://www.python.org/static/img/python-logo.png"
dest = Path("python-logo.png")

with requests.get(url, stream=True, timeout=(5, 60)) as r:
    r.raise_for_status()
    with dest.open("wb") as f:
        for chunk in r.iter_content(chunk_size=64 * 1024):
            f.write(chunk)
```

`stream=True` avoids loading the whole body into memory. Use the response as a context manager so the connection is returned to the pool.

## Error handling

```python
import requests

try:
    r = requests.get("https://httpbin.org/status/404", timeout=5)
    r.raise_for_status()
except requests.exceptions.Timeout:
    print("timed out")
except requests.exceptions.HTTPError as exc:
    print("bad status:", exc.response.status_code)
except requests.exceptions.ConnectionError:
    print("network problem")
except requests.exceptions.RequestException as exc:
    print("other requests error:", exc)
```

Requests does not raise on 4xx or 5xx responses by itself; call `raise_for_status()` or check `r.ok`. `RequestException` is the base class for everything Requests raises.

## TLS verification

```python
requests.get("https://internal.example.com", verify="/etc/ssl/certs/corp-ca.pem", timeout=10)
```

- Verification is on by default and uses the `certifi` CA bundle.
- For a private CA, pass `verify="path/to/ca.pem"` or set `REQUESTS_CA_BUNDLE`.
- Do not use `verify=False` outside a throwaway local test; it disables protection against man-in-the-middle attacks.
- Client certificates use `cert=("client.crt", "client.key")`.

## Production tips

- Set `timeout` everywhere; a linter rule (for example Ruff's `S113`) can enforce it.
- Reuse a `Session` with a retry adapter per upstream service.
- Log the method, URL and status, but never log `Authorization` headers or tokens.
- Respect `Retry-After` and rate limits from the API you call.
- Proxies come from `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` or the `proxies=` argument.
- Requests is blocking. Inside an `async` application, use httpx or aiohttp so you do not block the event loop.

## Requests vs httpx vs aiohttp

| Aspect | Requests 2.34 | httpx 0.28 | aiohttp 3.x |
| --- | --- | --- | --- |
| Sync API | Yes | Yes | No |
| Async API | No | Yes | Yes |
| HTTP/2 | No | Yes, with `httpx[http2]` | No |
| API style | The original | Mostly Requests-compatible | Its own API |
| Default timeout | None | 5 seconds | 5 minutes total |
| Also a server | No | No | Yes (aiohttp.web) |
| Best for | Scripts, sync web apps | Code that needs both sync and async, HTTP/2 | High-concurrency async clients and servers |

## References

- [Requests documentation](https://requests.readthedocs.io/)
- [Requests release history](https://github.com/psf/requests/blob/main/HISTORY.md)
- [Requests on PyPI](https://pypi.org/project/requests/)
- [urllib3 Retry](https://urllib3.readthedocs.io/en/stable/reference/urllib3.util.html)
- [httpx documentation](https://www.python-httpx.org/)
- [aiohttp documentation](https://docs.aiohttp.org/)
- [Python overview](./overview.md)
