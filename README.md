# Utility Bills Processing Portal

A role- and module-restricted Utility Bills Processing Portal whose **User & Permissions Database** is stored in Google Sheets (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`, worksheets `Users` and `AccessLevelDefaults`), with PBKDF2-SHA256 password hashing, strict password complexity enforcement, mandatory first-login password rotation, self-service password updates, and an Admin Dashboard. Future operational billing modules will connect to separate dedicated Google Spreadsheet(s).

## Quick Start (Local)

```bash
npm install
npm run dev
```

## Database Scripts

Authenticated Administrators can view, copy, or download all User DB scripts inside **Admin Dashboard → Database & Scripts**, or directly from the repository:

- **`scripts/google-apps-script/Code.gs`**: Unified 3-spreadsheet Google Apps Script Web App bridge (`v2.5.0`, see `scripts/google-apps-script/README.md`).
- **`scripts/sheets-db.mjs`**: Node.js CLI to inspect, initialize, read, and write `Users` and `AccessLevelDefaults` via Google Sheets API v4.
- **`scripts/hash-password.mjs`**: Generate or verify PBKDF2-SHA256 password hashes matching the browser app.

## GitHub Pages Hosting & Environment Variables

1. Push the repository to GitHub on branch `main`.
2. In GitHub: **Settings → Pages → Build and deployment → Source → GitHub Actions**.
3. In **Settings → Secrets and variables → Actions → Variables**, add:
   - `VITE_APPS_SCRIPT_URL` = your deployed `Code.gs` Web App `/exec` URL
   - *(Optional overrides)* `VITE_SPREADSHEET_ID` (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) and `VITE_USERS_SHEET_NAME` (`Users`)
4. Every push to `main` (or manual run from the **Actions** tab) triggers `.github/workflows/deploy-pages.yml` to build and publish `dist/` with `public/.nojekyll` and `public/404.html`.

## Sync & Changelog

- **`PATCH_NOTES.md`**: Versioned release history (`v1.8.0`) and 5-item Planned Roadmap.
- **`ANTIGRAVITY_SYNC.md`** & **`antigravity-sync.json`**: Live architectural handoff manifests for syncing updates between AI Studio, GitHub, and Antigravity.
