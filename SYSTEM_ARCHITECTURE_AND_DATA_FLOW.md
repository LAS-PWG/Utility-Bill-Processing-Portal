# Utility Bills Processing Portal — Complete System Architecture, Workflow & UI/UX Report (`v1.29.7` / `Code.gs v2.17.8`)

> **Purpose:** Living end-to-end reference documenting how every module works, where every piece of data lives, how data flows between spreadsheets and UI workbenches, all RBAC permissions, Online Payment Desk scopes, Special Rules governance, Phase 2A Lean-Schema & Phase 2B Split Outbound Bridge, Parallel-User Concurrency Protection, and read/write isolation, caching, and audit logging. *(Updated on every feature release per standing workflow rule.)*

---

## 1. High-Level System Architecture (7 Isolated Google Spreadsheets + Dual PWA Apps)

All browser traffic — both the **Main Portal** (`index.html`) and the **Standalone Online Payment Desk PWA** (`online-desk.html`) — flows through **one unified Google Apps Script Web App (`Code.gs v2.17.8`, `VITE_APPS_SCRIPT_URL`)**. Strict action-group allowlists (`BILLING_ACTIONS`, `AUDIT_ACTIONS`, `ARCHIVE_ACTIONS`, `DESK_ACTIONS`, plus User DB handler) pin every action to its own spreadsheet ID so one domain can never mutate another.

```mermaid
flowchart LR
  UI["Main Portal PWA\n(index.html · React 19 + Vite 8)\n52 Granular RBAC Modules"]
  DESK["Online Payment Desk PWA\n(online-desk.html · Per-PIC No-Login Links)\nDesktop & Mobile · 4 Scopes"]
  GAS["Unified Apps Script Bridge\nCode.gs v2.17.8 (/exec)\n77 Actions · 25 Lock-Free Reads"]

  DB1["1. User & Permissions DB\n(Read/Write)\nUsers · AccessLevelDefaults · Online_Desk_Access"]
  DB2["2. Operational Billing DB\nUtility Bill V2027 (Read/Write · Lean Live)\nFor_Process (Trimmed) · SOA (+Payee/Site/One-Off) · Online_Payment (18-col Lean)\nOnline_Replenishment · GL_Tracker · Online_Borrowed · Approval_Requests\nSpecial_Rules · RFP_Request (18-col Zero-Formula) · CV_OR · LUT_* · PRF_Outbound_Feed · Migrated_Bills_2026"]
  DB3["3. Audit & Change Log DB\n(Read/Write)\nAudit_Change_Log (7-14d rolling)"]
  DB4["4. Historical Archive DB\n(Read/Write · On-Demand)\n_Archive_Manifest · Archive_YYYY"]
  DB5["5. External Outbound Status DB (Phase 2B)\n1yUbh3...NUA (Read/Write)\nRequest_Status_Feed (14 lean status cols)"]
  DB6["6. Legacy 2026 Source\nPOWER WATER BILLS (STRICTLY READ-ONLY)\nDatabase · RFP_Request · CV_OR"]
  DB7["7. External PRF Schedule\n(STRICTLY READ-ONLY from Portal)\nIR_RFPReq <- IMPORTRANGE(PRF_Outbound_Feed)"]
  DRV["Google Drive\n(Read-Only via DriveApp)\nMulti-Page SOA PDFs"]

  UI <-->|"HTTPS POST/GET JSON"| GAS
  DESK <-->|"Per-PIC Token POST JSON"| GAS
  GAS <--> DB1
  GAS <--> DB2
  GAS <--> DB3
  GAS <--> DB4
  GAS <-->|"Stable In-Place Upsert"| DB5
  GAS -.->|"Read-Only ETL"| DB6
  GAS -.->|"Read-Only Inbound Sync"| DB7
  DB2 -.->|"IMPORTRANGE (Bare Cell)"| DB7
  GAS -.->|"Read-Only Base64 PDF"| DRV
```

### Workbook Inventory & Access Rules

| # | Spreadsheet Name | Spreadsheet ID | Portal Access | Tabs & Role |
| :-: | :--- | :--- | :---: | :--- |
| **1** | **User & Permissions DB** | `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` | Read / Write | `Users` (PBKDF2-SHA256 hashes, per-user module overrides), `AccessLevelDefaults` (5 role templates across **52** permissions, including `online_defer_override`), `Online_Desk_Access` (per-PIC no-login tokens & 4 desk scopes). |
| **2** | **Operational Billing DB (`Utility Bill V2027`)** | `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` | Read / Write | Lean live operational tables: `For_Process` (trimmed via `P2A-01`, Row 1 `=QUERY` + 500-row buffer), `SOA` (self-contained with `Payee`, `Site`, `Is One-Off`, & Contest cols via `P2A-02`), `Online_Payment` (**18 lean cols** via `P2A-05`, unified `Source Fund`), `RFP_Request` (**18 pure-data cols, zero formulas** via `P2A-04`), `CV_OR`, `Online_Replenishment`, `GL_Tracker`, `Online_Borrowed`, `Approval_Requests`, `Special_Rules`, `PRF_Outbound_Feed` (Internal Outbound), `Migrated_Bills_2026`, master tables (`LUT_*`), and upstream site/AI feeds (`IR_SiteSub`, `IR_BillAIRead`). |
| **3** | **Audit & Change Log DB** | `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` | Read / Write | `Audit_Change_Log` (`A:O`, 15 cols, 7–14 day rolling retention + conflict-checked Revert/Remove). |
| **4** | **Historical Archive DB** | `1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc` | Read / Write (On-Demand) | `_Archive_Manifest` + per-year flat zero-formula `Archive_YYYY` tabs (`Archive_2022`..`Archive_2026`, 39 cols with permanent `AccntID` + FNV-1a content hash). |
| **5** | **External Outbound Status DB (Phase 2B — Live)** | `1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA` | Read / Write | `Request_Status_Feed` (`A:N`, 14 ultra-lean columns: `Request ID`, `Account No`, `Year`, `Month`, `Helper`, `Transaction Type`, `RFP Number`, `RFP Date`, `CV Number`, `CV Date`, `Pay Type`, `Pay Date`, `Status`, `Last Updated`) synced live via stable in-place upsert (`opsSyncExternalOutbound`) with **Global Server-Authoritative 1 Final Sync & Update-Only Freeze** (`UBPP_OUTBOUND_FREEZE_STATE_V1` in `PropertiesService`, `opsSetOutboundFreeze` — stops appending new SOAs across all users/auto-syncs while continuing to update existing frozen rows in place, including RFP changes) and audited on-demand via `opsReadExternalOutbound` in the Data Integrity Checker **Outbound Feed** tab (freeze-aware: counts post-freeze SOAs as intentionally skipped rather than missing). |
| **6** | **Legacy 2026 Source (`POWER WATER BILLS`)** | `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc` | **Strictly Read-Only** | Historical source for `Archive_YYYY` ETL and `LUT_*` account/biller seeding. Never written to by the portal. |
| **7** | **External PRF Schedule** | `1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI` | **Strictly Read-Only** | Legacy teammates' online payment & replenishment workbook (kept in parallel during transition until naturally retired by Online Payment Desk). |

---

## 2. End-to-End Operational Bill Lifecycle

```mermaid
flowchart TD
  S1["Site Submission & AI OCR\nIR_SiteSub + IR_BillAIRead -> For_Process (Read-Only)"]
  S2["1. Bill Intake\nSoaProcessingWorkbench\nVerify OCR · Exclude Positive Arrears · Quick Ledger · Duplicate Check"]
  S3["SOA Sheet\nAuthoritative Bill Register\n(Auto-closes Zero Bills, Full Advance & Credit Carryover · Per-SOA Timeline Audit Trail)"]
  CON["SOA Contested Hold\nDedicated Contested Tab in Online Pay & RFP Creation\n(Held out of all payment & RFP queues until Resolved)"]

  L_CHQ["Cheque Lane\nCreate RFP (From SOA)\nSame Developer + Same Payee Lock"]
  L_ONL["Online Pay Lane\nOnline_Payment Sheet\nNon-Destructive Overrides · Deferred (Next Cycle) Hold · Multi-Month Consolidation"]

  DESK1["Online Desk · Tab 1: To Pay Online\nPay-By Cutoff (-2d) · Arrears Backtracking · Mark Paid + Source Fund"]
  DESK2["Online Desk · Tab 2: For RFP\nPaid Online Awaiting RFP · Group by Date Paid / Payee"]
  DESK3["Online Desk · Tab 3: Fund Liquidation & GL\nExpected Date First & Grouped · GL Critical Flags · Tag Replenished"]
  DESK4["Online Desk · Tab 4: Borrowed\nOnline_Borrowed Sheet (Non-SOA Funds · 3-Field Quick Return)"]

  OUT["PRF_Outbound_Feed (Parallel Bridge)\nStable-Row Upsert · Clickable Links · +4 Biz Day Replenish Date"]
  RFP["RFP_Request Sheet\nActive RFPs + Auto-Created Fee SOAs\nApp-Wide Official RFP # Lock · Multi-Page PDF Print\nEdit Details / Add SOA / Remove SOA (-REMOVED History)"]

  CV_CHQ["Record CV & Cheque\nStage: Cheque Released"]
  OR["Encode Official Receipts\nCV_OR Sheet -> Stage: Paid"]
  CV_ONL["Receive CV (Liquidation)\nStage: Paid & Liquidated"]
  REP["Online_Replenishment + GL_Tracker\n2-Level Verification & Accounting Milestone Aging"]

  RPT["Reports & Overview\nOperations Overview · Account Ledger · CV Report (Streetlights)\nOnline Payment Report · Historical Archive (On-Demand)"]

  S1 --> S2 --> S3
  S3 -->|"Contest (soa_contest)"| CON
  CON -->|"Resolve"| S3
  S3 -->|"Pay Method = Cheque"| L_CHQ
  S3 -->|"Pay Method = Online"| L_ONL
  L_ONL -->|"Switch to Cheque"| L_CHQ
  L_ONL --> DESK1 --> DESK2 --> RFP
  L_ONL -->|"Auto-Sync (Parallel)"| OUT
  L_CHQ --> RFP
  RFP -->|"Auto-Sync"| OUT
  RFP -->|"Cheque RFP"| CV_CHQ --> OR
  RFP -->|"Online Liquidation RFP"| CV_ONL
  RFP -->|"Independent of CV"| DESK3 --> REP
  S3 --> RPT
  L_ONL --> RPT
  RFP --> RPT
  OR --> RPT
  REP --> RPT
```

---

## 3. Module-by-Module Workflow & UI/UX Summary

### Stage 1 — Bill Intake, SOA Directory & SOA Contested
- **Bill Intake (`SoaProcessingWorkbench`):** Reads `For_Process` (`=QUERY`, read-only), `LUT_Accnts` autocomplete, `LUT_Dropdown`, and duplicate checks on `Account No + Year + Month + Type`. Compact 2×2 monetary grid: `Current Month Charges`, `Less: Advance / Credit` (`Math.abs` safeguarded so `+` or `-` input always subtracts), `On/Before Due Discount` (auto-computes `Amount Before Due = Current − Discount`), `Past-Due Penalty` (stores Before/After Due amounts when not yet past due via Option A, or auto-creates a separate `Type = Penalties` SOA line when past due), and auto-calculated read-only **`Total Due`** (unlockable via **`SOA Amounts · Admin Total Override`** [`soa_amount_override`, default Administrator only]). Automatically opens the **Prior-Month Arrears** panel whenever OCR detects `Arrears > 0` (with full editable fields: `Month`, `Year`, `Amount`, `Consumption`, shifted `Cycle From`, `Cycle To`, and `Due Date`) plus a prominent **`+ Add Arrears / Prior Month`** button when none is detected. Runs `inspectAccountPriorMonths()` to distinguish **Late-Payment Cutoff** (already paid/in-flight), **Already Encoded Unpaid**, and **Missing Prior Month(s)** with 1-click inline multi-month encoding. Includes Available Advance Credit quick-apply and an instant **`Ledger`** popup button.
- **SOA Directory (`SoaDirectoryView`):** Searchable register with lifecycle status pills (including `Contested`, `Consolidated`, `One-Off`, `Due ≤ 3d / Overdue`), Date Created filter, instant **`Ledger`** popup, full-parity **Edit SOA** modal (shared Arrears/Advances math check, positive-arrear exclusion `Auto-calc`, Available Advance Credit banner, `Set as ₱0 Bill`, live Billing Treatment preview), **Data Integrity Checker** (`Arrears & Advances` tab aligned with `v1.28.0+` rules — clears positive `Arrear` alongside `Total Due → Current Due`, detects leftover positive arrears, checks linked RFP/Online amounts to preserve legacy combined RFPs as informational, and shows prior-month SOA status via `inspectAccountPriorMonths()`), **`Contest` / `Resolve`** actions (`soa_contest`), and plain-number UTF-8 BOM CSV export.
- **SOA Contested (`ContestedSoaPanel` + `setSoaContestedStatus`):** Adds additive `Contest Status`, `Contest Reason`, `Contested Date`, `Contested By` columns to `SOA` and syncs any unpaid `Online_Payment` row to `Contested` / `Pending`. Contested SOAs are automatically excluded from `Create RFP`, `Online Pay` queueing, and Online Desk `1. To Pay Online`, and appear in dedicated **`Contested`** tabs in both **Online Pay** and **RFP Creation**.

### Stage 2 — Online Payment Queue & Online Payment Desk (Built-In + Standalone PWA)
- **Online Pay Workbench (`OnlinePaymentWorkbench`):** Split-pane SOA-to-`Online_Payment` staging with non-destructive overrides, automatic **Older Unpaid Month(s) Not Included** warning when queuing a newer month while a prior unpaid month remains in `Without RFP`, `Switch to Cheque`, `Contested` tab, inline **`Ledger`** popup, and parallel `PRF_Outbound_Feed` sync.
- **Online Payment Desk (`OnlinePaymentDeskApp` + `OnlineDeskMobileView` + `OnlineBorrowedPanel`):**
  - Available both **built into the Main Portal** (governed by 8 granular RBAC modules under `2b. Online Desk (Built-In)`) and as a **Standalone Mobile-Installable PWA** (`online-desk.html`) via Admin-managed per-PIC no-login links (`Online_Desk_Access`).
  - **Default Layout:** Desktop by default on desktop/portal (`ubpp_online_desk_layout_v2`), automatic Mobile View on narrow viewports (`≤ 767px`), with live `Desktop | Mobile` switcher.
  - **4 Tabs:**
    1. **`1. To Pay Online`:** Multi-month consolidation anchored on latest month with prior-month arrears backtracking (`onlineMultiMonth.ts`), `-2d` early pay-by cutoff for MWPV/CSFWD/Teresa Water, grace period badges, flexible collapsible grouping (`Due Date`, `Payee`), `View SOA` + attachment preview (including **Late-Payment Cutoff** prior-month paid notice & **Early-Pay Discount / After-Due Penalty** badges), `Mark Paid` (with Source Fund, actual paid, fees, auto fee-SOA creation), and portal-only Desktop `Export CSV`.
    2. **`2. For RFP`:** Paid online bills awaiting RFP creation, flexible grouping (`Date Paid`, `Payee`), and `Export CSV`.
    3. **`3. Fund Liquidation & GL Tracker`:** `Expected Date & Age` column first, sorted by `Expected Date → Developer → RFP No`, collapsible `Group by Expected Date` (default ON, always starts collapsed), **`Critical` GL Flag** (`Returned`, `Cancelled`, `Not Submitted`, `No GL Status`) + GL Status filter, `Historical GL Entries` timeline modal, `+ Log GL`, `Tag Replenished` with `by <SyncSource>` attribution + confirmation-guarded **`Untag / Revert to Pending`**, and portal-only / Accounting View `Export CSV`.
    4. **`4. Borrowed`:** Tracks non-SOA borrowed funds in **`Online_Borrowed`** (`Code.gs v2.14.0+`) with KPI totals, simplified 3-field **Tag Returned** popup (Date, Amount, Remarks), and compact mobile layout (`Add` button + shrunk 2-pane KPI strip below Search).
  - **4 Per-PIC Access Scopes (`Online_Desk_Access`):**
    - `online_payer` (Tabs 1–2 + Borrowed)
    - `liquidation_gl` (Tab 3 + For RFP + Borrowed)
    - `accounting_view` (**Pending Liquidation only**, View GL & Export CSV enabled, all GL/Paid/Replenished tagging & For RFP/RFP Created KPI cards removed, strictly read-only on backend)
    - `all` (Full PIC access)

### Stage 3 — RFP Creation, Printing, Editing, CV Release, OR & Replenishment
- **Create RFP (`RfpDisbursementWorkbench`):** Strict same-Developer + same-Payee lock, composite **`(Developer + RFP No)`** uniqueness (RFP numbers may repeat across different Developers, never within the same Developer — enforced consistently across batch grouping, `CV_OR` joins, Edit/Transfer, Approvals, Reports, and Print), `SME Type` badges, connected non-bill fee SOAs, live Special Rules print-account preview (`Print Alt Acct` badge & particulars substitution when a biller rule matches), inline **`Ledger`** buttons in both SOA & Online selection tables, `Contested` tab, full-parity **`Encode Paper Bill`** modal (matching Bills Intake on Arrears/Advances math, `Amount Before Due`, duplicate detection, advance credit apply, `One-Off`, and auto-closing Zero Bills out of RFP batching), **Data Integrity Checker** (`Arrears & Advances` Backfill tab), and Pre-RFP Print Lockout (`pendingRfpLock.ts`).
- **Multi-Page PDF Printing (`RfpPrintableModal` + `pdfPageRenderer.ts`):** Letter Portrait 2-up Smart Print packing (Cover Slip, Summary with persistent `Checked By`, 12-Month Account Ledgers with **numbers-only** amounts and optional `Include Non-Bill Ledger` toggle), followed by full-page rasterized multi-page Drive PDF attachments (`opsFetchDriveFileBase64` + `pdfjs-dist`). Honors active **`RFP_PRINT_USE_ALT_ACCOUNT`** Special Rules (seeded with **Bocaue Water District**, `RULE-BWD-ALT-ACCT`) across all RFP print surfaces (Cover Slip particulars, Multi-Account Summary table, 12-Month Account Ledger headers, and Attached SOA Bill labels) while keeping primary `AccountNo` internally for ledger history joins and duplicate checks.
- **Edit RFP (`RfpEditModal` — 3 Granular Mods):** `rfp_edit_data`, `rfp_add_soa`, `rfp_remove_soa` (non-destructive `-REMOVED` audit trail).
- **CV & Releases / OR / Replenishment:** Inline **`Ledger`** button inside every expanded CV & Releases account card; CV Encoding modal auto-focuses `CV Number` with strict 4-stop `Tab`/`Shift+Tab` navigation (`CV Number` → `CV Date` → `Date Received` → `Record CV`, skipping optional Cheque/Cancel controls while keeping them mouse-clickable); Cheque RFPs flow `Record CV & Cheque → Encode OR (CV_OR) → Paid`; Online Liquidation RFPs flow `Receive CV → Paid & Liquidated` independently of `Online_Replenishment`. Includes tracked temporary workbench tools **`Backfill Online RFPs`** (`OnlinePaymentRfpBackfillModal`, with multi-month fee deduplication in `onlinePaymentBackfillService.ts` so `Tx/Transfer Fee` is never duplicated across months of the same account in the same RFP), **`Advance RFPs`** (`PendingAdvanceRfpModal` + `advanceRfpMigrationService.ts`, scanning active Pending CV/OR RFPs matching `ADV`/`advance` and atomically moving selected rows into standard Advance Payment Processing with `-ADV` RFP/CV, `Pay Type = ADVANCE`, `Paid`, and `CV_OR = ADVANCE`), and **`Force ADV / Zero Bill [TEMP]`** (`ForceRfpAdvOrZeroModal`, gated by dedicated RBAC mod **`CV & Releases · Force ADV / Zero Bill [TEMP]` (`rfp_force_adv_zero`)**, default Administrator only, allowing row-selected Pending CV/OR RFPs to be forced through Advance Payment Processing or Zero Bill auto-close).

### Stage 4 — Master Data, Reports & Multi-Year Archive
- **Master Data (`AccountsBillersView`):** Effective-dated `LUT_Accnts` (`AccntID`), `LUT_AccntUsage`, `LUT_AccntStatus`, `LUT_Billers`, linked via `accountEquivalenceMap`.
- **Reports Dropdown (`ReportsView` — 5 Reports, each with its own `ModuleKey`):**
  1. **`Account Ledger` (`reports`):** 12-month corporate ledger with numbers-only amounts (eliminating PDF/Excel `?` currency glyphs), optional on-demand Archive Years, Print, and plain-number UTF-8 BOM CSV export.
  2. **`CV Report` (`cv_report`):** Streetlight-only multi-month matrix (`From–To`), 10 pinned master columns + 5 repeating monthly columns, Snap-to-Cycle, CSV export.
  3. **`HART Report` (`hart_report`):** All-accounts multi-month matrix (`From–To`, Power & Water, all SME types) with 13 master columns (`Service ID No.`, `CAN`, `Company Name`, `Type`, `Project`, `Service Rate`, `SME Type`, `Provider`, `Blk & Lot`, `Service Address`, `Account Status`, `Date Active`, `Date Inactive`) + 9 repeating per-month columns (`Pay type`, `Amount Paid`, `Consumption`, `RFP No.`, `RFP Date`, `From`, `To`, `Due Date`, `CV Date`), on-demand Archive Years, Snap-to-Cycle, pagination, and plain-number UTF-8 BOM CSV export.
  4. **`Online Payment Report` (`online_report`):** Compares **Original SOA** (`SOA.Total Due`, `Amount Before Due`, plus `Online_Payment` queued override if different) → **Actual Paid** (`Actual Amount Paid`, `Before Due` match detection, `Tx/Transfer Fees`, `Total Paid`) → **In RFP** (`RFP Amount` + connected fee RFP rows + Paid↔RFP variance badges & row highlight), with **Amount Match / Audit** filter (`Any Variance`, `Actual Paid ≠ In RFP`, `Original SOA ≠ Actual Paid`, `Original SOA ≠ In RFP`, `Matched Before Due`, `Migrated Only`), Date Basis & Date Range, Status, Source Fund, Developer, Payee, and Search filters, 6-card KPI strip, Source Fund breakdown, compact **Non-SOA Borrowed Funds Summary** strip (`Online_Borrowed`), Print, and plain-number CSV export.
  5. **`Historical Archive` (`historical_archive`):** On-demand reader for `Archive_2022`..`Archive_2026`.
- **Quick Printable Ledger Popup (`AccountLedgerPopupModal`):** Reusable 12-month printable-style ledger overlay available across **Bill Intake**, **SOA Directory**, **Online Pay**, **RFP Creation**, and **CV & Releases**. Subscribes to background `Migrated_Bills_2026` hydration (`subscribeBillingSnapshotUpdates`) so ledgers populate immediately without needing to open Reports first, and renders cleanly in **Classic Slate Light/Dark** and **Warm Studio Light/Dark** while enforcing pure white corporate paper under `@media print`.

### Stage 5 — Performance, Caching, Security & RBAC
- **O(1) WeakMap Ledger Index (`v1.24.4`):** `getOrBuildLedgerSnapshotIndex()` in `billingService.ts` indexes `migratedAll`, `soaAll`, `rfpAll`, `onlinePaymentRows`, `cvOrAll`, and `rfpAccountCountByRfpNo` once per snapshot (~2–4 ms) — making Quick Ledger Popups, Multi-Account Printable RFPs, Bill Intake, and Reports ~50× faster (`< 1 ms` per account).
- **Universal Alt-Account & Linked-Account Search (`v1.29.3` / `Code.gs v2.17.7`) + Portal-Wide Smart Search Engine & File-Explorer Global Search (`v1.29.7`):** A `WeakMap`-cached search index (`getAccountSearchText`, `matchesAccountAwareQuery`, `matchesAccountAwareTokens`, `expandQueryWithEquivalentAccounts`, and `matchesAccountAltMap` in `billingService.ts`) backed by `src/utils/smartSearch.ts` (`compileSmartSearchCached`, `matchesSmartSearch`, `normalizeSmartSearchPaste`, `SMART_SEARCH_CHEATSHEET`) resolves every account's `AccntID`, primary `AccountNo`, `AccountNoAlt` (CAN), historical/linked account numbers, and punctuation-stripped compact forms (`1234-5678` ↔ `12345678`) while supporting **Tier 1 + Tier 2 Smart Search operators** across **Global Search (`ExpGlobalSearchBar`, `Ctrl + K`)** and **all 16+ multi-record workbench search bars**: Contains (default), `AND` / exact `"phrases"`, Multi-Account / `OR` (commas, semicolons, `|`, `OR`, and Excel multi-line column paste normalization), Exclusion (`-word`, `!word`, `NOT`), Presence flags (`HAS`/`NO`/`MISSING`/`WITHOUT` for `rfp`, `cv`, `or`, `link`, `arrear`, `online`, `paid`, `deferred`, `contested`, `can`, `fee`), Amount comparisons (`<`, `<=`, `>`, `>=`, `min..max`), Due-Date urgency (`overdue`, `due:today`, `due:week`, `due:Nd`), and Field prefixes (`dev:`, `biller:`/`payee:`, `site:`, `month:`, `year:`, `rfp:`, `cv:`, `status:`, `type:`, `sme:`, `acc:`/`can:`, `fund:`, `ref:`). In the Experimental shell, `ExpGlobalSearchBar` provides an instant, RBAC-filtered, file-explorer-style live dropdown across Accounts, Bill Intake, SOAs, Online Pay, and RFPs & CVs with quick **Ledger** & **Timeline** triggers and a compact **`?` Cheat-Sheet** toggle (zero new RBAC mods, zero `Code.gs` changes).
- **Whole-Stack Multi-Month Paid Online Tagging, Lifecycle Propagation & Historical Backfill (`v1.29.4`–`v1.29.5` / `Code.gs v2.17.8`):** Online Payment Desk builds multi-month account stacks across all queued `Online_Payment` rows *before* applying Developer/Search filters (including equivalent/renamed accounts via `accountAltMap`), maps every row in the stack to its consolidated entry, and tags **every older stacked row** as `Paid Online (Consolidated into <Month Year>)` (keeping `Actual Amount Paid` blank so `For RFP` / Liquidation RFP / KPI sums never double-count) while updating `cells.CoveredPeriods` optimistically. Downstream, `billingService.ts` propagates `RFP Created (Consolidated into ...)` on Online Liquidation RFP creation, `Paid & Liquidated (Consolidated into ...)` on CV release, and restores `Paid Online (Consolidated into ...)` on RFP cancellation — and resolves parent payment / RFP / CV status across `SOA Directory`, `SoaLifecycleModal`, `Bill Intake` prior-month checks, `DataIntegrityModal`, and the External Outbound `Request_Status_Feed`. For previously processed historical stacks, `v1.29.5` adds a **`Stacked / Consolidated Online`** tab inside `OnlinePaymentRfpBackfillModal` (launchable from **Online Pay → `Backfill Stacked`**, **SOA Directory → `Backfill Online RFPs`**, and **RFP & CV Releasing → `Backfill Online RFPs`**) backed by `scanStackedOnlineBackfillCandidates` / `applyStackedOnlineBackfill` (zero `Code.gs` changes; uses chunked `opsBatchUpdateRows` with `Audit_Change_Log` auditing, high-confidence auto-selection for legacy consolidated upgrades & `CoveredPeriods` siblings, manual review with Arrears/Paid match diagnostics for older pending rows, optional parent `CoveredPeriods` sync, and automatic silent Outbound Feed refresh). Also fixes standalone `deskMarkPaidOnline` audit logging in `Code.gs v2.17.8` (`batchRes._auditItems`).
- **Multi-Layer Caching & Write Performance (`v1.28.3` / `Code.gs v2.17.4`):**
  - **Optimistic Post-Write Patching (Zero Blocking 2nd POST):** SOA Intake, Online Payment, Create RFP, CV Receiving, OR Encoding, Cancel RFP, and Online Payment Desk (`Mark Paid`, `Log GL`, `Tag/Revert Replenished`) all patch in-memory state immediately after the write succeeds instead of blocking on a full 6-tab `forceRefresh` reload; Save & Print runs PRF outbound sync non-blocking (with `afterprint` follow-up).
  - **Batched Writes & Trimmed Reads:** Multi-line SOA Intake (primary bill + prior-month arrears + past-due penalty) and Portal Online Desk `Mark Paid + Fee SOAs` commit in a single atomic POST (`opsBatchAppendRows` / `opsMultiWrite`), `linkSheets` only requests `getRichTextValues()` on `For_Process` and `SOA`, and `fetchPortalOnlineDeskWorkspace` reads `Online_Borrowed` once inside `opsReadMultiple`.
  - **Safe `Code.gs v2.17.4` Write Fast-Paths:** Operational writes pass `headerRowIndex: 1` (single-row header read in `resolveHeaders_`), `batchUpdateOperationalRows_` auto-skips `getFormulas()` on Phase 2A-cleaned `RFP_Request` (no `Bill Code`/`RFP Code`), and `appendAuditLogsSafe_` uses direct `getSheetByName('Audit_Change_Log')` with no live-write header sync or inline lazy pruning — keeping `Audit_Change_Log` **100% real-time** *(optional Tier 3A buffered audit queue kept as a future roadmap plan)*.
  - **Read Caching:** `45s` client snapshot cache + in-flight dedup + `snapshotBus.ts` live badges; session cache for `Migrated_Bills_2026`; `300s` server chunked `ScriptCache` for slow-changing lookup tabs; `24` lock-free read-only actions in `Code.gs`.
- **Change Approvals Safeguard (`ApprovalsView` + `Approval_Requests` sheet, `v1.24.8`):** Guarded mutations (**SOA Edit**, **RFP Edit Details / Add SOA / Remove SOA**, **RFP Cancellation**, and **RFP Transfer**) require approval unless the user holds **`Approvals · Direct Edit & Cancel (No Approval Needed)` (`bypass_approval`)**. Users without bypass submit a `Pending` request with full Before → After diff and JSON payload; Approvers holding **`Approvals · Review & Approve` (`approval_queue`)** see a live pending badge in the top-bar **`Approvals`** tab and can **Approve & Execute** (auto-running the exact change against the latest live sheet state with conflict-checked `Pending` status verification) or **Reject** with remarks. Requesters can track or **Withdraw** their own pending requests.
- **Special Rules Engine & Admin Rules Registry (`SpecialRulesAdminPanel` + `specialRulesEngine.ts` + `Special_Rules` sheet, `v1.25.0`):** Admin Console → **Rules & Governance → Special Rules** centralizes both **Configurable Biller & Print Rules** (persisted in `Utility Bill V2027!Special_Rules` via `opsReadSheet`/`opsAppendRow`/`opsUpdateRow`/`opsDeleteRow` with automatic `Audit_Change_Log` auditing, seeded out-of-the-box with `RULE-BWD-ALT-ACCT` for **Bocaue Water District** to use `LUT_Accnts.AccountNoAlt` on all RFP print files, plus live `LUT_Accnts` alt-account coverage metrics) and a searchable, category-filterable **Built-In System & Processing Rules** registry documenting all 14 portal-wide operational, print, and governance rules. Governed by 2 granular RBAC mods: **`Admin · Special Rules (View)` (`special_rules_view`)** and **`Admin · Special Rules (Manage)` (`special_rules_manage`)**.
- **Phase 2A Lean Schema & Phase 2B Split Outbound Bridge (`Phase2SchemaOutboundPanel` + `Code.gs v2.17.6`, Executed Live `2026-12-21`):** Admin Console → **Data & Migration → Lean Schema & Outbound** manages live workbook health inspection, independent Internal (`PRF_Outbound_Feed`) & External (`1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA!Request_Status_Feed`, 14 cols) outbound toggles + copy-ready Submission System `IMPORTRANGE`/`XLOOKUP` formulas, **Global Update-Only Cutover Lock (`1 Final Sync & Stop New SOAs` / `Unlock`)** stored server-side in `PropertiesService` (`UBPP_OUTBOUND_FREEZE_STATE_V1`) so no user or auto-sync appends new SOAs after the final sync while existing rows continue receiving live in-place updates (with 2-pass fallback matching across RFP cancellations/re-creations), and executed Phase 2A live slimming (`For_Process` blank grid trim with 500-row formula buffer, `SOA` self-contained `Payee`/`Site`/`Is One-Off` backfill across 478 rows, `RFP_Request` slimmed to 18 pure-data zero-formula cols, `Online_Payment` slimmed to 18 cols with 20 `Channel / Source Fund` entries merged into `Source Fund`, and `One-Off / Unregistered Account` support in SOA Intake & Directory). Pre-slim backup saved as `Utility Bill V2027 - Backup 2026Dec22 Pre Slimdown`.
- **Parallel-User Concurrency Protection & Auto-Refresh (`concurrencyService.ts` + `Code.gs v2.17.6`, `v1.27.0`–`v1.29.2`):**
  - **Layer 1 (Server-Side `ScriptLock` Hard Uniqueness Guards):** `runConcurrencyGuards_()` runs atomically inside `ScriptLock` before any write on `opsAppendRow`, `opsBatchAppendRows`, and `opsMultiWrite` — rejecting duplicate active `SOA` appends (single or batched `items`: `SOA ID` and `Account No + Year + Month + Type`), duplicate `Online_Payment` queues, duplicate active `(Developer + RFP No)` combinations, already-RFP'd `Request ID`s, and already-`RFP Created` `Online_Payment` rows with structured `CONFLICT:` errors that auto-refresh the conflicting user's workspace.
  - **Layer 2 (Zero-Sheet-Write `CacheService` Soft-Locks + Data Version Auto-Refresh):** 4 endpoints (`opsLockList` [lock-free], `opsLockAcquire`, `opsLockRelease`, `opsLockForceRelease`) maintain 12-min TTL claims in `ScriptCache` (`ubpp_soft_locks_v1`), rendering live **`In use by [User]`** / **`Printing · [User]`** badges across **Bills Intake** (`For_Process`) and **Create RFP** (`From SOA`, `From Online Payment`, and **Pre-RFP Print View**). Alongside locks, `Code.gs v2.17.2+` returns lightweight `ScriptCache` `dataVersions` counters (`ubpp_data_rev_v1`: `soa`, `onlinePayment`, `rfp`) bumped automatically on every write — allowing both **Bills Intake** and **Create RFP** to silently auto-refresh their queues every 30s and on browser tab return (`visibilitychange`) with **zero sheet reads when nothing changed**, preserving in-progress form edits / valid `selectedLines` while clearing items already encoded or RFP'd by another user. Governed by 1 RBAC mod: **`Concurrency · Force Unlock` (`concurrency_force_unlock`)** (default ON for Administrator, Sub-Administrator, Supervisor; audited to `Audit_Change_Log`).
- **Auth & RBAC (`52` Modules across `7` Tab Groups):** User-List-Only login (`Users` sheet, PBKDF2-SHA256 `100,000` iterations), 5 Access Level defaults + per-user overrides, `ConfirmModal` on mutations, and site-wide `Audit_Change_Log` with conflict-checked revert.
- **Unified Smart Date Inputs (`NumericDateInput` + `billingUi.ts`, `v1.25.3`):** 100% of date inputs across both the Main Portal and Online Payment Desk (including filter bars, modals, Online Report, Backfill, RFP Edit, and Borrowed Funds) use one unified `MM-DD-YYYY` component storing canonical `YYYY-MM-DD`, featuring live auto-hyphen formatting while typing, shorthand parsing (`MMDD`, `M/D`, `MMDDYY`, `t`/`today`), strict calendar validation, keyboard shortcuts (`T` for Today, `↑`/`↓` to step ±1 day, `Enter` to normalize), inline 1-click Clear (`×`), and a built-in native Calendar picker button.
- **Distribution & Optional Packaging:** Deployed as a zero-install Web App / PWA on GitHub Pages (`index.html` + `online-desk.html`). A lightweight **Tauri v2 Windows `.exe`** (~6–10 MB via GitHub Actions, optional Live-URL auto-updating mode) was verified and remains available as an optional future packaging path if native desktop distribution is ever needed.
- **Experimental UI v2 (`src/experimental/`, Opt-In):** Isolated, code-split alternative UI (`11.96 kB` gzipped) selectable from **Appearance → View Type (`Original | Experimental`)** or the Account menu, with 1-click **Return to Original View**. Features a collapsible desktop sidebar + responsive mobile drawer using the authentic `<PortalLogo />`, grouped operational navigation (`Bill Intake`, `Create RFP` | `Online Pay`, `Online Payment Desk` | `SOA Directory`, `RFP Directory` | `Reports`, plus separated `Administration → Admin Console`), task-oriented Operations Overview, paginated SOA Directory & Online Pay tables, streamlined top panels, and complete Light & Dark Mode tokens — reusing 100% of existing production business logic, RBAC, and API contracts.

---

## 4. Complete UI/UX Feature & Button View Map

| Area / Top-Bar View | Sub-Tabs & Views | Key Action Buttons & Modal Views |
| :--- | :--- | :--- |
| **0. Sign-In (`LoginView`)** | Portal Sign-In, First-Run Admin Bootstrap | `Sign In`, `Light / Dark` toggle, `Classic / Warm Studio` theme toggle, `Install PWA` |
| **1. Overview (`OperationsOverviewView`)** | Executive KPI Dashboard, Pipeline Funnel, Urgent Due Strip | `Refresh`, Quick-jump cards to Intake / Online Pay / RFP / CV & Releases |
| **2. Bill Intake (`SoaProcessingWorkbench`)** | `For_Process` Queue + Verification Form | `Ledger` popup, `+ Add Arrears / Prior Month` panel, `Apply Available Credit`, `Set as ₱0 Bill`, `Admin Total Override` unlock, `Save SOA` |
| **3. SOA Directory (`SoaDirectoryView`)** | `All`, `Active`, `Due ≤ 3d / Overdue`, `Migrated`, `Fresh 2027` | `View` modal, `Ledger` popup, `Edit` SOA modal, `Contest / Resolve`, `Integrity` (`DataIntegrityModal`), `Backfill Online RFPs` (`OnlinePaymentRfpBackfillModal`), `Export CSV`, `Sync` |
| **4. Online Pay (`OnlinePaymentWorkbench`)** | `Queue / Active`, `Deferred`, `Contested` | `Queue for Online`, `Switch to Cheque`, `Override Amount/Due`, `Defer SOA`, `Ledger` popup, `Backfill Stacked` (`OnlinePaymentRfpBackfillModal`), `Sync PRF Outbound` |
| **5. Online Desk (Built-In & Standalone PWA)** | `1. To Pay Online`, `2. For RFP`, `3. Fund Liquidation & GL Tracker`, `4. Borrowed` | `Desktop \| Mobile` toggle, `View SOA`, `Mark Paid`, `Ledger`, `+ Log GL`, `History` (GL Timeline), `Tag Replenished` / `Untag`, `Add Borrowed`, `Tag Returned`, `Export CSV` |
| **6. Create RFP (`RfpDisbursementWorkbench`)** | `From SOA`, `From Online Payment`, `Contested` | `Encode Paper Bill`, `Ledger` popup, `Print Preview` (`RfpPrintableModal` + Multi-Page PDF), `Create RFP`, `Data Integrity` |
| **7. CV & Releases (`RfpTrackerView` / `CvReleaseWorkbench`)** | `Active RFPs`, `Pending CV/OR`, `Replenishment`, `Cancelled` | `Print RFP`, `Edit RFP` (`RfpEditModal`: Edit Details / Add SOA / Remove SOA), `Transfer RFP`, `Cancel RFP`, `Record CV & Cheque`, `Encode OR`, `Receive CV`, `Advance RFPs` (`PendingAdvanceRfpModal`), `Force ADV / Zero Bill [TEMP]` (`ForceRfpAdvOrZeroModal`, `rfp_force_adv_zero`), `Ledger` popup inside account cards |
| **8. Approvals (`ApprovalsView`)** | `Pending`, `Approved`, `Rejected / Withdrawn` | `Approve & Execute`, `Reject` (with remarks), `Withdraw` (own requests), Before → After diff inspector |
| **9. Reports (`ReportsView`)** | `Account Ledger`, `CV Report (Streetlights)`, `Online Payment Report`, `Historical Archive` | `Include Archive Years`, `Include Non-Bill`, `Snap-to-Cycle`, `Amount Match / Audit` filter, `Print`, `Export CSV` |
| **10. Master Data (`AccountsBillersView`)** | `Accounts (LUT_Accnts)`, `Billers (LUT_Billers)` | `Add / Edit Account`, `Alt Account & Linked History`, `Add / Edit Biller` |
| **11. Admin Console (`AdminConsoleView`)** | `Users & Access`, `Role Defaults`, `Online Desk Links`, `Special Rules`, `Lean Schema & Outbound`, `Audit Log`, `Migration & Tools` | `Create / Edit User`, `Reset Password`, `Manage PIC Links`, `Add / Edit Special Rule`, `Revert Audit Entry`, `Archive ETL`, `Force Unlock` |
