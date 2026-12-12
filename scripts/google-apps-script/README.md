# Unified Google Apps Script Database Bridge (`Code.gs` v2.7.0)

This single Apps Script Web App (`Code.gs`) lets static deployments (such as **GitHub Pages**) securely read and write THREE strictly isolated Google Spreadsheets (plus read-only discovery of the Legacy 2026 source file) under **one** `/exec` URL (`VITE_APPS_SCRIPT_URL`):

1. **User & Permissions DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`):** `Users`, `AccessLevelDefaults`
2. **Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` — `Utility Bill V2027`):** `For_Process`, `SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`, `Migrated_Bills_2025`, `LUT_Accnts`, `LUT_AccntUsage`, `LUT_Sites`, `LUT_Dropdown`, `IR_SiteSub`
3. **Dedicated Audit & Change Log DB (`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`):** `Audit_Change_Log` (7–14 day rolling retention with daily batched pruning & safe conflict-checked revert)
4. **Legacy 2026 Source Workbook (STRICTLY READ-ONLY — `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc`):** `RFP_Request`, `CV_OR`, `Data base` (inspected & staged into `Migrated_Bills_2025` for historical reference only; `LUT_Accnts` is excluded)

## First-Time Deployment

1. Open either the User DB spreadsheet (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) or `Utility Bill V2027` (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`), and confirm your Google account has **Editor** access to all three active spreadsheets (including `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`) and at least **Viewer** access to the Legacy 2026 source file (`1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc`).
2. Go to **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with `/scripts/google-apps-script/Code.gs` and click **Save**.
4. Run `initializePortalSheets` once, and run `setupDailyChangeLogPruneTrigger` once to initialize `Audit_Change_Log` and activate the daily 2:00 AM 14-day retention pruner.
5. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`) and store it in `VITE_APPS_SCRIPT_URL`.

## Updating an Existing Deployment (Keeps the Exact Same `/exec` URL)

1. Paste the updated `Code.gs` (`v2.7.0` — adds Formula-Safe Operational Test Data Wipe `opsWipeOperationalTestData`, Isolated Transitory Cutover Sandbox `opsReadTransitorySandbox` / `opsStageTransitorySandbox` / `opsClearTransitorySandbox` writing to `_Transitory_SOA`, `_Transitory_Online_Payment`, `_Transitory_RFP_Request`, and Atomic Permanent Cutover Promotion `opsPromoteTransitoryToLive` tagging `Migrated_Bills_2025` as `Migrated_To_Live`; retains all `v2.6.3` legacy migration & `v2.5.0` optimizations) into Apps Script and click **Save**.
2. Confirm your deployer Google account has **Editor** access to `1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY` and at least **Viewer** access to `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc`.
3. Select `setupDailyChangeLogPruneTrigger` in the editor toolbar and click **Run** once (if not already scheduled).
4. Click **Deploy → Manage deployments → Edit (pencil icon)** → choose **New version** → click **Deploy**.
5. Your existing `VITE_APPS_SCRIPT_URL` remains unchanged — refresh the portal to use **Pre-Cutover Cleanup · Wipe Operational Test Data** (Admin Dashboard) and the temporary **Legacy Cutover** tab.
