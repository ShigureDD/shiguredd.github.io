---
sidebar_position: 4
description: Django reference notes covering versions, project setup, ORM, admin, views, async, Django 6.x features, security and production deployment.
author: ShigureDD
tags:
  - Python
  - Django
keywords:
  - django tutorial
  - django 6
  - django lts
  - django orm
  - django deployment
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Django

Django is a "batteries included" Python web framework: ORM, migrations, admin site, authentication, forms, templates, caching and security middleware all ship in one package. Pick it for database-backed web applications and content sites where you want one coherent stack and a built-in admin. For a small JSON-only API or a service that is mostly async I/O, [FastAPI](./fastapi.md) or [Flask](./flask.md) are usually lighter choices.

## Current versions

| Release | Type | Released | Supported Python | Security fixes until |
| --- | --- | --- | --- | --- |
| [6.1](https://docs.djangoproject.com/en/6.1/releases/6.1/) | Feature release (latest) | 5 August 2026 | 3.12, 3.13, 3.14 | December 2027 |
| [6.0](https://docs.djangoproject.com/en/6.1/releases/6.0/) | Feature release | 3 December 2025 | 3.12, 3.13, 3.14 | April 2027 |
| [5.2](https://docs.djangoproject.com/en/6.1/releases/5.2/) | LTS (current) | April 2025 | 3.10 to 3.14 | April 2028 |
| 6.2 | Next LTS | Planned for April 2027 | | |

Checked against the official docs in December 2026. Always install the latest patch release of a series; the exact patch numbers are on the [download page](https://www.djangoproject.com/download/).

:::note
Django 6.0 dropped Python 3.10 and 3.11. If you are stuck on those interpreters, stay on 5.2 LTS.
:::

## What changed recently

Django 6.0:

- Built-in background tasks framework (`django.tasks`): define tasks with `@task` and call `.enqueue()`. Django ships only development backends (`ImmediateBackend`, the default, and `DummyBackend`); real background execution needs a third-party backend and worker process.
- Template partials: `{% partialdef %}` / `{% partial %}` tags and the `"template.html#partial_name"` syntax.
- Built-in Content Security Policy support (`SECURE_CSP`, `SECURE_CSP_REPORT_ONLY`, CSP middleware and nonce support).
- `DEFAULT_AUTO_FIELD` now defaults to `BigAutoField`.

Django 6.1:

- Model field fetch modes: `QuerySet.fetch_mode()` with `FETCH_ONE` (classic behaviour), `FETCH_PEERS` (on-demand bulk fetch for all rows of the same queryset, which removes most N+1 loops) and `FETCH_RAISE` (raise instead of querying).
- Database-level `on_delete` options: `DB_CASCADE`, `DB_SET_NULL`, `DB_SET_DEFAULT`.
- Dictionary-based email configuration (`MAILERS`).

## Install and create a project

With [uv](./uv.md):

```bash
uv init mysite
cd mysite
uv add django
uv run django-admin startproject config .
uv run python manage.py startapp blog
uv run python manage.py migrate
uv run python manage.py createsuperuser
uv run python manage.py runserver
```

With pip:

```bash
python -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
python -m pip install "django~=6.1"
django-admin startproject config .
```

Add the new app to `INSTALLED_APPS` in settings (`"blog"` or `"blog.apps.BlogConfig"`).

## Recommended layout

```text
mysite/
  manage.py
  pyproject.toml
  config/
    __init__.py
    asgi.py
    wsgi.py
    urls.py
    settings/
      __init__.py
      base.py
      dev.py
      prod.py
  blog/
    migrations/
    templates/blog/
    admin.py
    apps.py
    models.py
    urls.py
    views.py
    tests.py
```

Split settings: `base.py` holds shared values, `dev.py` and `prod.py` start with `from .base import *` and override. Select one with the `DJANGO_SETTINGS_MODULE` environment variable (for example `config.settings.prod`). Read secrets from the environment, never commit them:

```python
# config/settings/prod.py
import os
from .base import *  # noqa: F403

DEBUG = False
SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
ALLOWED_HOSTS = os.environ["DJANGO_ALLOWED_HOSTS"].split(",")
CSRF_TRUSTED_ORIGINS = ["https://example.com"]
```

## Models and migrations

```python
# blog/models.py
from django.db import models


class Author(models.Model):
    name = models.CharField(max_length=100)

    def __str__(self) -> str:
        return self.name


class Post(models.Model):
    author = models.ForeignKey(Author, on_delete=models.CASCADE, related_name="posts")
    title = models.CharField(max_length=200)
    slug = models.SlugField(unique=True)
    body = models.TextField()
    published = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return self.title
```

```bash
python manage.py makemigrations blog
python manage.py migrate
python manage.py showmigrations
```

Commit migration files to version control and review them like code.

## ORM basics

```python
from django.db import models
from django.db.models import Count, Q

Post.objects.create(author=author, title="Hello", slug="hello", body="...")
Post.objects.filter(published=True, title__icontains="django")
Post.objects.exclude(Q(body="") | Q(title=""))
Post.objects.get(slug="hello")                      # raises DoesNotExist / MultipleObjectsReturned
Post.objects.select_related("author")               # JOIN for ForeignKey / OneToOne
Author.objects.prefetch_related("posts")            # second query for reverse / many-to-many
Author.objects.annotate(n_posts=Count("posts")).filter(n_posts__gt=5)
Post.objects.filter(published=False).update(published=True)

# Django 6.1: fetch related objects for the whole queryset on first access
for post in Post.objects.fetch_mode(models.FETCH_PEERS):
    print(post.author.name)
```

Querysets are lazy: nothing hits the database until you iterate, slice with a step, call `len()`, `list()`, `exists()` and so on.

## Admin

```python
# blog/admin.py
from django.contrib import admin
from .models import Author, Post


@admin.register(Post)
class PostAdmin(admin.ModelAdmin):
    list_display = ["title", "author", "published", "created_at"]
    list_filter = ["published"]
    search_fields = ["title", "body"]
    prepopulated_fields = {"slug": ["title"]}


admin.site.register(Author)
```

## URL routing and views

```python
# config/urls.py
from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path("blog/", include("blog.urls")),
]
```

```python
# blog/urls.py
from django.urls import path
from . import views

app_name = "blog"
urlpatterns = [
    path("", views.PostListView.as_view(), name="list"),
    path("<slug:slug>/", views.post_detail, name="detail"),
]
```

```python
# blog/views.py
from django.shortcuts import get_object_or_404, render
from django.views.generic import ListView
from .models import Post


def post_detail(request, slug):            # function-based view
    post = get_object_or_404(Post, slug=slug, published=True)
    return render(request, "blog/detail.html", {"post": post})


class PostListView(ListView):              # class-based view
    queryset = Post.objects.filter(published=True).select_related("author")
    template_name = "blog/list.html"
    paginate_by = 20
```

Use function-based views for one-off logic and generic class-based views (`ListView`, `DetailView`, `CreateView`, `UpdateView`) for standard CRUD screens.

## Templates and partials

```text
{# blog/templates/blog/list.html #}
{% extends "base.html" %}

{% partialdef post-row inline %}
  <li><a href="{% url 'blog:detail' post.slug %}">{{ post.title }}</a> by {{ post.author }}</li>
{% endpartialdef %}

{% block content %}
  <ul>
    {% for post in page_obj %}{% partial post-row %}{% endfor %}
  </ul>
{% endblock %}
```

A view can render just the fragment with `render(request, "blog/list.html#post-row", context)`, which suits htmx-style partial updates. Template output is auto-escaped; only use `|safe` on trusted content.

## Forms

```python
# blog/forms.py
from django import forms
from .models import Post


class PostForm(forms.ModelForm):
    class Meta:
        model = Post
        fields = ["title", "slug", "body"]
```

```python
# blog/views.py
from django.contrib.auth.decorators import login_required
from django.shortcuts import redirect, render
from .forms import PostForm


@login_required
def post_create(request):
    form = PostForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        post = form.save(commit=False)
        post.author = request.user.author
        post.save()
        return redirect("blog:detail", slug=post.slug)
    return render(request, "blog/form.html", {"form": form})
```

Include `{% csrf_token %}` in every POST form.

## Background tasks (Django 6.0+)

```python
# blog/tasks.py
from django.core.mail import send_mail
from django.tasks import task


@task
def notify(emails: list[str], subject: str, message: str) -> int:
    return send_mail(subject, message, None, emails)


# in a view
notify.enqueue(emails=["user@example.com"], subject="New post", message="Hello")
```

Configure backends in the `TASKS` setting. The default `ImmediateBackend` runs the task inline, so it is not a background queue. For production either install a third-party backend that provides a worker, or keep using Celery / RQ.

## Async views and ASGI

```python
import httpx
from django.http import JsonResponse
from .models import Post


async def stats(request):
    count = await Post.objects.filter(published=True).acount()
    async with httpx.AsyncClient() as client:
        r = await client.get("https://api.example.com/health")
    return JsonResponse({"posts": count, "upstream": r.status_code})
```

- The ORM has async variants (`aget`, `acreate`, `acount`, `async for` over a queryset), but database work still goes through a thread pool; full async gains need an ASGI server.
- Wrap sync-only code with `asgiref.sync.sync_to_async`. Avoid mixing many sync middlewares into an async stack, each switch costs a thread hop.
- Serve async views with an ASGI server pointing at `config.asgi:application`.

## REST APIs

Django itself has no API layer. Common choices:

- [Django REST Framework](https://www.django-rest-framework.org/): serializers, viewsets, routers, browsable API, mature permission and throttling system.
- [Django Ninja](https://django-ninja.dev/): FastAPI-style type-hinted endpoints with Pydantic schemas, automatic OpenAPI docs, async support.

Check each project's release notes for which Django versions it supports before upgrading Django.

## Security checklist

```bash
DJANGO_SETTINGS_MODULE=config.settings.prod python manage.py check --deploy
```

- `DEBUG = False`, a long random `SECRET_KEY` from the environment, explicit `ALLOWED_HOSTS` and `CSRF_TRUSTED_ORIGINS`.
- `SECURE_SSL_REDIRECT = True`, `SESSION_COOKIE_SECURE = True`, `CSRF_COOKIE_SECURE = True`, `SECURE_HSTS_SECONDS` (start small, then raise).
- If behind a proxy that terminates TLS, set `SECURE_PROXY_SSL_HEADER` only when the proxy strips that header from client requests.
- Configure a Content Security Policy with the built-in support (6.0+):

```python
from django.utils.csp import CSP

MIDDLEWARE += ["django.middleware.csp.ContentSecurityPolicyMiddleware"]
SECURE_CSP = {
    "default-src": [CSP.SELF],
    "script-src": [CSP.SELF, CSP.NONCE],
    "img-src": [CSP.SELF, "https:"],
}
```

- Keep Django on a supported release and subscribe to the security announcements.

## Production deployment

```bash
python manage.py collectstatic --noinput
python manage.py migrate --noinput

# WSGI (sync views)
gunicorn config.wsgi:application --workers 4 --bind 0.0.0.0:8000

# ASGI (async views)
uvicorn config.asgi:application --workers 4 --host 0.0.0.0 --port 8000
```

Serve static files with [WhiteNoise](https://whitenoise.readthedocs.io/) when you do not have a CDN or reverse proxy for them:

```python
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    # ...
]
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
```

## Production tips and pitfalls

- Never run `runserver` in production.
- Watch for N+1 queries: use `select_related` / `prefetch_related`, or `fetch_mode(FETCH_PEERS)` on 6.1; `FETCH_RAISE` in tests catches accidental lazy loads.
- Set `CONN_MAX_AGE` (or use the built-in PostgreSQL connection pool option) to reuse DB connections.
- Run `migrate` as a separate deploy step, not on every worker start.
- Store user uploads (`MEDIA_ROOT`) on object storage, not on the app server disk.
- Upgrade one feature release at a time and fix deprecation warnings first (`python -Wd manage.py test`).

## References

- [Django download and supported versions](https://www.djangoproject.com/download/)
- [Release notes](https://docs.djangoproject.com/en/stable/releases/)
- [Django 6.0 release notes](https://docs.djangoproject.com/en/stable/releases/6.0/)
- [Django 6.1 release notes](https://docs.djangoproject.com/en/stable/releases/6.1/)
- [Deployment checklist](https://docs.djangoproject.com/en/stable/howto/deployment/checklist/)
- [Tasks framework](https://docs.djangoproject.com/en/stable/topics/tasks/)
- [Asynchronous support](https://docs.djangoproject.com/en/stable/topics/async/)
