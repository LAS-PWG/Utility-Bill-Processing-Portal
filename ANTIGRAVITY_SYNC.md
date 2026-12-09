# Antigravity Synchronization Manifest (AI Studio → GitHub)

> **Purpose:** Keep this file synced to GitHub so **Antigravity** can immediately read the current architecture, spreadsheet boundaries, operational schemas, authentication rules, completed milestones, and pending handoff tasks from Google AI Studio without re-discovering context.

- **Project Name:** Utility Bills Processing Portal
- **Current Version:** `v1.4.0` (Phase 2 — 4-Pane SOA Processing Workbench + Unified `Code.gs` v2.1.0)
- **Last Updated (AI Studio):** `2026-12-09`
- **Frontend Stack:** React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Firebase Auth (Google OAuth)
- **GitHub Sync & Hosting Status:** Live on GitHub Pages (`https://las-pwg.github.io/Utility-Bill-Processing-Portal/`)

---

## 1. Multi-Spreadsheet Database Architecture

> **Strict Architectural Isolation:**
> Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` is dedicated **exclusively to the User & Permissions Database** (`Users` and `AccessLevelDefaults`). Operational utility billing data lives strictly in `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` (`Utility Bill V2027`). Both are served by a single unified `Code.gs` (`v2.1.0`) deployment with strict per-action-group spreadsheet ID allowlists.

- **User DB Google Spreadsheet ID:** `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`
  - **Tabs:** `Users` (`A:M`), `AccessLevelDefaults` (`A:D`)
  - **Status:** Initialized, deployed, and verified end-to-end
- **Operational Billing Spreadsheet ID (`Utility Bill V2027`):** `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`
  - **All 13 Workbook Tabs:** `For_Process`, `SOA`, `IR_SiteSub`, `IR_BillAIRead`, `RFP_Request`, `PRF`, `CV_OR`, `Migrated_Bills_2025`, `LUT_Accnts`, `LUT_AccntStatus`, `LUT_AccntUsage`, `LUT_Dropdown`, `LUT_Sites`
  - **Active Phase 2 Tabs:** `For_Process`, `SOA`, `RFP_Request`, `Migrated_Bills_2025`, `LUT_Accnts`, `LUT_Sites`, `LUT_Dropdown`
  - **Unified Apps Script Bridge:** `scripts/google-apps-script/Code.gs` (`v2.1.0`, same `VITE_APPS_SCRIPT_URL` `/exec` endpoint) with lock-free reads, RichText/Smart-Chip/`=HYPERLINK()` Drive URL extraction, resilient `opsReadMultiple`, and locked formula-safe writes (`opsAppendRow`, `opsUpdateRow`, `opsDeleteRow`).
- **Connection Modes Supported:**
  1. `apps_script` *(Default when `VITE_APPS_SCRIPT_URL` is configured)*: Unified `Code.gs` v2.1.0 serving both User DB (`syncAll` + CRUD) and Operational Billing DB (`ops*` actions) under one `/exec` URL.
  2. `sheets_oauth`: Direct Google Sheets API v4 using `values:batchGet` and Firebase Auth (`https://www.googleapis.com/auth/spreadsheets`, in-memory token cache).

### Operational Billing Schema — `For_Process` (`A:P`)

| Col | Header | Formula Protected? | Notes |
| :---: | :--- | :---: | :--- |
| A | `Request ID` | No | Web app submission ID (`REQ-YYYYMMDD-XXXX`) |
| B | `Account Number` | No | Composite key `{AccountNo}_{Site}_{Payee}` |
| C | `Drive Folder Link` | No | Clickable Drive URL / Smart Chip (extracted via RichText in `Code.gs` v2.1.0) |
| D | `AccountNo` | **YES** | Formula-extracted clean account number — never overwrite |
| E | `Site` | No | 3-letter site code (e.g., `CDC`, `CPS`, `VZB`) |
| F | `Payee` | No | Utility provider name |
| G | `Developer` | **YES** | Formula lookup from `LUT_Sites` — never overwrite |
| H–P | `Cycle From`, `Cycle To`, `AI Due Date`, `Grace Period`, `Consumption`, `Arrears`, `Current Amount`, `Total Amount`, `Amount Before Due` | No | Upstream AI OCR outputs (`UNREADABLE` / `NOT ON BILL` cleared to blank when prefilling SOA) |

### Operational Billing Schema — `SOA` (`A:P`)

| Col | Header | Required / Optional | Notes |
| :---: | :--- | :---: | :--- |
| A | `SOA ID` | Required | Prefilled from `Request ID` or auto-generated (`SOA-YYYYMM-XXXX`) for manual on-hand entries |
| B | `Type` | Required | `Bills`, `Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`, `SD Update`, `LBC`, or `Cancelled` |
| C | `Year` | Required | 4-digit billing year (e.g., `2026`) |
| D | `Month` | Required | Full month name (`January` .. `December`) |
| E | `Account No` | Required | Clean utility account number (autocomplete via `LUT_Accnts`) |
| F | `Link` | Optional | Google Drive file/folder link for scanned bill viewer |
| G | `Developer` | Required | Developer entity code (e.g., `CDC`, `TNADC`) |
| H–J | `From`, `To`, `Due Date` | Required | Verified billing cycle and due dates |
| K | `Grace Period` | **Optional** | May not exist on bill |
| L | `Consumption` | Optional/Bills | Meter usage with unit (e.g., `28 kWh`, `9 cu.m`) |
| M | `Arrear` | **Optional** | Previous unpaid balance |
| N | `Current Due` | Required | Current billing period amount |
| O | `Amount Before Due` | **Optional** | **Note column swap vs. `For_Process`:** Col O is `Amount Before Due` in `SOA` |
| P | `Total Due` | Required | **Note column swap vs. `For_Process`:** Col P is `Total Due` in `SOA` |

### Phase 2 Workflow & Duplicate Rules (`src/services/billingService.ts`)

- **Duplicate Key Rule:** Strictly dictated by the 4-field combination **`Account No + Year + Month + Type`** (case-insensitive, base account number normalized before `_`, full month name normalized).
- **Duplicate Check Sources:** `RFP_Request`, `Migrated_Bills_2025`, and active non-cancelled `SOA` rows.
- **4-Pane Interface (`src/components/SoaProcessingWorkbench.tsx`):**
  - Left 3 stacked panes: **For Process** (ready to transfer), **Duplicates** (matched against `RFP_Request`/`Migrated_Bills_2025`/`SOA`), and **Encoded SOA · No RFP** (with optional `Cancelled` filter).
  - Right main pane: Split **SOA Details Editor** (prefill with `UNREADABLE` cleared, manual on-hand entry, live duplicate & arithmetic checks, Cancel SOA action) + **Linked Scanned Bill Viewer** (`src/components/ScannedBillViewer.tsx`).

---

## 2. User DB Schema (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`)

- **`Users` (`A:M`):** `user_id`, `username`, `full_name`, `email`, `access_level`, `default_password_hash`, `current_password_hash`, `added_modules`, `removed_modules`, `status`, `created_at`, `updated_at`, `last_login`
- **`AccessLevelDefaults` (`A:D`):** `access_level`, `default_modules`, `updated_at`, `updated_by`

---

## 3. Security & Authentication Specification

- **Bypass Login Status:** **Removed** — all portal routes require verified credentials against `Users`.
- **Password Policy (TEMPORARY TESTING OVERRIDE ACTIVE):** `PASSWORD_POLICY_MODE = 'testing'` in `src/utils/crypto.ts` — minimum **4 characters** (no complexity symbols required) for faster testing. PBKDF2-SHA256 (`100,000` iterations) hashing remains strictly enforced.
  - **STANDING REMINDER TRIGGER:** Whenever the user says **"remove temporary and placeholder"**, explicitly prompt the user to remove this temporary relaxed password policy and restore `PASSWORD_POLICY_MODE = 'strict'` (8+ chars, uppercase, lowercase, number, symbol).
- **Write Safety:** Every Google Sheets mutation (User DB and Operational Billing DB) requires explicit user confirmation via `src/components/ConfirmModal.tsx` and sanitizes formula trigger prefixes (`=`, `+`, `-`, `@`).

---

## 4. Access Levels & Module Registry

- **Active Modules:**
  - `bills_intake` — **SOA Processing** (4-pane `For_Process` → `SOA` workbench, duplicate checking, manual on-hand SOA entry, SOA updates & cancellation, scanned bill viewer)
  - `admin_users` — **Admin Dashboard** (User accounts, password resets, Access Level Defaults matrix, Operational Sheet Inspector, Database & Scripts viewer, PBKDF2 hash generator)
- **Upcoming Phase 2+ Modules:**
  - `meter_validation`, `tariff_computation`, `invoice_approval` (`RFP_Request`), `payment_batching` (`PRF` / `CV_OR`), `account_ledger` (`LUT_Accnts`), `audit_reports`
- **Effective Module Formula:**
  `Effective(user) = (AccessLevelDefaults[user.accessLevel] ∪ user.addedModules) \ user.removedModules`

---

## 5. Completed Milestones & Immediate Next Steps

### Completed
- [x] Phase 1: Auth, PBKDF2-SHA256, forced default-password rotation, RBAC, Admin Dashboard, GitHub Pages live deploy
- [x] Unified Dual-Spreadsheet `Code.gs` (`v2.1.0`) with RichText Drive link extraction & resilient `opsReadMultiple`
- [x] Phase 2 (`For_Process` → `SOA`): 4-pane SOA Processing Workbench, `RFP_Request`/`Migrated_Bills_2025`/`SOA` duplicate engine, manual on-hand SOA entry, SOA Transaction Types + Cancel workflow, and Scanned Bill Viewer

### Immediate Next Steps
1. **Republish Unified `Code.gs` v2.1.0 (Keeps Same `/exec` URL):** Copy `Code.gs` from **Admin Dashboard → Database & Scripts** → Save in Apps Script → **Deploy → Manage deployments → Edit → Version: New version → Deploy** so clickable Drive links in `For_Process` Col C load automatically in the Scanned Bill Viewer.
2. **Next Operational Stage (`SOA` → `RFP_Request` → `CV_OR`):** Inspect `RFP_Request` (31 cols) and `LUT_Accnts` (15 cols) schemas to build the RFP generation and disbursement batching workflow.
3. **Restore Strict Password Policy Before Production:** Switch `PASSWORD_POLICY_MODE` in `src/utils/crypto.ts` back to `'strict'` (prompt automatically whenever the user says *"remove temporary and placeholder"*).
