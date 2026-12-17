---
sidebar_position: 6
description: FastAPI reference notes covering versions, Pydantic v2, parameters, dependencies, lifespan, routers, auth, testing, settings, deployment and a framework comparison.
author: ShigureDD
tags:
  - Python
  - FastAPI
keywords:
  - fastapi tutorial
  - fastapi pydantic v2
  - fastapi dependency injection
  - fastapi deployment
  - django vs flask vs fastapi
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# FastAPI

FastAPI is an ASGI web framework for building HTTP APIs from Python type hints. It is built on Starlette (routing, ASGI) and Pydantic v2 (validation and serialisation), and generates OpenAPI docs automatically. Pick it for JSON APIs, microservices, ML model serving and anything with a lot of concurrent I/O. It has no ORM, admin or template-driven site tooling of its own; for a full server-rendered site with an admin, [Django](./django.md) is usually less work.

## Current versions

| Item | Value |
| --- | --- |
| Latest stable | 0.1xx series, still pre-1.0; see the [release notes](https://fastapi.tiangolo.com/release-notes/) for the current number |
| Supported Python | 3.10 and newer (Python 3.9 dropped in 0.129.0, February 2026; 3.8 dropped in 0.125.0) |
| Pydantic | v2 only: Pydantic v1 support dropped in 0.126.0 (minimum `pydantic>=2.7`), the `pydantic.v1` compatibility path removed in 0.128.0 |
| Server | Uvicorn (installed by `fastapi[standard]`) |

Checked against the official docs in December 2026.

:::warning
FastAPI is versioned `0.x`, and minor releases can contain breaking changes. Pin an exact or compatible range (for example `fastapi[standard]>=0.1xx,<0.1yy` with your tested versions) and read the release notes before upgrading.
:::

## Install and quick start

```bash
uv init api && cd api
uv add "fastapi[standard]"
# or: python -m pip install "fastapi[standard]"
```

The `standard` extra pulls in the `fastapi` CLI, Uvicorn, httpx (for `TestClient`), Jinja2, python-multipart (forms and uploads) and email-validator.

```python
# main.py
from fastapi import FastAPI

app = FastAPI(title="Demo API")


@app.get("/")
async def root() -> dict[str, str]:
    return {"message": "Hello, FastAPI"}
```

```bash
fastapi dev main.py     # auto-reload, listens on 127.0.0.1:8000
fastapi run main.py     # production mode, no reload, listens on 0.0.0.0:8000
```

Open `http://127.0.0.1:8000/docs` (Swagger UI) or `/redoc`. The raw schema is at `/openapi.json`.

## Path, query and body parameters

Use `Annotated` for parameter metadata; it is the style used throughout the current docs.

```python
from typing import Annotated

from fastapi import Body, FastAPI, Path, Query
from pydantic import BaseModel, Field

app = FastAPI()


class ItemIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    price: float = Field(gt=0)
    tags: list[str] = []


@app.get("/items/{item_id}")
async def read_item(
    item_id: Annotated[int, Path(ge=1)],
    q: Annotated[str | None, Query(max_length=50)] = None,
    limit: Annotated[int, Query(le=100)] = 10,
):
    return {"item_id": item_id, "q": q, "limit": limit}


@app.post("/items/", status_code=201)
async def create_item(item: ItemIn, priority: Annotated[int, Body()] = 0):
    return {"item": item, "priority": priority}
```

Rules: names in the path template are path params; a Pydantic model parameter is the JSON body; other simple types are query params. Invalid input returns a 422 response with a detailed error list.

## Response models

```python
from pydantic import BaseModel, EmailStr


class UserIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(BaseModel):
    id: int
    email: EmailStr


@app.post("/users/", status_code=201)
async def create_user(user: UserIn) -> UserOut:
    # the return annotation filters output: password is never sent back
    return UserOut(id=1, email=user.email)
```

Use `response_model=` instead of the return annotation when the function returns something else (for example an ORM object or a dict). Pydantic v2 APIs apply: `model_dump()`, `model_validate()`, `model_config = ConfigDict(from_attributes=True)`.

## Dependency injection

```python
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, HTTPException


async def get_db() -> AsyncIterator["Session"]:
    session = Session()
    try:
        yield session          # code after yield runs after the response is built
    finally:
        await session.close()


async def require_api_key(x_api_key: Annotated[str, Header()]) -> str:
    if x_api_key != "secret":
        raise HTTPException(status_code=401, detail="Invalid API key")
    return x_api_key


DbDep = Annotated["Session", Depends(get_db)]


@app.get("/orders/", dependencies=[Depends(require_api_key)])
async def list_orders(db: DbDep):
    return await db.list_orders()
```

Dependencies can depend on other dependencies, are cached once per request by default, and can be overridden in tests with `app.dependency_overrides`.

## Lifespan events

`@app.on_event("startup")` / `"shutdown"` are deprecated. Use a lifespan context manager:

```python
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient()   # startup
    yield
    await app.state.http.aclose()          # shutdown


app = FastAPI(lifespan=lifespan)


@app.get("/proxy")
async def proxy(request: Request):
    r = await request.app.state.http.get("https://api.example.com/health")
    return {"upstream": r.status_code}
```

## Project layout with APIRouter

```text
api/
  pyproject.toml
  app/
    __init__.py
    main.py            # FastAPI(), lifespan, include_router
    config.py          # pydantic-settings
    dependencies.py
    models.py          # ORM models
    schemas.py         # Pydantic models
    routers/
      __init__.py
      items.py
      users.py
  tests/
    test_items.py
```

```python
# app/routers/items.py
from fastapi import APIRouter

router = APIRouter(prefix="/items", tags=["items"])


@router.get("/")
async def list_items():
    return []
```

```python
# app/main.py
from fastapi import FastAPI
from app.routers import items, users

app = FastAPI()
app.include_router(items.router)
app.include_router(users.router, prefix="/v1")
```

## Authentication (OAuth2 password flow + JWT)

```python
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from jwt.exceptions import InvalidTokenError

SECRET_KEY = "load-from-settings"
ALGORITHM = "HS256"
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="token")


async def get_current_user(token: Annotated[str, Depends(oauth2_scheme)]) -> str:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return payload["sub"]


@app.get("/users/me")
async def me(user: Annotated[str, Depends(get_current_user)]):
    return {"user": user}
```

- The official tutorial uses PyJWT for tokens and pwdlib with Argon2 for password hashing (`pip install PyJWT "pwdlib[argon2]"`); a `/token` endpoint takes `OAuth2PasswordRequestForm` and returns `{"access_token": ..., "token_type": "bearer"}`.
- Always set an `exp` claim and pass `algorithms=[...]` explicitly to `jwt.decode`.
- For production identity, consider an external provider (OIDC) rather than hand-rolled user tables.

## Background tasks

```python
from fastapi import BackgroundTasks


def write_log(message: str) -> None:
    with open("log.txt", "a") as f:
        f.write(message + "\n")


@app.post("/notify/{email}")
async def notify(email: str, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_log, f"notify {email}")
    return {"queued": True}
```

These run in the same process after the response is sent. For heavy, long or retryable jobs use a real queue (Celery, RQ, arq, Dramatiq).

## Async vs sync endpoints

- `async def`: runs on the event loop. Only use it when everything inside is non-blocking (`await` on async drivers, httpx `AsyncClient`).
- `def`: FastAPI runs it in a thread pool, so blocking libraries (requests, sync DB drivers) are safe here.
- A blocking call inside `async def` stalls every request on that worker. When in doubt, use `def`.
- Dependencies follow the same rule.

## Testing

```python
# tests/test_items.py
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_list_items():
    resp = client.get("/items/")
    assert resp.status_code == 200
    assert resp.json() == []


def test_with_override():
    app.dependency_overrides[get_db] = lambda: FakeSession()
    try:
        assert client.get("/orders/", headers={"x-api-key": "secret"}).status_code == 200
    finally:
        app.dependency_overrides.clear()
```

Use `with TestClient(app) as client:` when the test needs lifespan startup and shutdown to run. For async tests use `httpx.AsyncClient` with `httpx.ASGITransport(app=app)`.

## Settings with pydantic-settings

```python
# app/config.py
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="APP_")

    database_url: str = "sqlite:///./app.db"
    jwt_secret: str
    debug: bool = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
```

`pydantic-settings` is a separate package (`uv add pydantic-settings`). Inject it with `Annotated[Settings, Depends(get_settings)]` so tests can override it.

## Databases

FastAPI does not ship an ORM. Common choices:

- [SQLModel](https://sqlmodel.tiangolo.com/): by the FastAPI author, combines SQLAlchemy models and Pydantic models in one class. Good for simple CRUD.
- SQLAlchemy 2.0 directly (sync `Session` in `def` endpoints, or `AsyncSession` with an async driver such as asyncpg in `async def` endpoints), with Alembic for migrations.
- Provide the session through a `yield` dependency so it is closed after each request.

## Deployment

```bash
fastapi run app/main.py --workers 4
# equivalent with Uvicorn directly
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 4
```

Official Docker guidance: build your own image from the official Python image (the old `tiangolo/uvicorn-gunicorn-fastapi` image is deprecated), and use the exec form of `CMD` so the server receives `SIGTERM`:

```text
FROM python:3.13-slim
WORKDIR /code
COPY ./requirements.txt /code/requirements.txt
RUN pip install --no-cache-dir --upgrade -r /code/requirements.txt
COPY ./app /code/app
CMD ["fastapi", "run", "app/main.py", "--port", "80"]
```

- On Kubernetes or similar, run one process per container and scale with replicas; use `--workers` on a single VM or container host.
- Uvicorn manages its own worker processes, so Gunicorn is no longer needed as a process manager.
- Behind a TLS-terminating proxy, enable forwarded headers (`--proxy-headers`, `--forwarded-allow-ips`) and set `root_path` if the app is served under a path prefix.
- Disable or protect `/docs` in public production if needed: `FastAPI(docs_url=None, redoc_url=None)`.

## Production tips and pitfalls

- Never call blocking I/O in `async def` endpoints.
- Keep Pydantic request and response schemas separate from ORM models so internal fields do not leak.
- Add CORS deliberately with `CORSMiddleware` and explicit origins; avoid `allow_origins=["*"]` with credentials.
- Pin FastAPI, Starlette and Pydantic versions together in a lock file.
- Use the lifespan to create shared clients (HTTP, DB pools) once, not per request.

## Django vs Flask vs FastAPI

| | [Django](./django.md) | [Flask](./flask.md) | FastAPI |
| --- | --- | --- | --- |
| Style | Full stack, batteries included | Micro framework, pick extensions | API-first, type-hint driven |
| Interface | WSGI and ASGI | WSGI (async views run per request in a thread) | ASGI |
| ORM and migrations | Built in | Extensions (Flask-SQLAlchemy, Flask-Migrate) | None built in (SQLModel, SQLAlchemy + Alembic) |
| Admin UI | Built in | Extension (Flask-Admin) | None built in |
| Validation | Forms, model validation; DRF or Ninja serializers for APIs | None built in | Pydantic v2, automatic |
| OpenAPI docs | Via DRF add-ons or Django Ninja | Via extensions | Automatic |
| Async | Async views, partial async ORM | Limited | Native |
| Background jobs | `django.tasks` API (6.0+), needs a worker backend | External queue | `BackgroundTasks` in process, external queue for heavy work |
| Best for | Content sites, business apps with admin and auth | Small apps, custom stacks, server-rendered pages | JSON APIs, microservices, model serving |

## References

- [FastAPI documentation](https://fastapi.tiangolo.com/)
- [Release notes](https://fastapi.tiangolo.com/release-notes/)
- [GitHub releases](https://github.com/fastapi/fastapi/releases)
- [FastAPI CLI](https://fastapi.tiangolo.com/fastapi-cli/)
- [Lifespan events](https://fastapi.tiangolo.com/advanced/events/)
- [Security tutorial (OAuth2 and JWT)](https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/)
- [FastAPI in containers](https://fastapi.tiangolo.com/deployment/docker/)
- [Settings and environment variables](https://fastapi.tiangolo.com/advanced/settings/)
- [Pydantic documentation](https://docs.pydantic.dev/)
