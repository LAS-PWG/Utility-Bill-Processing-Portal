# Patch Notes — Utility Bills Processing Portal

All notable changes to the Utility Bills Processing Portal are documented here.

---

## v1.4.0 — 2026-12-09

### Phase 2 — 4-Pane SOA Processing Workbench (`For_Process` → `SOA`)
- **4-Pane Operational Interface (`src/components/SoaProcessingWorkbench.tsx`, `src/components/ScannedBillViewer.tsx`)**
  - **Left Column (3 Stacked Panes):**
    1. **For Process** — Lists pending utility web app submissions (`For_Process`) ready for SOA transfer, flagging `UNREADABLE` fields and arithmetic mismatches.
    2. **Duplicates** — Automatically flags `For_Process` items whose **`Account No + Year + Month + Transaction Type`** combination already exists in `RFP_Request`, `Migrated_Bills_2025`, or active `SOA` rows (displaying the exact source tab and reference ID).
    3. **Encoded SOA · No RFP** — Lists encoded `SOA` rows that do not yet have a corresponding `RFP_Request`, with an optional toggle to include `Cancelled` SOAs.
  - **Right Main Pane (Split SOA Details & Scanned Bill Viewer):**
    - Prefills verified fields from `For_Process` while leaving `UNREADABLE` and `NOT ON BILL` values blank; marks `Grace Period`, `Arrear`, and `Amount Before Due` as optional.
    - Supports **Manual On-Hand SOA Entry** (`+ Manual SOA`) with account lookup autocomplete (`LUT_Accnts` / `LUT_Sites`) for bills that bypassed the submission web app.
    - Supports all 9 exact SOA Transaction Types (`Bills`, `Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`, `SD Update`, `LBC`) plus **Cancel SOA** (`Type = Cancelled`, preserving audit rows while freeing the duplicate key).
    - Embedded **Scanned Bill Viewer** supporting Google Drive file/folder embeds, direct images with zoom/rotate, external open links, and local PDF/image scan previews.
    - Live duplicate checking, arithmetic check (`Arrear + Current Due` vs. `Total Due`), header-mapped writes safeguarding the `O`/`P` column swap (`Amount Before Due` vs. `Total Due`), and `ConfirmModal` approval before every Google Sheets write.
- **Unified Apps Script Bridge v2.1.0 (`scripts/google-apps-script/Code.gs`)**
  - Upgraded `readOperationalSheet_` to automatically extract clickable URLs from Google Sheets RichText links, Smart Chips, and `=HYPERLINK(...)` formulas (fixing blank display values in `For_Process` Col C `Drive Folder Link`).
  - Hardened `opsReadMultiple` so reading all 7 operational/lookup tabs in 1 lock-free POST tolerates empty or missing optional tabs cleanly.
- **Module Access & Navigation (`src/config/modules.ts`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/components/BlankWelcomeView.tsx`)**
  - Activated `ModuleKey.BillsIntake` (`SOA Processing`) behind existing role/override module gates.

---

## v1.3.0 — 2026-12-09

### Unified Single Apps Script Bridge (`scripts/google-apps-script/Code.gs` v2.0.0)
- Merged User DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) and Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`: `For_Process`, `SOA`) into a **single `Code.gs` deployment** sharing your existing `/exec` URL (`VITE_APPS_SCRIPT_URL`) — no second URL or secret needed.
- Enforced strict spreadsheet ID isolation per action group (User DB actions can never access the Billing sheet and vice versa).
- Operational actions added: lock-free `opsInspect`, `opsReadSheet`, `opsReadMultiple`, plus locked formula-safe `opsAppendRow`, `opsBatchAppendRows`, `opsUpdateRow` (partial cell patches preserving formulas), and `opsDeleteRow`, alongside `testInspectOperationalSheet()`.
- Connected **Operational Billing Sheet Inspector** (`src/components/OperationalSheetInspector.tsx`) directly to the portal's existing `VITE_APPS_SCRIPT_URL` and removed the redundant separate `OperationalBilling.gs` file.

---

## v1.2.1 — 2026-12-08

### Added
- **Operational Billing Apps Script Bridge (`scripts/google-apps-script/OperationalBilling.gs`)**
  - Dedicated read/write Apps Script Web App pinned to operational spreadsheet `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` (`For_Process`, `SOA`), isolated from the User DB spreadsheet.
  - Lock-free reads (`inspect`, `readSheet`, `readMultiple`) with formula-column detection and a direct editor helper (`testInspectOperationalSheet()`).
  - Locked, formula-safe writes (`appendRow`, `batchAppendRows`, `updateRow` partial cell patches, `deleteRow`) with cell formula-injection sanitization.
- **In-App Viewer & Inspector Integration (`src/components/AdminDashboard.tsx`, `src/components/OperationalSheetInspector.tsx`)**
  - Added `OperationalBilling.gs` to **Admin Dashboard → Database & Scripts** for 1-click Copy/Download and enabled Apps Script URL inspection mode directly in the Operational Sheet Inspector.

---

## v1.2.0 — 2026-12-08

### Added
- **Portal Brand Icon & Favicon (`public/favicon.svg`, `src/components/PortalLogo.tsx`, `index.html`, `src/components/TopBar.tsx`, `src/components/LoginView.tsx`)**
  - Designed a custom scalable SVG icon & favicon inspired by the layered blue-to-teal-to-emerald flow chevrons with a curled document corner on a dark navy squircle.
  - Wired relative `./favicon.svg` (compatible with both AI Studio and GitHub Pages subpath hosting) and integrated `PortalLogo` cleanly into `TopBar` and `LoginView`.
- **Read-Only Operational Billing Sheet Inspector (`src/services/sheetsDatabase.ts`, `src/components/OperationalSheetInspector.tsx`, `src/components/AdminDashboard.tsx`)**
  - Registered operational billing spreadsheet `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` (focus tabs: `For_Process`, `SOA`).
  - Because the spreadsheet is private, added a strictly read-only Google Sheets OAuth schema analyzer inside **Admin Dashboard → Database & Scripts** that extracts tab metadata, header rows, inferred column types, distinct values, shared headers, and 1-click JSON export.

### Changed (Temporary Testing Override — Flagged for Cleanup)
- **Lowered Password Standard (`src/utils/crypto.ts`, `src/components/PasswordChangeView.tsx`, `src/components/LoginView.tsx`, `src/components/UserEditorModal.tsx`, `src/components/PasswordResetModal.tsx`)**
  - Set `PASSWORD_POLICY_MODE = 'testing'` (4+ character minimum, 6-char simple auto-generated defaults) while keeping PBKDF2-SHA256 (`100,000` iterations) hashing active.
  - **Standing Reminder:** Prompt to restore `PASSWORD_POLICY_MODE = 'strict'` (8+ chars, upper, lower, digit, symbol) whenever the user says *"remove temporary and placeholder"*.

---

## v1.1.0 — 2026-12-08

### Performance Optimizations (Read, Write & Sync)

- **Single-Request Batched Sync (`scripts/google-apps-script/Code.gs`, `src/services/sheetsDatabase.ts`)**
  - Added a batched `syncAll` action in `Code.gs` returning spreadsheet inspection, `Users`, and `AccessLevelDefaults` in **1 round-trip** instead of 3 sequential calls (with automatic parallel `Promise.all` fallback for older deployments).
  - Removed `LockService` locking from read-only Apps Script actions (`syncAll`, `inspect`, `readUsers`, `readAccessDefaults`) so reads never queue behind locks.
  - Switched Google Sheets API v4 reads to `values:batchGet` and cached worksheet tab IDs in memory to eliminate redundant metadata calls on deletes/writes.
  - Added in-flight sync deduplication and eliminated a duplicate sync trigger when switching Apps Script mode.
- **Fast Single-Call Writes & Instant State Updates (`src/App.tsx`, `src/services/sheetsDatabase.ts`, `scripts/google-apps-script/Code.gs`)**
  - Replaced `sheet.appendRow()` in `Code.gs` with direct `getRange(nextRow, ...).setValues(...)` returning the exact `rowIndex`.
  - `createUser`, `updateUser`, `deleteUser`, `saveAccessDefaults`, and password updates now apply returned records directly to local React state without triggering a slow 3-call full directory reload after every write.

---

## v1.0.2 — 2026-12-08

### Fixed

- **GitHub Pages Peer Dependency Resolution (`.github/workflows/deploy-pages.yml`)**
  - Updated the workflow install step to `npm install --legacy-peer-deps` to prevent `ERESOLVE` peer-dependency conflicts with Vite 8 / Tailwind v4 on GitHub Actions runners.

---

## v1.0.1 — 2026-12-08

### Fixed

- **GitHub Pages Actions Build (`.github/workflows/deploy-pages.yml`)**
  - Removed `cache: "npm"` and replaced strict `npm ci` with lockfile-aware `npm install` fallback (resolves `Dependencies lock file is not found` when syncing from AI Studio's `bun.lock` workspace) and bumped runner Node version to `22`.

---

## v1.0.0 — 2026-12-08 (Phase 1 Production-Ready)

### Security Hardening & Cleanup

- **Removed Temporary Setup Bypass (`src/App.tsx`, `src/components/LoginView.tsx`, `src/components/AdminDashboard.tsx`)**
  - Removed all temporary setup bypass login paths and preview banners. Access to the Admin Dashboard and User DB scripts is now strictly restricted to authenticated accounts with the `admin_users` module.
- **Restored Strict Password Policy (`src/utils/crypto.ts`, `src/components/PasswordChangeView.tsx`)**
  - Removed temporary 4-character testing mode and re-enabled full complexity enforcement: minimum 8 characters, uppercase letter, lowercase letter, numeric digit, and special symbol, stored as salted PBKDF2-SHA256 digests (`100,000` iterations).
- **Cleaned Up Sample Placeholders (`src/components/LoginView.tsx`, `src/components/UserEditorModal.tsx`, `README.md`)**
  - Replaced sample person/email placeholder strings with clean neutral prompts across login and user management forms.

### Verified Phase 1 Capabilities

- Live User DB connection to Google Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` (`Users` & `AccessLevelDefaults`) via deployed Apps Script Web App (`VITE_APPS_SCRIPT_URL`) and Google Sheets API v4.
- Initial Administrator account verified; default-password forced rotation, personal-password-only login enforcement, self-service password change, Admin Dashboard CRUD, editable access-level defaults, and per-user module overrides all confirmed working.

---

## v0.1.3 — 2026-12-08

### Changed (Temporary Testing Mode — Superseded in v1.0.0)

- Temporarily relaxed password minimum to 4 characters during end-to-end credential flow testing.

---

## v0.1.2 — 2026-12-08

### Added & Improved

- Apps Script environment auto-connect with masked connection status in `LoginView`.
- Cleaned `.env.example` to keep only portal configuration variables.
- Deployed `Code.gs`, executed `initializePortalSheets()`, configured `VITE_APPS_SCRIPT_URL`, and synced repository to GitHub.

---

## v0.1.1 — 2026-12-08

### Added

- In-app Database Scripts Viewer (Copy & Download for `Code.gs`, `sheets-db.mjs`, `hash-password.mjs`, and deployment guide) inside **Admin Dashboard → Database & Scripts**.
- Documented strict separation between the User DB spreadsheet and future Phase 2 operational billing spreadsheets.

---

## v0.1.0 — 2026-12-08

### Added

- Initial Utility Bills Processing Portal with Google Sheets User DB, PBKDF2-SHA256 hashing, default vs. current password enforcement, module-restricted RBAC (including Administrator and Sub Administrator), Admin Dashboard, Blank Welcome Page, database scripts, Antigravity sync files, and GitHub Pages workflow.
