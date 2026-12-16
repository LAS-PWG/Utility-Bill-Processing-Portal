# Utility Bills Processing Portal — Complete System Architecture & Data Flow (`v1.19.2` / `Code.gs v2.12.1`)

> **Purpose:** Complete end-to-end reference explaining how every module works, where every piece of data lives, how data flows between spreadsheets and UI workbenches, and how read/write isolation, caching, and audit logging operate.

---

## 1. High-Level System Architecture (6 Isolated Google Spreadsheets)

All browser traffic flows through **one unified Google Apps Script Web App (`Code.gs v2.12.1`, `VITE_APPS_SCRIPT_URL`)**. Inside `Code.gs`, strict action-group allowlists (`USER_ACTIONS`, `BILLING_ACTIONS`, `AUDIT_ACTIONS`, `ARCHIVE_ACTIONS`) pin every action to its own spreadsheet ID so one domain can never accidentally mutate another.

```mermaid
flowchart LR
  UI["React 19 + Vite PWA Portal\n(GitHub Pages · Standalone App)"]
  GAS["Unified Apps Script Bridge\nCode.gs v2.12.1 (/exec)"]

  DB1["1. User & Permissions DB\n(Read/Write)\nUsers · AccessLevelDefaults"]
  DB2["2. Operational Billing DB\nUtility Bill V2027 (Read/Write)\nFor_Process · SOA · Online_Payment\nRFP_Request · CV_OR · LUT_* · PRF_Outbound_Feed"]
  DB3["3. Audit & Change Log DB\n(Read/Write)\nAudit_Change_Log (7-14d rolling)"]
  DB4["4. Historical Archive DB\n(Read/Write · On-Demand)\n_Archive_Manifest · Archive_YYYY"]
  DB5["5. Legacy 2026 Source\nPOWER WATER BILLS (STRICTLY READ-ONLY)\nDatabase · RFP_Request · CV_OR"]
  DB6["6. External PRF Schedule\n(STRICTLY READ-ONLY from Portal)\nIR_RFPReq <- IMPORTRANGE(PRF_Outbound_Feed)"]
  DRV["Google Drive\n(Read-Only via DriveApp)\nMulti-Page SOA PDFs"]

  UI <-->|"HTTPS POST/GET JSON"| GAS
  GAS <--> DB1
  GAS <--> DB2
  GAS <--> DB3
  GAS <--> DB4
  GAS -.->|"Read-Only ETL"| DB5
  GAS -.->|"Read-Only Inbound Sync"| DB6
  DB2 -.->|"IMPORTRANGE (Bare Cell)"| DB6
  GAS -.->|"Read-Only Base64 PDF"| DRV
```

### Workbook Inventory & Access Rules

| # | Spreadsheet Name | Spreadsheet ID | Portal Access | Tabs & Role |
| :-: | :--- | :--- | :---: | :--- |
| **1** | **User & Permissions DB** | `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` | Read / Write | `Users` (credentials, PBKDF2-SHA256 hashes, per-user module overrides), `AccessLevelDefaults` (5 role templates across 33 permissions). |
| **2** | **Operational Billing DB (`Utility Bill V2027`)** | `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` | Read / Write | Core operational tables (`For_Process` [read-only `=QUERY`], `SOA`, `Online_Payment`, `Online_Replenishment`, `RFP_Request`, `CV_OR`, `PRF_Outbound_Feed`, `Migrated_Bills_2026`), master tables (`LUT_Accnts`, `LUT_AccntUsage`, `LUT_AccntStatus`, `LUT_Billers`, `LUT_Sites`, `LUT_Dropdown`), and upstream site/AI feeds (`IR_SiteSub`, `IR_BillAIRead`). |
| **3** | **Audit & Change Log DB** | `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` | Read / Write | `Audit_Change_Log` (`A:O`, 15 cols, 7–14 day rolling retention + conflict-checked Revert/Remove). |
| **4** | **Historical Archive DB** | `1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc` | Read / Write (On-Demand) | `_Archive_Manifest` + per-year flat zero-formula `Archive_YYYY` tabs (`Archive_2022`..`Archive_2026`, 39 cols with permanent `AccntID` + FNV-1a content hash). |
| **5** | **Legacy 2026 Source (`POWER WATER BILLS`)** | `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc` | **Strictly Read-Only** | Historical source for `Archive_YYYY` ETL and `LUT_*` account/biller seeding. Never written to by the portal. |
| **6** | **External PRF Schedule** | `1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI` | **Strictly Read-Only** | Teammates' live online payment & replenishment workbook. Pulls fresh rows via bare `IMPORTRANGE` from `Utility Bill V2027!PRF_Outbound_Feed!A2:Z`; portal reads paid/replenished status back read-only. |

---

## 2. End-to-End Operational Bill Lifecycle

```mermaid
flowchart TD
  S1["Site Submission & AI OCR\nIR_SiteSub + IR_BillAIRead -> For_Process (Read-Only)"]
  S2["1. Bill Intake\nSoaProcessingWorkbench\nVerify OCR · Exclude Positive Arrears · Duplicate Check"]
  S3["SOA Sheet\nAuthoritative Bill Register\n(Auto-closes Zero Bills, Full Advance & Credit Carryover)"]

  L_CHQ["Cheque Lane\nCreate RFP (From SOA)\nSame Developer + Same Payee Lock"]
  L_ONL["Online Pay Lane\nOnline_Payment Sheet\nNon-Destructive Overrides · Multi-Month Support"]

  OUT["PRF_Outbound_Feed\nStable-Row Upsert (PRF + Regular)\nClickable View Links · +4 Biz Day Replenish Date (PRF)"]
  EXT["External PRF Schedule\n(Teammates pay online & tag replenishment)"]

  RFP["RFP_Request Sheet\nActive RFPs + Auto-Created Fee SOAs\nApp-Wide Official RFP # Lock · Multi-Page PDF Print\nEdit Details / Add SOA / Remove SOA (-REMOVED History)"]

  CV_CHQ["Record CV & Cheque\nStage: Cheque Released"]
  OR["Encode Official Receipts\nCV_OR Sheet -> Stage: Paid"]

  CV_ONL["Receive CV (Liquidation)\nStage: Paid & Liquidated"]
  REP["Online_Replenishment\n2-Level Verification (Account+Month & Principal+Fees)"]

  RPT["Reports & Overview\nOperations Overview · Account Ledger · CV Report (Streetlights)\nHistorical Archive (On-Demand)"]

  S1 --> S2 --> S3
  S3 -->|"Pay Method = Cheque"| L_CHQ
  S3 -->|"Pay Method = Online"| L_ONL
  L_ONL -->|"To Cheque Reassignment"| L_CHQ
  L_ONL -->|"Auto-Sync (Stable Upsert)"| OUT
  OUT -.->|"IMPORTRANGE"| EXT
  EXT -.->|"Read-Only Inbound Sync"| L_ONL
  L_CHQ --> RFP
  L_ONL -->|"Paid Online -> Liquidation RFP"| RFP
  RFP -->|"Auto-Sync (PRF & Regular)"| OUT
  RFP -->|"Cheque RFP"| CV_CHQ --> OR
  RFP -->|"Online Liquidation RFP"| CV_ONL
  RFP -->|"Independent of CV"| REP
  EXT -.->|"Read-Only Replenishment Sync"| REP
  S3 --> RPT
  RFP --> RPT
  OR --> RPT
  REP --> RPT
```

---

## 3. Module-by-Module Data Flow & Usage

### Stage 1 — Bill Intake & SOA Directory
- **Inputs:** `For_Process` (`=QUERY` combining `IR_SiteSub` + `IR_BillAIRead`, strictly read-only), `LUT_Accnts` (account autocomplete), `LUT_Dropdown` (Col A transaction types, Col H:I recommended pay methods), and `SOA` / `RFP_Request` / `Migrated_Bills_2026` (duplicate check on `Account No + Year + Month + Type`).
- **Business Rules:**
  - **Positive Arrears Excluded (`v1.17.0`):** Positive `Arrear > 0` belongs to an unpaid prior billing month (which must be encoded as its own SOA) and is excluded from prefilled `Total Due` (`Total Due = Current Due`).
  - **Negative Arrears / Advance Credits:** Negative `Arrear < 0` reduces `Total Due`. `classifySoaBillingTreatment()` classifies every SOA into `standard`, `advance_deposit`, `partial_advance`, `full_advance`, `overpayment_credit`, or `zero_bill`. Advance-settled SOAs (`full_advance` and `overpayment_credit`) now automatically run end-to-end through **`RFP_Request`** (unique `YYYY-MM-NNNNNNN-ADV` RFP No, `CV-YYYY-MM-NNNNNNN-ADV` CV No, `Pay Type = ADVANCE`, `RFP Status = Paid`, all dates = bill `Due Date`), **`CV_OR`** (`Receipt Type = ADVANCE`, `Receipt Date = Due Date`), and **`PRF_Outbound_Feed`** (`Pay Type = Regular`) so downstream trackers receive complete RFP/CV/OR tags; `zero_bill` continues to auto-close at SOA.
- **Outputs:** Writes to **`SOA`** (`opsAppendRow` / `opsUpdateRow`) and logs before/after diffs to **`Audit_Change_Log`**.
- **Where Used Next:** **SOA List** (`SoaDirectoryView` — searchable register with lifecycle status, Date Created filter, CSV export), **Online Pay** (un-RFP'd online queue), **Create RFP** (un-RFP'd cheque queue), and **Operations Overview** (aging & priority due dates).

### Stage 2 — Online Payment Lane & PRF Bidirectional Compatibility Bridge
- **Inputs:** Un-RFP'd payable SOAs (default filtered to `Online` via `LUT_Dropdown H:I`), live `Online_Payment` rows, and optional read-only inbound sync from external `PRF Schedule` (`opsReadPrfInboundBridge`).
- **Non-Destructive Overrides:** Editing `Total Due`, `Due Date`, `Amount Before Due`, `Pay Type`, `Target Month/Year`, or `Status` writes **only** to `Online_Payment` — the original `SOA` row is never altered, and modified rows display an **Overridden** badge.
- **Outbound Sync (`PRF_Outbound_Feed`):**
  - Includes **Online/PRF rows (`Pay Type = "PRF"`)**, **all Cheque/Regular RFP rows (`Pay Type = "Regular"`, never `"Cheque"`)**, and **all encoded un-RFP'd Cheque SOAs immediately upon SOA creation** (with blank `RFP No` and `Pay Type = "Regular"`, automatically upgraded in place when the RFP is later created).
  - **Stable-Row In-Place Upsert (`Code.gs v2.12.0`):** Keyed by `(Helper + RFP No)` / `(Helper with blank RFP No)` — updates existing rows at their exact row index only when changed, appends new rows strictly at the bottom, and marks retired rows `REMOVED` / `Cancel` in place so external `IMPORTRANGE` formulas never shift or break.
  - Writes clickable `=HYPERLINK(url, "View")` in Col J and computes **`Expected PRF Replenish`** = **RFP Date + 4 business days** (skipping weekends) for `PRF` rows (blank for `Regular` rows).

### Stage 3 — RFP Creation, Printing, Editing, CV Release, OR & Replenishment
- **Create RFP (`RfpDisbursementWorkbench`):**
  - Enforces **strict same-Developer AND same-Payee lock** per RFP batch and displays **`SME Type`** badges on every SOA row.
  - **Connected Non-Bill SOAs & Additional Fees:** Detects existing un-RFP'd fee SOAs (`Transfer Fee`, `Surcharge`, `Penalties`, etc.) for the same Account + Period and lets Online Liquidation RFPs check new fees — atomically creating separate fee rows in **`SOA`** + linked rows in **`RFP_Request`** via `opsMultiWrite`.
  - **Pre-RFP Print Lockout (`pendingRfpLock.ts`):** Opening `Print Packet (Pre-RFP)` activates an app-wide persistent lock (surviving refresh/tab close) until the official `YYYY-MM-NNNNNNN` RFP Number is saved or the draft is explicitly cancelled.
- **Multi-Page PDF Printing (`RfpPrintableModal` + `pdfPageRenderer.ts`):**
  - Packs Cover Slip, Multi-Account Summary (with persistent `Checked By` in `localStorage`), and 12-Month Account Ledgers using Letter Portrait Smart Print (2-up half-page packing), followed by **full-page clean SOA bill attachments**.
  - Fetches Google Drive PDFs via `opsFetchDriveFileBase64` (`Code.gs v2.12.0`) and rasterizes **every page** (`1..N`) via lazy-loaded `pdfjs-dist`.
- **Edit RFP (`RfpEditModal` — 3 Granular RBAC Mods):**
  - `rfp_edit_data`: Edit `RFP Date`, `Pay Type`, `Expected E-Banking`, and line amounts.
  - `rfp_add_soa`: Append eligible same-Developer & same-Payee SOAs via `opsMultiWrite` (`batchAppend`).
  - `rfp_remove_soa`: Removes an SOA **without deleting the row** — stamps `RFP No = "{oldRfpNo}-REMOVED"`, `RFP Status = "Removed from RFP"`, frees the SOA back to `Without RFP` (unlocking `Online_Payment` to `Paid`), and preserves a permanent **Removed SOAs History** trail.
- **CV Release, OR Encoding & Replenishment:**
  - Cheque RFPs: **Record CV & Cheque** (stamps `CV Number`, `CV Date`, `Date Received`, optional `Cheque No`/`Cheque Date` on `RFP_Request`) → **Encode OR** (appends to `CV_OR`, updates `Payment Date` on `RFP_Request` → `Paid`).
  - Online RFPs: **Receive CV (Liquidation)** → `Paid & Liquidated`, while **Replenishment** tracks replenishment independently of CV release in `Online_Replenishment` with 2-level verification (`Account+Month` paid check + `Principal+Fees` total check).

### Stage 4 — Master Data (`Accounts` & `Billers`)
- **`LUT_Accnts` (`A:N`):** Effective-dated snapshots anchored by permanent **`AccntID`** (`ACC-0001`, …), storing `Type` (`POWER`/`WATER`), `Site` (`LUT_Sites`), `SME Type`, `Biller`, `Modifier` (Service Rate), `AccountNo`, `AccountNoAlt`, `Status`.
- **`LUT_AccntUsage` (`A:E`) & `LUT_AccntStatus` (`A:G`):** Effective-dated usage/relocation (`Location` Blk & Lot) and status timeline (`Active Date` / `Inactive Date`).
- **`accountEquivalenceMap`:** Links every renamed/alternate account number sharing the same `AccntID` so Ledgers, CV Reports, Duplicate Checks, and Historical Archive searches never lose history when a utility changes an account number.

### Stage 5 — Reports, 2026 Cutover & Multi-Year Historical Archive
- **`Operations Overview`:** Zero extra RPCs — reads the cached `BillingWorkspaceSnapshot` to compute 5 KPI cards, Needs Attention alerts, SOA/Online/RFP aging buckets (`0–3d`, `4–7d`, `8–14d`, `15d+`), and Priority Due Dates with deep-links.
- **`Reports → Account Ledger`:** 12-month corporate ledger with separated **Utility Bills & Advances** and **Non-Bill SOA Entries** sub-table, plus optional on-demand Archive Years (`+ 2025`, `+ 2024`, …).
- **`Reports → CV Report`:** Intelligently scoped strictly to **Streetlight accounts only**, prompted by `From Month/Year` → `To Month/Year`, with 10 pinned master columns + 5 repeating monthly columns (`{Month}_{Year}`, `RFP Amount`, `RFP No`, `CV No`, `CV Date`), Snap-to-Cycle bar, and CSV export.
- **`Reports → Historical Archive`:** Strictly on-demand reader for the 5th Archive DB (`_Archive_Manifest` + `Archive_YYYY`) — zero impact on daily operational speed.
- **`Tools → 2026 Cutover` (Temporary):** Promotes open 2026 rows from `Migrated_Bills_2026` into live operational tabs, tracks **Old DB Closeout** diffs against `POWER WATER BILLS`, and pushes changed/closed rows to `Archive_2026` in ~2 seconds via `archiveSyncCloseoutDelta`.

### Stage 6 — Caching, State Sync & Security
- **Client Snapshot Cache (`45s` TTL + In-Flight Deduplication):** `billingService.ts` caches `BillingWorkspaceSnapshot` for 45s, patches it optimistically on mutations, and broadcasts updates via `snapshotBus.ts` (zero-cost live `TopBar` queue badges).
- **Session Cache for `Migrated_Bills_2026` (`v1.18.0`):** `Migrated_Bills_2026` (~4,941 rows) is fetched once per session and reused across operational refreshes until `forceRefresh` or a Cutover mutation invalidates it.
- **Server `ScriptCache` (`300s` TTL):** `Code.gs` caches slow-changing lookup tabs (`LUT_Accnts`, `LUT_AccntUsage`, `LUT_Sites`, `LUT_Dropdown`, `IR_SiteSub`, `Migrated_Bills_2026`) in chunked `ScriptCache` (auto-invalidated on any write to those tabs).
- **Auth & RBAC:** User-List-Only login (`Users` sheet, PBKDF2-SHA256 `100,000` iterations, 8+ char upper+lower policy), 33 granular permissions across 6 tab groups, and every mutation confirmed via `ConfirmModal` + logged to `Audit_Change_Log`.
