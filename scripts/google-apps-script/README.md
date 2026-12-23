# Unified Google Apps Script Database Bridge (`Code.gs` v2.17.3)

This single Apps Script Web App (`Code.gs`) lets static deployments (such as **GitHub Pages**) securely read and write **5 strictly isolated writable Google Spreadsheets** plus **2 strictly read-only external workbooks** under **one** `/exec` URL (`VITE_APPS_SCRIPT_URL`):

1. **User & Permissions DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` — Read/Write):** `Users`, `AccessLevelDefaults`, `Online_Desk_Access`
2. **Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` — `Utility Bill V2027`, Read/Write · Lean Live):** `For_Process` (Read-Only `=QUERY`), `SOA`, `Online_Payment` (18-col lean), `RFP_Request` (18-col zero-formula), `CV_OR`, `Online_Replenishment`, `GL_Tracker`, `Online_Borrowed`, `Approval_Requests`, `Special_Rules`, `PRF_Outbound_Feed`, `Migrated_Bills_2026`, `LUT_*`, `IR_SiteSub`
3. **Dedicated Audit & Change Log DB (`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` — Read/Write):** `Audit_Change_Log` (7–14 day rolling retention with daily batched pruning & safe conflict-checked revert)
4. **Dedicated Historical Archive DB (`1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc` — Read/Write On-Demand):** `_Archive_Manifest`, `Archive_2022`..`Archive_2026`
5. **External Outbound Status DB (`1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA` — Read/Write, Phase 2B):** `Request_Status_Feed` (14-col ultra-lean live request status feed for Submission System)
6. **Legacy 2026 Source Workbook (`1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc` — STRICTLY READ-ONLY):** Historical ETL & account seeding source
7. **External PRF Schedule (`1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI` — STRICTLY READ-ONLY):** Parallel transition read-only inbound sync

## First-Time Deployment

1. Confirm your Google account has **Editor** access to all 5 writable spreadsheets above and at least **Viewer** access to the 2 read-only spreadsheets.
2. Open **Extensions → Apps Script** in `Utility Bill V2027` (or the User DB spreadsheet).
3. Replace the contents of `Code.gs` with `/scripts/google-apps-script/Code.gs` and click **Save**.
4. Run `initializePortalSheets` once, and run `setupDailyChangeLogPruneTrigger` once to initialize `Audit_Change_Log` and activate the daily 2:00 AM 14-day retention pruner.
5. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`) and store it in `VITE_APPS_SCRIPT_URL`.

## Updating an Existing Deployment (Keeps the Exact Same `/exec` URL)

1. Paste the updated `Code.gs` (`v2.17.3` — includes Parallel-User Concurrency Layer 1 `ScriptLock` uniqueness guards scoped to `(Developer + RFP No)`, Layer 2 `CacheService` soft-locks, `ScriptCache` `dataVersions` stamps for zero-sheet-read queue auto-refresh, and dead legacy migration endpoint cleanup) into Apps Script and click **Save**.
2. Click **Deploy → Manage deployments → Edit (pencil icon)** → choose **New version** → click **Deploy**.
3. Your existing `VITE_APPS_SCRIPT_URL` remains unchanged — refresh the portal to pick up the updated bridge.
