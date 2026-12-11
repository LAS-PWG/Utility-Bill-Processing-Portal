# Unified Google Apps Script Database Bridge (`Code.gs` v2.4.1)

This single Apps Script Web App (`Code.gs`) lets static deployments (such as **GitHub Pages**) securely read and write THREE strictly isolated Google Spreadsheets under **one** `/exec` URL (`VITE_APPS_SCRIPT_URL`):

1. **User & Permissions DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`):** `Users`, `AccessLevelDefaults`
2. **Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` — `Utility Bill V2027`):** `For_Process`, `SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`, `Migrated_Bills_2025`, `LUT_Accnts`, `LUT_Sites`, `LUT_Dropdown`, `IR_SiteSub`
3. **Dedicated Audit & Change Log DB (`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`):** `Audit_Change_Log` (7–14 day rolling retention with daily batched pruning & safe conflict-checked revert)

## First-Time Deployment

1. Open either the User DB spreadsheet (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) or `Utility Bill V2027` (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`), and confirm your Google account has **Editor** access to all three spreadsheets (including `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`).
2. Go to **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with `/scripts/google-apps-script/Code.gs` and click **Save**.
4. Run `initializePortalSheets` once, and run `setupDailyChangeLogPruneTrigger` once to initialize `Audit_Change_Log` and activate the daily 2:00 AM 14-day retention pruner.
5. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`) and store it in `VITE_APPS_SCRIPT_URL`.

## Updating an Existing Deployment (Keeps the Exact Same `/exec` URL)

1. Paste the updated `Code.gs` (`v2.4.1` — 3-spreadsheet isolation, safe additive header updating via `syncMissingHeaders_`/`opsSyncHeaders`/`syncAllPortalHeaders`, server-side read-only guard on `For_Process` & lookup tabs, 10x faster clustered `opsBatchUpdateRows`, chunked 120s lookup `ScriptCache`, execution-scoped `Spreadsheet` memoization, exact `TextFinder` revert lookup, 1–14d audit read window fix, blank-cell rollback fix, frozen-row-safe deletion, and formula-grid-safe `RFP_Request` inserts) into Apps Script and click **Save**.
2. Confirm your deployer Google account has **Editor** access to the dedicated Change Log spreadsheet (`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`).
3. Select `setupDailyChangeLogPruneTrigger` in the editor toolbar and click **Run** once to verify/sync portal headers, initialize `Audit_Change_Log`, and schedule automatic daily 2:00 AM pruning.
4. Click **Deploy → Manage deployments → Edit (pencil icon)** → choose **New version** → click **Deploy**.
5. Your existing `VITE_APPS_SCRIPT_URL` remains unchanged — refresh the portal to use `v2.4.1` immediately.
