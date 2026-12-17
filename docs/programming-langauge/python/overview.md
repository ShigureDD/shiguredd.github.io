---
sidebar_position: 1
description: Python overview with supported CPython versions, release cadence, recent features, typing, virtual environments, pyproject.toml and tooling.
author: ShigureDD
tags:
  - Python
  - Tooling
keywords:
  - python versions end of life
  - python 3.15 new features
  - pyproject.toml
  - python tooling uv ruff pytest
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Python overview

Python is a general-purpose, dynamically typed language with a very large standard library and package ecosystem (PyPI). It is a strong default for scripting, automation, web back ends, data analysis and machine learning. It is a weaker fit for latency-critical code, mobile apps and small static binaries, where Go, Rust or a JVM/.NET language is usually easier to ship.

## Current versions

CPython is the reference implementation. A new feature release ships every October (PEP 602). Each release gets about 2 years of bugfix releases and then security-only fixes, for 5 years in total (the 2-year bugfix window applies from 3.13 onwards).

| Version | Status (Dec 2026) | First released | End of life |
| --- | --- | --- | --- |
| 3.16 | In development | Planned 2027-10 | 2032-10 |
| 3.15 | Bugfix (latest: 3.15.3, 2026-12-08) | 2026-10 | 2031-10 |
| 3.14 | Bugfix | 2025-10-07 | 2030-10 |
| 3.13 | Security fixes only | 2024-10-07 | 2029-10 |
| 3.12 | Security fixes only | 2023-10-02 | 2028-10 |
| 3.11 | Security fixes only | 2022-10-24 | 2027-10 |
| 3.10 | End of life | 2021-10-04 | 2026-10 |

Checked against the official docs in December 2026. See [python.org/downloads](https://www.python.org/downloads/) and the [status of Python versions](https://devguide.python.org/versions/) page for the authoritative table.

:::tip
For new projects pick the newest release that all your dependencies support (3.15 or 3.14 today). Security-only branches do not get binary installers, so avoid starting new work on them.
:::

## Installing Python

- Windows: the Python install manager (`py` command, from the Microsoft Store or WinGet) can install and switch versions, for example `py install 3.15` and `py -3.15`.
- macOS / Linux: system packages, Homebrew, or a version manager.
- Any OS: [uv](./uv.md) can download and manage interpreters with `uv python install 3.15`.
- Scientific or GPU stacks: [conda / Miniforge](./anaconda.md).

## Notable recent features

Only features that shipped in a final release are listed.

### Python 3.15 (October 2026)

- Explicit lazy imports (PEP 810): `lazy import json` defers loading until first use.
- `frozendict` built-in type (PEP 814).
- Unpacking in comprehensions (PEP 798): `[*xs for xs in groups]`.
- UTF-8 mode on by default (PEP 686), so `open()` uses UTF-8 unless told otherwise.
- New `profiling` package with a low-overhead sampling profiler (PEP 799).
- Stable ABI for free-threaded builds (PEP 803).
- The JIT compiler is improved but still experimental and off by default.

```python
lazy import json            # not imported yet
lazy from pathlib import Path

def dump(data: dict) -> str:
    return json.dumps(data)  # json is loaded here, on first use

groups = [[1, 2], [3], [4, 5]]
flat = [*g for g in groups]  # [1, 2, 3, 4, 5]
```

### Python 3.14 (October 2025)

- Free-threaded (no-GIL) build officially supported (PEP 779). It is a separate build (`python3.14t`), not the default.
- Deferred evaluation of annotations (PEP 649 / PEP 749): forward references work without quotes or `from __future__ import annotations`.
- Template strings (PEP 750): `t"..."` literals produce a `Template` object instead of a `str`, so libraries can escape values safely.
- `compression.zstd` module (PEP 784), multiple interpreters in the stdlib (PEP 734), `except` without brackets for multiple types (PEP 758).

```python
from string.templatelib import Interpolation, Template

def render(template: Template) -> str:
    parts = []
    for item in template:
        if isinstance(item, Interpolation):
            parts.append(str(item.value).replace("<", "&lt;"))
        else:
            parts.append(item)
    return "".join(parts)

user = "<script>"
print(render(t"Hello {user}"))  # Hello &lt;script>
```

## Typing basics

Type hints are optional and not enforced at runtime. A type checker (mypy, Pyright, ty) reads them.

```python
from collections.abc import Iterable

type UserId = int                      # type alias statement (3.12+)

def first[T](items: Iterable[T]) -> T | None:   # generic syntax (3.12+)
    for item in items:
        return item
    return None

class Node:
    def __init__(self, parent: Node | None = None) -> None:  # no quotes needed on 3.14+
        self.parent = parent

def total(prices: dict[str, float]) -> float:
    return sum(prices.values())
```

Guidelines:

- Use built-in generics (`list[int]`, `dict[str, int]`) and `X | None` instead of `typing.List` / `Optional`.
- Import abstract types from `collections.abc` (`Iterable`, `Mapping`, `Callable`).
- Use `TypedDict`, `dataclass` or Pydantic models for structured data instead of bare `dict`.

## Virtual environments

Each project should have its own environment so dependency versions do not collide.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
python -m pip install requests
```

With uv, `uv sync` or `uv run` creates and maintains `.venv` for you, so manual activation is optional.

## pyproject.toml and lock files

`pyproject.toml` is the standard project file. The `[project]` table is defined by PEP 621 and the build backend by PEP 517/518.

```toml
[project]
name = "my-app"
version = "0.1.0"
requires-python = ">=3.14"
dependencies = [
    "requests>=2.34",
    "pandas>=3.1",
]

[dependency-groups]
dev = ["pytest", "ruff"]

[build-system]
requires = ["hatchling"]
build-backend = "hatchling.build"
```

- `[dependency-groups]` (PEP 735) holds development-only dependencies that are not published.
- Lock files pin every transitive dependency for reproducible installs. PEP 751 (accepted 2025) standardises `pylock.toml`. uv keeps its own `uv.lock` and can export `pylock.toml` (`uv export -o pylock.toml`); pip has an experimental `pip lock` command.

## Tooling map

| Job | Common choice | Alternatives |
| --- | --- | --- |
| Python versions, venvs, dependencies, lock file | [uv](./uv.md) | pip + venv, Poetry, PDM, Hatch |
| Compiled scientific / GPU stacks | [conda / Miniforge / pixi](./anaconda.md) | uv with PyPI wheels |
| Lint and format | Ruff (`ruff check`, `ruff format`) | Flake8, Black, isort |
| Type checking | mypy, Pyright | ty (Astral) |
| Tests | pytest | unittest (stdlib) |
| Run CLI tools without installing | `uvx` | pipx |

A minimal quality loop for a uv project:

```bash
uv add --dev ruff pytest mypy
uv run ruff check --fix .
uv run ruff format .
uv run mypy src
uv run pytest
```

## Recommended project layout

```text
my-app/
  pyproject.toml
  uv.lock
  .python-version
  src/
    my_app/
      __init__.py
      main.py
  tests/
    test_main.py
```

The `src/` layout stops tests from importing the package from the working directory by accident.

## Common pitfalls

- Installing packages into the system Python. Use a virtual environment; many Linux distributions block this (PEP 668 "externally managed environment").
- Mutable default arguments (`def f(x=[])`): the list is shared between calls. Use `None` and create inside.
- Relying on platform default encodings in old code: Python 3.15 defaults to UTF-8, which may change behaviour of code written for older Windows setups.
- Assuming the free-threaded build is faster: single-threaded code can be slower, and some C extensions are not yet compatible.
- Pinning nothing: without a lock file, a fresh install months later can pull breaking releases.

## Which page next

| Page | Read it for |
| --- | --- |
| [uv](./uv.md) | Fast project, dependency and Python version management |
| [Anaconda / conda](./anaconda.md) | conda, Miniforge, pixi and Anaconda licensing |
| [Django](./django.md) | Full-stack web framework with ORM and admin |
| [Flask](./flask.md) | Minimal WSGI web framework |
| [FastAPI](./fastapi.md) | Typed async APIs with Pydantic |
| [pandas](./pandas.md) | Tabular data analysis |
| [Requests](./requests.md) | Synchronous HTTP client |

## References

- [Python downloads](https://www.python.org/downloads/)
- [Status of Python versions](https://devguide.python.org/versions/)
- [What's new in Python 3.15](https://docs.python.org/3.15/whatsnew/3.15.html)
- [What's new in Python 3.14](https://docs.python.org/3/whatsnew/3.14.html)
- [PEP 602: Annual release cycle](https://peps.python.org/pep-0602/)
- [PEP 621: Project metadata in pyproject.toml](https://peps.python.org/pep-0621/)
- [PEP 751: pylock.toml](https://peps.python.org/pep-0751/)
- [Python typing documentation](https://typing.python.org/)
