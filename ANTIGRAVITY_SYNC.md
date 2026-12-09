# Antigravity Synchronization Manifest (AI Studio → GitHub)

> **Purpose:** Keep this file synced to GitHub so **Antigravity** can immediately read the current architecture, spreadsheet boundaries, authentication rules, completed milestones, and pending handoff tasks from Google AI Studio without re-discovering context.

- **Project Name:** Utility Bills Processing Portal
- **Current Version:** `v0.1.1`
- **Last Updated (AI Studio):** `2026-12-08`
- **Frontend Stack:** React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Firebase Auth (Google OAuth)
- **Hosting Target:** GitHub Pages (`.github/workflows/deploy-pages.yml`, `base: './'`)

---

## 1. Multi-Spreadsheet Database Architecture

> **Important Architectural Separation:**
> Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` is dedicated **exclusively to the User & Permissions Database** (`Users` and `AccessLevelDefaults`). Operational utility billing features in Phase 2+ will use **separate dedicated Google Spreadsheet(s)** — do not place billing transaction tables inside the User DB spreadsheet.

- **User DB Google Spreadsheet ID:** `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`
- **Operational Billing Spreadsheet ID(s):** *Pending Phase 2 configuration*
- **Connection Modes Supported for User DB:**
  1. `sheets_oauth`: Direct Google Sheets API v4 from the browser using Firebase Auth (`GoogleAuthProvider`, scope `https://www.googleapis.com/auth/spreadsheets`, in-memory access token cache only).
  2. `apps_script`: POST bridge to deployed Google Apps Script Web App (`scripts/google-apps-script/Code.gs`), recommended for public GitHub Pages deployments where end users do not hold Google Sheet edit permissions.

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

## 2. Authentication, Bypass Flag & Password Hash Specification

- **Hash Format (Standard):** `pbkdf2_sha256$100000$<32-hex-char-salt>$<64-hex-char-derived-key>`
- **Compatibility Format (Apps Script Helper):** `sha256$<saltHex>$<hashHex>`
- **Temporary Setup Bypass (ACTIVE IN v0.1.1 — REMOVE BEFORE PRODUCTION):**
  - `LoginView` currently exposes a **"Bypass to Admin Scripts"** button (`handleBypassLogin` in `src/App.tsx`) that enters an in-memory Administrator preview session directly on **Admin Dashboard → Database & Scripts** so the owner can view, copy, and download `Code.gs`, `sheets-db.mjs`, and `hash-password.mjs` before deploying the User DB scripts.
  - **Pre-production TODO:** Remove `onBypassLogin` / `handleBypassLogin` once the User DB spreadsheet and initial Administrator account are live.
- **Standard Login State Machine:**
  1. Look up row in `Users` by `username` or `email`; reject if `status !== 'active'`.
  2. If `current_password_hash` is **present**: verify ONLY against `current_password_hash`. Default passwords are strictly rejected. On success → route to `BlankWelcomeView`.
  3. If `current_password_hash` is **empty**: verify against `default_password_hash`. On success → route to `PasswordChangeView` (`isForcedRotation: true`). User must save a new personal password (different from default, meeting complexity rules) into `current_password_hash` before entering `BlankWelcomeView`.
- **Write Safety:** Every Google Sheets mutation requires explicit user confirmation via `src/components/ConfirmModal.tsx` and sanitizes formula trigger prefixes (`=`, `+`, `-`, `@`).

---

## 3. Environment Variables & Secrets Checklist

| Variable | Where to Set | Purpose |
| :--- | :--- | :--- |
| `VITE_SPREADSHEET_ID` | GitHub Actions Variables / `.env` | User DB spreadsheet ID (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) |
| `VITE_USERS_SHEET_NAME` | GitHub Actions Variables / `.env` | User worksheet name (`Users`) |
| `VITE_APPS_SCRIPT_URL` | GitHub Actions Variables / `.env` | Deployed `Code.gs` Web App `/exec` URL for GitHub Pages |
| `VITE_BASE_PATH` | GitHub Actions Workflow | Static asset base path (`./`) |
| `GOOGLE_SHEETS_ACCESS_TOKEN` | Local CLI shell env only (never committed) | Short-lived OAuth bearer token for `scripts/sheets-db.mjs` |
| `GEMINI_API_KEY` | AI Studio Secrets (optional) | Only needed if AI features are added in future phases |

---

## 4. Access Levels & Module Registry

- **Modules (`src/config/modules.ts`):**
  - `bills_intake` (Pending release — separate billing spreadsheet)
  - `meter_validation` (Pending release — separate billing spreadsheet)
  - `tariff_computation` (Pending release — separate billing spreadsheet)
  - `invoice_approval` (Pending release — separate billing spreadsheet)
  - `payment_batching` (Pending release — separate billing spreadsheet)
  - `account_ledger` (Pending release — separate billing spreadsheet)
  - `audit_reports` (Pending release — separate billing spreadsheet)
  - `admin_users` (**Active** — unlocks Admin Dashboard, User DB spreadsheet)
- **Effective Module Formula:**
  `Effective(user) = (AccessLevelDefaults[user.accessLevel] ∪ user.addedModules) \ user.removedModules`

---

## 5. Key Files Map

- `src/App.tsx` — Main portal shell, auth state, temporary setup bypass, confirmation modal orchestration
- `src/vite-env.d.ts` — Vite client + `?raw` script import types
- `src/config/modules.ts` — User DB spreadsheet ID, headers, modules, access levels, effective module calculation
- `src/utils/crypto.ts` — Web Crypto PBKDF2-SHA256 hashing, verification, strength check, temp password generator
- `src/services/googleAuth.ts` — Firebase Auth + Google Sheets OAuth (`SCOPES`) with in-memory token cache
- `src/services/sheetsDatabase.ts` — Google Sheets v4 & Apps Script bridge CRUD implementation for User DB
- `src/components/LoginView.tsx` — Portal login, connection switcher, first-run Administrator bootstrap, temporary bypass button
- `src/components/PasswordChangeView.tsx` — Forced first-login password change & self-service password update
- `src/components/BlankWelcomeView.tsx` — Blank post-login welcome page showing authorized module scope
- `src/components/AdminDashboard.tsx` — User directory, default modules matrix editor, live Database Scripts viewer (copy/download), PBKDF2 hash generator
- `src/components/UserEditorModal.tsx` — Create/edit user + manual module add/remove overrides
- `src/components/PasswordResetModal.tsx` — Admin password reset back to hashed default password
- `src/components/ConfirmModal.tsx` — Explicit confirmation gate before spreadsheet writes
- `scripts/google-apps-script/Code.gs` — Deployable Apps Script Web App bridge for User DB
- `scripts/sheets-db.mjs` — Node.js Google Sheets read/write CLI for User DB
- `scripts/hash-password.mjs` — Standalone Node.js PBKDF2 hash/verify CLI
- `.github/workflows/deploy-pages.yml` — Automated GitHub Pages CI/CD pipeline
- `PATCH_NOTES.md` — Release changelog

---

## 6. Next Handoff Priorities for Antigravity / Phase 2

1. Deploy `scripts/google-apps-script/Code.gs` inside spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` and configure `VITE_APPS_SCRIPT_URL` in GitHub repository variables.
2. Initialize the first Administrator account in `Users`, then **remove the temporary setup bypass login** before production go-live.
3. Configure separate Google Spreadsheet ID(s) for Phase 2 operational billing modules (`bills_intake`, `meter_validation`, `tariff_computation`, `invoice_approval`, `payment_batching`, `account_ledger`, `audit_reports`).
4. Keep `PATCH_NOTES.md`, `ANTIGRAVITY_SYNC.md`, and `antigravity-sync.json` updated on every milestone merge.
