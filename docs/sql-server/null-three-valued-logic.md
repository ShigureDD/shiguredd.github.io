---
sidebar_position: 9
description: "How NULL and three-valued logic work in SQL Server: TRUE, FALSE and UNKNOWN truth tables, IS NULL and IS DISTINCT FROM, why NOT IN returns no rows when the subquery has a NULL, ALL and CASE traps, aggregates and COUNT, ISNULL versus COALESCE, sorting, grouping and unique constraints."
author: ShigureDD
tags:
  - SQL Server
  - Database
  - T-SQL
keywords:
  - sql null
  - three-valued logic
  - sql unknown
  - not in null
  - not exists vs not in
  - is distinct from
  - ansi_nulls
  - count(*) vs count(column)
  - isnull vs coalesce
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# NULL and Three-Valued Logic in SQL Server

Most languages have two truth values. SQL has three: TRUE, FALSE and UNKNOWN. The third one appears whenever a NULL takes part in a comparison, and it is behind a whole class of bugs where a query runs without error and returns the wrong rows. The classic case is a `NOT IN` query that suddenly returns nothing.

This note collects the rules and the traps, with T-SQL examples. It is based on a Chinese summary of the topic (linked in References), with its mistakes corrected and each rule checked against Microsoft documentation.

Related notes:

- [SQL Server overview](./overview.md) for engine basics, indexing and isolation levels.
- [Performance tuning](./performance-tuning.md), because a rewrite from `NOT IN` to `NOT EXISTS` changes plans as well as results.

## NULL is a marker, UNKNOWN is a truth value

Keep the two words apart.

- **NULL** marks a missing value. Microsoft describes it as "the value is unknown", and it covers data that is unknown, not applicable or not entered yet. NULL is not zero and not an empty string.
- **UNKNOWN** is the result of a predicate. `Phone = '555-0100'` returns UNKNOWN when `Phone` is NULL, because nobody can say whether a missing value equals something.

Two NULLs are not equal to each other either. `NULL = NULL` is UNKNOWN, not TRUE.

T-SQL has no Boolean data type and no `UNKNOWN` literal. You cannot write `WHERE Phone = UNKNOWN`. UNKNOWN exists only as the outcome of a predicate.

## Truth tables

AND returns the "worst" result. FALSE beats UNKNOWN, and UNKNOWN beats TRUE.

| AND | TRUE | UNKNOWN | FALSE |
| --- | --- | --- | --- |
| **TRUE** | TRUE | UNKNOWN | FALSE |
| **UNKNOWN** | UNKNOWN | UNKNOWN | FALSE |
| **FALSE** | FALSE | FALSE | FALSE |

OR returns the "best" result. TRUE beats UNKNOWN, and UNKNOWN beats FALSE.

| OR | TRUE | UNKNOWN | FALSE |
| --- | --- | --- | --- |
| **TRUE** | TRUE | TRUE | TRUE |
| **UNKNOWN** | TRUE | UNKNOWN | UNKNOWN |
| **FALSE** | TRUE | UNKNOWN | FALSE |

NOT leaves UNKNOWN alone.

| x | NOT x |
| --- | --- |
| TRUE | FALSE |
| UNKNOWN | UNKNOWN |
| FALSE | TRUE |

:::note A common misstatement
Some summaries say "OR with an UNKNOWN side is always UNKNOWN". That is wrong. `TRUE OR UNKNOWN` is TRUE. Only `FALSE OR UNKNOWN` and `UNKNOWN OR UNKNOWN` stay UNKNOWN.
:::

## Filters keep TRUE, constraints reject FALSE

The clauses treat UNKNOWN differently, and this is where most surprises come from.

- `WHERE`, `HAVING`, `ON`, `IF` and `WHILE` act only on TRUE. A row whose predicate is UNKNOWN is dropped exactly like a FALSE row.
- `CHECK` constraints reject only FALSE. A row whose check is UNKNOWN is accepted.

```sql
CREATE TABLE sales.Discounts
(
    DiscountID int IDENTITY PRIMARY KEY,
    Rate       decimal(4, 2) NULL,
    CONSTRAINT CK_Discounts_Rate CHECK (Rate BETWEEN 0 AND 0.5)
);

INSERT INTO sales.Discounts (Rate) VALUES (NULL);  -- succeeds: the check is UNKNOWN
INSERT INTO sales.Discounts (Rate) VALUES (0.9);   -- fails: the check is FALSE
```

If a NULL must not pass, say so with `NOT NULL` on the column or `Rate IS NOT NULL AND ...` in the check.

## Comparing with NULL

### IS NULL and IS NOT NULL

Comparison operators return UNKNOWN when either side is NULL. Test for NULL with `IS NULL` or `IS NOT NULL`, which always return TRUE or FALSE.

```sql
-- Returns no rows, even if some customers have no phone number.
SELECT CustomerID FROM sales.Customers WHERE Phone = NULL;

-- Correct.
SELECT CustomerID FROM sales.Customers WHERE Phone IS NULL;
```

`SET ANSI_NULLS OFF` used to make `= NULL` behave like `IS NULL`. It is deprecated, and starting with SQL Server 2017 `ANSI_NULLS` is always ON. Indexed views, indexes on computed columns and distributed queries also require it to be ON. Do not rely on the old behavior.

### Negation does not catch NULL

`<>` and `NOT` both return UNKNOWN for a NULL input, so rows with NULL vanish from "everything except" queries.

```sql
-- Misses customers whose Status is NULL.
SELECT CustomerID FROM sales.Customers WHERE Status <> 'Closed';

-- Includes them.
SELECT CustomerID FROM sales.Customers WHERE Status <> 'Closed' OR Status IS NULL;
```

### IS [NOT] DISTINCT FROM

SQL Server 2022 added `IS DISTINCT FROM` and `IS NOT DISTINCT FROM`. They treat NULL as a comparable value and always return TRUE or FALSE. Two NULLs are "not distinct".

```sql
-- Rows where the shipping and billing country differ, counting NULL versus a value as a difference.
SELECT OrderID
FROM sales.Orders
WHERE ShipCountry IS DISTINCT FROM BillCountry;
```

On older versions, spell it out.

```sql
WHERE ShipCountry <> BillCountry
   OR (ShipCountry IS NULL AND BillCountry IS NOT NULL)
   OR (ShipCountry IS NOT NULL AND BillCountry IS NULL)
```

This matters most in change detection, for example comparing staging rows to target rows before an `UPDATE`.

## CASE and NULL

A simple `CASE` compares with `=`, so a `WHEN NULL` branch can never match.

```sql
-- Wrong: the NULL branch is dead code. NULL rows fall through to ELSE (or NULL).
SELECT CASE Priority
           WHEN 1    THEN 'High'
           WHEN NULL THEN 'Not set'
       END
FROM sales.Tickets;

-- Right: use a searched CASE.
SELECT CASE
           WHEN Priority = 1     THEN 'High'
           WHEN Priority IS NULL THEN 'Not set'
       END
FROM sales.Tickets;
```

When no branch is TRUE and there is no `ELSE`, `CASE` returns NULL. Add an explicit `ELSE` so the reader can see what happens to the rest.

## NOT IN versus NOT EXISTS

`IN` and `EXISTS` are interchangeable for positive tests. Their negations are not. If the subquery of a `NOT IN` returns even one NULL, the whole query returns no rows.

```sql
-- Customers with no orders. Returns nothing if any Orders.CustomerID is NULL.
SELECT c.CustomerID
FROM sales.Customers AS c
WHERE c.CustomerID NOT IN (SELECT o.CustomerID FROM sales.Orders AS o);
```

Expand the predicate to see why. `5 NOT IN (1, 2, NULL)` means `5 <> 1 AND 5 <> 2 AND 5 <> NULL`, which is `TRUE AND TRUE AND UNKNOWN`, which is UNKNOWN. The row is dropped. No value can make that predicate TRUE, so every row is dropped.

`EXISTS` only asks whether the subquery returns a row. It returns TRUE or FALSE, never UNKNOWN, so `NOT EXISTS` does what you meant.

```sql
SELECT c.CustomerID
FROM sales.Customers AS c
WHERE NOT EXISTS (SELECT 1 FROM sales.Orders AS o WHERE o.CustomerID = c.CustomerID);
```

If you keep `NOT IN`, filter the subquery with `WHERE o.CustomerID IS NOT NULL`. A `NOT NULL` constraint on the column is the real fix. It can also give the optimizer a simpler plan, though that is inferred and not measured here.

The same trap applies to a literal list. `WHERE Region NOT IN ('North', NULL)` never returns a row.

## ALL, ANY and NULL

`x > ALL (subquery)` is shorthand for `x > v1 AND x > v2 AND ...`. One NULL in the subquery turns the whole predicate into UNKNOWN at best, so the filter returns nothing.

```sql
-- 1. The subquery returns 22, 23 and NULL.
SELECT * FROM sales.Students WHERE Age < ALL (SELECT Age FROM sales.Teachers);

-- 2. Rewrite ALL as AND.
--    (Age < 22) AND (Age < 23) AND (Age < NULL)

-- 3. Age < NULL is UNKNOWN, so the best case is TRUE AND TRUE AND UNKNOWN = UNKNOWN.
--    No row passes.
```

`ANY` and `SOME` are the OR form. A NULL in the list does not block a match, because `TRUE OR UNKNOWN` is TRUE, but it can turn a "no match" into UNKNOWN.

An empty subquery behaves the other way round. `x > ALL (empty set)` is TRUE for every row, and `x > ANY (empty set)` is FALSE. This follows from the AND and OR definitions over zero items. It is inferred from the standard, not re-tested here.

The safe habit is the same as for `NOT IN`. Filter NULLs out of the subquery, or rewrite with `MAX`, `MIN` or `NOT EXISTS`.

## Aggregates and NULL

Every aggregate except `COUNT(*)` ignores NULL inputs.

| Expression | What it counts or computes |
| --- | --- |
| `COUNT(*)` | All rows, including rows where every column is NULL. |
| `COUNT(Phone)` | Rows where `Phone` is not NULL. |
| `COUNT(DISTINCT Phone)` | Distinct non-NULL values. |
| `SUM(Amount)`, `AVG(Amount)` | Non-NULL values only. |

`AVG` divides by the number of non-NULL values, not the number of rows. If a missing amount should count as zero, write `AVG(ISNULL(Amount, 0))` and say so in a comment.

On an empty input, `COUNT` returns 0 while `SUM`, `AVG`, `MIN` and `MAX` return NULL. This is standard SQL behavior. It is not stated on the Microsoft aggregate pages cited below. Wrap the result when the caller expects a number.

```sql
SELECT ISNULL(SUM(Amount), 0) AS Total
FROM sales.Payments
WHERE PaidOn >= '2026-12-01' AND PaidOn < '2027-01-01';
```

## ISNULL versus COALESCE

Both replace NULL. They differ in ways that matter.

| | `ISNULL(a, b)` | `COALESCE(a, b, ...)` |
| --- | --- | --- |
| Arguments | Exactly two | Two or more |
| Result type | Type of the first argument | Highest precedence type of all arguments |
| Evaluation | Once | Rewritten as `CASE`, so an argument can run more than once |
| Standard | T-SQL only | ISO SQL |

The type rule causes silent truncation.

```sql
DECLARE @code varchar(3) = NULL;
SELECT ISNULL(@code, 'UNKNOWN');    -- 'UNK': the result is varchar(3)
SELECT COALESCE(@code, 'UNKNOWN');  -- 'UNKNOWN'
```

The evaluation rule matters with subqueries. `COALESCE((SELECT ...), 0)` can run the subquery twice, and under READ COMMITTED the two runs can see different data.

## Strings, sorting, grouping and uniqueness

- **Concatenation.** `'abc' + NULL` is NULL. `CONCAT('abc', NULL)` is `'abc'`, because `CONCAT` converts NULL to an empty string. `CONCAT_NULL_YIELDS_NULL` is always ON from SQL Server 2017.
- **ORDER BY.** SQL Server treats NULL as the lowest value. NULLs come first in ascending order and last in descending order. There is no `NULLS FIRST` or `NULLS LAST` clause, so sort on `CASE WHEN col IS NULL THEN 1 ELSE 0 END` first if you need to move them.
- **GROUP BY and DISTINCT.** All NULLs fall into one group, even though `NULL = NULL` is not TRUE.
- **UNIQUE constraints.** SQL Server allows only one NULL per column in a `UNIQUE` constraint. Some other databases allow many. To allow many NULLs but keep non-NULL values unique, use a filtered unique index.

```sql
CREATE UNIQUE NONCLUSTERED INDEX UX_Customers_TaxID
ON sales.Customers (TaxID)
WHERE TaxID IS NOT NULL;
```

Filters cannot be put on a `UNIQUE` constraint itself, only on an index with the `UNIQUE` property.

## Design advice

The source article argues for avoiding NULL where possible, in two steps.

1. First ask whether the column can have a sensible default.
2. Allow NULL only when no default makes sense.

That is a reasonable rule, with one caution (my opinion, not from a source). A default must not lie. `0` for an unknown price or `1900-01-01` for an unknown birth date is worse than NULL, because every report now treats a guess as a fact. Use `NOT NULL` with a real default, such as `CreatedAt DEFAULT SYSUTCDATETIME()` or `IsActive DEFAULT 1`, and keep NULL for values that are genuinely missing.

## Checklist

- [ ] Never write `= NULL` or `<> NULL`. Use `IS [NOT] NULL` or `IS [NOT] DISTINCT FROM`.
- [ ] Prefer `NOT EXISTS` to `NOT IN` with a subquery, or filter NULLs out of the subquery.
- [ ] Check `ALL` subqueries for NULLs and for the empty case.
- [ ] Use searched `CASE` when a branch tests for NULL, and add an `ELSE`.
- [ ] Remember that `<>` and `NOT` drop NULL rows.
- [ ] Know which count you want, `COUNT(*)` or `COUNT(column)`, and whether `AVG` should skip NULLs.
- [ ] Wrap `SUM`, `MIN`, `MAX` and `AVG` results when the input can be empty.
- [ ] Watch the result type of `ISNULL`.
- [ ] Put `NOT NULL` on columns that are never missing.

## References

- [NULL and UNKNOWN (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/null-and-unknown-transact-sql)
- [IS [NOT] NULL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/is-null-transact-sql)
- [IS [NOT] DISTINCT FROM (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/is-distinct-from-transact-sql)
- [SET ANSI_NULLS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-ansi-nulls-transact-sql)
- [IN (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/in-transact-sql)
- [EXISTS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/exists-transact-sql)
- [ALL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/all-transact-sql)
- [SOME | ANY (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/some-any-transact-sql)
- [CASE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/case-transact-sql)
- [Aggregate functions (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/aggregate-functions-transact-sql)
- [COUNT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/count-transact-sql)
- [COALESCE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/coalesce-transact-sql)
- [ISNULL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/isnull-transact-sql)
- [CONCAT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/concat-transact-sql)
- [SET CONCAT_NULL_YIELDS_NULL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-concat-null-yields-null-transact-sql)
- [ORDER BY clause (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-order-by-clause-transact-sql)
- [GROUP BY (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-group-by-transact-sql)
- [Unique constraints and check constraints](https://learn.microsoft.com/en-us/sql/relational-databases/tables/unique-constraints-and-check-constraints)
- [Create filtered indexes](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-filtered-indexes)
- [SQL总复习三：true、false、unknown 和 null (AI大胜, cnblogs, community, Chinese)](https://www.cnblogs.com/idasheng/p/15425110.html)
