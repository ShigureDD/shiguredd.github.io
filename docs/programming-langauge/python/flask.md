---
sidebar_position: 5
description: Flask reference notes covering the current version, routing, blueprints, app factory, config, SQLAlchemy 2.0, testing, async limits and deployment.
author: ShigureDD
tags:
  - Python
  - Flask
keywords:
  - flask tutorial
  - flask 3
  - flask blueprint
  - flask sqlalchemy 2.0
  - flask deployment
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Flask

Flask is a small WSGI web framework from the Pallets project, built on Werkzeug (HTTP and routing) and Jinja (templates). It gives you routing, request/response objects, sessions and a CLI, and leaves the database, forms and auth to extensions you choose. Pick it for small to medium web apps, server-rendered pages, internal tools, or when you want full control over the stack. Pick [Django](./django.md) if you want the admin, ORM and auth built in, or [FastAPI](./fastapi.md) for typed, async-first JSON APIs.

## Current versions

| Item | Value |
| --- | --- |
| Latest stable | [3.1.3](https://flask.palletsprojects.com/en/stable/changes/) (18 February 2026, security fix for session access tracking) |
| Feature series | 3.1 (first released 13 November 2024) |
| Supported Python | 3.9 and newer (3.1 dropped Python 3.8) |
| Core dependencies | Werkzeug 3.1+, Jinja2, ItsDangerous 2.2+, Click, Blinker 1.9+ |

Checked against the official docs in December 2026. Use the latest supported CPython anyway; 3.9 itself is end-of-life.

Notable 3.1 additions: `SECRET_KEY_FALLBACKS` for key rotation, `TRUSTED_HOSTS` host validation, `MAX_FORM_MEMORY_SIZE` / `MAX_FORM_PARTS` limits, and per-request `max_content_length`.

## Install and minimal app

```bash
uv init hello && cd hello
uv add flask
# or: python -m pip install flask
```

```python
# app.py
from flask import Flask

app = Flask(__name__)


@app.get("/")
def index():
    return "Hello, Flask"
```

```bash
flask --app app run --debug
```

`--debug` turns on the reloader and the interactive debugger. The debugger allows arbitrary code execution, so never expose it outside your machine. If the file is named `app.py` or `wsgi.py`, `--app` can be omitted.

## Routing, request and response

```python
from flask import Flask, abort, make_response, redirect, request, url_for

app = Flask(__name__)


@app.route("/users/<int:user_id>", methods=["GET", "DELETE"])
def user(user_id: int):
    if request.method == "DELETE":
        return "", 204
    return {"id": user_id}


@app.get("/search")
def search():
    q = request.args.get("q", "")
    page = request.args.get("page", 1, type=int)
    return {"q": q, "page": page}


@app.post("/login")
def login():
    username = request.form["username"]   # missing key returns 400
    if not username:
        abort(400)
    resp = make_response(redirect(url_for("index")))
    resp.set_cookie("seen", "1", httponly=True, secure=True, samesite="Lax")
    return resp
```

Converters: `string` (default), `int`, `float`, `path`, `uuid`. Shortcut decorators `app.get`, `app.post`, `app.put`, `app.patch`, `app.delete` exist since Flask 2.0.

## JSON

```python
from flask import jsonify, request


@app.post("/api/items")
def create_item():
    data = request.get_json()          # 415 if not JSON content type
    item = {"name": data["name"], "price": data.get("price", 0)}
    return item, 201                   # dicts and lists are serialised to JSON


@app.get("/api/items")
def list_items():
    return jsonify([{"name": "a"}, {"name": "b"}])
```

Flask does not validate request bodies. Use a library such as Pydantic or marshmallow, or an extension such as Flask-Smorest or APIFlask if you need schemas and OpenAPI.

## Application factory and blueprints

```text
myapp/
  pyproject.toml
  src/myapp/
    __init__.py        # create_app()
    config.py
    extensions.py      # db, migrate objects
    models.py
    auth/
      __init__.py
      routes.py
    blog/
      __init__.py
      routes.py
    templates/
    static/
  migrations/
  tests/
    conftest.py
    test_blog.py
```

```python
# src/myapp/blog/routes.py
from flask import Blueprint, render_template

bp = Blueprint("blog", __name__, url_prefix="/blog")


@bp.get("/")
def index():
    return render_template("blog/index.html")
```

```python
# src/myapp/extensions.py
from flask_migrate import Migrate
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


db = SQLAlchemy(model_class=Base)
migrate = Migrate()
```

```python
# src/myapp/__init__.py
from flask import Flask

from .extensions import db, migrate


def create_app(test_config: dict | None = None) -> Flask:
    app = Flask(__name__)
    app.config.from_object("myapp.config.Config")
    app.config.from_prefixed_env()       # FLASK_SECRET_KEY -> SECRET_KEY, etc.
    if test_config:
        app.config.update(test_config)

    db.init_app(app)
    migrate.init_app(app, db)

    from .blog.routes import bp as blog_bp
    app.register_blueprint(blog_bp)

    return app
```

Run it with `flask --app myapp run --debug`; the CLI finds `create_app` automatically.

## Configuration

```python
# src/myapp/config.py
import os


class Config:
    SECRET_KEY = os.environ.get("FLASK_SECRET_KEY", "dev-only")
    SQLALCHEMY_DATABASE_URI = os.environ.get("DATABASE_URL", "sqlite:///app.db")
    SESSION_COOKIE_SECURE = True
    SESSION_COOKIE_SAMESITE = "Lax"
```

- `app.config.from_object`, `from_pyfile`, `from_file(..., load=tomllib.load, text=False)` and `from_prefixed_env()` can be combined; later calls override earlier ones.
- Keep `SECRET_KEY` out of source control. Rotate it by moving the old key into `SECRET_KEY_FALLBACKS`.

## Jinja templates

```text
{# templates/blog/index.html #}
{% extends "base.html" %}
{% block content %}
  <h1>Posts</h1>
  {% for post in posts %}
    <a href="{{ url_for('blog.detail', post_id=post.id) }}">{{ post.title }}</a>
  {% else %}
    <p>No posts yet.</p>
  {% endfor %}
{% endblock %}
```

Autoescaping is on for `.html`, `.htm`, `.xml` and `.xhtml` templates. Blueprint endpoints are referenced as `blueprint_name.view_name`.

## Database: Flask-SQLAlchemy 3.x and Flask-Migrate

Use SQLAlchemy 2.0 style models (`Mapped`, `mapped_column`) and `db.select()` queries. The legacy `Model.query` API still works but is not the recommended style.

```python
# src/myapp/models.py
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .extensions import db


class User(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(80), unique=True)
    posts: Mapped[list["Post"]] = relationship(back_populates="author")


class Post(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    user_id: Mapped[int] = mapped_column(ForeignKey("user.id"))
    author: Mapped[User] = relationship(back_populates="posts")
```

```python
from .extensions import db
from .models import User

user = db.session.execute(db.select(User).filter_by(username="tom")).scalar_one_or_none()
users = db.session.scalars(db.select(User).order_by(User.username)).all()
user = db.get_or_404(User, 1)

db.session.add(User(username="new"))
db.session.commit()
```

```bash
flask --app myapp db init       # once
flask --app myapp db migrate -m "add posts"
flask --app myapp db upgrade
```

Review generated Alembic migrations before applying them.

## Error handlers

```python
from flask import render_template
from werkzeug.exceptions import HTTPException


def register_errors(app):
    @app.errorhandler(404)
    def not_found(e):
        return render_template("404.html"), 404

    @app.errorhandler(HTTPException)
    def http_error(e: HTTPException):
        return {"error": e.name, "description": e.description}, e.code
```

Blueprints can register their own handlers with `@bp.errorhandler`, or app-wide ones with `@bp.app_errorhandler`.

## Testing with pytest

```python
# tests/conftest.py
import pytest
from myapp import create_app
from myapp.extensions import db


@pytest.fixture
def app():
    app = create_app({"TESTING": True, "SQLALCHEMY_DATABASE_URI": "sqlite://"})
    with app.app_context():
        db.create_all()
        yield app
        db.drop_all()


@pytest.fixture
def client(app):
    return app.test_client()
```

```python
# tests/test_blog.py
def test_index(client):
    resp = client.get("/blog/")
    assert resp.status_code == 200


def test_create_item(client):
    resp = client.post("/api/items", json={"name": "pen"})
    assert resp.status_code == 201
    assert resp.get_json()["name"] == "pen"
```

`app.test_cli_runner()` tests custom CLI commands.

## Async views and their limits

```bash
python -m pip install "flask[async]"
```

```python
import httpx


@app.get("/upstream")
async def upstream():
    async with httpx.AsyncClient() as client:
        r = await client.get("https://api.example.com/health")
    return {"status": r.status_code}
```

- Flask stays a WSGI app. Each async view runs in its own event loop in a thread, so a worker still handles one request at a time; async does not raise concurrency the way an ASGI framework does.
- Tasks spawned with `asyncio.create_task()` are cancelled when the view returns. Use a task queue (Celery, RQ) for background work.
- Many extensions do not await async view functions.
- If the app is mostly async or needs WebSockets, use [Quart](https://quart.palletsprojects.com/), the Pallets ASGI reimplementation of the Flask API, or FastAPI.

## Production

Never use `flask run` in production. Run a WSGI server:

```bash
# Linux / macOS
gunicorn -w 4 -b 0.0.0.0:8000 "myapp:create_app()"

# Windows (pure Python server)
waitress-serve --port=8000 --call myapp:create_app
```

- Put a reverse proxy (nginx, Caddy, a cloud load balancer) in front for TLS and static files, and wrap the app with `werkzeug.middleware.proxy_fix.ProxyFix` so `url_for` and `request.remote_addr` see the real scheme and client IP.
- Set `SECRET_KEY`, `SESSION_COOKIE_SECURE`, `TRUSTED_HOSTS` and `MAX_CONTENT_LENGTH`.
- Add CSRF protection (for example Flask-WTF) for form posts; Flask has none built in.

## Production tips and pitfalls

- Do not import `app` from a module that also imports your blueprints at top level; the factory pattern avoids circular imports.
- `current_app`, `g` and `request` only work inside an app or request context. In scripts use `with app.app_context():`.
- Prefer `db.session.execute(db.select(...))` over `Model.query`, it matches SQLAlchemy 2.0 docs.
- Pin Flask and Werkzeug together; Werkzeug major releases can break older extensions.

## References

- [Flask documentation](https://flask.palletsprojects.com/en/stable/)
- [Flask changes](https://flask.palletsprojects.com/en/stable/changes/)
- [Flask on PyPI](https://pypi.org/project/Flask/)
- [Application factories](https://flask.palletsprojects.com/en/stable/patterns/appfactories/)
- [Using async and await](https://flask.palletsprojects.com/en/stable/async-await/)
- [Deploying to production](https://flask.palletsprojects.com/en/stable/deploying/)
- [Flask-SQLAlchemy](https://flask-sqlalchemy.readthedocs.io/)
- [Flask-Migrate](https://flask-migrate.readthedocs.io/)
- [Quart](https://quart.palletsprojects.com/)
