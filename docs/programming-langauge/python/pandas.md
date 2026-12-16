---
sidebar_position: 7
description: pandas 3.x for tabular data in Python, covering DataFrames, IO, groupby, joins, time series, Copy-on-Write and performance tips.
author: ShigureDD
tags:
  - Python
  - pandas
keywords:
  - pandas
  - pandas 3.0
  - DataFrame
  - Copy-on-Write
  - groupby
  - Parquet
  - PyArrow
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# pandas

pandas is the standard library for in-memory tabular data in Python: loading CSV, Excel and Parquet files, cleaning columns, grouping, joining and resampling time series. Pick it when your data fits comfortably in RAM and you want the widest ecosystem support (plotting, scikit-learn, Jupyter, database drivers). Consider Polars or DuckDB when the data is many gigabytes, when you want lazy query planning, or when single-threaded performance is the bottleneck.

## Current versions

| Item | Value |
| --- | --- |
| Latest release line | pandas 3.1.x (3.1.0 released 2026-10-22) |
| Previous major | pandas 3.0.0 (released 2026-01-21) |
| Minimum Python | 3.11 |
| NumPy requirement (3.1) | NumPy 2.0 or newer |
| PyArrow | Optional but recommended (minimum 16.0.0 for 3.1) |

Checked against the official docs in December 2026.

:::warning
pandas 3.0 is a breaking release. Copy-on-Write is the only mode, chained assignment no longer modifies the original DataFrame, and text columns default to a dedicated `str` dtype. If you are upgrading from 1.x or 2.x, move to pandas 2.3 first, fix every deprecation warning, then upgrade.
:::

## Install

With [uv](./uv.md):

```bash
uv add pandas pyarrow
uv add openpyxl   # only if you read or write .xlsx files
```

With pip or [conda](./anaconda.md):

```bash
pip install "pandas[pyarrow]"
conda install -c conda-forge pandas pyarrow
```

PyArrow is not required, but with it installed pandas uses Arrow-backed strings and you get fast Parquet IO.

## Series and DataFrame basics

```python
import pandas as pd

s = pd.Series([3, 1, 4], index=["a", "b", "c"], name="score")

df = pd.DataFrame(
    {
        "city": ["Hong Kong", "Singapore", "Tokyo"],
        "population_m": [7.5, 5.9, 14.0],
        "founded": [1841, 1819, 1457],
    }
)

print(df.dtypes)      # city is the str dtype in pandas 3
print(df.describe())  # summary stats for numeric columns
print(df.head(2))
```

A `Series` is a labelled 1-D array. A `DataFrame` is a collection of Series sharing one index.

## Reading and writing files

```python
orders = pd.read_csv(
    "orders.csv",
    usecols=["order_id", "customer", "amount", "created_at"],
    dtype={"order_id": "int64", "customer": "category"},
    parse_dates=["created_at"],
)

orders.to_parquet("orders.parquet", index=False)   # needs pyarrow
again = pd.read_parquet("orders.parquet", columns=["customer", "amount"])

sheet = pd.read_excel("budget.xlsx", sheet_name="2026")  # needs openpyxl
sheet.to_excel("budget_clean.xlsx", index=False)
```

Prefer Parquet over CSV for intermediate data: it keeps dtypes, is compressed and supports column pruning.

## Selecting data with loc and iloc

```python
df.loc[df["population_m"] > 6, ["city", "population_m"]]  # label based
df.iloc[0:2, 0]                                            # position based
df.loc[df["city"] == "Tokyo", "population_m"] = 14.1       # assign in one step
df.query("founded < 1800 and population_m > 5")
```

Always assign through a single `.loc[...]` call. Under Copy-on-Write, `df[mask]["col"] = value` updates a temporary copy and leaves `df` unchanged.

## groupby and aggregation

```python
summary = (
    orders.groupby("customer", observed=True)
    .agg(
        orders=("order_id", "count"),
        revenue=("amount", "sum"),
        avg_order=("amount", "mean"),
    )
    .sort_values("revenue", ascending=False)
)

orders["share_of_customer"] = orders["amount"] / orders.groupby("customer", observed=True)[
    "amount"
].transform("sum")
```

Named aggregation (`new_name=(column, func)`) gives flat, readable column names. Use `transform` when you need a result aligned to the original rows.

## merge and join

```python
customers = pd.DataFrame({"customer": ["acme", "globex"], "region": ["APAC", "EMEA"]})

enriched = orders.merge(
    customers,
    on="customer",
    how="left",
    validate="many_to_one",  # raises if customers has duplicate keys
    indicator=True,          # adds a _merge column showing match status
)

unmatched = enriched[enriched["_merge"] == "left_only"]
```

`validate` catches accidental row explosions from duplicate keys. `pd.concat([a, b], ignore_index=True)` stacks frames vertically.

## Time series

```python
ts = orders.set_index("created_at").sort_index()

daily = ts["amount"].resample("D").sum()
monthly = ts["amount"].resample("ME").sum()       # month end
rolling_7d = daily.rolling(7, min_periods=1).mean()

ts.index = ts.index.tz_localize("UTC").tz_convert("Asia/Hong_Kong")
```

Frequency aliases changed in the 2.x series: use `"ME"` for month end, `"h"` for hours and `"min"` for minutes. In pandas 3 the default datetime resolution follows the input (microseconds for Python `datetime` objects) instead of always nanoseconds, and time zones use the standard library `zoneinfo` module.

## Method chaining

pandas 3.0 added `pd.col()` for referring to columns inside `assign` without a lambda:

```python
result = (
    pd.read_parquet("orders.parquet")
    .assign(
        amount_hkd=pd.col("amount") * 7.8,
        is_large=pd.col("amount") > 1000,
    )
    .loc[lambda d: d["is_large"]]
    .groupby("customer", observed=True)["amount_hkd"]
    .sum()
    .reset_index()
)
```

Chains read top to bottom and avoid half-modified intermediate variables. pandas 3.1 also added `DataFrame.select()` for choosing columns inside a chain; see the 3.1.0 release notes for its signature.

## Performance tips

- Vectorise: use column arithmetic, `.str`, `.dt` and `np.where` instead of `apply` with a Python function or row loops.
- Load less: pass `usecols`, `dtype` and `columns` (Parquet) so unused data never enters memory.
- Use `category` dtype for low-cardinality text columns such as country or status.
- Install PyArrow so string columns are Arrow-backed; consider `dtype_backend="pyarrow"` in readers for nullable Arrow types throughout.
- Check memory with `df.memory_usage(deep=True)`.
- If a pipeline is still slow on a single machine, try Polars or DuckDB for that step and convert back with `to_pandas()`.

## Pitfalls

- **SettingWithCopyWarning is gone.** Older code relied on that warning to flag chained assignment. In pandas 3 the warning was removed because Copy-on-Write makes the behaviour predictable: every derived object behaves as a copy, and `df["a"][0] = 1` silently does nothing to `df`.
- **Text dtype checks.** Code that tests `df["col"].dtype == object` breaks because text is now `str`. Use `pd.api.types.is_string_dtype()`.
- **Inplace habits.** `inplace=True` rarely saves memory and is discouraged; reassign the result instead.
- **Index alignment.** Arithmetic between two Series aligns on index labels, so mismatched indexes produce `NaN`. Call `reset_index(drop=True)` when you mean positional alignment.
- **Removed APIs.** Everything deprecated in 2.x was removed in 3.0. Run your test suite with warnings as errors on pandas 2.3 before upgrading.

## pandas vs Polars

| Aspect | pandas 3.x | Polars |
| --- | --- | --- |
| Execution | Eager, mostly single-threaded | Eager or lazy, multi-threaded |
| Index | Row index with labels | No index |
| Memory model | NumPy and optional Arrow | Arrow native |
| Ecosystem | Widest (scikit-learn, statsmodels, plotting) | Growing; converts to pandas easily |
| Best for | Interactive analysis, medium data, library interop | Large files, heavy transforms, ETL pipelines |

## References

- [pandas documentation](https://pandas.pydata.org/docs/)
- [What's new in 3.0.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html)
- [What's new in 3.1.0](https://pandas.pydata.org/docs/whatsnew/v3.1.0.html)
- [Copy-on-Write user guide](https://pandas.pydata.org/docs/user_guide/copy_on_write.html)
- [pandas on PyPI](https://pypi.org/project/pandas/)
- [Python overview](./overview.md)
