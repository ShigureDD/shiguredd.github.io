---
sidebar_position: 2
description: uv by Astral for Python projects, dependencies, lock files, Python versions, tools, scripts, workspaces, Docker and CI.
author: ShigureDD
tags:
  - Python
  - uv
keywords:
  - uv python package manager
  - uv add uv sync uv lock
  - uv docker
  - uv vs pip poetry conda
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# uv

uv is a Python package and project manager written in Rust by Astral. One binary replaces pip, pip-tools, virtualenv, pipx, pyenv and most of Poetry: it installs Python itself, creates virtual environments, resolves and locks dependencies, and runs tools. Pick it for almost any pure-Python or PyPI-based project. Consider conda or pixi instead when you need non-Python binaries (CUDA toolkits, GDAL, compilers) managed alongside Python, see [Anaconda / conda](./anaconda.md).

## Current versions

| Item | Value |
| --- | --- |
| Release line | 0.13.x (0.13.0 released 2026-10-09, patch releases through December 2026) |
| Default managed Python | 3.15 (since uv 0.13.0) |
| Notable 0.13 changes | Python 3.15 is the default when no version is requested; `--require-hashes` in included constraint files is now honoured; cache format updated |
| Release notes | [GitHub releases](https://github.com/astral-sh/uv/releases), [CHANGELOG](https://github.com/astral-sh/uv/blob/main/CHANGELOG.md) |

Checked against the official docs in December 2026. uv is still versioned 0.x and minor releases can contain breaking changes, so read the changelog before upgrading CI pins.

## Install

```bash
# macOS / Linux standalone installer
curl -LsSf https://astral.sh/uv/install.sh | sh

# Homebrew
brew install uv

# pipx (or pip)
pipx install uv
```

```powershell
# Windows standalone installer
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"

# WinGet
winget install --id=astral-sh.uv -e
```

Update a standalone install with `uv self update`. If you installed through a package manager, upgrade with that manager instead (`brew upgrade uv`, `pipx upgrade uv`).

## Quick start

```bash
uv init my-app          # creates pyproject.toml, .python-version, main.py, README.md
cd my-app
uv add requests         # adds to [project].dependencies, updates uv.lock and .venv
uv run main.py          # syncs the environment, then runs inside it
```

`uv run` always checks that `.venv` matches `uv.lock` first, so you rarely need to activate the environment.

## Project commands

| Command | What it does |
| --- | --- |
| `uv init` | New project (`--lib` for a library with `src/` layout, `--package` for an installable app) |
| `uv add pkg` | Add a dependency; `--dev` for the dev group, `--group docs` for a named group, `--optional extra` for an extra |
| `uv remove pkg` | Remove a dependency |
| `uv lock` | Resolve and write `uv.lock` without installing |
| `uv lock --upgrade-package pkg` | Upgrade one package in the lock file |
| `uv lock --upgrade` | Upgrade everything allowed by `pyproject.toml` |
| `uv sync` | Make `.venv` exactly match the lock file (removes extras) |
| `uv sync --locked` | Fail if `uv.lock` is out of date (use in CI) |
| `uv sync --frozen` | Use `uv.lock` as is, without checking it against `pyproject.toml` |
| `uv run cmd` | Run a command in the project environment |
| `uv tree` | Show the dependency tree |
| `uv export -o requirements.txt` | Export the lock file (also `-o pylock.toml` for PEP 751) |
| `uv build` / `uv publish` | Build sdist and wheel, upload to an index |

Example `pyproject.toml` after a few `uv add` calls:

```toml
[project]
name = "my-app"
version = "0.1.0"
requires-python = ">=3.14"
dependencies = [
    "requests>=2.34.2",
]

[dependency-groups]
dev = [
    "pytest",
    "ruff",
]
```

Commit both `pyproject.toml` and `uv.lock`. The lock file is universal: one file covers every OS, architecture and supported Python version.

## Managing Python versions

```bash
uv python list               # installed and downloadable versions
uv python install 3.15       # install a managed CPython
uv python install 3.15t      # free-threaded build
uv python pin 3.14           # write .python-version for this project
uv run --python 3.15 python -V
```

uv uses a system Python if one matches `requires-python`; otherwise it downloads a managed build automatically.

## Tools: uvx and uv tool

```bash
uvx ruff check .                 # run a tool in a temporary, cached environment
uvx --from httpie http GET example.com
uv tool install ruff             # install a tool permanently on PATH
uv tool upgrade --all
uv tool list
```

`uvx` is an alias for `uv tool run`. Use it for one-off CLI tools instead of adding them to the project.

## Scripts with inline metadata (PEP 723)

Single-file scripts can declare their own dependencies:

```bash
uv init --script fetch.py --python 3.14
uv add --script fetch.py requests
```

This writes a metadata block at the top of the script:

```python
# /// script
# requires-python = ">=3.14"
# dependencies = [
#     "requests",
# ]
# ///
import requests

print(requests.get("https://httpbin.org/get", timeout=10).status_code)
```

`uv run fetch.py` creates an isolated environment with those dependencies. `uv lock --script fetch.py` writes a lock file next to the script. For ad hoc extras use `uv run --with rich fetch.py`.

## Workspaces

A workspace is a set of packages that share one `uv.lock` and one environment, similar to Cargo workspaces.

```toml
# root pyproject.toml
[tool.uv.workspace]
members = ["packages/*"]

[tool.uv.sources]
my-core = { workspace = true }

[project]
name = "my-api"
version = "0.1.0"
dependencies = ["my-core"]
```

Run a command for one member with `uv run --package my-core pytest`. Use path dependencies instead of a workspace when members need conflicting dependency versions.

## The uv pip interface

For existing `requirements.txt` workflows, `uv pip` is a faster drop-in for pip and pip-tools:

```bash
uv venv
uv pip install -r requirements.txt
uv pip compile requirements.in -o requirements.txt   # like pip-compile
uv pip sync requirements.txt                          # like pip-sync
uv pip install -r pylock.toml
```

`uv pip` does not read or write `uv.lock`. Prefer the project commands for new work.

## Docker

The official guide copies the uv binary from Astral's image and installs dependencies in a cached layer before copying source code:

```dockerfile
FROM python:3.15-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

# Dependencies only: this layer is reused until uv.lock or pyproject.toml change
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --locked --no-install-project --no-dev

COPY . /app
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev

ENV PATH="/app/.venv/bin:$PATH"
CMD ["python", "-m", "my_app"]
```

Pin the uv image to an exact version tag (or digest) in production instead of `latest`, and add `.venv` to `.dockerignore`.

## CI caching

On GitHub Actions, the `astral-sh/setup-uv` action installs uv and can cache its cache directory:

```yaml
steps:
  - uses: actions/checkout@v6
  - uses: astral-sh/setup-uv@vX.Y.Z   # pin a full release tag or commit SHA
    with:
      enable-cache: true
  - run: uv sync --locked
  - run: uv run pytest
```

Recent setup-uv majors do not move short tags such as `@v10`, so pin a full version or SHA. In other CI systems, cache `uv cache dir` keyed on `uv.lock` and run `uv cache prune --ci` before saving: it drops pre-built wheels (fast to re-download) and keeps wheels built from source.

## Comparison

| | uv | pip + venv | pip-tools | Poetry | conda |
| --- | --- | --- | --- | --- | --- |
| Installs Python | Yes | No | No | No | Yes |
| Lock file | `uv.lock` (universal), exports `pylock.toml` | No (experimental `pip lock`) | `requirements.txt` per platform | `poetry.lock` | Via conda-lock or explicit specs |
| Standard `[project]` metadata | Yes | Yes | Yes | Yes (Poetry 2+) | No (`environment.yml`) |
| Non-Python binaries | No | No | No | No | Yes |
| Tool runner | `uvx` | No | No | No | No |
| Speed | Very fast | Slow | Slow | Moderate | Moderate (faster with modern solvers) |

## Production tips

- Use `uv sync --locked` in CI and Docker so a stale lock file fails the build.
- Keep `requires-python` honest; the universal resolver uses it to pick versions that work across the whole range.
- Use dependency groups (`--dev`, `--group`) instead of separate requirements files.
- Private indexes go in `[[tool.uv.index]]`; credentials come from environment variables such as `UV_INDEX_<NAME>_USERNAME` / `_PASSWORD`, not from `pyproject.toml`.
- `uv cache clean` frees disk space; the cache can grow large on developer machines.

## References

- [uv documentation](https://docs.astral.sh/uv/)
- [Installation](https://docs.astral.sh/uv/getting-started/installation/)
- [Working on projects](https://docs.astral.sh/uv/guides/projects/)
- [Running scripts](https://docs.astral.sh/uv/guides/scripts/)
- [Workspaces](https://docs.astral.sh/uv/concepts/projects/workspaces/)
- [Using uv in Docker](https://docs.astral.sh/uv/guides/integration/docker/)
- [Using uv in GitHub Actions](https://docs.astral.sh/uv/guides/integration/github/)
- [uv releases](https://github.com/astral-sh/uv/releases)
