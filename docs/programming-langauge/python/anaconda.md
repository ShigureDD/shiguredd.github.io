---
sidebar_position: 3
description: Anaconda Distribution, conda, Miniconda, Miniforge, mamba and pixi, with environment.yml, common commands and Anaconda licensing notes.
author: ShigureDD
tags:
  - Python
  - Anaconda
  - conda
keywords:
  - anaconda vs miniforge
  - conda environment.yml
  - anaconda terms of service
  - conda vs uv
  - pixi
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Anaconda, conda and Miniforge

conda is a cross-platform package and environment manager that installs binary packages for any language, not only Python. That makes it useful when a project needs compiled libraries such as CUDA, MKL, GDAL, HDF5 or R alongside Python. If everything you need is on PyPI as wheels, [uv](./uv.md) is usually simpler and faster.

The names are easy to mix up:

| Name | What it is | Default channel |
| --- | --- | --- |
| conda | The open-source package manager (BSD licence) | Depends on installer |
| Anaconda Distribution | Large installer from Anaconda, Inc. with conda, Python and hundreds of packages, plus Anaconda Navigator | `defaults` (Anaconda repository) |
| Miniconda | Minimal installer from Anaconda, Inc.: conda and Python only | `defaults` |
| Miniforge | Minimal community installer from conda-forge: conda and mamba | `conda-forge` |
| conda-forge | Community-maintained channel of packages | n/a |
| mamba | Fast C++ reimplementation of the conda CLI | Uses your channel config |
| pixi | Project-based manager built on conda packages (Rust, by prefix.dev) | `conda-forge` |

Mambaforge was retired in favour of Miniforge, which has shipped mamba since 2023.

## Current versions

| Item | Value |
| --- | --- |
| conda | 26.x series (CalVer `YY.M.patch`); 26.10.0 changed the default solver |
| Default solver | `conda-rattler-solver` since conda 26.10.0; `libmamba` was the default from 23.10 to 26.9 and remains available |
| Anaconda Distribution | 2026.07-1 (Python 3.14, conda 26.5.3) |
| Miniforge | Rolling releases on GitHub |
| Release notes | [conda release notes](https://docs.conda.io/projects/conda/en/stable/release-notes.html), [Anaconda Distribution release notes](https://www.anaconda.com/docs/getting-started/anaconda/release-notes), [Miniforge releases](https://github.com/conda-forge/miniforge/releases) |

Checked against the official docs in December 2026.

Switch solvers per command or permanently if you hit a regression:

```bash
conda install --solver=libmamba numpy
conda config --set solver libmamba
```

## Install Miniforge

```bash
# macOS / Linux
curl -L -O "https://github.com/conda-forge/miniforge/releases/latest/download/Miniforge3-$(uname)-$(uname -m).sh"
bash Miniforge3-$(uname)-$(uname -m).sh
```

On Windows, download `Miniforge3-Windows-x86_64.exe` from the [Miniforge releases page](https://github.com/conda-forge/miniforge/releases) and use the "Miniforge Prompt", or run `conda init powershell` once.

## Common commands

```bash
conda create -n data python=3.14 numpy pandas    # new environment
conda activate data
conda install -c conda-forge pyarrow             # add packages
conda update --all
conda list                                       # packages in the active env
conda env list                                   # all environments
conda remove -n data --all                       # delete an environment
conda clean --all                                # free package cache space

conda config --show channels
conda config --add channels conda-forge
conda config --set channel_priority strict
```

`mamba` accepts the same subcommands (`mamba create`, `mamba install`) if you prefer it.

## environment.yml

```yaml
name: data
channels:
  - conda-forge
dependencies:
  - python=3.14
  - numpy
  - pandas>=3.1
  - pyarrow
  - pip
  - pip:
      - requests>=2.34
```

```bash
conda env create -f environment.yml
conda env update -f environment.yml --prune      # apply changes, drop removed packages
conda env export --from-history > environment.yml  # only what you asked for, not every pin
```

For reproducible locks across platforms use [conda-lock](https://github.com/conda/conda-lock) or switch to pixi, which writes `pixi.lock` automatically.

:::warning
Install as much as possible from conda channels and add pip packages last. Running pip into a conda environment and then installing more conda packages can overwrite files and break the environment.
:::

## Anaconda licensing and the defaults channel

This is a summary, not legal advice. Read the current [Anaconda Terms of Service](https://www.anaconda.com/legal) and FAQ before relying on it, as terms change.

- The conda tool itself is open source and free to use.
- The terms apply to Anaconda's repository (the `defaults` channel at `repo.anaconda.com`, for example `pkgs/main`, `pkgs/r`, `pkgs/msys2`) and Anaconda's installers. Using Miniconda or Anaconda Distribution with `defaults` is covered by these terms.
- Individuals and organisations with fewer than 200 employees and contractors (counted across the whole corporate group) can use the repository free of charge.
- Organisations with 200 or more employees and contractors need a paid licence to use the repository, unless an exemption applies.
- Accredited educational institutions are exempt for curriculum-based teaching and learning. Other use at those institutions may fall under the standard rules.
- Packages from conda-forge and other community channels are distributed under their own open-source licences and are not covered by Anaconda's repository terms.
- Recent Miniconda and Anaconda installers include the `conda-anaconda-tos` plugin, which asks you to accept the terms per channel (`conda tos accept`, `conda tos view`). In CI it can auto-accept when `CI=true` is set.

Organisations that want to avoid the `defaults` channel commonly install Miniforge (conda-forge only) or remove `defaults` from an existing setup:

```bash
conda config --remove channels defaults
conda config --add channels conda-forge
conda config --set channel_priority strict
conda config --show channels      # verify defaults is gone
```

Also check `~/.condarc`, environment `.condarc` files and `environment.yml` files for `defaults` entries.

## pixi

pixi manages per-project environments from conda-forge and PyPI with a lock file and a built-in task runner, similar to how uv works for PyPI only.

```bash
pixi init my-project                 # creates pixi.toml (use --format pyproject for pyproject.toml)
cd my-project
pixi add python=3.14 numpy pandas    # conda packages
pixi add --pypi requests             # PyPI packages
pixi run python -c "import pandas; print(pandas.__version__)"
```

```toml
# pixi.toml (excerpt)
[tasks]
test = "pytest"
```

Install with `curl -fsSL https://pixi.sh/install.sh | sh`, `winget install prefix-dev.pixi` or `brew install pixi`.

## When to choose conda vs uv

| Situation | Better fit |
| --- | --- |
| Pure Python web app, CLI or library | uv |
| Everything available as PyPI wheels, including PyTorch | uv |
| Need non-Python binaries (CUDA toolkit, GDAL, PROJ, compilers, R) in the same environment | conda / pixi |
| Shared HPC or research setup already standardised on conda | conda |
| Want conda packages but with project lock files and tasks | pixi |
| Organisation of 200+ people without an Anaconda licence | Miniforge or pixi (conda-forge), or uv |

## Common pitfalls

- Mixing `defaults` and `conda-forge` in one environment causes slow solves and ABI conflicts. Pick one and set `channel_priority strict`.
- Installing into `base`. Keep `base` minimal and create an environment per project.
- `conda env export` without `--from-history` produces platform-specific pins that fail on other operating systems.
- Activating conda and a uv `.venv` at the same time leads to confusing `PATH` order. Use one per project.

## References

- [conda documentation](https://docs.conda.io/projects/conda/en/stable/)
- [conda-forge documentation](https://conda-forge.org/docs/)
- [Miniforge](https://github.com/conda-forge/miniforge)
- [Anaconda legal and terms](https://www.anaconda.com/legal)
- [Anaconda Distribution release notes](https://www.anaconda.com/docs/getting-started/anaconda/release-notes)
- [pixi documentation](https://pixi.sh/)
- [conda-lock](https://github.com/conda/conda-lock)
