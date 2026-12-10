/**
 * Utility Bills Processing Portal — Unified Google Apps Script Bridge (v2.3.0)
 *
 * Single Web App deployment serving TWO strictly isolated Google Spreadsheets:
 *   1. User & Permissions DB:   1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY
 *        Tabs: Users, AccessLevelDefaults
 *        Actions: syncAll, inspect, initialize, readUsers, createUser, updateUser,
 *                 deleteUser, readAccessDefaults, writeAccessDefaults
 *
 *   2. Operational Billing DB:  1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc
 *        Focus Tabs: For_Process, SOA, Online_Payment, RFP_Request, Migrated_Bills_2025, IR_SiteSub, LUT_*
 *        Actions: opsInspect (whole workbook), opsReadSheet, opsReadMultiple, opsAppendRow,
 *                 opsBatchAppendRows, opsUpdateRow, opsDeleteRow
 *
 * Performance & Safety (v2.3.0):
 *   - Lock-free reads (LockService acquired ONLY for mutating write/delete actions)
 *   - Fast TextFinder last-row trimming: skips 50,000+ blank trailing formula rows on For_Process & RFP_Request (~20x faster reads)
 *   - Whole-workbook `opsInspect` analyzes every tab in the spreadsheet in a single call
 *   - Single-RPC row updates in `opsUpdateRow` (1 `setValues` instead of 17 sequential `setValue` calls)
 *   - Short-TTL ScriptCache (120s) for lookup/reference tabs (`LUT_*`, `Migrated_Bills_2025`, `IR_SiteSub`), bypassed on manual Sync
 *   - Plain-URL fast path skips redundant `getFormulas`/`getRichTextValues` RPCs when URLs are plain text
 *   - Container-bound fast path (`getActiveSpreadsheet()` when bound to the target file, `openById` otherwise)
 *   - Auto-initializes Row 1 headers on empty tabs (and optional `createIfMissing`) during append/batch append
 *   - Strict spreadsheet ID isolation per action group & formula-injection sanitization
 *
 * Updating your existing deployment (keeps the EXACT SAME /exec URL — no secret changes needed):
 *   1. Open Extensions -> Apps Script in your spreadsheet.
 *   2. Replace Code.gs with this entire file and click Save.
 *   3. Click Deploy -> Manage deployments -> pencil icon (Edit) -> Version: New version -> Deploy.
 */

var USER_DB_SPREADSHEET_ID = '1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY';
var BILLING_DB_SPREADSHEET_ID = '1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc';

var DEFAULT_USERS_SHEET = 'Users';
var DEFAULTS_SHEET = 'AccessLevelDefaults';
var DEFAULT_BILLING_FOCUS_TABS = ['For_Process', 'SOA'];
var LOOKUP_CACHE_TTL_SECONDS = 120;
var CACHEABLE_LOOKUP_TABS = {
  lut_accnts: true,
  lut_sites: true,
  lut_dropdown: true,
  migrated_bills_2025: true,
  ir_sitesub: true
};

var USERS_HEADERS = [
  'user_id',
  'username',
  'full_name',
  'email',
  'access_level',
  'default_password_hash',
  'current_password_hash',
  'added_modules',
  'removed_modules',
  'status',
  'created_at',
  'updated_at',
  'last_login'
];

var DEFAULTS_HEADERS = [
  'access_level',
  'default_modules',
  'updated_at',
  'updated_by'
];

var INITIAL_DEFAULTS = [
  ['administrator', 'bills_intake,meter_validation,tariff_computation,invoice_approval,payment_batching,account_ledger,audit_reports,admin_users'],
  ['sub_administrator', 'bills_intake,meter_validation,tariff_computation,invoice_approval,account_ledger,audit_reports,admin_users'],
  ['supervisor', 'bills_intake,meter_validation,tariff_computation,invoice_approval,payment_batching,account_ledger,audit_reports'],
  ['processor', 'bills_intake,meter_validation,tariff_computation,account_ledger'],
  ['viewer', 'account_ledger,audit_reports']
];

var READ_ONLY_ACTIONS = {
  syncAll: true,
  inspect: true,
  readUsers: true,
  readAccessDefaults: true,
  opsInspect: true,
  opsReadSheet: true,
  opsReadMultiple: true
};

var BILLING_ACTIONS = {
  opsInspect: true,
  opsReadSheet: true,
  opsReadMultiple: true,
  opsAppendRow: true,
  opsBatchAppendRows: true,
  opsUpdateRow: true,
  opsDeleteRow: true
};

/**
 * Manual utility callable from the Apps Script editor to verify/initialize User DB tabs.
 */
function initializePortalSheets() {
  var ss = SpreadsheetApp.openById(USER_DB_SPREADSHEET_ID);
  initializeSheetsInternal_(ss, DEFAULT_USERS_SHEET, 'apps_script_setup');
}

/**
 * Manual utility callable from the Apps Script editor to inspect the ENTIRE operational workbook.
 * Prints the full JSON schema profile (all tabs) to Execution Log.
 */
function testInspectOperationalSheet() {
  var ss = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var report = inspectOperational_(ss, null);
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/**
 * Quick benchmark helper callable from the Apps Script editor to verify SOA sync speed.
 */
function testBenchmarkSoaSync() {
  var started = Date.now();
  var ss = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var tabs = ['For_Process', 'SOA', 'Online_Payment', 'RFP_Request', 'Migrated_Bills_2025', 'LUT_Accnts', 'LUT_Sites', 'LUT_Dropdown'];
  var out = {};
  for (var i = 0; i < tabs.length; i++) {
    var name = tabs[i];
    var needLinks = name === 'For_Process' || name === 'SOA';
    var res = readOperationalSheet_(ss, name, 0, 0, 0, needLinks);
    out[name] = res.totalRows + ' rows';
  }
  Logger.log('Completed in ' + (Date.now() - started) + ' ms: ' + JSON.stringify(out));
}

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'status';
    if (action === 'opsInspect') {
      var tabsParam = (e && e.parameter && e.parameter.tabs) ? String(e.parameter.tabs) : '';
      var requestedTabs = tabsParam
        ? tabsParam.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
        : null;
      var billingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectOperational_(billingSs, requestedTabs) });
    }

    return jsonResponse_({
      ok: true,
      data: {
        service: 'Utility Bills Processing Portal Unified Sheets Bridge',
        version: '2.3.0',
        userDbSpreadsheetId: USER_DB_SPREADSHEET_ID,
        billingDbSpreadsheetId: BILLING_DB_SPREADSHEET_ID,
        usersSheetName: DEFAULT_USERS_SHEET,
        billingFocusTabs: DEFAULT_BILLING_FOCUS_TABS,
        supportsSyncAll: true,
        supportsOperationalBilling: true,
        supportsRichTextLinks: true,
        supportsAutoHeaders: true,
        supportsWholeFileInspect: true,
        supportsFastLastRowTrim: true
      }
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

function doPost(e) {
  var lock = null;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = String(body.action || '');

    // Acquire ScriptLock ONLY for mutating operations so reads stay fast and never queue.
    if (!READ_ONLY_ACTIONS[action]) {
      lock = LockService.getScriptLock();
      lock.waitLock(15000);
    }

    // Route Operational Billing DB actions (strictly pinned to BILLING_DB_SPREADSHEET_ID)
    if (BILLING_ACTIONS[action]) {
      var billingId = String(body.spreadsheetId || BILLING_DB_SPREADSHEET_ID);
      if (billingId !== BILLING_DB_SPREADSHEET_ID) {
        throw new Error('Operational billing actions are restricted to spreadsheet ' + BILLING_DB_SPREADSHEET_ID + '.');
      }
      var billingSs = openSpreadsheetFast_(billingId);
      return handleBillingAction_(billingSs, action, body);
    }

    // Route User & Permissions DB actions (strictly pinned to USER_DB_SPREADSHEET_ID)
    var userDbId = String(body.spreadsheetId || USER_DB_SPREADSHEET_ID);
    var usersSheetName = String(body.usersSheetName || DEFAULT_USERS_SHEET);

    if (userDbId !== USER_DB_SPREADSHEET_ID) {
      throw new Error('User directory actions are restricted to spreadsheet ' + USER_DB_SPREADSHEET_ID + '.');
    }

    var userSs = openSpreadsheetFast_(userDbId);
    return handleUserDbAction_(userSs, usersSheetName, action, body);
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (_) {}
    }
  }
}

/* =========================== USER DB HANDLERS =========================== */

function handleUserDbAction_(ss, usersSheetName, action, body) {
  switch (action) {
    case 'syncAll':
      return jsonResponse_({ ok: true, data: syncAll_(ss, usersSheetName) });

    case 'inspect':
      return jsonResponse_({ ok: true, data: inspectDatabase_(ss, usersSheetName) });

    case 'initialize':
      initializeSheetsInternal_(ss, usersSheetName, String(body.updatedBy || 'system'));
      return jsonResponse_({ ok: true, data: syncAll_(ss, usersSheetName) });

    case 'readUsers':
      return jsonResponse_({ ok: true, data: readUsers_(ss, usersSheetName) });

    case 'createUser': {
      var createdRowIndex = createUser_(ss, usersSheetName, body.row);
      return jsonResponse_({ ok: true, data: { created: true, rowIndex: createdRowIndex } });
    }

    case 'updateUser': {
      var updatedRowIndex = updateUser_(ss, usersSheetName, Number(body.rowIndex), String(body.userId || ''), body.row);
      return jsonResponse_({ ok: true, data: { updated: true, rowIndex: updatedRowIndex } });
    }

    case 'deleteUser': {
      var deletedRowIndex = deleteUser_(ss, usersSheetName, Number(body.rowIndex), String(body.userId || ''));
      return jsonResponse_({ ok: true, data: { deleted: true, rowIndex: deletedRowIndex } });
    }

    case 'readAccessDefaults':
      return jsonResponse_({ ok: true, data: readAccessDefaults_(ss) });

    case 'writeAccessDefaults':
      writeAccessDefaults_(ss, body.rows);
      return jsonResponse_({ ok: true, data: { updated: true } });

    default:
      throw new Error('Unsupported action: ' + action);
  }
}

function syncAll_(ss, usersSheetName) {
  var inspection = inspectDatabase_(ss, usersSheetName);
  var users = inspection.hasUsersSheet ? readUsers_(ss, usersSheetName) : [];
  var defaults = inspection.hasDefaultsSheet ? readAccessDefaults_(ss) : [];
  return {
    inspection: inspection,
    users: users,
    defaults: defaults
  };
}

function inspectDatabase_(ss, usersSheetName) {
  var sheetTitles = ss.getSheets().map(function (s) { return s.getName(); });
  return {
    spreadsheetId: ss.getId(),
    spreadsheetTitle: ss.getName(),
    sheetTitles: sheetTitles,
    hasUsersSheet: sheetTitles.indexOf(usersSheetName) !== -1,
    hasDefaultsSheet: sheetTitles.indexOf(DEFAULTS_SHEET) !== -1
  };
}

function initializeSheetsInternal_(ss, usersSheetName, updatedBy) {
  var usersSheet = ss.getSheetByName(usersSheetName);
  if (!usersSheet) {
    usersSheet = ss.insertSheet(usersSheetName);
    usersSheet.setFrozenRows(1);
  }
  if (usersSheet.getLastRow() === 0) {
    usersSheet.getRange(1, 1, 1, USERS_HEADERS.length).setValues([USERS_HEADERS]);
  }

  var defaultsSheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!defaultsSheet) {
    defaultsSheet = ss.insertSheet(DEFAULTS_SHEET);
    defaultsSheet.setFrozenRows(1);
  }
  if (defaultsSheet.getLastRow() < 2) {
    var now = new Date().toISOString();
    var rows = [DEFAULTS_HEADERS].concat(
      INITIAL_DEFAULTS.map(function (entry) {
        return [entry[0], entry[1], now, updatedBy];
      })
    );
    defaultsSheet.getRange(1, 1, rows.length, DEFAULTS_HEADERS.length).setValues(rows);
  }
}

function readUsers_(ss, usersSheetName) {
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, USERS_HEADERS.length).getValues();
  return values.map(function (row) {
    return row.map(function (cell) {
      return cell === null || cell === undefined ? '' : String(cell);
    });
  });
}

function createUser_(ss, usersSheetName, row) {
  if (!Array.isArray(row) || row.length !== USERS_HEADERS.length) {
    throw new Error('User row must contain exactly ' + USERS_HEADERS.length + ' columns.');
  }
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) {
    initializeSheetsInternal_(ss, usersSheetName, 'apps_script_auto');
    sheet = ss.getSheetByName(usersSheetName);
  }
  var nextRow = Math.max(sheet.getLastRow() + 1, 2);
  sheet.getRange(nextRow, 1, 1, USERS_HEADERS.length).setValues([row.map(sanitizeUserCell_)]);
  return nextRow;
}

function updateUser_(ss, usersSheetName, rowIndex, userId, row) {
  if (!Array.isArray(row) || row.length !== USERS_HEADERS.length) {
    throw new Error('Invalid user row payload.');
  }
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) throw new Error('Users sheet does not exist.');

  var resolvedRow = resolveRowIndex_(sheet, rowIndex, userId);
  sheet.getRange(resolvedRow, 1, 1, USERS_HEADERS.length).setValues([row.map(sanitizeUserCell_)]);
  return resolvedRow;
}

function deleteUser_(ss, usersSheetName, rowIndex, userId) {
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) throw new Error('Users sheet does not exist.');
  var resolvedRow = resolveRowIndex_(sheet, rowIndex, userId);
  sheet.deleteRow(resolvedRow);
  return resolvedRow;
}

function resolveRowIndex_(sheet, rowIndex, userId) {
  var lastRow = sheet.getLastRow();
  if (rowIndex >= 2 && rowIndex <= lastRow) {
    var existingId = String(sheet.getRange(rowIndex, 1).getValue() || '');
    if (!userId || existingId === userId) {
      return rowIndex;
    }
  }
  if (userId && lastRow >= 2) {
    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === userId) {
        return i + 2;
      }
    }
  }
  throw new Error('Target user row could not be located in sheet.');
}

function readAccessDefaults_(ss) {
  var sheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, DEFAULTS_HEADERS.length).getValues();
  return values.map(function (row) {
    return row.map(function (cell) {
      return cell === null || cell === undefined ? '' : String(cell);
    });
  });
}

function writeAccessDefaults_(ss, rows) {
  if (!Array.isArray(rows) || rows.length < 2) {
    throw new Error('Access level defaults payload is invalid.');
  }
  var sheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(DEFAULTS_SHEET);
    sheet.setFrozenRows(1);
  }
  var sanitized = rows.map(function (r) {
    return r.map(sanitizeUserCell_);
  });
  sheet.getRange(1, 1, sanitized.length, DEFAULTS_HEADERS.length).setValues(sanitized);
  var lastRow = sheet.getLastRow();
  if (lastRow > sanitized.length) {
    sheet.getRange(sanitized.length + 1, 1, lastRow - sanitized.length, DEFAULTS_HEADERS.length).clearContent();
  }
}

/* ====================== OPERATIONAL BILLING DB HANDLERS ====================== */

function handleBillingAction_(ss, action, body) {
  switch (action) {
    case 'opsInspect': {
      var tabs = !body.inspectAll && Array.isArray(body.tabs) && body.tabs.length > 0
        ? body.tabs
        : null;
      return jsonResponse_({ ok: true, data: inspectOperational_(ss, tabs) });
    }

    case 'opsReadSheet': {
      var sheetName = String(body.sheetName || DEFAULT_BILLING_FOCUS_TABS[0]);
      var headerRowOverride = body.headerRowIndex ? Number(body.headerRowIndex) : 0;
      var offset = Math.max(0, Number(body.offset || 0));
      var limit = Math.max(0, Number(body.limit || 0));
      var includeLinks = body.includeLinks !== false;
      return jsonResponse_({
        ok: true,
        data: readOperationalSheet_(ss, sheetName, headerRowOverride, offset, limit, includeLinks)
      });
    }

    case 'opsReadMultiple': {
      var reqSheets = Array.isArray(body.sheetNames) && body.sheetNames.length > 0
        ? body.sheetNames
        : DEFAULT_BILLING_FOCUS_TABS;
      var multiLimit = Math.max(0, Number(body.limit || 0));
      var bypassCache = Boolean(body.bypassCache);
      var linkSheetsList = Array.isArray(body.linkSheets)
        ? body.linkSheets
        : DEFAULT_BILLING_FOCUS_TABS;
      var linkSheetMap = {};
      for (var l = 0; l < linkSheetsList.length; l++) {
        linkSheetMap[String(linkSheetsList[l] || '').trim().toLowerCase()] = true;
      }

      var results = {};
      for (var i = 0; i < reqSheets.length; i++) {
        var name = String(reqSheets[i]);
        var normName = name.trim().toLowerCase();
        var shouldExtractLinks = Boolean(linkSheetMap[normName]);
        var canUseCache = !bypassCache && multiLimit === 0 && Boolean(CACHEABLE_LOOKUP_TABS[normName]);

        if (canUseCache) {
          var cached = getCachedTabPayload_(ss.getId(), normName);
          if (cached) {
            results[name] = cached;
            continue;
          }
        }

        try {
          var tabData = readOperationalSheet_(ss, name, 0, 0, multiLimit, shouldExtractLinks);
          results[name] = tabData;
          if (canUseCache) {
            putCachedTabPayload_(ss.getId(), normName, tabData);
          }
        } catch (tabErr) {
          results[name] = {
            sheetName: name,
            missing: true,
            headerRowIndex: 1,
            headers: [],
            totalRows: 0,
            rows: [],
            error: tabErr && tabErr.message ? tabErr.message : String(tabErr)
          };
        }
      }
      return jsonResponse_({ ok: true, data: results });
    }

    case 'opsAppendRow': {
      var appendSheetName = String(body.sheetName || '');
      var appended = appendOperationalRow_(
        ss,
        appendSheetName,
        body.values,
        body.record,
        Number(body.headerRowIndex || 0),
        body.headers,
        Boolean(body.createIfMissing)
      );
      invalidateCachedTabPayload_(ss.getId(), appendSheetName);
      return jsonResponse_({ ok: true, data: appended });
    }

    case 'opsBatchAppendRows': {
      var batchSheetName = String(body.sheetName || '');
      var batchResult = batchAppendOperationalRows_(
        ss,
        batchSheetName,
        body.rows,
        body.records,
        Number(body.headerRowIndex || 0),
        body.headers,
        Boolean(body.createIfMissing)
      );
      invalidateCachedTabPayload_(ss.getId(), batchSheetName);
      return jsonResponse_({ ok: true, data: batchResult });
    }

    case 'opsUpdateRow': {
      var updateSheetName = String(body.sheetName || '');
      var targetRow = Number(body.rowIndex || 0);
      var updated = updateOperationalRow_(ss, updateSheetName, targetRow, body.values, body.record, Number(body.headerRowIndex || 0));
      invalidateCachedTabPayload_(ss.getId(), updateSheetName);
      return jsonResponse_({ ok: true, data: updated });
    }

    case 'opsDeleteRow': {
      var deleteSheetName = String(body.sheetName || '');
      var deleteRowIndex = Number(body.rowIndex || 0);
      var deleted = deleteOperationalRow_(ss, deleteSheetName, deleteRowIndex, Number(body.headerRowIndex || 0));
      invalidateCachedTabPayload_(ss.getId(), deleteSheetName);
      return jsonResponse_({ ok: true, data: deleted });
    }

    default:
      throw new Error('Unsupported operational action: ' + action);
  }
}

function inspectOperational_(ss, requestedTabs) {
  var sheets = ss.getSheets();
  var allTabs = sheets.map(function (s) {
    return {
      title: s.getName(),
      rowCount: s.getLastRow(),
      columnCount: s.getLastColumn()
    };
  });

  var targetTabNames = Array.isArray(requestedTabs) && requestedTabs.length > 0
    ? requestedTabs
    : allTabs.map(function (t) { return t.title; });

  var focusTabs = targetTabNames.map(function (reqName) {
    var sheet = findSheetCaseInsensitive_(ss, String(reqName));
    if (!sheet) {
      return {
        sheetName: String(reqName),
        found: false,
        gridRowCount: 0,
        gridColumnCount: 0,
        headerRowIndex: 0,
        sampledDataRows: 0,
        columns: []
      };
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow === 0 || lastCol === 0) {
      return {
        sheetName: sheet.getName(),
        found: true,
        gridRowCount: lastRow,
        gridColumnCount: lastCol,
        headerRowIndex: 1,
        sampledDataRows: 0,
        columns: []
      };
    }

    var sampleRowCount = Math.min(lastRow, 100);
    var sampleColCount = Math.min(lastCol, 60);
    var range = sheet.getRange(1, 1, sampleRowCount, sampleColCount);
    var displayRows = range.getDisplayValues();
    var formulaRows = sampleRowCount > 1 ? range.getFormulas() : [];

    var headerIdx = detectHeaderRowIndex_(displayRows);
    var headerRow = displayRows[headerIdx] || [];
    var dataDisplayRows = [];
    var dataFormulaRows = [];

    for (var r = headerIdx + 1; r < displayRows.length; r++) {
      var hasValue = displayRows[r].some(function (cell) {
        return String(cell || '').trim() !== '';
      });
      if (hasValue) {
        dataDisplayRows.push(displayRows[r]);
        dataFormulaRows.push(formulaRows[r] || []);
      }
    }

    var columns = [];
    for (var c = 0; c < sampleColCount; c++) {
      var headerText = String(headerRow[c] || '').trim();
      var colValues = [];
      var hasFormula = false;

      for (var d = 0; d < dataDisplayRows.length; d++) {
        var val = String(dataDisplayRows[d][c] || '').trim();
        if (val !== '') {
          colValues.push(val);
        }
        var f = String((dataFormulaRows[d] && dataFormulaRows[d][c]) || '').trim();
        if (f.indexOf('=') === 0) {
          hasFormula = true;
        }
      }

      if (!headerText && colValues.length === 0) continue;

      var uniqueMap = {};
      var uniqueList = [];
      for (var u = 0; u < colValues.length; u++) {
        if (!uniqueMap[colValues[u]]) {
          uniqueMap[colValues[u]] = true;
          uniqueList.push(colValues[u]);
          if (uniqueList.length > 13) break;
        }
      }

      var colProfile = {
        columnLetter: indexToColumnLetter_(c),
        header: headerText || '(Unnamed Column ' + indexToColumnLetter_(c) + ')',
        inferredType: inferColumnType_(colValues),
        nonEmptyCount: colValues.length,
        hasFormulas: hasFormula,
        samples: colValues.slice(0, 3)
      };

      if (uniqueList.length > 0 && uniqueList.length <= 12) {
        colProfile.distinctValues = uniqueList;
      }

      columns.push(colProfile);
    }

    return {
      sheetName: sheet.getName(),
      found: true,
      gridRowCount: lastRow,
      gridColumnCount: lastCol,
      headerRowIndex: headerIdx + 1,
      sampledDataRows: dataDisplayRows.length,
      columns: columns
    };
  });

  var freq = {};
  for (var t = 0; t < focusTabs.length; t++) {
    var seen = {};
    var cols = focusTabs[t].columns || [];
    for (var k = 0; k < cols.length; k++) {
      var norm = cols[k].header.trim().toLowerCase();
      if (!norm || norm.indexOf('(unnamed') === 0 || seen[norm]) continue;
      seen[norm] = true;
      if (!freq[norm]) {
        freq[norm] = { label: cols[k].header, count: 1 };
      } else {
        freq[norm].count += 1;
      }
    }
  }

  var sharedHeaders = [];
  Object.keys(freq).forEach(function (key) {
    if (freq[key].count >= 2) {
      sharedHeaders.push(freq[key].label);
    }
  });

  return {
    spreadsheetId: ss.getId(),
    spreadsheetTitle: ss.getName(),
    allTabs: allTabs,
    focusTabs: focusTabs,
    sharedHeaders: sharedHeaders,
    analyzedAt: new Date().toISOString()
  };
}

function readOperationalSheet_(ss, sheetName, headerRowOverride, offset, limit, extractLinks) {
  var sheet = findSheetCaseInsensitive_(ss, sheetName);
  if (!sheet) throw new Error('Sheet tab not found: ' + sheetName);

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow === 0 || lastCol === 0) {
    return {
      sheetName: sheet.getName(),
      headerRowIndex: 1,
      headers: [],
      totalRows: 0,
      rows: []
    };
  }

  // Fast trim for sheets with thousands of trailing blank formula rows (e.g., For_Process with 50,500 rows
  // or RFP_Request with 1,000 rows where only the top rows actually display values).
  var effectiveLastRow = findEffectiveLastDataRow_(sheet, lastRow, lastCol);

  // Single RPC call reads both headers and populated data rows cleanly
  var allValues = sheet.getRange(1, 1, effectiveLastRow, lastCol).getDisplayValues();
  var headerRowIndex = headerRowOverride >= 1
    ? headerRowOverride
    : detectHeaderRowIndex_(allValues) + 1;

  var rawHeaderRow = allValues[headerRowIndex - 1] || [];
  var headers = rawHeaderRow.map(function (h, idx) {
    var trimmed = String(h || '').trim();
    return trimmed || 'Column_' + indexToColumnLetter_(idx);
  });

  if (effectiveLastRow <= headerRowIndex) {
    return {
      sheetName: sheet.getName(),
      headerRowIndex: headerRowIndex,
      headers: headers,
      totalRows: 0,
      rows: []
    };
  }

  // Fast pure-JS pass to collect non-empty rows only
  var nonEmpty = [];
  var maxDataOffset = -1;
  for (var r = headerRowIndex; r < allValues.length; r++) {
    var rowVals = allValues[r];
    var hasAny = false;
    for (var c = 0; c < rowVals.length; c++) {
      if (String(rowVals[c] || '').trim() !== '') {
        hasAny = true;
        break;
      }
    }
    if (hasAny) {
      var dataOffset = r - headerRowIndex;
      maxDataOffset = dataOffset;
      nonEmpty.push({
        rowIndex: r + 1,
        dataOffset: dataOffset,
        values: rowVals.slice()
      });
    }
  }

  // Targeted hyperlink extraction: ONLY on link-named columns & ONLY up to the last non-empty row
  if (extractLinks && nonEmpty.length > 0 && maxDataOffset >= 0) {
    var linkColIndices = [];
    for (var h = 0; h < headers.length; h++) {
      if (/link|url|drive|scan|folder|file/i.test(headers[h])) {
        linkColIndices.push(h);
      }
    }

    var spanRows = maxDataOffset + 1;
    for (var lc = 0; lc < linkColIndices.length; lc++) {
      var colIdx = linkColIndices[lc];

      // Fast path: if every non-empty row already has a plain http(s) URL in display values,
      // skip extra getFormulas() & getRichTextValues() RPC calls completely.
      var needsDeepExtract = false;
      for (var chk = 0; chk < nonEmpty.length; chk++) {
        var existingDisp = String(nonEmpty[chk].values[colIdx] || '').trim();
        if (!/^https?:\/\//i.test(existingDisp)) {
          needsDeepExtract = true;
          break;
        }
      }

      if (!needsDeepExtract) {
        for (var pk = 0; pk < nonEmpty.length; pk++) {
          var plainUrl = String(nonEmpty[pk].values[colIdx] || '').trim();
          if (plainUrl) {
            if (!nonEmpty[pk].links) nonEmpty[pk].links = {};
            nonEmpty[pk].links[String(colIdx)] = plainUrl;
          }
        }
        continue;
      }

      var colRange = sheet.getRange(headerRowIndex + 1, colIdx + 1, spanRows, 1);
      var colFormulas = colRange.getFormulas();
      var colRichText = null;
      try {
        colRichText = colRange.getRichTextValues();
      } catch (_) {
        colRichText = null;
      }

      for (var k = 0; k < nonEmpty.length; k++) {
        var entry = nonEmpty[k];
        var dOff = entry.dataOffset;
        var disp = String(entry.values[colIdx] || '').trim();
        var formula = (colFormulas[dOff] && colFormulas[dOff][0]) || '';
        var rich = (colRichText && colRichText[dOff] && colRichText[dOff][0]) || null;
        var url = extractCellUrl_(disp, formula, rich);
        if (url) {
          if (!entry.links) entry.links = {};
          entry.links[String(colIdx)] = url;
          if (!disp) {
            entry.values[colIdx] = url;
          }
        }
      }
    }
  }

  // Strip internal dataOffset before serializing
  var cleaned = nonEmpty.map(function (item) {
    var obj = {
      rowIndex: item.rowIndex,
      values: item.values
    };
    if (item.links) {
      obj.links = item.links;
    }
    return obj;
  });

  var sliced = limit > 0 ? cleaned.slice(offset, offset + limit) : cleaned.slice(offset);
  return {
    sheetName: sheet.getName(),
    headerRowIndex: headerRowIndex,
    headers: headers,
    totalRows: cleaned.length,
    rows: sliced
  };
}

function extractCellUrl_(displayVal, formulaVal, richTextVal) {
  var disp = String(displayVal || '').trim();
  if (/^https?:\/\//i.test(disp)) {
    return disp;
  }

  var formula = String(formulaVal || '').trim();
  if (formula) {
    var hMatch = /HYPERLINK\s*\(\s*"(https?:\/\/[^"]+)"/i.exec(formula);
    if (hMatch && hMatch[1]) {
      return hMatch[1];
    }
  }

  if (richTextVal) {
    try {
      var directUrl = richTextVal.getLinkUrl();
      if (directUrl && /^https?:\/\//i.test(directUrl)) {
        return directUrl;
      }
      var runs = richTextVal.getRuns();
      if (runs && runs.length) {
        for (var r = 0; r < runs.length; r++) {
          var runUrl = runs[r].getLinkUrl();
          if (runUrl && /^https?:\/\//i.test(runUrl)) {
            return runUrl;
          }
        }
      }
    } catch (_) {
      // ignore RichText parse failures on non-text cells
    }
  }

  return '';
}

function ensureOperationalHeaders_(ss, sheetName, fallbackHeaders, sampleRecord, createIfMissing, headerRowOverride) {
  var sheet = findSheetCaseInsensitive_(ss, sheetName);
  if (!sheet) {
    if (createIfMissing && sheetName) {
      sheet = ss.insertSheet(sheetName);
    } else {
      throw new Error('Sheet tab not found: ' + sheetName);
    }
  }

  if (sheet.getLastRow() === 0) {
    var initHeaders = [];
    if (Array.isArray(fallbackHeaders) && fallbackHeaders.length > 0) {
      for (var i = 0; i < fallbackHeaders.length; i++) {
        var h = String(fallbackHeaders[i] || '').trim();
        if (h) initHeaders.push(h);
      }
    }
    if (initHeaders.length === 0 && sampleRecord && typeof sampleRecord === 'object' && !Array.isArray(sampleRecord)) {
      initHeaders = Object.keys(sampleRecord).filter(function (k) {
        return String(k || '').trim() !== '';
      });
    }
    if (initHeaders.length === 0) {
      throw new Error('Sheet "' + sheet.getName() + '" has no header row yet.');
    }

    var headerRange = sheet.getRange(1, 1, 1, initHeaders.length);
    headerRange.setValues([initHeaders]);
    headerRange.setFontWeight('bold');
    sheet.setFrozenRows(1);
    return {
      sheet: sheet,
      headerRowIndex: 1,
      headers: initHeaders,
      initializedHeaders: true
    };
  }

  var meta = resolveHeaders_(sheet, headerRowOverride);
  return {
    sheet: sheet,
    headerRowIndex: meta.headerRowIndex,
    headers: meta.headers,
    initializedHeaders: false
  };
}

function appendOperationalRow_(ss, sheetName, values, record, headerRowOverride, fallbackHeaders, createIfMissing) {
  var meta = ensureOperationalHeaders_(ss, sheetName, fallbackHeaders, record, createIfMissing, headerRowOverride);
  var sheet = meta.sheet;
  var rowArray = buildRowArray_(meta.headers, values, record);
  var nextRow = Math.max(sheet.getLastRow() + 1, meta.headerRowIndex + 1);

  sheet.getRange(nextRow, 1, 1, rowArray.length).setValues([rowArray.map(sanitizeTypedCell_)]);
  return {
    created: true,
    sheetName: sheet.getName(),
    rowIndex: nextRow,
    initializedHeaders: meta.initializedHeaders,
    headers: meta.headers
  };
}

function batchAppendOperationalRows_(ss, sheetName, rows, records, headerRowOverride, fallbackHeaders, createIfMissing) {
  var sampleRec = Array.isArray(records) && records.length > 0 ? records[0] : null;
  var meta = ensureOperationalHeaders_(ss, sheetName, fallbackHeaders, sampleRec, createIfMissing, headerRowOverride);
  var sheet = meta.sheet;
  var built = [];

  if (Array.isArray(rows) && rows.length > 0) {
    for (var i = 0; i < rows.length; i++) {
      built.push(buildRowArray_(meta.headers, rows[i], null).map(sanitizeTypedCell_));
    }
  } else if (Array.isArray(records) && records.length > 0) {
    for (var j = 0; j < records.length; j++) {
      built.push(buildRowArray_(meta.headers, null, records[j]).map(sanitizeTypedCell_));
    }
  } else {
    throw new Error('Provide a non-empty `rows` or `records` array.');
  }

  var startRow = Math.max(sheet.getLastRow() + 1, meta.headerRowIndex + 1);
  sheet.getRange(startRow, 1, built.length, meta.headers.length).setValues(built);

  return {
    createdCount: built.length,
    sheetName: sheet.getName(),
    startRowIndex: startRow,
    endRowIndex: startRow + built.length - 1,
    initializedHeaders: meta.initializedHeaders,
    headers: meta.headers
  };
}

function updateOperationalRow_(ss, sheetName, rowIndex, values, record, headerRowOverride) {
  var sheet = findSheetCaseInsensitive_(ss, sheetName);
  if (!sheet) throw new Error('Sheet tab not found: ' + sheetName);

  var meta = resolveHeaders_(sheet, headerRowOverride);
  if (!rowIndex || rowIndex <= meta.headerRowIndex) {
    throw new Error('Invalid rowIndex: must be greater than header row #' + meta.headerRowIndex + '.');
  }

  // Fast single-RPC partial record patch: reads formulas + values once, merges specified columns
  // (skipping formula-protected cells), and writes the row in ONE setValues() call (~5x faster).
  if (record && typeof record === 'object' && !Array.isArray(record)) {
    var colCount = meta.headers.length;
    var rowRange = sheet.getRange(rowIndex, 1, 1, colCount);
    var currentValues = rowRange.getValues()[0];
    var currentFormulas = rowRange.getFormulas()[0];
    var mergedRow = [];
    for (var c = 0; c < colCount; c++) {
      var existingFormula = String(currentFormulas[c] || '').trim();
      mergedRow.push(existingFormula.indexOf('=') === 0 ? existingFormula : currentValues[c]);
    }

    var updatedColumns = [];
    Object.keys(record).forEach(function (key) {
      var colIdx = findHeaderColumnIndex_(meta.headers, key);
      if (colIdx !== -1) {
        var existingFormula = String(currentFormulas[colIdx] || '').trim();
        if (existingFormula.indexOf('=') !== 0) {
          mergedRow[colIdx] = sanitizeTypedCell_(record[key]);
          updatedColumns.push(meta.headers[colIdx]);
        }
      }
    });
    if (updatedColumns.length === 0) {
      throw new Error('None of the provided record keys matched editable headers in ' + sheet.getName() + '.');
    }

    rowRange.setValues([mergedRow]);
    return {
      updated: true,
      sheetName: sheet.getName(),
      rowIndex: rowIndex,
      updatedColumns: updatedColumns
    };
  }

  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Provide either `record` or `values` for opsUpdateRow.');
  }

  var rowArray = buildRowArray_(meta.headers, values, null);
  sheet.getRange(rowIndex, 1, 1, rowArray.length).setValues([rowArray.map(sanitizeTypedCell_)]);
  return {
    updated: true,
    sheetName: sheet.getName(),
    rowIndex: rowIndex
  };
}

function deleteOperationalRow_(ss, sheetName, rowIndex, headerRowOverride) {
  var sheet = findSheetCaseInsensitive_(ss, sheetName);
  if (!sheet) throw new Error('Sheet tab not found: ' + sheetName);

  var meta = resolveHeaders_(sheet, headerRowOverride);
  if (!rowIndex || rowIndex <= meta.headerRowIndex || rowIndex > sheet.getLastRow()) {
    throw new Error('Invalid rowIndex for deletion: ' + rowIndex);
  }

  sheet.deleteRow(rowIndex);
  return {
    deleted: true,
    sheetName: sheet.getName(),
    rowIndex: rowIndex
  };
}

/* =========================== SHARED HELPERS =========================== */

function openSpreadsheetFast_(spreadsheetId) {
  try {
    var active = SpreadsheetApp.getActiveSpreadsheet();
    if (active && active.getId() === spreadsheetId) {
      return active;
    }
  } catch (_) {
    // Standalone web app execution has no active spreadsheet; fall through to openById.
  }
  return SpreadsheetApp.openById(spreadsheetId);
}

/**
 * Finds the true last row containing displayed non-whitespace text in primary columns (A:E)
 * using Sheets' native C++ TextFinder engine. Avoids pulling 50,000+ blank trailing formula rows
 * (such as For_Process's 50,500-row formula grid) over the wire.
 */
function findEffectiveLastDataRow_(sheet, lastRow, lastCol) {
  if (lastRow <= 300) return lastRow;
  try {
    var probeCols = Math.min(lastCol, 5);
    var lastMatch = sheet
      .getRange(1, 1, lastRow, probeCols)
      .createTextFinder('\\S')
      .useRegularExpression(true)
      .matchFormulaText(false)
      .findPrevious();
    if (!lastMatch) return 1;
    return Math.min(lastRow, Math.max(1, lastMatch.getRow() + 5));
  } catch (_) {
    return lastRow;
  }
}

function buildTabCacheKey_(spreadsheetId, normSheetName) {
  return 'ubpp_tab_v1_' + spreadsheetId + '_' + normSheetName;
}

function getCachedTabPayload_(spreadsheetId, normSheetName) {
  try {
    var raw = CacheService.getScriptCache().get(buildTabCacheKey_(spreadsheetId, normSheetName));
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function putCachedTabPayload_(spreadsheetId, normSheetName, payload) {
  try {
    var serialized = JSON.stringify(payload);
    // ScriptCache limit is 100KB per entry; skip oversized tabs cleanly.
    if (serialized.length < 92000) {
      CacheService.getScriptCache().put(
        buildTabCacheKey_(spreadsheetId, normSheetName),
        serialized,
        LOOKUP_CACHE_TTL_SECONDS
      );
    }
  } catch (_) {
    // Ignore cache write limits or transient errors
  }
}

function invalidateCachedTabPayload_(spreadsheetId, sheetName) {
  try {
    var norm = String(sheetName || '').trim().toLowerCase();
    if (!norm) return;
    CacheService.getScriptCache().remove(buildTabCacheKey_(spreadsheetId, norm));
  } catch (_) {
    // Ignore cache eviction errors
  }
}

function findSheetCaseInsensitive_(ss, name) {
  var exact = ss.getSheetByName(name);
  if (exact) return exact;
  var target = String(name || '').trim().toLowerCase();
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().trim().toLowerCase() === target) {
      return sheets[i];
    }
  }
  return null;
}

function resolveHeaders_(sheet, headerRowOverride) {
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  if (lastRow === 0) {
    throw new Error('Sheet "' + sheet.getName() + '" has no header row yet.');
  }
  var probeCount = Math.min(lastRow, 10);
  var probeValues = sheet.getRange(1, 1, probeCount, lastCol).getDisplayValues();
  var headerRowIndex = headerRowOverride >= 1
    ? headerRowOverride
    : detectHeaderRowIndex_(probeValues) + 1;

  var headers = sheet
    .getRange(headerRowIndex, 1, 1, lastCol)
    .getDisplayValues()[0]
    .map(function (h, idx) {
      var trimmed = String(h || '').trim();
      return trimmed || 'Column_' + indexToColumnLetter_(idx);
    });

  return { headerRowIndex: headerRowIndex, headers: headers };
}

function findHeaderColumnIndex_(headers, key) {
  var norm = String(key || '').trim().toLowerCase();
  for (var i = 0; i < headers.length; i++) {
    if (headers[i].trim().toLowerCase() === norm) {
      return i;
    }
  }
  return -1;
}

function buildRowArray_(headers, values, record) {
  var out = [];
  for (var i = 0; i < headers.length; i++) {
    out.push('');
  }
  if (Array.isArray(values)) {
    for (var j = 0; j < Math.min(values.length, out.length); j++) {
      out[j] = values[j];
    }
    return out;
  }
  if (record && typeof record === 'object') {
    Object.keys(record).forEach(function (key) {
      var idx = findHeaderColumnIndex_(headers, key);
      if (idx !== -1) {
        out[idx] = record[key];
      }
    });
    return out;
  }
  throw new Error('Provide either `values` (array) or `record` (object).');
}

function detectHeaderRowIndex_(rows) {
  var limit = Math.min(rows.length, 10);
  var bestIdx = 0;
  var bestScore = -1;
  for (var i = 0; i < limit; i++) {
    var row = rows[i] || [];
    var nonEmpty = [];
    var alphaCells = 0;
    for (var c = 0; c < row.length; c++) {
      var val = String(row[c] || '').trim();
      if (val !== '') {
        nonEmpty.push(val);
        if (/[A-Za-z]/.test(val)) alphaCells += 1;
      }
    }
    if (nonEmpty.length < 2) continue;
    var score = nonEmpty.length * 2 + alphaCells;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function indexToColumnLetter_(idx) {
  var n = idx + 1;
  var letters = '';
  while (n > 0) {
    var rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function inferColumnType_(values) {
  if (!values || values.length === 0) return 'empty';
  var numCount = 0;
  var dateCount = 0;
  var textCount = 0;

  for (var i = 0; i < values.length; i++) {
    var v = String(values[i] || '').trim();
    if (!v) continue;
    var cleanedNum = v.replace(/[₱$€,\s]/g, '').replace(/^\((.+)\)$/, '-$1');
    if (/^-?\d+(\.\d+)?%?$/.test(cleanedNum)) {
      numCount += 1;
    } else if (
      /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(v) ||
      /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(v) ||
      /^[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}$/.test(v)
    ) {
      dateCount += 1;
    } else {
      textCount += 1;
    }
  }

  var total = numCount + dateCount + textCount;
  if (total === 0) return 'empty';
  if (numCount / total >= 0.8) return 'number';
  if (dateCount / total >= 0.8) return 'date';
  if (textCount / total >= 0.8) return 'text';
  return 'mixed';
}

/**
 * Generates a salted SHA-256 hash compatible with the portal verifier (`sha256$<saltHex>$<hashHex>`).
 */
function hashPasswordSaltedSha256(plainPassword) {
  var salt = Utilities.getUuid().replace(/-/g, '');
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    salt + ':' + plainPassword,
    Utilities.Charset.UTF_8
  );
  var hex = bytes
    .map(function (b) {
      var v = b < 0 ? b + 256 : b;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
  return 'sha256$' + salt + '$' + hex;
}

function sanitizeUserCell_(value) {
  var s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function sanitizeTypedCell_(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  var s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
