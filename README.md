# Utility Bills Processing Portal

A role- and module-restricted Utility Bills Processing Portal whose **User & Permissions Database** is stored in Google Sheets (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`, worksheets `Users` and `AccessLevelDefaults`), with PBKDF2-SHA256 password hashing, mandatory first-login password rotation, self-service password updates, and an Admin Dashboard. Future operational billing modules will connect to separate dedicated Google Spreadsheet(s).

## Quick Start (Local)

```bash
npm install
npm run dev
```

## Viewing & Copying Database Scripts

During initial setup, click **Bypass to Admin Scripts** on the login page to open **Admin Dashboard → Database & Scripts**, where you can view, copy, or download:

- **`scripts/google-apps-script/Code.gs`**: Google Apps Script Web App bridge for the User DB spreadsheet (see `scripts/google-apps-script/README.md`).
- **`scripts/sheets-db.mjs`**: Node.js CLI to inspect, initialize, read, and write `Users` and `AccessLevelDefaults` via Google Sheets API v4.
- **`scripts/hash-password.mjs`**: Generate or verify PBKDF2-SHA256 password hashes matching the browser app.

> Remove the temporary setup bypass login before launching to production end users.

## GitHub Pages Hosting & Environment Variables

1. Push the repository to GitHub on branch `main`.
2. In GitHub: **Settings → Pages → Build and deployment → Source → GitHub Actions**.
3. In **Settings → Secrets and variables → Actions → Variables**, configure:
   - `VITE_SPREADSHEET_ID` = `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` (User DB)
   - `VITE_USERS_SHEET_NAME` = `Users`
   - `VITE_APPS_SCRIPT_URL` = your deployed `Code.gs` Web App `/exec` URL
4. Every push to `main` triggers `.github/workflows/deploy-pages.yml` to build and publish `dist/` with `public/.nojekyll` and `public/404.html`.

## Sync & Changelog

- **`PATCH_NOTES.md`**: Versioned release history (`v0.1.1`).
- **`ANTIGRAVITY_SYNC.md`** & **`antigravity-sync.json`**: Live architectural handoff manifests for syncing updates between AI Studio, GitHub, and Antigravity.
