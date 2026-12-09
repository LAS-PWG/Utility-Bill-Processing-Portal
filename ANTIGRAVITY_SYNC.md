# Antigravity Synchronization Manifest (AI Studio → GitHub)

> **Purpose:** Keep this file synced to GitHub so **Antigravity** can immediately read the current architecture, spreadsheet boundaries, authentication rules, completed milestones, and pending handoff tasks from Google AI Studio without re-discovering context.

- **Project Name:** Utility Bills Processing Portal
- **Current Version:** `v1.1.0` (Phase 1 Hardened + Optimized Sync/IO)
- **Last Updated (AI Studio):** `2026-12-08`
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
- **Operational Billing Spreadsheet ID(s):** *Pending Phase 2 creation*
- **Connection Modes Supported for User DB:**
  1. `apps_script` *(Default when `VITE_APPS_SCRIPT_URL` is configured)*: Single-request `syncAll` POST bridge (`scripts/google-apps-script/Code.gs` v1.1.0, lock-free reads, direct `setValues` writes returning `rowIndex`, with automatic parallel fallback for v1.0 deployments).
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

## 2. Security & Authentication Specification (Hardened v1.0.0)

- **Bypass Login Status:** **Removed** — all portal routes require verified credentials against `Users`.
- **Password Policy:** **Strict** — minimum 8 characters, uppercase, lowercase, numeric digit, and special symbol (`!@#$%`).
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
1. **Update Deployed `Code.gs` to v1.1.0 (Optional but Recommended for Maximum Speed)**: Copy updated `Code.gs` from **Admin Dashboard → Database & Scripts** into Apps Script, then **Deploy → Manage deployments → Edit → Version: New version → Deploy** (keeps the exact same `/exec` URL).
2. **Phase 2 Operational Modules**: Once the separate Utility Bills Google Spreadsheet(s) are created, connect and implement `bills_intake`, `meter_validation`, `tariff_computation`, `invoice_approval`, `payment_batching`, `account_ledger`, and `audit_reports` behind their existing `ModuleKey` gates.
