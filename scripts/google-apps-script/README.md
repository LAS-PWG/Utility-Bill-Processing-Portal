# Google Apps Script Database Bridge

This Apps Script Web App (`Code.gs`) lets static deployments (such as **GitHub Pages**) read and write the `Users` and `AccessLevelDefaults` sheets inside spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` without requiring every end user to hold direct Google Sheet editor permissions.

## Deployment Steps

1. Open the database spreadsheet:
   `https://docs.google.com/spreadsheets/d/1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`
2. Go to **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with `/scripts/google-apps-script/Code.gs` and save.
4. Select `initializePortalSheets` in the top toolbar and click **Run** once to create missing `Users` and `AccessLevelDefaults` tabs and header rows.
5. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`).
7. Set `VITE_APPS_SCRIPT_URL` in your GitHub repository **Settings → Secrets and variables → Actions → Variables**, or paste the URL into the **Apps Script URL** connection tab on the portal login screen.
