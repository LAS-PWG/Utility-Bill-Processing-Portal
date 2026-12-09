# Antigravity Synchronization Manifest (AI Studio → GitHub)

> **Purpose:** Keep this file synced to GitHub so **Antigravity** can immediately read the current architecture, spreadsheet boundaries, authentication rules, completed milestones, and pending handoff tasks from Google AI Studio without re-discovering context.

- **Project Name:** Utility Bills Processing Portal
- **Current Version:** `v1.3.0` (Unified Dual-Spreadsheet `Code.gs` v2.0.0 + Operational Inspector)
- **Last Updated (AI Studio):** `2026-12-09`
- **Frontend Stack:** React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Firebase Auth (Google OAuth)
- **GitHub Sync & Hosting Status:** Live on GitHub Pages (`https://las-pwg.github.io/Utility-Bill-Processing-Portal/`)

---

## 1. Multi-Spreadsheet Database Architecture

> **Important Architectural Separation:**
> Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` is dedicated **exclusively to the User & Permissions Database** (`Users` and `AccessLevelDefaults`). Operational utility billing features in Phase 2+ will use **separate dedicated Google Spreadsheet(s)** — do not place billing transaction tables inside the User DB spreadsheet.

- **User DB Google Spreadsheet ID:** `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`
  - **Sheet Initialization:** Completed (`Users` & `AccessLevelDefaults` active)
  - **Apps Script Web App (`Code.gs`):** Deployed and verified end-to-end
  - **Initial Administrator Account:** Created and verified
- **Operational Billing Spreadsheet ID:** `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`
  - **Focus Tabs (Phase 2 Initial Scope):** `For_Process`, `SOA`
  - **Unified Apps Script Bridge:** Served by the **same** `scripts/google-apps-script/Code.gs` (`v2.0.0`) and **same** `VITE_APPS_SCRIPT_URL` `/exec` endpoint, strictly isolated by spreadsheet ID allowlist (`opsInspect`, `opsReadSheet`, `opsReadMultiple`, `opsAppendRow`, `opsBatchAppendRows`, `opsUpdateRow`, `opsDeleteRow`, plus `testInspectOperationalSheet()`).
  - **Access Status:** Private Google Sheet. Republish `Code.gs` v2.0.0 via **Manage deployments → New version** (keeps the same `/exec` URL), then click **Analyze** in **Admin Dashboard → Database & Scripts → Operational Billing Sheet Inspector**.
- **Connection Modes Supported:**
  1. `apps_script` *(Default when `VITE_APPS_SCRIPT_URL` is configured)*: Unified `Code.gs` v2.0.0 serving both User DB (`syncAll` + CRUD) and Operational Billing DB (`ops*` actions) under one `/exec` URL with lock-free reads and formula-safe locked writes.
  2. `sheets_oauth`: Direct Google Sheets API v4 using `values:batchGet`, cached tab IDs, and Firebase Auth (`https://www.googleapis.com/auth/spreadsheets`, in-memory token cache).

### User DB Sheet 1: `Users` (Columns `A:M`)

| Col | Header | Description |
| :--- | :--- | :--- |
| A | `user_id` | Unique identifier (`USR-0001`, `USR-0002`, ...) |
| B | `username` | Unique login handle (case-insensitive lookup) |
| C | `full_name` | User display name |
| D | `email` | Email address (also accepted at login) |
| E | `access_level` | `administrator`, `sub_administrator`, `supervisor`, `processor`, `viewer` |
| F | `default_password_hash` | Salted PBKDF2-SHA256 hash of assigned default password |
| G | `current_password_hash` | Salted PBKDF2-SHA256 hash of user's personal password (empty until rotated) |
| H | `added_modules` | Comma-separated module keys manually granted on top of defaults |
| I | `removed_modules` | Comma-separated module keys manually revoked from defaults |
| J | `status` | `active` or `disabled` |
| K | `created_at` | ISO-8601 UTC timestamp |
| L | `updated_at` | ISO-8601 UTC timestamp |
| M | `last_login` | ISO-8601 UTC timestamp |

### User DB Sheet 2: `AccessLevelDefaults` (Columns `A:D`)

| Col | Header | Description |
| :--- | :--- | :--- |
| A | `access_level` | Role key matching `AccessLevel` enum |
| B | `default_modules` | Comma-separated list of default `ModuleKey` values |
| C | `updated_at` | ISO-8601 UTC timestamp |
| D | `updated_by` | Username of Administrator who last saved changes |

---

## 2. Security & Authentication Specification (`v1.2.0`)

- **Bypass Login Status:** **Removed** — all portal routes require verified credentials against `Users`.
- **Password Policy (TEMPORARY TESTING OVERRIDE ACTIVE):** `PASSWORD_POLICY_MODE = 'testing'` in `src/utils/crypto.ts` — minimum **4 characters** (no complexity symbols required) for faster testing. PBKDF2-SHA256 (`100,000` iterations) hashing remains strictly enforced.
  - **STANDING REMINDER TRIGGER:** Whenever the user says **"remove temporary and placeholder"**, explicitly prompt the user to remove this temporary relaxed password policy and restore `PASSWORD_POLICY_MODE = 'strict'` (8+ chars, uppercase, lowercase, number, symbol).
- **Hash Format (Standard):** `pbkdf2_sha256$100000$<32-hex-char-salt>$<64-hex-char-derived-key>`
- **Compatibility Format (Apps Script Helper):** `sha256$<saltHex>$<hashHex>`
- **Login State Machine (Verified):**
  1. Look up row in `Users` by `username` or `email`; reject if `status !== 'active'`.
  2. If `current_password_hash` is **present**: verify ONLY against `current_password_hash`. Default passwords are strictly rejected. On success → route to `BlankWelcomeView`.
  3. If `current_password_hash` is **empty**: verify against `default_password_hash`. On success → route to `PasswordChangeView` (`isForcedRotation: true`). User must save a new personal password into `current_password_hash` before entering `BlankWelcomeView`.
- **Write Safety:** Every Google Sheets mutation requires explicit user confirmation via `src/components/ConfirmModal.tsx` and sanitizes formula trigger prefixes (`=`, `+`, `-`, `@`).

---

## 3. Environment Variables & GitHub Pages Configuration

| Variable | Where to Set | Purpose |
| :--- | :--- | :--- |
| `VITE_SPREADSHEET_ID` | GitHub Actions Variables / AI Studio | User DB spreadsheet ID (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) |
| `VITE_USERS_SHEET_NAME` | GitHub Actions Variables / AI Studio | User worksheet name (`Users`) |
| `VITE_APPS_SCRIPT_URL` | AI Studio Secrets & GitHub Actions Variables | Deployed `Code.gs` Web App `/exec` URL |
| `GOOGLE_SHEETS_ACCESS_TOKEN` | Local terminal only (CLI script) | Short-lived OAuth bearer token for `scripts/sheets-db.mjs` |

---

## 4. Access Levels & Module Registry

- **Active Modules:**
  - `admin_users` — Admin Dashboard (User accounts, password resets, Access Level Defaults matrix, Database & Scripts viewer, PBKDF2 hash generator)
- **Phase 2 Modules (Pending Separate Operational Billing Spreadsheet):**
  - `bills_intake`, `meter_validation`, `tariff_computation`, `invoice_approval`, `payment_batching`, `account_ledger`, `audit_reports`
- **Effective Module Formula:**
  `Effective(user) = (AccessLevelDefaults[user.accessLevel] ∪ user.addedModules) \ user.removedModules`

---

## 5. Completed Milestones & Next Phase Queue

### Phase 1 Completed
- [x] Portal authentication, PBKDF2-SHA256 hashing, strict password policy, forced default-password rotation, and self-service password change
- [x] Role- and module-restricted access control (Administrator, Sub Administrator, Supervisor, Processor, Viewer) with editable default matrix and manual per-user overrides
- [x] User DB Google Sheets & Apps Script bridge deployed, initialized, and end-to-end verified
- [x] Temporary bypass login, testing password mode, and sample placeholders removed
- [x] GitHub Pages live deployment verified (`https://las-pwg.github.io/Utility-Bill-Processing-Portal/`)
- [x] Optimized single-call `syncAll`, lock-free Apps Script reads, `values:batchGet`, and instant post-write local state updates

### Immediate & Phase 2 Next Steps
1. **Publish Unified `Code.gs` v2.0.0 (Keeps Same `/exec` URL)**: Copy `Code.gs` from **Admin Dashboard → Database & Scripts** into your existing Apps Script project → Save → **Deploy → Manage deployments → Edit → Version: New version → Deploy**.
2. **Inspect `For_Process` and `SOA` Schema**: Click **Analyze** in **Admin Dashboard → Database & Scripts → Operational Billing Sheet Inspector** (automatically uses your connected `/exec` URL) and click **Copy Schema JSON** so Phase 2 modules map directly to the exact columns.
3. **Restore Strict Password Policy Before Production**: Switch `PASSWORD_POLICY_MODE` in `src/utils/crypto.ts` back to `'strict'` (and prompt the user whenever they say *"remove temporary and placeholder"*).
4. **Phase 2 Operational Modules**: Build `For_Process` and `SOA` operational workflows behind the existing `ModuleKey` gates.
