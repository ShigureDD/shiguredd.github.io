---
sidebar_position: 6
description: "How to run accounting reconciliation on SQL Server: bank statement to cash ledger matching, a T-SQL data model with DECIMAL amounts and ISO 4217 currencies, camt.053, MT940 and CSV imports, matching rules from strict to loose, exceptions and the bank reconciliation tie-out, ledger and temporal tables for audit, and scheduling."
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Finance
keywords:
  - financial reconciliation sql server
  - bank reconciliation t-sql
  - camt.053 sql server xml
  - mt940
  - decimal vs money vs float
  - ledger tables
  - temporal tables
  - matching rules
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Financial Reconciliation with SQL Server

Financial reconciliation proves that two sets of accounting records agree, and explains every item where they do not. The classic case is a bank reconciliation: the bank statement for an account against the cash account in the general ledger (GL). Unlike a technical copy check, a financial reconciliation expects some differences, such as cheques that the bank has not cleared yet, and its job is to classify them, age them and get them signed off.

This page builds a bank reconciliation for Contoso on SQL Server: the tables, the statement imports, the matching rules, the exception report, the tie-out of the balances and the controls around it. The same design works for the other reconciliation types in the next section. For checking that a replica or migration target holds the same data as its source, see [Data Reconciliation](/docs/sql-server/data-reconciliation).

:::note
The T-SQL on this page follows the Microsoft Learn syntax and has not been run against a production system. Test it in a lab first. The controls section describes general practice; it is not accounting, audit or legal advice. Your auditors and your accounting framework decide what is required.
:::

## What Financial Reconciliation Covers

| Reconciliation | Side A | Side B | Typical matching key |
| --- | --- | --- | --- |
| Bank | Bank statement (camt.053, MT940 or CSV) | Cash account in the GL | Payment reference, amount, date |
| Sub-ledger to GL | Accounts receivable or accounts payable sub-ledger | Control account in the GL | Account and period totals, then documents |
| Intercompany | Contoso HK receivable from Contoso SG | Contoso SG payable to Contoso HK | Intercompany invoice number and currency |
| Payment processor | Card processor settlement report | Orders and receipts | Order ID, settlement batch, fees |
| Balance sheet account | GL balance of the account | Supporting schedule, for example a prepayment list | Account and period |

Every type follows the same flow:

```mermaid
flowchart LR
  A["Import statement or source file"] --> B["Normalize: sign, currency, dates"]
  B --> C["Match: strict rules first, then looser rules"]
  C --> D["Classify open items as exceptions"]
  D --> E["Prepare: tie out the balances"]
  E --> F["Review and sign off"]
  F --> G["Post adjustments in the GL"]
  G -. "next run" .-> C
```

The rest of the page uses the bank case because it has the most moving parts: external file formats, timing differences and a formula that must balance to zero.

## Data Model

### Money, Currency and Dates

Store amounts as `DECIMAL(19,4)`:

- `decimal` is an exact numeric type. `DECIMAL(19,4)` gives 15 digits before the decimal point and 4 after, and uses 9 bytes (precision 10 to 19).
- `float` and `real` are approximate. Not every value in their range can be represented exactly, so sums drift and `Amount = Amount` comparisons fail. Never use them for money.
- `money` is exact to four decimal places, but Microsoft Learn warns that it can produce rounding errors through truncation in calculations and recommends `decimal` with at least four decimal places when values are used in calculations. `money` also stores no currency.
- Multiplication and division change the result precision and scale. The result is capped at precision 38, and SQL Server can reduce the scale to fit, down to 6 in some cases. When you convert currencies, store the rate in its own column and `ROUND` the result to the minor units of the target currency.

Store the currency next to every amount as the ISO 4217 three-letter code in `CHAR(3)`, and keep a reference table of codes. ISO 4217 also defines minor units per currency: HKD has 2, JPY has 0 and BHD has 3, according to the List One file published by SIX, the ISO 4217 maintenance agency. Four decimal places cover all of them.

Use one sign convention for both sides: positive means money into the bank account. A camt.053 entry with `CdtDbtInd` of `CRDT` is positive and `DBIT` is negative; in the GL, a debit to the cash account is positive. With signed amounts, `SUM` works and you need no separate debit and credit columns.

Bank statements carry two dates. The booking date is when the entry was posted to the account; the value date is when the funds count for interest and availability. Match on booking date, keep value date for interest checks and cash forecasting, and store both as `DATE`.

### Tables

Reference data and the raw sides of the reconciliation:

```sql
CREATE SCHEMA recon;
GO

CREATE TABLE recon.Currency
(
    CurrencyCode CHAR(3) NOT NULL CONSTRAINT PK_Currency PRIMARY KEY,  -- ISO 4217 alphabetic code
    NumericCode  CHAR(3) NOT NULL,
    MinorUnits   TINYINT NULL                                          -- NULL where ISO 4217 says N.A.
);

CREATE TABLE recon.ImportFile
(
    ImportFileId  INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ImportFile PRIMARY KEY,
    SourceFormat  VARCHAR(10)   NOT NULL,  -- 'CAMT053', 'MT940', 'CSV'
    FileName      NVARCHAR(260) NOT NULL,
    FileHash      BINARY(32)    NOT NULL,  -- SHA2_256 of the raw file
    ImportedAtUtc DATETIME2(0)  NOT NULL CONSTRAINT DF_ImportFile_ImportedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_ImportFile_FileHash UNIQUE (FileHash)
);

CREATE TABLE recon.StatementLine
(
    StatementLineId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StatementLine PRIMARY KEY,
    ImportFileId    INT           NOT NULL CONSTRAINT FK_StatementLine_ImportFile REFERENCES recon.ImportFile (ImportFileId),
    BankAccountId   VARCHAR(34)   NOT NULL,
    BankReference   VARCHAR(35)   NOT NULL,  -- AcctSvcrRef in camt.053
    EndToEndId      VARCHAR(35)   NULL,      -- reference Contoso sent with the payment
    BookingDate     DATE          NOT NULL,
    ValueDate       DATE          NULL,
    Amount          DECIMAL(19,4) NOT NULL,  -- positive = money into the account
    CurrencyCode    CHAR(3)       NOT NULL CONSTRAINT FK_StatementLine_Currency REFERENCES recon.Currency (CurrencyCode),
    Narrative       NVARCHAR(500) NULL,
    CONSTRAINT UQ_StatementLine_BankRef UNIQUE (BankAccountId, BankReference, BookingDate)
);

CREATE TABLE recon.StatementBalance
(
    ImportFileId  INT           NOT NULL CONSTRAINT FK_StatementBalance_ImportFile REFERENCES recon.ImportFile (ImportFileId),
    BankAccountId VARCHAR(34)   NOT NULL,
    BalanceType   VARCHAR(4)    NOT NULL,  -- OPBD, CLBD, CLAV and so on
    BalanceDate   DATE          NOT NULL,
    Amount        DECIMAL(19,4) NOT NULL,
    CurrencyCode  CHAR(3)       NOT NULL
);

CREATE TABLE recon.LedgerEntry
(
    LedgerEntryId    BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_LedgerEntry PRIMARY KEY,
    BankAccountId    VARCHAR(34)   NOT NULL,  -- bank account behind the GL cash account
    GlAccount        VARCHAR(20)   NOT NULL,
    JournalNumber    VARCHAR(20)   NOT NULL,
    PaymentReference VARCHAR(35)   NULL,
    PostingDate      DATE          NOT NULL,
    Amount           DECIMAL(19,4) NOT NULL,  -- debit to cash = positive
    CurrencyCode     CHAR(3)       NOT NULL CONSTRAINT FK_LedgerEntry_Currency REFERENCES recon.Currency (CurrencyCode),
    EntryType        VARCHAR(12)   NOT NULL,  -- 'RECEIPT', 'PAYMENT', 'CHEQUE', 'FEE', 'REVERSAL'
    ReversesEntryId  BIGINT        NULL CONSTRAINT FK_LedgerEntry_Reverses REFERENCES recon.LedgerEntry (LedgerEntryId)
);
GO
```

`recon.LedgerEntry` is a copy of the cash account lines, loaded from the ERP. The ERP stays the book of record; the copy only exists so that the matching runs in one database.

The run, the matches and the exceptions:

```sql
CREATE TABLE recon.ReconciliationRun
(
    RunId                INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ReconciliationRun PRIMARY KEY,
    BankAccountId        VARCHAR(34)   NOT NULL,
    PeriodStart          DATE          NOT NULL,
    PeriodEnd            DATE          NOT NULL,
    LedgerClosingBalance DECIMAL(19,4) NULL,
    Status               VARCHAR(10)   NOT NULL CONSTRAINT DF_Run_Status DEFAULT 'OPEN',
    PreparedBy           NVARCHAR(128) NULL,
    PreparedAtUtc        DATETIME2(0)  NULL,
    ReviewedBy           NVARCHAR(128) NULL,
    ReviewedAtUtc        DATETIME2(0)  NULL,
    ValidFrom            DATETIME2 GENERATED ALWAYS AS ROW START NOT NULL,
    ValidTo              DATETIME2 GENERATED ALWAYS AS ROW END NOT NULL,
    PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo),
    CONSTRAINT UQ_Run_Period UNIQUE (BankAccountId, PeriodEnd),
    CONSTRAINT CK_Run_Status CHECK (Status IN ('OPEN', 'PREPARED', 'APPROVED')),
    CONSTRAINT CK_Run_FourEyes CHECK (ReviewedBy IS NULL OR (PreparedBy IS NOT NULL AND ReviewedBy <> PreparedBy))
)
WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = recon.ReconciliationRunHistory));
GO

CREATE SEQUENCE recon.MatchIdSeq AS BIGINT START WITH 1 INCREMENT BY 1;
GO

CREATE TABLE recon.MatchGroup
(
    MatchId       BIGINT       NOT NULL CONSTRAINT PK_MatchGroup PRIMARY KEY,
    RunId         INT          NOT NULL CONSTRAINT FK_MatchGroup_Run REFERENCES recon.ReconciliationRun (RunId),
    BankAccountId VARCHAR(34)  NOT NULL,
    RuleCode      VARCHAR(20)  NOT NULL,  -- 'EXACT', 'TOLERANCE', 'AGGREGATE', 'MANUAL'
    MatchedBy     NVARCHAR(128) NOT NULL,
    MatchedAtUtc  DATETIME2(0) NOT NULL CONSTRAINT DF_MatchGroup_MatchedAt DEFAULT SYSUTCDATETIME()
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.MatchStatementLine
(
    MatchId         BIGINT NOT NULL CONSTRAINT FK_MSL_Match REFERENCES recon.MatchGroup (MatchId),
    StatementLineId BIGINT NOT NULL CONSTRAINT FK_MSL_Line REFERENCES recon.StatementLine (StatementLineId),
    CONSTRAINT PK_MatchStatementLine PRIMARY KEY (MatchId, StatementLineId)
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.MatchLedgerEntry
(
    MatchId       BIGINT NOT NULL CONSTRAINT FK_MLE_Match REFERENCES recon.MatchGroup (MatchId),
    LedgerEntryId BIGINT NOT NULL CONSTRAINT FK_MLE_Entry REFERENCES recon.LedgerEntry (LedgerEntryId),
    CONSTRAINT PK_MatchLedgerEntry PRIMARY KEY (MatchId, LedgerEntryId)
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.MatchReversal
(
    MatchId       BIGINT        NOT NULL CONSTRAINT PK_MatchReversal PRIMARY KEY
                                CONSTRAINT FK_MatchReversal_Match REFERENCES recon.MatchGroup (MatchId),
    ReversedBy    NVARCHAR(128) NOT NULL,
    ReversedAtUtc DATETIME2(0)  NOT NULL CONSTRAINT DF_MatchReversal_At DEFAULT SYSUTCDATETIME(),
    Reason        NVARCHAR(400) NOT NULL
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.ReconException
(
    ExceptionId     BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ReconException PRIMARY KEY,
    RunId           INT           NOT NULL CONSTRAINT FK_ReconException_Run REFERENCES recon.ReconciliationRun (RunId),
    Side            CHAR(1)       NOT NULL CONSTRAINT CK_ReconException_Side CHECK (Side IN ('B', 'L', 'M')),  -- bank only, ledger only, match difference
    StatementLineId BIGINT        NULL,
    LedgerEntryId   BIGINT        NULL,
    MatchId         BIGINT        NULL,
    Category        VARCHAR(30)   NOT NULL,
    Amount          DECIMAL(19,4) NOT NULL,
    ItemDate        DATE          NOT NULL,
    Comment         NVARCHAR(400) NULL
);
GO
```

Design choices:

- A match is a group, not a pair. `recon.MatchStatementLine` and `recon.MatchLedgerEntry` link any number of lines on each side to one `MatchId`, which covers one-to-one, one-to-many and many-to-one in the same tables.
- Matches are never updated or deleted. A wrong match gets a row in `recon.MatchReversal`, and its lines become open again. Because matches can be reversed, "each line is matched at most once" cannot be a unique constraint; the matching procedures enforce it, and the views below define what is open.
- `RuleCode` records which rule made each match, so you can measure how much each rule contributes and review the loose ones more closely.
- `recon.ReconException` is a snapshot of the open items when the run is prepared. The tie-out query reads only this table and the run, so the result does not change when later runs match more lines.

The views that every rule reads:

```sql
CREATE OR ALTER VIEW recon.ActiveMatch
AS
SELECT mg.MatchId, mg.BankAccountId, mg.RuleCode
FROM recon.MatchGroup AS mg
WHERE NOT EXISTS (SELECT 1 FROM recon.MatchReversal AS mr WHERE mr.MatchId = mg.MatchId);
GO

CREATE OR ALTER VIEW recon.OpenStatementLine
AS
SELECT sl.StatementLineId, sl.BankAccountId, sl.BankReference, sl.EndToEndId,
       sl.BookingDate, sl.ValueDate, sl.Amount, sl.CurrencyCode, sl.Narrative
FROM recon.StatementLine AS sl
WHERE NOT EXISTS
(
    SELECT 1
    FROM recon.MatchStatementLine AS msl
    JOIN recon.ActiveMatch AS am ON am.MatchId = msl.MatchId
    WHERE msl.StatementLineId = sl.StatementLineId
);
GO

CREATE OR ALTER VIEW recon.OpenLedgerEntry
AS
SELECT le.LedgerEntryId, le.BankAccountId, le.JournalNumber, le.PaymentReference,
       le.PostingDate, le.Amount, le.CurrencyCode, le.EntryType
FROM recon.LedgerEntry AS le
WHERE NOT EXISTS
(
    SELECT 1
    FROM recon.MatchLedgerEntry AS mle
    JOIN recon.ActiveMatch AS am ON am.MatchId = mle.MatchId
    WHERE mle.LedgerEntryId = le.LedgerEntryId
);
GO
```

Load the currency table once from the ISO 4217 List One XML file, and again when SIX publishes an amendment:

```sql
DECLARE @x XML =
(
    SELECT CAST(f.BulkColumn AS XML)
    FROM OPENROWSET(BULK N'D:\recon\iso4217\list-one.xml', SINGLE_BLOB) AS f
);

SELECT DISTINCT
    e.n.value('(Ccy/text())[1]', 'char(3)') AS CurrencyCode,
    e.n.value('(CcyNbr/text())[1]', 'char(3)') AS NumericCode,
    TRY_CAST(e.n.value('(CcyMnrUnts/text())[1]', 'varchar(4)') AS TINYINT) AS MinorUnits
INTO #iso4217
FROM @x.nodes('/ISO_4217/CcyTbl/CcyNtry') AS e(n)
WHERE e.n.exist('Ccy') = 1;

INSERT INTO recon.Currency (CurrencyCode, NumericCode, MinorUnits)
SELECT i.CurrencyCode, i.NumericCode, i.MinorUnits
FROM #iso4217 AS i
WHERE NOT EXISTS (SELECT 1 FROM recon.Currency AS c WHERE c.CurrencyCode = i.CurrencyCode);
```

The file lists one entry per country, so the same currency appears many times and some entries have no currency at all; `DISTINCT` and the `exist()` filter handle both. `TRY_CAST` turns `N.A.` into `NULL`.

## Importing Bank Statements

### camt.053 XML

ISO 20022 camt.053 (Bank To Customer Statement) is the XML end-of-day statement. Its relatives are camt.052 for intraday reports and camt.054 for debit and credit notifications. The parts you need:

- `Document/BkToCstmrStmt/Stmt`: one statement per account, with `Acct` (the account) and several `Bal` elements.
- `Bal`: a balance with `Tp/CdOrPrtry/Cd` such as `OPBD` (opening booked) or `CLBD` (closing booked), plus `Amt` with a `Ccy` attribute, `CdtDbtInd` and `Dt`.
- `Ntry`: one booked entry, with `Amt`, `CdtDbtInd` (`CRDT` or `DBIT`), `Sts`, `BookgDt`, `ValDt`, `AcctSvcrRef` (the bank reference) and `NtryDtls/TxDtls/Refs` with references such as `EndToEndId`.

Shred the file with `nodes()` and `value()`. The default namespace contains the message version, and banks use different versions and different account identifiers, so check both against your bank's implementation guide:

```sql
CREATE OR ALTER PROCEDURE recon.usp_LoadCamt053
    @FileName NVARCHAR(260),
    @Content  VARBINARY(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @hash BINARY(32) = HASHBYTES('SHA2_256', @Content);
    DECLARE @doc XML = CAST(@Content AS XML);
    DECLARE @fileId INT;

    IF EXISTS (SELECT 1 FROM recon.ImportFile WHERE FileHash = @hash)
    BEGIN
        PRINT N'Already loaded, skipped: ' + @FileName;
        RETURN 0;
    END;

    BEGIN TRANSACTION;

    INSERT INTO recon.ImportFile (SourceFormat, FileName, FileHash)
    VALUES ('CAMT053', @FileName, @hash);
    SET @fileId = SCOPE_IDENTITY();

    -- Namespace version and account path vary by bank: check the bank's guide.
    WITH XMLNAMESPACES (DEFAULT 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08'),
    entries AS
    (
        SELECT
            s.n.value('(Acct/Id/IBAN/text())[1]', 'varchar(34)') AS BankAccountId,
            e.n.value('(AcctSvcrRef/text())[1]', 'varchar(35)') AS BankReference,
            e.n.value('(NtryDtls/TxDtls/Refs/EndToEndId/text())[1]', 'varchar(35)') AS EndToEndId,
            e.n.value('(BookgDt/Dt/text())[1]', 'date') AS BookingDate,
            e.n.value('(ValDt/Dt/text())[1]', 'date') AS ValueDate,
            e.n.value('(Amt/text())[1]', 'decimal(19,4)')
                * CASE e.n.value('(CdtDbtInd/text())[1]', 'char(4)') WHEN 'DBIT' THEN -1 ELSE 1 END AS Amount,
            e.n.value('(Amt/@Ccy)[1]', 'char(3)') AS CurrencyCode,
            e.n.value('(AddtlNtryInf/text())[1]', 'nvarchar(500)') AS Narrative
        FROM @doc.nodes('/Document/BkToCstmrStmt/Stmt') AS s(n)
        CROSS APPLY s.n.nodes('Ntry') AS e(n)
    )
    INSERT INTO recon.StatementLine
        (ImportFileId, BankAccountId, BankReference, EndToEndId, BookingDate, ValueDate, Amount, CurrencyCode, Narrative)
    SELECT @fileId, x.BankAccountId, x.BankReference, x.EndToEndId, x.BookingDate, x.ValueDate, x.Amount, x.CurrencyCode, x.Narrative
    FROM entries AS x
    WHERE NOT EXISTS
    (
        SELECT 1
        FROM recon.StatementLine AS sl
        WHERE sl.BankAccountId = x.BankAccountId
          AND sl.BankReference = x.BankReference
          AND sl.BookingDate = x.BookingDate
    );

    WITH XMLNAMESPACES (DEFAULT 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08')
    INSERT INTO recon.StatementBalance (ImportFileId, BankAccountId, BalanceType, BalanceDate, Amount, CurrencyCode)
    SELECT
        @fileId,
        s.n.value('(Acct/Id/IBAN/text())[1]', 'varchar(34)'),
        b.n.value('(Tp/CdOrPrtry/Cd/text())[1]', 'varchar(4)'),
        b.n.value('(Dt/Dt/text())[1]', 'date'),
        b.n.value('(Amt/text())[1]', 'decimal(19,4)')
            * CASE b.n.value('(CdtDbtInd/text())[1]', 'char(4)') WHEN 'DBIT' THEN -1 ELSE 1 END,
        b.n.value('(Amt/@Ccy)[1]', 'char(3)')
    FROM @doc.nodes('/Document/BkToCstmrStmt/Stmt') AS s(n)
    CROSS APPLY s.n.nodes('Bal') AS b(n);

    COMMIT TRANSACTION;
END;
GO
```

Gotchas:

- The procedure takes the file content as `VARBINARY(MAX)` instead of a path. The file name in `OPENROWSET(BULK ...)` must be a literal, so a path parameter would need dynamic SQL. Let the integration layer, a job step or SSIS read the file and pass the bytes.
- For ad hoc tests, read the file with `OPENROWSET(BULK N'...', SINGLE_BLOB)`. Microsoft Learn says to import XML only with `SINGLE_BLOB`, because only it supports all Windows encoding conversions.
- Load only booked entries if your bank also sends pending ones. Entry status is in `Sts`; its exact shape and codes depend on the message version.
- If a bank does not send `AcctSvcrRef`, build the line key from the statement ID and the entry position instead, because the unique key needs a value.

`OPENXML` with `sp_xml_preparedocument` also works, but the `nodes()` method needs no document handle to release and fits set-based code better.

### MT940

SWIFT MT940 is the older, line-based customer statement. Each field starts with a tag:

| Tag | Content |
| --- | --- |
| `:20:` | Transaction reference |
| `:25:` | Account identification |
| `:28C:` | Statement and sequence number |
| `:60F:` or `:60M:` | Opening balance: D or C mark, date YYMMDD, ISO currency, amount |
| `:61:` | Statement line: value date, optional entry date, D or C mark, amount, transaction type, customer reference, then `//` and the bank reference |
| `:86:` | Free-format information to the account owner, up to 6 lines of 65 characters |
| `:62F:` or `:62M:` | Closing booked balance |
| `:64:` | Closing available balance |

Parse MT940 outside SQL Server, in the integration layer or a small script, and write the same columns as the camt.053 loader into `recon.StatementLine`. String parsing in T-SQL is fragile here: fields wrap across lines, the amount and the references share one `:61:` field, and the content of `:86:` is bank-specific. If your bank offers camt.053, prefer it; the structure is explicit and the references are in named elements.

### CSV Files

Payment processors and some banks only offer CSV. Load the file into an all-text staging table first, then convert with `TRY_CONVERT` so that bad rows are reported instead of failing the whole load:

```sql
CREATE TABLE recon.CsvStatementStaging
(
    AccountNumber VARCHAR(34)   NULL,
    BookingDate   VARCHAR(10)   NULL,
    ValueDate     VARCHAR(10)   NULL,
    Amount        VARCHAR(30)   NULL,
    Currency      VARCHAR(3)    NULL,
    BankReference VARCHAR(35)   NULL,
    Narrative     NVARCHAR(500) NULL
);
GO

TRUNCATE TABLE recon.CsvStatementStaging;

BULK INSERT recon.CsvStatementStaging
FROM 'D:\recon\inbox\contoso-usd-20261224.csv'
WITH
(
    FORMAT = 'CSV',
    FIELDQUOTE = '"',
    FIELDTERMINATOR = ',',
    FIRSTROW = 2,
    CODEPAGE = '65001',
    ROWTERMINATOR = '0x0a',
    TABLOCK
);

-- Rows that do not convert: fix the file or the mapping, then reload.
SELECT *
FROM recon.CsvStatementStaging AS s
WHERE TRY_CONVERT(date, s.BookingDate, 23) IS NULL
   OR TRY_CONVERT(decimal(19,4), s.Amount) IS NULL
   OR s.Currency IS NULL
   OR s.BankReference IS NULL
   OR NOT EXISTS (SELECT 1 FROM recon.Currency AS c WHERE c.CurrencyCode = s.Currency);
```

`FORMAT = 'CSV'` follows RFC 4180 and handles quoted fields; `FIELDQUOTE` needs SQL Server 2017 or later. Style 23 in `TRY_CONVERT` is `yyyy-mm-dd`. `FIRSTROW = 2` skips the header row; SQL Server does not validate skipped rows, so check the header separately if the bank might change the layout. The path in `BULK INSERT` is resolved on the database server, not on your workstation. On Azure SQL Database, load from Azure Blob Storage with an external data source instead of a local path.

### Idempotent Loads

Banks resend files, people drop the same file twice, and jobs retry. Two keys make a reload harmless:

1. File level: `HASHBYTES('SHA2_256', ...)` of the raw bytes, with a unique constraint on `recon.ImportFile.FileHash`. The procedure skips a known file, and the constraint stops two concurrent loads of the same file. `HASHBYTES` accepts input larger than 8,000 bytes from SQL Server 2016 onwards.
2. Line level: the unique key on `(BankAccountId, BankReference, BookingDate)` plus `NOT EXISTS` in the insert. This catches the same entry in two different files, for example an intraday file followed by the end-of-day statement, where the file hashes differ.

`SET XACT_ABORT ON` and one transaction per file make the load all or nothing: either the file row and all its lines are stored, or none are.

## Matching Rules

Run the rules from strict to loose. Each rule only sees lines that are still open, so a strict rule claims the certain matches before a loose rule can pair the same lines wrongly. Each rule fills a temporary table `#pairs` and calls one shared procedure that writes the match groups.

| Order | Rule | Condition | Typical share |
| --- | --- | --- | --- |
| 1 | `EXACT` | Same account, currency, amount, reference and date; exactly one candidate on each side | Most electronic payments |
| 2 | `TOLERANCE` | Same reference; amount within a small tolerance; dates within a few days | Late postings, rounding |
| 3 | `AGGREGATE` | Several lines on one side with the same reference sum to one line on the other | Batch payments, card settlements |
| 4 | `MANUAL` | A person picks the lines | Everything left |

The typical share column is general experience, not a measured figure; measure your own with `RuleCode`.

### The Shared Commit Procedure

```sql
CREATE OR ALTER PROCEDURE recon.usp_CommitMatches
    @RunId    INT,
    @RuleCode VARCHAR(20)
AS
BEGIN
    -- Expects #pairs (GroupKey, StatementLineId, LedgerEntryId) created by the caller.
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF NOT EXISTS (SELECT 1 FROM recon.ReconciliationRun WHERE RunId = @RunId AND Status = 'OPEN')
        THROW 50030, 'Matches can only be added to an OPEN run.', 1;

    DROP TABLE IF EXISTS #keys;
    DROP TABLE IF EXISTS #groups;

    SELECT DISTINCT GroupKey INTO #keys FROM #pairs;

    -- NEXT VALUE FOR is not allowed in a statement that uses DISTINCT, hence two steps.
    SELECT GroupKey, NEXT VALUE FOR recon.MatchIdSeq AS MatchId
    INTO #groups
    FROM #keys;

    BEGIN TRANSACTION;

    INSERT INTO recon.MatchGroup (MatchId, RunId, BankAccountId, RuleCode, MatchedBy)
    SELECT g.MatchId, r.RunId, r.BankAccountId, @RuleCode, SUSER_SNAME()
    FROM #groups AS g
    CROSS JOIN recon.ReconciliationRun AS r
    WHERE r.RunId = @RunId;

    INSERT INTO recon.MatchStatementLine (MatchId, StatementLineId)
    SELECT DISTINCT g.MatchId, p.StatementLineId
    FROM #pairs AS p
    JOIN #groups AS g ON g.GroupKey = p.GroupKey;

    INSERT INTO recon.MatchLedgerEntry (MatchId, LedgerEntryId)
    SELECT DISTINCT g.MatchId, p.LedgerEntryId
    FROM #pairs AS p
    JOIN #groups AS g ON g.GroupKey = p.GroupKey;

    COMMIT TRANSACTION;
END;
GO
```

A temporary table created by the caller is visible inside a procedure that it calls, which is why `#pairs` does not need to be a parameter. `GroupKey` is a string such as `S123` (all lines that match statement line 123) so that one rule can produce groups of any shape.

### Rule 1: Exact Match

```sql
DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31';

DROP TABLE IF EXISTS #pairs;
CREATE TABLE #pairs (GroupKey VARCHAR(30) NOT NULL, StatementLineId BIGINT NOT NULL, LedgerEntryId BIGINT NOT NULL);

WITH candidates AS
(
    SELECT
        s.StatementLineId,
        l.LedgerEntryId,
        COUNT(*) OVER (PARTITION BY s.StatementLineId) AS LedgerCandidates,
        COUNT(*) OVER (PARTITION BY l.LedgerEntryId)   AS StatementCandidates
    FROM recon.OpenStatementLine AS s
    JOIN recon.OpenLedgerEntry   AS l
      ON  l.BankAccountId    = s.BankAccountId
      AND l.CurrencyCode     = s.CurrencyCode
      AND l.Amount           = s.Amount
      AND l.PaymentReference = s.EndToEndId
      AND l.PostingDate      = s.BookingDate
    WHERE s.BankAccountId = @BankAccountId
      AND s.BookingDate <= @PeriodEnd
)
INSERT INTO #pairs (GroupKey, StatementLineId, LedgerEntryId)
SELECT CONCAT('S', StatementLineId), StatementLineId, LedgerEntryId
FROM candidates
WHERE LedgerCandidates = 1
  AND StatementCandidates = 1;

EXEC recon.usp_CommitMatches @RunId = @RunId, @RuleCode = 'EXACT';
```

The two `COUNT(*) OVER` window functions count the candidates of each line. A pair is accepted only when it is the only candidate on both sides. Two identical payments on the same day with the same reference are ambiguous, so this rule skips them; rule 2 then pairs them deterministically by ID unless you exclude ties there too.

There is no lower date bound on purpose: lines from earlier periods that are still open, such as a cheque written in November and cleared in December, must stay matchable.

### Rule 2: Tolerance Window

```sql
DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31',
        @DayTolerance INT = 3,
        @AmountTolerance DECIMAL(19,4) = 0.0100;

DROP TABLE IF EXISTS #pairs;
CREATE TABLE #pairs (GroupKey VARCHAR(30) NOT NULL, StatementLineId BIGINT NOT NULL, LedgerEntryId BIGINT NOT NULL);

WITH candidates AS
(
    SELECT
        s.StatementLineId,
        l.LedgerEntryId,
        ROW_NUMBER() OVER (PARTITION BY s.StatementLineId
                           ORDER BY ABS(s.Amount - l.Amount),
                                    ABS(DATEDIFF(day, l.PostingDate, s.BookingDate)),
                                    l.LedgerEntryId) AS RankForStatement,
        ROW_NUMBER() OVER (PARTITION BY l.LedgerEntryId
                           ORDER BY ABS(s.Amount - l.Amount),
                                    ABS(DATEDIFF(day, l.PostingDate, s.BookingDate)),
                                    s.StatementLineId) AS RankForLedger
    FROM recon.OpenStatementLine AS s
    JOIN recon.OpenLedgerEntry   AS l
      ON  l.BankAccountId    = s.BankAccountId
      AND l.CurrencyCode     = s.CurrencyCode
      AND l.PaymentReference = s.EndToEndId
      AND ABS(s.Amount - l.Amount) <= @AmountTolerance
      AND ABS(DATEDIFF(day, l.PostingDate, s.BookingDate)) <= @DayTolerance
    WHERE s.BankAccountId = @BankAccountId
      AND s.BookingDate <= @PeriodEnd
      AND l.PostingDate <= @PeriodEnd
)
INSERT INTO #pairs (GroupKey, StatementLineId, LedgerEntryId)
SELECT CONCAT('S', StatementLineId), StatementLineId, LedgerEntryId
FROM candidates
WHERE RankForStatement = 1
  AND RankForLedger = 1;

EXEC recon.usp_CommitMatches @RunId = @RunId, @RuleCode = 'TOLERANCE';
```

`ROW_NUMBER` ranks the candidates from both sides, and a pair is accepted only when each line is the other's best candidate. That stops one ledger entry from being matched to two statement lines in the same pass. The ID in the `ORDER BY` only makes ties deterministic; if ties are common in your data, treat them as ambiguous and skip them, as in rule 1.

Keep the amount tolerance small. A tolerance match leaves a difference inside the group, which the exception step reports. Bigger differences, such as a fee deducted from a receipt, are better left open and handled by a person, who posts the fee and then matches all three lines.

A looser rule 2b can drop the reference and keep an exact amount with a one-day window. Each step you loosen adds false matches, so review a sample of every loose rule before you trust it.

### Rule 3: One-to-Many and Many-to-One

A card processor pays one settlement for many orders, and a payment run sends one bank debit for many supplier invoices. Aggregate the many side by reference and compare the sum:

```sql
DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31';

DROP TABLE IF EXISTS #pairs;
CREATE TABLE #pairs (GroupKey VARCHAR(30) NOT NULL, StatementLineId BIGINT NOT NULL, LedgerEntryId BIGINT NOT NULL);

WITH ledger_totals AS
(
    SELECT l.CurrencyCode, l.PaymentReference, SUM(l.Amount) AS TotalAmount
    FROM recon.OpenLedgerEntry AS l
    WHERE l.BankAccountId = @BankAccountId
      AND l.PostingDate <= @PeriodEnd
      AND l.PaymentReference IS NOT NULL
    GROUP BY l.CurrencyCode, l.PaymentReference
    HAVING COUNT(*) > 1
),
one_statement AS
(
    SELECT
        s.StatementLineId,
        t.CurrencyCode,
        t.PaymentReference,
        COUNT(*) OVER (PARTITION BY t.CurrencyCode, t.PaymentReference) AS StatementCandidates
    FROM recon.OpenStatementLine AS s
    JOIN ledger_totals AS t
      ON  t.CurrencyCode     = s.CurrencyCode
      AND t.PaymentReference = s.EndToEndId
      AND t.TotalAmount      = s.Amount
    WHERE s.BankAccountId = @BankAccountId
      AND s.BookingDate <= @PeriodEnd
)
INSERT INTO #pairs (GroupKey, StatementLineId, LedgerEntryId)
SELECT CONCAT('S', o.StatementLineId), o.StatementLineId, l.LedgerEntryId
FROM one_statement AS o
JOIN recon.OpenLedgerEntry AS l
  ON  l.BankAccountId    = @BankAccountId
  AND l.CurrencyCode     = o.CurrencyCode
  AND l.PaymentReference = o.PaymentReference
  AND l.PostingDate     <= @PeriodEnd
WHERE o.StatementCandidates = 1;

EXEC recon.usp_CommitMatches @RunId = @RunId, @RuleCode = 'AGGREGATE';
```

The reverse case, many statement lines against one ledger entry, is the same query with the sides swapped and a `GroupKey` such as `L456`. Card settlements are usually net of fees. Load the processor's settlement report as a third source, or post the fees in the GL first, so that the sums can meet.

### Running the Rules in Order

```sql
CREATE OR ALTER PROCEDURE recon.usp_RunMatching
    @RunId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @lock INT;
    EXEC @lock = sp_getapplock
        @Resource = N'recon-matching',
        @LockMode = 'Exclusive',
        @LockOwner = 'Session',
        @LockTimeout = 0;

    IF @lock < 0
        THROW 50001, 'Another matching run is in progress.', 1;

    BEGIN TRY
        EXEC recon.usp_MatchExact     @RunId = @RunId;
        EXEC recon.usp_MatchTolerance @RunId = @RunId, @DayTolerance = 3, @AmountTolerance = 0.01;
        EXEC recon.usp_MatchAggregate @RunId = @RunId;

        EXEC sp_releaseapplock @Resource = N'recon-matching', @LockOwner = 'Session';
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0
            ROLLBACK TRANSACTION;
        EXEC sp_releaseapplock @Resource = N'recon-matching', @LockOwner = 'Session';
        THROW;
    END CATCH;
END;
GO
```

`usp_MatchExact`, `usp_MatchTolerance` and `usp_MatchAggregate` wrap the three queries above. `sp_getapplock` returns a negative value when the lock is not granted, so a second run, or a person matching by hand through a procedure that takes the same lock, cannot claim the same lines at the same time. A session-owned lock is held until it is released or the session logs out, not until the transaction ends, which is why the `CATCH` block releases it.

## Exceptions and Timing Differences

After matching, every open line is an exception. Most are timing differences that clear in the next period:

| Category | Side | Example | Action |
| --- | --- | --- | --- |
| Outstanding payment or cheque | Ledger only, negative | Cheque issued on 30 December, not yet presented | Wait; investigate when old |
| Deposit in transit | Ledger only, positive | Receipt recorded on 31 December, credited by the bank on 2 January | Wait; investigate if it does not arrive |
| Bank fee or charge | Bank only, negative | Monthly account fee | Post in the GL |
| Returned cheque (NSF) | Bank only, negative | Customer cheque returned unpaid | Reverse the receipt in the GL |
| Interest or unknown receipt | Bank only, positive | Interest credited by the bank | Post in the GL or identify the payer |
| FX difference | Match difference | Payment converted at the bank's rate, recorded at the booking rate | Post the exchange difference |
| Error | Either side | Wrong amount keyed in the ERP | Correct with a reversal and a new entry |

How exchange differences are recognized is set by your accounting framework, for example IAS 21 under IFRS; this page only shows how to find them.

Take the snapshot when the preparer finishes the run. The difference of a match group is the sum of its statement lines minus the sum of its ledger entries:

```sql
CREATE OR ALTER VIEW recon.ActiveMatchDifference
AS
SELECT am.MatchId, am.BankAccountId,
       ISNULL(s.StatementAmount, 0) - ISNULL(l.LedgerAmount, 0) AS Difference,
       ISNULL(s.LastBookingDate, l.LastPostingDate) AS LastBookingDate,
       ISNULL(l.LastPostingDate, s.LastBookingDate) AS LastPostingDate
FROM recon.ActiveMatch AS am
CROSS APPLY
(
    SELECT SUM(sl.Amount) AS StatementAmount, MAX(sl.BookingDate) AS LastBookingDate
    FROM recon.MatchStatementLine AS msl
    JOIN recon.StatementLine AS sl ON sl.StatementLineId = msl.StatementLineId
    WHERE msl.MatchId = am.MatchId
) AS s
CROSS APPLY
(
    SELECT SUM(le.Amount) AS LedgerAmount, MAX(le.PostingDate) AS LastPostingDate
    FROM recon.MatchLedgerEntry AS mle
    JOIN recon.LedgerEntry AS le ON le.LedgerEntryId = mle.LedgerEntryId
    WHERE mle.MatchId = am.MatchId
) AS l;
GO

DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31';

INSERT INTO recon.ReconException (RunId, Side, LedgerEntryId, Category, Amount, ItemDate)
SELECT @RunId, 'L', le.LedgerEntryId,
       CASE WHEN le.Amount < 0 THEN 'OUTSTANDING_PAYMENT' ELSE 'DEPOSIT_IN_TRANSIT' END,
       le.Amount, le.PostingDate
FROM recon.LedgerEntry AS le
WHERE le.BankAccountId = @BankAccountId
  AND le.PostingDate <= @PeriodEnd
  AND NOT EXISTS
  (
      SELECT 1
      FROM recon.MatchLedgerEntry AS mle
      JOIN recon.ActiveMatchDifference AS d ON d.MatchId = mle.MatchId
      WHERE mle.LedgerEntryId = le.LedgerEntryId
        AND d.LastBookingDate <= @PeriodEnd
        AND d.LastPostingDate <= @PeriodEnd
  );

INSERT INTO recon.ReconException (RunId, Side, StatementLineId, Category, Amount, ItemDate)
SELECT @RunId, 'B', sl.StatementLineId,
       CASE WHEN sl.Amount < 0 THEN 'UNRECORDED_BANK_DEBIT' ELSE 'UNRECORDED_BANK_CREDIT' END,
       sl.Amount, sl.BookingDate
FROM recon.StatementLine AS sl
WHERE sl.BankAccountId = @BankAccountId
  AND sl.BookingDate <= @PeriodEnd
  AND NOT EXISTS
  (
      SELECT 1
      FROM recon.MatchStatementLine AS msl
      JOIN recon.ActiveMatchDifference AS d ON d.MatchId = msl.MatchId
      WHERE msl.StatementLineId = sl.StatementLineId
        AND d.LastBookingDate <= @PeriodEnd
        AND d.LastPostingDate <= @PeriodEnd
  );

INSERT INTO recon.ReconException (RunId, Side, MatchId, Category, Amount, ItemDate)
SELECT @RunId, 'M', d.MatchId, 'MATCH_DIFFERENCE', d.Difference, d.LastBookingDate
FROM recon.ActiveMatchDifference AS d
WHERE d.BankAccountId = @BankAccountId
  AND d.Difference <> 0
  AND d.LastBookingDate <= @PeriodEnd
  AND d.LastPostingDate <= @PeriodEnd;
```

A line counts as open at period end unless its match group contains only lines dated on or before the period end, so matches made later against next-period lines do not hide this period's timing differences.

The categories here are coarse on purpose. Refine them with the bank transaction code (`BkTxCd` in camt.053) rather than by searching the narrative for words like "FEE", and let the preparer reclassify while the run is open. When a difference is booked in the GL, add the adjusting ledger entry to the same match group; the computed difference then becomes zero and the item drops out of the next snapshot.

### Aging Report

Old exceptions are where problems hide. An outstanding cheque from six months ago may be lost or stale, and an unidentified receipt may belong to a customer who is being chased for payment.

```sql
DECLARE @RunId INT = 42;

SELECT
    e.Category,
    COUNT(*) AS Items,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) <= 30 THEN e.Amount ELSE 0 END) AS Days0To30,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) BETWEEN 31 AND 60 THEN e.Amount ELSE 0 END) AS Days31To60,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) BETWEEN 61 AND 90 THEN e.Amount ELSE 0 END) AS Days61To90,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) > 90 THEN e.Amount ELSE 0 END) AS Over90
FROM recon.ReconException AS e
JOIN recon.ReconciliationRun AS r ON r.RunId = e.RunId
WHERE e.RunId = @RunId
GROUP BY e.Category
ORDER BY e.Category;
```

### Proving the Balances Tie Out

The bank reconciliation adjusts both balances for the items that only one side knows about:

- Adjusted bank balance = bank closing balance + deposits in transit - outstanding payments.
- Adjusted book balance = book closing balance + bank credits not yet recorded - bank debits not yet recorded, corrected for errors.

The two adjusted balances must be equal. With signed amounts, outstanding payments are already negative, so the formula becomes a plain sum per side:

```sql
DECLARE @RunId INT = 42;

WITH rr AS
(
    SELECT
        r.RunId,
        r.LedgerClosingBalance,
        (
            SELECT TOP (1) b.Amount
            FROM recon.StatementBalance AS b
            WHERE b.BankAccountId = r.BankAccountId
              AND b.BalanceType = 'CLBD'
              AND b.BalanceDate <= r.PeriodEnd
            ORDER BY b.BalanceDate DESC, b.ImportFileId DESC
        ) AS BankClosingBalance
    FROM recon.ReconciliationRun AS r
    WHERE r.RunId = @RunId
),
oi AS
(
    SELECT
        ISNULL(SUM(CASE WHEN e.Side = 'L' THEN e.Amount END), 0) AS LedgerOnlyItems,
        ISNULL(SUM(CASE WHEN e.Side IN ('B', 'M') THEN e.Amount END), 0) AS BankOnlyItems
    FROM recon.ReconException AS e
    WHERE e.RunId = @RunId
)
SELECT
    rr.BankClosingBalance,
    oi.LedgerOnlyItems,
    rr.BankClosingBalance + oi.LedgerOnlyItems AS AdjustedBankBalance,
    rr.LedgerClosingBalance,
    oi.BankOnlyItems,
    rr.LedgerClosingBalance + oi.BankOnlyItems AS AdjustedBookBalance,
    (rr.BankClosingBalance + oi.LedgerOnlyItems)
        - (rr.LedgerClosingBalance + oi.BankOnlyItems) AS UnexplainedDifference
FROM rr
CROSS JOIN oi;
```

`LedgerClosingBalance` comes from the GL trial balance for the cash account at period end, not from summing the copied lines, so that a missing ledger line shows up as a difference instead of disappearing from both sides. `UnexplainedDifference` must be exactly zero before the run can be prepared. Because amounts are `DECIMAL`, zero really means zero; with `float` you would be comparing against a tolerance and hoping.

Match differences count on the book side because the bank already holds the true amount: if the bank received 99.50 for a 100.00 receipt, the book needs the -0.50 adjustment.

## Controls and Audit Trail

The points below are general practice for reconciliation systems. They are not a statement of what any regulation or auditor requires.

### Never Update Matched Rows

- Bank statement lines are facts from the bank. Load them, never edit them. If a load was wrong, reverse the whole file with an audited procedure and load the correct one.
- Correct ledger errors in the ERP with a reversal entry and a new entry, as `ReversesEntryId` models. Both entries stay visible, and the reversal can be matched against the original.
- Undo a match with a row in `recon.MatchReversal`, never by deleting the match.

Back this up with permissions. If a role or user already has write access, for example through `db_datawriter`, deny it explicitly on the immutable tables; a `DENY` takes precedence over a `GRANT`:

```sql
CREATE ROLE ReconPreparer;
CREATE ROLE ReconReviewer;

GRANT SELECT ON SCHEMA::recon TO ReconPreparer, ReconReviewer;
GRANT EXECUTE ON OBJECT::recon.usp_RunMatching TO ReconPreparer;
GRANT EXECUTE ON OBJECT::recon.usp_PrepareRun  TO ReconPreparer;
GRANT EXECUTE ON OBJECT::recon.usp_ApproveRun  TO ReconReviewer;

DENY UPDATE, DELETE ON OBJECT::recon.StatementLine TO ReconPreparer, ReconReviewer;
DENY UPDATE, DELETE ON OBJECT::recon.LedgerEntry   TO ReconPreparer, ReconReviewer;
```

The roles change data only through procedures. Stored procedures use ownership chaining, so callers need no permissions on the tables behind them as long as the procedure and the tables have the same owner. Avoid dynamic SQL in these procedures; if you need it, parameterize it, as the same Learn page advises.

### Temporal and Ledger Tables

The schema uses two built-in features for different jobs:

- `recon.ReconciliationRun` is a system-versioned temporal table. Status changes and sign-offs update the row, and SQL Server keeps every previous version in `recon.ReconciliationRunHistory` with its validity period. Query the history with `FOR SYSTEM_TIME ALL`:

```sql
SELECT RunId, Status, PreparedBy, ReviewedBy, ValidFrom, ValidTo
FROM recon.ReconciliationRun
FOR SYSTEM_TIME ALL
WHERE RunId = 42
ORDER BY ValidFrom;
```

- The match tables are append-only ledger tables (`LEDGER = ON (APPEND_ONLY = ON)`). They reject `UPDATE` and `DELETE`, even for administrators, and SQL Server records a SHA-256 hash of every transaction in a Merkle tree. You store database digests outside the database, either by generating them yourself with `sp_generate_database_ledger_digest` or through automatic digest storage in immutable Azure Blob Storage or Azure Confidential Ledger, and later verify that nothing was changed with the procedure that matches your choice:

```sql
-- Manual digest management: run on a schedule and store the JSON output
-- outside the database, for example on WORM storage.
EXECUTE sp_generate_database_ledger_digest;

-- Verify later against the digests you stored:
EXECUTE sp_verify_database_ledger N'<JSON digests saved earlier>';

-- With automatic digest storage configured, verify from the configured locations:
DECLARE @digest_locations NVARCHAR(MAX) =
    (SELECT * FROM sys.database_ledger_digest_locations FOR JSON AUTO, INCLUDE_NULL_VALUES);
EXECUTE sys.sp_verify_database_ledger_from_digest_storage @digest_locations;
```

Ledger limits to plan for:

- Ledger needs SQL Server 2022 (16.x) or later, Azure SQL Database or Azure SQL Managed Instance.
- An existing table cannot be converted to a ledger table; you create a new one and migrate the data.
- A ledger table cannot be turned back into a normal table. `TRUNCATE` is not supported.
- Ledger tables cannot use `xml`, `sql_variant`, user-defined types or FILESTREAM columns, and transactional replication is not supported.

A temporal table shows what changed; a ledger table also proves that the history itself was not changed. Ledger detects tampering, it does not prevent a privileged user from attempting it, so the digests must live where database administrators cannot rewrite them.

### Segregation of Duties and Period Lock

- Preparer and reviewer are different people. `CK_Run_FourEyes` rejects a sign-off where `ReviewedBy` equals `PreparedBy`, and the roles above give each person only their own procedure.
- `usp_PrepareRun` takes the exception snapshot, runs the tie-out query and refuses to set `PREPARED` unless `UnexplainedDifference` is zero. A rejected run goes back to `OPEN` through its own procedure, which records who rejected it.
- Approval locks the period. `usp_CommitMatches` refuses to add matches to a run that is not `OPEN`, and a trigger keeps the snapshot frozen:

```sql
CREATE OR ALTER PROCEDURE recon.usp_ApproveRun
    @RunId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    UPDATE recon.ReconciliationRun
    SET Status = 'APPROVED',
        ReviewedBy = SUSER_SNAME(),
        ReviewedAtUtc = SYSUTCDATETIME()
    WHERE RunId = @RunId
      AND Status = 'PREPARED';

    IF @@ROWCOUNT = 0
        THROW 50020, 'Run not found or not in PREPARED status.', 1;
END;
GO

CREATE OR ALTER TRIGGER recon.trg_ReconException_PeriodLock
ON recon.ReconException
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF EXISTS
    (
        SELECT 1
        FROM (SELECT RunId FROM inserted UNION SELECT RunId FROM deleted) AS x
        JOIN recon.ReconciliationRun AS r ON r.RunId = x.RunId
        WHERE r.Status = 'APPROVED'
    )
    BEGIN
        ROLLBACK TRANSACTION;
        THROW 50010, 'The reconciliation run is approved and locked.', 1;
    END;
END;
GO
```

If preparers should only see the bank accounts they are responsible for, add row-level security with a filter predicate on `BankAccountId`. Row-level security filters rows inside the database, so reports and ad hoc queries obey it too.

## Scheduling and Scale

Run imports as files arrive and matching after each import, then the period-end preparation once a month or once a day, depending on how often the account is reconciled.

- On SQL Server and Azure SQL Managed Instance, use a SQL Server Agent job, set up the same way as in [Data Reconciliation](/docs/sql-server/data-reconciliation#scheduling): one step for imports, one for `recon.usp_RunMatching`, and an alert when a step fails.
- Azure SQL Database has no SQL Server Agent. Use elastic jobs, which run T-SQL on a schedule against one or more databases and can pick up target databases dynamically.

For scale:

- Match per bank account and per currency. Each run then works on a small set, and runs for different accounts can go in parallel if you include the account in the `sp_getapplock` resource name.
- Index the join keys of the rules. A filtered index cannot express "unmatched", because the filter can only compare columns of the same table, so index the keys and let the `NOT EXISTS` in the views use the primary keys of the link tables:

```sql
CREATE INDEX IX_StatementLine_Match
    ON recon.StatementLine (BankAccountId, CurrencyCode, EndToEndId, Amount, BookingDate);

CREATE INDEX IX_LedgerEntry_Match
    ON recon.LedgerEntry (BankAccountId, CurrencyCode, PaymentReference, Amount, PostingDate)
    WHERE PaymentReference IS NOT NULL;

CREATE INDEX IX_MatchStatementLine_Line ON recon.MatchStatementLine (StatementLineId);
CREATE INDEX IX_MatchLedgerEntry_Entry  ON recon.MatchLedgerEntry (LedgerEntryId);
```

- For high-volume sources such as card settlements with millions of lines per month, run the rules per settlement date and commit per batch so that each transaction stays short. Keep the matching sets small rather than tuning one huge join.
- Archive by period, not by deleting lines. Ledger tables cannot be truncated, so plan their size from the start.

## Relation to Data Reconciliation

[Data Reconciliation](/docs/sql-server/data-reconciliation) and this page use the same funnel: compare totals, drill into what differs, match records by key, and record every run. The difference is the expected result. A replica or a migration target should end with zero differences, and every difference is a defect to fix. A financial reconciliation ends with a list of explained, aged and signed-off exceptions, and only the unexplained difference must be zero.

## References

- [decimal and numeric (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/decimal-and-numeric-transact-sql)
- [money and smallmoney (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/money-and-smallmoney-transact-sql)
- [float and real (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/float-and-real-transact-sql)
- [Precision, scale, and length (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/precision-scale-and-length-transact-sql)
- [ISO 4217 currency codes (SIX, maintenance agency)](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html)
- [ISO 4217 List One: current currency and funds (XML)](https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml)
- [ISO 20022 (SIX)](https://www.six-group.com/en/products-services/banking-services/payment-standardization/standards/iso-20022.html)
- [A practical guide to the bank statement camt.053 format](https://www.sepaforcorporates.com/swift-for-corporates/a-practical-guide-to-the-bank-statement-camt-053-format/)
- [The difference between a camt.052, camt.053 and camt.054](https://www.sepaforcorporates.com/swift-for-corporates/the-difference-between-a-camt052-camt053-and-camt054/)
- [Account statement MT940 file format overview](https://www.sepaforcorporates.com/swift-for-corporates/account-statement-mt940-file-format-overview/)
- [nodes() method (xml data type)](https://learn.microsoft.com/en-us/sql/t-sql/xml/nodes-method-xml-data-type)
- [value() method (xml data type)](https://learn.microsoft.com/en-us/sql/t-sql/xml/value-method-xml-data-type)
- [WITH XMLNAMESPACES (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/xml/with-xmlnamespaces)
- [OPENXML (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/openxml-transact-sql)
- [OPENROWSET BULK (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/openrowset-bulk-transact-sql)
- [BULK INSERT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/bulk-insert-transact-sql)
- [CAST and CONVERT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/cast-and-convert-transact-sql)
- [TRY_CONVERT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/try-convert-transact-sql)
- [HASHBYTES (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/hashbytes-transact-sql)
- [SET XACT_ABORT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql)
- [SELECT - OVER clause (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-over-clause-transact-sql)
- [ROW_NUMBER (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/row-number-transact-sql)
- [CREATE SEQUENCE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-sequence-transact-sql)
- [NEXT VALUE FOR (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/next-value-for-transact-sql)
- [sp_getapplock (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-getapplock-transact-sql)
- [Bank reconciliation (Corporate Finance Institute)](https://corporatefinanceinstitute.com/resources/accounting/bank-reconciliation/)
- [Bank reconciliation (AccountingTools)](https://www.accountingtools.com/articles/bank-reconciliation)
- [Outstanding check (AccountingTools)](https://www.accountingtools.com/articles/outstanding-check)
- [IAS 21 The Effects of Changes in Foreign Exchange Rates](https://www.ifrs.org/issued-standards/list-of-standards/ias-21-the-effects-of-changes-in-foreign-exchange-rates/)
- [Advanced bank reconciliation overview (Dynamics 365 Finance)](https://learn.microsoft.com/en-us/dynamics365/finance/cash-bank-management/advanced-bank-reconciliation-overview)
- [Set up bank reconciliation matching rules (Dynamics 365 Finance)](https://learn.microsoft.com/en-us/dynamics365/finance/cash-bank-management/set-up-bank-reconciliation-matching-rules)
- [Managing permissions with stored procedures in SQL Server](https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql/managing-permissions-with-stored-procedures-in-sql-server)
- [GRANT schema permissions (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/grant-schema-permissions-transact-sql)
- [DENY object permissions (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/deny-object-permissions-transact-sql)
- [Temporal tables](https://learn.microsoft.com/en-us/sql/relational-databases/tables/temporal-tables)
- [Query data in a system-versioned temporal table](https://learn.microsoft.com/en-us/sql/relational-databases/tables/querying-data-in-a-system-versioned-temporal-table)
- [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- [Append-only ledger tables](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-append-only-ledger-tables)
- [Limitations for ledger](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-limits)
- [Digest management](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-digest-management)
- [Verify a ledger table to detect tampering](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-database-verification)
- [CREATE TRIGGER (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-trigger-transact-sql)
- [Row-level security](https://learn.microsoft.com/en-us/sql/relational-databases/security/row-level-security)
- [Create filtered indexes](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-filtered-indexes)
- [SQL Server Agent](https://learn.microsoft.com/en-us/ssms/agent/sql-server-agent)
- [Elastic jobs in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-overview)
