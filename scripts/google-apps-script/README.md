# Unified Google Apps Script Database Bridge (`Code.gs` v2.1.0)

This single Apps Script Web App (`Code.gs`) lets static deployments (such as **GitHub Pages**) securely read and write TWO strictly isolated Google Spreadsheets under **one** `/exec` URL (`VITE_APPS_SCRIPT_URL`):

1. **User & Permissions DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`):** `Users`, `AccessLevelDefaults`
2. **Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` — `Utility Bill V2027`):** `For_Process`, `SOA`, `RFP_Request`, `Migrated_Bills_2025`, `LUT_Accnts`, `LUT_Sites`, `LUT_Dropdown`

## First-Time Deployment

1. Open the User DB spreadsheet:
   `https://docs.google.com/spreadsheets/d/1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`
2. Go to **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with `/scripts/google-apps-script/Code.gs` and click **Save**.
4. Select `initializePortalSheets` in the toolbar and click **Run** once (and optionally run `testInspectOperationalSheet` to authorize access to `Utility Bill V2027`).
5. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`) and store it in `VITE_APPS_SCRIPT_URL`.

## Updating an Existing Deployment (Keeps the Exact Same `/exec` URL)

1. Paste the updated `Code.gs` (`v2.1.0` — adds RichText/Smart-Chip Drive link extraction and resilient `opsReadMultiple`) into Apps Script and click **Save**.
2. Click **Deploy → Manage deployments → Edit (pencil icon)**.
3. Under **Version**, choose **New version** and click **Deploy**.
4. Your existing `VITE_APPS_SCRIPT_URL` remains unchanged — refresh the portal to use the updated bridge immediately.
