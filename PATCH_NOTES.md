# Patch Notes — Utility Bills Processing Portal

All notable changes to the Utility Bills Processing Portal are documented here.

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
