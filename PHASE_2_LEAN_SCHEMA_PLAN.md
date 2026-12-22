# Phase 2 — Lean-Schema Sheet Normalization, Split Outbound Bridge & One-Off Payments Plan

> **Purpose:** Audited, up-to-date blueprint for slimming `Utility Bill V2027` **safely right now** while accounting for all features added through `v1.25.3` (Online Payment Desk, Contested SOAs, GL Tracker, Borrowed Funds, Approval Requests, Special Rules, Multi-Month Consolidation, Fee 2× Fix, and 3-Stage Online Reconciliation).
> Every item has a unique **Code** (`P2A-*`, `P2B-INT-*`, `P2B-EXT-*`, `P2C-*`) so you can approve or trigger any step individually.

---

## Quick Code Directory

### Phase 2A — Audited Live Lean-Schema *(Implemented in `v1.26.0` / `Code.gs v2.16.0` — Execute via Admin Console → Lean Schema & Outbound)*
| Code | Item | Status | Main Benefit |
| :--- | :--- | :---: | :--- |
| **`P2A-PRE`** | Backup copy of `Utility Bill V2027` | User Action | Instant rollback safety net before running `P2A-04` / `P2A-05` |
| **`P2A-01`** | Trim `For_Process` blank rows (`50,500 → ~1,000`) | Implemented (`v1.26.0`) | 1-click Admin action frees **~940,000** wasted cells (zero code risk) |
| **`P2A-02`** | Make `SOA` self-contained (`Payee`, `Site`, `Is One-Off` cols; keep Contest cols) | Implemented (`v1.26.0`) | 1-click Admin backfill unlocks safe `Online_Payment` slimming + Online Desk lookups |
| **`P2A-03`** | Portal, Standalone Online Desk & `Code.gs` formula-free join hardening (`SOA ID` / `AccntID`) | Implemented (`v1.26.0`) | Dual-compatible code for lean tabs while feeding both Internal & External Outbound |
| **`P2A-04`** | Slim `RFP_Request` (**`32 → 18` pure-data cols, zero formulas**) | Implemented (`v1.26.0`) | Guarded Admin action (`SLIM RFP`) removes 14 formula/redundant cols while **protecting** `Expected Ebanking`, `Biller`, & `Developer` |
| **`P2A-05`** | Slim `Online_Payment` (drop 6 copied SOA cols & merge `Source Fund`) | Implemented (`v1.26.0`) | Guarded Admin action (`SLIM ONLINE`, locked until `P2A-02`) keeps all native Desk/Fee/Consolidation cols |
| **`P2A-06A`** | One-Off / Unregistered Account Support (`Is One-Off` toggle, badge & filter) | Implemented (`v1.26.0`) | Clean ad-hoc bill tracking in SOA Intake & Directory without cluttering `LUT_Accnts` |
| **`P2A-07`** | Optional Read-Only Google Sheet Summary View | Optional | Convenience tab if anyone still browses raw Google Sheets |

### Phase 2B — Split Outbound Bridge *(Implemented in `v1.26.0` — Parallel Active Until Submission Formula Cutover)*
| Code | Track | Item | Status |
| :--- | :--- | :--- | :---: |
| **`P2B-INT-01`** | **Internal Outbound** | Keep `PRF_Outbound_Feed` (`A:Z`) active inside `Utility Bill V2027` with Admin ON/OFF toggle | Active Now (`v1.26.0`) |
| **`P2B-EXT-01`** | **External Outbound** | Confirmed 14-col schema: Lookup keys (`Request ID`, `Account No`, `Year`, `Month`, `Helper`, `Transaction Type`) + 6 critical fields (`RFP Number`, `RFP Date`, `CV Number`, `CV Date`, `Pay Type`, `Pay Date`) + `Status` + `Last Updated` | Implemented (`v1.26.0`) |
| **`P2B-EXT-02`** | **External Outbound** | Connected dedicated External Spreadsheet **`1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA`** (`Request_Status_Feed`) with stable-row in-place auto-sync + manual sync button & copy-ready formulas in Admin Console | Implemented (`v1.26.0`) |
| **`P2B-EXT-03`** | **External Outbound** | Repoint Submission System `IMPORTRANGE` / `XLOOKUP` to External file & toggle off Internal `PRF_Outbound_Feed` | Ready When You Are |

### Phase 2C — Post-2026 Cutover Cleanup *(Pending Implementation)*
| Code | Item | Status |
| :--- | :--- | :---: |
| **`P2C-01`** | Seal `Archive_2026` & detach `Migrated_Bills_2026` from daily operational sync | Pending |
| **`P2C-02`** | Remove 4 monitored temporary migration/cutover/backfill tools (`P2C-02A`–`D`) | Pending |

---

## Phase 2A — Audited Live Lean-Schema *(Rechecked Against All `v1.25.3` Features)*

> **What Changed After Rechecking Recent Features (`v1.16`–`v1.25.3`):**
> 1. **`RFP_Request` must keep `Expected Ebanking`, `Biller`, and `Developer`** (revised from 15 → **18 pure-data columns, zero formulas**). `Expected Ebanking` stores the live E-Banking account name (`JONATHAN MERQUIADO`, `LOUIE SARMIENTO`) used in RFP printing & editing; `Biller` and `Developer` protect standalone fee RFPs, `-REMOVED` audit rows, and Standalone Online Desk (which does not load `LUT_Accnts`).
> 2. **`Online_Payment` grew to 25 columns** with native Online Desk & Reconciliation fields (`Actual Amount Paid`, `Payment Remarks`, `CoveredPeriods`, `Prior Status`, `Target Month`, `Target Year`, `Source Fund` + `Channel / Source Fund`). All native fields must be kept, while `Source Fund` & `Channel / Source Fund` can be merged into one column.
> 3. **Standalone Online Desk Dependency (`SOA.Payee`):** Live `SOA` (`A:P`) currently lacks `Payee` and `Site` (backfilled from `IR_SiteSub` / `Online_Payment`), and Standalone Online Desk does **not** load `IR_SiteSub` or `LUT_Accnts`. Adding `Payee` + `Site` to `SOA` (`P2A-02`) first makes `Online_Payment` slimming 100% safe.
> 4. **Newer Tabs Already Lean (Zero Changes Needed):** `GL_Tracker`, `Online_Borrowed`, `Approval_Requests`, `Special_Rules`, and `Online_Replenishment` are already flat, compact, and formula-free.

### `P2A-PRE` — Backup `Utility Bill V2027`
- Save a dated copy of `Utility Bill V2027` in Google Drive before modifying any sheet headers or columns.

### `P2A-01` — Trim `For_Process` Blank Rows *(Zero-Risk Quick Win)*
- Delete excess empty pre-allocated rows below active data in `For_Process` (`50,500 rows → ~1,000 rows`, leaving `=QUERY(...)` in `A1` untouched).
- **Result:** Frees **~940,000 wasted cells** immediately with zero code changes.

### `P2A-02` — Make `SOA` Self-Contained (Prerequisite for Slimming `Online_Payment`)
- Ensure `SOA` stores **`Payee`** and **`Site`** directly (auto-backfilled once on existing rows), while keeping all 4 additive **Contested SOA** columns (`Contest Status`, `Contest Reason`, `Contested Date`, `Contested By`).
- **Why:** Makes `SOA` the true single source of truth so Standalone Online Desk, Reports, and `Online_Payment` never lose `Payee`/`Site` after redundant columns are dropped.

### `P2A-03` — Portal & `Code.gs` Formula-Free Join Hardening
- Verify every workbench, RFP Print modal (including Special Rules alt-account lookup), Integrity Checker, Online Report 3-stage reconciliation, and `buildPrfOutboundFeedPayload` resolves dropped columns strictly in code from `SOA` + `LUT_Accnts` + `LUT_Sites` + `LUT_Dropdown`.
- Keep `Code.gs` header-mapped so both old and slim headers work seamlessly during transition.

### `P2A-04` — Slim `RFP_Request` (`32 → 18` Pure-Data Columns, Zero Formulas)
- **Keep (18 pure-data columns — audited against all `v1.25.3` features):**
  `Request ID`, `Account_No`, `Year`, `Month`, `Transaction Type`, `Biller`, `Developer`, `Pay Type`, `RFP No`, `RFP Date`, `RFP Amount`, `RFP Cancel`, `RFP Status`, `CV Number`, `CV Date`, `Payment Date`, `Expected Ebanking`, `Date Received`.
- **Drop (14 pure formula / redundant copied columns):**
  `Account Status`, `Site`, `Submitted`, `Link`, `View`, `Date From`, `Date To`, `Due Date`, `Consumption`, `Bill Code`, `RFP Code`, `Duplicate`, `Multiple`, and redundant `Type` (RFP Category — covered cleanly by `Pay Type`).
- **Result:** Zero drag-down formulas on `RFP_Request`, ~44% fewer cells, zero formula drift on RFP edits/cancellations/`-REMOVED` rows, while **Internal Outbound (`PRF_Outbound_Feed`) still receives all 26 columns cleanly from code**.

### `P2A-05` — Slim `Online_Payment` (Drop Copied SOA Columns + Merge Duplicate Source Fund)
- **Keep (all linking, override, native Desk payment, fee, & consolidation columns):**
  - Linking: `SOA ID`, `Account No`
  - Overrides & Routing: `Due Date`, `Amount Before Due`, `Total Due`, `Pay Type`, `Status`, `Prior Status`, `Date Added`, `Added By`
  - Native Payment & Consolidation: `Payment Date`, `Actual Amount Paid`, `Transaction Fee`, `Transfer Fee`, `Source Fund` *(merged with `Channel / Source Fund`)*, `Payment Ref / OR`, `Paid By`, `Payment Remarks`, `Target Month`, `Target Year`, `CoveredPeriods`
- **Drop (6–7 redundant columns — resolved live from `SOA` via `SOA ID`):**
  `Type`, `Year`, `Month`, `Payee` *(once `P2A-02` is done)*, `Developer`, `Link`, plus duplicate `Channel / Source Fund` (merged into `Source Fund`).

### `P2A-06` — One-Off / Unregistered Accounts Support
Handles occasional one-time payments (unregistered sites, deposits, ad-hoc charges) without polluting `LUT_Accnts`. Pick one:
- **`P2A-06A` (Recommended — Lightweight):** Use `SOA`'s `Payee`, `Site`, `Developer` (from `P2A-02`) plus an `Is One-Off` flag so one-off bills flow through standard RFP/CV/OR queues while cleanly filterable in Reports.
- **`P2A-06B` (Dedicated Tab):** Create a separate `One_Time_Payments` tab tracked independently from recurring accounts.

### `P2A-07` — Optional Read-Only Google Sheet View
- Optional convenience tab only if anyone still prefers browsing joined human-readable data in raw Google Sheets instead of the Portal's views/CSV exports.

---

## Phase 2B — Split Outbound Bridge (`Internal` Now → `External` Later)

> **Why Split Phase 2B:** The Submission System currently pulls live status updates via a formula pointing to **`PRF_Outbound_Feed`** inside `Utility Bill V2027`. Splitting into **Internal Outbound** (now) and **External Outbound** (once you update the Submission formula) guarantees **zero downtime** today and **zero workbook bloat** long-term—without ever touching the Submission file's upload script.

### Track 1: Internal Outbound (`P2B-INT` — Active Until Submission Formula Is Fixed)

- **`P2B-INT-01` — Keep `PRF_Outbound_Feed` Live & Unbroken (Default Now):**
  - Keep `PRF_Outbound_Feed` (`A:Z`) inside `Utility Bill V2027` updating automatically from Portal code joins (even after `RFP_Request` and `Online_Payment` are slimmed in Phase 2A!).
  - Zero formula changes required in the Submission System.
- **`P2B-INT-02` — Internal Outbound Weight Reduction *(Optional Bridge Step)*:**
  - If `PRF Schedule` is retired *before* you edit the Submission formula, keep column positions `A:Z` identical (so the existing formula never breaks), but leave unused columns blank and skip writing rows whose status hasn't changed—reducing write time and cell weight while staying 100% compatible.

### Track 2: External Outbound (`P2B-EXT` — Switch Over Once You Fix the Submission Formula)

- **`P2B-EXT-01` — Audit Submission Formula Columns:**
  - List the exact columns the Submission System actually displays/reads (typically ~7–9 cols: `Request ID`, `Account No`, `Period`, `Status / Stage`, `RFP No`, `CV No`, `Payment Date`, `Updated At`).
- **`P2B-EXT-02` — Provision Lean Dedicated External Outbound File (`Utility_Outbound_Status`):**
  - Create a dedicated Google Spreadsheet strictly for outbound status updates, wired to `Code.gs` under its own isolated spreadsheet ID allowlist.
  - **Only the ~7–9 required columns** (100,000 rows × 8 cols = only 800k cells = 8% of Sheets' 10M limit).
  - Run **in parallel** with Internal Outbound briefly so you can safely test the updated Submission formula with zero risk.
  - Never writes inside the Submission workbook (zero conflict with its untouched file-upload script).
- **`P2B-EXT-03` — Cut Over & Retire Internal Outbound:**
  - Point the Submission System's `IMPORTRANGE` formula to the External Outbound file (`Utility_Outbound_Status`), confirm live status reads work, then disable & delete Internal `PRF_Outbound_Feed` from `Utility Bill V2027`.

---

## Phase 2C — Post-2026 Cutover Cleanup *(Pending Implementation)*

> **Status:** Intentionally held until all 2026 bills are closed out and backfill is completely finished.

### `P2C-01` — Seal `Archive_2026` & Detach `Migrated_Bills_2026` *(Pending)*
- Run the 2026 Closeout Sweep in *Admin Console → Migration & Cleanup*.
- Stop loading the 4,941-row `Migrated_Bills_2026` tab on daily portal startup (remains accessible on-demand in *Reports → Historical Archive* & *Account Ledger*).

### `P2C-02` — Remove 4 Monitored Temporary Tools *(Pending)*
- **`P2C-02A`** — Account & Biller Migration Wizard (`AccountMigrationPanel.tsx` + `Code.gs` migration endpoints)
- **`P2C-02B`** — 2026 Cutover Transitory Workbench (`TransitoryCutoverWorkbench.tsx`, TopBar `2026 Cutover` route, `_Transitory_*` endpoints)
- **`P2C-02C`** — Pre-Cutover Operational Test Data Wipe (`WIPE TEST DATA` & `wipeOperationalTestDataSafe_`)
- **`P2C-02D`** — Temporary Backfill Online RFPs Tool (`OnlinePaymentRfpBackfillModal.tsx`, `onlinePaymentBackfillService.ts`, and toolbar buttons)

---

## Recommended Rollout Sequence

1. **Immediate Quick Win:** `P2A-01` (trim `For_Process` blank rows — saves ~940k cells right away).
2. **Phase 2A Core (Retaining `Migrated_Bills_2026` + `P2B-INT-01` Internal Outbound):** `P2A-PRE` → `P2A-02` (`SOA` Payee/Site) → `P2A-03` (code join hardening) → `P2A-04` (`RFP_Request` 32→18 cols) + `P2A-05` (`Online_Payment` slim + merge `Source Fund`) → `P2A-06` (One-Offs).
3. **Phase 2B (When Ready to Update Submission Formula):** Keep `P2B-INT-01` running now (optional `P2B-INT-02`), then run `P2B-EXT-01` → `P2B-EXT-02` (parallel test) → `P2B-EXT-03` (retire Internal Outbound).
4. **Phase 2C (Pending — Post-2026 Closeout):** `P2C-01` → `P2C-02` (`A`–`D`).
