# Antigravity Synchronization Manifest (AI Studio → GitHub)

> **Purpose:** Keep this file synced to GitHub so **Antigravity** can immediately read the current architecture, spreadsheet boundaries, verified operational schemas, authentication rules, completed milestones, and pending handoff tasks from Google AI Studio without re-discovering context.

- **Project Name:** Utility Bills Processing Portal
- **Current Version:** `v1.8.4` (Legacy 2026 Historical Migration Pipeline & Isolated Emergency Wipe Safeguard + `Code.gs v2.6.3` on top of `v1.8.3` Print Isolation, `v1.8.2` Dates/3-Part RFP/Online Receipt Popup/Smart Print & `v1.8.0` Phase 2C/Reports/Change Log)
- **Last Updated (AI Studio):** `2026-12-11`
- **Frontend Stack:** React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Firebase Auth (Google OAuth)
- **GitHub Sync & Hosting Status:** Live on GitHub Pages (`https://las-pwg.github.io/Utility-Bill-Processing-Portal/`)

---

## 1. Multi-Spreadsheet Database Architecture

> **Strict Architectural Isolation:**
> Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` is dedicated **exclusively to the User & Permissions Database** (`Users` and `AccessLevelDefaults`). Operational utility billing data lives strictly in `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` (`Utility Bill V2027`). Site-wide user change logs live strictly in the dedicated 3rd Audit Log spreadsheet `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` (`Audit_Change_Log`). Legacy 2026 source file `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc` is **strictly read-only** for historical migration into `Migrated_Bills_2025` only (`LUT_Accnts` excluded). All spreadsheets are isolated by strict per-action-group spreadsheet ID allowlists in the unified `Code.gs v2.6.3` deployment.

- **User DB Google Spreadsheet ID:** `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`
  - **Tabs:** `Users` (`A:M`), `AccessLevelDefaults` (`A:D`)
  - **Status:** Initialized, deployed, and verified end-to-end
- **Operational Billing Spreadsheet ID (`Utility Bill V2027`):** `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`
  - **Verified Live Workbook Tabs (13 Tabs Total):** `For_Process` (50,500×19), `SOA` (6×16), `RFP_Request` (1,000×31), `Online_Payment` (2×15), `CV_OR` (1×6), `Migrated_Bills_2025` (**4,941** flat historical rows committed live — 34-col zero-formula schema), `LUT_Accnts` (1×15), `LUT_AccntStatus` (1×3), `LUT_AccntUsage` (1×4), `LUT_Dropdown` (verified `A:I` + `K:O` `RFP Format`, `EBanking Remark`, `Ebanking Name`, `EBanking Account`), `LUT_Sites` (97×3), `IR_BillAIRead` (323×22), `IR_SiteSub` (347×14)
  - **Active Phase 2 Read/Write Tabs:** `For_Process` (read-only), `SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`, `Migrated_Bills_2025` (archive commit/wipe actions only), `LUT_Accnts`, `LUT_AccntUsage`, `LUT_Sites`, `LUT_Dropdown`, `IR_SiteSub`
- **Dedicated Audit & Change Log Spreadsheet ID (Active — `Code.gs v2.6.3`):** `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`
  - **Tab:** `Audit_Change_Log` (`A:O`, 15 columns, 7–14 day rolling retention with daily O(1) batched pruning)
  - **Status:** Built & hardened end-to-end (`Code.gs v2.6.3`, `auditLogService.ts`, `ChangeLogView.tsx`); awaits user republishing `Code.gs v2.6.3` (portal works safely with zero-downtime fallback until republished).
- **Legacy 2026 Source Workbook (STRICTLY READ-ONLY):** `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc`
  - **Tabs Inspected:** `RFP_Request`, `CV_OR`, `Data base` (monthly reconciliation checksum only; `LUT_Accnts` migration explicitly excluded)
  - **Unified Apps Script Bridge:** `scripts/google-apps-script/Code.gs` (`v2.6.3`, same `VITE_APPS_SCRIPT_URL` `/exec` endpoint) with 3-spreadsheet strict isolation, Read-Only Legacy 2026 Source Discovery (`opsInspectLegacySource`), Stage 2 Dry-Run Staging (`opsRunLegacyMigrationDryRun` with `EQUAL_SPLIT` / `PRIMARY_ACCOUNT` non-SOA extra-charge allocation & flattened `CV_OR`), Stage 4 Atomic Commit (`opsCommitLegacyMigration` with auto-rollback), hard-pinned Isolated Emergency Wipe Safeguard (`opsClearMigratedArchive` targeting `Migrated_Bills_2025` only with `"CLEAR MIGRATED"` phrase + `MIGRATION_RESET` audit log), atomic single-lock `opsMultiWrite`, 2×–3× faster blank-link skip on `readOperationalSheet_`, batched 300s lookup `ScriptCache`, row-identity verification, safe additive header sync, read-only tab guards, and conflict-checked audit revert.
- **Connection Modes Supported:**
  1. `apps_script` *(Default when `VITE_APPS_SCRIPT_URL` is configured)*: Unified `Code.gs` v2.6.3 serving User DB (`syncAll` + CRUD), Operational Billing DB (`ops*` actions + legacy migration/safeguard), and Dedicated Change Log DB (`audit*` actions) under one `/exec` URL.
  2. `sheets_oauth`: Direct Google Sheets API v4 using `values:batchGet` (unbounded `!A1:AZ`) and Firebase Auth (`https://www.googleapis.com/auth/spreadsheets`, in-memory token cache).

### Verified Live Operational Schemas (`Utility Bill V2027`)

#### 1. `For_Process` (`A:S`, 19 Columns — STRICTLY READ-ONLY `=QUERY` in `A1`)
> **Important:** `For_Process` is generated by a `=QUERY(...)` formula in `A1` and has drag-down formulas down to row 50,500 (`F: Bill Year`, `G: AccountNo`, `J: Developer`). **Never write to or delete rows from `For_Process`.** `Code.gs` v2.3.0 trims reads to populated rows via `TextFinder` on `A:E`.

| Col | Header | Formula? | Notes |
| :---: | :--- | :---: | :--- |
| A | `Request ID` | No (`=QUERY` output) | Web app submission ID (`REQ-YYYYMMDD-XXXX`) |
| B | `Account Number` | No | Composite key `{AccountNo}_{Site}_{Payee}` |
| C | `Drive Folder Link` | No | Clickable Drive URL / Smart Chip (extracted via RichText) |
| D | `Submitted At` | No | Submission timestamp (mapped to **Date Submitted** across `For_Process` and `SOA`) |
| E | **`Bill Month`** | No | **Authoritative SOA Month** (normalized to full month name; left blank if `UNREADABLE`) |
| F | **`Bill Year`** | **YES** | **Authoritative SOA Year** (4-digit year; left blank if `UNREADABLE`) |
| G | `AccountNo` | **YES** | Extracted clean account number |
| H | `Site` | No | Site code |
| I | `Payee` | No | Utility biller/payee |
| J | `Developer` | **YES** | Lookup from `LUT_Sites` |
| K–S | `Cycle From`, `Cycle To`, `AI Due Date`, `Grace Period`, `Consumption`, `Arrears`, `Current Amount`, `Total Amount`, `Amount Before Due` | No | AI OCR billing fields (`UNREADABLE` / `NOT ON BILL` cleared to blank when prefilling SOA) |

> **For_Process UI Display:** Queue cards and the review header show `recommendedPayType` (Pay Method from `LUT_Dropdown H:I`) and `Date Submitted` (Col D) alongside unreadable/math warnings.

#### 2. `SOA` (`A:P`, 16 Live Columns — Header-Mapped + Dedicated **SOA** Directory Tab)
- **Live Headers (`A:P`):** `SOA ID`, `Type`, `Year`, `Month`, `Account No`, `Link`, `Developer`, `From`, `To`, `Due Date`, `Grace Period`, `Consumption`, `Arrear`, `Current Due`, `Amount Before Due`, `Total Due`.
- **Payee, Site & Date Submitted Resolution:** Because the live `SOA` sheet currently has 16 columns without dedicated `Payee`, `Site`, or `Date Submitted` columns (and `LUT_Accnts` currently has 0 data rows), the portal resolves and backfills `SOA.payee`, `SOA.site`, and `SOA.dateSubmitted` cleanly from `SOA` (if columns are added later) → `IR_SiteSub` (`Request ID` / `Account Number` → `Biller`, `Site`, `Submitted At`) → `Online_Payment` (`SOA ID` → `Payee`) → `For_Process` (`Request ID` / `AccountNo`) → `LUT_Accnts`.
- **Dedicated `SOA` Tab (`src/components/SoaDirectoryView.tsx`, route `soa_directory`):** Searchable, filterable view & edit directory of all `SOA` rows (read-only for `viewer`). Table removes `Row` and `SOA ID` columns, pins `Account No` sticky-left and `Actions` sticky-right, arranges columns as `Account No`, `Period`, `Type`, `Payee`, `Site`, `Developer`, `Date Submitted`, `Due Date`, `Pay Method`, `Total Due`, `Status`, `Scan`, `Actions`, defaults to sorting by **`Due Date → Payee → Developer → Pay Method`**, includes a `Due ≤ 3d / Overdue` filter pill + urgency badges, **Export CSV**, and `← Prev`/`Next →` modal stepping.
- **Optional Fields:** `Site`, `Date Submitted`, `Grace Period`, `Arrear`, `Amount Before Due`, `Link`.
- **Transaction Types:** Dynamically sourced from **`LUT_Dropdown` Column A** (`Bills`, `Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`, `SD Update`, `LBC`, `Cancel`). Cancelling an SOA sets `Type = 'Cancel'` (matching `LUT_Dropdown!A` verbatim; `isCancelledSoaType()` recognizes both `Cancel` and `Cancelled`).

#### 3. `Online_Payment` (`A:O`, 15 Live Columns — Non-Destructive Overrides, Temp Sorters & Collapsible Left Pane)
- **Live Headers (`A:O`):** `SOA ID`, `Type`, `Year`, `Month`, `Account No`, `Payee`, `Developer`, `Due Date`, `Amount Before Due`, `Total Due`, `Pay Type`, `Link`, `Status`, `Date Added`, `Added By`.
- **Left Pane:** Active non-cancelled SOAs with no active `RFP_Request`, tagged with their suggested Pay Type (`LUT_Dropdown H:I`) and due-date urgency pills, sorted by Pay Type (`Online` / `Online - GCash to Site` first, then alphabetical → Payee → Developer), auto-filtered to `Online` by default, with a collapsible toggle (`PanelLeftClose` / `Show Un-RFP'd SOAs`) and an **`Inspect / Override`** modal (`ScannedBillViewer` + full SOA details + pre-posting overrides + `← Prev`/`Next →` stepping).
- **Right Pane & Non-Destructive Overwrites:** Table hides `Row (#)` and `SOA ID` columns, pins `Account No` sticky-left and `Actions` sticky-right, includes `All` / `Due ≤ 3d / Overdue` / `Overridden` quick filter pills, **Export CSV**, and view-only **Temporary In-Memory Sorters** (`Temp Sort` dropdown + clickable column headers without modifying Google Sheet order). Users can overwrite **Total Due**, **Due Date**, **Amount Before Due**, **Pay Type**, and **Status** pre-posting (in **Inspect / Override**) or post-posting (via row **Edit** calling `opsUpdateRow` strictly on `Online_Payment`, with `← Prev`/`Next →` stepping); the original `SOA` record is never modified, and modified rows display an **Overridden** badge comparing against the linked `SOA` record.

#### 4. Other Verified Tabs
- **`RFP_Request` (`A:AE` + trailing `Date Received`, 31+ cols, 1,000 formula rows):** `Request ID`, `Account_No`, `Year`, `Month`, `Transaction Type`, `Account Status`, `Biller`, `Site`, `Developer`, `Type`, `Submitted`, `Link`, `View`, `Date From`, `Date To`, `Due Date`, `Consumption`, `Pay Type`, `RFP No`, `RFP Date`, `RFP Amount`, `RFP Cancel`, `RFP Status`, `Bill Code`, `RFP Code`, `CV Number`, `CV Date`, `Payment Date`, `Expected Ebanking`, `Duplicate`, `Multiple`, plus trailing `Date Received` (auto-appended non-destructively via `Code.gs` `syncMissingHeaders_` on CV receiving). Duplicate and RFP-tag checks ignore rows cancelled via either `RFP Cancel` (Col V) or `RFP Status` (Col W).
- **`CV_OR` (`A:F`, 6 cols):** `Developer`, `RFP No`, `CV No`, `CV Date`, `Receipt Type`, `Receipt Date`.
- **`LUT_Dropdown` (`A:O`):** Col A `Transaction Type` (includes `Cancel`), Col F `Bill Months` (`January`..`December`), Col H `Biller` → Col I `Suggested Pay Type` (`Online`, `Cheque`, `Cheque-URGENT`, `Online - GCash to Site`), plus verified Columns `K:O`: **`RFP Format`** (3 Particulars templates for `SME COMPANY USE ELECTRICITY`, `SME COMPANY USE WATER`, and `SME STREETLIGHTS` with `[YEAR][MONTH]` & `ACCOUNT NUMBER:` tokens) and **`EBanking Remark` / `Ebanking Name` / `EBanking Account`** (`EO Funds` → `JONATHAN MERQUIADO` / `6583922148520`, `ELouie Payroll` → `LOUIE SARMIENTO` / `6583796473690`; UI displays and stores the **Account Name** rather than the alias, with backward-compatible lookup resolution).
- **`LUT_Sites` (`A:C`, 96 rows):** Col A `SiteCode`, Col B `SiteName` (empty), Col C `Developer` (`TNADC`, `ALC`, `CDC`).
- **`LUT_Accnts` (`A:O`, header only):** `Date`, `AccntID`, `Type`, `Group`, `Area`, `Site`, `Block`, `Lot`, `Biller`, `Modifier`, `AccountRef`, `AccountNo`, `AccountNoAlt`, `Status`, `User`.
- **`LUT_AccntUsage` (`A:D`):** `Date`, `Account ID`, `AccountNo`, `Used For` (feeds `Used for` on the 12-Month Account Historical Ledger printout).
- **`IR_SiteSub` (`A:N`, 347 rows):** `Request ID`, `User ID`, `Requestor Name`, `Viber Number`, `Bill Month`, `Bill Type`, `Due Date`, `Site`, `Biller`, `Account Number`, `Attachment / File`, `Drive Folder Link`, `Status`, `Submitted At`.
- **`IR_BillAIRead` (`A:V`, 323 rows):** AI OCR extraction + `Account Match Status`, `Wrong Attachment Tag`, `Match Explanation`, `Legibility`.
- **`Migrated_Bills_2025`:** Live historical reference archive (**4,941** flat, zero-formula rows committed from `POWER WATER BILLS` with embedded `CV_OR` history, non-SOA fee allocation tracking, and `Cancelled`/`Duplicate_Superseded` flags; strictly historical ref; `LUT_Accnts` excluded). Hydrates directly into Reports Account Historical Ledger, Printable Disbursement Breakdown, and active duplicate checks.

### Duplicate Key & Performance Rules (`src/services/billingService.ts`)
- **Duplicate Key Rule:** Strictly **`Account No + Year + Month + Type`** checked against active `RFP_Request`, `Migrated_Bills_2025`, and active non-cancelled `SOA` rows.
- **Performance & Accuracy Architecture (`src/services/billingService.ts` + `Code.gs` v2.5.0):**
  - Native `TextFinder` last-row trimming (`Code.gs v2.5.0` — 12-column operational probe, zero truncation on `LUT_*` tabs) + blank-link RPC skip in `readOperationalSheet_`.
  - Batched 300s `ScriptCache` (`getCachedTabPayloadsBatch_`) across all 6 lookup tabs (`LUT_Accnts`, `LUT_AccntUsage`, `LUT_Sites`, `LUT_Dropdown`, `Migrated_Bills_2025`, `IR_SiteSub`).
  - Atomic single-lock `opsMultiWrite` for multi-tab disbursement mutations (with automatic fallback for older deployments) + server-side row-identity verification (`expectedKeyColumn`/`expectedKeyValue`) preventing stale-row overwrites.
  - Shared 45s client snapshot cache with in-flight deduplication + instant post-write snapshot patchers + 30s `AbortController` fetch timeouts across all Apps Script bridges + manual **Sync** (`bypassCache: true`).

---

## 2. User DB Schema (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`)

- **`Users` (`A:M`):** `user_id`, `username`, `full_name`, `email`, `access_level`, `default_password_hash`, `current_password_hash`, `added_modules`, `removed_modules`, `status`, `created_at`, `updated_at`, `last_login`
- **`AccessLevelDefaults` (`A:D`):** `access_level`, `default_modules`, `updated_at`, `updated_by`

---

## 3. Security & Authentication Specification

- **Bypass Login Status:** **Removed** — all portal routes require verified credentials against `Users`.
- **Stay-Logged-In Session Persistence (`src/App.tsx`):** Persists non-sensitive session metadata (`ubpp_portal_session_v1`, `ubpp_portal_route_v1`) across reloads until explicit **Sign Out** (or Google disconnect); password hashes are never stored locally, and restored sessions are revalidated against live `Users` data on every directory sync (auto-signing out if disabled, deleted, or reset).
- **Password Policy (TEMPORARY TESTING OVERRIDE ACTIVE):** `PASSWORD_POLICY_MODE = 'testing'` in `src/utils/crypto.ts` — minimum **4 characters** (no complexity symbols required) for faster testing. PBKDF2-SHA256 (`100,000` iterations) hashing remains strictly enforced.
  - **STANDING REMINDER TRIGGER:** Whenever the user says **"remove temporary and placeholder"**, explicitly prompt the user to remove this temporary relaxed password policy and restore `PASSWORD_POLICY_MODE = 'strict'` (8+ chars, uppercase, lowercase, number, symbol).
- **Write Safety:** Every Google Sheets mutation (User DB and Operational Billing DB) requires explicit user confirmation via `src/components/ConfirmModal.tsx` (with capture-phase `Escape` precedence so underlying modals remain intact) and sanitizes formula trigger prefixes (`=`, `+`, `-`, `@`).

---

## 4. Access Levels & Module Registry

- **Active Modules:**
  - `bills_intake` — **SOA Processing** (3-tab segmented left queue + 3-section grouped SOA form with sticky `Transfer & Next →` bar & `Ctrl+Enter` shortcut, Pay Method & Date Submitted display, due-date urgency badges, `LUT_Dropdown` Col A types with `Cancel`, `Payee`/`Site`/`Date Submitted` backfill, duplicate checking, manual on-hand SOA entry, SOA updates & cancellation, scanned bill viewer)
  - `soa_directory` (**SOA** tab, `SoaDirectoryView`) — Dedicated searchable & filterable `SOA` view/edit directory sorted by `Due Date → Payee → Developer → Pay Method`, showing live disbursement lifecycle statuses (`No RFP`, `Queued Online`, `Paid Online (For Liquidation)`, `RFP Processing`, `Cheque Released`, `Paid`, `Paid & Liquidated`, `Cancelled`) with RFP/CV references, sticky edge columns, `Due ≤ 3d / Overdue` filter, Export CSV, and `← Prev`/`Next →` modal stepping
  - `payment_batching` — **Online Payment** (collapsible 2-pane un-RFP'd SOA → `Online_Payment` queue with `LUT_Dropdown H:I` suggested pay type tagging, Pay Type sorting, default `Online` auto-filter, pre-posting **Inspect / Override** & post-posting **Edit** non-destructive overrides without modifying `SOA`, **`To Cheque`** reassignment back to regular cheque processing, sticky edge columns, `Due ≤ 3d / Overdue` & `Overridden` quick filters, Export CSV, `← Prev`/`Next →` modal stepping, view-only temporary sorters, and single/batch Add)
  - `invoice_approval` — **RFP & CV Disbursement** (`RfpDisbursementWorkbench`, route `rfp_disbursement`):
    1. **Create RFP (`Cheque` or `E-Banking`) — Sorted & Restricted:** Both **From SOA (Regular)** (with built-in **`+ Manual SOA`** modal) and **From Online Payment** (with one-click **`To Cheque`** reassignment) lists sort strictly by **Developer → Payee → Account No**. Each RFP enforces a strict **same-Developer AND same-Payee lock** (non-matching rows dim and disable once an account is selected). Every selected entry owns its **own individual `RFP Format (LUT_Dropdown)`** selector with live Particulars preview (not generalized; persisted per entry per RFP No). **`Cheque`** sets Check Payable To = Payee/Biller, while **`E-Banking`** keeps **Payee** as the Biller/Payee and displays **Account Name** (actual full name, never alias) & **Account Number** from `LUT_Dropdown`, plus an inline **`Open Print Window`** draft button right beside **`Create RFP`**.
    2. **RFP & CV Releasing (CV Receiving):** Active RFPs record **CV Number**, **CV Date**, and **Date Received** (safely auto-appending the trailing `Date Received` column on `RFP_Request`) when releasing **CV & Cheque** (regular OTC → **`Cheque Released`**) → encoding single or multiple **ORs / Receipts** into **`CV_OR`** (**`Paid`**), or releasing **CV Only** for Online Liquidation RFPs (**`Paid & Liquidated`**). Any active RFP can be cancelled with a recorded reason via the **Cancel RFP** modal.
    3. **Cancelled RFPs Historical Register (`4. Cancelled RFPs` tab — Popup Details):** Permanently archives every cancelled RFP with full details; clicking any row or **`View Details`** opens the **Cancelled RFP Details Popup Modal** (replacing inline collapse) displaying RFP metadata, Cancellation Details banner, full scrollable line-by-line account breakdown with billing cycles/amounts/live SOA status, **`Open Print Window`** (with `CANCELLED COPY` stamp), and **Export History CSV**. Cancelling an RFP automatically returns all linked SOAs back to **`Without RFP`** (and unlocks cancelled Online Liquidation `Online_Payment` rows back to `Paid`) for re-processing.
    4. **Open Print Window (`RfpPrintableModal` — Letter Portrait Smart Print):** Available in **Create RFP** (draft preview), **RFP & CV Releasing**, and **Cancelled RFPs**. Uses **Letter Portrait (`8.5in × 11in`)** as default paper with a **Smart Print Engine** (`Smart Print: ON / OFF` toggle + live sheets-saved badge + optional dashed cut line) that automatically packs compatible half-page items 2-up on one Letter page (e.g., **Variable RFP [Half] + Ledger**, **RFP [Half] + Summary**, or **2 Ledgers together**). The **RFP Cover Slip** auto-measures its content and fits a **half-page** when compact or expands to a **full page** when multi-entry particulars grow tall; **12-Month Account Historical Ledgers** (pre-indexed `CV_OR` lookup) and **Multi-Account Summaries** fit half-page slots (Summary expands only if > 11 accounts); and **Attached SOA Bills** always print as **clean full-page-only sheets** with nothing else added (no headers, borders, or footers). Still renders each entry as a separate Particulars row with its own individual `RFP Format` and Amount, keeps E-Banking `Payee Name` as Biller/Payee with `Account Name` (full name) & `Account Number`, defaults `Checked By` & `Approved By` to blank, and supports **`Print RFP`**, **`Print Attachments`**, **`Print Selected SOA Bills`**, **`Print All`**, **`Open Link`**, and immediate **`Print File Now`**.
  - `reports` (**Reports** tab, `ReportsView`) — Dedicated reporting workspace featuring the **Account Historical Ledger Report**: compact left panel listing all registered accounts (`LUT_Accnts` + operational tabs) with multi-token **Smart Search** (matches account no, payee, developer, site, category, RFP No, CV No) + **Clear Search** (`× Clear` & `Esc`) and `All` / `With History` filter; right panel formatted identically to the corporate **RFP Attachment Ledger** (Account header, 2-band metadata table, Jan–Dec / All Years grid, and charcoal totals bar) expanded with actual **RFP details** (RFP No, RFP Date, Pay Type / E-Banking full Account Name & Number), **CV details** (CV No, CV Date, Date Received), and **Payment details** (Payment Date, itemized `CV_OR` Official Receipts, Online Payment status), plus a **Disbursement Breakdown** section, **Export CSV**, and white-paper **Print Ledger**.
  - `audit_reports` — **Site-Wide Change Log** (`ChangeLogView`, route `change_log`): Dedicated 7–14 day rolling audit log on `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` (`Audit_Change_Log`), window pills (`Today`, `3d`, `7d`, `14d`), filters (User, Sheet, Action, Status, Search), CSV export, field-level Before vs. After diff modal, batch sibling navigation, manual `Prune >14d`, and conflict-checked safe **Revert / Remove** (restricted to Administrator & Sub-Administrator).
  - `admin_users` — **Admin Dashboard** (User accounts, password resets, Access Level Defaults matrix, Whole-File Operational Workbook Analyzer, Database & Scripts viewer for `Code.gs v2.5.0`, PBKDF2 hash generator)
- **Global Theme & Login UX:** Persisted **Dark Mode** toggle (`ubpp_theme`) in `TopBar` and `LoginView`, theme-adaptive `PortalLogo`, centered `LoginView` with creator attribution (`Created by : Engr Louie Sarmiento - PWG 2026`) & AI disclosure, and non-blocking `ToastBanner` notifications.
- **Upcoming Phase 3+ Modules:**
  - `account_ledger` (`LUT_Accnts` Account Management), `meter_validation`, `tariff_computation`
- **Effective Module Formula:**
  `Effective(user) = (AccessLevelDefaults[user.accessLevel] ∪ user.addedModules) \ user.removedModules`

---

## 5. Completed Milestones & Immediate Next Steps

### Completed
- [x] Phase 1: Auth, PBKDF2-SHA256, forced default-password rotation, RBAC, Admin Dashboard, GitHub Pages live deploy
- [x] Unified 3-Spreadsheet `Code.gs` (`v2.5.0`) isolating User DB, Operational Billing DB, and Dedicated Change Log DB (`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`) with atomic single-lock `opsMultiWrite`, 2×–3× faster blank-link skip on reads, batched 300s lookup `ScriptCache` (including `LUT_AccntUsage`), server-side row-identity verification, safe additive header sync, read-only tab guards, clustered `opsBatchUpdateRows`, automatic before/after audit capture, exact `TextFinder` conflict-checked revert, daily 14-day pruning, and formula-grid-safe `RFP_Request` writes
- [x] Phase 2A (`For_Process` → `SOA`): Streamlined SOA Processing Workbench (3-tab segmented queue, 3-section grouped form, sticky `Transfer & Next →` bar + `Ctrl+Enter`, Pay Method, Date Submitted & urgency badges)
- [x] Phase 2A+ (Dedicated `SOA` Directory): Full searchable/filterable `SOA` view & edit tab (`SoaDirectoryView`) with live disbursement lifecycle statuses (`Cheque Released`, `Paid`, `Paid & Liquidated`, `Paid Online (For Liquidation)`), sticky columns, CSV export, and `← Prev`/`Next →` modal stepping
- [x] Phase 2B (`SOA` → `Online_Payment`): Collapsible 2-pane Online Payment tab with non-destructive overrides, `To Cheque` reassignment, sticky columns, urgency/overridden filters, CSV export, temporary sorters, and `IR_SiteSub` payee resolution
- [x] Phase 2C (`SOA` / `Online_Payment` → `RFP_Request` → `CV_OR`): Single & multi-account RFP creation (Regular SOA + Manual SOA + Online Liquidation, Developer → Payee sorting, strict same-Developer/same-Payee lock, per-entry `RFP Format`, E-Banking full Account Name & Number, blank Checked/Approved By), Online→Cheque reassignment, Regular CV & Cheque release with `Date Received`, multi-OR `CV_OR` encoding, Online Liquidation CV-only release, Cancelled RFPs Historical Popup Register with automatic SOA return, and **Letter Portrait Smart Print Engine** (auto 2-up packing, variable half/full RFP cover slip, clean full-page attached SOA bills)
- [x] Reports Tab (`ReportsView`): **Account Historical Ledger Report** formatted after the RFP attachment ledger with actual RFP, CV, and Payment/OR details + compact left **All Accounts** panel with multi-token Smart Search and Clear Search
- [x] Site-Wide User Change Log & Safe Revert (`ChangeLogView`, `auditLogService.ts`, `Code.gs v2.5.0`): Automatic mutation logging across all User DB and Operational DB writes into dedicated file `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`, 1–14 day window viewer, Before/After diff modal, CSV export, and conflict-checked revert/remove
- [x] `v1.8.4` Legacy 2026 Historical Migration Completed Live & Isolated Emergency Wipe Safeguard (`2026-12-11`, `Code.gs v2.6.3`, `LegacyMigrationPanel.tsx`): Inspected `POWER WATER BILLS` (`1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc`, strictly read-only), ran Stage 2 dry-run ETL (`_Stage_Migrated_Bills` & `_Migration_Audit_Review`) with calibrated live column mappings, non-SOA fee allocation, and flattened `CV_OR` (`Receipt No` + `Check No`, cancelled CVs skipped, `Developer + RFP No` join), and **committed 4,941 historical rows live to `Migrated_Bills_2025`** (`LUT_Accnts` untouched; hard-pinned `CLEAR MIGRATED` isolated wipe safeguard active)
- [x] `v1.8.3` Print Window Strict Isolation Fix (`2026-12-11`): portaled `RfpPrintableModal` onto `document.body` via `createPortal` and hid `#root` via `body.rfp-modal-print-active > :not(.rfp-print-modal-shell)` in `@media print`, plus double-`rAF` settlement before `window.print()`, guaranteeing only selected Print Window pages print with zero background workbench leakage or duplicated pages
- [x] `v1.8.2` Standardized Dates, 3-Part RFP Number, Online Receipt Popup, Cancel-RFP Guardrail, Per-Account Receipts, Sticky Reports & Smart Print (`2026-12-11`; revert checkpoint `50050db` / tag `checkpoint/pre-guardrails`): all date inputs use `MM-DD-YYYY` (`NumericDateInput.tsx`) and all date views use `MMM DD, YYYY` (`formatDisplayDate`); 3-part RFP Number (`YYYY` - `MM` - blank 7-digit `#`) joined on post with strict `YYYY-MM-NNNNNNN` compliance; `Paid Only` defaults `false` and adding from Online Payment opens a receipt popup (matching Receipt tab fields) saved atomically to `CV_OR`; Cancel RFP "What will change" preview + prior-status restore; compact `CV_OR` unpacking & strict per-account receipt filtering; Reports Account Billing History pins `Month` & `Year` sticky-left; fixed Print All duplicated pages + strict Smart Print layout (single-SOA RFP+Ledger 1 page, multi-SOA half-RFP+Summary or next-page Summary+Ledgers, solo full-page Attachments) + batch buttons (`Print All`, `Print Summary + Ledger`, `Print All Attachments`, `Print All Except RFP`)
- [x] Performance Audit & Code Splitting (`v1.8.1`, `2026-12-11`): lazy-loaded 7 route components in `src/App.tsx` (`React.lazy` + `Suspense`); entry bundle 1,134 kB → 410 kB (gzip 275 kB → 123 kB); Admin Dashboard `Code.gs` label now derived from file (`v2.6.3`)
- [x] Workspace Cleanup & Audit (`2026-12-11`): Removed ~8.6 MB of temporary mockups and unreferenced chat assets; verified zero unused TypeScript files/locals and 30s request timeouts across all Apps Script bridges

### Standing Workflow Rules (AI Studio & Antigravity)
1. **End-of-Turn Action Check:** After every prompt, explicitly state whether any action is needed from the user (e.g., republishing `Code.gs`, creating/sharing a sheet, setting a trigger) or confirm **None**.
2. **Planned Features Counter & Persistence:** Remind the user of the current count of remaining planned features (**4 remaining planned features**) and always store every feature plan (including full details) inside `ANTIGRAVITY_SYNC.md`, `antigravity-sync.json`, and `PATCH_NOTES.md` so nothing is ever lost across sessions.
3. **Always Sync Reports:** Update `ANTIGRAVITY_SYNC.md`, `antigravity-sync.json`, and `PATCH_NOTES.md` on every feature change, schema change, or plan addition.
4. **Temporary Password Policy Reminder:** Whenever the user says *"remove temporary and placeholder"*, explicitly prompt to restore `PASSWORD_POLICY_MODE = 'strict'` in `src/utils/crypto.ts`.

### Pending User Actions
- **None required** (`Code.gs v2.6.3` is deployed and **4,941** historical rows are live in `Migrated_Bills_2025`).
- *(Optional housekeeping)* After spot-checking a few accounts in **Reports → Account Historical Ledger**, you may delete the temporary `_Stage_Migrated_Bills` and `_Migration_Audit_Review` tabs in `Utility Bill V2027` whenever you no longer need the audit notes.

### Confirmed Business Payment Flow (User-Stated, `2026-12-11`)
- **Intake:** bills are submitted from another web app → AI-read → recorded in `SOA` (users can also encode in-hand bills manually).
- **Cheque payment:** RFP → Cheque & CV creation/release → payment → receipt (OR) entry.
- **Online payment:** moved to a different web app (not this one) → tagged **Paid** there when paid online (already paid) → in this app: create RFP → CV release → CV encoding → the other web app confirms funds replenished.
- Other modules are not yet fully used — do not touch; optimization suggestions only.

### Payment-Flow Audit Findings (Suggestions Only, Not Implemented)
1. **ADAPTED (`v1.8.2` user instruction):** `Paid only` toggle in RFP → From Online Payment defaults OFF while the external payment app is unlinked; adding any online payment row opens a Receipt popup (using exact Receipt tab fields + paid confirmation) that saves atomically to `CV_OR` on RFP creation.
2. **IMPLEMENTED (`v1.8.2`):** `createRfpBatch` records prior `Online_Payment` statuses and `cancelRfpBatch` + the Cancel RFP modal ("What will change" preview) restore each row's actual prior status (with `Paid` fallback for legacy pre-`v1.8.2` RFPs).
3. **MED:** `Online_Payment.Status` mixes external-app states and this app's pipeline states; external "paid" evidence is overwritten by `RFP Created`.
4. **WITHDRAWN (user decision `2026-12-11`):** keep `Paid & Liquidated` at CV release — this app only sees the CV and fund replenishment is automatic once the CV is done.
5. **MED:** Cheque payment and receipt entry are collapsed (`Payment Date` auto-set from OR date; no Cheque No/date/bank captured).
6. **LOW–MED:** RFP stage and SOA lifecycle derived by duplicated loose substring matching; centralize in one `deriveStage()` with tests.
7. **Visibility:** add stage-aging alerts (paid online without RFP, cheque released without OR, RFP without CV, awaiting replenishment).
- *Assumption:* the external web app writes the same `Online_Payment` status column; confirm with the owner before changing status semantics.

### Proposed Improvements Backlog (From `v1.8.1` Audit — Awaiting User Approval, Not Counted in the 4 Planned Features)
- **Performance:** (1) dynamic-import `firebase/auth` only for Google OAuth mode; (2) dynamic `?raw` imports for bundled scripts in `AdminDashboard` (299 kB chunk); (3) table pagination / row virtualization for `SoaDirectoryView`, `OnlinePaymentWorkbench`, `ReportsView`, `ChangeLogView` (none exists today); (4) prefetch route chunk on TopBar tab hover.
- **A. Bill Lifecycle Tracker drawer:** 6-step stepper (`For Process → SOA → Online/Cheque → RFP → CV → OR/Paid`) with next-action button, linked SOA/RFP/CV chips, and mini history; reachable from SOA, Online Payment, RFP, Reports rows.
- **B. Command Palette (`Ctrl+K`), Saved Views & Bulk Actions:** global search/jump (account, SOA, RFP No, CV No, actions), saved filter chips, and bulk `Add to Online Payment` / `Create RFP` / `Export CSV` on selected rows.
- **C. Guided RFP Flow:** `Select SOAs → Review & Format → Print & Submit` stepper with sticky summary rail, validation checklist, and Smart Print sheet-savings preview.
- Mockups: `mockup_a_lifecycle_tracker_1796990376375.jpg`, `mockup_b_command_palette_bulk_1796990387703.jpg`, `mockup_c_rfp_guided_flow_1796990376758.jpg`; flow proposals (user-approved direction `2026-12-11`): `mockup_p2_lane_stages_attention_1796991895470.jpg` (Cheque/Online lane switch, stage pills, Needs-attention strip), `mockup_p3_cheque_steps_1796991892522.jpg` (optional cheque fields, Mark Paid, OR-pending status), `mockup_p4_guardrails_1796991887586.jpg` (cancel-RFP restore preview, unpaid-online override), `mockup_p7_two_lane_tracker_1796991894285.jpg` (two-lane lifecycle tracker). Stored in the Antigravity conversation artifacts, not committed to the repo.

### Planned Features Registry (4 Remaining Planned Features)
1. **Operations Overview KPI Dashboard & Live TopBar Badges *(Parked — Medium Priority)*:**
   - Upgrade `BlankWelcomeView` into an actionable Operations Overview with 4 clickable pipeline stage KPI cards (`For Process`, `SOA Ready`, `Online & Cheque`, `RFP & CV Releasing`) and a **Priority Upcoming Due Dates** action table.
   - Add live queue badge counts to `TopBar` and move `Change Password`, theme toggle, and `Sign Out` into a compact User Profile dropdown.
2. **Account Management (`LUT_Accnts` — Master Directory, Status, Account Number Change Tracking & Linked History) *(Planned — High Priority)*:**
   - **Master Directory (`LUT_Accnts`):** Searchable, filterable list of all accounts in `LUT_Accnts` (`AccntID`, `AccountNo`, `AccountNoAlt`, `AccountRef`, `Biller`, `Site`, `Developer` via `LUT_Sites`, `Type`, `Group`, `Area`, `Block`, `Lot`, `Modifier`, `Used For` via `LUT_AccntUsage`, `Status`, `User`) with add/edit management (updating `LUT_Accnts` read-only guards in `Code.gs` when enabled).
   - **Account Status Tracking:** Track and manage account lifecycle statuses (Active, Disconnected, Inactive, Transferred, etc., backed by `LUT_AccntStatus` and `LUT_Accnts!Status`) with full Change Log auditing.
   - **Account Number Change Tracking:** Record utility account number changes/reassignments (old account number → new account number, effective date, reason/notes, and user) preserving full lineage via `AccountNo` / `AccountNoAlt` and a change-history link chain.
   - **Cross-Account History Linking:** Automatically link and merge `SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`, and `Migrated_Bills_2025` records across old and new account numbers so the **Reports → Account Historical Ledger**, **RFP Attachment Ledger**, and duplicate checks display one continuous account history.
3. **Phase 3+ Remaining Portal Modules — Meter Reading Validation & Tariff Computation *(Planned — Normal Priority)*:**
   - **`meter_validation`:** Validate consecutive meter readings, flag abnormal consumption jumps or missing readings against account averages, and cross-verify billed usage.
   - **`tariff_computation`:** Compute expected utility charges from biller tariff rates and `LUT_Accnts!Modifier` service rates to catch billing variances prior to SOA approval.
4. **PRF Tagging Back to Database *(Future Integration — Low Priority)*:**
   - Tag PRF (Payment Return / Fund Return) details back to the database after `Paid & Liquidated` online CV release, evaluating integration with the existing external online-payment fund-return monitoring workflow (currently kept separate per user instruction).

---

## 6. Implemented Architecture — Site-Wide User Change Log & Safe Revert (`v1.8.0` / `Code.gs v2.4.1`)

> **Status: Implemented.** Tracks every site-wide user mutation (what was changed or added, when, and by whom) across high-traffic daily operations with a **7 to 14 day rolling retention window**, enabling authorized administrators to inspect exact before/after diffs and safely **revert** erroneous edits or **remove** erroneous additions.

### 6.1 Storage Isolation & High-Traffic Strategy
- **Dedicated 3rd Spreadsheet (Zero Impact on Operational & User DB Sync):** Store all change logs exclusively in the dedicated Google Spreadsheet **`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`** (`AUDIT_LOG_SPREADSHEET_ID` in `Code.gs`, tab **`Audit_Change_Log`**), keeping both `Users` (`1Wxh...YaY`) and `Utility Bill V2027` (`1gcA...swc`) completely unaffected by high-volume log rows and cell budgets.
- **Server-Side Automatic Capture (`Code.gs` v2.4.0+):** Every write action (`createUser`, `updateUser`, `deleteUser`, `saveAccessDefaults`, `opsAppendRow`, `opsBatchAppendRows`, `opsUpdateRow`, `opsDeleteRow`) captures the `before` snapshot and `after` snapshot inside the existing `LockService.getScriptLock()` write transaction and appends directly to `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` (**zero extra client roundtrip**).
- **Sensitive Field Redaction:** Password hashes (`default_password_hash`, `current_password_hash`) are redacted (`[REDACTED_HASH]`) in diff previews so credentials are never exposed in logs.

### 6.2 `Audit_Change_Log` Schema (`A:O`, Append-Only Chronological)
| Col | Field | Purpose |
| :---: | :--- | :--- |
| A | `log_id` | Unique ID (`LOG-YYYYMMDD-XXXXXX`) |
| B | `timestamp` | ISO-8601 timestamp (strictly ascending for O(1) top-of-sheet pruning) |
| C | `actor_username` | Authenticated portal username who performed the change |
| D | `actor_role` | Access level at time of change (`administrator`, `processor`, etc.) |
| E | `db_scope` | `user_db` or `operational_db` |
| F | `sheet_name` | Target worksheet (`Users`, `AccessLevelDefaults`, `SOA`, `Online_Payment`, `RFP_Request`, etc.) |
| G | `module_source` | Portal screen (`soa_processing`, `soa_directory`, `online_payment`, `admin_users`, etc.) |
| H | `action_type` | `CREATE`, `BATCH_CREATE`, `UPDATE`, `CANCEL`, `DELETE`, or `REVERT` |
| I | `record_key` | Stable business key (`SOA ID`, `Account No + Period`, `user_id`, etc.) used to re-locate rows even if row numbers shift |
| J | `target_row_index` | Sheet row number at time of mutation |
| K | `batch_id` | Shared ID grouping bulk operations (e.g., `Add Selected` in `Online_Payment`) for single or batch revert |
| L | `summary` | Human-readable 1-line summary (e.g., `Updated Total Due ₱1,200.00 → ₱1,450.00`) |
| M | `before_json` | JSON snapshot of row values prior to mutation (empty for `CREATE`) |
| N | `after_json` | JSON snapshot of row values after mutation (empty for `DELETE`) |
| O | `revert_status` | `active` \| `reverted` (plus linked `reverted_by_log_id` / reason metadata) |

### 6.3 Rolling 7–14 Day Retention & Fast Pruning
- **Configurable Retention:** Script Property `CHANGE_LOG_RETENTION_DAYS` (valid range **7–14 days**, default **14 days**; user-selectable 7d / 14d filter in UI).
- **O(1) Daily Batch Pruning:** Because rows are appended in chronological order, all expired rows (`timestamp < now - retentionDays`) sit contiguously starting at Row 2. A scheduled daily Apps Script trigger `pruneExpiredChangeLogs()` (plus a throttled 6-hour lazy guard via `ScriptCache`) deletes all expired rows in **one** `sheet.deleteRows(2, expiredCount)` RPC call.
- **Windowed Reads (`auditReadLogs`):** Newest-first paginated/windowed fetch (default **Last 7 Days**, expandable to **14 Days**) so the Change Log screen stays responsive under heavy traffic.

### 6.4 Safe Revert / Remove Mechanics & Safeguards
- **Row-Shift & Conflict Verification:** Before applying any revert, `Code.gs` locates the live row by `record_key` (checking `target_row_index` first, then scanning the key column if rows shifted) and compares live values against `after_json`. If the row was edited again later, the UI displays a **Conflict Warning** showing current live values before allowing confirmation.
- **Action-Specific Rollback Rules:**
  - **Revert `UPDATE` / `CANCEL`:** Restores `before_json` fields via formula-preserving single-RPC update (`opsUpdateRow` / `updateUser`).
  - **Revert / Remove `CREATE` or `BATCH_CREATE`:** Verifies no downstream dependency blocks removal (e.g., an `SOA` already tagged in active `RFP_Request` cannot be hard-deleted and offers safe `Cancel` instead); removes erroneous `Online_Payment` or unlinked rows cleanly. Supports single-row or full `batch_id` rollback.
  - **Revert `DELETE`:** Re-appends the saved `before_json` record.
- **Immutable Audit Trail:** Every revert marks the source entry `reverted` and appends a **new `REVERT` log entry** recording who reverted it, when, the reason, and the target `log_id`.
- **RBAC & Confirmation:** Viewing Change Logs restricted to `Administrator`, `Sub-Administrator`, and `Supervisor` (`audit_reports` / Admin access); executing **Revert / Remove** restricted to `Administrator` (and optionally `Sub-Administrator`) with mandatory `ConfirmModal` diff review and revert reason.

### 6.5 UI / UX — Change Log Screen
- **Controls:** Quick window pills (`Today`, `3 Days`, `7 Days` default, `14 Days`), filters for **User**, **Module / Sheet**, **Action Type**, and **Status** (`Active` / `Reverted`), instant search (`Account No`, `SOA ID`, `Batch ID`, `Username`), and **Export CSV** (for external archiving before 14-day rollover).
- **Diff Inspection Modal:** Side-by-side field-level comparison (`Before` vs `After` highlighting only changed fields), batch sibling list when `batch_id` is present, and direct **`Revert Change`** / **`Remove Added Row`** button guarded by `ConfirmModal`.

