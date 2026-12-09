# Patch Notes — Utility Bills Processing Portal

All notable changes to the Utility Bills Processing Portal are documented here.

---

## v0.1.1 — 2026-12-08

### Added

- **Temporary Setup Bypass Login (`src/components/LoginView.tsx`, `src/App.tsx`)**
  - Added a temporary **"Bypass to Admin Scripts"** entry on the Login page so administrators can immediately enter the **Admin Dashboard → Database & Scripts** tab during initial setup before configuring the live User DB spreadsheet.
  - Displays a clear preview banner inside the Admin Dashboard while active; live Google Sheets reads/writes remain gated until connected. **Flagged for removal prior to production launch.**
- **In-App Database Scripts Viewer (`src/components/AdminDashboard.tsx`, `src/vite-env.d.ts`)**
  - Embedded full read-only previews with one-click **Copy Script** and **Download File** controls inside **Admin Dashboard → Database & Scripts** for:
    - `scripts/google-apps-script/Code.gs`
    - `scripts/sheets-db.mjs`
    - `scripts/hash-password.mjs`
    - `scripts/google-apps-script/README.md`

### Clarified

- **Multi-Spreadsheet Database Architecture**
  - Explicitly scoped spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` exclusively to the **User & Permissions Database** (`Users` and `AccessLevelDefaults` tabs).
  - Documented that Phase 2 operational billing features (Utility Bills, Meters, Approvals, Payment Batches) will connect to separate dedicated Google Spreadsheet(s).

---

## v0.1.0 — 2026-12-08

### Added

- **Portal Login & Google Sheets Connection (`src/components/LoginView.tsx`, `src/services/googleAuth.ts`, `src/services/sheetsDatabase.ts`)**
  - Connects directly to Google Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` under worksheet `Users` (and companion worksheet `AccessLevelDefaults`).
  - Supports both **Google Sheets API v4 (Firebase Auth Google Sign-In)** with in-memory token caching and an optional **Google Apps Script Web App Bridge** for static GitHub Pages deployments.
  - Includes a **First-Run Administrator Setup** flow when the `Users` worksheet is empty or uninitialized.
- **PBKDF2-SHA256 Password Hashing & Credential Lifecycle (`src/utils/crypto.ts`, `src/components/PasswordChangeView.tsx`)**
  - Uses Web Crypto API PBKDF2-HMAC-SHA256 (`100,000` iterations, 16-byte random salt, constant-time digest comparison) formatted as `pbkdf2_sha256$100000$<saltHex>$<hashHex>`.
  - Enforces default vs. current password rules:
    - When `current_password_hash` is empty and the user enters the matching `default_password_hash`, the portal requires an immediate personal password change before entering the workspace.
    - Once `current_password_hash` is present, only the current password is accepted and default passwords are rejected.
  - Added self-service **Change Password** view with live strength validation and explicit confirmation prior to updating Google Sheets.
- **Module-Restricted Access Control (`src/config/modules.ts`)**
  - Defined 5 access levels including **Administrator** and **Sub Administrator** alongside **Billing Supervisor**, **Billing Processor**, and **Auditor / Viewer**.
  - Defined 8 portal modules (`bills_intake`, `meter_validation`, `tariff_computation`, `invoice_approval`, `payment_batching`, `account_ledger`, `audit_reports`, `admin_users`).
  - Implemented effective permission resolution: `(AccessLevelDefaults[accessLevel] ∪ added_modules) \ removed_modules`.
- **Admin Dashboard (`src/components/AdminDashboard.tsx`, `src/components/UserEditorModal.tsx`, `src/components/PasswordResetModal.tsx`)**
  - Manage all user accounts (create, edit, enable/disable, delete, search, filter by access level and status).
  - Manually add or remove module access overrides per user, with one-click reset back to role defaults.
  - Reset user passwords back to a newly generated hashed default password (clearing `current_password_hash` to force rotation on next login).
  - Modify default accessible modules per access level in the **Access Level Defaults** matrix (Administrator-only write; Sub Administrator read-only).
  - Includes an explicit **Confirmation Modal** (`src/components/ConfirmModal.tsx`) before every mutating Google Sheets write.
  - Added **Database & Hash Utility** tab with sheet schema verification/initialization and standalone PBKDF2 hash generator.
- **Blank Welcome Page (`src/components/BlankWelcomeView.tsx`)**
  - Successful sign-in routes to a clean blank welcome workspace displaying the user's authorized module scope while billing modules await Phase 2 implementation.
- **Database Scripts & Sync Artifacts**
  - `scripts/google-apps-script/Code.gs` + `README.md` for Apps Script Web App read/write bridge.
  - `scripts/sheets-db.mjs` Node.js CLI for inspecting, initializing, reading, and writing Google Sheets.
  - `scripts/hash-password.mjs` standalone Node.js PBKDF2-SHA256 hash/verify utility.
  - `ANTIGRAVITY_SYNC.md` and `antigravity-sync.json` for GitHub-based AI Studio ↔ Antigravity state synchronization.
- **GitHub Pages Hosting Infrastructure**
  - `.github/workflows/deploy-pages.yml`, `public/.nojekyll`, `public/404.html`, and relative Vite `base` configuration.
