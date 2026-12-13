/**
 * Utility Bills Processing Portal — Unified Google Apps Script Bridge (v2.10.0)
 *
 * Single Web App deployment serving THREE strictly isolated Google Spreadsheets:
 *   1. User & Permissions DB:   1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY
 *        Tabs: Users, AccessLevelDefaults
 *        Actions: syncAll, inspect, initialize, readUsers, createUser, updateUser,
 *                 deleteUser, readAccessDefaults, writeAccessDefaults
 *
 *   2. Operational Billing DB:  1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc
 *        Focus Tabs: For_Process (READ-ONLY), SOA, Online_Payment, RFP_Request, CV_OR,
 *                    Migrated_Bills_2026, IR_SiteSub, LUT_*
 *        Actions: opsInspect (whole workbook),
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
 *   - Server-side read-only guard on `For_Process`, `Migrated_Bills_2026`, `IR_SiteSub`, and all `LUT_*`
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
var LEGACY_MIGRATION_SPREADSHEET_ID = '1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc';
var PRF_TAGGING_SPREADSHEET_ID = '1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI'; // STRICTLY READ-ONLY (Inbound Compatibility Adapter)
var PRF_OUTBOUND_FEED_SHEET = 'PRF_Outbound_Feed';
var ONLINE_REPLENISHMENT_SHEET = 'Online_Replenishment';

var PRF_OUTBOUND_FEED_HEADERS = [
  'Account Number',
  'Year',
  'Month',
  'Helper',
  'Account Status',
  'Site',
  'Developer',
  'Type',
  'Date Submitted',
  'Link',
  'View',
  'Date From',
  'Date To',
  'Due Date',
  'Consumption',
  'Pay Type',
  'RFP No',
  'RFP Date',
  'RFP Amount',
  'RFP Status',
  'RFP Cancel',
  'CV Helper',
  'CV Date',
  'Payment Date',
  'Expected PRF Replenish',
  'Duplicate_Checker'
];

var ONLINE_REPLENISHMENT_HEADERS = [
  'RfpKey',
  'Developer',
  'RFP No',
  'RFP Date',
  'AccountCount',
  'CoveredLines',
  'RfpTotalAmount',
  'OnlinePaidPrincipal',
  'OnlinePaidFees',
  'VarianceAmount',
  'CheckStatus',
  'ReplenishmentStatus',
  'DateReplenished',
  'ExpectedDate',
  'SyncSource',
  'Remarks',
  'UpdatedAt'
];

var DEFAULT_USERS_SHEET = 'Users';
var DEFAULTS_SHEET = 'AccessLevelDefaults';
var AUDIT_LOG_SHEET = 'Audit_Change_Log';
var MIGRATED_ARCHIVE_SHEET = 'Migrated_Bills_2026';
var LEGACY_MIGRATED_ARCHIVE_ALIAS = 'Migrated_Bills_2025';
var MIGRATION_STAGE_BILLS_SHEET = '_Stage_Migrated_Bills';
var MIGRATION_AUDIT_REVIEW_SHEET = '_Migration_Audit_Review';
var TRANSITORY_SOA_SHEET = '_Transitory_SOA';
var TRANSITORY_ONLINE_SHEET = '_Transitory_Online_Payment';
var TRANSITORY_RFP_SHEET = '_Transitory_RFP_Request';
var WIPEABLE_TEST_TABS = {
  soa: 'SOA',
  online_payment: 'Online_Payment',
  rfp_request: 'RFP_Request',
  cv_or: 'CV_OR'
};
var DEFAULT_BILLING_FOCUS_TABS = ['For_Process', 'SOA'];

var MIGRATED_ARCHIVE_HEADERS = [
  'Legacy Row',
  'Migration Status',
  'Fee Allocation Mode',
  'CV Match Quality',
  'Migration Notes',
  'Reference ID',
  'Account No',
  'Year',
  'Month',
  'Transaction Type',
  'Biller',
  'Site',
  'Developer',
  'Date Submitted',
  'Date From',
  'Date To',
  'Due Date',
  'Consumption',
  'Amount',
  'Link',
  'Pay Type',
  'RFP No',
  'RFP Date',
  'RFP Amount',
  'RFP Status',
  'RFP Cancel',
  'Expected Ebanking',
  'CV Number',
  'CV Date',
  'Date Received',
  'Payment Date',
  'OR Summary',
  'OR Count',
  'Receipt Types'
];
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
  lut_accntstatus: true,
  lut_billers: true,
  lut_sites: true,
  lut_dropdown: true,
  migrated_bills_2026: true,
  migrated_bills_2025: true,
  ir_sitesub: true
};

var READ_ONLY_OPERATIONAL_TABS = {
  for_process: true,
  migrated_bills_2026: true,
  migrated_bills_2025: true,
  lut_sites: true,
  lut_dropdown: true,
  ir_sitesub: true
};

var LUT_BILLERS_HEADERS = [
  'BillerID',
  'BillerCode',
  'BillerName',
  'LegalPayeeName',
  'UtilityType',
  'DefaultPayType',
  'DefaultRfpFormat',
  'Aliases',
  'PaymentNotes',
  'Status',
  'UpdatedAt',
  'UpdatedBy'
];

var LUT_ACCNTS_HEADERS = [
  'Date',
  'AccntID',
  'Type',
  'Group',
  'Area',
  'Site',
  'SME Type',
  'Biller',
  'Modifier',
  'AccountRef',
  'AccountNo',
  'AccountNoAlt',
  'Status',
  'User'
];

var LUT_ACCNT_USAGE_HEADERS = [
  'Date',
  'Account ID',
  'AccountNo',
  'Used For',
  'Location'
];

var LUT_ACCNT_STATUS_HEADERS = [
  'Date',
  'AccountNo',
  'Status',
  'AccntID',
  'Remarks',
  'User'
];

var ACCOUNT_MIGRATION_STAGE_TABS = {
  billers: '_Stage_LUT_Billers',
  accounts: '_Stage_LUT_Accnts',
  usage: '_Stage_LUT_AccntUsage',
  status: '_Stage_LUT_AccntStatus'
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
  ['administrator', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,online_pay_prf_sync,invoice_approval,rfp_create,rfp_cv_view,rfp_cv_record,rfp_cancel,rfp_or_view_encode,online_replenishment,online_replenishment_tag,rfp_cancelled_view,reports,account_ledger,accounts_manage,billers_view,billers_manage,legacy_cutover,audit_reports,audit_revert,admin_users,admin_roles,meter_validation,tariff_computation'],
  ['sub_administrator', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,online_pay_prf_sync,invoice_approval,rfp_create,rfp_cv_view,rfp_cv_record,rfp_cancel,rfp_or_view_encode,online_replenishment,online_replenishment_tag,rfp_cancelled_view,reports,account_ledger,accounts_manage,billers_view,billers_manage,legacy_cutover,audit_reports,audit_revert,admin_users,admin_roles,meter_validation,tariff_computation'],
  ['supervisor', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,online_pay_prf_sync,invoice_approval,rfp_create,rfp_cv_view,rfp_cv_record,rfp_cancel,rfp_or_view_encode,online_replenishment,online_replenishment_tag,rfp_cancelled_view,reports,account_ledger,accounts_manage,billers_view,billers_manage,audit_reports,meter_validation,tariff_computation'],
  ['processor', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,reports,account_ledger,billers_view,meter_validation,tariff_computation'],
  ['viewer', 'soa_directory,rfp_cv_view,rfp_cancelled_view,reports,account_ledger,billers_view,audit_reports']
];

var READ_ONLY_ACTIONS = {
  syncAll: true,
  inspect: true,
  readUsers: true,
  readAccessDefaults: true,
  opsInspect: true,
  opsInspectLegacySource: true,
  opsInspectAccountMigration: true,
  opsReadPrfInboundBridge: true,
  opsReadTransitorySandbox: true,
  opsReadSheet: true,
  opsReadMultiple: true,
  auditReadLogs: true
};

var BILLING_ACTIONS = {
  opsInspect: true,
  opsInspectLegacySource: true,
  opsInspectAccountMigration: true,
  opsReadPrfInboundBridge: true,
  opsSyncPrfOutboundFeed: true,
  opsUpsertOnlineReplenishment: true,
  opsStageAccountMigration: true,
  opsCommitAccountMigration: true,
  opsClearAccountMigrationStage: true,
  opsRunLegacyMigrationDryRun: true,
  opsCommitLegacyMigration: true,
  opsClearMigratedArchive: true,
  opsWipeOperationalTestData: true,
  opsReadTransitorySandbox: true,
  opsStageTransitorySandbox: true,
  opsClearTransitorySandbox: true,
  opsPromoteTransitoryToLive: true,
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
 * STAGE 1 (READ-ONLY): Inspects the legacy 2026 source workbook (1gXmy...Ysc) —
 * visible vs. hidden columns, filler/formula columns, RFP_Request non-SOA fee candidates,
 * CV_OR duplicate/conflict stats, and Data base monthly summary structure.
 */
function inspectLegacyMigrationSource() {
  var legacySs = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
  var report = inspectLegacySource_(legacySs);
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/**
 * STAGE 2 (DRY-RUN STAGING ONLY — ZERO WRITES TO LIVE OR ARCHIVE TABS):
 * Extracts RFP_Request + flattened CV_OR into _Stage_Migrated_Bills and _Migration_Audit_Review.
 * @param {string=} feeMode 'EQUAL_SPLIT' (default) or 'PRIMARY_ACCOUNT'
 */
function runLegacyMigrationDryRun(feeMode) {
  var legacySs = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
  var billingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var result = runLegacyMigrationDryRun_(legacySs, billingSs, {
    feeAllocationMode: feeMode || 'EQUAL_SPLIT'
  });
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * STAGE 4 (ATOMIC COMMIT WITH AUTO-ROLLBACK):
 * Promotes verified _Stage_Migrated_Bills into Migrated_Bills_2026. On any failure or row
 * mismatch, automatically clears partial writes from Migrated_Bills_2026 while keeping staging intact.
 */
function commitLegacyMigration() {
  var billingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var result = commitLegacyMigration_(billingSs, { actorUsername: 'apps_script_editor', moduleSource: 'migration' });
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * SAFEGUARD (ISOLATED EMERGENCY WIPE):
 * Clears ALL data strictly in Migrated_Bills_2026 (never deletes the tab, never touches live
 * operational tabs or LUT_Accnts), invalidates lookup cache, and records an audit entry.
 * @param {boolean=} includeStaging Also clears/removes _Stage_Migrated_Bills & _Migration_Audit_Review
 */
function clearMigratedArchiveSafe(includeStaging) {
  var billingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  var result = clearMigratedArchiveSafe_(billingSs, Boolean(includeStaging), {
    actorUsername: 'apps_script_editor',
    moduleSource: 'migration_safeguard'
  });
  Logger.log(JSON.stringify(result, null, 2));
  return result;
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

    if (action === 'opsInspectLegacySource') {
      var legacyGetSs = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectLegacySource_(legacyGetSs) });
    }

    if (action === 'opsInspectAccountMigration') {
      var legacyAccSs = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingAccSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectAccountMigration_(legacyAccSs, billingAccSs) });
    }

    if (action === 'opsReadPrfInboundBridge') {
      var prfSs = openSpreadsheetFast_(PRF_TAGGING_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: readPrfInboundBridge_(prfSs) });
    }

    return jsonResponse_({
      ok: true,
      data: {
        service: 'Utility Bills Processing Portal Unified Sheets Bridge',
        version: '2.10.0',
        userDbSpreadsheetId: USER_DB_SPREADSHEET_ID,
        billingDbSpreadsheetId: BILLING_DB_SPREADSHEET_ID,
        auditLogSpreadsheetId: AUDIT_LOG_SPREADSHEET_ID,
        legacyMigrationSpreadsheetId: LEGACY_MIGRATION_SPREADSHEET_ID,
        usersSheetName: DEFAULT_USERS_SHEET,
        auditLogSheetName: AUDIT_LOG_SHEET,
        migratedArchiveSheetName: MIGRATED_ARCHIVE_SHEET,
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
        supportsAuditRevert: true,
        supportsTransitoryCutover: true,
        supportsTestDataWipe: true,
        supportsLegacyMigration: true,
        supportsIsolatedMigratedWipe: true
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

    case 'opsInspectLegacySource': {
      var legacySsRead = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectLegacySource_(legacySsRead) });
    }

    case 'opsInspectAccountMigration': {
      var legacyAccSsPost = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectAccountMigration_(legacyAccSsPost, ss) });
    }

    case 'opsReadPrfInboundBridge': {
      var prfSsPost = openSpreadsheetFast_(PRF_TAGGING_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: readPrfInboundBridge_(prfSsPost) });
    }

    case 'opsSyncPrfOutboundFeed': {
      var outRes = syncPrfOutboundFeed_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: outRes });
    }

    case 'opsUpsertOnlineReplenishment': {
      var repRes = upsertOnlineReplenishment_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: repRes });
    }

    case 'opsSetMigratedCloseoutStatus': {
      var closeoutRes = setMigratedCloseoutStatus_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: closeoutRes });
    }

    case 'opsRollbackPromotedMigrated': {
      var rollbackRes = rollbackPromotedMigrated_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: rollbackRes });
    }

    case 'opsStageAccountMigration': {
      var stageAccRes = stageAccountMigration_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: stageAccRes });
    }

    case 'opsCommitAccountMigration': {
      var commitPhrase = String(body.confirmPhrase || '').trim().toUpperCase();
      if (commitPhrase !== 'COMMIT ACCOUNTS') {
        throw new Error('Committing Account & Biller migration requires confirmation phrase "COMMIT ACCOUNTS".');
      }
      var commitAccRes = commitAccountMigration_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: commitAccRes });
    }

    case 'opsClearAccountMigrationStage': {
      var clearAccStageRes = clearAccountMigrationStage_(ss, auditMeta);
      return jsonResponse_({ ok: true, data: clearAccStageRes });
    }

    case 'opsRunLegacyMigrationDryRun': {
      var legacySsDry = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var dryRes = runLegacyMigrationDryRun_(legacySsDry, ss, {
        feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT')
      });
      return jsonResponse_({ ok: true, data: dryRes });
    }

    case 'opsCommitLegacyMigration': {
      var commitRes = commitLegacyMigration_(ss, auditMeta);
      return jsonResponse_({ ok: true, data: commitRes });
    }

    case 'opsClearMigratedArchive': {
      var confirmPhrase = String(body.confirmPhrase || '').trim().toUpperCase();
      if (confirmPhrase !== 'CLEAR MIGRATED') {
        throw new Error('Emergency wipe requires explicit confirmation phrase "CLEAR MIGRATED".');
      }
      var clearRes = clearMigratedArchiveSafe_(ss, Boolean(body.includeStaging), auditMeta);
      return jsonResponse_({ ok: true, data: clearRes });
    }

    case 'opsWipeOperationalTestData': {
      var wipePhrase = String(body.confirmPhrase || '').trim().toUpperCase();
      if (wipePhrase !== 'WIPE TEST DATA') {
        throw new Error('Wiping operational test data requires explicit confirmation phrase "WIPE TEST DATA".');
      }
      var wipeRes = wipeOperationalTestDataSafe_(ss, {
        tabs: Array.isArray(body.tabs) ? body.tabs : [],
        includeTransitorySandbox: Boolean(body.includeTransitorySandbox),
        resetPromotedTags: Boolean(body.resetPromotedTags)
      }, auditMeta);
      return jsonResponse_({ ok: true, data: wipeRes });
    }

    case 'opsReadTransitorySandbox': {
      return jsonResponse_({ ok: true, data: readTransitorySandbox_(ss) });
    }

    case 'opsStageTransitorySandbox': {
      var stageRes = stageTransitorySandbox_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: stageRes });
    }

    case 'opsClearTransitorySandbox': {
      var clearSbRes = clearTransitorySandbox_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: clearSbRes });
    }

    case 'opsPromoteTransitoryToLive': {
      var promoteRes = promoteTransitoryToLive_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: promoteRes });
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
      var pruneMode = String(body.mode || 'retention').trim().toLowerCase();
      if (pruneMode === 'all' || pruneMode === 'date_range') {
        var actorRole = String(body.actorRole || '').trim().toLowerCase();
        if (actorRole !== 'administrator') {
          throw new Error('Prune All and Prune Date Range are restricted to Administrator access only.');
        }
        var phrase = String(body.confirmPhrase || '').trim().toUpperCase();
        if (pruneMode === 'all' && phrase !== 'PRUNE ALL') {
          throw new Error('Prune All requires confirmation phrase "PRUNE ALL".');
        }
        if (pruneMode === 'date_range' && phrase !== 'PRUNE RANGE') {
          throw new Error('Prune Date Range requires confirmation phrase "PRUNE RANGE".');
        }
        return jsonResponse_({
          ok: true,
          data: pruneAuditLogsAdvanced_(auditSs, {
            mode: pruneMode,
            fromDate: String(body.fromDate || '').trim(),
            toDate: String(body.toDate || '').trim()
          })
        });
      }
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

/**
 * Admin-only Audit Log Prune (v2.9.3):
 * Supports `mode: 'all'` (deletes all data rows 2..lastRow) and `mode: 'date_range'`
 * (deletes rows whose timestamp falls within inclusive [fromDate, toDate] YYYY-MM-DD in Asia/Manila).
 * Always preserves Row 1 headers.
 */
function pruneAuditLogsAdvanced_(auditSs, opts) {
  var sheet = ensureAuditLogSheet_(auditSs);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return {
      prunedCount: 0,
      remainingCount: 0,
      retentionDays: 0,
      mode: opts.mode,
      prunedAt: new Date().toISOString()
    };
  }

  if (opts.mode === 'all') {
    var totalToDelete = lastRow - 1;
    safeDeleteRows_(sheet, 2, totalToDelete);
    SpreadsheetApp.flush();
    return {
      prunedCount: totalToDelete,
      remainingCount: Math.max(0, sheet.getLastRow() - 1),
      retentionDays: 0,
      mode: 'all',
      prunedAt: new Date().toISOString()
    };
  }

  // mode === 'date_range'
  var fromIso = String(opts.fromDate || '').trim();
  var toIso = String(opts.toDate || '').trim();
  if (!fromIso && !toIso) {
    throw new Error('Provide at least a From Date or To Date for Prune Date Range.');
  }
  var tz = Session.getScriptTimeZone() || 'Asia/Manila';
  var timestamps = sheet.getRange(2, 2, lastRow - 1, 1).getDisplayValues();
  var matchingRows = [];
  for (var i = 0; i < timestamps.length; i++) {
    var rawTs = String(timestamps[i][0] || '').trim();
    if (!rawTs) continue;
    var ms = Date.parse(rawTs);
    if (isNaN(ms)) continue;
    var rowIso = Utilities.formatDate(new Date(ms), tz, 'yyyy-MM-dd');
    if (fromIso && rowIso < fromIso) continue;
    if (toIso && rowIso > toIso) continue;
    matchingRows.push(i + 2);
  }

  // Delete contiguous ranges bottom-up for speed
  var deleted = 0;
  var idx = matchingRows.length - 1;
  while (idx >= 0) {
    var rangeEnd = matchingRows[idx];
    var rangeStart = rangeEnd;
    while (idx > 0 && matchingRows[idx - 1] === rangeStart - 1) {
      idx--;
      rangeStart = matchingRows[idx];
    }
    var count = rangeEnd - rangeStart + 1;
    safeDeleteRows_(sheet, rangeStart, count);
    deleted += count;
    idx--;
  }

  SpreadsheetApp.flush();
  return {
    prunedCount: deleted,
    remainingCount: Math.max(0, sheet.getLastRow() - 1),
    retentionDays: 0,
    mode: 'date_range',
    fromDate: fromIso,
    toDate: toIso,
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

function readOperationalSheet_(ss, sheetName, headerRowOverride, offset, limit, extractLinks) {
  var sheet = findSheetCaseInsensitive_(ss, sheetName);
  if (!sheet && String(sheetName || '').toLowerCase() === MIGRATED_ARCHIVE_SHEET.toLowerCase()) {
    sheet = findSheetCaseInsensitive_(ss, LEGACY_MIGRATED_ARCHIVE_ALIAS);
  }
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

/* ============== LEGACY MIGRATION ENGINE & ISOLATED WIPE SAFEGUARD ============== */

function normalizeMigKey_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findSheetFuzzy_(ss, candidates) {
  var sheets = ss.getSheets();
  for (var c = 0; c < candidates.length; c++) {
    var exact = ss.getSheetByName(candidates[c]);
    if (exact) return exact;
  }
  var normTargets = candidates.map(normalizeMigKey_);
  for (var i = 0; i < sheets.length; i++) {
    var normName = normalizeMigKey_(sheets[i].getName());
    for (var j = 0; j < normTargets.length; j++) {
      if (normName === normTargets[j]) return sheets[i];
    }
  }
  return null;
}

function parseLegacyMoney_(raw) {
  var s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return 0;
  var neg = /^\(.*\)$/.test(s);
  var cleaned = s.replace(/[₱$€,\s()]/g, '');
  var n = Number(cleaned);
  if (!isFinite(n)) return 0;
  return neg ? -Math.abs(n) : n;
}

function formatLegacyMoney_(num) {
  var n = Number(num || 0);
  if (!isFinite(n)) return '0.00';
  return n.toFixed(2);
}

function normalizeLegacyMonth_(raw) {
  var s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  var months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  var asNum = Number(s);
  if (isFinite(asNum) && asNum >= 1 && asNum <= 12 && /^\d{1,2}$/.test(s)) {
    return months[asNum - 1];
  }
  for (var i = 0; i < months.length; i++) {
    var mLow = months[i].toLowerCase();
    if (s === mLow || s === mLow.slice(0, 3) || mLow.indexOf(s) === 0) {
      return months[i];
    }
  }
  return String(raw || '').trim();
}

function normalizeLegacyDateIso_(raw) {
  var s = String(raw || '').trim();
  if (!s || /^(unreadable|not on bill|n\/a|none|-|#n\/a|#ref!|#value!)$/i.test(s)) return '';
  var isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return isoMatch[1] + '-' + ('0' + isoMatch[2]).slice(-2) + '-' + ('0' + isoMatch[3]).slice(-2);
  }
  var mdyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (mdyMatch) {
    var yr = mdyMatch[3].length === 2 ? ('20' + mdyMatch[3]) : mdyMatch[3];
    return yr + '-' + ('0' + mdyMatch[1]).slice(-2) + '-' + ('0' + mdyMatch[2]).slice(-2);
  }
  var parsed = new Date(s);
  if (!isNaN(parsed.getTime()) && parsed.getFullYear() >= 2000 && parsed.getFullYear() <= 2100) {
    return (
      parsed.getFullYear() + '-' +
      ('0' + (parsed.getMonth() + 1)).slice(-2) + '-' +
      ('0' + parsed.getDate()).slice(-2)
    );
  }
  return s;
}

function isLegacyErrorCell_(val) {
  var s = String(val || '').trim();
  return /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|ERROR!|NUM!)$/i.test(s);
}

function cleanLegacyCell_(val) {
  var s = String(val === null || val === undefined ? '' : val).trim();
  if (isLegacyErrorCell_(s)) return '';
  return s;
}

function buildLegacyHeaderMap_(headers, hiddenFlags, preferVisible) {
  var map = {};
  for (var pass = 0; pass < 2; pass++) {
    for (var i = 0; i < headers.length; i++) {
      var isHidden = Boolean(hiddenFlags && hiddenFlags[i]);
      if (preferVisible && pass === 0 && isHidden) continue;
      if (preferVisible && pass === 1 && !isHidden) continue;
      var norm = normalizeMigKey_(headers[i]);
      if (!norm) continue;
      if (map[norm] === undefined) {
        map[norm] = i;
      }
    }
  }
  return map;
}

function pickLegacyColIdx_(headerMap, aliases) {
  for (var i = 0; i < aliases.length; i++) {
    var k = normalizeMigKey_(aliases[i]);
    if (headerMap[k] !== undefined) return headerMap[k];
  }
  return -1;
}

function getLegacyVal_(rowVals, colIdx) {
  if (colIdx < 0 || colIdx >= rowVals.length) return '';
  return cleanLegacyCell_(rowVals[colIdx]);
}

function isLikelyNonSoaFeeRow_(accountNo, txType, biller, rfpNo) {
  var acc = String(accountNo || '').trim();
  var tx = String(txType || '').trim().toLowerCase();
  var bil = String(biller || '').trim().toLowerCase();
  var rfp = String(rfpNo || '').trim();
  if (!rfp) return false;
  var feeRegex = /(transaction\s*fee|transfer\s*fee|recon\s*fee|membership\s*fee|surcharge|penalt|lbc|bank\s*charge|service\s*fee|processing\s*fee|courier|extra\s*charge)/i;
  var accIsBlankOrGeneric = !acc || /^(n\/a|none|-|na|fee|charge|rfp|misc|various|tbd|0+)$/i.test(acc) || feeRegex.test(acc);
  if (accIsBlankOrGeneric) return true;
  if (feeRegex.test(tx) && !/\d{4,}/.test(acc)) return true;
  if (feeRegex.test(bil) && !/\d{4,}/.test(acc)) return true;
  return false;
}

function normalizeLegacyDeveloperCode_(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  var low = s.toLowerCase();
  if (low.indexOf('new apec') !== -1 || low === 'tnadc') return 'TNADC';
  if (low.indexOf('amanaland') !== -1 || low === 'alc') return 'ALC';
  if (low.indexOf('cumberland') !== -1 || low === 'cdc') return 'CDC';
  return s;
}

function normalizeLegacyFeeType_(txType, accountNo, biller) {
  var combined = [txType, accountNo, biller].join(' ').toLowerCase();
  if (/transfer\s*fee/.test(combined)) return 'Transfer Fee';
  if (/transaction\s*fee|convenience\s*fee|bank\s*charge|service\s*fee|processing\s*fee/.test(combined)) return 'Transaction Fee';
  if (/recon\s*fee|reconnection/.test(combined)) return 'Recon Fee';
  if (/membership\s*fee/.test(combined)) return 'Membership Fee';
  if (/surcharge/.test(combined)) return 'Surcharge';
  if (/penalt|late\s*fee/.test(combined)) return 'Penalties';
  if (/lbc|courier|delivery/.test(combined)) return 'LBC';
  if (/sd\s*update|security\s*deposit/.test(combined)) return 'SD Update';
  return 'Transaction Fee';
}

function normalizeRegularLegacyTxType_(rawType) {
  var t = String(rawType || '').trim();
  if (!t) return 'Bills';
  var low = t.toLowerCase();
  // Legacy RFP_Request Col H stores Utility/SME Categories (e.g. Company Use Electricity, Amenity Water, Streetlights)
  if (/(electricity|water|streetlight|amenity|company\s*use|utility|power|bill)/i.test(low)) {
    return 'Bills';
  }
  if (/transfer\s*fee/.test(low)) return 'Transfer Fee';
  if (/transaction\s*fee|convenience\s*fee|bank\s*charge/.test(low)) return 'Transaction Fee';
  if (/recon\s*fee|reconnection/.test(low)) return 'Recon Fee';
  if (/membership\s*fee/.test(low)) return 'Membership Fee';
  if (/surcharge/.test(low)) return 'Surcharge';
  if (/penalt/.test(low)) return 'Penalties';
  if (/lbc|courier/.test(low)) return 'LBC';
  if (/sd\s*update|security\s*deposit/.test(low)) return 'SD Update';
  return 'Bills';
}

function extractLinkColumnUrls_(sheet, startRow, numRows, linkColIdx) {
  var urls = {};
  if (linkColIdx < 0 || numRows <= 0) return urls;
  var colNum = linkColIdx + 1;
  var range = sheet.getRange(startRow, colNum, numRows, 1);
  var dispVals = range.getDisplayValues();
  var needRich = false;
  for (var i = 0; i < dispVals.length; i++) {
    var d = String(dispVals[i][0] || '').trim();
    if (/^https?:\/\//i.test(d)) {
      urls[i] = d;
    } else if (d !== '') {
      needRich = true;
    }
  }
  if (!needRich) return urls;
  var formulas = range.getFormulas();
  var stillNeedRich = false;
  for (var f = 0; f < formulas.length; f++) {
    if (urls[f]) continue;
    var fm = String(formulas[f][0] || '');
    var hMatch = fm.match(/HYPERLINK\(\s*"([^"]+)"/i);
    if (hMatch && /^https?:\/\//i.test(hMatch[1])) {
      urls[f] = hMatch[1];
    } else if (String(dispVals[f][0] || '').trim() !== '') {
      stillNeedRich = true;
    }
  }
  if (stillNeedRich) {
    var richVals = range.getRichTextValues();
    for (var r = 0; r < richVals.length; r++) {
      if (urls[r]) continue;
      var rt = richVals[r][0];
      if (!rt) continue;
      var direct = rt.getLinkUrl();
      if (direct && /^https?:\/\//i.test(direct)) {
        urls[r] = direct;
        continue;
      }
      var runs = rt.getRuns();
      for (var k = 0; k < runs.length; k++) {
        var runUrl = runs[k].getLinkUrl();
        if (runUrl && /^https?:\/\//i.test(runUrl)) {
          urls[r] = runUrl;
          break;
        }
      }
    }
  }
  return urls;
}

function findLegacyEffectiveLastCol_(probeGrid, rawLastCol) {
  var maxCol = Math.min(rawLastCol, 80);
  var eff = 0;
  for (var r = 0; r < probeGrid.length; r++) {
    var row = probeGrid[r] || [];
    for (var c = Math.min(row.length, maxCol) - 1; c >= eff; c--) {
      if (String(row[c] || '').trim() !== '') {
        eff = c + 1;
        break;
      }
    }
  }
  return eff > 0 ? eff : Math.min(rawLastCol, 30);
}

function isLegacyMeaningfulCell_(val) {
  var s = String(val || '').trim();
  if (!s) return false;
  var low = s.toLowerCase();
  if (low === '0' || low === '0.00' || low === 'false' || low === '-' || low === '—') return false;
  if (isLegacyErrorCell_(s)) return false;
  return true;
}

/**
 * Finds the true last populated data row by reading only 1-3 lightweight key columns,
 * trimming tens of thousands of drag-down formula rows (#N/A, 0, FALSE, blanks) in <0.5s.
 */
function findLegacyRealLastRow_(sheet, headerRowNumber, rawLastRow, keyColIndices) {
  var totalDataRows = rawLastRow - headerRowNumber;
  if (totalDataRows <= 0) return headerRowNumber;

  var cols = [];
  var seen = {};
  for (var i = 0; i < (keyColIndices || []).length; i++) {
    var idx = keyColIndices[i];
    if (typeof idx === 'number' && idx >= 0 && !seen[idx]) {
      seen[idx] = true;
      cols.push(idx);
      if (cols.length >= 3) break;
    }
  }
  if (cols.length === 0) cols = [0, 1];

  var highestOffset = -1;
  for (var c = 0; c < cols.length; c++) {
    var colNum = cols[c] + 1;
    var vals = sheet.getRange(headerRowNumber + 1, colNum, totalDataRows, 1).getDisplayValues();
    for (var r = vals.length - 1; r > highestOffset; r--) {
      if (isLegacyMeaningfulCell_(vals[r][0])) {
        highestOffset = r;
        break;
      }
    }
  }
  return highestOffset >= 0 ? (headerRowNumber + 1 + highestOffset) : headerRowNumber;
}

function readHiddenColumnFlagsBounded_(sheet, colCount, shouldCheckHidden) {
  var flags = [];
  var maxHiddenCheck = shouldCheckHidden ? Math.min(colCount, 60) : 0;
  for (var c = 0; c < colCount; c++) {
    flags.push(c < maxHiddenCheck ? sheet.isColumnHiddenByUser(c + 1) : false);
  }
  return flags;
}

/**
 * Stage 1 — Strictly Read-Only Legacy Source Workbook Discovery (Fast RPC Mode).
 */
function inspectLegacySource_(legacySs) {
  var sheets = legacySs.getSheets();
  var tabSummaries = [];
  for (var i = 0; i < sheets.length; i++) {
    var s = sheets[i];
    tabSummaries.push({
      name: s.getName(),
      isHiddenSheet: s.isSheetHidden(),
      maxRows: 0,
      maxCols: 0,
      lastRow: s.getLastRow(),
      lastCol: s.getLastColumn(),
      frozenRows: 0,
      frozenCols: 0
    });
  }

  var rfpSheet = findSheetFuzzy_(legacySs, ['RFP_Request', 'RFP Request', 'RFP']);
  var cvOrSheet = findSheetFuzzy_(legacySs, ['CV_OR', 'CV OR', 'CVOR']);
  var dbSheet = findSheetFuzzy_(legacySs, ['Data base', 'Database', 'Data_base', 'DB']);

  function profileKeySheet_(sheet, label, options) {
    var opts = options || {};
    if (!sheet) {
      return { found: false, label: label };
    }
    var rawLastRow = sheet.getLastRow();
    var rawLastCol = sheet.getLastColumn();
    if (rawLastRow === 0 || rawLastCol === 0) {
      return { found: true, name: sheet.getName(), lastRow: rawLastRow, lastCol: rawLastCol, headers: [], columns: [], sampleRows: [] };
    }
    var probeCols = Math.min(rawLastCol, opts.maxProbeCols || 80);
    var probeRows = Math.min(rawLastRow, 15);
    var probeGrid = sheet.getRange(1, 1, probeRows, probeCols).getDisplayValues();
    var headerRowIdx0 = detectHeaderRowIndex_(probeGrid);
    var headerRowNumber = headerRowIdx0 + 1;
    var effLastCol = findLegacyEffectiveLastCol_(probeGrid, probeCols);
    var headers = (probeGrid[headerRowIdx0] || []).slice(0, effLastCol);
    var dataStartRow = headerRowNumber + 1;

    var hiddenFlags = readHiddenColumnFlagsBounded_(sheet, effLastCol, opts.checkHidden !== false);
    var tempMap = buildLegacyHeaderMap_(headers, hiddenFlags, true);
    var probeKeyCols = opts.keyHeaderCandidates
      ? opts.keyHeaderCandidates.map(function (cands) { return pickLegacyColIdx_(tempMap, cands); })
      : [0, 1];
    var effectiveLastRow = findLegacyRealLastRow_(sheet, headerRowNumber, rawLastRow, probeKeyCols);
    var populatedRowCount = Math.max(0, effectiveLastRow - headerRowNumber);
    var sampleCount = Math.min(populatedRowCount, 60);
    var sampleDisp = sampleCount > 0 ? sheet.getRange(dataStartRow, 1, sampleCount, effLastCol).getDisplayValues() : [];
    var sampleFormulas = (sampleCount > 0 && opts.checkFormulas !== false)
      ? sheet.getRange(dataStartRow, 1, Math.min(sampleCount, 20), effLastCol).getFormulas()
      : [];

    var columns = [];
    var hiddenCount = 0;
    var fillerCount = 0;
    for (var c = 0; c < effLastCol; c++) {
      var isHiddenCol = !!hiddenFlags[c];
      if (isHiddenCol) hiddenCount += 1;
      var headerText = String(headers[c] || '').trim();
      var nonEmpty = 0;
      var errorCount = 0;
      var distinctMap = {};
      var distinctList = [];
      for (var r = 0; r < sampleDisp.length; r++) {
        var cellVal = String(sampleDisp[r][c] || '').trim();
        if (cellVal !== '') {
          nonEmpty += 1;
          if (isLegacyErrorCell_(cellVal)) errorCount += 1;
          if (!distinctMap[cellVal] && distinctList.length < 5) {
            distinctMap[cellVal] = true;
            distinctList.push(cellVal);
          }
        }
      }
      var formulaHits = 0;
      for (var f = 0; f < sampleFormulas.length; f++) {
        if (String(sampleFormulas[f][c] || '').trim().charAt(0) === '=') {
          formulaHits += 1;
        }
      }
      var formulaRate = sampleFormulas.length > 0 ? Math.round((formulaHits / sampleFormulas.length) * 100) : 0;
      var nonEmptyRate = sampleDisp.length > 0 ? Math.round((nonEmpty / sampleDisp.length) * 100) : 0;
      var isLikelyFiller = isHiddenCol || (!headerText && nonEmptyRate < 10) || (headerText === '' && formulaRate >= 80);
      if (isLikelyFiller) fillerCount += 1;

      columns.push({
        colIndex: c + 1,
        colLetter: indexToColumnLetter_(c),
        header: headerText || '(Blank Header)',
        isHiddenColumn: isHiddenCol,
        formulaRatePct: formulaRate,
        nonEmptyRatePct: nonEmptyRate,
        errorCellCountInSample: errorCount,
        isLikelyFiller: isLikelyFiller,
        sampleValues: distinctList
      });
    }

    var previewRows = [];
    for (var p = 0; p < Math.min(sampleDisp.length, 5); p++) {
      var obj = { _row: dataStartRow + p };
      for (var pc = 0; pc < effLastCol; pc++) {
        if (columns[pc].isHiddenColumn) continue;
        var hKey = String(headers[pc] || '').trim() || ('Col_' + indexToColumnLetter_(pc));
        var pv = String(sampleDisp[p][pc] || '').trim();
        if (pv !== '') obj[hKey] = pv;
      }
      previewRows.push(obj);
    }

    return {
      found: true,
      name: sheet.getName(),
      headerRowNumber: headerRowNumber,
      sheetLastRow: rawLastRow,
      effectiveLastRow: effectiveLastRow,
      populatedRows: populatedRowCount,
      totalColumns: effLastCol,
      hiddenColumnsCount: hiddenCount,
      likelyFillerColumnsCount: fillerCount,
      columns: columns,
      sampleRows: previewRows
    };
  }

  var rfpProfile = profileKeySheet_(rfpSheet, 'RFP_Request', {
    maxProbeCols: 75,
    checkHidden: true,
    checkFormulas: true,
    keyHeaderCandidates: [
      ['Account_No', 'Account No', 'AccountNo', 'Account Number'],
      ['RFP No', 'RFP_No', 'RFP #', 'RFP'],
      ['Biller', 'Payee', 'Utility']
    ]
  });
  var cvOrProfile = profileKeySheet_(cvOrSheet, 'CV_OR', {
    maxProbeCols: 30,
    checkHidden: true,
    checkFormulas: true,
    keyHeaderCandidates: [
      ['RFP No', 'RFP_No', 'RFP #', 'RFP'],
      ['CV No', 'CV Number', 'CV_No', 'CV']
    ]
  });
  var dbProfile = profileKeySheet_(dbSheet, 'Data base', {
    maxProbeCols: 45,
    checkHidden: false,
    checkFormulas: false,
    keyHeaderCandidates: [
      ['AccountNo', 'Account No', 'Account_No', 'Account Number'],
      ['Biller', 'Payee', 'Provider']
    ]
  });

  // Compute quick diagnostic counters on RFP_Request and CV_OR without writing anything
  var rfpDiagnostics = null;
  if (rfpSheet && rfpProfile.populatedRows > 0) {
    var rStart = rfpProfile.headerRowNumber + 1;
    var rHiddenFlags = rfpProfile.columns.map(function (c) { return c.isHiddenColumn; });
    var rHeaders = rfpProfile.columns.map(function (c) { return c.header === '(Blank Header)' ? '' : c.header; });
    var rMap = buildLegacyHeaderMap_(rHeaders, rHiddenFlags, true);
    var idxAcc = pickLegacyColIdx_(rMap, ['Account_No', 'Account No', 'AccountNo', 'Account Number']);
    var idxRfp = pickLegacyColIdx_(rMap, ['RFP No', 'RFP_No', 'RFP #', 'RFP']);
    var idxTx = pickLegacyColIdx_(rMap, ['Transaction Type', 'SOA Type', 'Type', 'Bill Type']);
    var idxBiller = pickLegacyColIdx_(rMap, ['Biller', 'Payee', 'Utility']);
    var idxCancel = pickLegacyColIdx_(rMap, ['RFP Cancel', 'Cancel', 'Cancelled']);
    var idxStatus = pickLegacyColIdx_(rMap, ['RFP Status', 'Status']);
    var idxAmt = pickLegacyColIdx_(rMap, ['RFP Amount', 'Total Due', 'Amount', 'Total Amount']);

    var maxDiagCol = Math.max(idxAcc, idxRfp, idxTx, idxBiller, idxCancel, idxStatus, idxAmt) + 1;
    var rReadCols = maxDiagCol > 0 ? Math.min(maxDiagCol, rfpProfile.totalColumns) : rfpProfile.totalColumns;
    var rData = rfpSheet.getRange(rStart, 1, rfpProfile.populatedRows, rReadCols).getDisplayValues();

    var nonEmptyRows = 0;
    var cancelledRows = 0;
    var nonSoaFeeCandidates = 0;
    var distinctRfps = {};
    var distinctRfpCount = 0;
    for (var ri = 0; ri < rData.length; ri++) {
      var row = rData[ri];
      var acc = getLegacyVal_(row, idxAcc);
      var rfpNo = getLegacyVal_(row, idxRfp);
      var amt = getLegacyVal_(row, idxAmt);
      var bil = getLegacyVal_(row, idxBiller);
      if (!acc && !rfpNo && !amt && !bil) continue;
      nonEmptyRows += 1;
      if (rfpNo) {
        var rk = rfpNo.toLowerCase();
        if (!distinctRfps[rk]) {
          distinctRfps[rk] = true;
          distinctRfpCount += 1;
        }
      }
      var canc = getLegacyVal_(row, idxCancel);
      var stat = getLegacyVal_(row, idxStatus);
      if (canc || /cancel/i.test(stat)) {
        cancelledRows += 1;
      }
      if (isLikelyNonSoaFeeRow_(acc, getLegacyVal_(row, idxTx), bil, rfpNo)) {
        nonSoaFeeCandidates += 1;
      }
    }
    rfpDiagnostics = {
      nonEmptyDataRows: nonEmptyRows,
      distinctRfpCount: distinctRfpCount,
      cancelledRowCount: cancelledRows,
      nonSoaFeeCandidateCount: nonSoaFeeCandidates,
      mappedKeyColumns: {
        accountNo: idxAcc >= 0 ? indexToColumnLetter_(idxAcc) + ' (' + rHeaders[idxAcc] + ')' : 'NOT FOUND',
        rfpNo: idxRfp >= 0 ? indexToColumnLetter_(idxRfp) + ' (' + rHeaders[idxRfp] + ')' : 'NOT FOUND',
        transactionType: idxTx >= 0 ? indexToColumnLetter_(idxTx) + ' (' + rHeaders[idxTx] + ')' : 'NOT FOUND',
        biller: idxBiller >= 0 ? indexToColumnLetter_(idxBiller) + ' (' + rHeaders[idxBiller] + ')' : 'NOT FOUND',
        amount: idxAmt >= 0 ? indexToColumnLetter_(idxAmt) + ' (' + rHeaders[idxAmt] + ')' : 'NOT FOUND',
        rfpStatus: idxStatus >= 0 ? indexToColumnLetter_(idxStatus) + ' (' + rHeaders[idxStatus] + ')' : 'NOT FOUND',
        rfpCancel: idxCancel >= 0 ? indexToColumnLetter_(idxCancel) + ' (' + rHeaders[idxCancel] + ')' : 'NOT FOUND'
      }
    };
  }

  var cvOrDiagnostics = null;
  if (cvOrSheet && cvOrProfile.populatedRows > 0) {
    var cStart = cvOrProfile.headerRowNumber + 1;
    var cHiddenFlags = cvOrProfile.columns.map(function (c) { return c.isHiddenColumn; });
    var cHeaders = cvOrProfile.columns.map(function (c) { return c.header === '(Blank Header)' ? '' : c.header; });
    var cMap = buildLegacyHeaderMap_(cHeaders, cHiddenFlags, true);
    var cIdxRfp = pickLegacyColIdx_(cMap, ['RFP No', 'RFP_No', 'RFP #', 'RFP']);
    var cIdxCv = pickLegacyColIdx_(cMap, ['CV No', 'CV Number', 'CV_No', 'CV']);
    var cIdxRecType = pickLegacyColIdx_(cMap, ['Receipt Type', 'OR No', 'OR Number', 'Receipt']);
    var cIdxRecDate = pickLegacyColIdx_(cMap, ['Receipt Date', 'OR Date', 'Payment Date']);

    var maxCvCol = Math.max(cIdxRfp, cIdxCv, cIdxRecType, cIdxRecDate) + 1;
    var cReadCols = maxCvCol > 0 ? Math.min(maxCvCol, cvOrProfile.totalColumns) : cvOrProfile.totalColumns;
    var cData = cvOrSheet.getRange(cStart, 1, cvOrProfile.populatedRows, cReadCols).getDisplayValues();

    var cNonEmpty = 0;
    var cBlankRfp = 0;
    var cExactDupes = 0;
    var seenExact = {};
    var cvByRfp = {};
    for (var ci = 0; ci < cData.length; ci++) {
      var crow = cData[ci];
      var crfp = getLegacyVal_(crow, cIdxRfp);
      var ccv = getLegacyVal_(crow, cIdxCv);
      var crec = getLegacyVal_(crow, cIdxRecType);
      var cdt = getLegacyVal_(crow, cIdxRecDate);
      if (!crfp && !ccv && !crec && !cdt) continue;
      cNonEmpty += 1;
      if (!crfp) {
        cBlankRfp += 1;
        continue;
      }
      var sig = [crfp.toLowerCase(), ccv.toLowerCase(), crec.toLowerCase(), normalizeLegacyDateIso_(cdt)].join('|');
      if (seenExact[sig]) {
        cExactDupes += 1;
      } else {
        seenExact[sig] = true;
      }
      var rKey = crfp.toLowerCase();
      if (!cvByRfp[rKey]) cvByRfp[rKey] = {};
      if (ccv) cvByRfp[rKey][ccv.toLowerCase()] = true;
    }
    var multiCvRfps = 0;
    var rKeys = Object.keys(cvByRfp);
    for (var rkIdx = 0; rkIdx < rKeys.length; rkIdx++) {
      if (Object.keys(cvByRfp[rKeys[rkIdx]]).length > 1) {
        multiCvRfps += 1;
      }
    }
    cvOrDiagnostics = {
      nonEmptyRows: cNonEmpty,
      distinctRfpCount: rKeys.length,
      exactDuplicateRows: cExactDupes,
      blankRfpRows: cBlankRfp,
      multiCvConflictRfps: multiCvRfps
    };
  }

  return {
    inspectedAt: new Date().toISOString(),
    sourceSpreadsheetId: legacySs.getId(),
    sourceSpreadsheetTitle: legacySs.getName(),
    tabCount: tabSummaries.length,
    tabs: tabSummaries,
    rfpRequest: rfpProfile,
    rfpDiagnostics: rfpDiagnostics,
    cvOr: cvOrProfile,
    cvOrDiagnostics: cvOrDiagnostics,
    dataBase: dbProfile
  };
}

/**
 * Stage 2 — Dry-Run Extraction & Reconciliation into temporary staging tabs ONLY
 * (_Stage_Migrated_Bills & _Migration_Audit_Review). Zero writes to Migrated_Bills_2026,
 * LUT_Accnts, or any live operational tab.
 */
function runLegacyMigrationDryRun_(legacySs, billingSs, options) {
  var feeMode = String((options && options.feeAllocationMode) || 'EQUAL_SPLIT').toUpperCase();
  if (feeMode !== 'EQUAL_SPLIT' && feeMode !== 'PRIMARY_ACCOUNT') {
    feeMode = 'EQUAL_SPLIT';
  }

  var rfpSheet = findSheetFuzzy_(legacySs, ['RFP_Request', 'RFP Request', 'RFP']);
  if (!rfpSheet) {
    throw new Error('Could not find RFP_Request tab in legacy workbook ' + legacySs.getId() + '.');
  }
  var cvOrSheet = findSheetFuzzy_(legacySs, ['CV_OR', 'CV OR', 'CVOR']);
  var dbSheet = findSheetFuzzy_(legacySs, ['Data base', 'Database', 'Data_base', 'DB']);

  var auditRows = [];
  function pushAudit_(severity, category, legacyRow, rfpNo, accountNo, detail) {
    auditRows.push([
      severity,
      category,
      legacyRow || '',
      rfpNo || '',
      accountNo || '',
      detail || ''
    ]);
  }

  // 1. Read Database strictly READ-ONLY: A:K for account enrichment + dynamic 2026 monthly blocks for checksum
  var dbAccountMeta = {};
  var dbMonthlyTotals = {};
  if (dbSheet && dbSheet.getLastRow() > 2 && dbSheet.getLastColumn() > 0) {
    var dbLastRow = dbSheet.getLastRow();
    var dbRawLastCol = dbSheet.getLastColumn();
    var dbMetaCols = Math.min(dbRawLastCol, 15);
    var dbProbe = dbSheet.getRange(1, 1, Math.min(dbLastRow, 10), dbMetaCols).getDisplayValues();
    var dbHeaderRow0 = detectHeaderRowIndex_(dbProbe);
    var dbHeaders = dbProbe[dbHeaderRow0] || [];
    var dbHidden = readHiddenColumnFlagsBounded_(dbSheet, dbMetaCols, false);
    var dbMap = buildLegacyHeaderMap_(dbHeaders, dbHidden, true);
    var dIdxAcc = pickLegacyColIdx_(dbMap, ['Service ID No.', 'Service ID No', 'AccountNo', 'Account No', 'Account_No', 'Account Number']);
    var dIdxBiller = pickLegacyColIdx_(dbMap, ['Provider', 'Biller', 'Payee', 'Utility']);
    var dIdxSite = pickLegacyColIdx_(dbMap, ['Project', 'Site', 'SiteCode', 'Site Code']);
    var dIdxDev = pickLegacyColIdx_(dbMap, ['Company Name', 'Developer', 'Company']);
    var dbEffLast = findLegacyRealLastRow_(dbSheet, dbHeaderRow0 + 1, dbLastRow, [dIdxAcc, dIdxBiller]);
    var dbCount = Math.max(0, dbEffLast - (dbHeaderRow0 + 1));
    if (dbCount > 0) {
      var dbVals = dbSheet.getRange(dbHeaderRow0 + 2, 1, dbCount, dbMetaCols).getDisplayValues();
      for (var dr = 0; dr < dbVals.length; dr++) {
        var dRow = dbVals[dr];
        var dAcc = getLegacyVal_(dRow, dIdxAcc);
        if (dAcc) {
          var dKey = normalizeMigKey_(dAcc);
          if (!dbAccountMeta[dKey]) {
            dbAccountMeta[dKey] = {
              biller: getLegacyVal_(dRow, dIdxBiller),
              site: getLegacyVal_(dRow, dIdxSite),
              developer: normalizeLegacyDeveloperCode_(getLegacyVal_(dRow, dIdxDev))
            };
          }
        }
      }

      // Dynamically locate 2026 monthly "Amount Requested" columns across wide Database sheet (e.g. 700 cols)
      if (dbRawLastCol > 16) {
        var monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
        var wideStartCol = 17;
        var wideCount = dbRawLastCol - wideStartCol + 1;
        var headerAndFirstData = dbSheet.getRange(dbHeaderRow0 + 1, wideStartCol, 2, wideCount).getDisplayValues();
        var wideHeaders = headerAndFirstData[0] || [];
        var wideSample = headerAndFirstData[1] || [];
        var currentBlockMonth = '';
        var currentBlockIs2026 = false;
        var amountCols2026 = [];
        for (var wc = 0; wc < wideCount; wc++) {
          var wh = String(wideHeaders[wc] || '').trim().toLowerCase();
          var ws = String(wideSample[wc] || '').trim();
          if (wh.indexOf('helper') !== -1 || /_[0-9]{4}_/.test(ws)) {
            currentBlockIs2026 = ws.indexOf('_2026_') !== -1;
            currentBlockMonth = '';
            if (currentBlockIs2026) {
              var mPart = ws.split('_')[0] || '';
              currentBlockMonth = normalizeLegacyMonth_(mPart);
            }
          } else if (currentBlockIs2026 && currentBlockMonth && wh.indexOf('amount requested') !== -1) {
            amountCols2026.push({ colNum: wideStartCol + wc, month: currentBlockMonth });
            currentBlockIs2026 = false;
          }
        }
        // Fallback if month names are directly in headers
        if (amountCols2026.length === 0) {
          for (var wc2 = 0; wc2 < wideCount; wc2++) {
            var hLow = String(wideHeaders[wc2] || '').trim().toLowerCase();
            for (var mn = 0; mn < monthNames.length; mn++) {
              var ml = monthNames[mn].toLowerCase();
              if (hLow === ml + ' 2026' || hLow === ml.slice(0, 3) + ' 2026') {
                amountCols2026.push({ colNum: wideStartCol + wc2, month: monthNames[mn] });
                break;
              }
            }
          }
        }
        for (var aci = 0; aci < amountCols2026.length; aci++) {
          var colVals = dbSheet.getRange(dbHeaderRow0 + 2, amountCols2026[aci].colNum, dbCount, 1).getDisplayValues();
          var mSum = 0;
          for (var cvi = 0; cvi < colVals.length; cvi++) {
            var amt = parseLegacyMoney_(colVals[cvi][0]);
            if (amt > 0) mSum += amt;
          }
          if (mSum > 0) {
            var mNm = amountCols2026[aci].month;
            dbMonthlyTotals[mNm] = (dbMonthlyTotals[mNm] || 0) + mSum;
          }
        }
      }
    }
  }

  // 2. Read & deduplicate CV_OR lookup table (skipping cancelled CVs, capturing Check No & Receipt No, joining on Dev+RFP)
  var cvOrByDevRfp = {};
  var cvOrByRfp = {};
  var cvOrStats = { totalRows: 0, duplicatesRemoved: 0, conflicts: 0, orphans: 0, cancelledSkipped: 0 };
  if (cvOrSheet && cvOrSheet.getLastRow() > 1 && cvOrSheet.getLastColumn() > 0) {
    var cvLastRow = cvOrSheet.getLastRow();
    var cvRawLastCol = cvOrSheet.getLastColumn();
    var cvProbeCols = Math.min(cvRawLastCol, 30);
    var cvProbe = cvOrSheet.getRange(1, 1, Math.min(cvLastRow, 15), cvProbeCols).getDisplayValues();
    var cvHeaderRow0 = detectHeaderRowIndex_(cvProbe);
    var cvLastCol = findLegacyEffectiveLastCol_(cvProbe, cvProbeCols);
    var cvHeaders = (cvProbe[cvHeaderRow0] || []).slice(0, cvLastCol);
    var cvHidden = readHiddenColumnFlagsBounded_(cvOrSheet, cvLastCol, true);
    var cvMap = buildLegacyHeaderMap_(cvHeaders, cvHidden, true);
    var ciDev = pickLegacyColIdx_(cvMap, ['Developer', 'Company']);
    var ciRfp = pickLegacyColIdx_(cvMap, ['RFP No', 'RFP_No', 'RFP #', 'RFP']);
    var ciCvNo = pickLegacyColIdx_(cvMap, ['CV No', 'CV Number', 'CV_No', 'CV']);
    var cvEffLast = findLegacyRealLastRow_(cvOrSheet, cvHeaderRow0 + 1, cvLastRow, [ciRfp, ciCvNo]);
    var cvCount = Math.max(0, cvEffLast - (cvHeaderRow0 + 1));
    if (cvCount > 0) {
      var cvVals = cvOrSheet.getRange(cvHeaderRow0 + 2, 1, cvCount, cvLastCol).getDisplayValues();
      var ciCvDate = pickLegacyColIdx_(cvMap, ['CV Date', 'CV_Date']);
      var ciCheckNo = pickLegacyColIdx_(cvMap, ['Check No', 'Cheque No', 'Check Number', 'Cheque Number']);
      var ciRecType = pickLegacyColIdx_(cvMap, ['Receipt Type', 'OR Type', 'Receipt']);
      var ciRecNo = pickLegacyColIdx_(cvMap, ['Receipt No', 'OR No', 'OR Number', 'Receipt Number']);
      var ciRecDate = pickLegacyColIdx_(cvMap, ['Receipt Date', 'OR Date', 'Payment Date']);
      var ciDateRcvd = pickLegacyColIdx_(cvMap, ['Date Received', 'Received Date']);
      var ciCvStatus = pickLegacyColIdx_(cvMap, ['CV Status', 'Status']);
      var ciCvCancel = pickLegacyColIdx_(cvMap, ['CV Cancel', 'Cancel', 'Cancelled']);

      var seenCvSignatures = {};
      for (var cr = 0; cr < cvVals.length; cr++) {
        var rowNum = cvHeaderRow0 + 2 + cr;
        var row = cvVals[cr];
        var cvDev = normalizeLegacyDeveloperCode_(getLegacyVal_(row, ciDev));
        var rfpNo = getLegacyVal_(row, ciRfp);
        var cvNo = getLegacyVal_(row, ciCvNo);
        var cvDate = normalizeLegacyDateIso_(getLegacyVal_(row, ciCvDate));
        var checkNo = getLegacyVal_(row, ciCheckNo);
        var recType = getLegacyVal_(row, ciRecType);
        var recNo = getLegacyVal_(row, ciRecNo);
        var recDate = normalizeLegacyDateIso_(getLegacyVal_(row, ciRecDate));
        var dateRcvd = normalizeLegacyDateIso_(getLegacyVal_(row, ciDateRcvd));
        var cvStatus = getLegacyVal_(row, ciCvStatus);
        var cvCancel = getLegacyVal_(row, ciCvCancel);

        if (!rfpNo && !cvNo && !recType && !recNo && !recDate) continue;
        cvOrStats.totalRows += 1;

        if (cvCancel || /cancel/i.test(cvStatus)) {
          cvOrStats.cancelledSkipped += 1;
          pushAudit_('INFO', 'CV_OR_CANCELLED_SKIPPED', rowNum, rfpNo, '', 'Skipped cancelled CV_OR row (CV: ' + (cvNo || '—') + ', Cancel: ' + (cvCancel || cvStatus) + ')');
          continue;
        }

        if (!rfpNo) {
          cvOrStats.orphans += 1;
          pushAudit_('WARN', 'ORPHAN_CV_OR', rowNum, '', '', 'CV_OR row has blank RFP No (CV: ' + cvNo + ', Receipt: ' + recType + ' ' + recNo + ')');
          continue;
        }

        var rKey = rfpNo.trim().toLowerCase();
        var devRfpKey = cvDev ? (cvDev.toLowerCase() + '|' + rKey) : rKey;
        var sig = [devRfpKey, cvNo.toLowerCase(), cvDate, checkNo.toLowerCase(), recType.toLowerCase(), recNo.toLowerCase(), recDate].join('|');
        if (seenCvSignatures[sig]) {
          cvOrStats.duplicatesRemoved += 1;
          if (cvOrByDevRfp[devRfpKey]) cvOrByDevRfp[devRfpKey].hadDuplicate = true;
          pushAudit_('INFO', 'CV_OR_DUPLICATE_CLEANED', rowNum, rfpNo, '', 'Removed exact duplicate CV_OR entry (CV: ' + cvNo + ', Receipt: ' + recType + ' ' + recNo + ')');
          continue;
        }
        seenCvSignatures[sig] = true;

        if (!cvOrByDevRfp[devRfpKey]) {
          cvOrByDevRfp[devRfpKey] = {
            developer: cvDev,
            rfpNo: rfpNo,
            cvNumbers: {},
            checkNumbers: {},
            cvNo: '',
            cvDate: '',
            dateReceived: '',
            latestReceiptDate: '',
            receipts: [],
            hadDuplicate: false,
            hasConflict: false,
            matchedToRfp: false
          };
        }
        var bucket = cvOrByDevRfp[devRfpKey];
        if (!cvOrByRfp[rKey]) cvOrByRfp[rKey] = bucket;
        if (cvNo) {
          bucket.cvNumbers[cvNo.toLowerCase()] = cvNo;
          if (!bucket.cvNo) bucket.cvNo = cvNo;
        }
        if (checkNo) bucket.checkNumbers[checkNo.toLowerCase()] = checkNo;
        if (cvDate && (!bucket.cvDate || cvDate > bucket.cvDate)) bucket.cvDate = cvDate;
        if (dateRcvd && (!bucket.dateReceived || dateRcvd > bucket.dateReceived)) bucket.dateReceived = dateRcvd;
        if (recDate && (!bucket.latestReceiptDate || recDate > bucket.latestReceiptDate)) bucket.latestReceiptDate = recDate;
        if (recType || recNo || recDate || checkNo) {
          bucket.receipts.push({
            receiptType: recType || (recNo ? 'OR' : (checkNo ? 'Check' : 'Receipt')),
            receiptNo: recNo,
            checkNo: checkNo,
            receiptDate: recDate
          });
        }
      }

      var bKeys = Object.keys(cvOrByDevRfp);
      for (var bk = 0; bk < bKeys.length; bk++) {
        var bObj = cvOrByDevRfp[bKeys[bk]];
        var distinctCvs = Object.keys(bObj.cvNumbers);
        if (distinctCvs.length > 1) {
          bObj.hasConflict = true;
          cvOrStats.conflicts += 1;
          var cvList = distinctCvs.map(function (k) { return bObj.cvNumbers[k]; }).join(', ');
          bObj.cvNo = cvList;
          pushAudit_('ERROR', 'CV_OR_MULTI_CV_CONFLICT', '', bObj.rfpNo, '', 'Multiple distinct active CV numbers found for same Developer+RFP in CV_OR: ' + cvList);
        }
      }
    }
  }

  // 3. Read RFP_Request evaluated values + Link URLs (preserving hidden Payee/CV columns, skipping helper/filler cols)
  var rLastRow = rfpSheet.getLastRow();
  var rRawLastCol = rfpSheet.getLastColumn();
  var rProbeCols = Math.min(rRawLastCol, 75);
  var rProbe = rfpSheet.getRange(1, 1, Math.min(rLastRow, 15), rProbeCols).getDisplayValues();
  var rHeaderRow0 = detectHeaderRowIndex_(rProbe);
  var rLastCol = findLegacyEffectiveLastCol_(rProbe, rProbeCols);
  var rHeaders = (rProbe[rHeaderRow0] || []).slice(0, rLastCol);
  var rHidden = readHiddenColumnFlagsBounded_(rfpSheet, rLastCol, true);
  var rMap = buildLegacyHeaderMap_(rHeaders, rHidden, true);

  var idxReqId = pickLegacyColIdx_(rMap, ['Request ID', 'SOA ID', 'SOA_ID', 'Ref ID']);
  var idxAcc = pickLegacyColIdx_(rMap, ['Account Number', 'Account_No', 'Account No', 'AccountNo']);
  var idxYear = pickLegacyColIdx_(rMap, ['Year', 'Bill Year', 'Billing Year']);
  var idxMonth = pickLegacyColIdx_(rMap, ['Month', 'Bill Month', 'Billing Month']);
  var idxTxType = pickLegacyColIdx_(rMap, ['Transaction Type', 'SOA Type', 'Bill Type', 'Type']);
  var idxBiller = pickLegacyColIdx_(rMap, ['Payee', 'Biller', 'Utility', 'Provider']);
  var idxSite = pickLegacyColIdx_(rMap, ['Site', 'SiteCode', 'Site Code']);
  var idxDev = pickLegacyColIdx_(rMap, ['Developer', 'Dev_Helper', 'Company']);
  var idxSub = pickLegacyColIdx_(rMap, ['Date Submitted', 'Submitted', 'Submitted At']);
  var idxLink = pickLegacyColIdx_(rMap, ['Link', 'Drive Folder Link', 'SOA Link', 'Attachment']);
  var idxFrom = pickLegacyColIdx_(rMap, ['Date From', 'Cycle From', 'From']);
  var idxTo = pickLegacyColIdx_(rMap, ['Date To', 'Cycle To', 'To']);
  var idxDue = pickLegacyColIdx_(rMap, ['Due Date', 'AI Due Date']);
  var idxCons = pickLegacyColIdx_(rMap, ['Consumption', 'Usage', 'kWh']);
  var idxPayType = pickLegacyColIdx_(rMap, ['Pay Type', 'Payment Type', 'Mode', 'RFP Type']);
  var idxRfpNo = pickLegacyColIdx_(rMap, ['RFP No', 'RFP_No', 'RFP #', 'RFP']);
  var idxRfpDate = pickLegacyColIdx_(rMap, ['RFP Date', 'RFP_Date']);
  var idxRfpAmt = pickLegacyColIdx_(rMap, ['RFP Amount', 'Total Due', 'Amount', 'Total Amount']);
  var idxRfpCancel = pickLegacyColIdx_(rMap, ['RFP Cancel', 'Cancel', 'Cancelled']);
  var idxRfpStatus = pickLegacyColIdx_(rMap, ['RFP Status', 'Status']);
  var idxCvNo = pickLegacyColIdx_(rMap, ['CV Number', 'CV No', 'CV_No']);
  var idxCvDate = pickLegacyColIdx_(rMap, ['CV Date', 'CV_Date']);
  var idxDateRcvd = pickLegacyColIdx_(rMap, ['Date Received', 'Received Date']);
  var idxPayDate = pickLegacyColIdx_(rMap, ['Payment Date', 'Paid Date']);
  var idxEbank = pickLegacyColIdx_(rMap, ['Expected Ebanking', 'EBanking', 'E-Banking']);
  var idxPrfReplenish = pickLegacyColIdx_(rMap, ['Expected PRF Replenish', 'PRF Replenish']);

  var rEffLast = findLegacyRealLastRow_(rfpSheet, rHeaderRow0 + 1, rLastRow, [idxAcc, idxRfpNo, idxBiller]);
  var rCount = Math.max(0, rEffLast - (rHeaderRow0 + 1));

  var rVals = rCount > 0 ? rfpSheet.getRange(rHeaderRow0 + 2, 1, rCount, rLastCol).getDisplayValues() : [];
  var linkUrls = rCount > 0 ? extractLinkColumnUrls_(rfpSheet, rHeaderRow0 + 2, rCount, idxLink) : {};

  var regularItems = [];
  var nonSoaFeeItems = [];
  var regularByDevRfp = {};
  var regularByRfp = {};

  for (var i = 0; i < rVals.length; i++) {
    var rowNum = rHeaderRow0 + 2 + i;
    var row = rVals[i];
    var accountNo = getLegacyVal_(row, idxAcc);
    var rfpNo = getLegacyVal_(row, idxRfpNo);
    var biller = getLegacyVal_(row, idxBiller);
    var rawAmt = getLegacyVal_(row, idxRfpAmt);
    var amountNum = parseLegacyMoney_(rawAmt);
    if (!accountNo && !rfpNo && !biller && amountNum === 0) continue;

    var year = getLegacyVal_(row, idxYear) || '2026';
    var month = normalizeLegacyMonth_(getLegacyVal_(row, idxMonth));
    var rawLegacyType = getLegacyVal_(row, idxTxType);
    var site = getLegacyVal_(row, idxSite);
    var developer = normalizeLegacyDeveloperCode_(getLegacyVal_(row, idxDev));
    var rfpCancel = getLegacyVal_(row, idxRfpCancel);
    var rfpStatus = getLegacyVal_(row, idxRfpStatus);
    var prfReplenish = normalizeLegacyDateIso_(getLegacyVal_(row, idxPrfReplenish));
    var isCancelled = Boolean(rfpCancel) || /cancel/i.test(rfpStatus);

    // Optional read-only enrichment from Database (A:K) if site/biller/developer is blank
    if (accountNo) {
      var meta = dbAccountMeta[normalizeMigKey_(accountNo)];
      if (meta) {
        if (!biller && meta.biller) biller = meta.biller;
        if (!site && meta.site) site = meta.site;
        if (!developer && meta.developer) developer = meta.developer;
      }
    }

    var noteParts = [];
    if (rawLegacyType && /(electricity|water|streetlight|amenity|company\s*use)/i.test(rawLegacyType)) {
      noteParts.push('Category: ' + rawLegacyType);
    }
    if (prfReplenish) {
      noteParts.push('PRF Replenish: ' + prfReplenish);
    }

    var item = {
      legacyRow: rowNum,
      migrationStatus: isCancelled ? 'Cancelled' : 'Proceeded',
      feeAllocationMode: '',
      cvMatchQuality: 'Unmatched',
      migrationNotes: noteParts.join(' | '),
      referenceId: getLegacyVal_(row, idxReqId) || ('MIG-ROW-' + rowNum),
      accountNo: accountNo,
      year: year,
      month: month,
      transactionType: normalizeRegularLegacyTxType_(rawLegacyType),
      biller: biller,
      site: site,
      developer: developer,
      dateSubmitted: normalizeLegacyDateIso_(getLegacyVal_(row, idxSub)),
      dateFrom: normalizeLegacyDateIso_(getLegacyVal_(row, idxFrom)),
      dateTo: normalizeLegacyDateIso_(getLegacyVal_(row, idxTo)),
      dueDate: normalizeLegacyDateIso_(getLegacyVal_(row, idxDue)),
      consumption: getLegacyVal_(row, idxCons),
      amountNum: amountNum,
      link: linkUrls[i] || '',
      payType: getLegacyVal_(row, idxPayType),
      rfpNo: rfpNo,
      rfpDate: normalizeLegacyDateIso_(getLegacyVal_(row, idxRfpDate)),
      rfpStatus: rfpStatus || (isCancelled ? 'Cancelled' : ''),
      rfpCancel: rfpCancel,
      expectedEbanking: getLegacyVal_(row, idxEbank),
      cvNumber: getLegacyVal_(row, idxCvNo),
      cvDate: normalizeLegacyDateIso_(getLegacyVal_(row, idxCvDate)),
      dateReceived: normalizeLegacyDateIso_(getLegacyVal_(row, idxDateRcvd)),
      paymentDate: normalizeLegacyDateIso_(getLegacyVal_(row, idxPayDate)),
      orSummary: '',
      orCount: 0,
      receiptTypes: '',
      isCancelled: isCancelled
    };

    if (isLikelyNonSoaFeeRow_(accountNo, rawLegacyType, biller, rfpNo)) {
      item.transactionType = normalizeLegacyFeeType_(rawLegacyType, accountNo, biller);
      nonSoaFeeItems.push(item);
    } else {
      regularItems.push(item);
      if (rfpNo && !isCancelled) {
        var rKey = rfpNo.toLowerCase();
        var drKey = developer ? (developer.toLowerCase() + '|' + rKey) : rKey;
        if (!regularByDevRfp[drKey]) regularByDevRfp[drKey] = [];
        regularByDevRfp[drKey].push(item);
        if (!regularByRfp[rKey]) regularByRfp[rKey] = [];
        regularByRfp[rKey].push(item);
      }
    }
  }

  // 4. Allocate Non-SOA RFP-level extra charges onto real account(s) in the same Developer+RFP (fallback RFP)
  var allocatedFeeRows = [];
  var feeStats = { sourceFeeRows: nonSoaFeeItems.length, generatedFeeRows: 0, orphanFeeRows: 0 };
  for (var fi = 0; fi < nonSoaFeeItems.length; fi++) {
    var fee = nonSoaFeeItems[fi];
    var fRfpKey = fee.rfpNo ? fee.rfpNo.toLowerCase() : '';
    var fDevRfpKey = (fee.developer && fRfpKey) ? (fee.developer.toLowerCase() + '|' + fRfpKey) : fRfpKey;
    var targets = fRfpKey
      ? (regularByDevRfp[fDevRfpKey] || regularByRfp[fRfpKey] || [])
      : [];
    if (targets.length === 0) {
      fee.migrationStatus = fee.isCancelled ? 'Cancelled' : 'Needs_Review';
      fee.feeAllocationMode = feeMode;
      var orphanNote = 'Non-SOA extra charge has no matching utility account in RFP ' + (fee.rfpNo || '(blank)') + ' — assign account manually.';
      fee.migrationNotes = fee.migrationNotes ? (fee.migrationNotes + ' | ' + orphanNote) : orphanNote;
      allocatedFeeRows.push(fee);
      feeStats.orphanFeeRows += 1;
      pushAudit_('WARN', 'FEE_NO_TARGET_ACCOUNT', fee.legacyRow, fee.rfpNo, fee.accountNo, orphanNote + ' (Amount: ₱' + formatLegacyMoney_(fee.amountNum) + ')');
      continue;
    }

    if (feeMode === 'PRIMARY_ACCOUNT' || targets.length === 1) {
      var primary = targets[0];
      var cloneP = JSON.parse(JSON.stringify(fee));
      cloneP.accountNo = primary.accountNo;
      cloneP.site = cloneP.site || primary.site;
      cloneP.developer = cloneP.developer || primary.developer;
      cloneP.biller = cloneP.biller || primary.biller;
      cloneP.year = cloneP.year || primary.year;
      cloneP.month = cloneP.month || primary.month;
      cloneP.feeAllocationMode = feeMode;
      var allocPNote = 'Assigned full ₱' + formatLegacyMoney_(fee.amountNum) + ' RFP-level ' + fee.transactionType + ' to primary RFP account (Legacy Row #' + fee.legacyRow + ').';
      cloneP.migrationNotes = cloneP.migrationNotes ? (cloneP.migrationNotes + ' | ' + allocPNote) : allocPNote;
      allocatedFeeRows.push(cloneP);
      feeStats.generatedFeeRows += 1;
      pushAudit_('INFO', 'FEE_ALLOCATED_PRIMARY', fee.legacyRow, fee.rfpNo, primary.accountNo, allocPNote);
    } else {
      // EQUAL_SPLIT with centavo-exact remainder on the last line
      var totalCents = Math.round(fee.amountNum * 100);
      var baseCents = Math.floor(totalCents / targets.length);
      var remCents = totalCents - baseCents * targets.length;
      for (var ti = 0; ti < targets.length; ti++) {
        var tgt = targets[ti];
        var shareCents = baseCents + (ti === targets.length - 1 ? remCents : 0);
        var cloneE = JSON.parse(JSON.stringify(fee));
        cloneE.referenceId = fee.referenceId + '-S' + (ti + 1);
        cloneE.accountNo = tgt.accountNo;
        cloneE.site = cloneE.site || tgt.site;
        cloneE.developer = cloneE.developer || tgt.developer;
        cloneE.biller = cloneE.biller || tgt.biller;
        cloneE.year = cloneE.year || tgt.year;
        cloneE.month = cloneE.month || tgt.month;
        cloneE.amountNum = shareCents / 100;
        cloneE.feeAllocationMode = 'EQUAL_SPLIT';
        var allocENote = 'Allocated ' + (ti + 1) + '/' + targets.length + ' (₱' + formatLegacyMoney_(shareCents / 100) + ' of ₱' + formatLegacyMoney_(fee.amountNum) + ') RFP-level ' + fee.transactionType + ' (Legacy Row #' + fee.legacyRow + ').';
        cloneE.migrationNotes = cloneE.migrationNotes ? (cloneE.migrationNotes + ' | ' + allocENote) : allocENote;
        allocatedFeeRows.push(cloneE);
        feeStats.generatedFeeRows += 1;
      }
      pushAudit_('INFO', 'FEE_ALLOCATED_EQUAL_SPLIT', fee.legacyRow, fee.rfpNo, targets.length + ' accts', 'Split ₱' + formatLegacyMoney_(fee.amountNum) + ' ' + fee.transactionType + ' equally across ' + targets.length + ' SOAs.');
    }
  }

  var allItems = regularItems.concat(allocatedFeeRows);

  // 5. Flatten CV_OR directly onto every migrated item (Developer+RFP join first, RFP fallback; zero runtime lookups)
  var cvMatchedRows = 0;
  for (var ai = 0; ai < allItems.length; ai++) {
    var it = allItems[ai];
    var itRfpKey = it.rfpNo ? it.rfpNo.toLowerCase() : '';
    var itDevRfpKey = (it.developer && itRfpKey) ? (it.developer.toLowerCase() + '|' + itRfpKey) : itRfpKey;
    var cvBucket = itRfpKey
      ? (cvOrByDevRfp[itDevRfpKey] || cvOrByRfp[itRfpKey] || null)
      : null;
    if (cvBucket && !it.isCancelled) {
      cvBucket.matchedToRfp = true;
      cvMatchedRows += 1;
      if (cvBucket.cvNo) it.cvNumber = cvBucket.cvNo;
      if (cvBucket.cvDate) it.cvDate = cvBucket.cvDate;
      if (cvBucket.dateReceived) it.dateReceived = cvBucket.dateReceived;
      if (cvBucket.latestReceiptDate && !it.paymentDate) it.paymentDate = cvBucket.latestReceiptDate;
      it.orCount = cvBucket.receipts.length;
      if (cvBucket.receipts.length > 0) {
        it.orSummary = cvBucket.receipts.map(function (r) {
          var parts = [];
          parts.push(r.receiptType + (r.receiptNo ? (' #' + r.receiptNo) : ''));
          if (r.receiptDate) parts.push('(' + r.receiptDate + ')');
          if (r.checkNo) parts.push('Chk #' + r.checkNo);
          return parts.join(' ');
        }).join('; ');
        var uniqTypes = {};
        var typeList = [];
        for (var rt = 0; rt < cvBucket.receipts.length; rt++) {
          var tVal = cvBucket.receipts[rt].receiptType;
          if (tVal && !uniqTypes[tVal]) {
            uniqTypes[tVal] = true;
            typeList.push(tVal);
          }
        }
        it.receiptTypes = typeList.join(', ');
      }
      if (cvBucket.hasConflict) {
        it.cvMatchQuality = 'Conflict_Review';
      } else if (cvBucket.hadDuplicate) {
        it.cvMatchQuality = 'Duplicate_Cleaned';
      } else if (cvBucket.receipts.length > 1) {
        it.cvMatchQuality = 'Merged_Multi_OR';
      } else {
        it.cvMatchQuality = 'Exact';
      }
      if (!it.rfpStatus) {
        it.rfpStatus = it.orCount > 0 ? 'Paid' : (it.cvNumber ? 'CV Released' : 'Migrated');
      }
    } else if (it.isCancelled) {
      it.cvMatchQuality = cvBucket ? 'Cancelled_With_CV' : 'Cancelled_No_CV';
    } else if (it.cvNumber || it.paymentDate) {
      it.cvMatchQuality = 'From_RFP_Row_Only';
    } else {
      it.cvMatchQuality = 'Unmatched';
    }
  }

  // Flag orphan CV_OR RFPs that did not match any active row in RFP_Request
  var allCvKeys = Object.keys(cvOrByDevRfp);
  var orphanRfpCvCount = 0;
  for (var ok = 0; ok < allCvKeys.length; ok++) {
    var cvb = cvOrByDevRfp[allCvKeys[ok]];
    if (!cvb.matchedToRfp) {
      orphanRfpCvCount += 1;
      pushAudit_('WARN', 'CV_OR_UNMATCHED_RFP', '', cvb.rfpNo, '', 'CV_OR entry (Dev: ' + (cvb.developer || '—') + ', CV: ' + (cvb.cvNo || '—') + ') did not match any active RFP No in RFP_Request.');
    }
  }

  // 6. Detect Duplicate_Superseded active rows (same AccountNo + Year + Month + TransactionType)
  var activeGroups = {};
  for (var di = 0; di < allItems.length; di++) {
    var dItem = allItems[di];
    if (dItem.isCancelled || dItem.migrationStatus === 'Needs_Review' || !dItem.accountNo) continue;
    var dupKey = [normalizeMigKey_(dItem.accountNo), dItem.year, dItem.month.toLowerCase(), dItem.transactionType.toLowerCase()].join('|');
    if (!activeGroups[dupKey]) activeGroups[dupKey] = [];
    activeGroups[dupKey].push(dItem);
  }
  var duplicateSupersededCount = 0;
  var dupKeys = Object.keys(activeGroups);
  for (var dk = 0; dk < dupKeys.length; dk++) {
    var grp = activeGroups[dupKeys[dk]];
    if (grp.length <= 1) continue;
    // Winner: prefer row with ORs/Paid -> CV -> highest legacyRow
    grp.sort(function (a, b) {
      var scoreA = (a.orCount > 0 ? 4 : 0) + (a.cvNumber ? 2 : 0) + (/paid/i.test(a.rfpStatus) ? 1 : 0);
      var scoreB = (b.orCount > 0 ? 4 : 0) + (b.cvNumber ? 2 : 0) + (/paid/i.test(b.rfpStatus) ? 1 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return b.legacyRow - a.legacyRow;
    });
    var winner = grp[0];
    for (var gi = 1; gi < grp.length; gi++) {
      var loser = grp[gi];
      loser.migrationStatus = 'Duplicate_Superseded';
      loser.migrationNotes = (loser.migrationNotes ? loser.migrationNotes + ' | ' : '') +
        'Superseded by Legacy Row #' + winner.legacyRow + ' (RFP ' + (winner.rfpNo || '—') + ').';
      duplicateSupersededCount += 1;
      pushAudit_('WARN', 'DUPLICATE_SUPERSEDED', loser.legacyRow, loser.rfpNo, loser.accountNo, loser.migrationNotes);
    }
  }

  // 7. Monthly checksum reconciliation against Data base (read-only)
  var migratedMonthlyTotals = {};
  var activeCount = 0;
  var cancelledCount = 0;
  var needsReviewCount = 0;
  for (var si = 0; si < allItems.length; si++) {
    var sIt = allItems[si];
    if (sIt.migrationStatus === 'Proceeded') {
      activeCount += 1;
      if (sIt.month) {
        migratedMonthlyTotals[sIt.month] = (migratedMonthlyTotals[sIt.month] || 0) + sIt.amountNum;
      }
    } else if (sIt.migrationStatus === 'Cancelled') {
      cancelledCount += 1;
    } else if (sIt.migrationStatus === 'Needs_Review') {
      needsReviewCount += 1;
    }
  }

  var monthCheckNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  var reconciliationSummary = [];
  for (var mri = 0; mri < monthCheckNames.length; mri++) {
    var mLbl = monthCheckNames[mri];
    var migTot = migratedMonthlyTotals[mLbl] || 0;
    var dbTot = dbMonthlyTotals[mLbl] || 0;
    if (migTot > 0 || dbTot > 0) {
      var diff = migTot - dbTot;
      reconciliationSummary.push({
        month: mLbl,
        migratedActiveTotal: Number(migTot.toFixed(2)),
        dataBaseSummaryTotal: Number(dbTot.toFixed(2)),
        variance: Number(diff.toFixed(2))
      });
      if (dbTot > 0 && Math.abs(diff) > 0.05) {
        pushAudit_('INFO', 'MONTHLY_CHECKSUM_VARIANCE', '', mLbl, '', 'Migrated Active ₱' + formatLegacyMoney_(migTot) + ' vs Data base Summary ₱' + formatLegacyMoney_(dbTot) + ' (Diff: ₱' + formatLegacyMoney_(diff) + ')');
      }
    }
  }

  // 8. Write temporary staging sheets ONLY (_Stage_Migrated_Bills & _Migration_Audit_Review)
  var stageRows = [MIGRATED_ARCHIVE_HEADERS];
  for (var wi = 0; wi < allItems.length; wi++) {
    var w = allItems[wi];
    stageRows.push([
      w.legacyRow,
      sanitizeTypedCell_(w.migrationStatus),
      sanitizeTypedCell_(w.feeAllocationMode),
      sanitizeTypedCell_(w.cvMatchQuality),
      sanitizeTypedCell_(w.migrationNotes),
      sanitizeTypedCell_(w.referenceId),
      sanitizeTypedCell_(w.accountNo),
      sanitizeTypedCell_(w.year),
      sanitizeTypedCell_(w.month),
      sanitizeTypedCell_(w.transactionType),
      sanitizeTypedCell_(w.biller),
      sanitizeTypedCell_(w.site),
      sanitizeTypedCell_(w.developer),
      sanitizeTypedCell_(w.dateSubmitted),
      sanitizeTypedCell_(w.dateFrom),
      sanitizeTypedCell_(w.dateTo),
      sanitizeTypedCell_(w.dueDate),
      sanitizeTypedCell_(w.consumption),
      Number(w.amountNum.toFixed(2)),
      sanitizeTypedCell_(w.link),
      sanitizeTypedCell_(w.payType),
      sanitizeTypedCell_(w.rfpNo),
      sanitizeTypedCell_(w.rfpDate),
      Number(w.amountNum.toFixed(2)),
      sanitizeTypedCell_(w.rfpStatus),
      sanitizeTypedCell_(w.rfpCancel),
      sanitizeTypedCell_(w.expectedEbanking),
      sanitizeTypedCell_(w.cvNumber),
      sanitizeTypedCell_(w.cvDate),
      sanitizeTypedCell_(w.dateReceived),
      sanitizeTypedCell_(w.paymentDate),
      sanitizeTypedCell_(w.orSummary),
      w.orCount,
      sanitizeTypedCell_(w.receiptTypes)
    ]);
  }

  var stageSheet = billingSs.getSheetByName(MIGRATION_STAGE_BILLS_SHEET);
  if (!stageSheet) {
    stageSheet = billingSs.insertSheet(MIGRATION_STAGE_BILLS_SHEET);
  } else {
    stageSheet.clearContents();
  }
  stageSheet.getRange(1, 1, stageRows.length, MIGRATED_ARCHIVE_HEADERS.length).setValues(stageRows);

  var auditHeader = ['Severity', 'Category', 'Legacy Row', 'RFP No', 'Account No', 'Details'];
  var auditSheet = billingSs.getSheetByName(MIGRATION_AUDIT_REVIEW_SHEET);
  if (!auditSheet) {
    auditSheet = billingSs.insertSheet(MIGRATION_AUDIT_REVIEW_SHEET);
  } else {
    auditSheet.clearContents();
  }
  var allAuditRows = [auditHeader].concat(
    auditRows.map(function (r) {
      return r.map(sanitizeTypedCell_);
    })
  );
  auditSheet.getRange(1, 1, allAuditRows.length, auditHeader.length).setValues(allAuditRows);

  return {
    dryRunCompletedAt: new Date().toISOString(),
    feeAllocationMode: feeMode,
    stageSheetName: MIGRATION_STAGE_BILLS_SHEET,
    auditSheetName: MIGRATION_AUDIT_REVIEW_SHEET,
    totalStagedRows: allItems.length,
    proceededRows: activeCount,
    cancelledRows: cancelledCount,
    duplicateSupersededRows: duplicateSupersededCount,
    needsReviewRows: needsReviewCount,
    cvOrMatchedRows: cvMatchedRows,
    cvOrStats: cvOrStats,
    orphanCvOrRfps: orphanRfpCvCount,
    feeStats: feeStats,
    auditFindingCount: auditRows.length,
    monthlyReconciliation: reconciliationSummary
  };
}

/**
 * Stage 4 — Atomic Commit with Automatic Rollback Safeguard.
 * Promotes verified _Stage_Migrated_Bills into Migrated_Bills_2026 ONLY.
 * If ANY error or row-count mismatch occurs, clears partial writes from Migrated_Bills_2026
 * while leaving _Stage_Migrated_Bills intact.
 */
function commitLegacyMigration_(billingSs, auditMeta) {
  var stageSheet = billingSs.getSheetByName(MIGRATION_STAGE_BILLS_SHEET);
  if (!stageSheet || stageSheet.getLastRow() < 2) {
    throw new Error('No staged rows found in ' + MIGRATION_STAGE_BILLS_SHEET + '. Run Dry-Run Staging first.');
  }

  var stageLastRow = stageSheet.getLastRow();
  var stageLastCol = stageSheet.getLastColumn();
  var stageValues = stageSheet.getRange(1, 1, stageLastRow, stageLastCol).getValues();

  var archiveSheet = billingSs.getSheetByName(MIGRATED_ARCHIVE_SHEET);
  if (!archiveSheet) {
    archiveSheet = billingSs.insertSheet(MIGRATED_ARCHIVE_SHEET);
  }

  try {
    archiveSheet.clearContents();
    archiveSheet.getRange(1, 1, stageValues.length, stageLastCol).setValues(stageValues);
    SpreadsheetApp.flush();

    var verifiedLastRow = archiveSheet.getLastRow();
    if (verifiedLastRow !== stageValues.length) {
      throw new Error('Row count verification failed (expected ' + stageValues.length + ', found ' + verifiedLastRow + ').');
    }
  } catch (commitErr) {
    // AUTOMATIC FAIL-SAFE ROLLBACK: never leave partial/corrupt data in Migrated_Bills_2026
    try {
      archiveSheet.clearContents();
      SpreadsheetApp.flush();
      invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);
    } catch (_) {}
    throw new Error('Commit failed and was automatically rolled back cleanly (Migrated_Bills_2026 cleared; staging tab preserved): ' + (commitErr && commitErr.message ? commitErr.message : String(commitErr)));
  }

  invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);

  var committedDataRows = stageValues.length - 1;
  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: MIGRATED_ARCHIVE_SHEET,
      actionType: 'BATCH_CREATE',
      recordKey: 'MIGRATION_COMMIT',
      targetRowIndex: 2,
      summary: 'Committed ' + committedDataRows + ' flat historical rows into ' + MIGRATED_ARCHIVE_SHEET,
      beforeObj: null,
      afterObj: { committedRows: committedDataRows, sourceSpreadsheetId: LEGACY_MIGRATION_SPREADSHEET_ID }
    })
  ]);

  var res = {
    committed: true,
    archiveSheetName: MIGRATED_ARCHIVE_SHEET,
    committedRows: committedDataRows,
    committedAt: new Date().toISOString()
  };
  if (warnAudit) res.auditWarning = warnAudit;
  return res;
}

/**
 * SAFEGUARD — Strictly Isolated Emergency Wipe for Migrated Archive ONLY.
 * Hard-pinned to MIGRATED_ARCHIVE_SHEET (Migrated_Bills_2026) and optional staging tabs.
 * Never deletes the tab itself (prevents #REF!), never touches any live tab or LUT_Accnts,
 * invalidates the 300s lookup cache immediately, and logs the reset in Audit_Change_Log.
 */
function clearMigratedArchiveSafe_(billingSs, includeStaging, auditMeta) {
  var archiveSheet = billingSs.getSheetByName(MIGRATED_ARCHIVE_SHEET);
  var clearedRows = 0;
  if (archiveSheet) {
    var existingLastRow = archiveSheet.getLastRow();
    clearedRows = Math.max(0, existingLastRow - 1);
    archiveSheet.clearContents();
  }

  var removedStagingTabs = [];
  if (includeStaging) {
    var stageNames = [MIGRATION_STAGE_BILLS_SHEET, MIGRATION_AUDIT_REVIEW_SHEET];
    for (var i = 0; i < stageNames.length; i++) {
      var st = billingSs.getSheetByName(stageNames[i]);
      if (st) {
        billingSs.deleteSheet(st);
        removedStagingTabs.push(stageNames[i]);
      }
    }
  }

  SpreadsheetApp.flush();
  invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: MIGRATED_ARCHIVE_SHEET,
      actionType: 'DELETE',
      recordKey: 'MIGRATION_RESET',
      targetRowIndex: 1,
      summary: 'Emergency wiped ' + clearedRows + ' rows strictly from ' + MIGRATED_ARCHIVE_SHEET + (removedStagingTabs.length ? (' (+ removed staging: ' + removedStagingTabs.join(', ') + ')') : ''),
      beforeObj: { previousDataRows: clearedRows },
      afterObj: { remainingRows: 0, removedStagingTabs: removedStagingTabs }
    })
  ]);

  var out = {
    cleared: true,
    archiveSheetName: MIGRATED_ARCHIVE_SHEET,
    clearedRows: clearedRows,
    removedStagingTabs: removedStagingTabs,
    clearedAt: new Date().toISOString()
  };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

/* ============= TRANSITORY CUTOVER & FORMULA-SAFE TEST WIPE (v2.7.0) ============= */

var TRANSITORY_META_HEADERS = [
  'Migrated Row',
  'Cutover Bucket',
  'Cutover Batch ID',
  'Staged At',
  'Staged By'
];

/**
 * Formula-Safe Operational Test Data Wipe.
 * Whitelisted strictly to SOA, Online_Payment, RFP_Request, and CV_OR.
 * Preserves row 1 headers, sheet tabs, and ALL formula cells (e.g., RFP_Request 1,000-row formula grid).
 * NEVER touches For_Process, Migrated_Bills_2026 (except optional reset of Migrated_To_Live tags),
 * IR_SiteSub, LUT_*, or User DB.
 */
function wipeOperationalTestDataSafe_(billingSs, options, auditMeta) {
  var requestedTabs = Array.isArray(options && options.tabs) ? options.tabs : [];
  var includeSandbox = Boolean(options && options.includeTransitorySandbox);
  var resetPromotedTags = Boolean(options && options.resetPromotedTags);

  var tabResults = [];
  var totalClearedRows = 0;

  for (var i = 0; i < requestedTabs.length; i++) {
    var rawName = String(requestedTabs[i] || '').trim();
    var normKey = rawName.toLowerCase();
    var canonicalName = WIPEABLE_TEST_TABS[normKey];
    if (!canonicalName) {
      throw new Error('Tab "' + rawName + '" is protected and cannot be wiped by test data cleanup.');
    }

    var sheet = findSheetCaseInsensitive_(billingSs, canonicalName);
    if (!sheet) {
      tabResults.push({
        sheetName: canonicalName,
        found: false,
        clearedRows: 0,
        preservedFormulas: false
      });
      continue;
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow <= 1 || lastCol === 0) {
      invalidateCachedTabPayload_(billingSs.getId(), canonicalName);
      tabResults.push({
        sheetName: sheet.getName(),
        found: true,
        clearedRows: 0,
        preservedFormulas: false
      });
      continue;
    }

    var meta = resolveHeaders_(sheet, 0);
    var startDataRow = meta.headerRowIndex + 1;
    if (lastRow < startDataRow) {
      invalidateCachedTabPayload_(billingSs.getId(), canonicalName);
      tabResults.push({
        sheetName: sheet.getName(),
        found: true,
        clearedRows: 0,
        preservedFormulas: false
      });
      continue;
    }

    var dataRowCount = lastRow - startDataRow + 1;
    var dataRange = sheet.getRange(startDataRow, 1, dataRowCount, lastCol);
    var dispValues = dataRange.getDisplayValues();
    var formulas = dataRange.getFormulas();

    var hasAnyFormula = false;
    var populatedRowCount = 0;
    for (var r = 0; r < dataRowCount; r++) {
      var rowHasManualData = false;
      for (var c = 0; c < lastCol; c++) {
        var f = String((formulas[r] && formulas[r][c]) || '').trim();
        if (f.indexOf('=') === 0) {
          hasAnyFormula = true;
        } else {
          var v = String((dispValues[r] && dispValues[r][c]) || '').trim();
          if (v !== '') rowHasManualData = true;
        }
      }
      if (rowHasManualData) populatedRowCount += 1;
    }

    if (hasAnyFormula) {
      var preservedMatrix = [];
      for (var r2 = 0; r2 < dataRowCount; r2++) {
        var nextRow = [];
        for (var c2 = 0; c2 < lastCol; c2++) {
          var f2 = String((formulas[r2] && formulas[r2][c2]) || '').trim();
          nextRow.push(f2.indexOf('=') === 0 ? f2 : '');
        }
        preservedMatrix.push(nextRow);
      }
      dataRange.setValues(preservedMatrix);
    } else {
      dataRange.clearContent();
    }

    invalidateCachedTabPayload_(billingSs.getId(), canonicalName);
    totalClearedRows += populatedRowCount;
    tabResults.push({
      sheetName: sheet.getName(),
      found: true,
      clearedRows: populatedRowCount,
      preservedFormulas: hasAnyFormula
    });
  }

  var clearedSandboxTabs = [];
  if (includeSandbox) {
    var sbClear = clearTransitorySandbox_(billingSs, { deleteTabs: false }, auditMeta);
    clearedSandboxTabs = sbClear.affectedTabs || [];
  }

  var revertedPromotedRows = 0;
  if (resetPromotedTags) {
    var archiveSheet = billingSs.getSheetByName(MIGRATED_ARCHIVE_SHEET);
    if (archiveSheet && archiveSheet.getLastRow() > 1) {
      var aMeta = resolveHeaders_(archiveSheet, 1);
      var statusIdx = findHeaderColumnIndex_(aMeta.headers, 'Migration Status');
      var notesIdx = findHeaderColumnIndex_(aMeta.headers, 'Migration Notes');
      if (statusIdx !== -1) {
        var aRowCount = archiveSheet.getLastRow() - aMeta.headerRowIndex;
        var statusRange = archiveSheet.getRange(aMeta.headerRowIndex + 1, statusIdx + 1, aRowCount, 1);
        var statusVals = statusRange.getValues();
        var notesRange = notesIdx !== -1
          ? archiveSheet.getRange(aMeta.headerRowIndex + 1, notesIdx + 1, aRowCount, 1)
          : null;
        var notesVals = notesRange ? notesRange.getValues() : null;

        for (var ar = 0; ar < aRowCount; ar++) {
          var st = String(statusVals[ar][0] || '').trim();
          if (/^migrated_to_live$/i.test(st) || /^promoted_to_live$/i.test(st)) {
            statusVals[ar][0] = 'Proceeded';
            if (notesVals) {
              var curNote = String(notesVals[ar][0] || '');
              notesVals[ar][0] = curNote.replace(/\s*\|\s*Promoted to Live[^\n|]*/gi, '').replace(/^Promoted to Live[^\n|]*(\s*\|\s*)?/gi, '').trim();
            }
            revertedPromotedRows += 1;
          }
        }
        if (revertedPromotedRows > 0) {
          statusRange.setValues(statusVals);
          if (notesRange && notesVals) {
            notesRange.setValues(notesVals);
          }
          invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);
        }
      }
    }
  }

  SpreadsheetApp.flush();

  var summaryParts = tabResults.map(function (t) {
    return t.sheetName + ' (' + t.clearedRows + ' rows' + (t.preservedFormulas ? ', formulas preserved' : '') + ')';
  });
  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: requestedTabs.join(', ') || 'Operational_Test_Data',
      actionType: 'DELETE',
      recordKey: 'TEST_DATA_WIPE',
      targetRowIndex: 2,
      summary: 'Wiped operational test data: ' + (summaryParts.join('; ') || 'none') +
        (clearedSandboxTabs.length ? (' | Cleared sandbox: ' + clearedSandboxTabs.join(', ')) : '') +
        (revertedPromotedRows > 0 ? (' | Reset ' + revertedPromotedRows + ' Migrated_To_Live tags') : ''),
      beforeObj: { tabs: tabResults },
      afterObj: { totalClearedRows: totalClearedRows, clearedSandboxTabs: clearedSandboxTabs, revertedPromotedRows: revertedPromotedRows }
    })
  ]);

  var out = {
    wiped: true,
    tabResults: tabResults,
    totalClearedRows: totalClearedRows,
    clearedSandboxTabs: clearedSandboxTabs,
    revertedPromotedRows: revertedPromotedRows,
    wipedAt: new Date().toISOString()
  };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

/**
 * Reads all separate transitory sandbox staging tabs (_Transitory_SOA, _Transitory_Online_Payment, _Transitory_RFP_Request).
 */
function readTransitorySandbox_(billingSs) {
  function readSingleSandboxTab_(tabName) {
    var sheet = billingSs.getSheetByName(tabName);
    if (!sheet || sheet.getLastRow() < 2 || sheet.getLastColumn() === 0) {
      return { exists: Boolean(sheet), headers: [], rows: [] };
    }
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    var values = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    var headers = (values[0] || []).map(function (h, idx) {
      var t = String(h || '').trim();
      return t || ('Column_' + indexToColumnLetter_(idx));
    });
    var migIdx = findHeaderColumnIndex_(headers, 'Migrated Row');
    var bucketIdx = findHeaderColumnIndex_(headers, 'Cutover Bucket');
    var batchIdx = findHeaderColumnIndex_(headers, 'Cutover Batch ID');
    var stagedAtIdx = findHeaderColumnIndex_(headers, 'Staged At');
    var stagedByIdx = findHeaderColumnIndex_(headers, 'Staged By');

    var rows = [];
    for (var r = 1; r < values.length; r++) {
      var rowArr = values[r];
      var hasVal = false;
      for (var c = 0; c < rowArr.length; c++) {
        if (String(rowArr[c] || '').trim() !== '') {
          hasVal = true;
          break;
        }
      }
      if (!hasVal) continue;
      var recordObj = {};
      for (var c2 = 0; c2 < headers.length; c2++) {
        recordObj[headers[c2]] = String(rowArr[c2] || '').trim();
      }
      rows.push({
        rowIndex: r + 1,
        migratedRow: migIdx !== -1 ? Number(String(rowArr[migIdx] || '').trim()) || 0 : 0,
        bucket: bucketIdx !== -1 ? String(rowArr[bucketIdx] || '').trim() : '',
        cutoverBatchId: batchIdx !== -1 ? String(rowArr[batchIdx] || '').trim() : '',
        stagedAt: stagedAtIdx !== -1 ? String(rowArr[stagedAtIdx] || '').trim() : '',
        stagedBy: stagedByIdx !== -1 ? String(rowArr[stagedByIdx] || '').trim() : '',
        record: recordObj
      });
    }
    return { exists: true, headers: headers, rows: rows };
  }

  var soaData = readSingleSandboxTab_(TRANSITORY_SOA_SHEET);
  var onlineData = readSingleSandboxTab_(TRANSITORY_ONLINE_SHEET);
  var rfpData = readSingleSandboxTab_(TRANSITORY_RFP_SHEET);

  var stagedMigSet = {};
  var stagedMigratedRows = [];
  function collectMigRows_(list) {
    for (var i = 0; i < list.length; i++) {
      var mr = list[i].migratedRow;
      if (mr > 0 && !stagedMigSet[mr]) {
        stagedMigSet[mr] = true;
        stagedMigratedRows.push(mr);
      }
    }
  }
  collectMigRows_(soaData.rows);
  collectMigRows_(onlineData.rows);
  collectMigRows_(rfpData.rows);

  return {
    soaRows: soaData.rows,
    onlinePaymentRows: onlineData.rows,
    rfpRows: rfpData.rows,
    stagedMigratedRows: stagedMigratedRows,
    counts: {
      soa: soaData.rows.length,
      onlinePayment: onlineData.rows.length,
      rfp: rfpData.rows.length,
      uniqueMigratedRows: stagedMigratedRows.length
    },
    loadedAt: new Date().toISOString()
  };
}

/**
 * Stages selected migrated records into separate _Transitory_* test sheets ONLY.
 * Zero writes to live SOA, Online_Payment, RFP_Request, CV_OR, or Migrated_Bills_2026.
 */
function stageTransitorySandbox_(billingSs, body, auditMeta) {
  var items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    throw new Error('Select at least one migrated record to stage into the transitory sandbox.');
  }

  var batchId = String(body.batchId || ('CUTOVER-SB-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss')));
  var stagedAt = new Date().toISOString();
  var stagedBy = String((auditMeta && auditMeta.actorUsername) || 'user');

  // Read currently staged Migrated Row IDs per sandbox tab so we never double-stage the same row
  var existingSandbox = readTransitorySandbox_(billingSs);
  var existingSoaMig = {};
  var existingOnlineMig = {};
  var existingRfpMig = {};
  existingSandbox.soaRows.forEach(function (r) { if (r.migratedRow) existingSoaMig[r.migratedRow] = true; });
  existingSandbox.onlinePaymentRows.forEach(function (r) { if (r.migratedRow) existingOnlineMig[r.migratedRow] = true; });
  existingSandbox.rfpRows.forEach(function (r) { if (r.migratedRow) existingRfpMig[r.migratedRow] = true; });

  var soaToAppend = [];
  var onlineToAppend = [];
  var rfpToAppend = [];
  var skippedAlreadyStagedCount = 0;

  function withMeta_(rec, migRow, bucket) {
    var out = {};
    out['Migrated Row'] = migRow;
    out['Cutover Bucket'] = bucket;
    out['Cutover Batch ID'] = batchId;
    out['Staged At'] = stagedAt;
    out['Staged By'] = stagedBy;
    if (rec && typeof rec === 'object') {
      Object.keys(rec).forEach(function (k) {
        out[k] = rec[k];
      });
    }
    return out;
  }

  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var migRow = Number(it.migratedRow || 0);
    var bucket = String(it.bucket || '');
    var addedAny = false;

    if (it.soaRecord && (!migRow || !existingSoaMig[migRow])) {
      soaToAppend.push(withMeta_(it.soaRecord, migRow, bucket));
      if (migRow) existingSoaMig[migRow] = true;
      addedAny = true;
    }
    if (it.onlinePaymentRecord && (!migRow || !existingOnlineMig[migRow])) {
      onlineToAppend.push(withMeta_(it.onlinePaymentRecord, migRow, bucket));
      if (migRow) existingOnlineMig[migRow] = true;
      addedAny = true;
    }
    if (it.rfpRecord && (!migRow || !existingRfpMig[migRow])) {
      rfpToAppend.push(withMeta_(it.rfpRecord, migRow, bucket));
      if (migRow) existingRfpMig[migRow] = true;
      addedAny = true;
    }
    if (!addedAny) {
      skippedAlreadyStagedCount += 1;
    }
  }

  function mergeHeaders_(baseHeaders) {
    var out = TRANSITORY_META_HEADERS.slice();
    var seen = {};
    out.forEach(function (h) { seen[normalizeMigKey_(h)] = true; });
    (baseHeaders || []).forEach(function (h) {
      var t = String(h || '').trim();
      if (t && !seen[normalizeMigKey_(t)]) {
        seen[normalizeMigKey_(t)] = true;
        out.push(t);
      }
    });
    return out;
  }

  if (soaToAppend.length > 0) {
    batchAppendOperationalRows_(
      billingSs,
      TRANSITORY_SOA_SHEET,
      null,
      soaToAppend,
      1,
      mergeHeaders_(body.soaHeaders),
      true
    );
  }
  if (onlineToAppend.length > 0) {
    batchAppendOperationalRows_(
      billingSs,
      TRANSITORY_ONLINE_SHEET,
      null,
      onlineToAppend,
      1,
      mergeHeaders_(body.onlinePaymentHeaders),
      true
    );
  }
  if (rfpToAppend.length > 0) {
    batchAppendOperationalRows_(
      billingSs,
      TRANSITORY_RFP_SHEET,
      null,
      rfpToAppend,
      1,
      mergeHeaders_(body.rfpHeaders),
      true
    );
  }

  SpreadsheetApp.flush();

  return {
    batchId: batchId,
    stagedCount: items.length - skippedAlreadyStagedCount,
    skippedAlreadyStagedCount: skippedAlreadyStagedCount,
    countsByTab: {
      soa: soaToAppend.length,
      onlinePayment: onlineToAppend.length,
      rfp: rfpToAppend.length
    },
    stagedAt: stagedAt
  };
}

/**
 * Clears either specific migratedRow entries or all rows (or deletes tabs) from _Transitory_* sandbox tabs ONLY.
 */
function clearTransitorySandbox_(billingSs, body, auditMeta) {
  var targetMigRows = Array.isArray(body && body.migratedRows) ? body.migratedRows : null;
  var deleteTabs = Boolean(body && body.deleteTabs);
  var migRowSet = null;
  if (targetMigRows && targetMigRows.length > 0) {
    migRowSet = {};
    for (var m = 0; m < targetMigRows.length; m++) {
      var n = Number(targetMigRows[m] || 0);
      if (n > 0) migRowSet[n] = true;
    }
  }

  var tabNames = [TRANSITORY_SOA_SHEET, TRANSITORY_ONLINE_SHEET, TRANSITORY_RFP_SHEET];
  var affectedTabs = [];
  var removedRowsTotal = 0;

  for (var t = 0; t < tabNames.length; t++) {
    var sheet = billingSs.getSheetByName(tabNames[t]);
    if (!sheet) continue;

    if (deleteTabs && !migRowSet) {
      var countDel = Math.max(0, sheet.getLastRow() - 1);
      billingSs.deleteSheet(sheet);
      removedRowsTotal += countDel;
      affectedTabs.push(tabNames[t]);
      continue;
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow <= 1 || lastCol === 0) continue;

    if (!migRowSet) {
      var clearedCount = lastRow - 1;
      sheet.getRange(2, 1, clearedCount, lastCol).clearContent();
      removedRowsTotal += clearedCount;
      affectedTabs.push(tabNames[t]);
    } else {
      var allVals = sheet.getRange(1, 1, lastRow, lastCol).getValues();
      var headers = allVals[0] || [];
      var migIdx = findHeaderColumnIndex_(headers.map(String), 'Migrated Row');
      if (migIdx === -1) continue;
      var kept = [headers];
      var removedHere = 0;
      for (var r = 1; r < allVals.length; r++) {
        var rMig = Number(String(allVals[r][migIdx] || '').trim()) || 0;
        if (rMig > 0 && migRowSet[rMig]) {
          removedHere += 1;
        } else {
          kept.push(allVals[r]);
        }
      }
      if (removedHere > 0) {
        sheet.clearContents();
        sheet.getRange(1, 1, kept.length, lastCol).setValues(kept);
        removedRowsTotal += removedHere;
        affectedTabs.push(tabNames[t]);
      }
    }
  }

  SpreadsheetApp.flush();
  return {
    cleared: true,
    removedRowsTotal: removedRowsTotal,
    affectedTabs: affectedTabs,
    deletedTabs: Boolean(deleteTabs && !migRowSet),
    clearedAt: new Date().toISOString()
  };
}

/**
 * Permanent Transitory Promotion:
 * 1. Verifies each selected row in Migrated_Bills_2026 is not already Migrated_To_Live / Cancelled.
 * 2. Appends mapped records to live SOA, Online_Payment, and/or RFP_Request (preserving all formulas!).
 * 3. Permanently tags promoted rows in Migrated_Bills_2026:
 *      Migration Status -> "Migrated_To_Live"
 *      Migration Notes  -> appends "| Promoted to Live (<targets>) on <YYYY-MM-DD> by <actor> [Batch <id>, SOA <soaId>]"
 * 4. Optionally removes promoted rows from _Transitory_* sandbox tabs.
 * 5. Invalidates caches and writes Audit_Change_Log entries.
 */
function promoteTransitoryToLive_(billingSs, body, auditMeta) {
  var items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    throw new Error('Select at least one migrated record to promote to live tables.');
  }

  var archiveSheet = billingSs.getSheetByName(MIGRATED_ARCHIVE_SHEET);
  if (!archiveSheet || archiveSheet.getLastRow() < 2) {
    throw new Error('Migrated archive sheet "' + MIGRATED_ARCHIVE_SHEET + '" has no data rows.');
  }

  var aMeta = resolveHeaders_(archiveSheet, 1);
  var statusColIdx = findHeaderColumnIndex_(aMeta.headers, 'Migration Status');
  var notesColIdx = findHeaderColumnIndex_(aMeta.headers, 'Migration Notes');
  if (statusColIdx === -1) {
    throw new Error('Column "Migration Status" was not found in ' + MIGRATED_ARCHIVE_SHEET + '.');
  }

  var archiveLastRow = archiveSheet.getLastRow();
  var aRowCount = archiveLastRow - aMeta.headerRowIndex;
  var statusRange = archiveSheet.getRange(aMeta.headerRowIndex + 1, statusColIdx + 1, aRowCount, 1);
  var statusVals = statusRange.getValues();
  var notesRange = notesColIdx !== -1
    ? archiveSheet.getRange(aMeta.headerRowIndex + 1, notesColIdx + 1, aRowCount, 1)
    : null;
  var notesVals = notesRange ? notesRange.getValues() : null;

  var batchId = String(body.batchId || ('CUTOVER-LIVE-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss')));
  var actorName = String((auditMeta && auditMeta.actorUsername) || 'user');
  var todayIso = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');

  var soaRecords = [];
  var onlineRecords = [];
  var rfpRecords = [];
  var promotedItems = [];
  var skippedAlreadyPromotedCount = 0;

  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var migRow = Number(it.migratedRow || 0);
    if (migRow <= aMeta.headerRowIndex || migRow > archiveLastRow) {
      continue;
    }
    var arrOffset = migRow - (aMeta.headerRowIndex + 1);
    var curStatus = String(statusVals[arrOffset][0] || '').trim();
    if (/migrated_to_live|promoted_to_live|cancel|duplicate_superseded/i.test(curStatus)) {
      skippedAlreadyPromotedCount += 1;
      continue;
    }

    var targets = [];
    if (it.soaRecord) {
      soaRecords.push(it.soaRecord);
      targets.push('SOA');
    }
    if (it.onlinePaymentRecord) {
      onlineRecords.push(it.onlinePaymentRecord);
      targets.push('Online_Payment');
    }
    if (it.rfpRecord) {
      rfpRecords.push(it.rfpRecord);
      targets.push('RFP_Request');
    }

    promotedItems.push({
      migratedRow: migRow,
      arrOffset: arrOffset,
      soaId: String(it.soaId || ''),
      targetsLabel: targets.join(' + ') || 'Live'
    });
  }

  if (promotedItems.length === 0) {
    return {
      promoted: false,
      batchId: batchId,
      promotedCount: 0,
      skippedAlreadyPromotedCount: skippedAlreadyPromotedCount,
      countsByTab: { soa: 0, onlinePayment: 0, rfp: 0 },
      taggedMigratedRows: [],
      promotedAt: new Date().toISOString()
    };
  }

  // 1. Append to live operational tabs (formula-preserving via batchAppendOperationalRows_)
  if (soaRecords.length > 0) {
    batchAppendOperationalRows_(billingSs, 'SOA', null, soaRecords, 0, body.soaHeaders || null, false);
    invalidateCachedTabPayload_(billingSs.getId(), 'SOA');
  }
  if (onlineRecords.length > 0) {
    batchAppendOperationalRows_(billingSs, 'Online_Payment', null, onlineRecords, 0, body.onlinePaymentHeaders || null, true);
    invalidateCachedTabPayload_(billingSs.getId(), 'Online_Payment');
  }
  if (rfpRecords.length > 0) {
    batchAppendOperationalRows_(billingSs, 'RFP_Request', null, rfpRecords, 0, body.rfpHeaders || null, false);
    invalidateCachedTabPayload_(billingSs.getId(), 'RFP_Request');
  }

  // 2. Permanently tag promoted rows in Migrated_Bills_2026
  var taggedRows = [];
  for (var p = 0; p < promotedItems.length; p++) {
    var pi = promotedItems[p];
    statusVals[pi.arrOffset][0] = 'Migrated_To_Live';
    if (notesVals) {
      var prevNote = String(notesVals[pi.arrOffset][0] || '').trim();
      var stamp = 'Promoted to Live (' + pi.targetsLabel + ') on ' + todayIso + ' by ' + actorName +
        ' [Batch ' + batchId + (pi.soaId ? (', SOA ' + pi.soaId) : '') + ']';
      notesVals[pi.arrOffset][0] = prevNote ? (prevNote + ' | ' + stamp) : stamp;
    }
    taggedRows.push(pi.migratedRow);
  }
  statusRange.setValues(statusVals);
  if (notesRange && notesVals) {
    notesRange.setValues(notesVals);
  }
  invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);

  // 3. Optionally clean promoted rows out of _Transitory_* sandbox tabs
  if (body.removeFromSandbox !== false) {
    clearTransitorySandbox_(billingSs, { migratedRows: taggedRows }, auditMeta);
  }

  SpreadsheetApp.flush();

  // 4. Write audit log summary
  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: MIGRATED_ARCHIVE_SHEET,
      actionType: 'BATCH_CREATE',
      recordKey: batchId,
      targetRowIndex: taggedRows[0] || 2,
      batchId: batchId,
      summary: 'Promoted ' + promotedItems.length + ' migrated row(s) to live tables (SOA: ' + soaRecords.length +
        ', Online_Payment: ' + onlineRecords.length + ', RFP_Request: ' + rfpRecords.length + ') and tagged Migrated_To_Live.',
      beforeObj: { migratedRows: taggedRows.slice(0, 50) },
      afterObj: {
        status: 'Migrated_To_Live',
        promotedCount: promotedItems.length,
        countsByTab: { soa: soaRecords.length, onlinePayment: onlineRecords.length, rfp: rfpRecords.length }
      }
    })
  ]);

  var result = {
    promoted: true,
    batchId: batchId,
    promotedCount: promotedItems.length,
    skippedAlreadyPromotedCount: skippedAlreadyPromotedCount,
    countsByTab: {
      soa: soaRecords.length,
      onlinePayment: onlineRecords.length,
      rfp: rfpRecords.length
    },
    taggedMigratedRows: taggedRows,
    promotedAt: new Date().toISOString()
  };
  if (warnAudit) result.auditWarning = warnAudit;
  return result;
}

/* ==================== ACCOUNT & BILLER MIGRATION (v2.8.0) ==================== */

function isLegitimateUtilityAccountNo_(accountNo, txType, biller, rfpNo) {
  var acc = cleanLegacyCell_(accountNo);
  if (!acc) return false;
  if (isLegacyErrorCell_(acc)) return false;
  if (isLikelyNonSoaFeeRow_(acc, txType, biller, rfpNo || 'CHECK')) return false;
  // Utility account / service IDs contain at least 4 digits (filters out free-text fee/memo labels)
  var digitsOnly = acc.replace(/\D/g, '');
  if (digitsOnly.length < 4) return false;
  return true;
}

function normalizeAccountMigrationKey_(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function normalizeUtilityTypePowerWater_(rawType, rawGroup, rawBiller) {
  var combined = [rawType, rawGroup, rawBiller].join(' ').toLowerCase();
  if (/water|mwss|maynilad|manila water|primewater|hiyas|water district|bpw|waterworks/.test(combined)) {
    return 'WATER';
  }
  if (/electric|power|meralco|streetlight|batelec|pelco|canoreco|veco|casureco|ileco|more power|celcor|sfelapco|presco|tarlac|pampanga rural|electricity/.test(combined)) {
    return 'POWER';
  }
  var t = String(rawType || '').trim().toUpperCase();
  if (t === 'ELECTRIC' || t === 'ELECTRICITY' || t === 'POWER') return 'POWER';
  if (t === 'WATER') return 'WATER';
  return t || 'POWER';
}

function parseBlockAndLot_(rawBlkLot) {
  var s = String(rawBlkLot || '').trim();
  if (!s || s === '0' || s === '-' || s.toLowerCase() === 'n/a') {
    return { block: '', lot: '' };
  }
  var blkMatch = s.match(/b(?:lk|lock)?\.?\s*([a-z0-9-]+)/i);
  var lotMatch = s.match(/l(?:ot)?\.?\s*([a-z0-9-]+)/i);
  if (blkMatch || lotMatch) {
    return {
      block: blkMatch ? blkMatch[1].trim() : '',
      lot: lotMatch ? lotMatch[1].trim() : ''
    };
  }
  return { block: s, lot: '' };
}

function normalizeLegacyMonthDateIso_(raw, fallbackIso) {
  var s = String(raw || '').trim();
  if (!s || s === '-' || s === '0') return fallbackIso || '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var d = new Date(s);
  if (!isNaN(d.getTime()) && d.getFullYear() >= 2000 && d.getFullYear() <= 2099) {
    return Utilities.formatDate(d, Session.getScriptTimeZone() || 'Asia/Manila', 'yyyy-MM-dd');
  }
  // Handle "Jul 2024" / "March 2025"
  var myMatch = s.match(/^([A-Za-z]{3,9})\s+(\d{4})$/);
  if (myMatch) {
    var d2 = new Date(myMatch[1] + ' 1, ' + myMatch[2]);
    if (!isNaN(d2.getTime())) {
      return Utilities.formatDate(d2, Session.getScriptTimeZone() || 'Asia/Manila', 'yyyy-MM-dd');
    }
  }
  return fallbackIso || '';
}

function makeBillerCode_(billerName) {
  var clean = String(billerName || '').trim().toUpperCase().replace(/[^A-Z0-9\s]/g, ' ');
  var words = clean.split(/\s+/).filter(function (w) {
    return w && ['INC', 'CORP', 'CORPORATION', 'CO', 'THE', 'OF', 'AND'].indexOf(w) === -1;
  });
  if (words.length === 0) return 'BILLER';
  if (words.length === 1) return words[0].slice(0, 10);
  if (words[0].length <= 6 && words.length === 2) return (words[0] + '_' + words[1].slice(0, 4)).slice(0, 12);
  var initials = words.map(function (w) { return w.charAt(0); }).join('');
  return initials.length >= 3 ? initials.slice(0, 10) : (words[0].slice(0, 6) + initials).slice(0, 10);
}

function inferDefaultRfpFormat_(utilityType, smeGroup) {
  var g = String(smeGroup || '').toLowerCase();
  if (g.indexOf('streetlight') !== -1) return 'Streetlights';
  if (utilityType === 'WATER') return 'Water';
  return 'Electricity';
}

function readOptionalOperationalSheet_(ss, sheetName) {
  try {
    return readOperationalSheet_(ss, sheetName, 0, 0, 0, false);
  } catch (err) {
    return {
      sheetName: sheetName,
      missing: true,
      headerRowIndex: 1,
      headers: [],
      totalRows: 0,
      rows: []
    };
  }
}

/**
 * STAGE 1 (READ-ONLY): Inspects POWER WATER BILLS (Database + RFP_Request) alongside
 * Utility Bill V2027 (Migrated_Bills_2026, LUT_Sites, LUT_Dropdown, existing LUT_Billers/LUT_Accnts)
 * and classifies every discovered account into 4 reconciliation buckets without writing anything.
 */
function inspectAccountMigration_(legacySs, billingSs) {
  var dbSheet = findSheetFuzzy_(legacySs, ['Database', 'Data base', 'Data_base', 'DB']);
  var rfpSheet = findSheetFuzzy_(legacySs, ['RFP_Request', 'RFP Request', 'RFP']);

  // 1. Read LUT_Sites (SiteCode -> Developer) & LUT_Dropdown (Biller -> Suggested Pay Type)
  var siteDevMap = {};
  var sitesRes = readOptionalOperationalSheet_(billingSs, 'LUT_Sites');
  for (var si = 0; si < sitesRes.rows.length; si++) {
    var sr = sitesRes.rows[si].values || [];
    var sCode = String(sr[0] || '').trim();
    var sDev = String(sr[2] || '').trim();
    if (sCode) siteDevMap[sCode.toLowerCase()] = sDev;
  }

  var dropdownPayMap = {};
  var dropdownRawBillers = [];
  var dropRes = readOptionalOperationalSheet_(billingSs, 'LUT_Dropdown');
  for (var di = 0; di < dropRes.rows.length; di++) {
    var dr = dropRes.rows[di].values || [];
    var bName = String(dr[7] || '').trim(); // Col H
    var pType = String(dr[8] || '').trim(); // Col I
    if (bName) {
      dropdownPayMap[bName.toLowerCase()] = pType;
      dropdownRawBillers.push(bName);
    }
  }

  var existingAccntsRes = readOptionalOperationalSheet_(billingSs, 'LUT_Accnts');
  var existingBillersRes = readOptionalOperationalSheet_(billingSs, 'LUT_Billers');
  var migratedRes = readOptionalOperationalSheet_(billingSs, MIGRATED_ARCHIVE_SHEET);

  // 2. Read legacy Database (Cols A:O, Header Row 2 or detected)
  var dbRecords = [];
  var dbByKey = {};
  var dbBySiteBiller = {};
  if (dbSheet && dbSheet.getLastRow() >= 2) {
    var dbCols = Math.min(dbSheet.getLastColumn(), 16);
    var dbGrid = dbSheet.getRange(1, 1, dbSheet.getLastRow(), dbCols).getDisplayValues();
    var dbHeaderIdx = 0;
    for (var hi = 0; hi < Math.min(dbGrid.length, 5); hi++) {
      var joined = dbGrid[hi].join(' ').toLowerCase();
      if (joined.indexOf('service id') !== -1 || joined.indexOf('account') !== -1) {
        dbHeaderIdx = hi;
        break;
      }
    }
    for (var r = dbHeaderIdx + 1; r < dbGrid.length; r++) {
      var row = dbGrid[r];
      var accNo = String(row[0] || '').trim();
      var canNo = String(row[1] || '').trim();
      if (!accNo && !canNo) continue;
      if (accNo.toLowerCase() === 'service id no.') continue;
      var companyName = String(row[2] || '').trim();
      var rawType = String(row[3] || '').trim();
      var site = String(row[4] || '').trim();
      var serviceRate = String(row[5] || '').trim();
      if (serviceRate === '0' || serviceRate === '-') serviceRate = '';
      var smeType = String(row[6] || '').trim();
      var provider = String(row[7] || '').trim();
      var rawBlkLotStr = String(row[8] || '').trim();
      var cleanLocation = (!rawBlkLotStr || rawBlkLotStr === '0' || rawBlkLotStr === '-' || rawBlkLotStr.toLowerCase() === 'n/a') ? '' : rawBlkLotStr;
      var blkLot = parseBlockAndLot_(row[8]);
      var serviceAddress = String(row[9] || '').trim();
      var status0725 = String(row[10] || '').trim().toUpperCase() || 'ACTIVE';
      var dateActive = normalizeLegacyMonthDateIso_(row[13], '2025-07-01');
      var dateInactive = normalizeLegacyMonthDateIso_(row[14], '');
      var devCode = normalizeLegacyDeveloperCode_(companyName) || (site ? (siteDevMap[site.toLowerCase()] || '') : '');
      var utilType = normalizeUtilityTypePowerWater_(rawType, smeType, provider);

      var rec = {
        dbRowIndex: r + 1,
        accountNo: accNo,
        accountNoAlt: canNo === '0' || canNo === '-' ? '' : canNo,
        developer: devCode,
        utilityType: utilType,
        site: site,
        modifier: serviceRate,
        group: smeType,
        biller: provider,
        block: blkLot.block,
        lot: blkLot.lot,
        location: cleanLocation,
        usedFor: serviceAddress,
        status: status0725,
        dateActive: dateActive,
        dateInactive: dateInactive
      };
      dbRecords.push(rec);
      var kAcc = normalizeAccountMigrationKey_(accNo);
      if (kAcc && !dbByKey[kAcc]) dbByKey[kAcc] = rec;
      var kAlt = normalizeAccountMigrationKey_(rec.accountNoAlt);
      if (kAlt && !dbByKey[kAlt]) dbByKey[kAlt] = rec;

      var sbKey = (site.toLowerCase() + '||' + provider.toLowerCase());
      if (site || provider) {
        if (!dbBySiteBiller[sbKey]) dbBySiteBiller[sbKey] = [];
        dbBySiteBiller[sbKey].push(rec);
      }
    }
  }

  // 3. Build verified SOA_BILL account set from Migrated_Bills_2026 (already cleaned by RFP_Request migration)
  var migratedLegitSet = {};
  var migratedMetaByKey = {};
  if (migratedRes && migratedRes.rows.length > 0) {
    var mHMap0 = {};
    for (var mc0 = 0; mc0 < migratedRes.headers.length; mc0++) {
      var mn0 = String(migratedRes.headers[mc0] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (mn0 && mHMap0[mn0] === undefined) mHMap0[mn0] = mc0;
    }
    var mIdxAcc0 = mHMap0.accountno !== undefined ? mHMap0.accountno : 5;
    var mIdxBiller0 = mHMap0.biller !== undefined ? mHMap0.biller : 7;
    var mIdxSite0 = mHMap0.site !== undefined ? mHMap0.site : 8;
    var mIdxDev0 = mHMap0.developer !== undefined ? mHMap0.developer : 9;
    var mIdxKind0 = mHMap0.recordkind !== undefined ? mHMap0.recordkind : 2;
    var mIdxTx0 = mHMap0.transactiontype !== undefined ? mHMap0.transactiontype : (mHMap0.type !== undefined ? mHMap0.type : 6);
    for (var mr0 = 0; mr0 < migratedRes.rows.length; mr0++) {
      var mv0 = migratedRes.rows[mr0].values || [];
      var mKind = String(mv0[mIdxKind0] || '').trim().toUpperCase();
      if (mKind && mKind !== 'SOA_BILL') continue;
      var mAcc0 = cleanLegacyCell_(mv0[mIdxAcc0]);
      var mBiller0 = cleanLegacyCell_(mv0[mIdxBiller0]);
      var mTx0 = cleanLegacyCell_(mv0[mIdxTx0]);
      if (!isLegitimateUtilityAccountNo_(mAcc0, mTx0, mBiller0, 'MIG')) continue;
      var mk0 = normalizeAccountMigrationKey_(mAcc0);
      if (!mk0) continue;
      migratedLegitSet[mk0] = true;
      if (!migratedMetaByKey[mk0]) {
        migratedMetaByKey[mk0] = {
          biller: mBiller0,
          site: cleanLegacyCell_(mv0[mIdxSite0]),
          developer: cleanLegacyCell_(mv0[mIdxDev0])
        };
      }
    }
  }

  // 4. Read legacy RFP_Request working accounts (strictly filtering out non-SOA fees & non-account text via RFP_Request migration rules)
  var rfpAccountsMap = {};
  var filteredNonAccountCount = 0;
  var filteredNonAccountSamples = [];
  var filteredSampleSeen = {};
  if (rfpSheet && rfpSheet.getLastRow() >= 2) {
    var rCols = Math.min(rfpSheet.getLastColumn(), 24);
    var rGrid = rfpSheet.getRange(1, 1, rfpSheet.getLastRow(), rCols).getDisplayValues();
    var rHeaders = rGrid[0] || [];
    var rHMap = {};
    for (var hc = 0; hc < rHeaders.length; hc++) {
      var hNorm = String(rHeaders[hc] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (hNorm && rHMap[hNorm] === undefined) rHMap[hNorm] = hc;
    }
    var idxAcc = rHMap.accountnumber !== undefined ? rHMap.accountnumber : (rHMap.accountno !== undefined ? rHMap.accountno : 0);
    var idxYear = rHMap.year !== undefined ? rHMap.year : 1;
    var idxMonth = rHMap.month !== undefined ? rHMap.month : 2;
    var idxBiller = rHMap.biller !== undefined ? rHMap.biller : (rHMap.payee !== undefined ? rHMap.payee : 3);
    var idxStatus = rHMap.accountstatus !== undefined ? rHMap.accountstatus : 4;
    var idxSite = rHMap.site !== undefined ? rHMap.site : 5;
    var idxDev = rHMap.developer !== undefined ? rHMap.developer : 6;
    var idxType = rHMap.type !== undefined ? rHMap.type : 7;
    var idxTx = rHMap.transactiontype !== undefined ? rHMap.transactiontype : idxType;
    var idxPay = rHMap.paytype !== undefined ? rHMap.paytype : 15;
    var idxRfpNo = rHMap.rfpno !== undefined ? rHMap.rfpno : 16;
    var idxRfpDate = rHMap.rfpdate !== undefined ? rHMap.rfpdate : 17;
    var idxCancel = rHMap.rfpcancel !== undefined ? rHMap.rfpcancel : 20;

    for (var rr = 1; rr < rGrid.length; rr++) {
      var rv = rGrid[rr];
      var rAccRaw = String(rv[idxAcc] || '').trim();
      if (!rAccRaw) continue;
      if (String(rv[idxCancel] || '').trim().toLowerCase().indexOf('cancel') !== -1) continue;
      var rBiller = cleanLegacyCell_(rv[idxBiller]);
      var rGroup = cleanLegacyCell_(rv[idxType]);
      var rTx = cleanLegacyCell_(rv[idxTx]);
      var rNo = cleanLegacyCell_(rv[idxRfpNo]);
      if (!isLegitimateUtilityAccountNo_(rAccRaw, rTx, rBiller, rNo)) {
        filteredNonAccountCount += 1;
        if (!filteredSampleSeen[rAccRaw] && filteredNonAccountSamples.length < 15) {
          filteredSampleSeen[rAccRaw] = true;
          filteredNonAccountSamples.push(rAccRaw);
        }
        continue;
      }
      var rAcc = cleanLegacyCell_(rAccRaw);
      var rk = normalizeAccountMigrationKey_(rAcc);
      if (!rk) continue;
      var rSite = cleanLegacyCell_(rv[idxSite]);
      var rDev = normalizeLegacyDeveloperCode_(rv[idxDev]) || (rSite ? (siteDevMap[rSite.toLowerCase()] || '') : '');
      var rStat = cleanLegacyCell_(rv[idxStatus]).toUpperCase();
      var rPay = cleanLegacyCell_(rv[idxPay]);
      var rDate = normalizeLegacyMonthDateIso_(rv[idxRfpDate], '');
      var rPeriod = [cleanLegacyCell_(rv[idxMonth]), cleanLegacyCell_(rv[idxYear])].filter(Boolean).join(' ');
      var migMeta = migratedMetaByKey[rk];
      if (!rBiller && migMeta && migMeta.biller) rBiller = migMeta.biller;
      if (!rSite && migMeta && migMeta.site) rSite = migMeta.site;
      if (!rDev && migMeta && migMeta.developer) rDev = migMeta.developer;

      if (!rfpAccountsMap[rk]) {
        rfpAccountsMap[rk] = {
          accountNo: rAcc,
          biller: rBiller,
          site: rSite,
          developer: rDev,
          group: rGroup,
          status: rStat || 'ACTIVE',
          payType: rPay,
          rfpCount: 1,
          latestRfpNo: rNo,
          latestRfpDate: rDate,
          latestPeriod: rPeriod,
          verifiedInMigratedSoa: Boolean(migratedLegitSet[rk]),
          source: 'RFP_Request'
        };
      } else {
        var existing = rfpAccountsMap[rk];
        existing.rfpCount += 1;
        if (rBiller && !existing.biller) existing.biller = rBiller;
        if (rSite) existing.site = rSite;
        if (rDev) existing.developer = rDev;
        if (rGroup) existing.group = rGroup;
        if (rStat) existing.status = rStat;
        if (rDate && (!existing.latestRfpDate || rDate >= existing.latestRfpDate)) {
          existing.latestRfpDate = rDate;
          if (rNo) existing.latestRfpNo = rNo;
          if (rPeriod) existing.latestPeriod = rPeriod;
        }
      }
    }
  }

  // 4. Classify into 3 Account Buckets + 1 Biller Normalization Bucket
  var matchedWorking = [];
  var databaseOnlyHistorical = [];
  var rfpOnlyCandidates = [];
  var matchedDbKeys = {};
  var rawBillerStats = {};

  function trackBiller_(rawName, utilType, smeGroup) {
    var clean = String(rawName || '').trim();
    if (!clean || clean === '-' || clean === '0') return;
    var norm = clean.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!norm) return;
    if (!rawBillerStats[norm]) {
      rawBillerStats[norm] = {
        normKey: norm,
        canonicalName: clean,
        aliases: [clean],
        utilityType: utilType || 'POWER',
        defaultPayType: dropdownPayMap[clean.toLowerCase()] || '',
        defaultRfpFormat: inferDefaultRfpFormat_(utilType || 'POWER', smeGroup || ''),
        accountCount: 1
      };
    } else {
      var st = rawBillerStats[norm];
      st.accountCount += 1;
      if (st.aliases.indexOf(clean) === -1) st.aliases.push(clean);
      if (!st.defaultPayType && dropdownPayMap[clean.toLowerCase()]) {
        st.defaultPayType = dropdownPayMap[clean.toLowerCase()];
      }
      // Prefer mixed/proper-cased name over ALL CAPS
      if (st.canonicalName === st.canonicalName.toUpperCase() && clean !== clean.toUpperCase()) {
        st.canonicalName = clean;
      }
    }
  }

  for (var di2 = 0; di2 < dropdownRawBillers.length; di2++) {
    var dB = dropdownRawBillers[di2];
    trackBiller_(dB, normalizeUtilityTypePowerWater_('', '', dB), '');
    // Adjust seeded count back by 1 so accountCount reflects actual accounts
    var dNorm = dB.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (rawBillerStats[dNorm]) rawBillerStats[dNorm].accountCount = Math.max(0, rawBillerStats[dNorm].accountCount - 1);
  }

  for (var i = 0; i < dbRecords.length; i++) {
    var dbRec = dbRecords[i];
    var k1 = normalizeAccountMigrationKey_(dbRec.accountNo);
    var k2 = normalizeAccountMigrationKey_(dbRec.accountNoAlt);
    var rfpMatch = (k1 && rfpAccountsMap[k1]) || (k2 && rfpAccountsMap[k2]) || null;

    if (rfpMatch) {
      if (k1) matchedDbKeys[k1] = true;
      if (k2) matchedDbKeys[k2] = true;
      var mKey = normalizeAccountMigrationKey_(rfpMatch.accountNo);
      matchedDbKeys[mKey] = true;

      var mergedBiller = dbRec.biller || rfpMatch.biller;
      var mergedSite = rfpMatch.site || dbRec.site;
      var mergedDev = rfpMatch.developer || dbRec.developer;
      var mergedGroup = rfpMatch.group || dbRec.group;
      var mergedUtil = normalizeUtilityTypePowerWater_(dbRec.utilityType, mergedGroup, mergedBiller);
      var hasConflict = (dbRec.status !== 'ACTIVE' && rfpMatch.status === 'ACTIVE');

      trackBiller_(mergedBiller, mergedUtil, mergedGroup);
      matchedWorking.push({
        dbRowIndex: dbRec.dbRowIndex,
        accountNo: dbRec.accountNo,
        accountNoAlt: dbRec.accountNoAlt,
        utilityType: mergedUtil,
        group: mergedGroup,
        site: mergedSite,
        developer: mergedDev,
        block: dbRec.block,
        lot: dbRec.lot,
        location: dbRec.location,
        biller: mergedBiller,
        modifier: dbRec.modifier,
        usedFor: dbRec.usedFor,
        dbStatus: dbRec.status,
        rfpStatus: rfpMatch.status,
        resolvedStatus: rfpMatch.status || dbRec.status,
        dateActive: dbRec.dateActive,
        dateInactive: dbRec.dateInactive,
        rfpCount: rfpMatch.rfpCount,
        latestRfpNo: rfpMatch.latestRfpNo,
        latestRfpDate: rfpMatch.latestRfpDate,
        hasStatusConflict: hasConflict
      });
    } else {
      trackBiller_(dbRec.biller, dbRec.utilityType, dbRec.group);
      databaseOnlyHistorical.push({
        dbRowIndex: dbRec.dbRowIndex,
        accountNo: dbRec.accountNo,
        accountNoAlt: dbRec.accountNoAlt,
        utilityType: dbRec.utilityType,
        group: dbRec.group,
        site: dbRec.site,
        developer: dbRec.developer,
        block: dbRec.block,
        lot: dbRec.lot,
        location: dbRec.location,
        biller: dbRec.biller,
        modifier: dbRec.modifier,
        usedFor: dbRec.usedFor,
        status: dbRec.status,
        dateActive: dbRec.dateActive,
        dateInactive: dbRec.dateInactive
      });
    }
  }

  var rfpKeys = Object.keys(rfpAccountsMap);
  for (var ri = 0; ri < rfpKeys.length; ri++) {
    var rk2 = rfpKeys[ri];
    if (matchedDbKeys[rk2]) continue;
    var ro = rfpAccountsMap[rk2];
    var roUtil = normalizeUtilityTypePowerWater_('', ro.group, ro.biller);
    trackBiller_(ro.biller, roUtil, ro.group);

    // Suggest Database-Only accounts sharing the same Site + Biller as possible rename targets
    var sbKey2 = (ro.site.toLowerCase() + '||' + ro.biller.toLowerCase());
    var suggestions = [];
    var candidates = dbBySiteBiller[sbKey2] || [];
    for (var ci = 0; ci < candidates.length && suggestions.length < 5; ci++) {
      var cand = candidates[ci];
      var ck = normalizeAccountMigrationKey_(cand.accountNo);
      if (!matchedDbKeys[ck]) {
        suggestions.push({
          dbRowIndex: cand.dbRowIndex,
          accountNo: cand.accountNo,
          accountNoAlt: cand.accountNoAlt,
          usedFor: cand.usedFor,
          status: cand.status
        });
      }
    }

    rfpOnlyCandidates.push({
      accountNo: ro.accountNo,
      utilityType: roUtil,
      group: ro.group,
      site: ro.site,
      developer: ro.developer,
      biller: ro.biller,
      status: ro.status || 'ACTIVE',
      rfpCount: ro.rfpCount,
      latestRfpNo: ro.latestRfpNo,
      latestRfpDate: ro.latestRfpDate,
      latestPeriod: ro.latestPeriod,
      verifiedInMigratedSoa: Boolean(ro.verifiedInMigratedSoa),
      suggestedMatches: suggestions
    });
  }

  var billerList = Object.keys(rawBillerStats).map(function (bk, idx) {
    var st = rawBillerStats[bk];
    return {
      billerId: 'BIL-' + ('000' + (idx + 1)).slice(-3),
      billerCode: makeBillerCode_(st.canonicalName),
      billerName: st.canonicalName,
      legalPayeeName: '',
      utilityType: st.utilityType,
      defaultPayType: st.defaultPayType || (st.utilityType === 'WATER' ? 'Online' : 'Cheque'),
      defaultRfpFormat: st.defaultRfpFormat,
      aliases: st.aliases,
      accountCount: st.accountCount
    };
  }).sort(function (a, b) {
    return b.accountCount - a.accountCount || a.billerName.localeCompare(b.billerName);
  });

  // Re-number billerId sequentially after sorting
  for (var bi = 0; bi < billerList.length; bi++) {
    billerList[bi].billerId = 'BIL-' + ('000' + (bi + 1)).slice(-3);
  }

  return {
    inspectedAt: new Date().toISOString(),
    existingCounts: {
      lutAccnts: existingAccntsRes.rows.length,
      lutBillers: existingBillersRes.rows.length
    },
    counts: {
      databaseTotal: dbRecords.length,
      rfpDistinctTotal: rfpKeys.length,
      matchedWorking: matchedWorking.length,
      rfpOnlyCandidates: rfpOnlyCandidates.length,
      databaseOnlyHistorical: databaseOnlyHistorical.length,
      billerCandidates: billerList.length,
      filteredNonAccountCount: filteredNonAccountCount
    },
    filteredNonAccountSamples: filteredNonAccountSamples,
    matchedWorking: matchedWorking,
    rfpOnlyCandidates: rfpOnlyCandidates,
    databaseOnlyHistorical: databaseOnlyHistorical,
    billerCandidates: billerList
  };
}

/**
 * STAGE 3 (DRY-RUN STAGING ONLY): Writes proposed LUT_Billers, LUT_Accnts, LUT_AccntUsage,
 * and LUT_AccntStatus rows into isolated _Stage_LUT_* tabs without touching any live tab.
 */
function stageAccountMigration_(billingSs, body, auditMeta) {
  var billerRows = Array.isArray(body.billerRows) ? body.billerRows : [];
  var accountRows = Array.isArray(body.accountRows) ? body.accountRows : [];
  var usageRows = Array.isArray(body.usageRows) ? body.usageRows : [];
  var statusRows = Array.isArray(body.statusRows) ? body.statusRows : [];

  function writeStageTab_(tabName, headers, rowObjects) {
    var sheet = findSheetCaseInsensitive_(billingSs, tabName);
    if (!sheet) {
      sheet = billingSs.insertSheet(tabName);
    } else {
      sheet.clearContents();
    }
    var matrix = [headers];
    for (var i = 0; i < rowObjects.length; i++) {
      var obj = rowObjects[i] || {};
      var rowArr = headers.map(function (h) {
        return obj[h] !== undefined && obj[h] !== null ? String(obj[h]) : '';
      });
      matrix.push(rowArr);
    }
    sheet.getRange(1, 1, matrix.length, headers.length).setValues(matrix);
    sheet.setFrozenRows(1);
    return rowObjects.length;
  }

  var stagedBillers = writeStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.billers, LUT_BILLERS_HEADERS, billerRows);
  var stagedAccounts = writeStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.accounts, LUT_ACCNTS_HEADERS, accountRows);
  var stagedUsage = writeStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.usage, LUT_ACCNT_USAGE_HEADERS, usageRows);
  var stagedStatus = writeStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.status, LUT_ACCNT_STATUS_HEADERS, statusRows);
  SpreadsheetApp.flush();

  return {
    staged: true,
    stagedAt: new Date().toISOString(),
    tabs: ACCOUNT_MIGRATION_STAGE_TABS,
    counts: {
      billers: stagedBillers,
      accounts: stagedAccounts,
      usage: stagedUsage,
      status: stagedStatus
    }
  };
}

/**
 * STAGE 4 (ATOMIC COMMIT): Copies staged _Stage_LUT_* rows into live LUT_Billers, LUT_Accnts,
 * LUT_AccntUsage, and LUT_AccntStatus, auto-creating LUT_Billers and safely appending trailing
 * columns (AccntID, Remarks, User) to LUT_AccntStatus if needed.
 */
function commitAccountMigration_(billingSs, body, auditMeta) {
  var clearStageAfter = body.clearStageAfter !== false;
  var overwriteExisting = Boolean(body.overwriteExisting);

  function readStageTab_(tabName) {
    var st = findSheetCaseInsensitive_(billingSs, tabName);
    if (!st || st.getLastRow() < 2) return { headers: [], rows: [] };
    var vals = st.getRange(1, 1, st.getLastRow(), st.getLastColumn()).getDisplayValues();
    return { headers: vals[0], rows: vals.slice(1) };
  }

  var stBillers = readStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.billers);
  var stAccnts = readStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.accounts);
  var stUsage = readStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.usage);
  var stStatus = readStageTab_(ACCOUNT_MIGRATION_STAGE_TABS.status);

  if (stAccnts.rows.length === 0 && stBillers.rows.length === 0) {
    throw new Error('No staged Account or Biller rows found. Please run Stage 3 (Dry-Run Staging) first.');
  }

  function commitIntoTarget_(targetName, defaultHeaders, stageData) {
    if (stageData.rows.length === 0) return 0;
    var target = findSheetCaseInsensitive_(billingSs, targetName);
    if (!target) {
      target = billingSs.insertSheet(targetName);
      target.getRange(1, 1, 1, defaultHeaders.length).setValues([defaultHeaders]);
      target.setFrozenRows(1);
    } else if (target.getLastRow() === 0) {
      target.getRange(1, 1, 1, defaultHeaders.length).setValues([defaultHeaders]);
      target.setFrozenRows(1);
    } else {
      // Non-destructively append any missing trailing headers (e.g., AccntID, Remarks, User on LUT_AccntStatus)
      syncMissingHeaders_(target, 1, defaultHeaders);
    }

    var liveHeaders = target.getRange(1, 1, 1, target.getLastColumn()).getDisplayValues()[0];
    var stageColIdx = {};
    for (var sc = 0; sc < stageData.headers.length; sc++) {
      stageColIdx[String(stageData.headers[sc] || '').trim().toLowerCase()] = sc;
    }

    if (overwriteExisting && target.getLastRow() > 1) {
      target.getRange(2, 1, target.getLastRow() - 1, target.getLastColumn()).clearContent();
    }

    var outMatrix = [];
    for (var r = 0; r < stageData.rows.length; r++) {
      var sRow = stageData.rows[r];
      var mapped = liveHeaders.map(function (lh) {
        var idx = stageColIdx[String(lh || '').trim().toLowerCase()];
        return idx !== undefined ? sRow[idx] : '';
      });
      outMatrix.push(mapped);
    }

    var startRow = overwriteExisting ? 2 : Math.max(2, target.getLastRow() + 1);
    target.getRange(startRow, 1, outMatrix.length, liveHeaders.length).setValues(outMatrix);
    invalidateCachedTabPayload_(billingSs.getId(), targetName);
    return outMatrix.length;
  }

  var committedBillers = commitIntoTarget_('LUT_Billers', LUT_BILLERS_HEADERS, stBillers);
  var committedAccounts = commitIntoTarget_('LUT_Accnts', LUT_ACCNTS_HEADERS, stAccnts);
  var committedUsage = commitIntoTarget_('LUT_AccntUsage', LUT_ACCNT_USAGE_HEADERS, stUsage);
  var committedStatus = commitIntoTarget_('LUT_AccntStatus', LUT_ACCNT_STATUS_HEADERS, stStatus);

  if (clearStageAfter) {
    clearAccountMigrationStage_(billingSs, auditMeta);
  }
  SpreadsheetApp.flush();

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: 'LUT_Accnts',
      actionType: 'BATCH_CREATE',
      recordKey: 'ACCOUNT_MIGRATION',
      targetRowIndex: 2,
      summary: 'Committed Account & Biller migration (LUT_Billers: ' + committedBillers +
        ', LUT_Accnts: ' + committedAccounts +
        ', LUT_AccntUsage: ' + committedUsage +
        ', LUT_AccntStatus: ' + committedStatus + ').',
      beforeObj: null,
      afterObj: {
        billers: committedBillers,
        accounts: committedAccounts,
        usage: committedUsage,
        status: committedStatus
      }
    })
  ]);

  var out = {
    committed: true,
    committedAt: new Date().toISOString(),
    counts: {
      billers: committedBillers,
      accounts: committedAccounts,
      usage: committedUsage,
      status: committedStatus
    }
  };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

function clearAccountMigrationStage_(billingSs, auditMeta) {
  var removed = [];
  var keys = Object.keys(ACCOUNT_MIGRATION_STAGE_TABS);
  for (var i = 0; i < keys.length; i++) {
    var name = ACCOUNT_MIGRATION_STAGE_TABS[keys[i]];
    var sh = findSheetCaseInsensitive_(billingSs, name);
    if (sh) {
      billingSs.deleteSheet(sh);
      removed.push(name);
    }
  }
  return { cleared: true, removedTabs: removed };
}

/* ==================== BIDIRECTIONAL PRF COMPATIBILITY ADAPTER (v2.9.0) ==================== */

/**
 * STRICTLY READ-ONLY on external PRF Schedule (1M321Iz...bI).
 * Reads populated rows from `PRF To Pay V2`, `For RFP V2`, and `Liquidation V2`
 * so the Portal can reconcile Paid Online status, Tx/Transfer Fees, Channel/Source Fund,
 * and Replenishment Date Received without ever writing to the external workbook.
 */
function readPrfInboundBridge_(prfSs) {
  function readNonEmptyByColA_(sheetName, maxCols) {
    var sheet = findSheetFuzzy_(prfSs, [sheetName]);
    if (!sheet) return { found: false, rows: [] };
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return { found: true, rows: [] };
    var cols = Math.min(sheet.getLastColumn(), maxCols);
    // Find actual last non-empty row in Col A using fast bounded scan
    var colAVals = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
    var effCount = 0;
    for (var i = colAVals.length - 1; i >= 0; i--) {
      if (String(colAVals[i][0] || '').trim() !== '') {
        effCount = i + 1;
        break;
      }
    }
    if (effCount === 0) return { found: true, rows: [] };
    var grid = sheet.getRange(2, 1, effCount, cols).getDisplayValues();
    return { found: true, rows: grid };
  }

  var toPayData = readNonEmptyByColA_('PRF To Pay V2', 19);
  var forRfpData = readNonEmptyByColA_('For RFP V2', 13);
  var liqData = readNonEmptyByColA_('Liquidation V2', 10);

  // Index For RFP V2 by Helper (Col A) for quick RFP No / Total / Status enrichment
  var forRfpByHelper = {};
  for (var fi = 0; fi < forRfpData.rows.length; fi++) {
    var fr = forRfpData.rows[fi];
    var fHelper = String(fr[0] || '').trim();
    if (!fHelper) continue;
    forRfpByHelper[fHelper.toLowerCase()] = {
      totalWithFees: String(fr[7] || '').trim(),
      site: String(fr[8] || '').trim(),
      rfpNo: String(fr[9] || '').trim(),
      rfpDate: String(fr[10] || '').trim(),
      developer: String(fr[11] || '').trim(),
      forRfpStatus: String(fr[12] || '').trim()
    };
  }

  var paidRows = [];
  for (var pi = 0; pi < toPayData.rows.length; pi++) {
    var pr = toPayData.rows[pi];
    var helper = String(pr[0] || '').trim();
    if (!helper) continue;
    var fInfo = forRfpByHelper[helper.toLowerCase()] || {};
    paidRows.push({
      helper: helper,
      month: String(pr[1] || '').trim(),
      year: String(pr[2] || '').trim(),
      accountNo: String(pr[3] || '').trim(),
      payee: String(pr[4] || '').trim(),
      amount: String(pr[5] || '').trim(),
      dueDate: String(pr[6] || '').trim(),
      paymentDate: String(pr[7] || '').trim(),
      remarks: String(pr[9] || '').trim(),
      userEmail: String(pr[10] || '').trim(),
      transactionFee: String(pr[11] || '').trim(),
      transferFees: String(pr[12] || '').trim(),
      developer: String(pr[13] || '').trim() || fInfo.developer || '',
      channel: String(pr[17] || '').trim(),
      sourceFund: String(pr[18] || '').trim(),
      totalWithFees: fInfo.totalWithFees || '',
      rfpNo: fInfo.rfpNo || '',
      rfpDate: fInfo.rfpDate || '',
      forRfpStatus: fInfo.forRfpStatus || ''
    });
  }

  var liquidationRows = [];
  for (var li = 0; li < liqData.rows.length; li++) {
    var lr = liqData.rows[li];
    var rfpKey = String(lr[0] || '').trim();
    if (!rfpKey) continue;
    liquidationRows.push({
      rfpKey: rfpKey,
      rfpNo: String(lr[1] || '').trim(),
      rfpDate: String(lr[2] || '').trim(),
      amount: String(lr[3] || '').trim(),
      expectedDate: String(lr[4] || '').trim(),
      dateReceived: String(lr[5] || '').trim(),
      remarks: String(lr[6] || '').trim(),
      userEmail: String(lr[7] || '').trim()
    });
  }

  return {
    loadedAt: new Date().toISOString(),
    sourceSpreadsheetId: prfSs.getId(),
    sourceTitle: prfSs.getName(),
    counts: {
      toPayTotal: paidRows.length,
      paidOnlineCount: paidRows.filter(function (r) { return r.paymentDate !== ''; }).length,
      liquidationTotal: liquidationRows.length,
      replenishedCount: liquidationRows.filter(function (r) { return r.dateReceived !== ''; }).length
    },
    paidRows: paidRows,
    liquidationRows: liquidationRows
  };
}

/**
 * OUTBOUND COMPATIBILITY VIEW: Materializes `PRF_Outbound_Feed` (A:Z, 26 cols matching
 * `1M321Iz...!IR_RFPReq`) inside `Utility Bill V2027` so `PRF Schedule` updates itself
 * automatically via IMPORTRANGE without touching the external PRF web app.
 */
function syncPrfOutboundFeed_(billingSs, body, auditMeta) {
  var rows = Array.isArray(body.rows) ? body.rows : [];
  var sheet = findSheetCaseInsensitive_(billingSs, PRF_OUTBOUND_FEED_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(PRF_OUTBOUND_FEED_SHEET);
  } else {
    sheet.clearContents();
  }

  var matrix = [PRF_OUTBOUND_FEED_HEADERS];
  for (var i = 0; i < rows.length; i++) {
    var obj = rows[i] || {};
    var arr = PRF_OUTBOUND_FEED_HEADERS.map(function (h) {
      var val = obj[h] !== undefined && obj[h] !== null ? String(obj[h]).trim() : '';
      if (h === 'Link' && /^https?:\/\//i.test(val)) {
        return '=HYPERLINK("' + val.replace(/"/g, '""') + '", "View")';
      }
      return val;
    });
    matrix.push(arr);
  }

  sheet.getRange(1, 1, matrix.length, PRF_OUTBOUND_FEED_HEADERS.length).setValues(matrix);
  sheet.setFrozenRows(1);
  SpreadsheetApp.flush();

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: PRF_OUTBOUND_FEED_SHEET,
      actionType: 'BATCH_CREATE',
      recordKey: 'PRF_OUTBOUND_SYNC',
      targetRowIndex: 2,
      summary: 'Synced ' + rows.length + ' row(s) to Outbound Compatibility View (' + PRF_OUTBOUND_FEED_SHEET + ').',
      beforeObj: null,
      afterObj: { rowCount: rows.length }
    })
  ]);

  var out = {
    synced: true,
    sheetName: PRF_OUTBOUND_FEED_SHEET,
    rowCount: rows.length,
    syncedAt: new Date().toISOString()
  };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

/**
 * Upserts replenishment / liquidation verification rows into `Online_Replenishment`
 * inside `Utility Bill V2027`, keyed strictly by `RfpKey` (`Developer-RFPNo`).
 */
function upsertOnlineReplenishment_(billingSs, body, auditMeta) {
  var items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    return { upsertedCount: 0, updatedCount: 0, insertedCount: 0, syncedAt: new Date().toISOString() };
  }

  var sheet = findSheetCaseInsensitive_(billingSs, ONLINE_REPLENISHMENT_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(ONLINE_REPLENISHMENT_SHEET);
    sheet.getRange(1, 1, 1, ONLINE_REPLENISHMENT_HEADERS.length).setValues([ONLINE_REPLENISHMENT_HEADERS]);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, ONLINE_REPLENISHMENT_HEADERS.length).setValues([ONLINE_REPLENISHMENT_HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    syncMissingHeaders_(sheet, 1, ONLINE_REPLENISHMENT_HEADERS);
  }

  var liveHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var existingRowByKey = {};
  if (sheet.getLastRow() >= 2) {
    var keyColVals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getDisplayValues();
    for (var r = 0; r < keyColVals.length; r++) {
      var k = String(keyColVals[r][0] || '').trim().toUpperCase();
      if (k) existingRowByKey[k] = r + 2;
    }
  }

  var updatedCount = 0;
  var appendMatrix = [];
  var nowIso = new Date().toISOString();

  for (var i = 0; i < items.length; i++) {
    var rec = items[i] || {};
    var key = String(rec.RfpKey || '').trim().toUpperCase();
    if (!key) continue;
    rec.UpdatedAt = rec.UpdatedAt || nowIso;
    var rowValues = liveHeaders.map(function (h) {
      return rec[h] !== undefined && rec[h] !== null ? String(rec[h]) : '';
    });
    if (existingRowByKey[key]) {
      sheet.getRange(existingRowByKey[key], 1, 1, liveHeaders.length).setValues([rowValues]);
      updatedCount += 1;
    } else {
      appendMatrix.push(rowValues);
    }
  }

  if (appendMatrix.length > 0) {
    var startRow = Math.max(2, sheet.getLastRow() + 1);
    sheet.getRange(startRow, 1, appendMatrix.length, liveHeaders.length).setValues(appendMatrix);
  }

  invalidateCachedTabPayload_(billingSs.getId(), ONLINE_REPLENISHMENT_SHEET);
  SpreadsheetApp.flush();

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: ONLINE_REPLENISHMENT_SHEET,
      actionType: 'UPDATE',
      recordKey: items.length === 1 ? String(items[0].RfpKey || 'REPLENISHMENT') : 'BATCH_REPLENISHMENT',
      targetRowIndex: 2,
      summary: 'Upserted ' + items.length + ' row(s) in Online_Replenishment (inserted: ' +
        appendMatrix.length + ', updated: ' + updatedCount + ').',
      beforeObj: null,
      afterObj: { inserted: appendMatrix.length, updated: updatedCount }
    })
  ]);

  var out = {
    upsertedCount: appendMatrix.length + updatedCount,
    insertedCount: appendMatrix.length,
    updatedCount: updatedCount,
    syncedAt: nowIso
  };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

/**
 * Old DB Closeout Status Toggle (v2.9.1):
 * Safely updates ONLY `Migration Status` (Migrated_To_Live <-> Closed_In_Old_DB) and appends
 * an audit stamp to `Migration Notes` on Migrated_Bills_2026 (with fallback to Migrated_Bills_2025).
 */
function setMigratedCloseoutStatus_(billingSs, body, auditMeta) {
  var sheet = findSheetCaseInsensitive_(billingSs, MIGRATED_ARCHIVE_SHEET) ||
    findSheetCaseInsensitive_(billingSs, LEGACY_MIGRATED_ARCHIVE_ALIAS);
  if (!sheet) {
    throw new Error('Sheet tab not found: ' + MIGRATED_ARCHIVE_SHEET);
  }
  var rowIndexes = Array.isArray(body && body.rowIndexes) ? body.rowIndexes : [];
  if (rowIndexes.length === 0) {
    throw new Error('No rowIndexes provided for closeout status update.');
  }
  var targetStatus = String(body && body.status ? body.status : '').trim();
  if (targetStatus !== 'Closed_In_Old_DB' && targetStatus !== 'Migrated_To_Live') {
    throw new Error('Invalid closeout status: ' + targetStatus);
  }

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 2) {
    throw new Error('Migrated archive sheet has no data rows.');
  }
  var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var statusCol = -1;
  var notesCol = -1;
  for (var c = 0; c < headers.length; c++) {
    var h = String(headers[c] || '').trim().toLowerCase();
    if (h === 'migration status') statusCol = c + 1;
    if (h === 'migration notes') notesCol = c + 1;
  }
  if (statusCol < 1) {
    throw new Error('Migration Status column not found in ' + sheet.getName());
  }

  var statusRange = sheet.getRange(2, statusCol, lastRow - 1, 1);
  var statusVals = statusRange.getDisplayValues();
  var notesRange = notesCol >= 1 ? sheet.getRange(2, notesCol, lastRow - 1, 1) : null;
  var notesVals = notesRange ? notesRange.getDisplayValues() : null;

  var actorName = String((auditMeta && auditMeta.actorUsername) || 'portal_user');
  var todayIso = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Manila', 'yyyy-MM-dd');
  var noteSuffix = String(body && body.note ? body.note : '').trim();
  var updatedRows = [];

  for (var i = 0; i < rowIndexes.length; i++) {
    var rIdx = Number(rowIndexes[i]);
    if (!rIdx || rIdx < 2 || rIdx > lastRow) continue;
    var arrOffset = rIdx - 2;
    var cur = String(statusVals[arrOffset][0] || '').trim();
    if (cur !== 'Migrated_To_Live' && cur !== 'Closed_In_Old_DB') continue;
    statusVals[arrOffset][0] = targetStatus;
    if (notesVals) {
      var prev = String(notesVals[arrOffset][0] || '').trim();
      var stamp = (targetStatus === 'Closed_In_Old_DB' ? 'Closed in Old DB on ' : 'Reopened Old DB Closeout on ') +
        todayIso + ' by ' + actorName + (noteSuffix ? (' (' + noteSuffix + ')') : '');
      notesVals[arrOffset][0] = prev ? (prev + ' | ' + stamp) : stamp;
    }
    updatedRows.push(rIdx);
  }

  if (updatedRows.length > 0) {
    statusRange.setValues(statusVals);
    if (notesRange && notesVals) {
      notesRange.setValues(notesVals);
    }
    invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);
    invalidateCachedTabPayload_(billingSs.getId(), LEGACY_MIGRATED_ARCHIVE_ALIAS);
    SpreadsheetApp.flush();
  }

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: sheet.getName(),
      actionType: 'UPDATE',
      recordKey: updatedRows.length === 1 ? ('ROW-' + updatedRows[0]) : ('CLOSEOUT-' + updatedRows.length),
      targetRowIndex: updatedRows[0] || 2,
      summary: 'Marked ' + updatedRows.length + ' migrated row(s) as ' + targetStatus + '.',
      beforeObj: { rowIndexes: updatedRows.slice(0, 50) },
      afterObj: { status: targetStatus, updatedCount: updatedRows.length }
    })
  ]);

  var res = {
    updatedCount: updatedRows.length,
    status: targetStatus,
    rowIndexes: updatedRows
  };
  if (warnAudit) res.auditWarning = warnAudit;
  return res;
}

/**
 * Formula-Safe Rollback of Promoted Migrated Rows (v2.9.2):
 * Reverses promoted MIG-* rows from live SOA, Online_Payment, RFP_Request (formula-safe),
 * and orphaned CV_OR rows, and resets Migrated_Bills_2026!Migration Status back to "Migrated"
 * so they can be cleanly re-processed from 2026 Cutover.
 */
function rollbackPromotedMigrated_(billingSs, body, auditMeta) {
  var migSheet = findSheetCaseInsensitive_(billingSs, MIGRATED_ARCHIVE_SHEET) ||
    findSheetCaseInsensitive_(billingSs, LEGACY_MIGRATED_ARCHIVE_ALIAS);
  if (!migSheet) {
    throw new Error('Sheet tab not found: ' + MIGRATED_ARCHIVE_SHEET);
  }
  var items = Array.isArray(body && body.items) ? body.items : [];
  if (items.length === 0) {
    throw new Error('No promoted rows provided for rollback.');
  }

  var soaIdSet = {};
  var targetMigRows = {};
  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var rIdx = Number(it.migratedRowIndex);
    var sid = String(it.soaId || '').trim().toLowerCase();
    if (rIdx >= 2) targetMigRows[rIdx] = true;
    if (sid && sid.indexOf('mig-') === 0) soaIdSet[sid] = true;
  }

  var removedCounts = { soa: 0, onlinePayment: 0, rfp: 0, cvOr: 0, migratedReset: 0 };

  // Helper to delete matching rows bottom-up in non-formula operational tabs (SOA, Online_Payment)
  function deleteMatchingByHeader_(tabName, headerNames) {
    var sh = findSheetCaseInsensitive_(billingSs, tabName);
    if (!sh) return 0;
    var lr = sh.getLastRow();
    var lc = sh.getLastColumn();
    if (lr < 2 || lc < 1) return 0;
    var hdrs = sh.getRange(1, 1, 1, lc).getDisplayValues()[0];
    var colIdx = -1;
    for (var c = 0; c < hdrs.length; c++) {
      var h = String(hdrs[c] || '').trim().toLowerCase();
      if (headerNames.indexOf(h) !== -1) {
        colIdx = c;
        break;
      }
    }
    if (colIdx < 0) return 0;
    var vals = sh.getRange(2, colIdx + 1, lr - 1, 1).getDisplayValues();
    var rowsToDel = [];
    for (var r = 0; r < vals.length; r++) {
      var v = String(vals[r][0] || '').trim().toLowerCase();
      if (v && soaIdSet[v]) {
        rowsToDel.push(r + 2);
      }
    }
    for (var d = rowsToDel.length - 1; d >= 0; d--) {
      sh.deleteRow(rowsToDel[d]);
    }
    if (rowsToDel.length > 0) invalidateCachedTabPayload_(billingSs.getId(), tabName);
    return rowsToDel.length;
  }

  removedCounts.soa = deleteMatchingByHeader_('SOA', ['soa id', 'request id']);
  removedCounts.onlinePayment = deleteMatchingByHeader_('Online_Payment', ['soa id', 'request id']);

  // Formula-safe clearing on RFP_Request (NEVER delete rows; preserve all drag-down formulas!)
  var affectedRfpKeys = {};
  var remainingRfpKeys = {};
  var rfpSheet = findSheetCaseInsensitive_(billingSs, 'RFP_Request');
  if (rfpSheet && rfpSheet.getLastRow() >= 2 && rfpSheet.getLastColumn() >= 1) {
    var rfpLr = rfpSheet.getLastRow();
    var rfpLc = rfpSheet.getLastColumn();
    var rfpEffLr = findEffectiveLastDataRow_(rfpSheet, rfpLr, rfpLc);
    var rfpHdrs = rfpSheet.getRange(1, 1, 1, rfpLc).getDisplayValues()[0];
    var reqIdCol = -1;
    var devCol = -1;
    var rfpNoCol = -1;
    for (var rc = 0; rc < rfpHdrs.length; rc++) {
      var rh = String(rfpHdrs[rc] || '').trim().toLowerCase();
      if (rh === 'request id' || rh === 'soa id') reqIdCol = rc;
      if (rh === 'developer') devCol = rc;
      if (rh === 'rfp no') rfpNoCol = rc;
    }
    if (reqIdCol >= 0 && rfpEffLr >= 2) {
      var rfpRange = rfpSheet.getRange(2, 1, rfpEffLr - 1, rfpLc);
      var rfpDisp = rfpRange.getDisplayValues();
      var rfpFormulas = rfpRange.getFormulas();
      var rfpRowIndexesToClear = [];
      for (var rr = 0; rr < rfpDisp.length; rr++) {
        var rid = String(rfpDisp[rr][reqIdCol] || '').trim().toLowerCase();
        var rKey = (devCol >= 0 && rfpNoCol >= 0)
          ? (String(rfpDisp[rr][devCol] || '').trim().toUpperCase() + '|' + String(rfpDisp[rr][rfpNoCol] || '').trim())
          : '';
        if (rid && soaIdSet[rid]) {
          rfpRowIndexesToClear.push(rr);
          if (rKey && rKey !== '|') affectedRfpKeys[rKey] = true;
        } else if (rKey && rKey !== '|') {
          remainingRfpKeys[rKey] = true;
        }
      }
      for (var k = 0; k < rfpRowIndexesToClear.length; k++) {
        var rowOffset = rfpRowIndexesToClear[k];
        var sheetRow = rowOffset + 2;
        var rowVals = rfpSheet.getRange(sheetRow, 1, 1, rfpLc).getValues()[0];
        var rowForms = rfpFormulas[rowOffset];
        for (var col = 0; col < rfpLc; col++) {
          if (!rowForms[col]) {
            rowVals[col] = '';
          } else {
            rowVals[col] = rowForms[col];
          }
        }
        rfpSheet.getRange(sheetRow, 1, 1, rfpLc).setValues([rowVals]);
        removedCounts.rfp++;
      }
      if (removedCounts.rfp > 0) invalidateCachedTabPayload_(billingSs.getId(), 'RFP_Request');
    }
  }

  // Clean orphaned CV_OR rows only if no remaining RFP_Request row references that Developer|RFP No
  var orphanRfpKeys = {};
  var hasOrphanKeys = false;
  for (var ak in affectedRfpKeys) {
    if (affectedRfpKeys.hasOwnProperty(ak) && !remainingRfpKeys[ak]) {
      orphanRfpKeys[ak] = true;
      hasOrphanKeys = true;
    }
  }
  if (hasOrphanKeys) {
    var cvSheet = findSheetCaseInsensitive_(billingSs, 'CV_OR');
    if (cvSheet && cvSheet.getLastRow() >= 2 && cvSheet.getLastColumn() >= 2) {
      var cvLr = cvSheet.getLastRow();
      var cvLc = cvSheet.getLastColumn();
      var cvHdrs = cvSheet.getRange(1, 1, 1, cvLc).getDisplayValues()[0];
      var cDev = -1;
      var cRfp = -1;
      for (var cc = 0; cc < cvHdrs.length; cc++) {
        var ch = String(cvHdrs[cc] || '').trim().toLowerCase();
        if (ch === 'developer') cDev = cc;
        if (ch === 'rfp no') cRfp = cc;
      }
      if (cDev >= 0 && cRfp >= 0) {
        var cvVals = cvSheet.getRange(2, 1, cvLr - 1, cvLc).getDisplayValues();
        var cvRowsDel = [];
        for (var cr = 0; cr < cvVals.length; cr++) {
          var ck = String(cvVals[cr][cDev] || '').trim().toUpperCase() + '|' + String(cvVals[cr][cRfp] || '').trim();
          if (orphanRfpKeys[ck]) cvRowsDel.push(cr + 2);
        }
        for (var cd = cvRowsDel.length - 1; cd >= 0; cd--) {
          cvSheet.deleteRow(cvRowsDel[cd]);
          removedCounts.cvOr++;
        }
        if (removedCounts.cvOr > 0) invalidateCachedTabPayload_(billingSs.getId(), 'CV_OR');
      }
    }
  }

  // Reset Migrated_Bills_2026!Migration Status -> "Migrated" and stamp Migration Notes
  var mLr = migSheet.getLastRow();
  var mLc = migSheet.getLastColumn();
  if (mLr >= 2 && mLc >= 2) {
    var mHdrs = migSheet.getRange(1, 1, 1, mLc).getDisplayValues()[0];
    var mStatusCol = -1;
    var mNotesCol = -1;
    for (var mc = 0; mc < mHdrs.length; mc++) {
      var mh = String(mHdrs[mc] || '').trim().toLowerCase();
      if (mh === 'migration status') mStatusCol = mc + 1;
      if (mh === 'migration notes') mNotesCol = mc + 1;
    }
    if (mStatusCol >= 1) {
      var mStatusRange = migSheet.getRange(2, mStatusCol, mLr - 1, 1);
      var mStatusVals = mStatusRange.getDisplayValues();
      var mNotesRange = mNotesCol >= 1 ? migSheet.getRange(2, mNotesCol, mLr - 1, 1) : null;
      var mNotesVals = mNotesRange ? mNotesRange.getDisplayValues() : null;
      var actorName = String((auditMeta && auditMeta.actorUsername) || 'portal_user');
      var todayIso = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Manila', 'yyyy-MM-dd');
      var reasonText = String(body && body.reason ? body.reason : '').trim();

      for (var mrKey in targetMigRows) {
        if (!targetMigRows.hasOwnProperty(mrKey)) continue;
        var mr = Number(mrKey);
        if (mr < 2 || mr > mLr) continue;
        var mOff = mr - 2;
        mStatusVals[mOff][0] = 'Migrated';
        if (mNotesVals) {
          var prevN = String(mNotesVals[mOff][0] || '').trim();
          var rStamp = 'Rolled back to Cutover on ' + todayIso + ' by ' + actorName +
            (reasonText ? (' (' + reasonText + ')') : '');
          mNotesVals[mOff][0] = prevN ? (prevN + ' | ' + rStamp) : rStamp;
        }
        removedCounts.migratedReset++;
      }
      if (removedCounts.migratedReset > 0) {
        mStatusRange.setValues(mStatusVals);
        if (mNotesRange && mNotesVals) mNotesRange.setValues(mNotesVals);
        invalidateCachedTabPayload_(billingSs.getId(), MIGRATED_ARCHIVE_SHEET);
        invalidateCachedTabPayload_(billingSs.getId(), LEGACY_MIGRATED_ARCHIVE_ALIAS);
      }
    }
  }

  SpreadsheetApp.flush();

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: migSheet.getName(),
      actionType: 'REVERT',
      recordKey: 'ROLLBACK-' + removedCounts.migratedReset,
      targetRowIndex: 2,
      summary: 'Rolled back ' + removedCounts.migratedReset + ' promoted 2026 row(s) to Cutover (SOA: -' +
        removedCounts.soa + ', Online_Payment: -' + removedCounts.onlinePayment + ', RFP_Request: -' +
        removedCounts.rfp + ' [formula-safe], CV_OR: -' + removedCounts.cvOr + ').',
      beforeObj: { count: items.length },
      afterObj: removedCounts
    })
  ]);

  var out = { rolledBack: true, counts: removedCounts };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
