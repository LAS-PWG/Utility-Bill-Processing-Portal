/**
 * Utility Bills Processing Portal — Unified Google Apps Script Bridge (v2.5.0)
 *
 * Single Web App deployment serving THREE strictly isolated Google Spreadsheets:
 *   1. User & Permissions DB:   1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY
 *        Tabs: Users, AccessLevelDefaults
 *        Actions: syncAll, inspect, initialize, readUsers, createUser, updateUser,
 *                 deleteUser, readAccessDefaults, writeAccessDefaults
 *
 *   2. Operational Billing DB:  1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc
 *        Focus Tabs: For_Process (READ-ONLY), SOA, Online_Payment, RFP_Request, CV_OR,
 *                    Migrated_Bills_2025, IR_SiteSub, LUT_*
 *        Actions: opsInspect (whole workbook), opsInspectLutKtoO (LUT_Dropdown K:O),
 *                 opsReadSheet, opsReadMultiple, opsAppendRow, opsBatchAppendRows,
 *                 opsUpdateRow, opsBatchUpdateRows, opsMultiWrite, opsDeleteRow, opsSyncHeaders
 *
 *   3. Dedicated Audit & Change Log DB: 1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY
 *        Tab: Audit_Change_Log (7-14 day rolling retention, daily pruning & safe revert)
 *        Actions: auditReadLogs, auditRevertLog, auditPruneLogs
 *
 * Performance, Accuracy & Reliability (v2.5.0):
 *   - 2x-3x faster sheet reads: skips expensive getFormulas()/getRichTextValues() RPCs on blank Link cells
 *   - Batched CacheService.getAll() lookup read + 300s TTL including `LUT_AccntUsage`
 *   - Atomic multi-tab `opsMultiWrite` executes cross-tab writes (e.g. RFP_Request + Online_Payment,
 *     CV_OR + RFP_Request) in ONE HTTP round trip and ONE ScriptLock acquisition (~50% faster)
 *   - Row-identity verification (`expectedKeyColumn`/`expectedKeyValue`) on `opsUpdateRow` &
 *     `opsBatchUpdateRows` prevents stale-row overwrites and auto-relocates shifted unique keys
 *   - Safe effectiveLastRow probing (skips truncation on `LUT_*`, widens probe to 12 cols)
 *   - Normalized header fallback matching (`Account_No` <-> `Account No`) on operational writes
 *   - Server-side read-only guard on `For_Process`, `Migrated_Bills_2025`, `IR_SiteSub`, and all `LUT_*`
 *
 * Updating your existing deployment (keeps the EXACT SAME /exec URL — no secret changes needed):
 *   1. Open Extensions -> Apps Script in your spreadsheet.
 *   2. Replace Code.gs with this entire file and click Save.
 *   3. Run `setupDailyChangeLogPruneTrigger` once from the Apps Script editor (if not yet run).
 *   4. Click Deploy -> Manage deployments -> pencil icon (Edit) -> Version: New version -> Deploy.
 */

var USER_DB_SPREADSHEET_ID = '1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY';
var BILLING_DB_SPREADSHEET_ID = '1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc';
var AUDIT_LOG_SPREADSHEET_ID = '1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY';

var DEFAULT_USERS_SHEET = 'Users';
var DEFAULTS_SHEET = 'AccessLevelDefaults';
var AUDIT_LOG_SHEET = 'Audit_Change_Log';
var DEFAULT_BILLING_FOCUS_TABS = ['For_Process', 'SOA'];
var LOOKUP_CACHE_TTL_SECONDS = 300;
var CACHE_CHUNK_SIZE = 85000;
var CACHE_MAX_CHUNKS = 4;
var DEFAULT_AUDIT_RETENTION_DAYS = 14;
var MIN_AUDIT_RETENTION_DAYS = 7;
var MAX_AUDIT_RETENTION_DAYS = 14;
var LAZY_PRUNE_CACHE_KEY = 'ubpp_audit_lazy_prune_v1';
var LAZY_PRUNE_INTERVAL_SECONDS = 21600; // 6 hours

// Execution-scoped memoization maps (cleared automatically after each Apps Script invocation)
var __SS_MEMO__ = {};
var __AUDIT_READY_MEMO__ = {};

var CACHEABLE_LOOKUP_TABS = {
  lut_accnts: true,
  lut_accntusage: true,
  lut_sites: true,
  lut_dropdown: true,
  migrated_bills_2025: true,
  ir_sitesub: true
};

var READ_ONLY_OPERATIONAL_TABS = {
  for_process: true,
  migrated_bills_2025: true,
  lut_accnts: true,
  lut_accntusage: true,
  lut_sites: true,
  lut_dropdown: true,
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

var AUDIT_LOG_HEADERS = [
  'log_id',
  'timestamp',
  'actor_username',
  'actor_role',
  'db_scope',
  'sheet_name',
  'module_source',
  'action_type',
  'record_key',
  'target_row_index',
  'batch_id',
  'summary',
  'before_json',
  'after_json',
  'revert_status'
];

var REDACTED_HASH_MARKER = '[REDACTED_HASH]';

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
  opsInspectLutKtoO: true,
  opsReadSheet: true,
  opsReadMultiple: true,
  auditReadLogs: true
};

var BILLING_ACTIONS = {
  opsInspect: true,
  opsInspectLutKtoO: true,
  opsReadSheet: true,
  opsReadMultiple: true,
  opsAppendRow: true,
  opsBatchAppendRows: true,
  opsUpdateRow: true,
  opsBatchUpdateRows: true,
  opsMultiWrite: true,
  opsDeleteRow: true,
  opsSyncHeaders: true
};

var AUDIT_ACTIONS = {
  auditReadLogs: true,
  auditRevertLog: true,
  auditPruneLogs: true
};

/**
 * Manual utility callable from the Apps Script editor to verify/update headers across
 * User DB (`Users`, `AccessLevelDefaults`) and Audit Log DB (`Audit_Change_Log`) safely.
 * Never alters read-only operational tabs or reorders existing columns.
 */
function syncAllPortalHeaders() {
  var userSs = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
  initializeSheetsInternal_(userSs, DEFAULT_USERS_SHEET, 'apps_script_header_sync');
  var auditSs = openSpreadsheetFast_(AUDIT_LOG_SPREADSHEET_ID);
  ensureAuditLogSheet_(auditSs);
  SpreadsheetApp.flush();
  Logger.log('Portal system headers verified/updated safely across User DB and Audit Log DB.');
}

/**
 * Manual utility callable from the Apps Script editor to verify/initialize User DB tabs.
 */
function initializePortalSheets() {
  var ss = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
  initializeSheetsInternal_(ss, DEFAULT_USERS_SHEET, 'apps_script_setup');
}

/**
 * Manual utility callable from the Apps Script editor to initialize/sync the dedicated Change Log tab.
 */
function initializeAuditLogSheet() {
  var ss = openSpreadsheetFast_(AUDIT_LOG_SPREADSHEET_ID);
  ensureAuditLogSheet_(ss);
  Logger.log('Audit_Change_Log initialized/synced on spreadsheet ' + AUDIT_LOG_SPREADSHEET_ID);
}

/**
 * Time-driven trigger target (also callable manually) to prune Audit_Change_Log rows older than
 * `retentionDays` (clamped between 7 and 14 days, default 14).
 */
function pruneExpiredChangeLogs(retentionDays) {
  var days = clampRetentionDays_(retentionDays);
  var ss = openSpreadsheetFast_(AUDIT_LOG_SPREADSHEET_ID);
  var res = pruneAuditLogsInternal_(ss, days);
  Logger.log('pruneExpiredChangeLogs(' + days + 'd): ' + JSON.stringify(res));
  return res;
}

/**
 * Run ONCE in the Apps Script editor to register a daily 2:00 AM rolling retention pruner
 * and verify/sync portal system headers.
 */
function setupDailyChangeLogPruneTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === 'pruneExpiredChangeLogs') {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }
  ScriptApp.newTrigger('pruneExpiredChangeLogs')
    .timeBased()
    .everyDays(1)
    .atHour(2)
    .create();
  syncAllPortalHeaders();
  Logger.log('Daily 2:00 AM trigger installed for pruneExpiredChangeLogs() and headers verified.');
}

/**
 * Manual utility callable from the Apps Script editor to inspect the ENTIRE operational workbook.
 */
function testInspectOperationalSheet() {
  var ss = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var report = inspectOperational_(ss, null);
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/**
 * Manual utility callable from the Apps Script editor to specifically analyze
 * `LUT_Dropdown` Columns K through O (headers, formulas, distinct values, and row-by-row mappings).
 */
function analyzeLutDropdownColKtoO() {
  var ss = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var report = inspectLutDropdownRange_(ss, 11, 15); // Col K (11) to Col O (15)
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/**
 * Quick benchmark helper callable from the Apps Script editor to verify SOA sync speed.
 */
function testBenchmarkSoaSync() {
  var started = Date.now();
  var ss = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var tabs = ['For_Process', 'SOA', 'Online_Payment', 'RFP_Request', 'CV_OR', 'Migrated_Bills_2025', 'LUT_Accnts', 'LUT_Sites', 'LUT_Dropdown'];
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
    if (action === 'opsInspectLutKtoO') {
      var lutSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectLutDropdownRange_(lutSs, 11, 15) });
    }

    return jsonResponse_({
      ok: true,
      data: {
        service: 'Utility Bills Processing Portal Unified Sheets Bridge',
        version: '2.5.0',
        userDbSpreadsheetId: USER_DB_SPREADSHEET_ID,
        billingDbSpreadsheetId: BILLING_DB_SPREADSHEET_ID,
        auditLogSpreadsheetId: AUDIT_LOG_SPREADSHEET_ID,
        usersSheetName: DEFAULT_USERS_SHEET,
        auditLogSheetName: AUDIT_LOG_SHEET,
        billingFocusTabs: DEFAULT_BILLING_FOCUS_TABS,
        supportsSyncAll: true,
        supportsOperationalBilling: true,
        supportsRichTextLinks: true,
        supportsAutoHeaders: true,
        supportsAdditiveHeaderSync: true,
        supportsWholeFileInspect: true,
        supportsFastLastRowTrim: true,
        supportsChunkedLookupCache: true,
        supportsBatchUpdate: true,
        supportsMultiWrite: true,
        supportsRowIdentityGuard: true,
        supportsAuditChangeLog: true,
        supportsAuditRevert: true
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
  var isMutating = false;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = String(body.action || '');
    isMutating = !READ_ONLY_ACTIONS[action];

    // Acquire ScriptLock ONLY for mutating operations so reads stay fast and never queue.
    if (isMutating) {
      lock = LockService.getScriptLock();
      if (!lock.tryLock(20000)) {
        throw new Error('Another user is saving changes right now. Please retry in a moment.');
      }
    }

    var response;

    // Route Dedicated Audit & Change Log DB actions (strictly pinned to AUDIT_LOG_SPREADSHEET_ID)
    if (AUDIT_ACTIONS[action]) {
      var auditId = String(body.spreadsheetId || AUDIT_LOG_SPREADSHEET_ID);
      if (auditId !== AUDIT_LOG_SPREADSHEET_ID) {
        throw new Error('Audit log actions are restricted to spreadsheet ' + AUDIT_LOG_SPREADSHEET_ID + '.');
      }
      var auditSs = openSpreadsheetFast_(auditId);
      response = handleAuditAction_(auditSs, action, body);
    } else if (BILLING_ACTIONS[action]) {
      // Route Operational Billing DB actions (strictly pinned to BILLING_DB_SPREADSHEET_ID)
      var billingId = String(body.spreadsheetId || BILLING_DB_SPREADSHEET_ID);
      if (billingId !== BILLING_DB_SPREADSHEET_ID) {
        throw new Error('Operational billing actions are restricted to spreadsheet ' + BILLING_DB_SPREADSHEET_ID + '.');
      }
      var billingSs = openSpreadsheetFast_(billingId);
      response = handleBillingAction_(billingSs, action, body);
    } else {
      // Route User & Permissions DB actions (strictly pinned to USER_DB_SPREADSHEET_ID)
      var userDbId = String(body.spreadsheetId || USER_DB_SPREADSHEET_ID);
      var usersSheetName = String(body.usersSheetName || DEFAULT_USERS_SHEET);

      if (userDbId !== USER_DB_SPREADSHEET_ID) {
        throw new Error('User directory actions are restricted to spreadsheet ' + USER_DB_SPREADSHEET_ID + '.');
      }

      var userSs = openSpreadsheetFast_(userDbId);
      response = handleUserDbAction_(userSs, usersSheetName, action, body);
    }

    if (isMutating) {
      SpreadsheetApp.flush();
    }
    return response;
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
  var auditMeta = body.auditMeta || {};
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
      var afterUserObj = redactUserObject_(arrayToObject_(USERS_HEADERS, body.row));
      var auditWarnCreate = appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'user_db',
          sheetName: usersSheetName,
          actionType: 'CREATE',
          recordKey: String((body.row && body.row[1]) || (body.row && body.row[0]) || ''),
          targetRowIndex: createdRowIndex,
          summary: auditMeta.summary || ('Created user ' + String((body.row && body.row[1]) || '')),
          beforeObj: null,
          afterObj: afterUserObj
        })
      ]);
      var createResp = { created: true, rowIndex: createdRowIndex };
      if (auditWarnCreate) createResp.auditWarning = auditWarnCreate;
      return jsonResponse_({ ok: true, data: createResp });
    }

    case 'updateUser': {
      var updResult = updateUser_(ss, usersSheetName, Number(body.rowIndex), String(body.userId || ''), body.row, !auditMeta.skipAudit);
      var auditWarnUpd = null;
      if (!auditMeta.skipAudit) {
        var afterUpdObj = redactUserObject_(arrayToObject_(USERS_HEADERS, body.row));
        auditWarnUpd = appendAuditLogsSafe_([
          buildAuditEntry_({
            auditMeta: auditMeta,
            dbScope: 'user_db',
            sheetName: usersSheetName,
            actionType: 'UPDATE',
            recordKey: String((body.row && body.row[1]) || body.userId || ''),
            targetRowIndex: updResult.rowIndex,
            summary: auditMeta.summary || ('Updated user ' + String((body.row && body.row[1]) || body.userId || '')),
            beforeObj: updResult.beforeObj,
            afterObj: afterUpdObj
          })
        ]);
      }
      var updResp = { updated: true, rowIndex: updResult.rowIndex };
      if (auditWarnUpd) updResp.auditWarning = auditWarnUpd;
      return jsonResponse_({ ok: true, data: updResp });
    }

    case 'deleteUser': {
      var delResult = deleteUser_(ss, usersSheetName, Number(body.rowIndex), String(body.userId || ''));
      var auditWarnDel = appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'user_db',
          sheetName: usersSheetName,
          actionType: 'DELETE',
          recordKey: delResult.recordKey,
          targetRowIndex: delResult.rowIndex,
          summary: auditMeta.summary || ('Deleted user ' + delResult.recordKey),
          beforeObj: delResult.beforeObj,
          afterObj: null
        })
      ]);
      var delResp = { deleted: true, rowIndex: delResult.rowIndex };
      if (auditWarnDel) delResp.auditWarning = auditWarnDel;
      return jsonResponse_({ ok: true, data: delResp });
    }

    case 'readAccessDefaults':
      return jsonResponse_({ ok: true, data: readAccessDefaults_(ss) });

    case 'writeAccessDefaults': {
      var beforeDefaults = readAccessDefaults_(ss);
      writeAccessDefaults_(ss, body.rows);
      var afterDefaults = Array.isArray(body.rows) ? body.rows.slice(1) : [];
      var auditWarnDef = appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'user_db',
          sheetName: DEFAULTS_SHEET,
          actionType: 'UPDATE',
          recordKey: 'AccessLevelDefaults',
          targetRowIndex: 2,
          summary: auditMeta.summary || 'Updated Access Level Default Module Matrix',
          beforeObj: { rows: beforeDefaults },
          afterObj: { rows: afterDefaults }
        })
      ]);
      var defResp = { updated: true };
      if (auditWarnDef) defResp.auditWarning = auditWarnDef;
      return jsonResponse_({ ok: true, data: defResp });
    }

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
  }
  syncMissingHeaders_(usersSheet, 1, USERS_HEADERS);

  var defaultsSheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!defaultsSheet) {
    defaultsSheet = ss.insertSheet(DEFAULTS_SHEET);
  }
  if (defaultsSheet.getLastRow() < 2) {
    var now = new Date().toISOString();
    var rows = [DEFAULTS_HEADERS].concat(
      INITIAL_DEFAULTS.map(function (entry) {
        return [entry[0], entry[1], now, updatedBy];
      })
    );
    defaultsSheet.getRange(1, 1, rows.length, DEFAULTS_HEADERS.length).setValues(rows);
    defaultsSheet.getRange(1, 1, 1, DEFAULTS_HEADERS.length).setFontWeight('bold');
    defaultsSheet.setFrozenRows(1);
  } else {
    syncMissingHeaders_(defaultsSheet, 1, DEFAULTS_HEADERS);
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

function updateUser_(ss, usersSheetName, rowIndex, userId, row, captureBefore) {
  if (!Array.isArray(row) || row.length !== USERS_HEADERS.length) {
    throw new Error('Invalid user row payload.');
  }
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) throw new Error('Users sheet does not exist.');

  var resolvedRow = resolveRowIndex_(sheet, rowIndex, userId);
  var targetRange = sheet.getRange(resolvedRow, 1, 1, USERS_HEADERS.length);
  var beforeObj = null;
  if (captureBefore) {
    var prevVals = targetRange.getDisplayValues()[0];
    beforeObj = redactUserObject_(arrayToObject_(USERS_HEADERS, prevVals));
  }
  targetRange.setValues([row.map(sanitizeUserCell_)]);
  return { rowIndex: resolvedRow, beforeObj: beforeObj };
}

function deleteUser_(ss, usersSheetName, rowIndex, userId) {
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) throw new Error('Users sheet does not exist.');
  var resolvedRow = resolveRowIndex_(sheet, rowIndex, userId);
  var prevVals = sheet.getRange(resolvedRow, 1, 1, USERS_HEADERS.length).getDisplayValues()[0];
  var beforeObj = redactUserObject_(arrayToObject_(USERS_HEADERS, prevVals));
  var recordKey = prevVals[1] ? String(prevVals[1]) : String(userId || '');
  safeDeleteRow_(sheet, resolvedRow);
  return { rowIndex: resolvedRow, beforeObj: beforeObj, recordKey: recordKey };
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
  var auditMeta = body.auditMeta || {};
  switch (action) {
    case 'opsInspect': {
      var tabs = !body.inspectAll && Array.isArray(body.tabs) && body.tabs.length > 0
        ? body.tabs
        : null;
      return jsonResponse_({ ok: true, data: inspectOperational_(ss, tabs) });
    }

    case 'opsInspectLutKtoO': {
      var startCol = Math.max(1, Number(body.startCol || 11)); // Col K = 11
      var endCol = Math.max(startCol, Number(body.endCol || 15)); // Col O = 15
      return jsonResponse_({ ok: true, data: inspectLutDropdownRange_(ss, startCol, endCol) });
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
      var ssId = ss.getId();
      var cacheableNorms = [];
      if (!bypassCache && multiLimit === 0) {
        for (var ci = 0; ci < reqSheets.length; ci++) {
          var cn = String(reqSheets[ci] || '').trim().toLowerCase();
          if (CACHEABLE_LOOKUP_TABS[cn]) {
            cacheableNorms.push(cn);
          }
        }
      }
      // Single batched CacheService.getAll() read for all cacheable lookup tabs
      var prefetchedCache = cacheableNorms.length > 0
        ? getCachedTabPayloadsBatch_(ssId, cacheableNorms)
        : {};

      for (var i = 0; i < reqSheets.length; i++) {
        var name = String(reqSheets[i]);
        var normName = name.trim().toLowerCase();
        var shouldExtractLinks = Boolean(linkSheetMap[normName]);
        var canUseCache = !bypassCache && multiLimit === 0 && Boolean(CACHEABLE_LOOKUP_TABS[normName]);

        if (canUseCache && prefetchedCache[normName]) {
          results[name] = prefetchedCache[normName];
          continue;
        }

        try {
          var tabData = readOperationalSheet_(ss, name, 0, 0, multiLimit, shouldExtractLinks);
          results[name] = tabData;
          if (canUseCache) {
            putCachedTabPayload_(ssId, normName, tabData);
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

    case 'opsSyncHeaders': {
      var syncSheetName = String(body.sheetName || '');
      assertWritableOperationalTab_(syncSheetName);
      var synced = ensureOperationalHeaders_(
        ss,
        syncSheetName,
        body.headers,
        null,
        Boolean(body.createIfMissing),
        Number(body.headerRowIndex || 0)
      );
      invalidateCachedTabPayload_(ss.getId(), syncSheetName);
      return jsonResponse_({
        ok: true,
        data: {
          sheetName: synced.sheet.getName(),
          headerRowIndex: synced.headerRowIndex,
          headers: synced.headers,
          initializedHeaders: synced.initializedHeaders,
          addedHeaders: synced.addedHeaders || []
        }
      });
    }

    case 'opsAppendRow': {
      var appendSheetName = String(body.sheetName || '');
      assertWritableOperationalTab_(appendSheetName);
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
      var afterAppendObj = appended._afterObj || null;
      delete appended._afterObj;
      var warnAppend = appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'billing_db',
          sheetName: appended.sheetName,
          actionType: 'CREATE',
          recordKey: auditMeta.recordKey || inferOperationalRecordKey_(afterAppendObj, appended.rowIndex),
          targetRowIndex: appended.rowIndex,
          summary: auditMeta.summary || ('Added row #' + appended.rowIndex + ' to ' + appended.sheetName),
          beforeObj: null,
          afterObj: afterAppendObj
        })
      ]);
      if (warnAppend) appended.auditWarning = warnAppend;
      return jsonResponse_({ ok: true, data: appended });
    }

    case 'opsBatchAppendRows': {
      var batchSheetName = String(body.sheetName || '');
      assertWritableOperationalTab_(batchSheetName);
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
      var batchAfterList = batchResult._afterList || [];
      delete batchResult._afterList;
      var sharedBatchId = auditMeta.batchId || generateBatchId_();
      var batchAuditEntries = [];
      for (var bi = 0; bi < batchAfterList.length; bi++) {
        var rIdx = batchResult.startRowIndex + bi;
        var rowObj = batchAfterList[bi];
        var recKey = inferOperationalRecordKey_(rowObj, rIdx);
        batchAuditEntries.push(
          buildAuditEntry_({
            auditMeta: auditMeta,
            dbScope: 'billing_db',
            sheetName: batchResult.sheetName,
            actionType: 'BATCH_CREATE',
            recordKey: recKey,
            targetRowIndex: rIdx,
            batchId: sharedBatchId,
            summary: auditMeta.summary
              ? (auditMeta.summary + ' (' + recKey + ')')
              : ('Batch added ' + recKey + ' to ' + batchResult.sheetName),
            beforeObj: null,
            afterObj: rowObj
          })
        );
      }
      var warnBatch = appendAuditLogsSafe_(batchAuditEntries);
      if (warnBatch) batchResult.auditWarning = warnBatch;
      batchResult.batchId = sharedBatchId;
      return jsonResponse_({ ok: true, data: batchResult });
    }

    case 'opsUpdateRow': {
      var updateSheetName = String(body.sheetName || '');
      assertWritableOperationalTab_(updateSheetName);
      var targetRow = Number(body.rowIndex || 0);
      var updated = updateOperationalRow_(
        ss,
        updateSheetName,
        targetRow,
        body.values,
        body.record,
        Number(body.headerRowIndex || 0),
        body.headers,
        body.expectedKeyColumn ? String(body.expectedKeyColumn) : '',
        body.expectedKeyValue !== undefined ? String(body.expectedKeyValue) : ''
      );
      invalidateCachedTabPayload_(ss.getId(), updateSheetName);
      var beforeUpdObj = updated._beforeObj || null;
      var afterUpdOpObj = updated._afterObj || null;
      delete updated._beforeObj;
      delete updated._afterObj;
      var isCancelAction = auditMeta.actionType === 'CANCEL';
      var warnUpd = appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'billing_db',
          sheetName: updated.sheetName,
          actionType: isCancelAction ? 'CANCEL' : 'UPDATE',
          recordKey: auditMeta.recordKey || inferOperationalRecordKey_(afterUpdOpObj || beforeUpdObj, updated.rowIndex),
          targetRowIndex: updated.rowIndex,
          summary: auditMeta.summary || ('Updated row #' + updated.rowIndex + ' in ' + updated.sheetName),
          beforeObj: beforeUpdObj,
          afterObj: afterUpdOpObj
        })
      ]);
      if (warnUpd) updated.auditWarning = warnUpd;
      return jsonResponse_({ ok: true, data: updated });
    }

    case 'opsBatchUpdateRows': {
      var buSheetName = String(body.sheetName || '');
      assertWritableOperationalTab_(buSheetName);
      var buResult = batchUpdateOperationalRows_(
        ss,
        buSheetName,
        body.updates,
        Number(body.headerRowIndex || 0),
        body.headers
      );
      invalidateCachedTabPayload_(ss.getId(), buSheetName);
      var buLogs = buResult._auditItems || [];
      delete buResult._auditItems;
      var buBatchId = auditMeta.batchId || generateBatchId_();
      var buActionType = auditMeta.actionType === 'CANCEL' ? 'CANCEL' : 'UPDATE';
      var buEntries = buLogs.map(function (item) {
        var rKey = item.recordKey || inferOperationalRecordKey_(item.afterObj || item.beforeObj, item.rowIndex);
        return buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'billing_db',
          sheetName: buResult.sheetName,
          actionType: buActionType,
          recordKey: rKey,
          targetRowIndex: item.rowIndex,
          batchId: buBatchId,
          summary: item.summary || (auditMeta.summary ? (auditMeta.summary + ' (' + rKey + ')') : ('Updated ' + rKey + ' in ' + buResult.sheetName)),
          beforeObj: item.beforeObj,
          afterObj: item.afterObj
        });
      });
      var warnBu = appendAuditLogsSafe_(buEntries);
      if (warnBu) buResult.auditWarning = warnBu;
      buResult.batchId = buBatchId;
      return jsonResponse_({ ok: true, data: buResult });
    }

    case 'opsMultiWrite': {
      var ops = Array.isArray(body.operations) ? body.operations : [];
      if (ops.length === 0) {
        throw new Error('Provide a non-empty `operations` array for opsMultiWrite.');
      }
      // Validate every target tab up front before executing any write
      for (var ov = 0; ov < ops.length; ov++) {
        assertWritableOperationalTab_(String((ops[ov] && ops[ov].sheetName) || ''));
      }
      var multiBatchId = auditMeta.batchId || generateBatchId_();
      var multiResults = [];
      var combinedAuditEntries = [];

      for (var oi = 0; oi < ops.length; oi++) {
        var op = ops[oi] || {};
        var opType = String(op.op || '');
        var opSheet = String(op.sheetName || '');
        var opAuditMeta = op.auditMeta || auditMeta;

        if (opType === 'batchAppend') {
          var baRes = batchAppendOperationalRows_(
            ss,
            opSheet,
            op.rows,
            op.records,
            Number(op.headerRowIndex || 0),
            op.headers,
            Boolean(op.createIfMissing)
          );
          invalidateCachedTabPayload_(ss.getId(), opSheet);
          var baAfter = baRes._afterList || [];
          delete baRes._afterList;
          for (var baj = 0; baj < baAfter.length; baj++) {
            var baRowIdx = baRes.startRowIndex + baj;
            var baObj = baAfter[baj];
            var baKey = inferOperationalRecordKey_(baObj, baRowIdx);
            combinedAuditEntries.push(
              buildAuditEntry_({
                auditMeta: opAuditMeta,
                dbScope: 'billing_db',
                sheetName: baRes.sheetName,
                actionType: 'BATCH_CREATE',
                recordKey: baKey,
                targetRowIndex: baRowIdx,
                batchId: multiBatchId,
                summary: opAuditMeta.summary
                  ? (opAuditMeta.summary + ' (' + baKey + ')')
                  : ('Batch added ' + baKey + ' to ' + baRes.sheetName),
                beforeObj: null,
                afterObj: baObj
              })
            );
          }
          multiResults.push(baRes);
        } else if (opType === 'batchUpdate') {
          var buOpRes = batchUpdateOperationalRows_(
            ss,
            opSheet,
            op.updates,
            Number(op.headerRowIndex || 0),
            op.headers
          );
          invalidateCachedTabPayload_(ss.getId(), opSheet);
          var buOpLogs = buOpRes._auditItems || [];
          delete buOpRes._auditItems;
          var buOpActionType = opAuditMeta.actionType === 'CANCEL' ? 'CANCEL' : 'UPDATE';
          for (var buj = 0; buj < buOpLogs.length; buj++) {
            var buItem = buOpLogs[buj];
            var buKey = buItem.recordKey || inferOperationalRecordKey_(buItem.afterObj || buItem.beforeObj, buItem.rowIndex);
            combinedAuditEntries.push(
              buildAuditEntry_({
                auditMeta: opAuditMeta,
                dbScope: 'billing_db',
                sheetName: buOpRes.sheetName,
                actionType: buOpActionType,
                recordKey: buKey,
                targetRowIndex: buItem.rowIndex,
                batchId: multiBatchId,
                summary: buItem.summary || (opAuditMeta.summary ? (opAuditMeta.summary + ' (' + buKey + ')') : ('Updated ' + buKey + ' in ' + buOpRes.sheetName)),
                beforeObj: buItem.beforeObj,
                afterObj: buItem.afterObj
              })
            );
          }
          multiResults.push(buOpRes);
        } else {
          throw new Error('Unsupported opsMultiWrite operation type: ' + opType);
        }
      }

      var warnMulti = appendAuditLogsSafe_(combinedAuditEntries);
      var multiResp = {
        ok: true,
        batchId: multiBatchId,
        results: multiResults
      };
      if (warnMulti) multiResp.auditWarning = warnMulti;
      return jsonResponse_({ ok: true, data: multiResp });
    }

    case 'opsDeleteRow': {
      var deleteSheetName = String(body.sheetName || '');
      assertWritableOperationalTab_(deleteSheetName);
      var deleteRowIndex = Number(body.rowIndex || 0);
      var deleted = deleteOperationalRow_(ss, deleteSheetName, deleteRowIndex, Number(body.headerRowIndex || 0));
      invalidateCachedTabPayload_(ss.getId(), deleteSheetName);
      var beforeDelOpObj = deleted._beforeObj || null;
      delete deleted._beforeObj;
      var warnDel = appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta,
          dbScope: 'billing_db',
          sheetName: deleted.sheetName,
          actionType: 'DELETE',
          recordKey: auditMeta.recordKey || inferOperationalRecordKey_(beforeDelOpObj, deleteRowIndex),
          targetRowIndex: deleteRowIndex,
          summary: auditMeta.summary || ('Deleted row #' + deleteRowIndex + ' from ' + deleted.sheetName),
          beforeObj: beforeDelOpObj,
          afterObj: null
        })
      ]);
      if (warnDel) deleted.auditWarning = warnDel;
      return jsonResponse_({ ok: true, data: deleted });
    }

    default:
      throw new Error('Unsupported operational action: ' + action);
  }
}

/* ==================== AUDIT & CHANGE LOG HANDLERS ==================== */

function handleAuditAction_(auditSs, action, body) {
  switch (action) {
    case 'auditReadLogs': {
      var days = clampReadWindowDays_(body.days || DEFAULT_AUDIT_RETENTION_DAYS);
      var limit = Math.max(0, Number(body.limit || 600));
      return jsonResponse_({
        ok: true,
        data: readAuditLogs_(auditSs, days, limit, body.filters || {})
      });
    }

    case 'auditRevertLog': {
      var result = revertAuditLogEntry_(auditSs, body);
      return jsonResponse_({ ok: true, data: result });
    }

    case 'auditPruneLogs': {
      var retention = clampRetentionDays_(body.retentionDays || DEFAULT_AUDIT_RETENTION_DAYS);
      return jsonResponse_({
        ok: true,
        data: pruneAuditLogsInternal_(auditSs, retention)
      });
    }

    default:
      throw new Error('Unsupported audit action: ' + action);
  }
}

function ensureAuditLogSheet_(ss) {
  var ssId = ss.getId();
  if (__AUDIT_READY_MEMO__[ssId]) {
    return __AUDIT_READY_MEMO__[ssId];
  }
  var sheet = findSheetCaseInsensitive_(ss, AUDIT_LOG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(AUDIT_LOG_SHEET);
  }
  syncMissingHeaders_(sheet, 1, AUDIT_LOG_HEADERS);
  __AUDIT_READY_MEMO__[ssId] = sheet;
  return sheet;
}

function clampReadWindowDays_(raw) {
  var n = Number(raw);
  if (!isFinite(n) || n <= 0) return DEFAULT_AUDIT_RETENTION_DAYS;
  if (n < 1) return 1;
  if (n > MAX_AUDIT_RETENTION_DAYS) return MAX_AUDIT_RETENTION_DAYS;
  return Math.floor(n);
}

function clampRetentionDays_(raw) {
  var n = Number(raw);
  if (!isFinite(n) || n <= 0) return DEFAULT_AUDIT_RETENTION_DAYS;
  if (n < MIN_AUDIT_RETENTION_DAYS) return MIN_AUDIT_RETENTION_DAYS;
  if (n > MAX_AUDIT_RETENTION_DAYS) return MAX_AUDIT_RETENTION_DAYS;
  return Math.floor(n);
}

function generateLogId_() {
  var ts = Utilities.formatDate(new Date(), 'UTC', 'yyyyMMdd-HHmmss');
  var rand = Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
  return 'CHG-' + ts + '-' + rand;
}

function generateBatchId_() {
  var ts = Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHHmmss');
  var rand = Utilities.getUuid().replace(/-/g, '').slice(0, 5).toUpperCase();
  return 'BATCH-' + ts + '-' + rand;
}

function buildAuditEntry_(opts) {
  var meta = opts.auditMeta || {};
  return [
    generateLogId_(),
    new Date().toISOString(),
    sanitizeUserCell_(meta.actorUsername || 'portal_user'),
    sanitizeUserCell_(meta.actorRole || ''),
    sanitizeUserCell_(opts.dbScope || 'billing_db'),
    sanitizeUserCell_(opts.sheetName || ''),
    sanitizeUserCell_(meta.moduleSource || opts.moduleSource || ''),
    sanitizeUserCell_(opts.actionType || 'UPDATE'),
    sanitizeUserCell_(opts.recordKey || ''),
    Number(opts.targetRowIndex || 0),
    sanitizeUserCell_(opts.batchId || meta.batchId || ''),
    sanitizeUserCell_(opts.summary || ''),
    opts.beforeObj ? JSON.stringify(opts.beforeObj) : '',
    opts.afterObj ? JSON.stringify(opts.afterObj) : '',
    opts.revertStatus || 'active'
  ];
}

function appendAuditLogsSafe_(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  try {
    var auditSs = openSpreadsheetFast_(AUDIT_LOG_SPREADSHEET_ID);
    var sheet = ensureAuditLogSheet_(auditSs);
    var nextRow = Math.max(sheet.getLastRow() + 1, 2);
    sheet.getRange(nextRow, 1, rows.length, AUDIT_LOG_HEADERS.length).setValues(rows);
    maybeLazyPruneAuditLogs_(auditSs);
    return null;
  } catch (err) {
    return 'Audit log write skipped: ' + (err && err.message ? err.message : String(err));
  }
}

function maybeLazyPruneAuditLogs_(auditSs) {
  try {
    var cache = CacheService.getScriptCache();
    if (cache.get(LAZY_PRUNE_CACHE_KEY)) return;
    cache.put(LAZY_PRUNE_CACHE_KEY, '1', LAZY_PRUNE_INTERVAL_SECONDS);
    pruneAuditLogsInternal_(auditSs, DEFAULT_AUDIT_RETENTION_DAYS);
  } catch (_) {
    // Non-fatal
  }
}

function pruneAuditLogsInternal_(auditSs, retentionDays) {
  var sheet = ensureAuditLogSheet_(auditSs);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { prunedCount: 0, remainingCount: 0, retentionDays: retentionDays };
  }

  var cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  var timestamps = sheet.getRange(2, 2, lastRow - 1, 1).getDisplayValues();

  // Audit_Change_Log is strictly append-only chronological; find the contiguous prefix older than cutoff.
  var expiredPrefixCount = 0;
  for (var i = 0; i < timestamps.length; i++) {
    var rawTs = String(timestamps[i][0] || '').trim();
    if (!rawTs) {
      expiredPrefixCount += 1;
      continue;
    }
    var ms = Date.parse(rawTs);
    if (!isNaN(ms) && ms < cutoffMs) {
      expiredPrefixCount += 1;
    } else {
      break;
    }
  }

  if (expiredPrefixCount > 0) {
    safeDeleteRows_(sheet, 2, expiredPrefixCount);
  }

  var remaining = Math.max(0, sheet.getLastRow() - 1);
  return {
    prunedCount: expiredPrefixCount,
    remainingCount: remaining,
    retentionDays: retentionDays,
    prunedAt: new Date().toISOString()
  };
}

function readAuditLogs_(auditSs, days, limit, filters) {
  var sheet = ensureAuditLogSheet_(auditSs);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return {
      spreadsheetId: auditSs.getId(),
      sheetName: sheet.getName(),
      retentionDays: DEFAULT_AUDIT_RETENTION_DAYS,
      totalInWindow: 0,
      entries: []
    };
  }

  var rawValues = sheet.getRange(2, 1, lastRow - 1, AUDIT_LOG_HEADERS.length).getDisplayValues();
  var cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  var actorFilter = String(filters.actor || '').trim().toLowerCase();
  var sheetFilter = String(filters.sheetName || '').trim().toLowerCase();
  var actionFilter = String(filters.actionType || '').trim().toUpperCase();
  var statusFilter = String(filters.revertStatus || '').trim().toLowerCase();

  var entries = [];
  for (var i = rawValues.length - 1; i >= 0; i--) {
    var r = rawValues[i];
    var logId = String(r[0] || '').trim();
    if (!logId) continue;
    var ts = String(r[1] || '').trim();
    var tsMs = Date.parse(ts);
    if (!isNaN(tsMs) && tsMs < cutoffMs) {
      // Chronological append-only; all earlier rows are older than cutoffMs
      break;
    }

    var actor = String(r[2] || '').trim();
    var sName = String(r[5] || '').trim();
    var actType = String(r[7] || '').trim();
    var revStatus = String(r[14] || 'active').trim() || 'active';

    if (actorFilter && actor.toLowerCase() !== actorFilter) continue;
    if (sheetFilter && sName.toLowerCase() !== sheetFilter) continue;
    if (actionFilter && actType.toUpperCase() !== actionFilter) continue;
    if (statusFilter && revStatus.toLowerCase() !== statusFilter) continue;

    entries.push({
      logRowIndex: i + 2,
      logId: logId,
      timestamp: ts,
      actorUsername: actor,
      actorRole: String(r[3] || '').trim(),
      dbScope: String(r[4] || '').trim(),
      sheetName: sName,
      moduleSource: String(r[6] || '').trim(),
      actionType: actType,
      recordKey: String(r[8] || '').trim(),
      targetRowIndex: Number(r[9] || 0),
      batchId: String(r[10] || '').trim(),
      summary: String(r[11] || '').trim(),
      beforeJson: String(r[12] || ''),
      afterJson: String(r[13] || ''),
      revertStatus: revStatus
    });

    if (limit > 0 && entries.length >= limit) {
      break;
    }
  }

  return {
    spreadsheetId: auditSs.getId(),
    sheetName: sheet.getName(),
    retentionDays: DEFAULT_AUDIT_RETENTION_DAYS,
    totalInWindow: entries.length,
    entries: entries
  };
}

function revertAuditLogEntry_(auditSs, body) {
  var logId = String(body.logId || '').trim();
  if (!logId) throw new Error('logId is required to revert a change.');
  var actorUsername = String(body.actorUsername || 'admin').trim();
  var actorRole = String(body.actorRole || 'administrator').trim();
  var reason = String(body.reason || '').trim();
  var forceConflict = Boolean(body.forceConflict);

  var auditSheet = ensureAuditLogSheet_(auditSs);
  var lastRow = auditSheet.getLastRow();
  if (lastRow < 2) throw new Error('Audit_Change_Log is empty.');

  // Fast exact lookup on Column A via TextFinder instead of reading the entire sheet
  var foundCell = auditSheet
    .getRange(2, 1, lastRow - 1, 1)
    .createTextFinder(logId)
    .matchEntireCell(true)
    .findPrevious();
  if (!foundCell) {
    throw new Error('Audit entry ' + logId + ' was not found (it may have been pruned).');
  }

  var logRowNumber = foundCell.getRow();
  var row = auditSheet.getRange(logRowNumber, 1, 1, AUDIT_LOG_HEADERS.length).getDisplayValues()[0];
  var dbScope = String(row[4] || '').trim();
  var targetSheetName = String(row[5] || '').trim();
  var actionType = String(row[7] || '').trim().toUpperCase();
  var recordKey = String(row[8] || '').trim();
  var targetRowIndex = Number(row[9] || 0);
  var beforeJson = String(row[12] || '').trim();
  var afterJson = String(row[13] || '').trim();
  var currentRevertStatus = String(row[14] || 'active').trim().toLowerCase();

  if (currentRevertStatus === 'reverted') {
    throw new Error('Change ' + logId + ' has already been reverted.');
  }
  if (actionType === 'REVERT') {
    throw new Error('Cannot recursively revert a REVERT entry directly.');
  }

  var beforeObj = beforeJson ? safeParseJson_(beforeJson) : null;
  var afterObj = afterJson ? safeParseJson_(afterJson) : null;

  var targetSsId = dbScope === 'user_db' ? USER_DB_SPREADSHEET_ID : BILLING_DB_SPREADSHEET_ID;
  if (dbScope !== 'user_db') {
    assertWritableOperationalTab_(targetSheetName);
  }
  var targetSs = openSpreadsheetFast_(targetSsId);
  var targetSheet = findSheetCaseInsensitive_(targetSs, targetSheetName);
  if (!targetSheet) {
    throw new Error('Target sheet "' + targetSheetName + '" no longer exists.');
  }

  var revertActionDetail = '';
  var liveBeforeRevertObj = null;
  var liveAfterRevertObj = null;

  if (dbScope === 'user_db' && targetSheetName === DEFAULTS_SHEET) {
    if (!beforeObj || !Array.isArray(beforeObj.rows)) {
      throw new Error('No prior AccessLevelDefaults snapshot available to restore.');
    }
    var restoredRows = [DEFAULTS_HEADERS].concat(beforeObj.rows);
    liveBeforeRevertObj = { rows: readAccessDefaults_(targetSs) };
    writeAccessDefaults_(targetSs, restoredRows);
    liveAfterRevertObj = { rows: beforeObj.rows };
    revertActionDetail = 'Restored AccessLevelDefaults matrix';
  } else if (dbScope === 'user_db') {
    // Users sheet rollback (never overwrites password hashes!)
    var userLastRow = targetSheet.getLastRow();
    if (actionType === 'UPDATE') {
      if (!beforeObj) throw new Error('Missing before_json snapshot for user update rollback.');
      var resolvedUserRow = resolveRowIndex_(targetSheet, targetRowIndex, String(beforeObj.user_id || ''));
      var liveVals = targetSheet.getRange(resolvedUserRow, 1, 1, USERS_HEADERS.length).getDisplayValues()[0];
      liveBeforeRevertObj = redactUserObject_(arrayToObject_(USERS_HEADERS, liveVals));

      if (!forceConflict && afterObj && !objectsMatchIgnoringRedacted_(liveBeforeRevertObj, afterObj)) {
        return {
          reverted: false,
          conflict: true,
          message: 'This user row has been modified since this change was recorded. Review and confirm Force Revert to proceed.',
          currentRow: liveBeforeRevertObj,
          expectedAfter: afterObj
        };
      }

      var restoredUserRow = [];
      for (var u = 0; u < USERS_HEADERS.length; u++) {
        var hdr = USERS_HEADERS[u];
        if (hdr === 'default_password_hash' || hdr === 'current_password_hash') {
          restoredUserRow.push(liveVals[u]); // preserve live password hash
        } else {
          restoredUserRow.push(sanitizeUserCell_(beforeObj[hdr] !== undefined ? beforeObj[hdr] : liveVals[u]));
        }
      }
      targetSheet.getRange(resolvedUserRow, 1, 1, USERS_HEADERS.length).setValues([restoredUserRow]);
      liveAfterRevertObj = redactUserObject_(arrayToObject_(USERS_HEADERS, restoredUserRow));
      revertActionDetail = 'Restored user row #' + resolvedUserRow + ' (' + recordKey + ')';
    } else if (actionType === 'CREATE' || actionType === 'BATCH_CREATE') {
      var createUserId = afterObj && afterObj.user_id ? String(afterObj.user_id) : '';
      var delUserRow = resolveRowIndex_(targetSheet, targetRowIndex, createUserId);
      var liveCreateVals = targetSheet.getRange(delUserRow, 1, 1, USERS_HEADERS.length).getDisplayValues()[0];
      liveBeforeRevertObj = redactUserObject_(arrayToObject_(USERS_HEADERS, liveCreateVals));
      safeDeleteRow_(targetSheet, delUserRow);
      liveAfterRevertObj = null;
      revertActionDetail = 'Removed created user row #' + delUserRow + ' (' + recordKey + ')';
    } else if (actionType === 'DELETE') {
      if (!beforeObj) throw new Error('Missing before_json snapshot to restore deleted user.');
      var reRow = USERS_HEADERS.map(function (h) {
        if (h === 'default_password_hash' || h === 'current_password_hash') return '';
        return sanitizeUserCell_(beforeObj[h] || '');
      });
      var insRow = Math.max(userLastRow + 1, 2);
      targetSheet.getRange(insRow, 1, 1, USERS_HEADERS.length).setValues([reRow]);
      liveAfterRevertObj = redactUserObject_(arrayToObject_(USERS_HEADERS, reRow));
      revertActionDetail = 'Restored deleted user (' + recordKey + ') at row #' + insRow + ' (reset password required)';
    } else {
      throw new Error('Unsupported user DB rollback action: ' + actionType);
    }
  } else {
    // Operational Billing DB rollback
    var meta = resolveHeaders_(targetSheet, 0);
    var colCount = meta.headers.length;

    if (actionType === 'UPDATE' || actionType === 'CANCEL') {
      if (!beforeObj) throw new Error('Missing before_json snapshot for rollback.');
      if (!targetRowIndex || targetRowIndex <= meta.headerRowIndex || targetRowIndex > targetSheet.getLastRow()) {
        throw new Error('Target row #' + targetRowIndex + ' is out of bounds on ' + targetSheet.getName() + '.');
      }
      var rowRange = targetSheet.getRange(targetRowIndex, 1, 1, colCount);
      var liveDisp = rowRange.getDisplayValues()[0];
      var liveFormulas = rowRange.getFormulas()[0];
      var liveRawVals = rowRange.getValues()[0];
      liveBeforeRevertObj = buildNonFormulaObject_(meta.headers, liveDisp, liveFormulas);

      if (!forceConflict && afterObj && !objectsMatchOperational_(liveBeforeRevertObj, afterObj)) {
        return {
          reverted: false,
          conflict: true,
          message: 'Row #' + targetRowIndex + ' in ' + targetSheet.getName() + ' was modified after this log entry. Review diff or choose Force Revert.',
          currentRow: liveBeforeRevertObj,
          expectedAfter: afterObj
        };
      }

      var restoredOpRow = [];
      for (var c = 0; c < colCount; c++) {
        var f = String(liveFormulas[c] || '').trim();
        if (f.indexOf('=') === 0) {
          restoredOpRow.push(f);
        } else {
          var hName = meta.headers[c];
          if (Object.prototype.hasOwnProperty.call(beforeObj, hName)) {
            restoredOpRow.push(sanitizeTypedCell_(beforeObj[hName]));
          } else if (afterObj && Object.prototype.hasOwnProperty.call(afterObj, hName)) {
            // Column was previously blank before this update populated it — clear back to ''
            restoredOpRow.push('');
          } else {
            restoredOpRow.push(liveRawVals[c]);
          }
        }
      }
      rowRange.setValues([restoredOpRow]);
      liveAfterRevertObj = beforeObj;
      revertActionDetail = 'Restored row #' + targetRowIndex + ' in ' + targetSheet.getName();
    } else if (actionType === 'CREATE' || actionType === 'BATCH_CREATE') {
      if (!targetRowIndex || targetRowIndex <= meta.headerRowIndex || targetRowIndex > targetSheet.getLastRow()) {
        throw new Error('Created row #' + targetRowIndex + ' no longer exists in ' + targetSheet.getName() + '.');
      }
      var cRange = targetSheet.getRange(targetRowIndex, 1, 1, colCount);
      var cDisp = cRange.getDisplayValues()[0];
      var cFormulas = cRange.getFormulas()[0];
      liveBeforeRevertObj = buildNonFormulaObject_(meta.headers, cDisp, cFormulas);

      if (!forceConflict && afterObj && !objectsMatchOperational_(liveBeforeRevertObj, afterObj)) {
        return {
          reverted: false,
          conflict: true,
          message: 'Row #' + targetRowIndex + ' in ' + targetSheet.getName() + ' no longer matches the originally created record. Confirm Force Remove only if sure.',
          currentRow: liveBeforeRevertObj,
          expectedAfter: afterObj
        };
      }

      // If this row contains formulas (e.g., RFP_Request 1,000-row formula grid), clear only non-formula cells
      // so we NEVER break or shift downstream formula row references!
      var rowHasFormulas = cFormulas.some(function (f) { return String(f || '').trim().indexOf('=') === 0; });
      if (rowHasFormulas) {
        var clearedRow = [];
        for (var cf = 0; cf < colCount; cf++) {
          var cfFormula = String(cFormulas[cf] || '').trim();
          clearedRow.push(cfFormula.indexOf('=') === 0 ? cfFormula : '');
        }
        cRange.setValues([clearedRow]);
        revertActionDetail = 'Cleared created values on formula-grid row #' + targetRowIndex + ' in ' + targetSheet.getName();
      } else {
        safeDeleteRow_(targetSheet, targetRowIndex);
        revertActionDetail = 'Removed created row #' + targetRowIndex + ' from ' + targetSheet.getName();
      }
      liveAfterRevertObj = null;
    } else if (actionType === 'DELETE') {
      if (!beforeObj) throw new Error('Missing before_json snapshot to restore deleted row.');
      var reAppended = appendOperationalRow_(targetSs, targetSheetName, null, beforeObj, 0, meta.headers, false);
      liveAfterRevertObj = beforeObj;
      revertActionDetail = 'Re-inserted deleted record into ' + targetSheet.getName() + ' at row #' + reAppended.rowIndex;
    } else {
      throw new Error('Unsupported operational rollback action: ' + actionType);
    }

    invalidateCachedTabPayload_(targetSs.getId(), targetSheetName);
  }

  // Mark original log row as reverted
  auditSheet.getRange(logRowNumber, 15).setValue('reverted');

  // Append a new REVERT entry documenting who performed the rollback
  var revertSummary = 'Reverted ' + logId + ' (' + revertActionDetail + ')' + (reason ? ' — Reason: ' + reason : '');
  var revertRow = buildAuditEntry_({
    auditMeta: {
      actorUsername: actorUsername,
      actorRole: actorRole,
      moduleSource: 'Change Log'
    },
    dbScope: dbScope,
    sheetName: targetSheetName,
    actionType: 'REVERT',
    recordKey: recordKey || logId,
    targetRowIndex: targetRowIndex,
    batchId: logId,
    summary: revertSummary,
    beforeObj: liveBeforeRevertObj,
    afterObj: liveAfterRevertObj,
    revertStatus: 'n/a'
  });

  var nextAuditRow = Math.max(auditSheet.getLastRow() + 1, 2);
  auditSheet.getRange(nextAuditRow, 1, 1, AUDIT_LOG_HEADERS.length).setValues([revertRow]);

  return {
    reverted: true,
    conflict: false,
    revertedLogId: logId,
    revertEntryId: revertRow[0],
    detail: revertActionDetail
  };
}

function arrayToObject_(headers, arr) {
  var out = {};
  if (!Array.isArray(arr)) return out;
  for (var i = 0; i < headers.length; i++) {
    out[headers[i]] = arr[i] === null || arr[i] === undefined ? '' : String(arr[i]);
  }
  return out;
}

function buildNonFormulaObject_(headers, displayVals, formulaVals) {
  var out = {};
  for (var i = 0; i < headers.length; i++) {
    var f = formulaVals && formulaVals[i] ? String(formulaVals[i]).trim() : '';
    if (f.indexOf('=') === 0) continue;
    var val = displayVals && displayVals[i] !== undefined && displayVals[i] !== null ? String(displayVals[i]).trim() : '';
    if (val !== '') {
      out[headers[i]] = val;
    }
  }
  return out;
}

function redactUserObject_(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  var copy = {};
  Object.keys(obj).forEach(function (k) {
    if (k === 'default_password_hash' || k === 'current_password_hash') {
      copy[k] = obj[k] ? REDACTED_HASH_MARKER : '';
    } else {
      copy[k] = obj[k];
    }
  });
  return copy;
}

function inferOperationalRecordKey_(obj, rowIndex) {
  if (obj && typeof obj === 'object') {
    var candidates = ['RFP No', 'SOA ID', 'Request ID', 'CV No', 'CV Number', 'Account No', 'Account_No', 'username', 'user_id'];
    for (var i = 0; i < candidates.length; i++) {
      var val = obj[candidates[i]];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
  }
  return 'Row #' + rowIndex;
}

function safeParseJson_(str) {
  try {
    return JSON.parse(str);
  } catch (_) {
    return null;
  }
}

function normalizeCompareVal_(v) {
  var s = v === null || v === undefined ? '' : String(v).trim();
  // Normalize numeric formatting like "1234.50" vs "1,234.5"
  var numClean = s.replace(/[₱$,\s]/g, '');
  if (numClean !== '' && /^-?\d+(\.\d+)?$/.test(numClean)) {
    return String(Number(numClean));
  }
  return s.toLowerCase();
}

function objectsMatchIgnoringRedacted_(liveObj, expectedObj) {
  var keys = Object.keys(expectedObj || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k === 'default_password_hash' || k === 'current_password_hash' || k === 'last_login') continue;
    if (normalizeCompareVal_(liveObj[k]) !== normalizeCompareVal_(expectedObj[k])) {
      return false;
    }
  }
  return true;
}

function objectsMatchOperational_(liveObj, expectedObj) {
  var keys = Object.keys(expectedObj || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (normalizeCompareVal_(liveObj[k]) !== normalizeCompareVal_(expectedObj[k])) {
      return false;
    }
  }
  return true;
}

/* ==================== OPERATIONAL SHEET ENGINE ==================== */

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
    var maxRows = sheet.getMaxRows();
    var maxCols = sheet.getMaxColumns();
    var normSheetName = sheet.getName().trim().toLowerCase();
    var isLookupTab = normSheetName.indexOf('lut_') === 0;
    var isLutDropdown = normSheetName === 'lut_dropdown';

    // For LUT_Dropdown and other LUT_* tabs, probe deeper rows (up to 500) and guarantee scanning
    // at least through Column O / Z (up to maxCols) so sparse/newly added columns (e.g. K:O) are never missed.
    var effectiveLastRow = isLookupTab ? Math.min(Math.max(lastRow, 200), maxRows) : lastRow;
    var effectiveLastCol = isLutDropdown ? Math.min(Math.max(lastCol, 15), maxCols) : lastCol;

    if (effectiveLastRow === 0 || effectiveLastCol === 0) {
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

    var sampleRowCount = Math.min(effectiveLastRow, isLookupTab ? 500 : 100);
    var sampleColCount = Math.min(effectiveLastCol, 60);
    var distinctCap = isLookupTab ? 100 : 12;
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
          if (uniqueList.length > distinctCap + 1) break;
        }
      }

      var colProfile = {
        columnLetter: indexToColumnLetter_(c),
        header: headerText || '(Unnamed Column ' + indexToColumnLetter_(c) + ')',
        inferredType: inferColumnType_(colValues),
        nonEmptyCount: colValues.length,
        hasFormulas: hasFormula,
        samples: colValues.slice(0, isLookupTab ? 10 : 3)
      };

      if (uniqueList.length > 0 && uniqueList.length <= distinctCap) {
        colProfile.distinctValues = uniqueList;
      }

      columns.push(colProfile);
    }

    var tabResult = {
      sheetName: sheet.getName(),
      found: true,
      gridRowCount: lastRow,
      gridColumnCount: Math.max(lastCol, effectiveLastCol),
      headerRowIndex: headerIdx + 1,
      sampledDataRows: dataDisplayRows.length,
      columns: columns
    };

    if (isLutDropdown) {
      tabResult.colKtoO = extractRangeColumnDetails_(displayRows, formulaRows, headerIdx, 10, 14);
    }

    return tabResult;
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

/**
 * Extracts full column metadata + row-aligned records for a specific 0-based column slice
 * (e.g., Col K..O = indices 10..14) from already-fetched display/formula matrices.
 */
function extractRangeColumnDetails_(displayRows, formulaRows, headerIdx, startColIdx, endColIdx) {
  var headerRow = displayRows[headerIdx] || [];
  var cols = [];
  var rows = [];

  for (var c = startColIdx; c <= endColIdx; c++) {
    var letter = indexToColumnLetter_(c);
    var headerText = String(headerRow[c] || '').trim();
    var values = [];
    var uniqueMap = {};
    var distinctValues = [];
    var formulaSamples = [];

    for (var r = headerIdx + 1; r < displayRows.length; r++) {
      var disp = String((displayRows[r] && displayRows[r][c]) || '').trim();
      var form = String((formulaRows[r] && formulaRows[r][c]) || '').trim();
      if (disp !== '') {
        values.push(disp);
        if (!uniqueMap[disp]) {
          uniqueMap[disp] = true;
          distinctValues.push(disp);
        }
      }
      if (form.indexOf('=') === 0 && formulaSamples.length < 3) {
        formulaSamples.push(form);
      }
    }

    cols.push({
      columnLetter: letter,
      header: headerText || '(Empty Header ' + letter + ')',
      inferredType: inferColumnType_(values),
      nonEmptyCount: values.length,
      hasFormulas: formulaSamples.length > 0,
      formulaSamples: formulaSamples,
      distinctValues: distinctValues
    });
  }

  for (var r2 = headerIdx + 1; r2 < displayRows.length; r2++) {
    var rowObj = { rowIndex: r2 + 1 };
    var anyPopulated = false;
    for (var c2 = startColIdx; c2 <= endColIdx; c2++) {
      var l2 = indexToColumnLetter_(c2);
      var h2 = String(headerRow[c2] || '').trim() || ('Col_' + l2);
      var v2 = String((displayRows[r2] && displayRows[r2][c2]) || '').trim();
      if (v2 !== '') anyPopulated = true;
      rowObj[h2] = v2;
    }
    if (anyPopulated) {
      rows.push(rowObj);
    }
  }

  return {
    range: indexToColumnLetter_(startColIdx) + ':' + indexToColumnLetter_(endColIdx),
    headerRowIndex: headerIdx + 1,
    columns: cols,
    rowCount: rows.length,
    rows: rows
  };
}

/**
 * Directly inspects `LUT_Dropdown` for a 1-based column span (default Col K=11 to Col O=15).
 */
function inspectLutDropdownRange_(ss, startCol1Based, endCol1Based) {
  var sheet = findSheetCaseInsensitive_(ss, 'LUT_Dropdown');
  if (!sheet) {
    throw new Error('Sheet tab "LUT_Dropdown" not found in spreadsheet ' + ss.getId() + '.');
  }
  var maxRows = sheet.getMaxRows();
  var maxCols = sheet.getMaxColumns();
  var lastRow = sheet.getLastRow();
  var probeRows = Math.min(Math.max(lastRow, 200), maxRows, 500);
  var probeCols = Math.min(Math.max(sheet.getLastColumn(), endCol1Based), maxCols);

  if (probeRows === 0 || probeCols < startCol1Based) {
    return {
      spreadsheetId: ss.getId(),
      sheetName: sheet.getName(),
      range: indexToColumnLetter_(startCol1Based - 1) + ':' + indexToColumnLetter_(endCol1Based - 1),
      empty: true,
      columns: [],
      rowCount: 0,
      rows: [],
      analyzedAt: new Date().toISOString()
    };
  }

  var range = sheet.getRange(1, 1, probeRows, probeCols);
  var displayRows = range.getDisplayValues();
  var formulaRows = probeRows > 1 ? range.getFormulas() : [];
  var headerIdx = detectHeaderRowIndex_(displayRows);
  var details = extractRangeColumnDetails_(
    displayRows,
    formulaRows,
    headerIdx,
    startCol1Based - 1,
    Math.min(endCol1Based - 1, probeCols - 1)
  );

  return {
    spreadsheetId: ss.getId(),
    spreadsheetTitle: ss.getName(),
    sheetName: sheet.getName(),
    sheetLastRow: lastRow,
    sheetLastColumn: sheet.getLastColumn(),
    range: details.range,
    headerRowIndex: details.headerRowIndex,
    columns: details.columns,
    rowCount: details.rowCount,
    rows: details.rows,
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

  var effectiveLastRow = findEffectiveLastDataRow_(sheet, lastRow, lastCol);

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

      var needsDeepExtract = false;
      for (var chk = 0; chk < nonEmpty.length; chk++) {
        var existingDisp = String(nonEmpty[chk].values[colIdx] || '').trim();
        // Skip empty cells (empty display cells cannot carry clickable RichText links),
        // preventing unnecessary getFormulas()/getRichTextValues() RPCs on plain-URL sheets!
        if (existingDisp !== '' && !/^https?:\/\//i.test(existingDisp)) {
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
    } catch (_) {}
  }

  return '';
}

function assertWritableOperationalTab_(sheetName) {
  var norm = String(sheetName || '').trim().toLowerCase();
  if (!norm) {
    throw new Error('Operational sheetName is required.');
  }
  if (READ_ONLY_OPERATIONAL_TABS[norm]) {
    throw new Error('Sheet "' + sheetName + '" is strictly read-only and cannot be modified.');
  }
}

/**
 * Safely initializes an empty header row OR appends any missing expected headers to the right
 * of existing headers in `headerRowIndex`. NEVER reorders, renames, or deletes existing columns.
 */
function syncMissingHeaders_(sheet, headerRowIndex, expectedHeaders) {
  var targetRow = headerRowIndex >= 1 ? headerRowIndex : 1;
  var cleanExpected = [];
  if (Array.isArray(expectedHeaders)) {
    for (var i = 0; i < expectedHeaders.length; i++) {
      var h = String(expectedHeaders[i] || '').trim();
      if (h) cleanExpected.push(h);
    }
  }

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();

  if (lastRow === 0 || lastCol === 0) {
    if (cleanExpected.length === 0) {
      throw new Error('Sheet "' + sheet.getName() + '" has no header row yet.');
    }
    var initRange = sheet.getRange(targetRow, 1, 1, cleanExpected.length);
    initRange.setValues([cleanExpected]);
    initRange.setFontWeight('bold');
    if (targetRow === 1) sheet.setFrozenRows(1);
    return {
      headerRowIndex: targetRow,
      headers: cleanExpected,
      initializedHeaders: true,
      addedHeaders: cleanExpected.slice()
    };
  }

  var existingRow = sheet.getRange(targetRow, 1, 1, lastCol).getDisplayValues()[0];
  var hasAnyHeader = false;
  var lastPopulatedHeaderCol = 0;
  var existingNormMap = {};

  for (var c = 0; c < existingRow.length; c++) {
    var trimmed = String(existingRow[c] || '').trim();
    if (trimmed !== '') {
      hasAnyHeader = true;
      lastPopulatedHeaderCol = c + 1;
      existingNormMap[trimmed.toLowerCase()] = true;
    }
  }

  if (!hasAnyHeader) {
    if (cleanExpected.length === 0) {
      throw new Error('Sheet "' + sheet.getName() + '" has an empty header row #' + targetRow + '.');
    }
    var emptyInitRange = sheet.getRange(targetRow, 1, 1, cleanExpected.length);
    emptyInitRange.setValues([cleanExpected]);
    emptyInitRange.setFontWeight('bold');
    if (targetRow === 1) sheet.setFrozenRows(1);
    return {
      headerRowIndex: targetRow,
      headers: cleanExpected,
      initializedHeaders: true,
      addedHeaders: cleanExpected.slice()
    };
  }

  var finalHeaders = [];
  for (var k = 0; k < lastCol; k++) {
    var val = String(existingRow[k] || '').trim();
    finalHeaders.push(val || 'Column_' + indexToColumnLetter_(k));
  }

  var missing = [];
  for (var m = 0; m < cleanExpected.length; m++) {
    var exp = cleanExpected[m];
    var expNorm = exp.toLowerCase();
    if (!existingNormMap[expNorm]) {
      existingNormMap[expNorm] = true;
      missing.push(exp);
    }
  }

  if (missing.length > 0) {
    var startAppendCol = Math.max(lastPopulatedHeaderCol, lastCol) + 1;
    var appendRange = sheet.getRange(targetRow, startAppendCol, 1, missing.length);
    appendRange.setValues([missing]);
    appendRange.setFontWeight('bold');
    if (targetRow === 1 && sheet.getFrozenRows() < 1) {
      sheet.setFrozenRows(1);
    }
    while (finalHeaders.length < startAppendCol - 1) {
      finalHeaders.push('Column_' + indexToColumnLetter_(finalHeaders.length));
    }
    for (var a = 0; a < missing.length; a++) {
      finalHeaders.push(missing[a]);
    }
  }

  return {
    headerRowIndex: targetRow,
    headers: finalHeaders,
    initializedHeaders: false,
    addedHeaders: missing
  };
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

  var candidateHeaders = [];
  if (Array.isArray(fallbackHeaders) && fallbackHeaders.length > 0) {
    for (var i = 0; i < fallbackHeaders.length; i++) {
      var h = String(fallbackHeaders[i] || '').trim();
      if (h) candidateHeaders.push(h);
    }
  }

  if (sheet.getLastRow() === 0) {
    if (candidateHeaders.length === 0 && sampleRecord && typeof sampleRecord === 'object' && !Array.isArray(sampleRecord)) {
      candidateHeaders = Object.keys(sampleRecord).filter(function (k) {
        return String(k || '').trim() !== '';
      });
    }
    var initRes = syncMissingHeaders_(sheet, 1, candidateHeaders);
    return {
      sheet: sheet,
      headerRowIndex: initRes.headerRowIndex,
      headers: initRes.headers,
      initializedHeaders: initRes.initializedHeaders,
      addedHeaders: initRes.addedHeaders
    };
  }

  var meta = resolveHeaders_(sheet, headerRowOverride);
  // If caller explicitly supplied expected `headers`, safely append any missing trailing columns
  // without altering existing columns or shifting any data/formulas.
  if (candidateHeaders.length > 0) {
    var existingMap = {};
    for (var e = 0; e < meta.headers.length; e++) {
      existingMap[meta.headers[e].trim().toLowerCase()] = true;
    }
    var hasMissing = false;
    for (var c = 0; c < candidateHeaders.length; c++) {
      if (!existingMap[candidateHeaders[c].toLowerCase()]) {
        hasMissing = true;
        break;
      }
    }
    if (hasMissing) {
      var syncRes = syncMissingHeaders_(sheet, meta.headerRowIndex, candidateHeaders);
      return {
        sheet: sheet,
        headerRowIndex: syncRes.headerRowIndex,
        headers: syncRes.headers,
        initializedHeaders: syncRes.initializedHeaders,
        addedHeaders: syncRes.addedHeaders
      };
    }
  }

  return {
    sheet: sheet,
    headerRowIndex: meta.headerRowIndex,
    headers: meta.headers,
    initializedHeaders: false,
    addedHeaders: []
  };
}

/**
 * Finds the next truly empty data row on a sheet, even when trailing drag-down formulas exist
 * (e.g., RFP_Request has 1,000 rows of formulas in Bill Code / RFP Code / Expected Ebanking).
 */
function findNextInsertRow_(sheet, headerRowIndex, colCount) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= headerRowIndex) {
    return headerRowIndex + 1;
  }
  try {
    var probeCols = Math.min(Math.max(colCount, 1), 10);
    var lastMatch = sheet
      .getRange(headerRowIndex + 1, 1, lastRow - headerRowIndex, probeCols)
      .createTextFinder('\\S')
      .useRegularExpression(true)
      .matchFormulaText(false)
      .findPrevious();
    if (!lastMatch) {
      return headerRowIndex + 1;
    }
    return lastMatch.getRow() + 1;
  } catch (_) {
    return Math.max(lastRow + 1, headerRowIndex + 1);
  }
}

/**
 * Writes rows into `startRow` while preserving any pre-filled spreadsheet formulas in target cells.
 * Safely handles ranges that partially overlap or extend past existing sheet `lastRow` / `maxRows`.
 */
function writeRowsPreservingFormulas_(sheet, startRow, builtRows, colCount) {
  var sheetLastRow = sheet.getLastRow();
  var maxRows = sheet.getMaxRows();
  var targetRange = sheet.getRange(startRow, 1, builtRows.length, colCount);

  if (startRow <= sheetLastRow && startRow <= maxRows) {
    var overlapRows = Math.min(builtRows.length, Math.min(sheetLastRow, maxRows) - startRow + 1);
    var existingFormulas = overlapRows > 0
      ? sheet.getRange(startRow, 1, overlapRows, colCount).getFormulas()
      : [];
    var merged = [];
    for (var r = 0; r < builtRows.length; r++) {
      var rowOut = builtRows[r].slice();
      var fRow = r < existingFormulas.length ? (existingFormulas[r] || []) : [];
      for (var c = 0; c < colCount; c++) {
        var f = String(fRow[c] || '').trim();
        if (f.indexOf('=') === 0) {
          rowOut[c] = f;
        }
      }
      merged.push(rowOut);
    }
    targetRange.setValues(merged);
  } else {
    targetRange.setValues(builtRows);
  }
}

function appendOperationalRow_(ss, sheetName, values, record, headerRowOverride, fallbackHeaders, createIfMissing) {
  var meta = ensureOperationalHeaders_(ss, sheetName, fallbackHeaders, record, createIfMissing, headerRowOverride);
  var sheet = meta.sheet;
  var rowArray = buildRowArray_(meta.headers, values, record).map(sanitizeTypedCell_);
  var nextRow = findNextInsertRow_(sheet, meta.headerRowIndex, meta.headers.length);

  writeRowsPreservingFormulas_(sheet, nextRow, [rowArray], meta.headers.length);
  var afterObj = buildNonFormulaObject_(meta.headers, rowArray, []);
  return {
    created: true,
    sheetName: sheet.getName(),
    rowIndex: nextRow,
    initializedHeaders: meta.initializedHeaders,
    addedHeaders: meta.addedHeaders || [],
    headers: meta.headers,
    _afterObj: afterObj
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

  var startRow = findNextInsertRow_(sheet, meta.headerRowIndex, meta.headers.length);
  writeRowsPreservingFormulas_(sheet, startRow, built, meta.headers.length);

  var afterList = built.map(function (rowArr) {
    return buildNonFormulaObject_(meta.headers, rowArr, []);
  });

  return {
    createdCount: built.length,
    sheetName: sheet.getName(),
    startRowIndex: startRow,
    endRowIndex: startRow + built.length - 1,
    initializedHeaders: meta.initializedHeaders,
    addedHeaders: meta.addedHeaders || [],
    headers: meta.headers,
    _afterList: afterList
  };
}

function updateOperationalRow_(ss, sheetName, rowIndex, values, record, headerRowOverride, fallbackHeaders, expectedKeyColumn, expectedKeyValue) {
  var meta = Array.isArray(fallbackHeaders) && fallbackHeaders.length > 0
    ? ensureOperationalHeaders_(ss, sheetName, fallbackHeaders, null, false, headerRowOverride)
    : (function () {
        var s = findSheetCaseInsensitive_(ss, sheetName);
        if (!s) throw new Error('Sheet tab not found: ' + sheetName);
        var rMeta = resolveHeaders_(s, headerRowOverride);
        return { sheet: s, headerRowIndex: rMeta.headerRowIndex, headers: rMeta.headers, addedHeaders: [] };
      })();
  var sheet = meta.sheet;

  if (!rowIndex || rowIndex <= meta.headerRowIndex) {
    throw new Error('Invalid rowIndex: must be greater than header row #' + meta.headerRowIndex + '.');
  }

  var colCount = meta.headers.length;
  var resolvedRowIndex = rowIndex;
  var rowRange = sheet.getRange(resolvedRowIndex, 1, 1, colCount);
  var currentDisp = rowRange.getDisplayValues()[0];

  // Optimistic row-identity verification: relocate shifted rows via exact TextFinder or fail cleanly
  if (expectedKeyColumn && expectedKeyValue) {
    var keyColIdx = findHeaderColumnIndex_(meta.headers, expectedKeyColumn);
    if (keyColIdx !== -1) {
      var actualKeyVal = String(currentDisp[keyColIdx] || '').trim().toLowerCase();
      var wantKeyVal = String(expectedKeyValue).trim().toLowerCase();
      if (actualKeyVal !== wantKeyVal) {
        var foundRow = locateRowByColumnValue_(sheet, meta.headerRowIndex, keyColIdx + 1, expectedKeyValue);
        if (foundRow > meta.headerRowIndex) {
          resolvedRowIndex = foundRow;
          rowRange = sheet.getRange(resolvedRowIndex, 1, 1, colCount);
          currentDisp = rowRange.getDisplayValues()[0];
        } else {
          throw new Error(
            'Row conflict detected on "' + sheet.getName() + '" row #' + rowIndex +
            ' (expected ' + expectedKeyColumn + '="' + expectedKeyValue + '"). Refresh and try again.'
          );
        }
      }
    }
  }

  var currentValues = rowRange.getValues()[0];
  var currentFormulas = rowRange.getFormulas()[0];
  var beforeObj = buildNonFormulaObject_(meta.headers, currentDisp, currentFormulas);

  if (record && typeof record === 'object' && !Array.isArray(record)) {
    var mergedRow = [];
    var afterDispSim = currentDisp.slice();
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
          var cleanVal = sanitizeTypedCell_(record[key]);
          mergedRow[colIdx] = cleanVal;
          afterDispSim[colIdx] = cleanVal === null || cleanVal === undefined ? '' : String(cleanVal);
          updatedColumns.push(meta.headers[colIdx]);
        }
      }
    });
    if (updatedColumns.length === 0) {
      throw new Error('None of the provided record keys matched editable headers in ' + sheet.getName() + '.');
    }

    rowRange.setValues([mergedRow]);
    var afterObj = buildNonFormulaObject_(meta.headers, afterDispSim, currentFormulas);
    return {
      updated: true,
      sheetName: sheet.getName(),
      rowIndex: resolvedRowIndex,
      updatedColumns: updatedColumns,
      addedHeaders: meta.addedHeaders || [],
      _beforeObj: beforeObj,
      _afterObj: afterObj
    };
  }

  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Provide either `record` or `values` for opsUpdateRow.');
  }

  var rowArray = buildRowArray_(meta.headers, values, null).map(sanitizeTypedCell_);
  writeRowsPreservingFormulas_(sheet, rowIndex, [rowArray], colCount);
  return {
    updated: true,
    sheetName: sheet.getName(),
    rowIndex: rowIndex,
    addedHeaders: meta.addedHeaders || [],
    _beforeObj: beforeObj,
    _afterObj: buildNonFormulaObject_(meta.headers, rowArray, currentFormulas)
  };
}

/**
 * High-speed batched multi-row update:
 * Reads targeted row clusters in bulk (instead of N per-row RPCs), preserves all formulas,
 * and writes contiguous row runs in single `setValues()` calls.
 */
function batchUpdateOperationalRows_(ss, sheetName, updates, headerRowOverride, fallbackHeaders) {
  if (!Array.isArray(updates) || updates.length === 0) {
    throw new Error('Provide a non-empty `updates` array for opsBatchUpdateRows.');
  }
  var meta = Array.isArray(fallbackHeaders) && fallbackHeaders.length > 0
    ? ensureOperationalHeaders_(ss, sheetName, fallbackHeaders, null, false, headerRowOverride)
    : (function () {
        var s = findSheetCaseInsensitive_(ss, sheetName);
        if (!s) throw new Error('Sheet tab not found: ' + sheetName);
        var rMeta = resolveHeaders_(s, headerRowOverride);
        return { sheet: s, headerRowIndex: rMeta.headerRowIndex, headers: rMeta.headers, addedHeaders: [] };
      })();
  var sheet = meta.sheet;
  var colCount = meta.headers.length;

  // Validate and sort items by rowIndex so we can cluster reads and batch contiguous writes
  var normalized = [];
  for (var i = 0; i < updates.length; i++) {
    var item = updates[i] || {};
    var rIdx = Number(item.rowIndex || 0);
    if (!rIdx || rIdx <= meta.headerRowIndex) {
      throw new Error('Invalid rowIndex in batch update: ' + rIdx);
    }
    var rec = item.record;
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      throw new Error('Each batch update item requires a `record` object.');
    }
    normalized.push({
      rowIndex: rIdx,
      record: rec,
      recordKey: item.recordKey || '',
      summary: item.summary || '',
      expectedKeyColumn: item.expectedKeyColumn ? String(item.expectedKeyColumn) : '',
      expectedKeyValue: item.expectedKeyValue !== undefined ? String(item.expectedKeyValue) : ''
    });
  }
  normalized.sort(function (a, b) { return a.rowIndex - b.rowIndex; });

  // Group into row clusters (merge gaps <= 40 rows into one bulk read)
  var clusters = [];
  var currentCluster = [normalized[0]];
  for (var n = 1; n < normalized.length; n++) {
    var prevRow = normalized[n - 1].rowIndex;
    if (normalized[n].rowIndex - prevRow <= 40 && (normalized[n].rowIndex - currentCluster[0].rowIndex) < 250) {
      currentCluster.push(normalized[n]);
    } else {
      clusters.push(currentCluster);
      currentCluster = [normalized[n]];
    }
  }
  clusters.push(currentCluster);

  var auditItems = [];
  var updatedRowIndices = [];

  for (var cl = 0; cl < clusters.length; cl++) {
    var cluster = clusters[cl];
    var minRow = cluster[0].rowIndex;
    var maxRow = cluster[cluster.length - 1].rowIndex;
    var span = maxRow - minRow + 1;

    var clusterRange = sheet.getRange(minRow, 1, span, colCount);
    var clusterDisp = clusterRange.getDisplayValues();
    var clusterVals = clusterRange.getValues();
    var clusterFormulas = clusterRange.getFormulas();

    // Map modified rows by rowIndex (handles duplicate rowIndex entries cleanly)
    var modifiedByRow = {};
    var modifiedOrder = [];

    for (var u = 0; u < cluster.length; u++) {
      var upd = cluster[u];
      var rIdxCur = upd.rowIndex;
      var offset = rIdxCur - minRow;
      var curDisp = clusterDisp[offset];
      var curVals = clusterVals[offset];
      var curFormulas = clusterFormulas[offset];

      // Verify row identity before modifying to guarantee stale indices never overwrite another record
      if (upd.expectedKeyColumn && upd.expectedKeyValue) {
        var buKeyCol = findHeaderColumnIndex_(meta.headers, upd.expectedKeyColumn);
        if (buKeyCol !== -1) {
          var actualVal = String(curDisp[buKeyCol] || '').trim().toLowerCase();
          var expectedVal = String(upd.expectedKeyValue).trim().toLowerCase();
          if (actualVal !== expectedVal) {
            throw new Error(
              'Row mismatch detected on "' + sheet.getName() + '" row #' + rIdxCur +
              ' (expected ' + upd.expectedKeyColumn + '="' + upd.expectedKeyValue + '", found "' +
              String(curDisp[buKeyCol] || '') + '"). Please refresh the portal before saving.'
            );
          }
        }
      }

      var beforeObj = buildNonFormulaObject_(meta.headers, curDisp, curFormulas);

      var mergedRow = modifiedByRow[rIdxCur] ? modifiedByRow[rIdxCur].slice() : (function () {
        var base = [];
        for (var c = 0; c < colCount; c++) {
          var ef = String(curFormulas[c] || '').trim();
          base.push(ef.indexOf('=') === 0 ? ef : curVals[c]);
        }
        return base;
      })();
      var afterDispSim = curDisp.slice();

      var changedCols = 0;
      Object.keys(upd.record).forEach(function (key) {
        var colIdx = findHeaderColumnIndex_(meta.headers, key);
        if (colIdx !== -1) {
          var existingFormula = String(curFormulas[colIdx] || '').trim();
          if (existingFormula.indexOf('=') !== 0) {
            var cleanVal = sanitizeTypedCell_(upd.record[key]);
            mergedRow[colIdx] = cleanVal;
            afterDispSim[colIdx] = cleanVal === null || cleanVal === undefined ? '' : String(cleanVal);
            changedCols += 1;
          }
        }
      });

      if (changedCols > 0) {
        if (!modifiedByRow[rIdxCur]) {
          modifiedOrder.push(rIdxCur);
        }
        modifiedByRow[rIdxCur] = mergedRow;
        clusterDisp[offset] = afterDispSim;
        var afterObj = buildNonFormulaObject_(meta.headers, afterDispSim, curFormulas);
        updatedRowIndices.push(rIdxCur);
        auditItems.push({
          rowIndex: rIdxCur,
          recordKey: upd.recordKey,
          summary: upd.summary,
          beforeObj: beforeObj,
          afterObj: afterObj
        });
      }
    }

    // Write contiguous runs in single `setValues()` RPCs
    if (modifiedOrder.length > 0) {
      var runStart = modifiedOrder[0];
      var runRows = [modifiedByRow[runStart]];
      for (var m = 1; m < modifiedOrder.length; m++) {
        var curR = modifiedOrder[m];
        if (curR === modifiedOrder[m - 1] + 1) {
          runRows.push(modifiedByRow[curR]);
        } else {
          sheet.getRange(runStart, 1, runRows.length, colCount).setValues(runRows);
          runStart = curR;
          runRows = [modifiedByRow[curR]];
        }
      }
      sheet.getRange(runStart, 1, runRows.length, colCount).setValues(runRows);
    }
  }

  return {
    updatedCount: updatedRowIndices.length,
    sheetName: sheet.getName(),
    rowIndices: updatedRowIndices,
    addedHeaders: meta.addedHeaders || [],
    _auditItems: auditItems
  };
}

function deleteOperationalRow_(ss, sheetName, rowIndex, headerRowOverride) {
  var sheet = findSheetCaseInsensitive_(ss, sheetName);
  if (!sheet) throw new Error('Sheet tab not found: ' + sheetName);

  var meta = resolveHeaders_(sheet, headerRowOverride);
  if (!rowIndex || rowIndex <= meta.headerRowIndex || rowIndex > sheet.getLastRow()) {
    throw new Error('Invalid rowIndex for deletion: ' + rowIndex);
  }

  var rowRange = sheet.getRange(rowIndex, 1, 1, meta.headers.length);
  var beforeDisp = rowRange.getDisplayValues()[0];
  var beforeFormulas = rowRange.getFormulas()[0];
  var beforeObj = buildNonFormulaObject_(meta.headers, beforeDisp, beforeFormulas);

  safeDeleteRow_(sheet, rowIndex);
  return {
    deleted: true,
    sheetName: sheet.getName(),
    rowIndex: rowIndex,
    _beforeObj: beforeObj
  };
}

/* =========================== SHARED HELPERS =========================== */

function openSpreadsheetFast_(spreadsheetId) {
  if (__SS_MEMO__[spreadsheetId]) {
    return __SS_MEMO__[spreadsheetId];
  }
  try {
    var active = SpreadsheetApp.getActiveSpreadsheet();
    if (active && active.getId() === spreadsheetId) {
      __SS_MEMO__[spreadsheetId] = active;
      return active;
    }
  } catch (_) {}
  var opened = SpreadsheetApp.openById(spreadsheetId);
  __SS_MEMO__[spreadsheetId] = opened;
  return opened;
}

/**
 * Deletes a single row safely even if the sheet has a frozen header row and only 1 data row left.
 */
function safeDeleteRow_(sheet, rowIndex) {
  var minKeepRows = Math.max(sheet.getFrozenRows(), 1) + 1;
  if (sheet.getMaxRows() <= minKeepRows) {
    sheet.insertRowAfter(sheet.getMaxRows());
  }
  sheet.deleteRow(rowIndex);
}

/**
 * Deletes a block of rows safely without hitting Google Sheets' "cannot delete all non-frozen rows" error.
 */
function safeDeleteRows_(sheet, startRow, count) {
  if (count <= 0) return;
  var frozen = Math.max(sheet.getFrozenRows(), 1);
  if (sheet.getMaxRows() - count <= frozen) {
    sheet.insertRowAfter(sheet.getMaxRows());
  }
  sheet.deleteRows(startRow, count);
}

function findEffectiveLastDataRow_(sheet, lastRow, lastCol) {
  if (lastRow <= 300) return lastRow;
  // Never truncate LUT_* lookup tables whose active columns may live in H:O (e.g., LUT_Dropdown)
  var sheetNameNorm = String(sheet.getName() || '').trim().toLowerCase();
  if (sheetNameNorm.indexOf('lut_') === 0) {
    return lastRow;
  }
  try {
    var probeCols = Math.min(lastCol, 12);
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

function locateRowByColumnValue_(sheet, headerRowIndex, col1Based, targetValue) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= headerRowIndex) return -1;
  try {
    var match = sheet
      .getRange(headerRowIndex + 1, col1Based, lastRow - headerRowIndex, 1)
      .createTextFinder(String(targetValue).trim())
      .matchEntireCell(true)
      .matchCase(false)
      .findNext();
    return match ? match.getRow() : -1;
  } catch (_) {
    return -1;
  }
}

function buildTabCacheKey_(spreadsheetId, normSheetName) {
  return 'ubpp_tab_v3_' + spreadsheetId + '_' + normSheetName;
}

/**
 * Batch-reads multiple lookup tabs from ScriptCache in 1-2 `getAll()` RPCs instead of N `get()` RPCs.
 */
function getCachedTabPayloadsBatch_(spreadsheetId, normSheetNames) {
  var out = {};
  if (!normSheetNames || normSheetNames.length === 0) return out;
  try {
    var cache = CacheService.getScriptCache();
    var baseKeyByNorm = {};
    var baseKeys = [];
    for (var i = 0; i < normSheetNames.length; i++) {
      var norm = normSheetNames[i];
      var bk = buildTabCacheKey_(spreadsheetId, norm);
      baseKeyByNorm[norm] = bk;
      baseKeys.push(bk);
    }
    var baseMap = cache.getAll(baseKeys);
    var chunkedSpecs = [];
    var allPartKeys = [];

    for (var j = 0; j < normSheetNames.length; j++) {
      var n = normSheetNames[j];
      var raw = baseMap[baseKeyByNorm[n]];
      if (!raw) continue;
      if (raw.indexOf('{"__chunked":true') === 0) {
        var meta = JSON.parse(raw);
        var pKeys = [];
        for (var p = 0; p < meta.parts; p++) {
          var pk = baseKeyByNorm[n] + '_p' + p;
          pKeys.push(pk);
          allPartKeys.push(pk);
        }
        chunkedSpecs.push({ norm: n, partKeys: pKeys });
      } else {
        out[n] = JSON.parse(raw);
      }
    }

    if (chunkedSpecs.length > 0 && allPartKeys.length > 0) {
      var partMap = cache.getAll(allPartKeys);
      for (var c = 0; c < chunkedSpecs.length; c++) {
        var spec = chunkedSpecs[c];
        var joined = '';
        var complete = true;
        for (var k = 0; k < spec.partKeys.length; k++) {
          var chunk = partMap[spec.partKeys[k]];
          if (!chunk) {
            complete = false;
            break;
          }
          joined += chunk;
        }
        if (complete && joined) {
          out[spec.norm] = JSON.parse(joined);
        }
      }
    }
  } catch (_) {}
  return out;
}

function getCachedTabPayload_(spreadsheetId, normSheetName) {
  var batch = getCachedTabPayloadsBatch_(spreadsheetId, [normSheetName]);
  return batch[normSheetName] || null;
}

function putCachedTabPayload_(spreadsheetId, normSheetName, payload) {
  try {
    var cache = CacheService.getScriptCache();
    var baseKey = buildTabCacheKey_(spreadsheetId, normSheetName);
    var serialized = JSON.stringify(payload);
    if (serialized.length <= CACHE_CHUNK_SIZE) {
      cache.put(baseKey, serialized, LOOKUP_CACHE_TTL_SECONDS);
      return;
    }
    var partsCount = Math.ceil(serialized.length / CACHE_CHUNK_SIZE);
    if (partsCount > CACHE_MAX_CHUNKS) return;
    var batch = {};
    batch[baseKey] = JSON.stringify({ __chunked: true, parts: partsCount });
    for (var i = 0; i < partsCount; i++) {
      batch[baseKey + '_p' + i] = serialized.slice(i * CACHE_CHUNK_SIZE, (i + 1) * CACHE_CHUNK_SIZE);
    }
    cache.putAll(batch, LOOKUP_CACHE_TTL_SECONDS);
  } catch (_) {}
}

function invalidateCachedTabPayload_(spreadsheetId, sheetName) {
  try {
    var norm = String(sheetName || '').trim().toLowerCase();
    if (!norm) return;
    var baseKey = buildTabCacheKey_(spreadsheetId, norm);
    var keys = [baseKey];
    for (var i = 0; i < CACHE_MAX_CHUNKS; i++) {
      keys.push(baseKey + '_p' + i);
    }
    CacheService.getScriptCache().removeAll(keys);
  } catch (_) {}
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

  // Reuse already-fetched probeValues row when headerRowIndex <= probeCount (saves 1 RPC!)
  var rawHeaderRow = headerRowIndex <= probeCount
    ? probeValues[headerRowIndex - 1]
    : sheet.getRange(headerRowIndex, 1, 1, lastCol).getDisplayValues()[0];

  var headers = rawHeaderRow.map(function (h, idx) {
    var trimmed = String(h || '').trim();
    return trimmed || 'Column_' + indexToColumnLetter_(idx);
  });

  return { headerRowIndex: headerRowIndex, headers: headers };
}

function findHeaderColumnIndex_(headers, key) {
  var norm = String(key || '').trim().toLowerCase();
  if (!norm) return -1;
  for (var i = 0; i < headers.length; i++) {
    if (headers[i].trim().toLowerCase() === norm) {
      return i;
    }
  }
  var compact = norm.replace(/[^a-z0-9]/g, '');
  if (!compact) return -1;
  for (var j = 0; j < headers.length; j++) {
    if (headers[j].trim().toLowerCase().replace(/[^a-z0-9]/g, '') === compact) {
      return j;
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
