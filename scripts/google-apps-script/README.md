# Unified Google Apps Script Database Bridge (`Code.gs` v2.3.0)

This single Apps Script Web App (`Code.gs`) lets static deployments (such as **GitHub Pages**) securely read and write TWO strictly isolated Google Spreadsheets under **one** `/exec` URL (`VITE_APPS_SCRIPT_URL`):

1. **User & Permissions DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`):** `Users`, `AccessLevelDefaults`
2. **Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` — `Utility Bill V2027`):** `For_Process`, `SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`, `Migrated_Bills_2025`, `LUT_Accnts`, `LUT_Sites`, `LUT_Dropdown`, `IR_SiteSub`

## First-Time Deployment

1. Open either the User DB spreadsheet (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) or `Utility Bill V2027` (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`) — `openSpreadsheetFast_()` automatically reuses `getActiveSpreadsheet()` for whichever file hosts the script and uses `openById()` for the other.
2. Go to **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with `/scripts/google-apps-script/Code.gs` and click **Save**.
4. Select `initializePortalSheets` in the toolbar and click **Run** once (and optionally run `testBenchmarkSoaSync` to verify fast operational sync speed).
5. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`) and store it in `VITE_APPS_SCRIPT_URL`.

## Updating an Existing Deployment (Keeps the Exact Same `/exec` URL)

1. Paste the updated `Code.gs` (`v2.3.0` — native `TextFinder` fast last-row trimming for 50,500-row `For_Process` and 1,000-row `RFP_Request`, 120-second `ScriptCache` on `IR_SiteSub` and lookup/archive tabs, whole-file `opsInspect`, auto-header initialization, single-RPC formula-preserving `opsUpdateRow`, plain-URL fast path, and `openSpreadsheetFast_()`) into Apps Script and click **Save**.
2. Click **Deploy → Manage deployments → Edit (pencil icon)**.
3. Under **Version**, choose **New version** and click **Deploy**.
4. Your existing `VITE_APPS_SCRIPT_URL` remains unchanged — refresh the portal to use the updated bridge immediately.
