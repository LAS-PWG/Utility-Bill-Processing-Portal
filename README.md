# Utility Bills Processing Portal

A role- and module-restricted **Utility Bills Processing Portal** (`index.html`) paired with a **Standalone Online Payment Desk PWA** (`online-desk.html`), backed by **7 strictly isolated Google Spreadsheets** through one unified **Google Apps Script Web App (`scripts/google-apps-script/Code.gs`, `v2.17.3`)**.

- **Auth & RBAC:** User-List-Only login (`Users` sheet, PBKDF2-SHA256 `100,000` iterations), mandatory first-login password rotation, 5 Access Level templates across **48** granular permissions, per-user module overrides, and Admin-managed per-PIC no-login Online Desk links (`Online_Desk_Access`).
- **Core Workflows:** Bills Intake (`For_Process` OCR + Paper Bills + Arrears/Advances parity), SOA Directory & Contested Hold, Online Payment Queue & 4-Tab Online Payment Desk (incl. `GL_Tracker` & `Online_Borrowed`), RFP Creation / 2-Up Smart Print / Multi-Page Drive PDF attachments / CV & OR Releases, Parallel-User Concurrency Protection (`ScriptLock` uniqueness guards + `CacheService` live soft-locks + auto-refreshing queues), Change Approvals, Special Rules, Reports, and On-Demand Historical Archive.

## Quick Start (Local)

```bash
npm install
npm run dev
```

## Unified Apps Script Bridge

Authenticated Administrators can view, copy, or download `Code.gs` inside **Admin Console → System & Developer → Scripts & Tools**, or directly from the repository:

- **`scripts/google-apps-script/Code.gs`** (`v2.17.3`): Unified 7-spreadsheet Google Apps Script Web App bridge (see `scripts/google-apps-script/README.md`).

## GitHub Pages Hosting & Environment Variables

1. Push the repository to GitHub on branch `main`.
2. In GitHub: **Settings → Pages → Build and deployment → Source → GitHub Actions**.
3. In **Settings → Secrets and variables → Actions → Variables**, set:
   - `VITE_APPS_SCRIPT_URL` = your deployed `Code.gs` Web App `/exec` URL
   - *(Optional overrides)* `VITE_SPREADSHEET_ID` (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) and `VITE_USERS_SHEET_NAME` (`Users`)
4. Every push to `main` (or manual run from the **Actions** tab) triggers `.github/workflows/deploy-pages.yml` to build and publish `dist/` with `public/.nojekyll` and `public/404.html`.

## Living Documentation & Sync Manifests

- **`SYSTEM_ARCHITECTURE_AND_DATA_FLOW.md`**: End-to-end architecture, data flows, workbooks, RBAC, and workflow reference.
- **`PATCH_NOTES.md`**: Versioned release history, Planned Roadmap, and Monitored Temporary Code Registry.
- **`ANTIGRAVITY_SYNC.md`** & **`antigravity-sync.json`**: Live handoff manifests for syncing between AI Studio, GitHub, and Antigravity.
