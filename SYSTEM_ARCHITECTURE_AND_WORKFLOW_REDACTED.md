# Utility Bills Processing Portal — System Architecture, Workflow & UI/UX Report (Sanitized Edition · `v1.28.1`)

> **Purpose:** External-safe, redacted end-to-end reference documenting how every module works, how data flows across workbooks and UI workbenches, all RBAC permissions, Online Payment Desk scopes, Special Rules governance, Lean-Schema & Split Outbound Bridge architecture, Parallel-User Concurrency Protection, and UI/UX views. All proprietary company/developer names, site names, utility provider names, account numbers, user identities, and spreadsheet IDs have been anonymized.

---

## 1. High-Level System Architecture (7 Isolated Workbooks + Dual PWA Apps)

All browser traffic — both the **Main Portal** (`index.html`) and the **Standalone Online Payment Desk PWA** (`online-desk.html`) — flows through **one unified Google Apps Script Web App Bridge (`v2.17.3`)**. Strict action-group allowlists (`BILLING_ACTIONS`, `AUDIT_ACTIONS`, `ARCHIVE_ACTIONS`, `DESK_ACTIONS`, plus User DB handler) pin every API action to its designated workbook so one domain can never mutate another.

```mermaid
flowchart LR
  UI["Main Portal PWA\n(index.html · React 19 + Vite 8)\n49 Granular RBAC Modules"]
  DESK["Online Payment Desk PWA\n(online-desk.html · Per-PIC Token Links)\nDesktop & Mobile · 4 Scopes"]
  GAS["Unified Apps Script Bridge\nServerless API (/exec)\n75 Actions · 24 Lock-Free Reads"]

  DB1["1. User & Permissions DB\n(Read/Write)\nUsers · AccessLevelDefaults · Online_Desk_Access"]
  DB2["2. Operational Billing DB\n(Read/Write · Lean Live Schema)\nFor_Process · SOA · Online_Payment (18-col Lean)\nOnline_Replenishment · GL_Tracker · Online_Borrowed\nApproval_Requests · Special_Rules · RFP_Request (18-col Zero-Formula)\nCV_OR · Master Lookups · Internal Outbound Feed · Migrated History"]
  DB3["3. Audit & Change Log DB\n(Read/Write)\nAudit_Change_Log (7-14d rolling)"]
  DB4["4. Historical Archive DB\n(Read/Write · On-Demand)\n_Archive_Manifest · Archive_YYYY"]
  DB5["5. External Outbound Status DB\n(Read/Write · Split Bridge)\nRequest_Status_Feed (14 lean status cols)"]
  DB6["6. Legacy Historical Source\n(STRICTLY READ-ONLY)\nLegacy Database · Legacy RFP · Legacy CV/OR"]
  DB7["7. External Schedule Workbook\n(STRICTLY READ-ONLY from Portal)\nInbound Tracking <- IMPORTRANGE(Outbound Feed)"]
  DRV["Cloud Drive Storage\n(Read-Only PDF Fetch)\nMulti-Page SOA Bill PDFs"]

  UI <-->|"HTTPS POST/GET JSON"| GAS
  DESK <-->|"Per-PIC Token POST JSON"| GAS
  GAS <--> DB1
  GAS <--> DB2
  GAS <--> DB3
  GAS <--> DB4
  GAS <-->|"Stable In-Place Upsert"| DB5
  GAS -.->|"Read-Only ETL"| DB6
  GAS -.->|"Read-Only Inbound Sync"| DB7
  DB2 -.->|"IMPORTRANGE"| DB7
  GAS -.->|"Read-Only Base64 PDF"| DRV
```

### Workbook Inventory & Access Isolation

| # | Workbook Domain | Portal Access | Tabs & Role |
| :-: | :--- | :---: | :--- |
| **1** | **User & Permissions DB** | Read / Write | `Users` (PBKDF2-SHA256 password hashes, per-user module overrides), `AccessLevelDefaults` (5 role templates across **49** granular permissions), `Online_Desk_Access` (per-PIC token links & 4 desk scopes). |
| **2** | **Operational Billing DB** | Read / Write | Lean live operational tables: `For_Process` (trimmed live queue with 500-row formula buffer), `SOA` (self-contained bill register with provider/site, One-Off, and Contest columns), `Online_Payment` (**18 lean cols**, unified `Source Fund`), `RFP_Request` (**18 pure-data zero-formula cols**), `CV_OR`, `Online_Replenishment`, `GL_Tracker`, `Online_Borrowed`, `Approval_Requests`, `Special_Rules`, `PRF_Outbound_Feed`, `Migrated_Bills_2026`, master lookup tables (`LUT_*`), and upstream site/AI OCR feeds. |
| **3** | **Audit & Change Log DB** | Read / Write | `Audit_Change_Log` (15 columns, 7–14 day rolling retention + conflict-checked Revert / Remove). |
| **4** | **Historical Archive DB** | Read / Write (On-Demand) | `_Archive_Manifest` + per-year flat zero-formula `Archive_YYYY` tabs (39 columns with permanent `AccntID` + FNV-1a content hash). |
| **5** | **External Outbound Status DB** | Read / Write | `Request_Status_Feed` (14 ultra-lean status columns: `Request ID`, `Account No`, `Year`, `Month`, `Helper`, `Transaction Type`, `RFP Number`, `RFP Date`, `CV Number`, `CV Date`, `Pay Type`, `Pay Date`, `Status`, `Last Updated`) synced live via stable in-place upsert. |
| **6** | **Legacy Historical Source** | **Strictly Read-Only** | Historical source for `Archive_YYYY` ETL and initial master account/biller seeding. Never written to by the portal. |
| **7** | **External Schedule Workbook** | **Strictly Read-Only** | Legacy parallel tracking workbook kept read-only during transition until retired by the Online Payment Desk. |

---

## 2. End-to-End Operational Bill Lifecycle

```mermaid
flowchart TD
  S1["Site Submission & AI OCR\nUpstream Feeds -> For_Process (Read-Only)"]
  S2["1. Bill Intake\nSoaProcessingWorkbench\nVerify OCR · Prior-Month Arrears Guard · Quick Ledger · Duplicate Check"]
  S3["SOA Register\nAuthoritative Bill Table\n(Auto-closes Zero Bills, Full Advance & Credit Carryover)"]
  CON["SOA Contested Hold\nDedicated Contested Tab in Online Pay & RFP Creation\n(Held out of all payment & RFP queues until Resolved)"]

  L_CHQ["Cheque Lane\nCreate RFP (From SOA)\nSame Entity + Same Utility Lock"]
  L_ONL["Online Pay Lane\nOnline_Payment Queue\nNon-Destructive Overrides · Multi-Month Latest Consolidation"]

  DESK1["Online Desk · Tab 1: To Pay Online\nEarly Pay-By Cutoff · Arrears Backtracking · Mark Paid + Source Fund"]
  DESK2["Online Desk · Tab 2: For RFP\nPaid Online Awaiting RFP · Group by Date Paid / Utility"]
  DESK3["Online Desk · Tab 3: Fund Liquidation & GL\nExpected Date Grouped · GL Critical Flags · Tag Replenished"]
  DESK4["Online Desk · Tab 4: Borrowed\nNon-SOA Borrowed Funds · 3-Field Quick Return"]

  OUT["Split Outbound Status Bridge\nStable-Row Upsert · Clickable Links · +4 Biz Day Replenish Date"]
  RFP["RFP_Request Register\nActive RFPs + Auto-Created Fee SOAs\nComposite (Entity + RFP #) Lock · Multi-Page PDF Print\nEdit Details / Add SOA / Remove SOA (-REMOVED History)"]

  CV_CHQ["Record CV & Cheque\nStage: Cheque Released"]
  OR["Encode Official Receipts\nCV_OR Register -> Stage: Paid"]
  CV_ONL["Receive CV (Liquidation)\nStage: Paid & Liquidated"]
  REP["Online_Replenishment + GL_Tracker\n2-Level Verification & Accounting Milestone Aging"]

  RPT["Reports & Executive Overview\nOperations Overview · Account Ledger · CV Report (Streetlights)\nOnline Payment Report · Historical Archive (On-Demand)"]

  S1 --> S2 --> S3
  S3 -->|"Contest"| CON
  CON -->|"Resolve"| S3
  S3 -->|"Pay Method = Cheque"| L_CHQ
  S3 -->|"Pay Method = Online"| L_ONL
  L_ONL -->|"Switch to Cheque"| L_CHQ
  L_ONL --> DESK1 --> DESK2 --> RFP
  L_ONL -->|"Auto-Sync"| OUT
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
- **Bill Intake:** Reads upstream OCR submissions (`For_Process`), master account autocomplete, dropdown lookups, and duplicate checks on `Account No + Year + Month + Type`. Compact 2×2 monetary grid: `Current Month Charges`, `Less: Advance / Credit` (`Math.abs` safeguarded so `+` or `-` input always subtracts), `On/Before Due Discount` (auto-computes `Amount Before Due = Current − Discount`), `Past-Due Penalty` (stores Before/After Due amounts when not yet past due, or auto-creates a separate `Penalties` SOA line when past due), and auto-calculated read-only **`Total Due`** (unlockable only via admin override permission). Automatically opens the **Prior-Month Arrears** panel whenever OCR detects `Arrears > 0` (with full editable prior-month fields: `Month`, `Year`, `Amount`, `Consumption`, shifted `Cycle From`, `Cycle To`, `Due Date`) plus a prominent **`+ Add Arrears / Prior Month`** button. Automatically inspects the prior 1–3 billing months to distinguish **Late-Payment Cutoff** (already paid/in-flight), **Already Encoded Unpaid**, and **Missing Prior Month(s)** with 1-click inline encoding.
- **SOA Directory:** Searchable bill register with lifecycle status pills (`Contested`, `Consolidated`, `One-Off`, `Due ≤ 3d / Overdue`), Date Created filter, instant **`Ledger`** popup, full-parity **Edit SOA** modal, **Data Integrity Checker** (`Arrears & Advances` parity checks, RFP batch disparity checks, cross-sheet sync checks, orphan & duplicate checks, and legacy combined-RFP awareness), **`Contest` / `Resolve`** actions, and plain-number UTF-8 BOM CSV export.
- **SOA Contested:** Non-destructive hold status that removes contested bills from `Create RFP`, `Online Pay`, and Online Desk `To Pay Online`, surfacing them in dedicated **`Contested`** tabs until resolved.

### Stage 2 — Online Payment Queue & Online Payment Desk (Built-In + Standalone PWA)
- **Online Pay Workbench:** Split-pane SOA-to-`Online_Payment` staging with non-destructive overrides, automatic **Older Unpaid Month(s) Not Included** warning, `Switch to Cheque`, `Contested` tab, inline **`Ledger`** popup, and outbound status sync.
- **Online Payment Desk (Built-In + Standalone Mobile PWA):**
  - Available inside the Main Portal (8 granular RBAC permissions) and as a standalone mobile-installable PWA via admin-managed per-PIC token links.
  - **Responsive Layout:** Desktop by default on desktop browsers, automatic Mobile View on narrow screens (`≤ 767px`), with live `Desktop | Mobile` switcher.
  - **4 Tabs:**
    1. **`1. To Pay Online`:** Multi-month consolidation anchored on latest month with prior-month arrears backtracking, configurable early pay-by cutoff (`-2d`) for early-cutoff utilities, grace period badges, collapsible grouping (`Due Date`, `Provider`), `View SOA` + attachment preview (with Late-Payment Cutoff & Early Discount / Penalty cues), `Mark Paid` (with Source Fund, actual paid, fees, auto fee-SOA creation), and CSV export.
    2. **`2. For RFP`:** Paid online bills awaiting RFP creation, flexible grouping (`Date Paid`, `Provider`), and CSV export.
    3. **`3. Fund Liquidation & GL Tracker`:** `Expected Date & Age` column first, sorted by `Expected Date → Entity → RFP No`, collapsible `Group by Expected Date` (default collapsed), **`Critical` GL Flag** (`Returned`, `Cancelled`, `Not Submitted`, `No GL Status`) + GL Status filter, `Historical GL Entries` timeline modal, `+ Log GL`, `Tag Replenished` with actor attribution + confirmation-guarded **`Untag / Revert to Pending`**, and CSV export.
    4. **`4. Borrowed`:** Tracks non-SOA borrowed funds with KPI totals, simplified 3-field **Tag Returned** popup (Date, Amount, Remarks), and compact mobile layout.
  - **4 Per-PIC Access Scopes:** `online_payer`, `liquidation_gl`, `accounting_view` (strictly read-only pending liquidation view + View GL + Export CSV), and `all` (Full PIC access).

### Stage 3 — RFP Creation, Printing, Editing, CV Release, OR & Replenishment
- **Create RFP:** Strict same-Entity + same-Utility lock, composite **`(Entity + RFP No)`** uniqueness, `SME Type` badges, connected non-bill fee SOAs, live Special Rules print-account preview, inline **`Ledger`** popups, `Contested` tab, full-parity **`Encode Paper Bill`** modal, **Data Integrity Checker**, and Pre-RFP Print Lockout.
- **Multi-Page PDF Printing:** Letter Portrait 2-up Smart Print packing (Cover Slip, Summary with persistent `Checked By`, 12-Month Account Ledgers with numbers-only amounts and optional `Include Non-Bill Ledger` toggle), followed by full-page rasterized multi-page Drive PDF attachments. Honors active Special Rules (e.g., substituting an Alternate Account Number on printouts for configured utilities while keeping the primary Account No internally for joins).
- **Edit RFP (3 Granular Permissions):** Edit Details, Add SOA, Remove SOA (with non-destructive `-REMOVED` audit trail).
- **CV & Releases / OR / Replenishment:** Inline **`Ledger`** button inside every expanded account card; Cheque RFPs flow `Record CV & Cheque → Encode OR → Paid`; Online Liquidation RFPs flow `Receive CV → Paid & Liquidated` independently of `Online_Replenishment`.

### Stage 4 — Master Data, Reports & Multi-Year Archive
- **Master Data:** Effective-dated Accounts (`AccntID` + Alternate/Linked Account history), Account Usage, Account Status, and Utility Providers.
- **Reports (4 Dedicated Reports):**
  1. **`Account Ledger`:** 12-month corporate ledger with numbers-only amounts, optional on-demand Archive Years, Print, and CSV export.
  2. **`CV Report`:** Streetlight-focused multi-month matrix (`From–To`), 10 pinned master columns + 5 repeating monthly columns, Snap-to-Cycle, CSV export.
  3. **`Online Payment Report`:** 3-stage reconciliation comparing **Original SOA** → **Actual Paid** (with Before-Due match detection & Fees) → **In RFP** (with Paid↔RFP variance flags & audit filters), Date Basis & Range, Source Fund breakdown, Non-SOA Borrowed Funds summary strip, Print, and CSV export.
  4. **`Historical Archive`:** On-demand reader for flat multi-year archive sheets (`Archive_2022`..`Archive_2026`).
- **Quick Printable Ledger Popup:** Reusable 12-month ledger overlay available across Bill Intake, SOA Directory, Online Pay, RFP Creation, and CV & Releases — with background historical hydration and full **Classic Slate Light/Dark** + **Warm Studio Light/Dark** theme support (plus pure white paper `@media print`).

### Stage 5 — Performance, Concurrency, Governance & Security
- **O(1) WeakMap Ledger Indexing:** Indexes workspace tables once per snapshot (~2–4 ms) so Quick Ledgers and Multi-Account Printable RFPs render in `< 1 ms` per account.
- **Multi-Layer Caching:** `45s` client snapshot cache + in-flight dedup + optimistic patching + `300s` server chunked `ScriptCache` + `24` lock-free read-only endpoints.
- **Change Approvals Safeguard:** Guarded mutations (**SOA Edit**, **RFP Edit / Add / Remove**, **RFP Cancel**, **RFP Transfer**) route through an `Approval_Requests` queue with full Before → After diffs unless the user holds the `bypass_approval` permission.
- **Special Rules Engine:** Admin-managed configurable utility/print rules + searchable built-in system rules registry.
- **Parallel-User Concurrency Protection:**
  - **Layer 1 (`ScriptLock` Hard Guards):** Atomic server-side uniqueness checks rejecting duplicate active SOAs, duplicate Online Queues, duplicate `(Entity + RFP No)`, and double-RFP'd bills.
  - **Layer 2 (`CacheService` Soft-Locks + Data Version Auto-Refresh):** Zero-sheet-write 12-minute TTL soft-locks rendering live **`In use by [User]`** / **`Printing · [User]`** badges plus zero-sheet-read data-revision polling that keeps concurrent users' queues fresh automatically.
- **Auth & RBAC (`49` Modules across `7` Tab Groups):** PBKDF2-SHA256 (`100,000` iterations), 5 role templates + per-user overrides, confirmation dialogs on mutations, and site-wide conflict-checked Audit Log.
- **Unified Smart Date Inputs:** Single `MM-DD-YYYY` component across both apps with live auto-hyphenation, shorthand parsing (`MMDD`, `t`/`today`), keyboard stepping (`↑`/`↓`), 1-click clear, and native calendar picker.
- **Distribution:** Zero-install Web App / PWA, with a verified lightweight **Tauri v2 Windows `.exe`** (~6–10 MB) packaging path available as an optional future distribution channel.

---

## 4. Complete UI/UX Feature & Button View Map (Paired with Sanitized Screenshots)

| # | Area / Top-Bar View | Sub-Tabs & Views | Key Action Buttons & Modal Views |
| :-: | :--- | :--- | :--- |
| **00** | **Sign-In** | Portal Sign-In, Theme Switchers | `Sign In`, `Light / Dark`, `Classic / Warm Studio`, `Install PWA` |
| **01** | **Operations Overview** | Executive KPI Dashboard, Pipeline Funnel, Urgent Due Strip | `Refresh`, Quick-jump pipeline cards |
| **02** | **Bill Intake** | `For_Process` Queue + Verification Form | `Ledger` popup, `+ Add Arrears / Prior Month`, `Apply Available Credit`, `Set as ₱0 Bill`, `Admin Total Override` |
| **03** | **SOA Directory** | `All`, `Active`, `Due ≤ 3d / Overdue`, `Migrated`, `Fresh 2027` | `View` modal, `Ledger` popup, `Edit` SOA modal, `Contest / Resolve`, `Integrity` modal, `Backfill Online RFPs` modal, `Export CSV` |
| **04** | **Online Pay** | `Active Queue`, `Contested` | `Queue for Online`, `Switch to Cheque`, `Override Amount/Due`, `Ledger` popup |
| **05** | **Online Desk (Built-In & PWA)** | `1. To Pay Online`, `2. For RFP`, `3. Fund Liquidation & GL`, `4. Borrowed` | `Desktop \| Mobile`, `View SOA`, `Mark Paid`, `Ledger`, `+ Log GL`, `History`, `Tag Replenished`, `Add Borrowed`, `Tag Returned`, `Export CSV` |
| **06** | **Create RFP** | `From SOA`, `From Online Payment`, `Contested` | `Encode Paper Bill` modal, `Ledger` popup, `Print Preview`, `Create RFP`, `Data Integrity` |
| **07** | **CV & Releases** | `Active RFPs`, `Pending CV/OR`, `Replenishment`, `Cancelled` | Expanded RFP Card, `Print RFP`, `Edit RFP` modal, `Record CV & Cheque`, `Encode OR`, `Receive CV`, `Advance RFPs` modal, `Ledger` popup |
| **08** | **Approvals** | `Pending`, `Approved`, `Rejected / Withdrawn` | `Approve & Execute`, `Reject`, `Withdraw`, Before → After diff inspector |
| **09** | **Reports** | `Account Ledger`, `CV Report (Streetlights)`, `Online Payment Report`, `Historical Archive` | `Include Archive Years`, `Include Non-Bill`, `Snap-to-Cycle`, `Amount Match / Audit` filter, `Print`, `Export CSV` |
| **10** | **Master Data** | `Accounts`, `Billers` | `Add / Edit Account`, `Alt Account & Linked History`, `Add / Edit Biller` |
| **11** | **Admin Console** | `Users & Access`, `Role Defaults`, `Online Desk Links`, `Special Rules`, `Lean Schema & Outbound`, `Audit Log`, `Migration & Tools` | `Create / Edit User`, `Manage PIC Links`, `Add / Edit Special Rule`, `Revert Audit Entry`, `Archive ETL`, `Force Unlock` |
