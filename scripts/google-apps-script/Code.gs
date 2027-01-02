/**
 * Utility Bills Processing Portal — Unified Google Apps Script Bridge (v2.18.5)
 *
 * Single Web App deployment serving FIVE writable + TWO strictly read-only Google Spreadsheets:
 *   1. User & Permissions DB:   1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY
 *        Tabs: Users, AccessLevelDefaults
 *        Actions: syncAll, inspect, initialize, readUsers, createUser, updateUser,
 *                 deleteUser, readAccessDefaults, writeAccessDefaults
 *
 *   2. Operational Billing DB:  1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc
 *        Focus Tabs: For_Process (READ-ONLY), SOA, Online_Payment, RFP_Request, CV_OR,
 *                    Migrated_Bills_2026, PRF_Outbound_Feed, Online_Replenishment, IR_SiteSub, LUT_*
 *        Actions: opsInspect (whole workbook),
 *                 opsReadSheet, opsReadMultiple, opsAppendRow, opsBatchAppendRows,
 *                 opsUpdateRow, opsBatchUpdateRows, opsMultiWrite, opsDeleteRow, opsSyncHeaders,
 *                 opsInspectPhase2Schema, opsTrimForProcessBlankRows, opsBackfillSoaPayeeSite,
 *                 opsSlimRfpRequestSchema, opsSlimOnlinePaymentSchema, opsSetOutboundFreeze
 *
 *   3. Dedicated Audit & Change Log DB: 1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY
 *        Tab: Audit_Change_Log (7-14 day rolling retention, daily pruning & safe revert)
 *        Actions: auditReadLogs, auditRevertLog, auditPruneLogs
 *
 *   4. Dedicated Historical Archive DB: 1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc
 *        Tabs: _Archive_Manifest, Archive_YYYY (flat zero-formula 39-col historical reference)
 *        Actions: archiveReadManifest, archiveReadYear, archiveInspectSources, archivePreviewYear,
 *                 archiveCommitYear, archiveCheckChanges, archiveApplyDelta,
 *                 archiveAuditCloseout2026, archiveCloseout2026, archiveSetYearLock
 *
 *   5. External Outbound Status DB (Phase 2B): 1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA
 *        Tab: Request_Status_Feed (14-col ultra-lean live request status feed for Submission System)
 *        Actions: opsSyncExternalOutbound, opsReadExternalOutbound, opsSetOutboundFreeze, opsInspectPhase2Schema
 *
 *   6. Legacy 2026 Source (STRICTLY READ-ONLY): 1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc
 *   7. External PRF Schedule (STRICTLY READ-ONLY): 1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI
 *
 * Performance, Accuracy & Reliability (v2.5.0–v2.11.0):
 *   - 2x-3x faster sheet reads: skips expensive getFormulas()/getRichTextValues() RPCs on blank Link cells
 *   - Batched CacheService.getAll() lookup read + 300s TTL including `LUT_AccntUsage`
 *   - Atomic multi-tab `opsMultiWrite` executes cross-tab writes (e.g. RFP_Request + Online_Payment,
 *     CV_OR + RFP_Request) in ONE HTTP round trip and ONE ScriptLock acquisition (~50% faster)
 *   - Row-identity verification (`expectedKeyColumn`/`expectedKeyValue`) on `opsUpdateRow` &
 *     `opsBatchUpdateRows` prevents stale-row overwrites and auto-relocates shifted unique keys
 *   - Safe effectiveLastRow probing (skips truncation on `LUT_*`, widens probe to 12 cols)
 *   - Normalized header fallback matching (`Account_No` <-> `Account No`) on operational writes
 *   - Server-side read-only guard on `For_Process`, `Migrated_Bills_2026`, `IR_SiteSub`, and all `LUT_*`
 *   - Year-by-year chunked Historical Archive ETL + moving-data delta checker + 2026 Closeout Sweep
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
var HISTORICAL_ARCHIVE_SPREADSHEET_ID = '1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc';
var EXTERNAL_OUTBOUND_SPREADSHEET_ID = '1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA';
var EXTERNAL_OUTBOUND_SHEET_NAME = 'Request_Status_Feed';
var LEGACY_MIGRATION_SPREADSHEET_ID = '1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc';
var PRF_TAGGING_SPREADSHEET_ID = '1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI'; // STRICTLY READ-ONLY (Inbound Compatibility Adapter)
var PRF_OUTBOUND_FEED_SHEET = 'PRF_Outbound_Feed';
var ONLINE_REPLENISHMENT_SHEET = 'Online_Replenishment';
var GL_TRACKER_SHEET = 'GL_Tracker';
var ONLINE_BORROWED_SHEET = 'Online_Borrowed';
var APPROVAL_REQUESTS_SHEET = 'Approval_Requests';
var ONLINE_DESK_ACCESS_SHEET = 'Online_Desk_Access';
var ARCHIVE_MANIFEST_SHEET = '_Archive_Manifest';
var ARCHIVE_TAB_PREFIX = 'Archive_';
var OUTBOUND_FREEZE_PROP_KEY = 'UBPP_OUTBOUND_FREEZE_STATE_V1';

var GL_TRACKER_HEADERS = [
  'Date',
  'RFP',
  'GL Date',
  'GL Status',
  'Encoded By'
];

var ONLINE_BORROWED_HEADERS = [
  'Borrow ID',
  'Date Borrowed',
  'Borrower',
  'Source Fund',
  'Purpose',
  'Amount',
  'Status',
  'Amount Returned',
  'Date Returned',
  'Reference / Proof',
  'Remarks',
  'Created By',
  'Updated At'
];

var APPROVAL_REQUESTS_HEADERS = [
  'Approval ID',
  'Request Type',
  'Status',
  'Target Label',
  'Target Key',
  'Summary',
  'Reason',
  'Diff JSON',
  'Payload JSON',
  'Requested By',
  'Requested By Name',
  'Requested At',
  'Reviewed By',
  'Reviewed At',
  'Reviewer Remarks'
];

var ONLINE_DESK_ACCESS_HEADERS = [
  'access_id',
  'pic_name',
  'role_scope',
  'token',
  'status',
  'created_at',
  'created_by',
  'last_used_at',
  'notes'
];

var ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS = [
  'Payment Date',
  'Actual Amount Paid',
  'Transaction Fee',
  'Transfer Fee',
  'Source Fund',
  'Payment Ref / OR',
  'Paid By',
  'Payment Remarks',
  'CoveredPeriods',
  'Partial Payments JSON'
];

var EXTERNAL_OUTBOUND_HEADERS = [
  'Request ID',
  'Account No',
  'Year',
  'Month',
  'Helper',
  'Transaction Type',
  'RFP Number',
  'RFP Date',
  'CV Number',
  'CV Date',
  'Pay Type',
  'Pay Date',
  'Status',
  'Last Updated'
];

var PHASE2_RFP_DROPPABLE_HEADERS = [
  'Account Status',
  'Site',
  'Submitted',
  'Link',
  'View',
  'Date From',
  'Date To',
  'Due Date',
  'Consumption',
  'Bill Code',
  'RFP Code',
  'Duplicate',
  'Multiple',
  'Type'
];

var PHASE2_ONLINE_PAYMENT_DROPPABLE_HEADERS = [
  'Type',
  'Year',
  'Month',
  'Payee',
  'Developer',
  'Link',
  'Channel / Source Fund'
];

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
  'UpdatedAt',
  'SourceFund'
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
var ARCHIVE_EXTENDED_HEADERS = MIGRATED_ARCHIVE_HEADERS.concat([
  'AccntID',
  'Source Origin',
  'Record Key',
  'Content Hash',
  'Last Synced At'
]);
var ARCHIVE_MANIFEST_HEADERS = [
  'Year',
  'Tab Name',
  'Row Count',
  'Total Amount',
  'Total RFP Amount',
  'Source Summary',
  'Status',
  'Last Synced At',
  'Last Synced By',
  'Closeout At',
  'Closeout By'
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
  ['administrator', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,online_pay_prf_sync,invoice_approval,rfp_create,rfp_edit_data,rfp_add_soa,rfp_remove_soa,rfp_cv_view,rfp_cv_record,rfp_cancel,rfp_or_view_encode,online_replenishment,online_replenishment_tag,rfp_cancelled_view,reports,cv_report,historical_archive,account_ledger,accounts_manage,billers_view,billers_manage,legacy_cutover,audit_reports,audit_revert,admin_users,admin_roles,meter_validation,tariff_computation'],
  ['sub_administrator', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,online_pay_prf_sync,invoice_approval,rfp_create,rfp_edit_data,rfp_add_soa,rfp_remove_soa,rfp_cv_view,rfp_cv_record,rfp_cancel,rfp_or_view_encode,online_replenishment,online_replenishment_tag,rfp_cancelled_view,reports,cv_report,historical_archive,account_ledger,accounts_manage,billers_view,billers_manage,legacy_cutover,audit_reports,audit_revert,admin_users,admin_roles,meter_validation,tariff_computation'],
  ['supervisor', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,online_pay_prf_sync,invoice_approval,rfp_create,rfp_edit_data,rfp_add_soa,rfp_remove_soa,rfp_cv_view,rfp_cv_record,rfp_cancel,rfp_or_view_encode,online_replenishment,online_replenishment_tag,rfp_cancelled_view,reports,cv_report,historical_archive,account_ledger,accounts_manage,billers_view,billers_manage,audit_reports,meter_validation,tariff_computation'],
  ['processor', 'bills_intake,bills_intake_encode,soa_directory,soa_directory_edit,payment_batching,online_pay_queue,reports,cv_report,historical_archive,account_ledger,billers_view,meter_validation,tariff_computation'],
  ['viewer', 'soa_directory,rfp_cv_view,rfp_cancelled_view,reports,cv_report,historical_archive,account_ledger,billers_view,audit_reports']
];

var READ_ONLY_ACTIONS = {
  syncAll: true,
  inspect: true,
  readUsers: true,
  readAccessDefaults: true,
  opsInspect: true,
  opsInspectAccountMigration: true,
  opsReadPrfInboundBridge: true,
  opsFetchDriveFileBase64: true,
  opsReadTransitorySandbox: true,
  opsReadSheet: true,
  opsReadMultiple: true,
  auditReadLogs: true,
  archiveReadManifest: true,
  archiveReadYear: true,
  archiveInspectSources: true,
  archivePreviewYear: true,
  archiveCheckChanges: true,
  archiveAuditCloseout2026: true,
  deskAccessList: true,
  deskReadWorkspace: true,
  deskReadApprovals: true,
  deskReadGcashLedger: true,
  notifRead: true,
  notifGetConfig: true,
  opsReadOnlineBorrowed: true,
  opsReadGcashLedger: true,
  opsReadApprovalRequests: true,
  opsInspectPhase2Schema: true,
  opsReadExternalOutbound: true,
  opsLockList: true
};

var DESK_ACTIONS = {
  deskReadWorkspace: true,
  deskReadApprovals: true,
  deskReadGcashLedger: true,
  deskMarkPaidOnline: true,
  deskLogGlStatus: true,
  deskTagReplenished: true,
  deskSaveBorrowed: true,
  deskDeleteBorrowed: true
};

var NOTIF_ACTIONS = {
  notifRead: true,
  notifMarkRead: true,
  notifGetConfig: true,
  notifSaveConfig: true,
  notifRunDailyDigest: true,
  notifPushGcashSnapshot: true,
  notifSavePushSub: true
};

var BILLING_ACTIONS = {
  opsInspect: true,
  opsInspectAccountMigration: true,
  opsReadPrfInboundBridge: true,
  opsFetchDriveFileBase64: true,
  opsSyncPrfOutboundFeed: true,
  opsSyncExternalOutbound: true,
  opsReadExternalOutbound: true,
  opsSetOutboundFreeze: true,
  opsInspectPhase2Schema: true,
  opsTrimForProcessBlankRows: true,
  opsBackfillSoaPayeeSite: true,
  opsSlimRfpRequestSchema: true,
  opsSlimOnlinePaymentSchema: true,
  opsUpsertOnlineReplenishment: true,
  opsSetMigratedCloseoutStatus: true,
  opsRollbackPromotedMigrated: true,
  opsStageAccountMigration: true,
  opsCommitAccountMigration: true,
  opsClearAccountMigrationStage: true,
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
  opsSyncHeaders: true,
  opsAppendGlTrackerRows: true,
  opsReadOnlineBorrowed: true,
  opsSaveOnlineBorrowed: true,
  opsDeleteOnlineBorrowed: true,
  opsReadGcashLedger: true,
  opsAppendGcashLedger: true,
  opsDeleteGcashLedger: true,
  opsSaveGcashConfig: true,
  opsReadApprovalRequests: true,
  opsCreateApprovalRequest: true,
  opsResolveApprovalRequest: true,
  opsLockList: true,
  opsLockAcquire: true,
  opsLockRelease: true,
  opsLockForceRelease: true
};

var AUDIT_ACTIONS = {
  auditReadLogs: true,
  auditRevertLog: true,
  auditPruneLogs: true
};

var ARCHIVE_ACTIONS = {
  archiveReadManifest: true,
  archiveReadYear: true,
  archiveInspectSources: true,
  archivePreviewYear: true,
  archiveCommitYear: true,
  archiveCheckChanges: true,
  archiveApplyDelta: true,
  archiveSyncCloseoutDelta: true,
  archiveAuditCloseout2026: true,
  archiveCloseout2026: true,
  archiveSetYearLock: true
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
        version: '2.18.3',
        supportsConcurrencyGuards: true,
        supportsSoftLocks: true,
        supportsDataVersionPoll: true,
        supportsOnlinePaymentDesk: true,
        supportsGlTracker: true,
        supportsDrivePdfBase64: true,
        supportsStablePrfOutboundUpsert: true,
        supportsFastArchiveCloseoutSync: true,
        supportsFormulaFreeFastWrites: true,
        supportsPhase2LeanSchema: true,
        supportsExternalOutboundFeed: true,
        supportsOutboundUpdateOnlyFreeze: true,
        userDbSpreadsheetId: USER_DB_SPREADSHEET_ID,
        billingDbSpreadsheetId: BILLING_DB_SPREADSHEET_ID,
        auditLogSpreadsheetId: AUDIT_LOG_SPREADSHEET_ID,
        legacyMigrationSpreadsheetId: LEGACY_MIGRATION_SPREADSHEET_ID,
        historicalArchiveSpreadsheetId: HISTORICAL_ARCHIVE_SPREADSHEET_ID,
        externalOutboundSpreadsheetId: EXTERNAL_OUTBOUND_SPREADSHEET_ID,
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
        supportsHistoricalArchive: true,
        supportsPrfOutboundFeed: true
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

    // Route Scope-Locked Online Payment Desk actions (token-authenticated against User DB, restricted to Online tabs)
    if (DESK_ACTIONS[action]) {
      var deskUserSs = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
      var deskBillingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      response = handleOnlineDeskAction_(deskUserSs, deskBillingSs, action, body);
    } else if (NOTIF_ACTIONS[action]) {
      var notifUserSs = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
      var notifBillingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      response = handleNotifAction_(notifUserSs, notifBillingSs, action, body);
    } else if (ARCHIVE_ACTIONS[action]) {
      var archiveId = String(body.archiveSpreadsheetId || body.spreadsheetId || HISTORICAL_ARCHIVE_SPREADSHEET_ID);
      if (archiveId !== HISTORICAL_ARCHIVE_SPREADSHEET_ID) {
        throw new Error('Historical archive actions are restricted to spreadsheet ' + HISTORICAL_ARCHIVE_SPREADSHEET_ID + '.');
      }
      var archiveSs = openSpreadsheetFast_(archiveId);
      response = handleArchiveAction_(archiveSs, action, body);
    } else if (AUDIT_ACTIONS[action]) {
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

    case 'deskAccessList':
      return jsonResponse_({ ok: true, data: listOnlineDeskAccess_(ss) });

    case 'deskAccessCreate': {
      var createdDesk = createOnlineDeskAccess_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: createdDesk });
    }

    case 'deskAccessUpdate': {
      var updatedDesk = updateOnlineDeskAccess_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: updatedDesk });
    }

    case 'deskAccessRotateToken': {
      var rotatedDesk = rotateOnlineDeskAccessToken_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: rotatedDesk });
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
      runConcurrencyGuards_(ss, body.concurrencyGuards || (body.concurrencyGuard ? [body.concurrencyGuard] : []));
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
      runConcurrencyGuards_(ss, body.concurrencyGuards || (body.concurrencyGuard ? [body.concurrencyGuard] : []));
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
      runConcurrencyGuards_(ss, body.concurrencyGuards || (body.concurrencyGuard ? [body.concurrencyGuard] : []));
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

    case 'opsInspectAccountMigration': {
      var legacyAccSsPost = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectAccountMigration_(legacyAccSsPost, ss) });
    }

    case 'opsReadPrfInboundBridge': {
      var prfSsPost = openSpreadsheetFast_(PRF_TAGGING_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: readPrfInboundBridge_(prfSsPost) });
    }

    case 'opsFetchDriveFileBase64': {
      return jsonResponse_({ ok: true, data: fetchDriveFileBase64_(body) });
    }

    case 'opsSyncPrfOutboundFeed': {
      var outRes = syncPrfOutboundFeed_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: outRes });
    }

    case 'opsSyncExternalOutbound': {
      var targetExtId = String(body.targetSpreadsheetId || EXTERNAL_OUTBOUND_SPREADSHEET_ID).trim();
      if (targetExtId !== EXTERNAL_OUTBOUND_SPREADSHEET_ID) {
        throw new Error('External Outbound sync is restricted to spreadsheet ' + EXTERNAL_OUTBOUND_SPREADSHEET_ID + '.');
      }
      var extSs = openSpreadsheetFast_(EXTERNAL_OUTBOUND_SPREADSHEET_ID);
      var extRes = syncExternalOutboundFeed_(extSs, body, auditMeta);
      return jsonResponse_({ ok: true, data: extRes });
    }

    case 'opsReadExternalOutbound': {
      var readExtId = String(body.targetSpreadsheetId || EXTERNAL_OUTBOUND_SPREADSHEET_ID).trim();
      if (readExtId !== EXTERNAL_OUTBOUND_SPREADSHEET_ID) {
        throw new Error('External Outbound read is restricted to spreadsheet ' + EXTERNAL_OUTBOUND_SPREADSHEET_ID + '.');
      }
      var readExtSs = openSpreadsheetFast_(EXTERNAL_OUTBOUND_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: readExternalOutboundFeed_(readExtSs, body) });
    }

    case 'opsSetOutboundFreeze': {
      return jsonResponse_({ ok: true, data: setOutboundFreeze_(ss, body, auditMeta) });
    }

    case 'opsInspectPhase2Schema': {
      return jsonResponse_({ ok: true, data: inspectPhase2Schema_(ss, body) });
    }

    case 'opsTrimForProcessBlankRows': {
      return jsonResponse_({ ok: true, data: trimForProcessBlankRows_(ss, auditMeta) });
    }

    case 'opsBackfillSoaPayeeSite': {
      return jsonResponse_({ ok: true, data: backfillSoaPayeeSite_(ss, auditMeta) });
    }

    case 'opsSlimRfpRequestSchema': {
      return jsonResponse_({ ok: true, data: slimRfpRequestSchema_(ss, body, auditMeta) });
    }

    case 'opsSlimOnlinePaymentSchema': {
      return jsonResponse_({ ok: true, data: slimOnlinePaymentSchema_(ss, body, auditMeta) });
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

    case 'opsAppendGlTrackerRows': {
      var glRowsRes = appendGlTrackerRows_(ss, Array.isArray(body.rows) ? body.rows : [], auditMeta);
      return jsonResponse_({ ok: true, data: glRowsRes });
    }

    case 'opsReadOnlineBorrowed': {
      return jsonResponse_({ ok: true, data: readOnlineBorrowedRows_(ss) });
    }

    case 'opsReadGcashLedger': {
      return jsonResponse_({ ok: true, data: readGcashLedgerWorkspace_(ss) });
    }

    case 'opsAppendGcashLedger': {
      return jsonResponse_({ ok: true, data: appendGcashLedgerRow_(ss, body.record || body, auditMeta) });
    }

    case 'opsDeleteGcashLedger': {
      return jsonResponse_({
        ok: true,
        data: deleteGcashLedgerRow_(ss, Number(body.rowIndex || 0), String(body.entryId || ''), auditMeta)
      });
    }

    case 'opsSaveGcashConfig': {
      return jsonResponse_({ ok: true, data: saveGcashConfig_(body || {}, auditMeta) });
    }

    case 'opsSaveOnlineBorrowed': {
      var savedBrw = saveOnlineBorrowedRow_(ss, body.record || body, auditMeta);
      return jsonResponse_({ ok: true, data: savedBrw });
    }

    case 'opsDeleteOnlineBorrowed': {
      var delBrw = deleteOnlineBorrowedRow_(
        ss,
        Number(body.rowIndex || 0),
        String(body.borrowId || ''),
        auditMeta
      );
      return jsonResponse_({ ok: true, data: delBrw });
    }

    case 'opsReadApprovalRequests': {
      return jsonResponse_({ ok: true, data: readApprovalRequests_(ss) });
    }

    case 'opsCreateApprovalRequest': {
      var createdApr = createApprovalRequest_(ss, body.request || body, auditMeta);
      return jsonResponse_({ ok: true, data: createdApr });
    }

    case 'opsResolveApprovalRequest': {
      var resolvedApr = resolveApprovalRequest_(ss, body, auditMeta);
      return jsonResponse_({ ok: true, data: resolvedApr });
    }

    case 'opsLockList': {
      return jsonResponse_({ ok: true, data: listSoftLocks_() });
    }

    case 'opsLockAcquire': {
      return jsonResponse_({ ok: true, data: acquireSoftLocks_(body) });
    }

    case 'opsLockRelease': {
      return jsonResponse_({ ok: true, data: releaseSoftLocks_(body) });
    }

    case 'opsLockForceRelease': {
      return jsonResponse_({ ok: true, data: forceReleaseSoftLocks_(body, auditMeta) });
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

function ensureAuditLogSheet_(ss, ensureHeaders) {
  var ssId = ss.getId();
  if (__AUDIT_READY_MEMO__[ssId] && !ensureHeaders) {
    return __AUDIT_READY_MEMO__[ssId];
  }
  var sheet = ss.getSheetByName(AUDIT_LOG_SHEET) || findSheetCaseInsensitive_(ss, AUDIT_LOG_SHEET);
  var createdNow = false;
  if (!sheet) {
    sheet = ss.insertSheet(AUDIT_LOG_SHEET);
    createdNow = true;
  }
  // Only check/sync headers when newly created, empty, or explicitly requested by admin/init calls
  if (createdNow || ensureHeaders || sheet.getLastRow() === 0) {
    syncMissingHeaders_(sheet, 1, AUDIT_LOG_HEADERS);
  }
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
    var sheet = ensureAuditLogSheet_(auditSs, false);
    var nextRow = Math.max(sheet.getLastRow() + 1, 2);
    sheet.getRange(nextRow, 1, rows.length, AUDIT_LOG_HEADERS.length).setValues(rows);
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

  var FORMULA_FREE_WRITE_TABS = {
    soa: true,
    online_payment: true,
    online_replenishment: true,
    gl_tracker: true,
    cv_or: true,
    lut_billers: true,
    lut_accnts: true,
    lut_accntusage: true,
    lut_accntstatus: true,
    lut_sites: true
  };
  var sheetNameLow = String(sheet.getName() || '').trim().toLowerCase();
  var isFormulaFreeTab = Boolean(FORMULA_FREE_WRITE_TABS[sheetNameLow]);
  // Auto-enable formula-free write fast path on RFP_Request once Phase 2A schema cleanup has removed legacy formula columns (Bill Code / RFP Code)
  if (!isFormulaFreeTab && sheetNameLow === 'rfp_request' && Array.isArray(meta.headers) && meta.headers.length > 0) {
    var hasLegacyRfpFormulaCols = false;
    for (var hi = 0; hi < meta.headers.length; hi++) {
      var hLow = String(meta.headers[hi] || '').trim().toLowerCase();
      if (hLow === 'bill code' || hLow === 'rfp code') {
        hasLegacyRfpFormulaCols = true;
        break;
      }
    }
    if (!hasLegacyRfpFormulaCols) {
      isFormulaFreeTab = true;
    }
  }

  for (var cl = 0; cl < clusters.length; cl++) {
    var cluster = clusters[cl];
    var minRow = cluster[0].rowIndex;
    var maxRow = cluster[cluster.length - 1].rowIndex;
    var span = maxRow - minRow + 1;

    var clusterRange = sheet.getRange(minRow, 1, span, colCount);
    var clusterDisp = clusterRange.getDisplayValues();
    var clusterVals = clusterRange.getValues();
    var clusterFormulas = isFormulaFreeTab ? null : clusterRange.getFormulas();
    var emptyFormulaRow = isFormulaFreeTab ? new Array(colCount) : null;

    // Map modified rows by rowIndex (handles duplicate rowIndex entries cleanly)
    var modifiedByRow = {};
    var modifiedOrder = [];

    for (var u = 0; u < cluster.length; u++) {
      var upd = cluster[u];
      var rIdxCur = upd.rowIndex;
      var offset = rIdxCur - minRow;
      var curDisp = clusterDisp[offset];
      var curVals = clusterVals[offset];
      var curFormulas = clusterFormulas ? clusterFormulas[offset] : emptyFormulaRow;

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
    if (!spreadsheetId || spreadsheetId === BILLING_DB_SPREADSHEET_ID) {
      bumpOperationalDataVersion_(norm);
    }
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
  var headerRowIndex = 1;
  var rawHeaderRow;
  if (headerRowOverride >= 1 && headerRowOverride <= lastRow) {
    // Fast path: read only the known header row (avoids scanning 10 rows on every write)
    headerRowIndex = headerRowOverride;
    rawHeaderRow = sheet.getRange(headerRowIndex, 1, 1, lastCol).getDisplayValues()[0];
  } else {
    var probeCount = Math.min(lastRow, 10);
    var probeValues = sheet.getRange(1, 1, probeCount, lastCol).getDisplayValues();
    headerRowIndex = headerRowOverride >= 1
      ? headerRowOverride
      : detectHeaderRowIndex_(probeValues) + 1;
    // Reuse already-fetched probeValues row when headerRowIndex <= probeCount (saves 1 RPC!)
    rawHeaderRow = headerRowIndex <= probeCount
      ? probeValues[headerRowIndex - 1]
      : sheet.getRange(headerRowIndex, 1, 1, lastCol).getDisplayValues()[0];
  }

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
  var glTrackerData = readNonEmptyByColA_('GL_Tracker', 5);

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

  var glTrackerRows = [];
  for (var gi = 0; gi < glTrackerData.rows.length; gi++) {
    var gr = glTrackerData.rows[gi];
    var gDate = String(gr[0] || '').trim();
    var gRfp = String(gr[1] || '').trim();
    var gGlDate = String(gr[2] || '').trim();
    var gStatus = String(gr[3] || '').trim();
    if (!gRfp && !gStatus) continue;
    glTrackerRows.push({
      dateChecked: gDate,
      rfpKey: gRfp,
      glDate: gGlDate,
      glStatus: gStatus,
      encodedBy: String(gr[4] || '').trim()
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
      replenishedCount: liquidationRows.filter(function (r) { return r.dateReceived !== ''; }).length,
      glTrackerCount: glTrackerRows.length
    },
    paidRows: paidRows,
    liquidationRows: liquidationRows,
    glTrackerRows: glTrackerRows
  };
}

/**
 * OUTBOUND COMPATIBILITY VIEW: Materializes `PRF_Outbound_Feed` (A:Z, 26 cols matching
 * `1M321Iz...!IR_RFPReq`) inside `Utility Bill V2027` so `PRF Schedule` updates itself
 * automatically via IMPORTRANGE without touching the external PRF web app.
 */
/**
 * Public 1-click helper to trigger Google Drive OAuth authorization in the Apps Script editor
 * so `opsFetchDriveFileBase64` (`DriveApp.getFileById`) works for multi-page PDF printing.
 */
function authorizeDriveAccess() {
  var root = DriveApp.getRootFolder();
  Logger.log('DriveApp authorized successfully. Root folder: ' + root.getName());
  return { ok: true, rootFolder: root.getName() };
}

/**
 * Read-only Google Drive file fetcher (v2.12.0) for multi-page PDF printing in RfpPrintableModal.
 * Returns base64 payload + mimeType (strictly read-only, capped at 15 MB).
 */
function fetchDriveFileBase64_(body) {
  var fileId = String((body && body.fileId) || '').trim();
  if (!fileId || !/^[A-Za-z0-9_-]{10,120}$/.test(fileId)) {
    throw new Error('Invalid Google Drive fileId.');
  }
  var file = DriveApp.getFileById(fileId);
  var sizeBytes = file.getSize();
  var MAX_BYTES = 15 * 1024 * 1024;
  if (sizeBytes > MAX_BYTES) {
    throw new Error('Drive file exceeds 15 MB inline print limit (' + Math.round(sizeBytes / 1048576) + ' MB).');
  }
  var blob = file.getBlob();
  var mimeType = String(blob.getContentType() || file.getMimeType() || 'application/octet-stream');
  var base64 = Utilities.base64Encode(blob.getBytes());
  return {
    fileId: fileId,
    name: file.getName(),
    mimeType: mimeType,
    sizeBytes: sizeBytes,
    base64: base64
  };
}

function defaultOutboundFreezeEntry_() {
  return {
    frozen: false,
    frozenAt: '',
    frozenBy: '',
    frozenRowCount: 0
  };
}

function normalizeOutboundFreezeEntry_(raw) {
  if (!raw || typeof raw !== 'object') return defaultOutboundFreezeEntry_();
  return {
    frozen: Boolean(raw.frozen),
    frozenAt: String(raw.frozenAt || ''),
    frozenBy: String(raw.frozenBy || ''),
    frozenRowCount: Number(raw.frozenRowCount || 0) || 0
  };
}

/**
 * Global server-authoritative Outbound Update-Only Freeze state stored in ScriptProperties.
 * Ensures every user, browser, auto-sync, and manual sync stops appending new SOAs once locked.
 */
function getOutboundFreezeState_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(OUTBOUND_FREEZE_PROP_KEY);
    if (!raw) {
      return {
        external: defaultOutboundFreezeEntry_(),
        internal: defaultOutboundFreezeEntry_()
      };
    }
    var parsed = JSON.parse(raw);
    return {
      external: normalizeOutboundFreezeEntry_(parsed && parsed.external),
      internal: normalizeOutboundFreezeEntry_(parsed && parsed.internal)
    };
  } catch (_) {
    return {
      external: defaultOutboundFreezeEntry_(),
      internal: defaultOutboundFreezeEntry_()
    };
  }
}

function saveOutboundFreezeState_(nextState) {
  var safe = {
    external: normalizeOutboundFreezeEntry_(nextState && nextState.external),
    internal: normalizeOutboundFreezeEntry_(nextState && nextState.internal)
  };
  PropertiesService.getScriptProperties().setProperty(OUTBOUND_FREEZE_PROP_KEY, JSON.stringify(safe));
  return safe;
}

/**
 * Admin toggle to explicitly lock or unlock Update-Only Freeze mode on External, Internal, or Both outbound feeds.
 */
function setOutboundFreeze_(billingSs, body, auditMeta) {
  var target = String((body && body.target) || 'external').trim().toLowerCase();
  if (target !== 'external' && target !== 'internal' && target !== 'both') {
    throw new Error('Invalid outbound freeze target "' + target + '". Expected external, internal, or both.');
  }
  var frozen = Boolean(body && body.frozen);
  var nowIso = new Date().toISOString();
  var actorName = String(
    (auditMeta && (auditMeta.actorUsername || auditMeta.actor)) ||
    (body && body.actorUsername) ||
    'admin'
  ).trim();

  var state = getOutboundFreezeState_();

  if (target === 'external' || target === 'both') {
    if (frozen) {
      var extCount = state.external.frozenRowCount || 0;
      try {
        var extSs = openSpreadsheetFast_(EXTERNAL_OUTBOUND_SPREADSHEET_ID);
        var extSheet = findSheetCaseInsensitive_(extSs, EXTERNAL_OUTBOUND_SHEET_NAME);
        if (extSheet) extCount = Math.max(0, extSheet.getLastRow() - 1);
      } catch (_) {}
      state.external = {
        frozen: true,
        frozenAt: nowIso,
        frozenBy: actorName,
        frozenRowCount: extCount
      };
    } else {
      state.external = defaultOutboundFreezeEntry_();
    }
  }

  if (target === 'internal' || target === 'both') {
    if (frozen) {
      var intCount = state.internal.frozenRowCount || 0;
      try {
        var intSheet = findSheetCaseInsensitive_(billingSs, PRF_OUTBOUND_FEED_SHEET);
        if (intSheet) intCount = Math.max(0, intSheet.getLastRow() - 1);
      } catch (_) {}
      state.internal = {
        frozen: true,
        frozenAt: nowIso,
        frozenBy: actorName,
        frozenRowCount: intCount
      };
    } else {
      state.internal = defaultOutboundFreezeEntry_();
    }
  }

  var saved = saveOutboundFreezeState_(state);

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: target === 'internal' ? PRF_OUTBOUND_FEED_SHEET : EXTERNAL_OUTBOUND_SHEET_NAME + ' (Outbound Freeze)',
      actionType: 'BATCH_UPDATE',
      recordKey: 'OUTBOUND_FREEZE_' + target.toUpperCase(),
      targetRowIndex: 1,
      summary:
        (frozen ? 'LOCKED (Update-Only / No New SOAs)' : 'UNLOCKED (Allow New SOAs)') +
        ' outbound freeze for target=' + target + ' by ' + actorName + '.',
      beforeObj: null,
      afterObj: saved
    })
  ]);

  return {
    target: target,
    frozen: frozen,
    freezeState: saved,
    updatedAt: nowIso
  };
}

/**
 * Stable-Row In-Place Upsert for `PRF_Outbound_Feed` (v2.17.6).
 * Never reorders or wipes existing rows so external `IMPORTRANGE` formulas in `PRF Schedule`
 * never flicker, shift row references, or break with #REF!.
 *  - Existing rows matching (Helper + RFP No) or (Helper with blank RFP No) are updated IN PLACE
 *    only when their cell values actually changed.
 *  - Supports global Update-Only Freeze (`finalSyncAndFreeze: true` runs 1 final full sync then locks):
 *    once frozen, existing rows update in place (including fallback match by Helper if RFP changes),
 *    while brand-new SOAs/bills created after the final sync are skipped and never appended.
 *  - Existing rows no longer in the active Online Payment payload are marked REMOVED/Cancel in place
 *    without deleting or shifting rows below them.
 */
function syncPrfOutboundFeed_(billingSs, body, auditMeta) {
  var rows = Array.isArray(body.rows) ? body.rows : [];
  var freezeState = getOutboundFreezeState_();
  var isFinalFreeze = Boolean(body && body.finalSyncAndFreeze);
  var updateOnly = !isFinalFreeze && Boolean(freezeState.internal && freezeState.internal.frozen);

  var sheet = findSheetCaseInsensitive_(billingSs, PRF_OUTBOUND_FEED_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(PRF_OUTBOUND_FEED_SHEET);
  }

  // Remove any active sheet filter so written rows are never hidden
  try {
    var existingFilter = sheet.getFilter();
    if (existingFilter) existingFilter.remove();
  } catch (_) {}

  var numCols = PRF_OUTBOUND_FEED_HEADERS.length;
  if (sheet.getMaxColumns() < numCols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), numCols - sheet.getMaxColumns());
  }

  // Ensure header row exists in Row 1 without disturbing data rows
  var lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.getRange(1, 1, 1, numCols).setValues([PRF_OUTBOUND_FEED_HEADERS]);
    sheet.setFrozenRows(1);
    lastRow = 1;
  } else {
    var existingHeaders = sheet.getRange(1, 1, 1, numCols).getDisplayValues()[0];
    var headerDiff = false;
    for (var hc = 0; hc < numCols; hc++) {
      if (String(existingHeaders[hc] || '').trim() !== PRF_OUTBOUND_FEED_HEADERS[hc]) {
        headerDiff = true;
        break;
      }
    }
    if (headerDiff) {
      sheet.getRange(1, 1, 1, numCols).setValues([PRF_OUTBOUND_FEED_HEADERS]);
    }
    sheet.setFrozenRows(1);
  }

  // Read existing rows (Row 2..lastRow) once to preserve exact row positions
  var existingDataCount = lastRow > 1 ? lastRow - 1 : 0;
  var existingFormulas = existingDataCount > 0 ? sheet.getRange(2, 1, existingDataCount, numCols).getFormulas() : [];
  var existingDisplays = existingDataCount > 0 ? sheet.getRange(2, 1, existingDataCount, numCols).getDisplayValues() : [];

  var idxHelper = PRF_OUTBOUND_FEED_HEADERS.indexOf('Helper');       // 3 (Col D)
  var idxLink = PRF_OUTBOUND_FEED_HEADERS.indexOf('Link');           // 9 (Col J)
  var idxRfpNo = PRF_OUTBOUND_FEED_HEADERS.indexOf('RFP No');        // 16 (Col Q)
  var idxRfpStatus = PRF_OUTBOUND_FEED_HEADERS.indexOf('RFP Status');// 19 (Col T)
  var idxRfpCancel = PRF_OUTBOUND_FEED_HEADERS.indexOf('RFP Cancel');// 20 (Col U)

  // Map existing rows by (Helper|RfpNo), blank RFP Helper, and any row by Helper (Update-Only fallback)
  var rowByHelperAndRfp = {};
  var blankRfpRowByHelper = {};
  var anyRowsByHelper = {};
  var activeExistingRows = [];

  for (var er = 0; er < existingDataCount; er++) {
    var eHelper = String(existingDisplays[er][idxHelper] || '').trim().toLowerCase();
    var eRfpNo = String(existingDisplays[er][idxRfpNo] || '').trim().toLowerCase();
    if (!eHelper) continue;
    var sheetRowNum = er + 2;
    activeExistingRows.push({ rowIndex: sheetRowNum, arrayIdx: er, helper: eHelper, rfpNo: eRfpNo });
    if (!anyRowsByHelper[eHelper]) anyRowsByHelper[eHelper] = [];
    anyRowsByHelper[eHelper].push(sheetRowNum);
    if (eRfpNo) {
      rowByHelperAndRfp[eHelper + '|' + eRfpNo] = sheetRowNum;
    } else if (!blankRfpRowByHelper[eHelper]) {
      blankRfpRowByHelper[eHelper] = sheetRowNum;
    }
  }

  var toRowArray = function (obj) {
    return PRF_OUTBOUND_FEED_HEADERS.map(function (h) {
      var val = obj[h] !== undefined && obj[h] !== null ? String(obj[h]).trim() : '';
      if (h === 'Link' && /^https?:\/\//i.test(val)) {
        return '=HYPERLINK("' + val.replace(/"/g, '""') + '", "View")';
      }
      return val;
    });
  };

  var rowsAreEqual = function (arrayIdx, nextArr) {
    var curDisp = existingDisplays[arrayIdx];
    var curForm = existingFormulas[arrayIdx];
    for (var c = 0; c < numCols; c++) {
      var curVal = c === idxLink && curForm[c] ? String(curForm[c]).trim() : String(curDisp[c] || '').trim();
      var nextVal = String(nextArr[c] || '').trim();
      if (curVal !== nextVal) return false;
    }
    return true;
  };

  var matchedSheetRows = {};
  var updatedCount = 0;
  var unchangedCount = 0;
  var skippedNewCount = 0;
  var appendMatrix = [];

  var applyPrfRowUpdate = function (targetSheetRow, nextArr) {
    matchedSheetRows[targetSheetRow] = true;
    var arrIdx = targetSheetRow - 2;
    if (!rowsAreEqual(arrIdx, nextArr)) {
      var rRange = sheet.getRange(targetSheetRow, 1, 1, numCols);
      sheet.getRange(targetSheetRow, 1).setNumberFormat('@');
      sheet.getRange(targetSheetRow, 4).setNumberFormat('@');
      sheet.getRange(targetSheetRow, 17).setNumberFormat('@');
      sheet.getRange(targetSheetRow, 22).setNumberFormat('@');
      rRange.setValues([nextArr]);
      updatedCount += 1;
    } else {
      unchangedCount += 1;
    }
  };

  var preparedRows = [];
  for (var i = 0; i < rows.length; i++) {
    var obj = rows[i] || {};
    var inHelper = String(obj['Helper'] || '').trim().toLowerCase();
    var inRfpNo = String(obj['RFP No'] || '').trim().toLowerCase();
    if (!inHelper) continue;
    preparedRows.push({
      nextArr: toRowArray(obj),
      inHelper: inHelper,
      inRfpNo: inRfpNo,
      matched: false
    });
  }

  // Pass 1: Exact primary matches ((Helper|RfpNo) or blank-RFP Helper)
  for (var p1 = 0; p1 < preparedRows.length; p1++) {
    var item1 = preparedRows[p1];
    var targetSheetRow = 0;
    if (item1.inRfpNo && rowByHelperAndRfp[item1.inHelper + '|' + item1.inRfpNo]) {
      targetSheetRow = rowByHelperAndRfp[item1.inHelper + '|' + item1.inRfpNo];
    } else if (blankRfpRowByHelper[item1.inHelper] && !matchedSheetRows[blankRfpRowByHelper[item1.inHelper]]) {
      targetSheetRow = blankRfpRowByHelper[item1.inHelper];
    }
    if (targetSheetRow > 0 && !matchedSheetRows[targetSheetRow]) {
      item1.matched = true;
      applyPrfRowUpdate(targetSheetRow, item1.nextArr);
    }
  }

  // Pass 2: Unmatched incoming rows -> in Update-Only mode, fallback-match existing frozen Helper row in place; never append new SOAs
  for (var p2 = 0; p2 < preparedRows.length; p2++) {
    var item2 = preparedRows[p2];
    if (item2.matched) continue;

    if (updateOnly) {
      var fallbackRow = 0;
      var helperCandidates = anyRowsByHelper[item2.inHelper] || [];
      for (var hc2 = 0; hc2 < helperCandidates.length; hc2++) {
        if (!matchedSheetRows[helperCandidates[hc2]]) {
          fallbackRow = helperCandidates[hc2];
          break;
        }
      }
      if (fallbackRow > 0) {
        item2.matched = true;
        applyPrfRowUpdate(fallbackRow, item2.nextArr);
      } else {
        skippedNewCount += 1;
      }
    } else {
      appendMatrix.push(item2.nextArr);
    }
  }

  // Mark any previously synced rows no longer in active online payload as REMOVED/Cancel in place (never shift rows!)
  var retiredCount = 0;
  for (var a = 0; a < activeExistingRows.length; a++) {
    var info = activeExistingRows[a];
    if (matchedSheetRows[info.rowIndex]) continue;
    var curStatus = String(existingDisplays[info.arrayIdx][idxRfpStatus] || '').trim().toUpperCase();
    var curCancel = String(existingDisplays[info.arrayIdx][idxRfpCancel] || '').trim().toLowerCase();
    if (curStatus !== 'CANCELLED' && curStatus !== 'REMOVED' && curCancel !== 'cancel') {
      sheet.getRange(info.rowIndex, idxRfpStatus + 1).setValue('REMOVED');
      sheet.getRange(info.rowIndex, idxRfpCancel + 1).setValue('Cancel');
      retiredCount += 1;
    }
  }

  // Append brand-new rows strictly at the bottom (only when NOT in Update-Only freeze mode)
  if (!updateOnly && appendMatrix.length > 0) {
    var startAppendRow = Math.max(2, lastRow + 1);
    var neededRows = startAppendRow + appendMatrix.length - 1;
    if (sheet.getMaxRows() < neededRows) {
      sheet.insertRowsAfter(sheet.getMaxRows(), neededRows - sheet.getMaxRows());
    }
    sheet.getRange(startAppendRow, 1, appendMatrix.length, 1).setNumberFormat('@');
    sheet.getRange(startAppendRow, 4, appendMatrix.length, 1).setNumberFormat('@');
    sheet.getRange(startAppendRow, 17, appendMatrix.length, 1).setNumberFormat('@');
    sheet.getRange(startAppendRow, 22, appendMatrix.length, 1).setNumberFormat('@');
    sheet.getRange(startAppendRow, 1, appendMatrix.length, numCols).setValues(appendMatrix);
  }

  SpreadsheetApp.flush();

  var nowIso = new Date().toISOString();
  if (isFinalFreeze) {
    var actorName = String(
      (auditMeta && (auditMeta.actorUsername || auditMeta.actor)) ||
      (body && body.actorUsername) ||
      'admin'
    ).trim();
    freezeState.internal = {
      frozen: true,
      frozenAt: nowIso,
      frozenBy: actorName,
      frozenRowCount: Math.max(0, sheet.getLastRow() - 1)
    };
    freezeState = saveOutboundFreezeState_(freezeState);
  }

  var warnAudit = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: PRF_OUTBOUND_FEED_SHEET,
      actionType: 'BATCH_UPDATE',
      recordKey: isFinalFreeze ? 'PRF_OUTBOUND_FINAL_FREEZE' : 'PRF_OUTBOUND_SYNC',
      targetRowIndex: 2,
      summary:
        (isFinalFreeze
          ? 'FINAL SYNC & LOCKED (Update-Only) '
          : updateOnly
          ? 'Update-Only sync to '
          : 'Stable upsert to ') +
        PRF_OUTBOUND_FEED_SHEET +
        ': ' +
        appendMatrix.length +
        ' appended, ' +
        updatedCount +
        ' updated in place, ' +
        unchangedCount +
        ' unchanged' +
        (skippedNewCount > 0 ? ', ' + skippedNewCount + ' new SOA(s) skipped (frozen)' : '') +
        (retiredCount > 0 ? ', ' + retiredCount + ' retired in place' : '') +
        '.',
      beforeObj: null,
      afterObj: {
        rowCount: rows.length,
        appended: appendMatrix.length,
        updated: updatedCount,
        unchanged: unchangedCount,
        skippedNew: skippedNewCount,
        retired: retiredCount,
        updateOnlyMode: updateOnly,
        finalSyncAndFreeze: isFinalFreeze,
        freezeState: freezeState.internal
      }
    })
  ]);

  var out = {
    synced: true,
    sheetName: PRF_OUTBOUND_FEED_SHEET,
    rowCount: rows.length,
    appendedCount: appendMatrix.length,
    updatedCount: updatedCount,
    unchangedCount: unchangedCount,
    skippedNewCount: skippedNewCount,
    retiredCount: retiredCount,
    updateOnlyMode: updateOnly,
    finalSyncAndFreeze: isFinalFreeze,
    freezeState: freezeState.internal,
    syncedAt: nowIso
  };
  if (warnAudit) out.auditWarning = warnAudit;
  return out;
}

/* ==================== PHASE 2A LEAN-SCHEMA & PHASE 2B EXTERNAL OUTBOUND (v2.16.0–v2.17.6) ==================== */

function normalizePhase2Header_(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Phase 2B External Outbound Status Feed (`Request_Status_Feed` in 1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA).
 * Stable-row in-place upsert of the 14-column lean request status feed for live Submission System lookups.
 * Supports global Update-Only Freeze (`finalSyncAndFreeze: true` runs 1 final full sync then stops adding new SOAs).
 */
function syncExternalOutboundFeed_(externalSs, body, auditMeta) {
  var rows = Array.isArray(body.rows) ? body.rows : [];
  var freezeState = getOutboundFreezeState_();
  var isFinalFreeze = Boolean(body && body.finalSyncAndFreeze);
  var updateOnly = !isFinalFreeze && Boolean(freezeState.external && freezeState.external.frozen);

  var targetSheetName = String(body.sheetName || EXTERNAL_OUTBOUND_SHEET_NAME).trim() || EXTERNAL_OUTBOUND_SHEET_NAME;
  var sheet = findSheetCaseInsensitive_(externalSs, targetSheetName);
  if (!sheet) {
    sheet = externalSs.insertSheet(targetSheetName);
  }

  try {
    var existingFilter = sheet.getFilter();
    if (existingFilter) existingFilter.remove();
  } catch (_) {}

  var numCols = EXTERNAL_OUTBOUND_HEADERS.length;
  if (sheet.getMaxColumns() < numCols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), numCols - sheet.getMaxColumns());
  }

  var lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.getRange(1, 1, 1, numCols).setValues([EXTERNAL_OUTBOUND_HEADERS]);
    sheet.setFrozenRows(1);
    lastRow = 1;
  } else {
    var existingHeaders = sheet.getRange(1, 1, 1, numCols).getDisplayValues()[0];
    var headerDiff = false;
    for (var hc = 0; hc < numCols; hc++) {
      if (String(existingHeaders[hc] || '').trim() !== EXTERNAL_OUTBOUND_HEADERS[hc]) {
        headerDiff = true;
        break;
      }
    }
    if (headerDiff) {
      sheet.getRange(1, 1, 1, numCols).setValues([EXTERNAL_OUTBOUND_HEADERS]);
    }
    sheet.setFrozenRows(1);
  }

  var existingDataCount = lastRow > 1 ? lastRow - 1 : 0;
  var existingDisplays = existingDataCount > 0
    ? sheet.getRange(2, 1, existingDataCount, numCols).getDisplayValues()
    : [];

  var idxReqId = 0;       // Col A: Request ID
  var idxHelper = 4;      // Col E: Helper
  var idxTxType = 5;      // Col F: Transaction Type
  var idxRfpNo = 6;       // Col G: RFP Number
  var idxStatus = 12;     // Col M: Status
  var idxLastUpd = 13;    // Col N: Last Updated

  var rowByReqAndRfp = {};
  var blankRfpRowByReq = {};
  var anyRowsByReq = {};
  var rowByHelperAndRfp = {};
  var blankRfpRowByHelper = {};
  var anyRowsByHelperTx = {};
  var activeExistingRows = [];

  for (var er = 0; er < existingDataCount; er++) {
    var eReq = String(existingDisplays[er][idxReqId] || '').trim().toLowerCase();
    var eHelper = String(existingDisplays[er][idxHelper] || '').trim().toLowerCase();
    var eTx = String(existingDisplays[er][idxTxType] || 'bills').trim().toLowerCase();
    var eRfp = String(existingDisplays[er][idxRfpNo] || '').trim().toLowerCase();
    if (!eReq && !eHelper) continue;

    var sheetRowNum = er + 2;
    activeExistingRows.push({ rowIndex: sheetRowNum, arrayIdx: er });

    if (eReq) {
      if (!anyRowsByReq[eReq]) anyRowsByReq[eReq] = [];
      anyRowsByReq[eReq].push(sheetRowNum);
      if (eRfp) {
        rowByReqAndRfp[eReq + '|' + eRfp] = sheetRowNum;
      } else if (!blankRfpRowByReq[eReq]) {
        blankRfpRowByReq[eReq] = sheetRowNum;
      }
    }
    if (eHelper) {
      var hTxKey = eHelper + '|' + eTx;
      if (!anyRowsByHelperTx[hTxKey]) anyRowsByHelperTx[hTxKey] = [];
      anyRowsByHelperTx[hTxKey].push(sheetRowNum);
      if (eRfp) {
        rowByHelperAndRfp[hTxKey + '|' + eRfp] = sheetRowNum;
      } else if (!blankRfpRowByHelper[hTxKey]) {
        blankRfpRowByHelper[hTxKey] = sheetRowNum;
      }
    }
  }

  var toRowArray = function (obj) {
    return EXTERNAL_OUTBOUND_HEADERS.map(function (h) {
      var val = obj[h] !== undefined && obj[h] !== null ? String(obj[h]).trim() : '';
      return val;
    });
  };

  // Compare cols 0..12 (ignore Last Updated col 13 so unchanged rows don't cause noisy writes!)
  var rowsMeaningfullyEqual = function (arrayIdx, nextArr) {
    var curDisp = existingDisplays[arrayIdx];
    for (var c = 0; c < idxLastUpd; c++) {
      if (String(curDisp[c] || '').trim() !== String(nextArr[c] || '').trim()) {
        return false;
      }
    }
    return true;
  };

  var matchedSheetRows = {};
  var updatedCount = 0;
  var unchangedCount = 0;
  var skippedNewCount = 0;
  var appendMatrix = [];
  var plainTextCols = [1, 2, 5, 7, 9]; // Request ID, Account No, Helper, RFP Number, CV Number

  var applyExtRowUpdate = function (targetSheetRow, nextArr) {
    matchedSheetRows[targetSheetRow] = true;
    var arrIdx = targetSheetRow - 2;
    if (!rowsMeaningfullyEqual(arrIdx, nextArr)) {
      for (var pt = 0; pt < plainTextCols.length; pt++) {
        sheet.getRange(targetSheetRow, plainTextCols[pt]).setNumberFormat('@');
      }
      sheet.getRange(targetSheetRow, 1, 1, numCols).setValues([nextArr]);
      updatedCount += 1;
    } else {
      unchangedCount += 1;
    }
  };

  var preparedRows = [];
  for (var i = 0; i < rows.length; i++) {
    var obj = rows[i] || {};
    var inReq = String(obj['Request ID'] || '').trim().toLowerCase();
    var inHelper = String(obj['Helper'] || '').trim().toLowerCase();
    var inTx = String(obj['Transaction Type'] || 'bills').trim().toLowerCase();
    var inRfp = String(obj['RFP Number'] || '').trim().toLowerCase();
    if (!inReq && !inHelper) continue;
    preparedRows.push({
      nextArr: toRowArray(obj),
      inReq: inReq,
      inHelper: inHelper,
      hTx: inHelper + '|' + inTx,
      inRfp: inRfp,
      matched: false
    });
  }

  // Pass 1: Exact primary matches ((Req|Rfp), blankRfpByReq, (Helper|Tx|Rfp), blankRfpByHelper)
  for (var p1 = 0; p1 < preparedRows.length; p1++) {
    var item1 = preparedRows[p1];
    var targetSheetRow = 0;
    if (item1.inReq && item1.inRfp && rowByReqAndRfp[item1.inReq + '|' + item1.inRfp]) {
      targetSheetRow = rowByReqAndRfp[item1.inReq + '|' + item1.inRfp];
    } else if (item1.inReq && blankRfpRowByReq[item1.inReq] && !matchedSheetRows[blankRfpRowByReq[item1.inReq]]) {
      targetSheetRow = blankRfpRowByReq[item1.inReq];
    } else if (item1.inHelper && item1.inRfp && rowByHelperAndRfp[item1.hTx + '|' + item1.inRfp]) {
      targetSheetRow = rowByHelperAndRfp[item1.hTx + '|' + item1.inRfp];
    } else if (item1.inHelper && blankRfpRowByHelper[item1.hTx] && !matchedSheetRows[blankRfpRowByHelper[item1.hTx]]) {
      targetSheetRow = blankRfpRowByHelper[item1.hTx];
    }

    if (targetSheetRow > 0 && !matchedSheetRows[targetSheetRow]) {
      item1.matched = true;
      applyExtRowUpdate(targetSheetRow, item1.nextArr);
    }
  }

  // Pass 2: Unmatched incoming rows -> in Update-Only mode, fallback-match existing frozen Request ID or Helper+Tx row in place; never append brand-new SOAs
  for (var p2 = 0; p2 < preparedRows.length; p2++) {
    var item2 = preparedRows[p2];
    if (item2.matched) continue;

    if (updateOnly) {
      var fallbackRow = 0;
      if (item2.inReq && anyRowsByReq[item2.inReq]) {
        var reqList = anyRowsByReq[item2.inReq];
        for (var rc = 0; rc < reqList.length; rc++) {
          if (!matchedSheetRows[reqList[rc]]) {
            fallbackRow = reqList[rc];
            break;
          }
        }
      }
      if (!fallbackRow && item2.inHelper && anyRowsByHelperTx[item2.hTx]) {
        var hList = anyRowsByHelperTx[item2.hTx];
        for (var hc2 = 0; hc2 < hList.length; hc2++) {
          if (!matchedSheetRows[hList[hc2]]) {
            fallbackRow = hList[hc2];
            break;
          }
        }
      }

      if (fallbackRow > 0) {
        item2.matched = true;
        applyExtRowUpdate(fallbackRow, item2.nextArr);
      } else {
        skippedNewCount += 1;
      }
    } else {
      appendMatrix.push(item2.nextArr);
    }
  }

  var retiredCount = 0;
  var nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  for (var a = 0; a < activeExistingRows.length; a++) {
    var info = activeExistingRows[a];
    if (matchedSheetRows[info.rowIndex]) continue;
    var curStatus = String(existingDisplays[info.arrayIdx][idxStatus] || '').trim().toUpperCase();
    if (curStatus !== 'REMOVED' && curStatus !== 'CANCELLED') {
      sheet.getRange(info.rowIndex, idxStatus + 1, 1, 2).setValues([['Removed', nowStamp]]);
      retiredCount += 1;
    }
  }

  if (!updateOnly && appendMatrix.length > 0) {
    var startAppendRow = Math.max(2, lastRow + 1);
    var neededRows = startAppendRow + appendMatrix.length - 1;
    if (sheet.getMaxRows() < neededRows) {
      sheet.insertRowsAfter(sheet.getMaxRows(), neededRows - sheet.getMaxRows());
    }
    for (var pt2 = 0; pt2 < plainTextCols.length; pt2++) {
      sheet.getRange(startAppendRow, plainTextCols[pt2], appendMatrix.length, 1).setNumberFormat('@');
    }
    sheet.getRange(startAppendRow, 1, appendMatrix.length, numCols).setValues(appendMatrix);
  }

  SpreadsheetApp.flush();

  var nowIso = new Date().toISOString();
  if (isFinalFreeze) {
    var actorName = String(
      (auditMeta && (auditMeta.actorUsername || auditMeta.actor)) ||
      (body && body.actorUsername) ||
      'admin'
    ).trim();
    freezeState.external = {
      frozen: true,
      frozenAt: nowIso,
      frozenBy: actorName,
      frozenRowCount: Math.max(0, sheet.getLastRow() - 1)
    };
    freezeState = saveOutboundFreezeState_(freezeState);
  }

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: targetSheetName + ' (External)',
      actionType: 'BATCH_UPDATE',
      recordKey: isFinalFreeze ? 'EXTERNAL_OUTBOUND_FINAL_FREEZE' : 'EXTERNAL_OUTBOUND_SYNC',
      targetRowIndex: 2,
      summary:
        (isFinalFreeze
          ? 'FINAL SYNC & LOCKED (Update-Only) External Outbound ('
          : updateOnly
          ? 'Update-Only sync to External Outbound ('
          : 'Synced External Outbound (') +
        targetSheetName + '): ' +
        appendMatrix.length + ' appended, ' +
        updatedCount + ' updated, ' +
        unchangedCount + ' unchanged' +
        (skippedNewCount > 0 ? ', ' + skippedNewCount + ' new SOA(s) skipped (frozen)' : '') +
        (retiredCount > 0 ? ', ' + retiredCount + ' retired' : '') + '.',
      beforeObj: null,
      afterObj: {
        spreadsheetId: externalSs.getId(),
        sheetName: targetSheetName,
        rowCount: rows.length,
        appended: appendMatrix.length,
        updated: updatedCount,
        unchanged: unchangedCount,
        skippedNew: skippedNewCount,
        retired: retiredCount,
        updateOnlyMode: updateOnly,
        finalSyncAndFreeze: isFinalFreeze,
        freezeState: freezeState.external
      }
    })
  ]);

  return {
    synced: true,
    spreadsheetId: externalSs.getId(),
    sheetName: targetSheetName,
    rowCount: rows.length,
    updatedCount: updatedCount,
    appendedCount: appendMatrix.length,
    unchangedCount: unchangedCount,
    skippedNewCount: skippedNewCount,
    retiredCount: retiredCount,
    updateOnlyMode: updateOnly,
    finalSyncAndFreeze: isFinalFreeze,
    freezeState: freezeState.external,
    syncedAt: nowIso
  };
}

/**
 * Lightweight single-RPC reader for External Outbound (`Request_Status_Feed`)
 * used by the on-demand Outbound Status Checker to compare what the Bill Submission System
 * currently sees against live portal records.
 */
function readExternalOutboundFeed_(externalSs, body) {
  var targetSheetName = String((body && body.sheetName) || EXTERNAL_OUTBOUND_SHEET_NAME).trim() || EXTERNAL_OUTBOUND_SHEET_NAME;
  var extFreeze = getOutboundFreezeState_().external;
  var sheet = findSheetCaseInsensitive_(externalSs, targetSheetName);
  if (!sheet) {
    return {
      spreadsheetId: externalSs.getId(),
      sheetName: targetSheetName,
      headers: EXTERNAL_OUTBOUND_HEADERS,
      rowCount: 0,
      rows: [],
      freezeState: extFreeze,
      readAt: new Date().toISOString()
    };
  }
  var lastRow = sheet.getLastRow();
  var numCols = EXTERNAL_OUTBOUND_HEADERS.length;
  if (lastRow <= 1) {
    return {
      spreadsheetId: externalSs.getId(),
      sheetName: sheet.getName(),
      headers: EXTERNAL_OUTBOUND_HEADERS,
      rowCount: 0,
      rows: [],
      freezeState: extFreeze,
      readAt: new Date().toISOString()
    };
  }
  var displays = sheet.getRange(2, 1, lastRow - 1, numCols).getDisplayValues();
  var rows = [];
  for (var i = 0; i < displays.length; i++) {
    var r = displays[i];
    var reqId = String(r[0] || '').trim();
    var helper = String(r[4] || '').trim();
    if (!reqId && !helper) continue;
    var obj = { rowIndex: i + 2 };
    for (var c = 0; c < numCols; c++) {
      obj[EXTERNAL_OUTBOUND_HEADERS[c]] = String(r[c] || '').trim();
    }
    rows.push(obj);
  }
  return {
    spreadsheetId: externalSs.getId(),
    sheetName: sheet.getName(),
    headers: EXTERNAL_OUTBOUND_HEADERS,
    rowCount: rows.length,
    rows: rows,
    freezeState: extFreeze,
    readAt: new Date().toISOString()
  };
}

/**
 * Finds the true last populated data row on `For_Process` by scanning A:E (=QUERY output)
 * with matchFormulaText(false), ignoring empty trailing drag-down formulas in F/G/J down to row 50,500.
 */
function findForProcessTruePopulatedRow_(fpSheet) {
  if (!fpSheet) return 0;
  var maxRows = fpSheet.getMaxRows();
  var probeCols = Math.min(Math.max(fpSheet.getMaxColumns(), 1), 5);
  if (maxRows < 1) return 0;
  try {
    var lastMatch = fpSheet
      .getRange(1, 1, maxRows, probeCols)
      .createTextFinder('\\S')
      .useRegularExpression(true)
      .matchFormulaText(false)
      .findPrevious();
    if (lastMatch) return Math.max(lastMatch.getRow(), 1);
  } catch (_) {}
  return Math.max(fpSheet.getLastRow(), 1);
}

/**
 * Phase 2A/2B Workbook Health & Schema Inspector (`opsInspectPhase2Schema`).
 */
function inspectPhase2Schema_(billingSs, body) {
  // 1. For_Process inspection (ignores trailing blank drag-down formulas via TextFinder on A:E)
  var fpSheet = findSheetCaseInsensitive_(billingSs, 'For_Process');
  var fpMaxRows = fpSheet ? fpSheet.getMaxRows() : 0;
  var fpMaxCols = fpSheet ? fpSheet.getMaxColumns() : 0;
  var fpPopulated = findForProcessTruePopulatedRow_(fpSheet);
  var fpRecommended = Math.min(fpMaxRows, Math.max(fpPopulated + 500, 1000));
  var fpTotalCells = fpMaxRows * fpMaxCols;
  var fpReclaimable = fpMaxRows > fpRecommended ? (fpMaxRows - fpRecommended) * fpMaxCols : 0;

  // 2. SOA inspection
  var soaSheet = findSheetCaseInsensitive_(billingSs, 'SOA');
  var soaLastRow = soaSheet ? soaSheet.getLastRow() : 0;
  var soaLastCol = soaSheet ? soaSheet.getLastColumn() : 0;
  var soaHeaders = soaSheet && soaLastCol > 0 ? soaSheet.getRange(1, 1, 1, soaLastCol).getDisplayValues()[0] : [];
  var soaPayeeIdx = -1;
  var soaSiteIdx = -1;
  var soaOneOffIdx = -1;
  for (var si = 0; si < soaHeaders.length; si++) {
    var sn = normalizePhase2Header_(soaHeaders[si]);
    if (sn === 'payee' || sn === 'biller') soaPayeeIdx = si;
    if (sn === 'site' || sn === 'project') soaSiteIdx = si;
    if (sn === 'isoneoff' || sn === 'oneoff') soaOneOffIdx = si;
  }
  var soaDataRows = Math.max(0, soaLastRow - 1);
  var blankPayeeCount = soaPayeeIdx === -1 ? soaDataRows : 0;
  var blankSiteCount = soaSiteIdx === -1 ? soaDataRows : 0;
  if (soaSheet && soaDataRows > 0 && (soaPayeeIdx >= 0 || soaSiteIdx >= 0)) {
    if (soaPayeeIdx >= 0) {
      var pVals = soaSheet.getRange(2, soaPayeeIdx + 1, soaDataRows, 1).getDisplayValues();
      for (var pi = 0; pi < pVals.length; pi++) {
        if (!String(pVals[pi][0] || '').trim()) blankPayeeCount += 1;
      }
    }
    if (soaSiteIdx >= 0) {
      var sVals = soaSheet.getRange(2, soaSiteIdx + 1, soaDataRows, 1).getDisplayValues();
      for (var sti = 0; sti < sVals.length; sti++) {
        if (!String(sVals[sti][0] || '').trim()) blankSiteCount += 1;
      }
    }
  }

  // 3. RFP_Request inspection
  var rfpSheet = findSheetCaseInsensitive_(billingSs, 'RFP_Request');
  var rfpLastRow = rfpSheet ? rfpSheet.getLastRow() : 0;
  var rfpLastCol = rfpSheet ? rfpSheet.getLastColumn() : 0;
  var rfpHeaders = rfpSheet && rfpLastCol > 0 ? rfpSheet.getRange(1, 1, 1, rfpLastCol).getDisplayValues()[0] : [];
  var rfpDropLookup = {};
  for (var rd = 0; rd < PHASE2_RFP_DROPPABLE_HEADERS.length; rd++) {
    rfpDropLookup[normalizePhase2Header_(PHASE2_RFP_DROPPABLE_HEADERS[rd])] = PHASE2_RFP_DROPPABLE_HEADERS[rd];
  }
  var rfpDroppablePresent = [];
  for (var rh = 0; rh < rfpHeaders.length; rh++) {
    var rNorm = normalizePhase2Header_(rfpHeaders[rh]);
    if (rfpDropLookup[rNorm]) {
      rfpDroppablePresent.push(String(rfpHeaders[rh]).trim());
    }
  }
  var rfpFormulaCellCount = 0;
  if (rfpSheet && rfpLastRow > 1 && rfpLastCol > 0) {
    var rfpFormulas = rfpSheet.getRange(2, 1, rfpLastRow - 1, rfpLastCol).getFormulas();
    for (var fr = 0; fr < rfpFormulas.length; fr++) {
      for (var fc = 0; fc < rfpFormulas[fr].length; fc++) {
        if (rfpFormulas[fr][fc]) rfpFormulaCellCount += 1;
      }
    }
  }

  // 4. Online_Payment inspection
  var opSheet = findSheetCaseInsensitive_(billingSs, 'Online_Payment');
  var opLastRow = opSheet ? opSheet.getLastRow() : 0;
  var opLastCol = opSheet ? opSheet.getLastColumn() : 0;
  var opHeaders = opSheet && opLastCol > 0 ? opSheet.getRange(1, 1, 1, opLastCol).getDisplayValues()[0] : [];
  var opDropLookup = {};
  for (var od = 0; od < PHASE2_ONLINE_PAYMENT_DROPPABLE_HEADERS.length; od++) {
    opDropLookup[normalizePhase2Header_(PHASE2_ONLINE_PAYMENT_DROPPABLE_HEADERS[od])] = PHASE2_ONLINE_PAYMENT_DROPPABLE_HEADERS[od];
  }
  var opDroppablePresent = [];
  var hasDupChannel = false;
  for (var oh = 0; oh < opHeaders.length; oh++) {
    var oNorm = normalizePhase2Header_(opHeaders[oh]);
    if (oNorm === 'channelsourcefund') hasDupChannel = true;
    if (opDropLookup[oNorm]) {
      opDroppablePresent.push(String(opHeaders[oh]).trim());
    }
  }

  // 5. Internal Outbound (`PRF_Outbound_Feed`) + Server-Side Freeze State
  var freezeState = getOutboundFreezeState_();
  var intSheet = findSheetCaseInsensitive_(billingSs, PRF_OUTBOUND_FEED_SHEET);
  var intRowCount = intSheet ? Math.max(0, intSheet.getLastRow() - 1) : 0;
  var intColCount = intSheet ? intSheet.getLastColumn() : 0;

  // 6. External Outbound (`1yUbh3...!Request_Status_Feed`)
  var extId = String((body && body.externalSpreadsheetId) || EXTERNAL_OUTBOUND_SPREADSHEET_ID).trim();
  var extInfo = {
    spreadsheetId: extId,
    accessible: false,
    exists: false,
    sheetName: EXTERNAL_OUTBOUND_SHEET_NAME,
    rowCount: 0,
    colCount: 0,
    freezeState: freezeState.external
  };
  try {
    var extSs = openSpreadsheetFast_(extId);
    extInfo.accessible = true;
    var extSheet = findSheetCaseInsensitive_(extSs, EXTERNAL_OUTBOUND_SHEET_NAME);
    if (extSheet) {
      extInfo.exists = true;
      extInfo.rowCount = Math.max(0, extSheet.getLastRow() - 1);
      extInfo.colCount = extSheet.getLastColumn();
    }
  } catch (extErr) {
    extInfo.accessible = false;
    extInfo.error = String(extErr && extErr.message ? extErr.message : extErr);
  }

  return {
    inspectedAt: new Date().toISOString(),
    forProcess: {
      maxRows: fpMaxRows,
      maxCols: fpMaxCols,
      populatedRows: fpPopulated,
      totalCells: fpTotalCells,
      reclaimableCells: fpReclaimable,
      recommendedTargetRows: fpRecommended
    },
    soa: {
      rowCount: soaDataRows,
      colCount: soaLastCol,
      hasPayeeCol: soaPayeeIdx >= 0,
      hasSiteCol: soaSiteIdx >= 0,
      hasOneOffCol: soaOneOffIdx >= 0,
      blankPayeeCount: blankPayeeCount,
      blankSiteCount: blankSiteCount
    },
    rfpRequest: {
      rowCount: Math.max(0, rfpLastRow - 1),
      colCount: rfpLastCol,
      formulaCellCount: rfpFormulaCellCount,
      droppableColumnsPresent: rfpDroppablePresent,
      isAlreadyLean: rfpDroppablePresent.length === 0 && rfpFormulaCellCount === 0
    },
    onlinePayment: {
      rowCount: Math.max(0, opLastRow - 1),
      colCount: opLastCol,
      hasDuplicateChannelCol: hasDupChannel,
      droppableColumnsPresent: opDroppablePresent,
      isAlreadyLean: opDroppablePresent.length === 0
    },
    internalOutbound: {
      exists: Boolean(intSheet),
      sheetName: PRF_OUTBOUND_FEED_SHEET,
      rowCount: intRowCount,
      colCount: intColCount,
      freezeState: freezeState.internal
    },
    externalOutbound: extInfo
  };
}

/**
 * Phase 2A Step P2A-01: Trim empty grid rows on `For_Process` without ever touching Row 1 `=QUERY(...)` or data.
 */
function trimForProcessBlankRows_(billingSs, auditMeta) {
  var sheet = findSheetCaseInsensitive_(billingSs, 'For_Process');
  if (!sheet) throw new Error('Tab "For_Process" not found.');

  var maxRows = sheet.getMaxRows();
  var maxCols = sheet.getMaxColumns();
  var populatedLastRow = findForProcessTruePopulatedRow_(sheet);
  var targetRows = Math.max(populatedLastRow + 500, 1000);

  if (maxRows <= targetRows) {
    return {
      previousMaxRows: maxRows,
      newMaxRows: maxRows,
      rowsDeleted: 0,
      cellsFreed: 0
    };
  }

  var rowsToDelete = maxRows - targetRows;
  sheet.deleteRows(targetRows + 1, rowsToDelete);
  SpreadsheetApp.flush();

  var newMaxRows = sheet.getMaxRows();
  var cellsFreed = rowsToDelete * maxCols;

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: 'For_Process',
      actionType: 'BATCH_UPDATE',
      recordKey: 'P2A-01-TRIM',
      targetRowIndex: targetRows + 1,
      summary: 'Trimmed ' + rowsToDelete + ' blank rows from For_Process (' + maxRows + ' -> ' + newMaxRows + ', ~' + cellsFreed + ' cells freed).',
      beforeObj: { maxRows: maxRows, maxCols: maxCols },
      afterObj: { maxRows: newMaxRows, rowsDeleted: rowsToDelete, cellsFreed: cellsFreed }
    })
  ]);

  return {
    previousMaxRows: maxRows,
    newMaxRows: newMaxRows,
    rowsDeleted: rowsToDelete,
    cellsFreed: cellsFreed
  };
}

/**
 * Phase 2A Step P2A-02: Make `SOA` self-contained by ensuring `Payee`, `Site`, and `Is One-Off`
 * headers exist and backfilling ONLY blank `Payee` and `Site` cells from `LUT_Accnts`, `Online_Payment`,
 * `IR_SiteSub`, and `For_Process`.
 */
function backfillSoaPayeeSite_(billingSs, auditMeta) {
  var soaSheet = findSheetCaseInsensitive_(billingSs, 'SOA');
  if (!soaSheet) throw new Error('Tab "SOA" not found.');

  var addedHeaders = [];
  var lastCol = soaSheet.getLastColumn();
  var existingHeaders = lastCol > 0 ? soaSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : [];
  var headerSet = {};
  for (var h = 0; h < existingHeaders.length; h++) {
    headerSet[normalizePhase2Header_(existingHeaders[h])] = h;
  }

  var needed = ['Payee', 'Site', 'Is One-Off'];
  for (var n = 0; n < needed.length; n++) {
    var normN = normalizePhase2Header_(needed[n]);
    if (headerSet[normN] === undefined) {
      addedHeaders.push(needed[n]);
    }
  }
  if (addedHeaders.length > 0) {
    syncMissingHeaders_(soaSheet, 1, addedHeaders);
    lastCol = soaSheet.getLastColumn();
    existingHeaders = soaSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
    headerSet = {};
    for (var h2 = 0; h2 < existingHeaders.length; h2++) {
      headerSet[normalizePhase2Header_(existingHeaders[h2])] = h2;
    }
  }

  var soaLastRow = soaSheet.getLastRow();
  var totalSoaRows = Math.max(0, soaLastRow - 1);
  if (totalSoaRows === 0) {
    invalidateCachedTabPayload_(billingSs.getId(), 'SOA');
    return {
      addedHeaders: addedHeaders,
      updatedPayeeCount: 0,
      updatedSiteCount: 0,
      totalSoaRows: 0
    };
  }

  var idxSoaId = headerSet['soaid'] !== undefined ? headerSet['soaid'] : (headerSet['requestid'] !== undefined ? headerSet['requestid'] : 0);
  var idxAccNo = headerSet['accountno'] !== undefined ? headerSet['accountno'] : (headerSet['accountnumber'] !== undefined ? headerSet['accountnumber'] : -1);
  var idxPayee = headerSet['payee'] !== undefined ? headerSet['payee'] : (headerSet['biller'] !== undefined ? headerSet['biller'] : -1);
  var idxSite = headerSet['site'] !== undefined ? headerSet['site'] : (headerSet['project'] !== undefined ? headerSet['project'] : -1);

  var normAcc = function (v) {
    return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  };

  // Build lookup maps: by Request/SOA ID (highest accuracy) and by Account No
  var payeeByReqId = {};
  var siteByReqId = {};
  var payeeByAcc = {};
  var siteByAcc = {};

  var ingestTab = function (tabName, idAliases, accAliases, payeeAliases, siteAliases) {
    var sh = findSheetCaseInsensitive_(billingSs, tabName);
    if (!sh) return;
    var lr = sh.getLastRow();
    var lc = sh.getLastColumn();
    if (lr < 2 || lc < 1) return;
    var vals = sh.getRange(1, 1, lr, lc).getDisplayValues();
    var hMap = {};
    for (var c = 0; c < vals[0].length; c++) {
      hMap[normalizePhase2Header_(vals[0][c])] = c;
    }
    var pickCol = function (aliases) {
      for (var k = 0; k < aliases.length; k++) {
        var idx = hMap[normalizePhase2Header_(aliases[k])];
        if (idx !== undefined) return idx;
      }
      return -1;
    };
    var cId = pickCol(idAliases);
    var cAcc = pickCol(accAliases);
    var cPay = pickCol(payeeAliases);
    var cSite = pickCol(siteAliases);
    if (cPay === -1 && cSite === -1) return;

    for (var r = 1; r < vals.length; r++) {
      var idVal = cId >= 0 ? String(vals[r][cId] || '').trim().toLowerCase() : '';
      var accVal = cAcc >= 0 ? normAcc(vals[r][cAcc]) : '';
      var payVal = cPay >= 0 ? String(vals[r][cPay] || '').trim() : '';
      var siteVal = cSite >= 0 ? String(vals[r][cSite] || '').trim() : '';
      if (idVal) {
        if (payVal && !payeeByReqId[idVal]) payeeByReqId[idVal] = payVal;
        if (siteVal && !siteByReqId[idVal]) siteByReqId[idVal] = siteVal;
      }
      if (accVal) {
        if (payVal && !payeeByAcc[accVal]) payeeByAcc[accVal] = payVal;
        if (siteVal && !siteByAcc[accVal]) siteByAcc[accVal] = siteVal;
      }
    }
  };

  // Priority order: Online_Payment (has exact historical Payee per SOA ID), IR_SiteSub, For_Process, RFP_Request (Site/Biller), LUT_Accnts
  ingestTab('Online_Payment', ['SOA ID', 'Request ID'], ['Account No', 'Account_No'], ['Payee', 'Biller'], ['Site']);
  ingestTab('IR_SiteSub', ['Request ID', 'SOA ID'], ['Account No', 'Account_No', 'AccountNo'], ['Payee', 'Biller'], ['Site', 'Project']);
  ingestTab('For_Process', ['Request ID', 'SOA ID'], ['Account No', 'Account_No', 'AccountNo'], ['Payee', 'Biller'], ['Site', 'Project']);
  ingestTab('RFP_Request', ['Request ID', 'SOA ID'], ['Account_No', 'Account No'], ['Biller', 'Payee'], ['Site']);
  ingestTab('LUT_Accnts', [], ['AccountNo', 'Account No', 'AccountNoAlt'], ['Biller', 'Payee'], ['Site', 'Project']);

  var soaValues = soaSheet.getRange(2, 1, totalSoaRows, lastCol).getDisplayValues();
  var payeeColOut = [];
  var siteColOut = [];
  var updatedPayeeCount = 0;
  var updatedSiteCount = 0;

  for (var r2 = 0; r2 < soaValues.length; r2++) {
    var row = soaValues[r2];
    var rId = idxSoaId >= 0 ? String(row[idxSoaId] || '').trim().toLowerCase() : '';
    var rAcc = idxAccNo >= 0 ? normAcc(row[idxAccNo]) : '';

    var curPayee = idxPayee >= 0 ? String(row[idxPayee] || '').trim() : '';
    var nextPayee = curPayee;
    if (!curPayee) {
      var foundPayee = (rId && payeeByReqId[rId]) || (rAcc && payeeByAcc[rAcc]) || '';
      if (foundPayee) {
        nextPayee = foundPayee;
        updatedPayeeCount += 1;
      }
    }
    payeeColOut.push([nextPayee]);

    var curSite = idxSite >= 0 ? String(row[idxSite] || '').trim() : '';
    var nextSite = curSite;
    if (!curSite) {
      var foundSite = (rId && siteByReqId[rId]) || (rAcc && siteByAcc[rAcc]) || '';
      if (foundSite) {
        nextSite = foundSite;
        updatedSiteCount += 1;
      }
    }
    siteColOut.push([nextSite]);
  }

  if (idxPayee >= 0 && updatedPayeeCount > 0) {
    soaSheet.getRange(2, idxPayee + 1, totalSoaRows, 1).setValues(payeeColOut);
  }
  if (idxSite >= 0 && updatedSiteCount > 0) {
    soaSheet.getRange(2, idxSite + 1, totalSoaRows, 1).setValues(siteColOut);
  }

  SpreadsheetApp.flush();
  invalidateCachedTabPayload_(billingSs.getId(), 'SOA');

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: 'SOA',
      actionType: 'BATCH_UPDATE',
      recordKey: 'P2A-02-BACKFILL',
      targetRowIndex: 2,
      summary:
        'Backfilled SOA self-contained columns: added [' +
        (addedHeaders.join(', ') || 'none') +
        '], filled ' + updatedPayeeCount + ' blank Payee(s) and ' + updatedSiteCount + ' blank Site(s).',
      beforeObj: null,
      afterObj: {
        addedHeaders: addedHeaders,
        updatedPayeeCount: updatedPayeeCount,
        updatedSiteCount: updatedSiteCount,
        totalSoaRows: totalSoaRows
      }
    })
  ]);

  return {
    addedHeaders: addedHeaders,
    updatedPayeeCount: updatedPayeeCount,
    updatedSiteCount: updatedSiteCount,
    totalSoaRows: totalSoaRows
  };
}

/**
 * Phase 2A Step P2A-04: Slim `RFP_Request` from 32 -> 18 pure-data columns (zero formulas).
 * Deletes ONLY the 14 audited droppable columns right-to-left and flattens any remaining formulas
 * on kept columns to their plain values.
 */
function slimRfpRequestSchema_(billingSs, body, auditMeta) {
  var phrase = String((body && body.confirmPhrase) || '').trim().toUpperCase();
  if (phrase !== 'SLIM RFP') {
    throw new Error('Slimming RFP_Request requires confirmation phrase "SLIM RFP".');
  }

  var sheet = findSheetCaseInsensitive_(billingSs, 'RFP_Request');
  if (!sheet) throw new Error('Tab "RFP_Request" not found.');

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) throw new Error('RFP_Request has no headers.');

  var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var dropSet = {};
  for (var d = 0; d < PHASE2_RFP_DROPPABLE_HEADERS.length; d++) {
    dropSet[normalizePhase2Header_(PHASE2_RFP_DROPPABLE_HEADERS[d])] = true;
  }

  // First count and flatten any formula cells in kept columns (Row 2..lastRow)
  var formulasCleared = 0;
  if (lastRow > 1) {
    var dataRange = sheet.getRange(2, 1, lastRow - 1, lastCol);
    var formulas = dataRange.getFormulas();
    var values = dataRange.getValues();
    var colsWithKeptFormulas = {};
    for (var r = 0; r < formulas.length; r++) {
      for (var c = 0; c < formulas[r].length; c++) {
        if (formulas[r][c]) {
          formulasCleared += 1;
          var hNorm = normalizePhase2Header_(headers[c]);
          if (!dropSet[hNorm]) {
            colsWithKeptFormulas[c] = true;
          }
        }
      }
    }
    var keptColIndices = Object.keys(colsWithKeptFormulas);
    for (var ki = 0; ki < keptColIndices.length; ki++) {
      var cIdx = Number(keptColIndices[ki]);
      var colVals = [];
      for (var rv = 0; rv < values.length; rv++) {
        colVals.push([values[rv][cIdx]]);
      }
      sheet.getRange(2, cIdx + 1, lastRow - 1, 1).setValues(colVals);
    }
  }

  // Delete droppable columns from RIGHT to LEFT so column indices never shift mid-loop
  var removedColumns = [];
  for (var col = lastCol - 1; col >= 0; col--) {
    var hText = String(headers[col] || '').trim();
    if (dropSet[normalizePhase2Header_(hText)]) {
      sheet.deleteColumn(col + 1);
      removedColumns.push(hText);
    }
  }
  removedColumns.reverse();

  SpreadsheetApp.flush();
  invalidateCachedTabPayload_(billingSs.getId(), 'RFP_Request');

  var newLastCol = sheet.getLastColumn();
  var remainingColumns = newLastCol > 0
    ? sheet.getRange(1, 1, 1, newLastCol).getDisplayValues()[0].map(function (v) { return String(v || '').trim(); })
    : [];

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: 'RFP_Request',
      actionType: 'BATCH_UPDATE',
      recordKey: 'P2A-04-SLIM-RFP',
      targetRowIndex: 1,
      summary:
        'Slimmed RFP_Request: removed ' + removedColumns.length + ' redundant column(s), cleared ' +
        formulasCleared + ' formula cell(s), ' + remainingColumns.length + ' pure-data columns remain.',
      beforeObj: { removedColumns: removedColumns, formulasCleared: formulasCleared },
      afterObj: { remainingColumns: remainingColumns }
    })
  ]);

  return {
    removedColumns: removedColumns,
    remainingColumns: remainingColumns,
    formulasCleared: formulasCleared
  };
}

/**
 * Phase 2A Step P2A-05: Slim `Online_Payment` by merging `Channel / Source Fund` into `Source Fund`
 * and dropping the 6 copied SOA columns (`Type`, `Year`, `Month`, `Payee`, `Developer`, `Link`)
 * plus the duplicate `Channel / Source Fund` column.
 * Safety guard: refuses to run until `SOA` has a `Payee` header (`P2A-02`).
 */
function slimOnlinePaymentSchema_(billingSs, body, auditMeta) {
  var phrase = String((body && body.confirmPhrase) || '').trim().toUpperCase();
  if (phrase !== 'SLIM ONLINE') {
    throw new Error('Slimming Online_Payment requires confirmation phrase "SLIM ONLINE".');
  }

  // Safety guard: verify SOA has Payee column first
  var soaSheet = findSheetCaseInsensitive_(billingSs, 'SOA');
  if (!soaSheet || soaSheet.getLastColumn() < 1) {
    throw new Error('Cannot slim Online_Payment: SOA tab is missing.');
  }
  var soaHeaders = soaSheet.getRange(1, 1, 1, soaSheet.getLastColumn()).getDisplayValues()[0];
  var soaHasPayee = false;
  for (var sh = 0; sh < soaHeaders.length; sh++) {
    var sn = normalizePhase2Header_(soaHeaders[sh]);
    if (sn === 'payee' || sn === 'biller') {
      soaHasPayee = true;
      break;
    }
  }
  if (!soaHasPayee) {
    throw new Error('Run P2A-02 (Backfill SOA Payee & Site) first before slimming Online_Payment so no Payee data is lost.');
  }

  var opSheet = findSheetCaseInsensitive_(billingSs, 'Online_Payment');
  if (!opSheet) throw new Error('Tab "Online_Payment" not found.');

  // Ensure canonical `Source Fund` header exists before merging `Channel / Source Fund`
  syncMissingHeaders_(opSheet, 1, ['Source Fund']);

  var lastRow = opSheet.getLastRow();
  var lastCol = opSheet.getLastColumn();
  var headers = opSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var idxSourceFund = -1;
  var idxChannelFund = -1;
  for (var c = 0; c < headers.length; c++) {
    var n = normalizePhase2Header_(headers[c]);
    if (n === 'sourcefund') idxSourceFund = c;
    if (n === 'channelsourcefund') idxChannelFund = c;
  }

  var mergedChannelValues = 0;
  if (lastRow > 1 && idxSourceFund >= 0 && idxChannelFund >= 0) {
    var sfVals = opSheet.getRange(2, idxSourceFund + 1, lastRow - 1, 1).getDisplayValues();
    var chVals = opSheet.getRange(2, idxChannelFund + 1, lastRow - 1, 1).getDisplayValues();
    var mergedOut = [];
    for (var r = 0; r < sfVals.length; r++) {
      var curSf = String(sfVals[r][0] || '').trim();
      var curCh = String(chVals[r][0] || '').trim();
      if (!curSf && curCh) {
        mergedOut.push([curCh]);
        mergedChannelValues += 1;
      } else {
        mergedOut.push([curSf]);
      }
    }
    if (mergedChannelValues > 0) {
      opSheet.getRange(2, idxSourceFund + 1, lastRow - 1, 1).setValues(mergedOut);
    }
  }

  var dropSet = {};
  for (var d = 0; d < PHASE2_ONLINE_PAYMENT_DROPPABLE_HEADERS.length; d++) {
    dropSet[normalizePhase2Header_(PHASE2_ONLINE_PAYMENT_DROPPABLE_HEADERS[d])] = true;
  }

  // Delete droppable columns from RIGHT to LEFT
  var removedColumns = [];
  for (var col = lastCol - 1; col >= 0; col--) {
    var hText = String(headers[col] || '').trim();
    if (dropSet[normalizePhase2Header_(hText)]) {
      opSheet.deleteColumn(col + 1);
      removedColumns.push(hText);
    }
  }
  removedColumns.reverse();

  SpreadsheetApp.flush();
  invalidateCachedTabPayload_(billingSs.getId(), 'Online_Payment');

  var newLastCol = opSheet.getLastColumn();
  var remainingColumns = newLastCol > 0
    ? opSheet.getRange(1, 1, 1, newLastCol).getDisplayValues()[0].map(function (v) { return String(v || '').trim(); })
    : [];

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'billing_db',
      sheetName: 'Online_Payment',
      actionType: 'BATCH_UPDATE',
      recordKey: 'P2A-05-SLIM-ONLINE',
      targetRowIndex: 1,
      summary:
        'Slimmed Online_Payment: merged ' + mergedChannelValues + ' Channel/Source Fund value(s) into Source Fund, removed ' +
        removedColumns.length + ' redundant column(s), ' + remainingColumns.length + ' columns remain.',
      beforeObj: { mergedChannelValues: mergedChannelValues, removedColumns: removedColumns },
      afterObj: { remainingColumns: remainingColumns }
    })
  ]);

  return {
    mergedChannelValues: mergedChannelValues,
    removedColumns: removedColumns,
    remainingColumns: remainingColumns
  };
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

/* ========== HISTORICAL ARCHIVE ENGINE (v2.11.0 · 1JFxI__...4mc) ========== */

function handleArchiveAction_(archiveSs, action, body) {
  var auditMeta = body.auditMeta || {};
  switch (action) {
    case 'archiveReadManifest':
      return jsonResponse_({ ok: true, data: readArchiveManifest_(archiveSs) });

    case 'archiveReadYear': {
      var years = Array.isArray(body.years)
        ? body.years.map(function (y) { return String(y || '').trim(); }).filter(Boolean)
        : (body.year ? [String(body.year).trim()] : []);
      if (years.length === 0) {
        throw new Error('Specify at least one archive year (e.g. "2024") to load.');
      }
      var bypassCache = Boolean(body.bypassCache);
      return jsonResponse_({ ok: true, data: readArchiveYearsPayload_(archiveSs, years, bypassCache) });
    }

    case 'archiveInspectSources': {
      var legacySs = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({ ok: true, data: inspectArchiveSources_(legacySs, billingSs, archiveSs) });
    }

    case 'archivePreviewYear': {
      var targetYear = String(body.year || '').trim();
      if (!/^\d{4}$/.test(targetYear)) {
        throw new Error('Provide a valid 4-digit year to preview.');
      }
      var legacySsP = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSsP = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({
        ok: true,
        data: previewArchiveYear_(legacySsP, billingSsP, archiveSs, targetYear, {
          feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT')
        })
      });
    }

    case 'archiveCommitYear': {
      requireArchiveAdminRole_(auditMeta);
      var commitYear = String(body.year || '').trim();
      if (!/^\d{4}$/.test(commitYear)) {
        throw new Error('Provide a valid 4-digit year to commit.');
      }
      var legacySsC = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSsC = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({
        ok: true,
        data: commitArchiveYear_(legacySsC, billingSsC, archiveSs, commitYear, {
          feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT'),
          allowOverwriteUnlocked: body.allowOverwriteUnlocked !== false
        }, auditMeta)
      });
    }

    case 'archiveCheckChanges': {
      var checkYear = String(body.year || '2026').trim();
      if (!/^\d{4}$/.test(checkYear)) {
        throw new Error('Provide a valid 4-digit year to check for changes.');
      }
      var legacySsD = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSsD = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({
        ok: true,
        data: checkArchiveChanges_(legacySsD, billingSsD, archiveSs, checkYear, {
          feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT'),
          skipDatabaseGapScan: checkYear === '2026' && body.includeDatabaseGaps !== true
        })
      });
    }

    case 'archiveApplyDelta': {
      requireArchiveAdminRole_(auditMeta);
      var deltaYear = String(body.year || '2026').trim();
      if (!/^\d{4}$/.test(deltaYear)) {
        throw new Error('Provide a valid 4-digit year to apply delta updates.');
      }
      var legacySsU = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSsU = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({
        ok: true,
        data: applyArchiveDelta_(legacySsU, billingSsU, archiveSs, deltaYear, {
          feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT'),
          skipDatabaseGapScan: deltaYear === '2026' && body.includeDatabaseGaps !== true
        }, auditMeta)
      });
    }

    case 'archiveSyncCloseoutDelta': {
      requireArchiveAdminRole_(auditMeta);
      return jsonResponse_({
        ok: true,
        data: syncCloseoutDeltaToArchive2026_(archiveSs, body, auditMeta)
      });
    }

    case 'archiveAuditCloseout2026': {
      var legacySsA = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSsA = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({
        ok: true,
        data: auditArchiveCloseout2026_(legacySsA, billingSsA, archiveSs, {
          feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT')
        })
      });
    }

    case 'archiveCloseout2026': {
      requireArchiveAdminRole_(auditMeta);
      var phrase = String(body.confirmPhrase || '').trim().toUpperCase();
      if (phrase !== 'CLOSEOUT 2026 ARCHIVE') {
        throw new Error('2026 Closeout Sweep requires confirmation phrase "CLOSEOUT 2026 ARCHIVE".');
      }
      var legacySsF = openSpreadsheetFast_(LEGACY_MIGRATION_SPREADSHEET_ID);
      var billingSsF = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
      return jsonResponse_({
        ok: true,
        data: executeArchiveCloseout2026_(legacySsF, billingSsF, archiveSs, {
          feeAllocationMode: String(body.feeAllocationMode || 'EQUAL_SPLIT')
        }, auditMeta)
      });
    }

    case 'archiveSetYearLock': {
      requireArchiveAdminRole_(auditMeta);
      var lockYear = String(body.year || '').trim();
      if (!/^\d{4}$/.test(lockYear)) {
        throw new Error('Provide a valid 4-digit year to lock or unlock.');
      }
      var locked = Boolean(body.locked);
      return jsonResponse_({
        ok: true,
        data: setArchiveYearLock_(archiveSs, lockYear, locked, auditMeta)
      });
    }

    default:
      throw new Error('Unsupported historical archive action: ' + action);
  }
}

function requireArchiveAdminRole_(auditMeta) {
  var role = String((auditMeta && auditMeta.actorRole) || '').trim().toLowerCase();
  if (role !== 'administrator') {
    throw new Error('Historical archive write operations are restricted to Administrator users.');
  }
}

function archiveTabNameForYear_(year) {
  return ARCHIVE_TAB_PREFIX + String(year || '').trim();
}

function sanitizeArchiveCell_(val) {
  var s = val === null || val === undefined ? '' : String(val).trim();
  if (!s) return '';
  var first = s.charAt(0);
  if (first === '=' || first === '+' || first === '@') {
    return "'" + s;
  }
  if (first === '-' && !/^-\d+(\.\d+)?$/.test(s)) {
    return "'" + s;
  }
  return s;
}

function computeArchiveRowHash_(rowArr) {
  // Deterministic content fingerprint across key billing, RFP, CV, OR, and status columns (0..35)
  var parts = [
    String(rowArr[1] || ''),  // Migration Status
    String(rowArr[6] || ''),  // Account No
    String(rowArr[7] || ''),  // Year
    String(rowArr[8] || ''),  // Month
    String(rowArr[9] || ''),  // Transaction Type
    String(rowArr[10] || ''), // Biller
    String(rowArr[11] || ''), // Site
    String(rowArr[12] || ''), // Developer
    String(rowArr[16] || ''), // Due Date
    String(rowArr[17] || ''), // Consumption
    String(rowArr[18] || ''), // Amount
    String(rowArr[20] || ''), // Pay Type
    String(rowArr[21] || ''), // RFP No
    String(rowArr[22] || ''), // RFP Date
    String(rowArr[23] || ''), // RFP Amount
    String(rowArr[24] || ''), // RFP Status
    String(rowArr[25] || ''), // RFP Cancel
    String(rowArr[27] || ''), // CV Number
    String(rowArr[28] || ''), // CV Date
    String(rowArr[29] || ''), // Date Received
    String(rowArr[30] || ''), // Payment Date
    String(rowArr[31] || ''), // OR Summary
    String(rowArr[34] || '')  // AccntID
  ];
  var raw = parts.join('|');
  // Pure-JS dual 32-bit FNV-1a hash (100x faster than Utilities.computeDigest Java RPC calls in V8)
  var h1 = 0x811c9dc5;
  var h2 = 0x01000193;
  for (var i = 0; i < raw.length; i++) {
    var c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0')) + ((h2 >>> 0).toString(16).padStart(8, '0'));
}

/**
 * Fast ~2s targeted upsert from Old DB Closeout Tracker into Archive_2026 (Code.gs v2.12.1).
 * Updates ONLY the specific changed promoted 2026 rows matched by Legacy Row # (Col A) or Account+Month+Year.
 */
function syncCloseoutDeltaToArchive2026_(archiveSs, body, auditMeta) {
  var items = Array.isArray(body && body.items) ? body.items : [];
  if (items.length === 0) {
    return { updatedCount: 0, skippedCount: 0, tabName: 'Archive_2026', syncedAt: new Date().toISOString() };
  }
  var sheet = findSheetCaseInsensitive_(archiveSs, 'Archive_2026');
  if (!sheet || sheet.getLastRow() < 2) {
    throw new Error('Archive_2026 tab not found or empty. Commit Archive_2026 once in Historical Archive Migration first.');
  }
  var lastRow = sheet.getLastRow();
  var numCols = ARCHIVE_EXTENDED_HEADERS.length;
  if (sheet.getMaxColumns() < numCols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), numCols - sheet.getMaxColumns());
  }
  var vals = sheet.getRange(2, 1, lastRow - 1, Math.min(sheet.getLastColumn(), numCols)).getDisplayValues();

  // Build O(1) lookup by Legacy Row # (Col 0) and by Account|Year|Month
  var rowIdxByLegacyRow = {};
  var rowIdxByKey = {};
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var legRow = String(r[0] || '').trim();
    if (legRow && !rowIdxByLegacyRow[legRow]) rowIdxByLegacyRow[legRow] = i;
    var k = normalizeMigKey_(r[6]) + '|' + String(r[7] || '').trim() + '|' + String(r[8] || '').trim().toLowerCase();
    if (k && !rowIdxByKey[k]) rowIdxByKey[k] = i;
  }

  var nowIso = new Date().toISOString();
  var updatedCount = 0;
  var skippedCount = 0;

  for (var j = 0; j < items.length; j++) {
    var it = items[j] || {};
    var leg = String(it.legacyRow || '').trim();
    var altKey = normalizeMigKey_(it.accountNo) + '|' + String(it.year || '2026').trim() + '|' + String(it.month || '').trim().toLowerCase();
    var arrIdx = leg && rowIdxByLegacyRow[leg] !== undefined ? rowIdxByLegacyRow[leg] : rowIdxByKey[altKey];
    if (arrIdx === undefined) {
      skippedCount += 1;
      continue;
    }
    var cur = vals[arrIdx].slice(0, numCols);
    while (cur.length < numCols) cur.push('');

    if (it.migrationStatus !== undefined && it.migrationStatus !== '') cur[1] = sanitizeArchiveCell_(it.migrationStatus);
    if (it.payType !== undefined && it.payType !== '') cur[20] = sanitizeArchiveCell_(it.payType);
    if (it.rfpNo !== undefined && it.rfpNo !== '') cur[21] = sanitizeArchiveCell_(it.rfpNo);
    if (it.rfpDate !== undefined && it.rfpDate !== '') cur[22] = sanitizeArchiveCell_(it.rfpDate);
    if (it.rfpAmount !== undefined && it.rfpAmount !== '') cur[23] = sanitizeArchiveCell_(it.rfpAmount);
    if (it.rfpStatus !== undefined && it.rfpStatus !== '') cur[24] = sanitizeArchiveCell_(it.rfpStatus);
    if (it.rfpCancel !== undefined && it.rfpCancel !== '') cur[25] = sanitizeArchiveCell_(it.rfpCancel);
    if (it.cvNumber !== undefined && it.cvNumber !== '') cur[27] = sanitizeArchiveCell_(it.cvNumber);
    if (it.cvDate !== undefined && it.cvDate !== '') cur[28] = sanitizeArchiveCell_(it.cvDate);
    if (it.paymentDate !== undefined && it.paymentDate !== '') cur[30] = sanitizeArchiveCell_(it.paymentDate);
    if (it.orSummary !== undefined && it.orSummary !== '') cur[31] = sanitizeArchiveCell_(it.orSummary);
    cur[37] = computeArchiveRowHash_(cur);
    cur[38] = nowIso;

    sheet.getRange(arrIdx + 2, 1, 1, numCols).setValues([cur]);
    updatedCount += 1;
  }

  SpreadsheetApp.flush();
  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta || {},
      dbScope: 'archive_db',
      sheetName: 'Archive_2026',
      actionType: 'BATCH_UPDATE',
      recordKey: 'ARCHIVE_2026_CLOSEOUT_SYNC',
      targetRowIndex: 2,
      summary: 'Fast Closeout Delta Sync to Archive_2026: ' + updatedCount + ' row(s) updated, ' + skippedCount + ' unmatched.',
      beforeObj: null,
      afterObj: { updatedCount: updatedCount, skippedCount: skippedCount }
    })
  ]);

  return {
    updatedCount: updatedCount,
    skippedCount: skippedCount,
    tabName: 'Archive_2026',
    syncedAt: nowIso
  };
}

function ensureArchiveManifestSheet_(archiveSs) {
  var sheet = findSheetCaseInsensitive_(archiveSs, ARCHIVE_MANIFEST_SHEET);
  if (!sheet) {
    sheet = archiveSs.insertSheet(ARCHIVE_MANIFEST_SHEET);
  }
  syncMissingHeaders_(sheet, 1, ARCHIVE_MANIFEST_HEADERS);
  return sheet;
}

function readArchiveManifest_(archiveSs) {
  var sheet = findSheetCaseInsensitive_(archiveSs, ARCHIVE_MANIFEST_SHEET);
  var manifestByYear = {};
  if (sheet && sheet.getLastRow() > 1) {
    var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, ARCHIVE_MANIFEST_HEADERS.length).getDisplayValues();
    for (var i = 0; i < vals.length; i++) {
      var row = vals[i];
      var yr = String(row[0] || '').trim();
      if (!/^\d{4}$/.test(yr)) continue;
      manifestByYear[yr] = {
        year: yr,
        tabName: String(row[1] || archiveTabNameForYear_(yr)).trim(),
        rowCount: Number(String(row[2] || '0').replace(/,/g, '')) || 0,
        totalAmount: parseLegacyMoney_(row[3]),
        totalRfpAmount: parseLegacyMoney_(row[4]),
        sourceSummary: String(row[5] || '').trim(),
        status: String(row[6] || 'Active_Moving').trim(),
        lastSyncedAt: String(row[7] || '').trim(),
        lastSyncedBy: String(row[8] || '').trim(),
        closeoutAt: String(row[9] || '').trim(),
        closeoutBy: String(row[10] || '').trim(),
        tabExists: false
      };
    }
  }

  // Reconcile against actual Archive_YYYY tabs present in the workbook
  var allSheets = archiveSs.getSheets();
  for (var s = 0; s < allSheets.length; s++) {
    var sName = allSheets[s].getName();
    var m = /^Archive_(\d{4})$/i.exec(sName);
    if (!m) continue;
    var yKey = m[1];
    var actualRows = Math.max(0, allSheets[s].getLastRow() - 1);
    if (!manifestByYear[yKey]) {
      manifestByYear[yKey] = {
        year: yKey,
        tabName: sName,
        rowCount: actualRows,
        totalAmount: 0,
        totalRfpAmount: 0,
        sourceSummary: 'Detected existing tab',
        status: yKey === '2026' ? 'Active_Moving' : 'Unlocked',
        lastSyncedAt: '',
        lastSyncedBy: '',
        closeoutAt: '',
        closeoutBy: '',
        tabExists: true
      };
    } else {
      manifestByYear[yKey].tabExists = true;
      manifestByYear[yKey].tabName = sName;
      if (actualRows > 0 && manifestByYear[yKey].rowCount === 0) {
        manifestByYear[yKey].rowCount = actualRows;
      }
    }
  }

  var entries = Object.keys(manifestByYear)
    .sort()
    .map(function (k) { return manifestByYear[k]; });

  return {
    spreadsheetId: archiveSs.getId(),
    spreadsheetTitle: archiveSs.getName(),
    entries: entries,
    checkedAt: new Date().toISOString()
  };
}

function upsertArchiveManifestEntry_(archiveSs, entry) {
  var sheet = ensureArchiveManifestSheet_(archiveSs);
  var lastRow = sheet.getLastRow();
  var targetRow = -1;
  if (lastRow > 1) {
    var yrs = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
    for (var i = 0; i < yrs.length; i++) {
      if (String(yrs[i][0] || '').trim() === String(entry.year)) {
        targetRow = i + 2;
        break;
      }
    }
  }
  var rowVals = [
    String(entry.year || ''),
    String(entry.tabName || archiveTabNameForYear_(entry.year)),
    Number(entry.rowCount || 0),
    Number(Number(entry.totalAmount || 0).toFixed(2)),
    Number(Number(entry.totalRfpAmount || 0).toFixed(2)),
    sanitizeArchiveCell_(entry.sourceSummary || ''),
    sanitizeArchiveCell_(entry.status || 'Active_Moving'),
    String(entry.lastSyncedAt || new Date().toISOString()),
    sanitizeArchiveCell_(entry.lastSyncedBy || ''),
    String(entry.closeoutAt || ''),
    sanitizeArchiveCell_(entry.closeoutBy || '')
  ];
  if (targetRow > 0) {
    sheet.getRange(targetRow, 1, 1, ARCHIVE_MANIFEST_HEADERS.length).setValues([rowVals]);
  } else {
    var nextRow = Math.max(lastRow + 1, 2);
    sheet.getRange(nextRow, 1, 1, ARCHIVE_MANIFEST_HEADERS.length).setValues([rowVals]);
  }
  return entry;
}

function readArchiveYearsPayload_(archiveSs, years, bypassCache) {
  var results = {};
  var manifest = readArchiveManifest_(archiveSs);
  for (var i = 0; i < years.length; i++) {
    var yr = String(years[i] || '').trim();
    if (!/^\d{4}$/.test(yr)) continue;
    var tabName = archiveTabNameForYear_(yr);
    var sheet = findSheetCaseInsensitive_(archiveSs, tabName);
    if (!sheet || sheet.getLastRow() < 2) {
      results[yr] = {
        year: yr,
        tabName: tabName,
        missing: !sheet,
        headers: ARCHIVE_EXTENDED_HEADERS.slice(),
        rows: []
      };
      continue;
    }
    var normTab = tabName.toLowerCase();
    var cached = !bypassCache ? getCachedTabPayload_(archiveSs.getId(), normTab) : null;
    if (cached) {
      results[yr] = {
        year: yr,
        tabName: cached.sheetName || tabName,
        missing: false,
        headers: cached.headers || ARCHIVE_EXTENDED_HEADERS.slice(),
        rows: cached.rows || []
      };
      continue;
    }
    var lastRow = sheet.getLastRow();
    var lastCol = Math.min(sheet.getLastColumn(), ARCHIVE_EXTENDED_HEADERS.length + 4);
    var grid = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    var headers = grid[0] || ARCHIVE_EXTENDED_HEADERS.slice();
    var rows = [];
    for (var r = 1; r < grid.length; r++) {
      var vals = grid[r];
      var nonEmpty = false;
      for (var c = 0; c < vals.length; c++) {
        if (String(vals[c] || '').trim() !== '') {
          nonEmpty = true;
          break;
        }
      }
      if (!nonEmpty) continue;
      rows.push({ rowIndex: r + 1, values: vals });
    }
    var payload = { sheetName: sheet.getName(), headers: headers, rows: rows };
    putCachedTabPayload_(archiveSs.getId(), normTab, payload);
    results[yr] = {
      year: yr,
      tabName: sheet.getName(),
      missing: false,
      headers: headers,
      rows: rows
    };
  }
  return {
    spreadsheetId: archiveSs.getId(),
    manifest: manifest,
    years: results
  };
}

/**
 * Builds an account equivalence lookup (normalized AccountNo / AccountNoAlt -> AccntID + master metadata)
 * from Utility Bill V2027!LUT_Accnts so every archived row carries permanent AccntID continuity.
 */
function buildBillingAccntIdLookup_(billingSs) {
  var map = {};
  var accRes = readOptionalOperationalSheet_(billingSs, 'LUT_Accnts');
  if (!accRes || !accRes.rows || accRes.rows.length === 0) return map;
  var hMap = {};
  for (var c = 0; c < accRes.headers.length; c++) {
    var k = String(accRes.headers[c] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (k && hMap[k] === undefined) hMap[k] = c;
  }
  var idxId = hMap.accntid !== undefined ? hMap.accntid : 1;
  var idxAcc = hMap.accountno !== undefined ? hMap.accountno : 10;
  var idxAlt = hMap.accountnoalt !== undefined ? hMap.accountnoalt : 11;
  var idxSite = hMap.site !== undefined ? hMap.site : 5;
  var idxBiller = hMap.biller !== undefined ? hMap.biller : 7;
  var idxSme = hMap.smetype !== undefined ? hMap.smetype : 6;
  var idxType = hMap.type !== undefined ? hMap.type : 2;
  for (var r = 0; r < accRes.rows.length; r++) {
    var vals = accRes.rows[r].values || [];
    var aid = String(vals[idxId] || '').trim();
    var acc = String(vals[idxAcc] || '').trim();
    var alt = String(vals[idxAlt] || '').trim();
    if (!aid) continue;
    var info = {
      accntId: aid,
      currentAccountNo: acc,
      site: String(vals[idxSite] || '').trim(),
      biller: String(vals[idxBiller] || '').trim(),
      smeType: String(vals[idxSme] || '').trim(),
      utilityType: String(vals[idxType] || '').trim()
    };
    var k1 = normalizeMigKey_(acc);
    if (k1) map[k1] = info;
    var k2 = normalizeMigKey_(alt);
    if (k2) map[k2] = info;
  }
  return map;
}

/**
 * Parses a month + 4-digit year pair from banner text, header text, or Helper sample cell.
 */
function parseMonthYearFromText_(text) {
  var s = String(text || '').trim();
  if (!s) return null;
  // Pattern 1: Helper token e.g. January_2024_12345 or Jan_2025_...
  var mHelper = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[_\-\s]+(20[12]\d)\b/i.exec(s);
  if (mHelper) {
    var mn = normalizeLegacyMonth_(mHelper[1]);
    if (mn) return { month: mn, year: mHelper[2] };
  }
  // Pattern 2: Year first e.g. 2024-01 or 2024 January or 2024_Jan
  var mYFirst = /\b(20[12]\d)[_\-\s]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.exec(s);
  if (mYFirst) {
    var mn2 = normalizeLegacyMonth_(mYFirst[2]);
    if (mn2) return { month: mn2, year: mYFirst[1] };
  }
  // Pattern 3: Short MMM-YY e.g. Jan-24 or Jul 25
  var mShort = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[_\-\s']+(2[0-9])\b/i.exec(s);
  if (mShort) {
    var mn3 = normalizeLegacyMonth_(mShort[1]);
    if (mn3) return { month: mn3, year: '20' + mShort[2] };
  }
  return null;
}

function classifyDatabaseBlockSubCol_(headerText) {
  var h = String(headerText || '').trim().toLowerCase();
  if (!h) return '';
  if (h.indexOf('helper') !== -1) return 'helper';
  if (h.indexOf('rfp amount') !== -1 || h.indexOf('amount requested') !== -1 || h.indexOf('amount billed') !== -1 || h === 'amount' || h === 'total amount' || h === 'total due') return 'amount';
  if (h.indexOf('rfp no') !== -1 || h.indexOf('rfp #') !== -1 || h === 'rfp') return 'rfpNo';
  if (h.indexOf('rfp date') !== -1 || h.indexOf('date requested') !== -1) return 'rfpDate';
  if (h.indexOf('rfp status') !== -1 || h === 'status') return 'rfpStatus';
  if (h.indexOf('cancel') !== -1) return 'rfpCancel';
  if (h.indexOf('pay type') !== -1 || h.indexOf('payment type') !== -1 || h.indexOf('mode') !== -1) return 'payType';
  if (h.indexOf('cv no') !== -1 || h.indexOf('cv number') !== -1 || h.indexOf('cv #') !== -1 || h === 'cv') return 'cvNo';
  if (h.indexOf('cv date') !== -1) return 'cvDate';
  if (h.indexOf('date received') !== -1 || h.indexOf('received') !== -1) return 'dateReceived';
  if (h.indexOf('payment date') !== -1 || h.indexOf('date paid') !== -1 || h.indexOf('paid date') !== -1) return 'paymentDate';
  if (h.indexOf('or no') !== -1 || h.indexOf('or #') !== -1 || h.indexOf('receipt') !== -1 || h === 'or') return 'orNo';
  if (h.indexOf('consumption') !== -1 || h.indexOf('kwh') !== -1 || h.indexOf('usage') !== -1 || h.indexOf('cu.m') !== -1) return 'consumption';
  if (h.indexOf('due date') !== -1 || h === 'due') return 'dueDate';
  if (h.indexOf('date from') !== -1 || h.indexOf('period from') !== -1 || h === 'from') return 'dateFrom';
  if (h.indexOf('date to') !== -1 || h.indexOf('period to') !== -1 || h === 'to') return 'dateTo';
  if (h.indexOf('date submitted') !== -1 || h.indexOf('submitted') !== -1) return 'dateSubmitted';
  if (h.indexOf('link') !== -1 || h.indexOf('bill scan') !== -1) return 'link';
  return '';
}

/**
 * Fast header-only discovery of all repeating multi-year monthly blocks across POWER WATER BILLS!Database.
 * Reads only the top 10 rows across all columns (completes in <2s even on 700+ column sheets).
 */
function discoverDatabaseYearBlocks_(dbSheet) {
  if (!dbSheet || dbSheet.getLastRow() < 2 || dbSheet.getLastColumn() < 2) {
    return {
      found: false,
      headerRowNumber: 1,
      totalRows: 0,
      totalColumns: 0,
      accountCols: {},
      blocks: [],
      years: {}
    };
  }
  var lastRow = dbSheet.getLastRow();
  var lastCol = dbSheet.getLastColumn();
  var probeRows = Math.min(lastRow, 12);
  var probe = dbSheet.getRange(1, 1, probeRows, lastCol).getDisplayValues();

  // Detect main header row from A:P
  var headerRow0 = 0;
  for (var r = 0; r < Math.min(probe.length, 6); r++) {
    var leftJoin = (probe[r] || []).slice(0, 16).join(' ').toLowerCase();
    if (leftJoin.indexOf('service id') !== -1 || leftJoin.indexOf('account') !== -1 || leftJoin.indexOf('provider') !== -1) {
      headerRow0 = r;
      break;
    }
  }
  var headers = probe[headerRow0] || [];
  var bannerRow = headerRow0 > 0 ? (probe[headerRow0 - 1] || []) : [];

  // Map A:P account metadata columns
  var metaHeaders = headers.slice(0, Math.min(lastCol, 16));
  var metaHidden = readHiddenColumnFlagsBounded_(dbSheet, metaHeaders.length, false);
  var metaMap = buildLegacyHeaderMap_(metaHeaders, metaHidden, true);
  var accountCols = {
    accountNo: pickLegacyColIdx_(metaMap, ['Service ID No.', 'Service ID No', 'AccountNo', 'Account No', 'Account_No', 'Account Number']),
    accountNoAlt: pickLegacyColIdx_(metaMap, ['CAN', 'AccountNoAlt', 'Alt Account No', 'Contract Account No']),
    developer: pickLegacyColIdx_(metaMap, ['Company Name', 'Developer', 'Company']),
    utilityType: pickLegacyColIdx_(metaMap, ['Type', 'Utility Type', 'Utility']),
    site: pickLegacyColIdx_(metaMap, ['Project', 'Site', 'SiteCode', 'Site Code']),
    serviceRate: pickLegacyColIdx_(metaMap, ['Service Rate', 'Modifier', 'Rate']),
    smeType: pickLegacyColIdx_(metaMap, ['SME Type', 'Group', 'Category']),
    biller: pickLegacyColIdx_(metaMap, ['Provider', 'Biller', 'Payee']),
    status: pickLegacyColIdx_(metaMap, ['Status', 'Account Status'])
  };
  if (accountCols.accountNo < 0) accountCols.accountNo = 0;

  // Carry forward merged banner text across columns
  var carriedBanner = [];
  var lastBanner = '';
  for (var bc = 0; bc < lastCol; bc++) {
    var bTxt = String(bannerRow[bc] || '').trim();
    if (bTxt) lastBanner = bTxt;
    carriedBanner.push(lastBanner);
  }

  // Scan wide columns (starting after A:O -> index 15 / Col P) to discover monthly blocks
  var blocks = [];
  var currentBlock = null;
  var startWideIdx = Math.min(15, lastCol);

  function flushBlock_() {
    if (!currentBlock) return;
    if (currentBlock.year && currentBlock.month && Object.keys(currentBlock.cols).length > 0) {
      blocks.push(currentBlock);
    }
    currentBlock = null;
  }

  for (var colIdx = startWideIdx; colIdx < lastCol; colIdx++) {
    var hText = String(headers[colIdx] || '').trim();
    var hLow = hText.toLowerCase();
    var bText = carriedBanner[colIdx] || '';

    // Check sample cells in this column for Helper patterns like January_2025_123456
    var samplePeriod = null;
    for (var sr = headerRow0 + 1; sr < probe.length; sr++) {
      var sv = String((probe[sr] && probe[sr][colIdx]) || '').trim();
      if (!sv) continue;
      samplePeriod = parseMonthYearFromText_(sv);
      if (samplePeriod) break;
    }

    var headerPeriod = parseMonthYearFromText_(hText);
    var bannerPeriod = parseMonthYearFromText_(bText);
    var isHelperCol = hLow.indexOf('helper') !== -1 || (samplePeriod !== null && /_[0-9]{4}_/.test(String((probe[headerRow0 + 1] && probe[headerRow0 + 1][colIdx]) || '')));
    var detectedPeriod = samplePeriod || headerPeriod || bannerPeriod;

    if (isHelperCol && detectedPeriod) {
      flushBlock_();
      currentBlock = {
        year: detectedPeriod.year,
        month: detectedPeriod.month,
        startColIdx: colIdx,
        endColIdx: colIdx,
        cols: { helper: colIdx },
        subHeaders: [hText || 'Helper']
      };
      continue;
    }

    // Direct single-column month header (e.g. "January 2024" without a Helper column)
    if (headerPeriod && !currentBlock) {
      currentBlock = {
        year: headerPeriod.year,
        month: headerPeriod.month,
        startColIdx: colIdx,
        endColIdx: colIdx,
        cols: { amount: colIdx },
        subHeaders: [hText]
      };
      continue;
    }

    // Banner changed to a new month/year without a Helper column
    if (bannerPeriod && (!currentBlock || currentBlock.year !== bannerPeriod.year || currentBlock.month !== bannerPeriod.month)) {
      flushBlock_();
      var firstRole = classifyDatabaseBlockSubCol_(hText) || (headerPeriod ? 'amount' : '');
      currentBlock = {
        year: bannerPeriod.year,
        month: bannerPeriod.month,
        startColIdx: colIdx,
        endColIdx: colIdx,
        cols: {},
        subHeaders: []
      };
      if (firstRole) {
        currentBlock.cols[firstRole] = colIdx;
        currentBlock.subHeaders.push(hText);
      }
      continue;
    }

    // Header itself declares a new month/year (e.g. consecutive "Jan 2024", "Feb 2024" columns)
    if (headerPeriod && currentBlock && (currentBlock.year !== headerPeriod.year || currentBlock.month !== headerPeriod.month)) {
      flushBlock_();
      currentBlock = {
        year: headerPeriod.year,
        month: headerPeriod.month,
        startColIdx: colIdx,
        endColIdx: colIdx,
        cols: { amount: colIdx },
        subHeaders: [hText]
      };
      continue;
    }

    if (currentBlock) {
      var role = classifyDatabaseBlockSubCol_(hText);
      if (role && currentBlock.cols[role] === undefined) {
        currentBlock.cols[role] = colIdx;
        currentBlock.endColIdx = colIdx;
        currentBlock.subHeaders.push(hText);
      } else if (role === 'amount' && currentBlock.cols.amount !== undefined && currentBlock.cols.rfpAmount === undefined) {
        currentBlock.cols.rfpAmount = colIdx;
        currentBlock.endColIdx = colIdx;
        currentBlock.subHeaders.push(hText);
      }
    }
  }
  flushBlock_();

  var effLastRow = findLegacyRealLastRow_(dbSheet, headerRow0 + 1, lastRow, [accountCols.accountNo, accountCols.biller]);
  var dataRowCount = Math.max(0, effLastRow - (headerRow0 + 1));

  var yearsMap = {};
  for (var bi = 0; bi < blocks.length; bi++) {
    var b = blocks[bi];
    if (!yearsMap[b.year]) {
      yearsMap[b.year] = {
        year: b.year,
        months: [],
        blockCount: 0,
        minColIdx: b.startColIdx,
        maxColIdx: b.endColIdx,
        detectedFields: {}
      };
    }
    var yInfo = yearsMap[b.year];
    if (yInfo.months.indexOf(b.month) === -1) yInfo.months.push(b.month);
    yInfo.blockCount += 1;
    if (b.startColIdx < yInfo.minColIdx) yInfo.minColIdx = b.startColIdx;
    if (b.endColIdx > yInfo.maxColIdx) yInfo.maxColIdx = b.endColIdx;
    var fKeys = Object.keys(b.cols);
    for (var fk = 0; fk < fKeys.length; fk++) {
      yInfo.detectedFields[fKeys[fk]] = true;
    }
  }

  return {
    found: true,
    sheetName: dbSheet.getName(),
    headerRowNumber: headerRow0 + 1,
    totalRows: dataRowCount,
    totalColumns: lastCol,
    accountCols: accountCols,
    blocks: blocks,
    years: yearsMap
  };
}

/**
 * STAGE 1 (READ-ONLY): Inspects POWER WATER BILLS (Database + RFP_Request + CV_OR),
 * Utility Bill V2027 (Migrated_Bills_2026 + LUT_Accnts), and Dedicated Archive workbook.
 */
function inspectArchiveSources_(legacySs, billingSs, archiveSs) {
  var dbSheet = findSheetFuzzy_(legacySs, ['Data base', 'Database', 'Data_base', 'DB']);
  var rfpSheet = findSheetFuzzy_(legacySs, ['RFP_Request', 'RFP Request', 'RFP']);
  var cvOrSheet = findSheetFuzzy_(legacySs, ['CV_OR', 'CV OR', 'CVOR']);
  var skipDbScan = Boolean(options && options.skipDatabaseGapScan);
  var dbDiscovery = skipDbScan
    ? { found: false, totalRows: 0, totalColumns: 0, headerRowNumber: 1, blocks: [], accountCols: { accountNo: -1, accountNoAlt: -1, biller: -1, site: -1, developer: -1 } }
    : discoverDatabaseYearBlocks_(dbSheet);
  var manifest = readArchiveManifest_(archiveSs);
  var manifestByYear = {};
  for (var mi = 0; mi < manifest.entries.length; mi++) {
    manifestByYear[manifest.entries[mi].year] = manifest.entries[mi];
  }

  // Count Migrated_Bills_2026 statuses in Utility Bill V2027
  var migratedStats = { total: 0, activeMigrated: 0, migratedToLive: 0, closedInOldDb: 0, cancelled: 0 };
  var migSheet = findSheetCaseInsensitive_(billingSs, MIGRATED_ARCHIVE_SHEET) ||
    findSheetCaseInsensitive_(billingSs, LEGACY_MIGRATED_ARCHIVE_ALIAS);
  if (migSheet && migSheet.getLastRow() > 1) {
    var mVals = migSheet.getRange(2, 1, migSheet.getLastRow() - 1, 2).getDisplayValues();
    for (var mr = 0; mr < mVals.length; mr++) {
      var st = String(mVals[mr][1] || '').trim().toLowerCase();
      if (!st && !String(mVals[mr][0] || '').trim()) continue;
      migratedStats.total += 1;
      if (st === 'migrated_to_live') migratedStats.migratedToLive += 1;
      else if (st === 'closed_in_old_db') migratedStats.closedInOldDb += 1;
      else if (st.indexOf('cancel') !== -1) migratedStats.cancelled += 1;
      else migratedStats.activeMigrated += 1;
    }
  }

  // Quick RFP_Request row count
  var rfpRowCount = 0;
  if (rfpSheet && rfpSheet.getLastRow() > 1) {
    var rProbe = rfpSheet.getRange(1, 1, Math.min(rfpSheet.getLastRow(), 8), Math.min(rfpSheet.getLastColumn(), 25)).getDisplayValues();
    var rH0 = detectHeaderRowIndex_(rProbe);
    var rEff = findLegacyRealLastRow_(rfpSheet, rH0 + 1, rfpSheet.getLastRow(), [0, 1, 2]);
    rfpRowCount = Math.max(0, rEff - (rH0 + 1));
  }

  // Combine discovered years from Database + 2026 (if RFP_Request exists) + existing Archive tabs
  var yearSet = {};
  Object.keys(dbDiscovery.years).forEach(function (y) { yearSet[y] = true; });
  if (rfpRowCount > 0 || migratedStats.total > 0) yearSet['2026'] = true;
  Object.keys(manifestByYear).forEach(function (y) { yearSet[y] = true; });

  var yearsSummary = Object.keys(yearSet).sort().map(function (yr) {
    var dbY = dbDiscovery.years[yr] || null;
    var arch = manifestByYear[yr] || null;
    var is2026 = yr === '2026';
    return {
      year: yr,
      sourceStrategy: is2026
        ? 'Hybrid Merge (RFP_Request + CV_OR authoritative + Database gaps + Migrated_Bills_2026 status)'
        : 'Legacy Database Unpivot (wide monthly blocks)',
      databaseMonths: dbY ? dbY.months : [],
      databaseBlockCount: dbY ? dbY.blockCount : 0,
      databaseDetectedFields: dbY ? Object.keys(dbY.detectedFields) : [],
      archiveTabName: archiveTabNameForYear_(yr),
      archiveExists: Boolean(arch && arch.tabExists),
      archiveRowCount: arch ? arch.rowCount : 0,
      archiveTotalAmount: arch ? arch.totalAmount : 0,
      archiveStatus: arch ? arch.status : 'Not_Archived',
      lastSyncedAt: arch ? arch.lastSyncedAt : '',
      closeoutAt: arch ? arch.closeoutAt : ''
    };
  });

  var accMap = buildBillingAccntIdLookup_(billingSs);

  return {
    legacySpreadsheetId: legacySs.getId(),
    legacySpreadsheetTitle: legacySs.getName(),
    archiveSpreadsheetId: archiveSs.getId(),
    archiveSpreadsheetTitle: archiveSs.getName(),
    databaseFound: dbDiscovery.found,
    databaseAccountRows: dbDiscovery.totalRows,
    databaseTotalColumns: dbDiscovery.totalColumns,
    rfpRequestFound: Boolean(rfpSheet),
    rfpRequestRows: rfpRowCount,
    cvOrFound: Boolean(cvOrSheet),
    migrated2026Stats: migratedStats,
    masterAccountKeysCount: Object.keys(accMap).length,
    years: yearsSummary,
    inspectedAt: new Date().toISOString()
  };
}

/**
 * Extracts normalized 39-column flat Archive rows for ONE year.
 * - Pre-2026: Unpivots POWER WATER BILLS!Database for that specific year's monthly blocks.
 * - 2026: Hybrid merge of RFP_Request + CV_OR (authoritative) + Database 2026 gaps + Migrated_Bills_2026 status.
 */
function extractArchiveYearRows_(legacySs, billingSs, targetYear, options) {
  var yr = String(targetYear || '').trim();
  var nowIso = new Date().toISOString();
  var accLookup = buildBillingAccntIdLookup_(billingSs);
  var dbSheet = findSheetFuzzy_(legacySs, ['Data base', 'Database', 'Data_base', 'DB']);
  var skipDbScan = Boolean(options && options.skipDatabaseGapScan);
  var dbDiscovery = skipDbScan
    ? { found: false, totalRows: 0, totalColumns: 0, headerRowNumber: 1, blocks: [], accountCols: { accountNo: -1, accountNoAlt: -1, biller: -1, site: -1, developer: -1 } }
    : discoverDatabaseYearBlocks_(dbSheet);

  var rows = []; // Array of 39-element arrays
  var monthlyTotals = {};
  var matchedAccntIdCount = 0;
  var sourceCounts = { database: 0, rfp: 0, databaseGap: 0, promotedToLive: 0, closedInOldDb: 0 };
  var totalAmount = 0;
  var totalRfpAmount = 0;

  function resolveAccntId_(accountNo, accountNoAlt) {
    var k1 = normalizeMigKey_(accountNo);
    if (k1 && accLookup[k1]) return accLookup[k1].accntId;
    var k2 = normalizeMigKey_(accountNoAlt);
    if (k2 && accLookup[k2]) return accLookup[k2].accntId;
    return '';
  }

  function pushArchiveRow_(row34, accntId, sourceOrigin, recordKey) {
    var full = row34.slice(0, 34);
    while (full.length < 34) full.push('');
    full.push(sanitizeArchiveCell_(accntId || ''));
    full.push(sanitizeArchiveCell_(sourceOrigin || 'LEGACY_DATABASE'));
    full.push(sanitizeArchiveCell_(recordKey));
    full.push(''); // Content Hash placeholder (idx 37)
    full.push(nowIso); // Last Synced At (idx 38)
    full[37] = computeArchiveRowHash_(full);
    if (accntId) matchedAccntIdCount += 1;
    var amt = parseLegacyMoney_(full[18]);
    var rfpAmt = parseLegacyMoney_(full[23]);
    totalAmount += amt;
    totalRfpAmount += rfpAmt;
    var mName = String(full[8] || 'Unspecified');
    monthlyTotals[mName] = (monthlyTotals[mName] || 0) + (rfpAmt > 0 ? rfpAmt : amt);
    rows.push(full);
  }

  // Helper: read Database A:O + single year's column slice
  function extractDatabaseYear_(onlyMissingHelperSet) {
    if (!dbDiscovery.found || dbDiscovery.totalRows <= 0) return;
    var yBlocks = dbDiscovery.blocks.filter(function (b) { return b.year === yr; });
    if (yBlocks.length === 0) return;

    var startRow = dbDiscovery.headerRowNumber + 1;
    var numRows = dbDiscovery.totalRows;
    var metaColsCount = Math.min(dbDiscovery.totalColumns, 16);
    var metaVals = dbSheet.getRange(startRow, 1, numRows, metaColsCount).getDisplayValues();

    var minC = yBlocks[0].startColIdx;
    var maxC = yBlocks[0].endColIdx;
    for (var bi = 1; bi < yBlocks.length; bi++) {
      if (yBlocks[bi].startColIdx < minC) minC = yBlocks[bi].startColIdx;
      if (yBlocks[bi].endColIdx > maxC) maxC = yBlocks[bi].endColIdx;
    }
    var sliceWidth = maxC - minC + 1;
    var wideVals = dbSheet.getRange(startRow, minC + 1, numRows, sliceWidth).getDisplayValues();

    var ac = dbDiscovery.accountCols;
    var seenKeys = {};

    for (var r = 0; r < numRows; r++) {
      var mRow = metaVals[r];
      var accNo = getLegacyVal_(mRow, ac.accountNo);
      var accAlt = ac.accountNoAlt >= 0 ? getLegacyVal_(mRow, ac.accountNoAlt) : '';
      if (!accNo && !accAlt) continue;
      if (accNo.toLowerCase() === 'service id no.') continue;
      var effectiveAcc = accNo || accAlt;
      var biller = ac.biller >= 0 ? getLegacyVal_(mRow, ac.biller) : '';
      var site = ac.site >= 0 ? getLegacyVal_(mRow, ac.site) : '';
      var dev = ac.developer >= 0 ? normalizeLegacyDeveloperCode_(getLegacyVal_(mRow, ac.developer)) : '';
      var accntId = resolveAccntId_(effectiveAcc, accAlt);
      var wRow = wideVals[r];

      for (var bk = 0; bk < yBlocks.length; bk++) {
        var block = yBlocks[bk];
        function cellVal_(fieldKey) {
          var ci = block.cols[fieldKey];
          if (ci === undefined || ci < minC || ci > maxC) return '';
          var raw = String(wRow[ci - minC] || '').trim();
          return isLegacyErrorCell_(raw) ? '' : raw;
        }

        var amtRaw = cellVal_('amount');
        var rfpAmtRaw = cellVal_('rfpAmount');
        var amtNum = parseLegacyMoney_(amtRaw);
        var rfpAmtNum = parseLegacyMoney_(rfpAmtRaw || amtRaw);
        var rfpNo = cellVal_('rfpNo');
        var cvNo = cellVal_('cvNo');
        var cons = cellVal_('consumption');
        var orNo = cellVal_('orNo');

        // Skip completely empty/zero-activity monthly cells
        var hasData = (amtNum !== 0) || (rfpAmtNum !== 0) || Boolean(rfpNo) || Boolean(cvNo) || Boolean(orNo);
        if (!hasData) continue;

        var helperKey = (block.month + '_' + yr + '_' + normalizeMigKey_(effectiveAcc)).toLowerCase();
        if (onlyMissingHelperSet && onlyMissingHelperSet[helperKey]) {
          continue; // Already covered by authoritative 2026 RFP_Request row
        }

        var recKey = 'DB|' + normalizeMigKey_(effectiveAcc) + '|' + yr + '|' + block.month.toLowerCase();
        if (seenKeys[recKey]) {
          recKey = recKey + '|R' + (startRow + r);
        }
        seenKeys[recKey] = true;

        var rfpDate = normalizeLegacyDateIso_(cellVal_('rfpDate'));
        var cvDate = normalizeLegacyDateIso_(cellVal_('cvDate'));
        var payDate = normalizeLegacyDateIso_(cellVal_('paymentDate'));
        var dueDate = normalizeLegacyDateIso_(cellVal_('dueDate'));
        var dateFrom = normalizeLegacyDateIso_(cellVal_('dateFrom'));
        var dateTo = normalizeLegacyDateIso_(cellVal_('dateTo'));
        var dateSub = normalizeLegacyDateIso_(cellVal_('dateSubmitted'));
        var payType = cellVal_('payType');
        var rfpStatus = cellVal_('rfpStatus') || (cvNo ? 'CV Released' : (rfpNo ? 'RFP Created' : 'Archived'));
        var rfpCancel = cellVal_('rfpCancel');
        var dateRec = normalizeLegacyDateIso_(cellVal_('dateReceived'));
        var linkVal = cellVal_('link');

        var row34 = [
          String(startRow + r),                                           // 0: Legacy Row
          onlyMissingHelperSet ? 'Archived_Database_Gap_2026' : 'Archived', // 1: Migration Status
          'N/A',                                                          // 2: Fee Allocation Mode
          cvNo ? 'DATABASE_DIRECT' : 'NO_CV',                             // 3: CV Match Quality
          onlyMissingHelperSet ? '2026 monthly entry present in Database only (no RFP_Request match)' : 'Unpivoted from POWER WATER BILLS!Database', // 4: Migration Notes
          'ARC-DB-' + yr + '-' + (startRow + r) + '-' + block.month.slice(0, 3).toUpperCase(), // 5: Reference ID
          sanitizeArchiveCell_(effectiveAcc),                             // 6: Account No
          yr,                                                             // 7: Year
          block.month,                                                    // 8: Month
          'Bills',                                                        // 9: Transaction Type
          sanitizeArchiveCell_(biller),                                   // 10: Biller
          sanitizeArchiveCell_(site),                                     // 11: Site
          sanitizeArchiveCell_(dev),                                      // 12: Developer
          dateSub,                                                        // 13: Date Submitted
          dateFrom,                                                       // 14: Date From
          dateTo,                                                         // 15: Date To
          dueDate,                                                        // 16: Due Date
          sanitizeArchiveCell_(cons),                                     // 17: Consumption
          amtNum ? amtNum.toFixed(2) : (rfpAmtNum ? rfpAmtNum.toFixed(2) : '0.00'), // 18: Amount
          sanitizeArchiveCell_(linkVal),                                  // 19: Link
          sanitizeArchiveCell_(payType),                                  // 20: Pay Type
          sanitizeArchiveCell_(rfpNo),                                    // 21: RFP No
          rfpDate,                                                        // 22: RFP Date
          rfpAmtNum ? rfpAmtNum.toFixed(2) : (amtNum ? amtNum.toFixed(2) : '0.00'), // 23: RFP Amount
          sanitizeArchiveCell_(rfpStatus),                                // 24: RFP Status
          sanitizeArchiveCell_(rfpCancel),                                // 25: RFP Cancel
          '',                                                             // 26: Expected Ebanking
          sanitizeArchiveCell_(cvNo),                                     // 27: CV Number
          cvDate,                                                         // 28: CV Date
          dateRec,                                                        // 29: Date Received
          payDate,                                                        // 30: Payment Date
          sanitizeArchiveCell_(orNo),                                     // 31: OR Summary
          orNo ? '1' : '0',                                               // 32: OR Count
          orNo ? 'OR' : ''                                                // 33: Receipt Types
        ];

        pushArchiveRow_(
          row34,
          accntId,
          onlyMissingHelperSet ? 'LEGACY_DATABASE_GAP' : 'LEGACY_DATABASE',
          recKey
        );
        if (onlyMissingHelperSet) sourceCounts.databaseGap += 1;
        else sourceCounts.database += 1;
      }
    }
  }

  if (yr !== '2026') {
    // Pre-2026 (or other non-2026 historical years): pure Database unpivot
    extractDatabaseYear_(null);
  } else {
    // 2026 Hybrid Merge: RFP_Request + CV_OR (authoritative) + Migrated_Bills_2026 live status + Database gaps
    var migStatusByLegacyRow = {};
    var migSheet = findSheetCaseInsensitive_(billingSs, MIGRATED_ARCHIVE_SHEET) ||
      findSheetCaseInsensitive_(billingSs, LEGACY_MIGRATED_ARCHIVE_ALIAS);
    if (migSheet && migSheet.getLastRow() > 1) {
      var mGrid = migSheet.getRange(2, 1, migSheet.getLastRow() - 1, 6).getDisplayValues();
      for (var mi = 0; mi < mGrid.length; mi++) {
        var lr = String(mGrid[mi][0] || '').trim();
        var mst = String(mGrid[mi][1] || '').trim();
        var mNotes = String(mGrid[mi][4] || '').trim();
        if (lr) {
          migStatusByLegacyRow[lr] = { status: mst, notes: mNotes };
        }
      }
    }

    // Re-read RFP_Request + CV_OR directly (read-only) using the proven dry-run extraction logic without writing staging tabs
    var rfpExtracted = buildAuthoritative2026RfpRows_(legacySs, options);
    var covered2026Helpers = {};
    var seenRfpKeys = {};

    for (var ri = 0; ri < rfpExtracted.length; ri++) {
      var r34 = rfpExtracted[ri].slice();
      var legacyRowStr = String(r34[0] || '').trim();
      var accNo = String(r34[6] || '').trim();
      var month = String(r34[8] || '').trim();
      var txType = String(r34[9] || 'Bills').trim();
      var rfpNo = String(r34[21] || '').trim();
      var accntId = resolveAccntId_(accNo, '');

      // Carry forward live cutover status from Migrated_Bills_2026 so zero double-counting occurs
      var liveMig = legacyRowStr ? migStatusByLegacyRow[legacyRowStr] : null;
      if (liveMig && (liveMig.status === 'Migrated_To_Live' || liveMig.status === 'Closed_In_Old_DB')) {
        r34[1] = liveMig.status;
        if (liveMig.notes && String(r34[4] || '').indexOf(liveMig.notes) === -1) {
          r34[4] = r34[4] ? (r34[4] + ' | ' + liveMig.notes) : liveMig.notes;
        }
        if (liveMig.status === 'Migrated_To_Live') sourceCounts.promotedToLive += 1;
        else sourceCounts.closedInOldDb += 1;
      }

      var hKey = (month + '_' + yr + '_' + normalizeMigKey_(accNo)).toLowerCase();
      if (accNo && month) covered2026Helpers[hKey] = true;

      var baseRecKey = 'RFP|' + normalizeMigKey_(accNo) + '|' + yr + '|' + month.toLowerCase() + '|' +
        txType.toLowerCase() + '|' + rfpNo.toLowerCase() + '|R' + legacyRowStr;
      var recKey = baseRecKey;
      var dupSuffix = 1;
      while (seenRfpKeys[recKey]) {
        dupSuffix += 1;
        recKey = baseRecKey + '#' + dupSuffix;
      }
      seenRfpKeys[recKey] = true;

      pushArchiveRow_(r34, accntId, 'LEGACY_RFP_2026', recKey);
      sourceCounts.rfp += 1;
    }

    // Merge any 2026 rows present ONLY in Database (unmatched months)
    extractDatabaseYear_(covered2026Helpers);
  }

  return {
    year: yr,
    rows: rows,
    rowCount: rows.length,
    totalAmount: Number(totalAmount.toFixed(2)),
    totalRfpAmount: Number(totalRfpAmount.toFixed(2)),
    matchedAccntIdCount: matchedAccntIdCount,
    monthlyTotals: monthlyTotals,
    sourceCounts: sourceCounts
  };
}

/**
 * Pure read-only 2026 RFP_Request + CV_OR extractor mirroring runLegacyMigrationDryRun_
 * without writing any staging tabs to Utility Bill V2027.
 */
function buildAuthoritative2026RfpRows_(legacySs, options) {
  var feeMode = (options && options.feeAllocationMode === 'PRIMARY_ACCOUNT') ? 'PRIMARY_ACCOUNT' : 'EQUAL_SPLIT';
  var rfpSheet = findSheetFuzzy_(legacySs, ['RFP_Request', 'RFP Request', 'RFP']);
  if (!rfpSheet || rfpSheet.getLastRow() < 2) return [];
  var cvOrSheet = findSheetFuzzy_(legacySs, ['CV_OR', 'CV OR', 'CVOR']);
  var dbSheet = findSheetFuzzy_(legacySs, ['Data base', 'Database', 'Data_base', 'DB']);

  // 1. Account enrichment from Database A:K
  var dbMeta = {};
  if (dbSheet && dbSheet.getLastRow() > 2) {
    var dCols = Math.min(dbSheet.getLastColumn(), 15);
    var dProbe = dbSheet.getRange(1, 1, Math.min(dbSheet.getLastRow(), 10), dCols).getDisplayValues();
    var dH0 = detectHeaderRowIndex_(dProbe);
    var dHidden = readHiddenColumnFlagsBounded_(dbSheet, dCols, false);
    var dMap = buildLegacyHeaderMap_(dProbe[dH0] || [], dHidden, true);
    var dAccI = pickLegacyColIdx_(dMap, ['Service ID No.', 'Service ID No', 'AccountNo', 'Account No', 'Account_No', 'Account Number']);
    var dBilI = pickLegacyColIdx_(dMap, ['Provider', 'Biller', 'Payee', 'Utility']);
    var dSiteI = pickLegacyColIdx_(dMap, ['Project', 'Site', 'SiteCode', 'Site Code']);
    var dDevI = pickLegacyColIdx_(dMap, ['Company Name', 'Developer', 'Company']);
    var dEff = findLegacyRealLastRow_(dbSheet, dH0 + 1, dbSheet.getLastRow(), [dAccI, dBilI]);
    var dCnt = Math.max(0, dEff - (dH0 + 1));
    if (dCnt > 0) {
      var dVals = dbSheet.getRange(dH0 + 2, 1, dCnt, dCols).getDisplayValues();
      for (var dr = 0; dr < dVals.length; dr++) {
        var a = getLegacyVal_(dVals[dr], dAccI);
        if (!a) continue;
        var k = normalizeMigKey_(a);
        if (!dbMeta[k]) {
          dbMeta[k] = {
            biller: getLegacyVal_(dVals[dr], dBilI),
            site: getLegacyVal_(dVals[dr], dSiteI),
            developer: normalizeLegacyDeveloperCode_(getLegacyVal_(dVals[dr], dDevI))
          };
        }
      }
    }
  }

  // 2. Flatten CV_OR keyed by Dev+RFP and RFP
  var cvByDevRfp = {};
  var cvByRfp = {};
  if (cvOrSheet && cvOrSheet.getLastRow() > 1) {
    var cCols = Math.min(cvOrSheet.getLastColumn(), 30);
    var cProbe = cvOrSheet.getRange(1, 1, Math.min(cvOrSheet.getLastRow(), 12), cCols).getDisplayValues();
    var cH0 = detectHeaderRowIndex_(cProbe);
    var cEffCol = findLegacyEffectiveLastCol_(cProbe, cCols);
    var cHeaders = (cProbe[cH0] || []).slice(0, cEffCol);
    var cHidden = readHiddenColumnFlagsBounded_(cvOrSheet, cEffCol, true);
    var cMap = buildLegacyHeaderMap_(cHeaders, cHidden, true);
    var ciDev = pickLegacyColIdx_(cMap, ['Developer', 'Company']);
    var ciRfp = pickLegacyColIdx_(cMap, ['RFP No', 'RFP_No', 'RFP #', 'RFP']);
    var ciCv = pickLegacyColIdx_(cMap, ['CV No', 'CV Number', 'CV_No', 'CV']);
    var ciCvDt = pickLegacyColIdx_(cMap, ['CV Date', 'CV_Date']);
    var ciRec = pickLegacyColIdx_(cMap, ['Date Received', 'CV Received']);
    var ciPay = pickLegacyColIdx_(cMap, ['Payment Date', 'Date Paid', 'Paid Date']);
    var ciOr = pickLegacyColIdx_(cMap, ['Receipt No', 'OR No', 'OR Number', 'Receipt / OR No', 'OR']);
    var ciType = pickLegacyColIdx_(cMap, ['Receipt Type', 'OR Type']);
    var ciCanc = pickLegacyColIdx_(cMap, ['CV Cancel', 'Cancel', 'Cancelled', 'Status']);
    var cEff = findLegacyRealLastRow_(cvOrSheet, cH0 + 1, cvOrSheet.getLastRow(), [ciRfp, ciCv]);
    var cCnt = Math.max(0, cEff - (cH0 + 1));
    if (cCnt > 0) {
      var cVals = cvOrSheet.getRange(cH0 + 2, 1, cCnt, cEffCol).getDisplayValues();
      for (var cr = 0; cr < cVals.length; cr++) {
        var crow = cVals[cr];
        var crfp = getLegacyVal_(crow, ciRfp);
        var ccv = getLegacyVal_(crow, ciCv);
        if (!crfp && !ccv) continue;
        var cancVal = getLegacyVal_(crow, ciCanc);
        if (/cancel/i.test(cancVal)) continue;
        var cdev = normalizeLegacyDeveloperCode_(getLegacyVal_(crow, ciDev));
        var kDev = (cdev + '|' + crfp).toLowerCase();
        var kRfp = crfp.toLowerCase();
        var item = {
          cvNo: ccv,
          cvDate: normalizeLegacyDateIso_(getLegacyVal_(crow, ciCvDt)),
          dateRec: normalizeLegacyDateIso_(getLegacyVal_(crow, ciRec)),
          payDate: normalizeLegacyDateIso_(getLegacyVal_(crow, ciPay)),
          orNo: getLegacyVal_(crow, ciOr),
          recType: getLegacyVal_(crow, ciType)
        };
        function mergeCv_(bucket, key) {
          if (!key) return;
          if (!bucket[key]) {
            bucket[key] = { cvNo: item.cvNo, cvDate: item.cvDate, dateRec: item.dateRec, payDate: item.payDate, ors: [], types: [] };
          } else {
            if (!bucket[key].cvNo && item.cvNo) bucket[key].cvNo = item.cvNo;
            if (!bucket[key].cvDate && item.cvDate) bucket[key].cvDate = item.cvDate;
            if (!bucket[key].dateRec && item.dateRec) bucket[key].dateRec = item.dateRec;
            if (!bucket[key].payDate && item.payDate) bucket[key].payDate = item.payDate;
          }
          if (item.orNo && bucket[key].ors.indexOf(item.orNo) === -1) bucket[key].ors.push(item.orNo);
          if (item.recType && bucket[key].types.indexOf(item.recType) === -1) bucket[key].types.push(item.recType);
        }
        if (cdev && crfp) mergeCv_(cvByDevRfp, kDev);
        if (crfp) mergeCv_(cvByRfp, kRfp);
      }
    }
  }

  // 3. Read RFP_Request evaluated values + links
  var rCols = Math.min(rfpSheet.getLastColumn(), 75);
  var rProbe = rfpSheet.getRange(1, 1, Math.min(rfpSheet.getLastRow(), 15), rCols).getDisplayValues();
  var rH0 = detectHeaderRowIndex_(rProbe);
  var rEffCol = findLegacyEffectiveLastCol_(rProbe, rCols);
  var rHeaders = (rProbe[rH0] || []).slice(0, rEffCol);
  var rHidden = readHiddenColumnFlagsBounded_(rfpSheet, rEffCol, true);
  var rMap = buildLegacyHeaderMap_(rHeaders, rHidden, true);

  var iReq = pickLegacyColIdx_(rMap, ['Request ID', 'SOA ID', 'Reference ID']);
  var iAcc = pickLegacyColIdx_(rMap, ['Account_No', 'Account No', 'AccountNo', 'Account Number']);
  var iYr = pickLegacyColIdx_(rMap, ['Year', 'Bill Year']);
  var iMo = pickLegacyColIdx_(rMap, ['Month', 'Bill Month']);
  var iTx = pickLegacyColIdx_(rMap, ['Transaction Type', 'SOA Type', 'Type', 'Bill Type']);
  var iBil = pickLegacyColIdx_(rMap, ['Biller', 'Payee', 'Provider', 'Utility']);
  var iSite = pickLegacyColIdx_(rMap, ['Site', 'SiteCode', 'Project']);
  var iDev = pickLegacyColIdx_(rMap, ['Developer', 'Company', 'Company Name']);
  var iSub = pickLegacyColIdx_(rMap, ['Submitted', 'Date Submitted', 'Submitted At']);
  var iFrom = pickLegacyColIdx_(rMap, ['Date From', 'From', 'Cycle From']);
  var iTo = pickLegacyColIdx_(rMap, ['Date To', 'To', 'Cycle To']);
  var iDue = pickLegacyColIdx_(rMap, ['Due Date', 'AI Due Date']);
  var iCons = pickLegacyColIdx_(rMap, ['Consumption', 'Usage', 'kWh']);
  var iAmt = pickLegacyColIdx_(rMap, ['Total Due', 'Amount', 'Total Amount', 'RFP Amount']);
  var iLink = pickLegacyColIdx_(rMap, ['Link', 'Drive Folder Link', 'Bill Link']);
  var iPayT = pickLegacyColIdx_(rMap, ['Pay Type', 'Payment Type', 'Mode']);
  var iRfp = pickLegacyColIdx_(rMap, ['RFP No', 'RFP_No', 'RFP #', 'RFP']);
  var iRfpD = pickLegacyColIdx_(rMap, ['RFP Date', 'Date Requested']);
  var iRfpA = pickLegacyColIdx_(rMap, ['RFP Amount', 'Amount Requested', 'Total Due', 'Amount']);
  var iRfpS = pickLegacyColIdx_(rMap, ['RFP Status', 'Status']);
  var iRfpC = pickLegacyColIdx_(rMap, ['RFP Cancel', 'Cancel', 'Cancelled']);
  var iEb = pickLegacyColIdx_(rMap, ['Expected Ebanking', 'Ebanking', 'E-Banking']);
  var iCv = pickLegacyColIdx_(rMap, ['CV Number', 'CV No', 'CV_No']);
  var iCvD = pickLegacyColIdx_(rMap, ['CV Date', 'CV_Date']);
  var iRecD = pickLegacyColIdx_(rMap, ['Date Received', 'CV Received']);
  var iPayD = pickLegacyColIdx_(rMap, ['Payment Date', 'Date Paid']);

  var rEffRow = findLegacyRealLastRow_(rfpSheet, rH0 + 1, rfpSheet.getLastRow(), [iAcc, iRfp, iBil]);
  var rCnt = Math.max(0, rEffRow - (rH0 + 1));
  if (rCnt <= 0) return [];

  var rVals = rfpSheet.getRange(rH0 + 2, 1, rCnt, rEffCol).getDisplayValues();
  var linkUrls = extractLinkColumnUrls_(rfpSheet, rH0 + 2, rCnt, iLink);
  var out = [];

  for (var i = 0; i < rVals.length; i++) {
    var row = rVals[i];
    var sheetRowNum = rH0 + 2 + i;
    var acc = getLegacyVal_(row, iAcc);
    var rfpNo = getLegacyVal_(row, iRfp);
    var amt = parseLegacyMoney_(getLegacyVal_(row, iAmt));
    var rfpAmt = parseLegacyMoney_(getLegacyVal_(row, iRfpA));
    var biller = getLegacyVal_(row, iBil);
    if (!acc && !rfpNo && amt === 0 && rfpAmt === 0 && !biller) continue;

    var meta = acc ? dbMeta[normalizeMigKey_(acc)] : null;
    var dev = normalizeLegacyDeveloperCode_(getLegacyVal_(row, iDev) || (meta ? meta.developer : ''));
    var site = getLegacyVal_(row, iSite) || (meta ? meta.site : '');
    if (!biller && meta) biller = meta.biller;

    var yrVal = getLegacyVal_(row, iYr) || '2026';
    var moVal = normalizeLegacyMonth_(getLegacyVal_(row, iMo)) || getLegacyVal_(row, iMo);
    var rawTx = getLegacyVal_(row, iTx);
    var isFee = isLikelyNonSoaFeeRow_(acc, rawTx, biller, rfpNo);
    var normTx = isFee ? normalizeLegacyFeeType_(rawTx, acc, biller) : normalizeRegularLegacyTxType_(rawTx);
    var cancelVal = getLegacyVal_(row, iRfpC);
    var statusVal = getLegacyVal_(row, iRfpS);
    var isCanc = Boolean(cancelVal) || /cancel/i.test(statusVal);

    var cvMatch = null;
    var cvQual = 'NO_CV';
    if (rfpNo) {
      if (dev && cvByDevRfp[(dev + '|' + rfpNo).toLowerCase()]) {
        cvMatch = cvByDevRfp[(dev + '|' + rfpNo).toLowerCase()];
        cvQual = 'EXACT_DEV_RFP';
      } else if (cvByRfp[rfpNo.toLowerCase()]) {
        cvMatch = cvByRfp[rfpNo.toLowerCase()];
        cvQual = 'RFP_ONLY';
      }
    }
    var cvNoFinal = (cvMatch && cvMatch.cvNo) || getLegacyVal_(row, iCv);
    var cvDateFinal = (cvMatch && cvMatch.cvDate) || normalizeLegacyDateIso_(getLegacyVal_(row, iCvD));
    var recDateFinal = (cvMatch && cvMatch.dateRec) || normalizeLegacyDateIso_(getLegacyVal_(row, iRecD));
    var payDateFinal = (cvMatch && cvMatch.payDate) || normalizeLegacyDateIso_(getLegacyVal_(row, iPayD));
    var orSummary = cvMatch && cvMatch.ors.length > 0 ? cvMatch.ors.join('; ') : '';
    var orCount = cvMatch ? String(cvMatch.ors.length) : '0';
    var recTypes = cvMatch && cvMatch.types.length > 0 ? cvMatch.types.join(', ') : '';

    var linkResolved = linkUrls[i] || getLegacyVal_(row, iLink);
    var effAmt = amt !== 0 ? amt : rfpAmt;
    var effRfpAmt = rfpAmt !== 0 ? rfpAmt : amt;

    out.push([
      String(sheetRowNum),
      isCanc ? 'Cancelled' : 'Migrated',
      feeMode,
      cvNoFinal ? (cvQual === 'NO_CV' ? 'RFP_SHEET_CV' : cvQual) : 'NO_CV',
      '',
      getLegacyVal_(row, iReq) || ('MIG-2026-R' + sheetRowNum),
      sanitizeArchiveCell_(acc),
      yrVal,
      moVal,
      normTx,
      sanitizeArchiveCell_(biller),
      sanitizeArchiveCell_(site),
      sanitizeArchiveCell_(dev),
      normalizeLegacyDateIso_(getLegacyVal_(row, iSub)),
      normalizeLegacyDateIso_(getLegacyVal_(row, iFrom)),
      normalizeLegacyDateIso_(getLegacyVal_(row, iTo)),
      normalizeLegacyDateIso_(getLegacyVal_(row, iDue)),
      sanitizeArchiveCell_(getLegacyVal_(row, iCons)),
      effAmt.toFixed(2),
      sanitizeArchiveCell_(linkResolved),
      sanitizeArchiveCell_(getLegacyVal_(row, iPayT)),
      sanitizeArchiveCell_(rfpNo),
      normalizeLegacyDateIso_(getLegacyVal_(row, iRfpD)),
      effRfpAmt.toFixed(2),
      sanitizeArchiveCell_(statusVal),
      sanitizeArchiveCell_(cancelVal),
      sanitizeArchiveCell_(getLegacyVal_(row, iEb)),
      sanitizeArchiveCell_(cvNoFinal),
      cvDateFinal,
      recDateFinal,
      payDateFinal,
      sanitizeArchiveCell_(orSummary),
      orCount,
      sanitizeArchiveCell_(recTypes)
    ]);
  }
  return out;
}

function previewArchiveYear_(legacySs, billingSs, archiveSs, targetYear, options) {
  var extracted = extractArchiveYearRows_(legacySs, billingSs, targetYear, options);
  var manifest = readArchiveManifest_(archiveSs);
  var existingEntry = null;
  for (var i = 0; i < manifest.entries.length; i++) {
    if (manifest.entries[i].year === extracted.year) {
      existingEntry = manifest.entries[i];
      break;
    }
  }
  var samples = extracted.rows.slice(0, 15).map(function (r) {
    return {
      legacyRow: r[0],
      status: r[1],
      accountNo: r[6],
      accntId: r[34],
      year: r[7],
      month: r[8],
      txType: r[9],
      biller: r[10],
      site: r[11],
      developer: r[12],
      amount: r[18],
      rfpNo: r[21],
      rfpAmount: r[23],
      cvNumber: r[27],
      cvDate: r[28],
      sourceOrigin: r[35],
      recordKey: r[36]
    };
  });
  return {
    year: extracted.year,
    tabName: archiveTabNameForYear_(extracted.year),
    rowCount: extracted.rowCount,
    totalAmount: extracted.totalAmount,
    totalRfpAmount: extracted.totalRfpAmount,
    matchedAccntIdCount: extracted.matchedAccntIdCount,
    monthlyTotals: extracted.monthlyTotals,
    sourceCounts: extracted.sourceCounts,
    existingArchiveEntry: existingEntry,
    sampleRows: samples
  };
}

function writeArchiveRowsChunked_(sheet, rows) {
  sheet.clearContents();
  sheet.getRange(1, 1, 1, ARCHIVE_EXTENDED_HEADERS.length).setValues([ARCHIVE_EXTENDED_HEADERS]);
  if (rows.length === 0) return;
  var chunkSize = 1500;
  for (var start = 0; start < rows.length; start += chunkSize) {
    var slice = rows.slice(start, start + chunkSize);
    sheet.getRange(2 + start, 1, slice.length, ARCHIVE_EXTENDED_HEADERS.length).setValues(slice);
  }
}

function commitArchiveYear_(legacySs, billingSs, archiveSs, targetYear, options, auditMeta) {
  var manifest = readArchiveManifest_(archiveSs);
  var existingEntry = null;
  for (var i = 0; i < manifest.entries.length; i++) {
    if (manifest.entries[i].year === targetYear) {
      existingEntry = manifest.entries[i];
      break;
    }
  }
  if (existingEntry && (existingEntry.status === 'Locked' || existingEntry.status === 'Closed_Out')) {
    throw new Error('Archive_' + targetYear + ' is currently ' + existingEntry.status + '. Unlock it first before re-committing.');
  }

  var extracted = extractArchiveYearRows_(legacySs, billingSs, targetYear, options);
  var tabName = archiveTabNameForYear_(targetYear);
  var sheet = findSheetCaseInsensitive_(archiveSs, tabName);
  if (!sheet) {
    sheet = archiveSs.insertSheet(tabName);
  }

  writeArchiveRowsChunked_(sheet, extracted.rows);
  invalidateCachedTabPayload_(archiveSs.getId(), tabName);

  var nowIso = new Date().toISOString();
  var actor = String((auditMeta && auditMeta.actorUsername) || 'administrator');
  var srcSummary = targetYear === '2026'
    ? ('RFP: ' + extracted.sourceCounts.rfp + ' · DB Gaps: ' + extracted.sourceCounts.databaseGap + ' · Promoted: ' + (extracted.sourceCounts.promotedToLive + extracted.sourceCounts.closedInOldDb))
    : ('Database: ' + extracted.sourceCounts.database + ' rows');

  var entry = upsertArchiveManifestEntry_(archiveSs, {
    year: targetYear,
    tabName: sheet.getName(),
    rowCount: extracted.rowCount,
    totalAmount: extracted.totalAmount,
    totalRfpAmount: extracted.totalRfpAmount,
    sourceSummary: srcSummary,
    status: targetYear === '2026' ? 'Active_Moving' : 'Unlocked',
    lastSyncedAt: nowIso,
    lastSyncedBy: actor,
    closeoutAt: existingEntry ? existingEntry.closeoutAt : '',
    closeoutBy: existingEntry ? existingEntry.closeoutBy : ''
  });

  var warn = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'archive_db',
      sheetName: sheet.getName(),
      actionType: 'BATCH_CREATE',
      recordKey: 'ARCHIVE-' + targetYear,
      targetRowIndex: 2,
      summary: 'Committed ' + extracted.rowCount + ' rows to ' + sheet.getName() + ' (' + srcSummary + ').',
      beforeObj: existingEntry || null,
      afterObj: entry
    })
  ]);

  var out = {
    committed: true,
    year: targetYear,
    tabName: sheet.getName(),
    rowCount: extracted.rowCount,
    totalAmount: extracted.totalAmount,
    totalRfpAmount: extracted.totalRfpAmount,
    matchedAccntIdCount: extracted.matchedAccntIdCount,
    sourceCounts: extracted.sourceCounts,
    manifestEntry: entry
  };
  if (warn) out.auditWarning = warn;
  return out;
}

function readExistingArchiveTabIndex_(archiveSs, targetYear) {
  var tabName = archiveTabNameForYear_(targetYear);
  var sheet = findSheetCaseInsensitive_(archiveSs, tabName);
  var byKey = {};
  var count = 0;
  if (!sheet || sheet.getLastRow() < 2) {
    return { sheet: sheet, exists: Boolean(sheet), byKey: byKey, count: 0 };
  }
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), ARCHIVE_EXTENDED_HEADERS.length);
  var vals = sheet.getRange(2, 1, lastRow - 1, Math.min(lastCol, ARCHIVE_EXTENDED_HEADERS.length)).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var row = vals[i];
    while (row.length < ARCHIVE_EXTENDED_HEADERS.length) row.push('');
    var rKey = String(row[36] || '').trim();
    if (!rKey) {
      // Fallback key if row was manually edited
      rKey = 'ROW|' + normalizeMigKey_(row[6]) + '|' + row[7] + '|' + String(row[8] || '').toLowerCase() + '|R' + (row[0] || (i + 2));
    }
    var hash = String(row[37] || '').trim() || computeArchiveRowHash_(row);
    byKey[rKey] = {
      rowIndex: i + 2,
      values: row,
      hash: hash
    };
    count += 1;
  }
  return { sheet: sheet, exists: true, byKey: byKey, count: count };
}

function diffArchiveFields_(beforeRow, afterRow) {
  var watched = [
    { idx: 1, label: 'Migration Status' },
    { idx: 6, label: 'Account No' },
    { idx: 18, label: 'Amount' },
    { idx: 20, label: 'Pay Type' },
    { idx: 21, label: 'RFP No' },
    { idx: 22, label: 'RFP Date' },
    { idx: 23, label: 'RFP Amount' },
    { idx: 24, label: 'RFP Status' },
    { idx: 25, label: 'RFP Cancel' },
    { idx: 27, label: 'CV Number' },
    { idx: 28, label: 'CV Date' },
    { idx: 29, label: 'Date Received' },
    { idx: 30, label: 'Payment Date' },
    { idx: 31, label: 'OR Summary' },
    { idx: 34, label: 'AccntID' }
  ];
  var diffs = [];
  for (var i = 0; i < watched.length; i++) {
    var w = watched[i];
    var b = String(beforeRow[w.idx] || '').trim();
    var a = String(afterRow[w.idx] || '').trim();
    if (b !== a) {
      diffs.push({ field: w.label, before: b || '—', after: a || '—' });
    }
  }
  return diffs;
}

function computeArchiveDeltaInternal_(legacySs, billingSs, archiveSs, targetYear, options) {
  var extracted = extractArchiveYearRows_(legacySs, billingSs, targetYear, options);
  var existing = readExistingArchiveTabIndex_(archiveSs, targetYear);

  var added = [];
  var modified = [];
  var statusUpdates = [];
  var unchangedCount = 0;
  var seenInSource = {};

  for (var i = 0; i < extracted.rows.length; i++) {
    var fresh = extracted.rows[i];
    var key = String(fresh[36] || '');
    var hash = String(fresh[37] || '');
    seenInSource[key] = true;

    var prev = existing.byKey[key];
    if (!prev) {
      added.push({
        recordKey: key,
        accountNo: fresh[6],
        accntId: fresh[34],
        month: fresh[8],
        developer: fresh[12],
        biller: fresh[10],
        rfpNo: fresh[21],
        amount: fresh[18],
        cvNumber: fresh[27],
        status: fresh[1],
        sourceOrigin: fresh[35],
        fullRow: fresh
      });
    } else if (prev.hash !== hash) {
      var diffs = diffArchiveFields_(prev.values, fresh);
      if (diffs.length === 0) {
        unchangedCount += 1;
        continue;
      }
      var isStatusOnly = diffs.length === 1 && diffs[0].field === 'Migration Status';
      var item = {
        recordKey: key,
        rowIndex: prev.rowIndex,
        accountNo: fresh[6],
        accntId: fresh[34],
        month: fresh[8],
        developer: fresh[12],
        biller: fresh[10],
        rfpNo: fresh[21],
        amount: fresh[18],
        status: fresh[1],
        diffs: diffs,
        fullRow: fresh
      };
      if (isStatusOnly) statusUpdates.push(item);
      else modified.push(item);
    } else {
      unchangedCount += 1;
    }
  }

  var removedInSource = [];
  var existingKeys = Object.keys(existing.byKey);
  for (var ek = 0; ek < existingKeys.length; ek++) {
    var k = existingKeys[ek];
    if (!seenInSource[k]) {
      var old = existing.byKey[k];
      removedInSource.push({
        recordKey: k,
        rowIndex: old.rowIndex,
        accountNo: old.values[6],
        month: old.values[8],
        rfpNo: old.values[21],
        amount: old.values[18],
        status: old.values[1]
      });
    }
  }

  return {
    year: targetYear,
    tabName: archiveTabNameForYear_(targetYear),
    archiveExists: existing.exists,
    existingCount: existing.count,
    freshCount: extracted.rowCount,
    totalAmount: extracted.totalAmount,
    totalRfpAmount: extracted.totalRfpAmount,
    sourceCounts: extracted.sourceCounts,
    added: added,
    modified: modified,
    statusUpdates: statusUpdates,
    removedInSource: removedInSource,
    unchangedCount: unchangedCount
  };
}

function stripFullRows_(arr, limit) {
  return arr.slice(0, limit).map(function (it) {
    var copy = {};
    for (var k in it) {
      if (it.hasOwnProperty(k) && k !== 'fullRow') copy[k] = it[k];
    }
    return copy;
  });
}

function checkArchiveChanges_(legacySs, billingSs, archiveSs, targetYear, options) {
  var delta = computeArchiveDeltaInternal_(legacySs, billingSs, archiveSs, targetYear, options);
  return {
    year: delta.year,
    tabName: delta.tabName,
    archiveExists: delta.archiveExists,
    existingCount: delta.existingCount,
    freshCount: delta.freshCount,
    addedCount: delta.added.length,
    modifiedCount: delta.modified.length,
    statusUpdatesCount: delta.statusUpdates.length,
    removedInSourceCount: delta.removedInSource.length,
    unchangedCount: delta.unchangedCount,
    addedPreview: stripFullRows_(delta.added, 250),
    modifiedPreview: stripFullRows_(delta.modified, 250),
    statusUpdatesPreview: stripFullRows_(delta.statusUpdates, 250),
    removedInSourcePreview: delta.removedInSource.slice(0, 100),
    checkedAt: new Date().toISOString()
  };
}

function applyArchiveDelta_(legacySs, billingSs, archiveSs, targetYear, options, auditMeta) {
  var manifest = readArchiveManifest_(archiveSs);
  var existingEntry = null;
  for (var i = 0; i < manifest.entries.length; i++) {
    if (manifest.entries[i].year === targetYear) {
      existingEntry = manifest.entries[i];
      break;
    }
  }
  if (existingEntry && (existingEntry.status === 'Locked' || existingEntry.status === 'Closed_Out')) {
    throw new Error('Archive_' + targetYear + ' is ' + existingEntry.status + ' and cannot be modified.');
  }

  var delta = computeArchiveDeltaInternal_(legacySs, billingSs, archiveSs, targetYear, options);
  var tabName = archiveTabNameForYear_(targetYear);
  var sheet = findSheetCaseInsensitive_(archiveSs, tabName);
  if (!sheet) {
    sheet = archiveSs.insertSheet(tabName);
    sheet.getRange(1, 1, 1, ARCHIVE_EXTENDED_HEADERS.length).setValues([ARCHIVE_EXTENDED_HEADERS]);
  } else {
    syncMissingHeaders_(sheet, 1, ARCHIVE_EXTENDED_HEADERS);
  }

  // Apply targeted updates for modified + statusUpdates rows (sorted by rowIndex & clustered for speed)
  var toUpdate = delta.modified.concat(delta.statusUpdates);
  toUpdate.sort(function (a, b) { return a.rowIndex - b.rowIndex; });
  if (toUpdate.length > 0) {
    var runStart = 0;
    while (runStart < toUpdate.length) {
      var runEnd = runStart;
      while (runEnd + 1 < toUpdate.length && toUpdate[runEnd + 1].rowIndex === toUpdate[runEnd].rowIndex + 1) {
        runEnd += 1;
      }
      var batchVals = [];
      for (var k = runStart; k <= runEnd; k++) {
        batchVals.push(toUpdate[k].fullRow);
      }
      sheet.getRange(toUpdate[runStart].rowIndex, 1, batchVals.length, ARCHIVE_EXTENDED_HEADERS.length).setValues(batchVals);
      runStart = runEnd + 1;
    }
  }

  // Append newly added rows in chunks
  if (delta.added.length > 0) {
    var appendStart = Math.max(sheet.getLastRow() + 1, 2);
    var addRows = delta.added.map(function (a) { return a.fullRow; });
    var chunkSize = 1500;
    for (var s = 0; s < addRows.length; s += chunkSize) {
      var sl = addRows.slice(s, s + chunkSize);
      sheet.getRange(appendStart + s, 1, sl.length, ARCHIVE_EXTENDED_HEADERS.length).setValues(sl);
    }
  }

  invalidateCachedTabPayload_(archiveSs.getId(), tabName);

  var nowIso = new Date().toISOString();
  var actor = String((auditMeta && auditMeta.actorUsername) || 'administrator');
  var finalRowCount = Math.max(0, sheet.getLastRow() - 1);
  var entry = upsertArchiveManifestEntry_(archiveSs, {
    year: targetYear,
    tabName: sheet.getName(),
    rowCount: finalRowCount,
    totalAmount: delta.totalAmount,
    totalRfpAmount: delta.totalRfpAmount,
    sourceSummary: 'Delta sync · Added ' + delta.added.length + ' · Updated ' + toUpdate.length,
    status: existingEntry ? existingEntry.status : (targetYear === '2026' ? 'Active_Moving' : 'Unlocked'),
    lastSyncedAt: nowIso,
    lastSyncedBy: actor,
    closeoutAt: existingEntry ? existingEntry.closeoutAt : '',
    closeoutBy: existingEntry ? existingEntry.closeoutBy : ''
  });

  var warn = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'archive_db',
      sheetName: sheet.getName(),
      actionType: 'UPDATE',
      recordKey: 'ARCHIVE-DELTA-' + targetYear,
      targetRowIndex: 2,
      summary: 'Applied delta to ' + sheet.getName() + ': +' + delta.added.length + ' added, ' +
        delta.modified.length + ' modified, ' + delta.statusUpdates.length + ' status updates, ' +
        delta.unchangedCount + ' unchanged.',
      beforeObj: { existingCount: delta.existingCount },
      afterObj: { added: delta.added.length, modified: delta.modified.length, statusUpdates: delta.statusUpdates.length, finalRowCount: finalRowCount }
    })
  ]);

  var out = {
    applied: true,
    year: targetYear,
    tabName: sheet.getName(),
    addedCount: delta.added.length,
    modifiedCount: delta.modified.length,
    statusUpdatesCount: delta.statusUpdates.length,
    unchangedCount: delta.unchangedCount,
    removedInSourceCount: delta.removedInSource.length,
    finalRowCount: finalRowCount,
    manifestEntry: entry
  };
  if (warn) out.auditWarning = warn;
  return out;
}

function auditArchiveCloseout2026_(legacySs, billingSs, archiveSs, options) {
  var delta = computeArchiveDeltaInternal_(legacySs, billingSs, archiveSs, '2026', options);
  var promotedAdded = 0;
  var unmigratedAdded = [];
  for (var i = 0; i < delta.added.length; i++) {
    var st = String(delta.added[i].status || '').trim();
    if (st === 'Migrated_To_Live' || st === 'Closed_In_Old_DB') promotedAdded += 1;
    else unmigratedAdded.push(delta.added[i]);
  }
  var manifest = readArchiveManifest_(archiveSs);
  var entry2026 = null;
  for (var m = 0; m < manifest.entries.length; m++) {
    if (manifest.entries[m].year === '2026') {
      entry2026 = manifest.entries[m];
      break;
    }
  }
  return {
    year: '2026',
    alreadyClosedOut: Boolean(entry2026 && entry2026.status === 'Closed_Out'),
    existingArchiveCount: delta.existingCount,
    totalSource2026Count: delta.freshCount,
    promotedToLiveCount: (delta.sourceCounts.promotedToLive || 0) + (delta.sourceCounts.closedInOldDb || 0),
    unmigratedPendingSweepCount: unmigratedAdded.length,
    promotedRefAddedCount: promotedAdded,
    modifiedPendingCount: delta.modified.length + delta.statusUpdates.length,
    alreadyUpToDateCount: delta.unchangedCount,
    samplePendingSweep: stripFullRows_(unmigratedAdded, 100),
    auditedAt: new Date().toISOString()
  };
}

function executeArchiveCloseout2026_(legacySs, billingSs, archiveSs, options, auditMeta) {
  var delta = computeArchiveDeltaInternal_(legacySs, billingSs, archiveSs, '2026', options);
  var tabName = archiveTabNameForYear_('2026');
  var sheet = findSheetCaseInsensitive_(archiveSs, tabName);
  if (!sheet) {
    sheet = archiveSs.insertSheet(tabName);
    sheet.getRange(1, 1, 1, ARCHIVE_EXTENDED_HEADERS.length).setValues([ARCHIVE_EXTENDED_HEADERS]);
  } else {
    syncMissingHeaders_(sheet, 1, ARCHIVE_EXTENDED_HEADERS);
  }

  var nowIso = new Date().toISOString();
  var actor = String((auditMeta && auditMeta.actorUsername) || 'administrator');

  // Stamp un-migrated added rows as Archived_Final_2026 / CLOSEOUT_SWEEP_2026
  var sweptRows = [];
  var sweptUnmigratedCount = 0;
  for (var i = 0; i < delta.added.length; i++) {
    var r = delta.added[i].fullRow.slice();
    var st = String(r[1] || '').trim();
    if (st !== 'Migrated_To_Live' && st !== 'Closed_In_Old_DB' && st.toLowerCase().indexOf('cancel') === -1) {
      r[1] = 'Archived_Final_2026';
      r[35] = 'CLOSEOUT_SWEEP_2026';
      sweptUnmigratedCount += 1;
    }
    r[38] = nowIso;
    r[37] = computeArchiveRowHash_(r);
    sweptRows.push(r);
  }

  var toUpdate = delta.modified.concat(delta.statusUpdates);
  toUpdate.sort(function (a, b) { return a.rowIndex - b.rowIndex; });
  for (var u = 0; u < toUpdate.length; u++) {
    var ur = toUpdate[u].fullRow.slice();
    var ust = String(ur[1] || '').trim();
    if (ust === 'Migrated' || ust === 'Archived_Database_Gap_2026') {
      ur[1] = 'Archived_Final_2026';
    }
    ur[38] = nowIso;
    ur[37] = computeArchiveRowHash_(ur);
    toUpdate[u].fullRow = ur;
  }

  if (toUpdate.length > 0) {
    var runStart = 0;
    while (runStart < toUpdate.length) {
      var runEnd = runStart;
      while (runEnd + 1 < toUpdate.length && toUpdate[runEnd + 1].rowIndex === toUpdate[runEnd].rowIndex + 1) {
        runEnd += 1;
      }
      var batchVals = [];
      for (var k = runStart; k <= runEnd; k++) batchVals.push(toUpdate[k].fullRow);
      sheet.getRange(toUpdate[runStart].rowIndex, 1, batchVals.length, ARCHIVE_EXTENDED_HEADERS.length).setValues(batchVals);
      runStart = runEnd + 1;
    }
  }

  if (sweptRows.length > 0) {
    var appendStart = Math.max(sheet.getLastRow() + 1, 2);
    var chunkSize = 1500;
    for (var s = 0; s < sweptRows.length; s += chunkSize) {
      var sl = sweptRows.slice(s, s + chunkSize);
      sheet.getRange(appendStart + s, 1, sl.length, ARCHIVE_EXTENDED_HEADERS.length).setValues(sl);
    }
  }

  invalidateCachedTabPayload_(archiveSs.getId(), tabName);

  var finalRowCount = Math.max(0, sheet.getLastRow() - 1);
  var entry = upsertArchiveManifestEntry_(archiveSs, {
    year: '2026',
    tabName: sheet.getName(),
    rowCount: finalRowCount,
    totalAmount: delta.totalAmount,
    totalRfpAmount: delta.totalRfpAmount,
    sourceSummary: 'Closed Out · Swept ' + sweptUnmigratedCount + ' un-migrated + ' + toUpdate.length + ' updated',
    status: 'Closed_Out',
    lastSyncedAt: nowIso,
    lastSyncedBy: actor,
    closeoutAt: nowIso,
    closeoutBy: actor
  });

  var warn = appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'archive_db',
      sheetName: sheet.getName(),
      actionType: 'BATCH_CREATE',
      recordKey: 'ARCHIVE-CLOSEOUT-2026',
      targetRowIndex: 2,
      summary: 'Closed out 2026 migration into Archive_2026: swept ' + sweptUnmigratedCount +
        ' remaining non-migrated rows, updated ' + toUpdate.length + ' rows, sealed Archive_2026 (' + finalRowCount + ' total).',
      beforeObj: { existingCount: delta.existingCount },
      afterObj: entry
    })
  ]);

  var out = {
    closedOut: true,
    year: '2026',
    tabName: sheet.getName(),
    sweptRowsCount: sweptRows.length,
    sweptUnmigratedCount: sweptUnmigratedCount,
    updatedCount: toUpdate.length,
    finalRowCount: finalRowCount,
    manifestEntry: entry
  };
  if (warn) out.auditWarning = warn;
  return out;
}

function setArchiveYearLock_(archiveSs, targetYear, locked, auditMeta) {
  var manifest = readArchiveManifest_(archiveSs);
  var existing = null;
  for (var i = 0; i < manifest.entries.length; i++) {
    if (manifest.entries[i].year === targetYear) {
      existing = manifest.entries[i];
      break;
    }
  }
  if (!existing) {
    throw new Error('Archive_' + targetYear + ' does not exist in _Archive_Manifest yet.');
  }
  var nextStatus = locked ? 'Locked' : (targetYear === '2026' ? 'Active_Moving' : 'Unlocked');
  var actor = String((auditMeta && auditMeta.actorUsername) || 'administrator');
  var updated = upsertArchiveManifestEntry_(archiveSs, {
    year: existing.year,
    tabName: existing.tabName,
    rowCount: existing.rowCount,
    totalAmount: existing.totalAmount,
    totalRfpAmount: existing.totalRfpAmount,
    sourceSummary: existing.sourceSummary,
    status: nextStatus,
    lastSyncedAt: existing.lastSyncedAt || new Date().toISOString(),
    lastSyncedBy: existing.lastSyncedBy || actor,
    closeoutAt: locked ? existing.closeoutAt : '',
    closeoutBy: locked ? existing.closeoutBy : ''
  });

  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'archive_db',
      sheetName: existing.tabName,
      actionType: 'UPDATE',
      recordKey: 'ARCHIVE-LOCK-' + targetYear,
      targetRowIndex: 2,
      summary: (locked ? 'Locked ' : 'Unlocked ') + existing.tabName + ' (' + existing.status + ' -> ' + nextStatus + ').',
      beforeObj: { status: existing.status },
      afterObj: { status: nextStatus }
    })
  ]);

  return { updated: true, manifestEntry: updated };
}

/* ==================== ONLINE PAYMENT DESK & GL_TRACKER (v2.13.0) ==================== */

function generateDeskToken_() {
  var raw = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  return 'odk_' + raw.toLowerCase();
}

function ensureOnlineDeskAccessSheet_(userSs) {
  var sheet = userSs.getSheetByName(ONLINE_DESK_ACCESS_SHEET);
  if (!sheet) {
    sheet = userSs.insertSheet(ONLINE_DESK_ACCESS_SHEET);
    sheet.getRange(1, 1, 1, ONLINE_DESK_ACCESS_HEADERS.length).setValues([ONLINE_DESK_ACCESS_HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    var existing = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getDisplayValues()[0];
    if (!existing[0]) {
      sheet.getRange(1, 1, 1, ONLINE_DESK_ACCESS_HEADERS.length).setValues([ONLINE_DESK_ACCESS_HEADERS]);
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

function listOnlineDeskAccess_(userSs) {
  var sheet = ensureOnlineDeskAccessSheet_(userSs);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var vals = sheet.getRange(2, 1, lastRow - 1, ONLINE_DESK_ACCESS_HEADERS.length).getDisplayValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (!String(r[0] || '').trim() && !String(r[3] || '').trim()) continue;
    out.push({
      rowIndex: i + 2,
      accessId: String(r[0] || '').trim(),
      picName: String(r[1] || '').trim(),
      roleScope: String(r[2] || 'all').trim(),
      token: String(r[3] || '').trim(),
      status: String(r[4] || 'active').trim().toLowerCase(),
      createdAt: String(r[5] || '').trim(),
      createdBy: String(r[6] || '').trim(),
      lastUsedAt: String(r[7] || '').trim(),
      notes: String(r[8] || '').trim()
    });
  }
  return out;
}

function createOnlineDeskAccess_(userSs, body, auditMeta) {
  var picName = String(body.picName || '').trim();
  if (!picName) throw new Error('PIC Name is required.');
  var roleScope = String(body.roleScope || 'all').trim().toLowerCase();
  if (
    roleScope !== 'online_payer' &&
    roleScope !== 'liquidation_gl' &&
    roleScope !== 'accounting_view' &&
    roleScope !== 'all' &&
    roleScope !== 'desk_approvals_gcash'
  ) {
    roleScope = 'all';
  }
  var notes = String(body.notes || '').trim();
  var actor = String((auditMeta && auditMeta.actorUsername) || body.createdBy || 'administrator');
  var nowIso = new Date().toISOString();
  var accessId = 'PIC-' + Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyyMMdd-HHmmss') + '-' + Math.floor(100 + Math.random() * 900);
  var token = generateDeskToken_();
  var sheet = ensureOnlineDeskAccessSheet_(userSs);
  sheet.appendRow([accessId, picName, roleScope, token, 'active', nowIso, actor, '', notes]);
  var newRowIdx = sheet.getLastRow();
  var rec = {
    rowIndex: newRowIdx,
    accessId: accessId,
    picName: picName,
    roleScope: roleScope,
    token: token,
    status: 'active',
    createdAt: nowIso,
    createdBy: actor,
    lastUsedAt: '',
    notes: notes
  };
  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'user_db',
      sheetName: ONLINE_DESK_ACCESS_SHEET,
      actionType: 'CREATE',
      recordKey: accessId,
      targetRowIndex: newRowIdx,
      summary: 'Created Online Payment Desk access for ' + picName + ' (' + roleScope + ')',
      beforeObj: null,
      afterObj: { accessId: accessId, picName: picName, roleScope: roleScope, status: 'active' }
    })
  ]);
  return rec;
}

function updateOnlineDeskAccess_(userSs, body, auditMeta) {
  var accessId = String(body.accessId || '').trim();
  if (!accessId) throw new Error('accessId is required.');
  var sheet = ensureOnlineDeskAccessSheet_(userSs);
  var list = listOnlineDeskAccess_(userSs);
  var target = null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].accessId === accessId) {
      target = list[i];
      break;
    }
  }
  if (!target) throw new Error('Desk access record "' + accessId + '" not found.');
  var nextPicName = body.picName !== undefined ? String(body.picName || '').trim() || target.picName : target.picName;
  var nextScope = body.roleScope !== undefined ? String(body.roleScope || '').trim().toLowerCase() : target.roleScope;
  if (
    nextScope !== 'online_payer' &&
    nextScope !== 'liquidation_gl' &&
    nextScope !== 'accounting_view' &&
    nextScope !== 'all' &&
    nextScope !== 'desk_approvals_gcash'
  ) {
    nextScope = target.roleScope;
  }
  var nextStatus = body.status !== undefined ? String(body.status || '').trim().toLowerCase() : target.status;
  if (nextStatus !== 'active' && nextStatus !== 'revoked') nextStatus = target.status;
  var nextNotes = body.notes !== undefined ? String(body.notes || '').trim() : target.notes;

  sheet.getRange(target.rowIndex, 1, 1, ONLINE_DESK_ACCESS_HEADERS.length).setValues([[
    target.accessId,
    nextPicName,
    nextScope,
    target.token,
    nextStatus,
    target.createdAt,
    target.createdBy,
    target.lastUsedAt,
    nextNotes
  ]]);
  var updated = {
    rowIndex: target.rowIndex,
    accessId: target.accessId,
    picName: nextPicName,
    roleScope: nextScope,
    token: target.token,
    status: nextStatus,
    createdAt: target.createdAt,
    createdBy: target.createdBy,
    lastUsedAt: target.lastUsedAt,
    notes: nextNotes
  };
  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'user_db',
      sheetName: ONLINE_DESK_ACCESS_SHEET,
      actionType: 'UPDATE',
      recordKey: target.accessId,
      targetRowIndex: target.rowIndex,
      summary: 'Updated Online Payment Desk access for ' + nextPicName + ' (status=' + nextStatus + ', scope=' + nextScope + ')',
      beforeObj: { picName: target.picName, roleScope: target.roleScope, status: target.status },
      afterObj: { picName: nextPicName, roleScope: nextScope, status: nextStatus }
    })
  ]);
  return updated;
}

function rotateOnlineDeskAccessToken_(userSs, body, auditMeta) {
  var accessId = String(body.accessId || '').trim();
  if (!accessId) throw new Error('accessId is required.');
  var sheet = ensureOnlineDeskAccessSheet_(userSs);
  var list = listOnlineDeskAccess_(userSs);
  var target = null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].accessId === accessId) {
      target = list[i];
      break;
    }
  }
  if (!target) throw new Error('Desk access record "' + accessId + '" not found.');
  var newToken = generateDeskToken_();
  sheet.getRange(target.rowIndex, 4).setValue(newToken);
  sheet.getRange(target.rowIndex, 5).setValue('active');
  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'user_db',
      sheetName: ONLINE_DESK_ACCESS_SHEET,
      actionType: 'UPDATE',
      recordKey: target.accessId,
      targetRowIndex: target.rowIndex,
      summary: 'Rotated Online Payment Desk token for ' + target.picName,
      beforeObj: { status: target.status },
      afterObj: { status: 'active', tokenRotated: true }
    })
  ]);
  target.token = newToken;
  target.status = 'active';
  return target;
}

function validateOnlineDeskToken_(userSs, rawToken, requiredScopes) {
  var tok = String(rawToken || '').trim();
  if (!tok) {
    throw new Error('Missing Online Payment Desk access token. Please open your personal desk bookmark link.');
  }
  var list = listOnlineDeskAccess_(userSs);
  var match = null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].token === tok) {
      match = list[i];
      break;
    }
  }
  if (!match) {
    throw new Error('Invalid Online Payment Desk link. Please request a valid bookmark from your Administrator.');
  }
  if (match.status !== 'active') {
    throw new Error('This Online Payment Desk link has been revoked. Please contact your Administrator.');
  }
  if (requiredScopes && requiredScopes.length > 0) {
    var allowed = false;
    for (var s = 0; s < requiredScopes.length; s++) {
      if (match.roleScope === requiredScopes[s]) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      throw new Error('Your Online Payment Desk link (' + match.roleScope + ') is not authorized for this action.');
    }
  }
  return match;
}

function ensureGlTrackerSheet_(billingSs) {
  var sheet = billingSs.getSheetByName(GL_TRACKER_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(GL_TRACKER_SHEET);
    sheet.getRange(1, 1, 1, GL_TRACKER_HEADERS.length).setValues([GL_TRACKER_HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    var existing = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getDisplayValues()[0];
    if (!existing[0]) {
      sheet.getRange(1, 1, 1, GL_TRACKER_HEADERS.length).setValues([GL_TRACKER_HEADERS]);
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

function readGlTrackerRows_(billingSs) {
  var sheet = billingSs.getSheetByName(GL_TRACKER_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var cols = Math.min(sheet.getLastColumn(), GL_TRACKER_HEADERS.length);
  var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols).getDisplayValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var rfpKey = String(r[1] || '').trim();
    var glStatus = String(r[3] || '').trim();
    if (!rfpKey && !glStatus) continue;
    out.push({
      rowIndex: i + 2,
      dateChecked: String(r[0] || '').trim(),
      rfpKey: rfpKey,
      glDate: String(r[2] || '').trim(),
      glStatus: glStatus,
      encodedBy: String(r[4] || '').trim()
    });
  }
  return out;
}

function appendGlTrackerRows_(billingSs, rows, auditMeta) {
  var sheet = ensureGlTrackerSheet_(billingSs);
  if (!Array.isArray(rows) || rows.length === 0) return { appended: 0, skippedDuplicates: 0 };

  var existing = readGlTrackerRows_(billingSs);
  var seen = {};
  for (var e = 0; e < existing.length; e++) {
    var ek = [
      existing[e].rfpKey.toLowerCase(),
      existing[e].glDate.toLowerCase(),
      existing[e].glStatus.toLowerCase()
    ].join('|');
    seen[ek] = true;
  }

  var toAppend = [];
  var skipped = 0;
  for (var i = 0; i < rows.length; i++) {
    var item = rows[i] || {};
    var dateChecked = String(item.dateChecked || '').trim();
    var rfpKey = String(item.rfpKey || '').trim();
    var glDate = String(item.glDate || '').trim();
    var glStatus = String(item.glStatus || '').trim();
    var encodedBy = String(item.encodedBy || (auditMeta && auditMeta.actorUsername) || '').trim();
    if (!rfpKey || !glStatus) continue;
    var dk = [rfpKey.toLowerCase(), glDate.toLowerCase(), glStatus.toLowerCase()].join('|');
    if (seen[dk]) {
      skipped += 1;
      continue;
    }
    seen[dk] = true;
    toAppend.push([dateChecked, rfpKey, glDate, glStatus, encodedBy]);
  }

  if (toAppend.length > 0) {
    var startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, toAppend.length, GL_TRACKER_HEADERS.length).setValues(toAppend);
    invalidateCachedTabPayload_(billingSs.getId(), GL_TRACKER_SHEET);
    appendAuditLogsSafe_([
      buildAuditEntry_({
        auditMeta: auditMeta,
        dbScope: 'billing_db',
        sheetName: GL_TRACKER_SHEET,
        actionType: 'CREATE',
        recordKey: toAppend.length === 1 ? toAppend[0][1] : ('GL_BATCH_' + toAppend.length),
        targetRowIndex: startRow,
        summary: (auditMeta && auditMeta.summary) || ('Logged ' + toAppend.length + ' GL_Tracker milestone row(s)'),
        beforeObj: null,
        afterObj: { appended: toAppend.length, sample: toAppend[0] }
      })
    ]);
  }
  return { appended: toAppend.length, skippedDuplicates: skipped };
}

function ensureOnlineBorrowedSheet_(billingSs) {
  var sheet = billingSs.getSheetByName(ONLINE_BORROWED_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(ONLINE_BORROWED_SHEET);
    sheet.getRange(1, 1, 1, ONLINE_BORROWED_HEADERS.length).setValues([ONLINE_BORROWED_HEADERS]);
    sheet.getRange(1, 1, 1, ONLINE_BORROWED_HEADERS.length)
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    sheet.getRange(2, 6, 999, 1).setNumberFormat('#,##0.00');
    sheet.getRange(2, 8, 999, 1).setNumberFormat('#,##0.00');
  } else {
    var existing = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getDisplayValues()[0];
    if (!existing[0]) {
      sheet.getRange(1, 1, 1, ONLINE_BORROWED_HEADERS.length).setValues([ONLINE_BORROWED_HEADERS]);
      sheet.getRange(1, 1, 1, ONLINE_BORROWED_HEADERS.length)
        .setFontWeight('bold')
        .setBackground('#1e293b')
        .setFontColor('#ffffff');
      sheet.setFrozenRows(1);
    } else {
      syncMissingHeaders_(sheet, 1, ONLINE_BORROWED_HEADERS);
    }
  }
  return sheet;
}

function readOnlineBorrowedRows_(billingSs) {
  var sheet = ensureOnlineBorrowedSheet_(billingSs);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var lastCol = Math.max(sheet.getLastColumn(), ONLINE_BORROWED_HEADERS.length);
  var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var hMap = {};
  for (var h = 0; h < headers.length; h++) {
    var norm = String(headers[h] || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (norm) hMap[norm] = h;
  }
  function pick(row, aliases, fallbackIdx) {
    for (var a = 0; a < aliases.length; a++) {
      var k = String(aliases[a]).toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (hMap[k] !== undefined) return String(row[hMap[k]] || '').trim();
    }
    return fallbackIdx >= 0 && fallbackIdx < row.length ? String(row[fallbackIdx] || '').trim() : '';
  }

  var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, lastCol).getDisplayValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var borrower = pick(r, ['Borrower', 'Name', 'Person'], 2);
    var purpose = pick(r, ['Purpose', 'Description', 'Particulars'], 4);
    var amount = pick(r, ['Amount', 'Borrowed Amount'], 5);
    var borrowId = pick(r, ['Borrow ID', 'BorrowID', 'ID'], 0);
    if (!borrowId && !borrower && !purpose && !amount) continue;
    out.push({
      rowIndex: i + 2,
      borrowId: borrowId || ('BRW-ROW-' + (i + 2)),
      dateBorrowed: pick(r, ['Date Borrowed', 'Date'], 1),
      borrower: borrower,
      sourceFund: pick(r, ['Source Fund', 'Fund', 'Account'], 3),
      purpose: purpose,
      amount: amount,
      status: pick(r, ['Status'], 6) || 'Borrowed',
      amountReturned: pick(r, ['Amount Returned', 'Returned Amount'], 7),
      dateReturned: pick(r, ['Date Returned', 'Return Date'], 8),
      reference: pick(r, ['Reference / Proof', 'Reference', 'Proof', 'Ref'], 9),
      remarks: pick(r, ['Remarks', 'Notes'], 10),
      createdBy: pick(r, ['Created By', 'Encoded By'], 11),
      updatedAt: pick(r, ['Updated At'], 12)
    });
  }
  return out;
}

function saveOnlineBorrowedRow_(billingSs, rec, auditMeta) {
  var sheet = ensureOnlineBorrowedSheet_(billingSs);
  var r = rec || {};
  var rowIndex = Number(r.rowIndex || 0);
  var nowIso = new Date().toISOString();
  var actor = String((auditMeta && auditMeta.actorUsername) || r.createdBy || '').trim();
  var tsTag = Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyyMMdd-HHmmss');
  var borrowId = String(r.borrowId || '').trim() || ('BRW-' + tsTag);
  var amtNum = Number(String(r.amount || '0').replace(/[^0-9.-]/g, ''));
  if (!isFinite(amtNum)) amtNum = 0;
  var retNum = r.amountReturned !== undefined && String(r.amountReturned).trim() !== ''
    ? Number(String(r.amountReturned).replace(/[^0-9.-]/g, ''))
    : 0;
  if (!isFinite(retNum)) retNum = 0;

  var statusVal = String(r.status || '').trim();
  if (!statusVal) {
    if (retNum >= amtNum && amtNum > 0) statusVal = 'Returned';
    else if (retNum > 0) statusVal = 'Partial';
    else statusVal = 'Borrowed';
  }

  var rowValues = [
    borrowId,
    String(r.dateBorrowed || '').trim(),
    String(r.borrower || '').trim(),
    String(r.sourceFund || '').trim(),
    String(r.purpose || '').trim(),
    amtNum,
    statusVal,
    retNum > 0 ? retNum : '',
    String(r.dateReturned || '').trim(),
    String(r.reference || '').trim(),
    String(r.remarks || '').trim(),
    String(r.createdBy || actor).trim(),
    nowIso
  ];

  var actionType = 'CREATE';
  var targetRow = sheet.getLastRow() + 1;
  var beforeObj = null;
  if (rowIndex >= 2 && rowIndex <= sheet.getLastRow()) {
    actionType = 'UPDATE';
    targetRow = rowIndex;
    var prevVals = sheet.getRange(targetRow, 1, 1, ONLINE_BORROWED_HEADERS.length).getDisplayValues()[0];
    beforeObj = {};
    for (var bi = 0; bi < ONLINE_BORROWED_HEADERS.length; bi++) {
      beforeObj[ONLINE_BORROWED_HEADERS[bi]] = prevVals[bi];
    }
    if (!rowValues[11] && prevVals[11]) rowValues[11] = prevVals[11];
  }

  sheet.getRange(targetRow, 1, 1, ONLINE_BORROWED_HEADERS.length).setValues([rowValues]);
  sheet.getRange(targetRow, 6).setNumberFormat('#,##0.00');
  sheet.getRange(targetRow, 8).setNumberFormat('#,##0.00');
  invalidateCachedTabPayload_(billingSs.getId(), ONLINE_BORROWED_SHEET);

  var afterObj = {};
  for (var ai = 0; ai < ONLINE_BORROWED_HEADERS.length; ai++) {
    afterObj[ONLINE_BORROWED_HEADERS[ai]] = rowValues[ai];
  }
  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'billing_db',
      sheetName: ONLINE_BORROWED_SHEET,
      actionType: actionType,
      recordKey: borrowId,
      targetRowIndex: targetRow,
      summary: (auditMeta && auditMeta.summary) ||
        ((actionType === 'CREATE' ? 'Logged' : 'Updated') + ' Online_Borrowed entry ' + borrowId + ' (' + rowValues[2] + ')'),
      beforeObj: beforeObj,
      afterObj: afterObj
    })
  ]);

  return {
    rowIndex: targetRow,
    borrowId: borrowId,
    status: statusVal
  };
}

function deleteOnlineBorrowedRow_(billingSs, rowIndex, expectedBorrowId, auditMeta) {
  var sheet = ensureOnlineBorrowedSheet_(billingSs);
  var targetRow = Number(rowIndex || 0);
  if (targetRow < 2 || targetRow > sheet.getLastRow()) {
    throw new Error('Invalid Online_Borrowed rowIndex: ' + targetRow);
  }
  var prevVals = sheet.getRange(targetRow, 1, 1, ONLINE_BORROWED_HEADERS.length).getDisplayValues()[0];
  var actualId = String(prevVals[0] || '').trim();
  if (expectedBorrowId && actualId && actualId.toLowerCase() !== String(expectedBorrowId).trim().toLowerCase()) {
    throw new Error('Row mismatch on Online_Borrowed delete: expected ' + expectedBorrowId + ', found ' + actualId);
  }
  var beforeObj = {};
  for (var bi = 0; bi < ONLINE_BORROWED_HEADERS.length; bi++) {
    beforeObj[ONLINE_BORROWED_HEADERS[bi]] = prevVals[bi];
  }
  sheet.deleteRow(targetRow);
  invalidateCachedTabPayload_(billingSs.getId(), ONLINE_BORROWED_SHEET);
  appendAuditLogsSafe_([
    buildAuditEntry_({
      auditMeta: auditMeta,
      dbScope: 'billing_db',
      sheetName: ONLINE_BORROWED_SHEET,
      actionType: 'DELETE',
      recordKey: actualId || ('Row #' + targetRow),
      targetRowIndex: targetRow,
      summary: (auditMeta && auditMeta.summary) || ('Deleted Online_Borrowed entry ' + (actualId || ('Row #' + targetRow))),
      beforeObj: beforeObj,
      afterObj: null
    })
  ]);
  return { deletedRowIndex: targetRow, borrowId: actualId };
}

function handleOnlineDeskAction_(userSs, billingSs, action, body) {
  var token = String(body.token || '').trim();
  switch (action) {
    case 'deskReadWorkspace': {
      var pic = validateOnlineDeskToken_(userSs, token, null);
      // Opportunistically stamp last_used_at without failing read
      try {
        var accSheet = ensureOnlineDeskAccessSheet_(userSs);
        accSheet.getRange(pic.rowIndex, 8).setValue(new Date().toISOString());
      } catch (_) {}

      // Strictly scoped read: ONLY Online_Payment, Online_Replenishment, GL_Tracker, RFP_Request, SOA (for scan links/details), LUT_Accnts (for Alt Account No / CAN search)
      var deskTabNames = ['Online_Payment', 'Online_Replenishment', 'RFP_Request', 'SOA', 'LUT_Accnts'];
      var tabs = {};
      for (var ti = 0; ti < deskTabNames.length; ti++) {
        var tName = deskTabNames[ti];
        try {
          var wantLinks = tName === 'Online_Payment' || tName === 'SOA';
          tabs[tName] = readOperationalSheet_(billingSs, tName, 0, 0, 0, wantLinks);
        } catch (_) {
          tabs[tName] = { sheetName: tName, headers: [], rows: [] };
        }
      }
      var glRows = readGlTrackerRows_(billingSs);
      var borrowedRows = readOnlineBorrowedRows_(billingSs);

      return jsonResponse_({
        ok: true,
        data: {
          loadedAt: new Date().toISOString(),
          pic: {
            accessId: pic.accessId,
            picName: pic.picName,
            roleScope: pic.roleScope
          },
          tables: tabs,
          glTrackerRows: glRows,
          borrowedRows: borrowedRows
        }
      });
    }

    case 'deskReadApprovals': {
      var apprPic = validateOnlineDeskToken_(userSs, token, ['desk_approvals_gcash']);
      var apprData = readApprovalRequests_(billingSs);
      return jsonResponse_({
        ok: true,
        data: {
          pic: { accessId: apprPic.accessId, picName: apprPic.picName, roleScope: apprPic.roleScope },
          headers: apprData.headers,
          rows: apprData.rows
        }
      });
    }

    case 'deskReadGcashLedger': {
      var gcashPic = validateOnlineDeskToken_(userSs, token, ['desk_approvals_gcash', 'all']);
      var gcashData = readGcashLedgerWorkspace_(billingSs);
      gcashData.pic = { accessId: gcashPic.accessId, picName: gcashPic.picName, roleScope: gcashPic.roleScope };
      return jsonResponse_({ ok: true, data: gcashData });
    }

    case 'deskTagSoaLoss': {
      var lossPic = validateOnlineDeskToken_(userSs, token, ['desk_approvals_gcash', 'all']);
      var lossSoaRowIndex = Number(body.soaRowIndex || 0);
      var lossSoaId = String(body.soaId || '').trim();
      var markAsLoss = Boolean(body.isLoss);
      var lossReason = String(body.lossReason || '').trim();
      var lossSourceFund = String(body.lossSourceFund || '').trim();
      var lossDate = String(body.lossDate || '').trim();
      if (lossSoaRowIndex < 2 && !lossSoaId) {
        throw new Error('SOA rowIndex or soaId is required to tag/untag Loss.');
      }
      var soaSheetLoss = findSheetCaseInsensitive_(billingSs, 'SOA');
      if (!soaSheetLoss) throw new Error('SOA sheet not found.');
      syncMissingHeaders_(soaSheetLoss, 1, ['Loss Status', 'Loss Date', 'Loss Reason', 'Loss Source Fund', 'Loss By']);
      if (lossSoaRowIndex < 2 && lossSoaId) {
        var soaAll = readOperationalSheet_(billingSs, 'SOA', 1, 0, 0, false);
        var sidIdx = -1;
        for (var si = 0; si < soaAll.headers.length; si++) {
          var hn = normalizePhase2Header_(soaAll.headers[si]);
          if (hn === 'soaid' || hn === 'requestid') { sidIdx = si; break; }
        }
        for (var sr = 0; sr < soaAll.rows.length; sr++) {
          if (sidIdx >= 0 && String(soaAll.rows[sr].values[sidIdx] || '').trim().toLowerCase() === lossSoaId.toLowerCase()) {
            lossSoaRowIndex = soaAll.rows[sr].rowIndex;
            break;
          }
        }
      }
      if (lossSoaRowIndex < 2) throw new Error('Matching SOA row not found for ' + lossSoaId);

      var todayLossIso = lossDate || Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyy-MM-dd');
      var isManualLossSoa = /^soa-loss-/i.test(lossSoaId);
      var soaLossRec = markAsLoss
        ? {
            'Loss Status': 'Loss',
            'Loss Date': todayLossIso,
            'Loss Reason': lossReason || 'Tagged as Loss',
            'Loss Source Fund': lossSourceFund,
            'Loss By': 'PIC:' + lossPic.picName
          }
        : isManualLossSoa
        ? {
            'Loss Status': 'Reversed',
            'Type': 'Cancelled',
            'Loss Reason': lossReason || ('Reversed by PIC:' + lossPic.picName)
          }
        : {
            'Loss Status': '',
            'Loss Date': '',
            'Loss Reason': '',
            'Loss Source Fund': '',
            'Loss By': ''
          };
      var soaLossRes = updateOperationalRow_(
        billingSs,
        'SOA',
        lossSoaRowIndex,
        soaLossRec,
        1,
        lossSoaId ? 'SOA ID' : '',
        lossSoaId
      );
      invalidateCachedTabPayload_(billingSs.getId(), 'SOA');

      // Also sync Online_Payment row if provided
      var opLossRowIndex = Number(body.onlinePaymentRowIndex || 0);
      var restoreOpStatus = String(body.restoreOnlineStatus || '').trim();
      if (opLossRowIndex >= 2) {
        updateOperationalRow_(
          billingSs,
          'Online_Payment',
          opLossRowIndex,
          { 'Status': markAsLoss ? 'Tagged as Loss' : (restoreOpStatus || 'Queued') },
          1,
          '',
          ''
        );
        invalidateCachedTabPayload_(billingSs.getId(), 'Online_Payment');
      }

      appendAuditLogsSafe_(userSs, [
        buildAuditEntry_({
          auditMeta: {
            actorUsername: 'PIC:' + lossPic.picName,
            moduleSource: 'Online Payment Desk · Losses',
            actionType: 'UPDATE',
            summary: (markAsLoss ? 'Tagged as Loss: ' : 'Reversed/Restored Loss: ') + (lossSoaId || ('Row #' + lossSoaRowIndex))
          },
          dbScope: 'billing_db',
          sheetName: 'SOA',
          actionType: 'UPDATE',
          recordKey: lossSoaId || ('Row #' + lossSoaRowIndex),
          targetRowIndex: lossSoaRowIndex,
          batchId: 'DESK-LOSS-' + Date.now(),
          summary: (markAsLoss ? 'Tagged as Loss' : 'Reversed/Restored Loss') + (lossReason ? ' (' + lossReason + ')' : ''),
          beforeObj: soaLossRes && soaLossRes.beforeObj,
          afterObj: soaLossRes && soaLossRes.afterObj
        })
      ]);
      return jsonResponse_({ ok: true, data: { soaRowIndex: lossSoaRowIndex, isLoss: markAsLoss } });
    }

    case 'deskAddManualLoss': {
      var addLossPic = validateOnlineDeskToken_(userSs, token, ['desk_approvals_gcash', 'all']);
      var mAmt = Number(body.amount || 0);
      if (!(mAmt > 0)) throw new Error('Manual loss amount must be greater than 0.');
      var mType = String(body.type || 'Penalties').trim() || 'Penalties';
      var mDate = String(body.lossDate || '').trim() || Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyy-MM-dd');
      var mYear = mDate.slice(0, 4);
      var monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
      var mMonthIdx = parseInt(mDate.slice(5, 7), 10) - 1;
      var mMonth = (mMonthIdx >= 0 && mMonthIdx < 12) ? monthNames[mMonthIdx] : '';
      var mSoaSheet = findSheetCaseInsensitive_(billingSs, 'SOA');
      if (!mSoaSheet) throw new Error('SOA sheet not found.');
      syncMissingHeaders_(mSoaSheet, 1, ['Loss Status', 'Loss Date', 'Loss Reason', 'Loss Source Fund', 'Loss By']);
      var mSoaId = 'SOA-LOSS-' + Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyyMMddHHmmss') + '-' + Math.floor(10 + Math.random() * 89);
      var mRec = {
        'SOA ID': mSoaId,
        'Type': mType,
        'Year': mYear,
        'Month': mMonth,
        'Account No': String(body.accountNo || 'MANUAL-LOSS').trim() || 'MANUAL-LOSS',
        'Payee': String(body.payee || '').trim(),
        'Developer': String(body.developer || '').trim(),
        'Due Date': mDate,
        'Current Due': mAmt.toFixed(2),
        'Total Due': mAmt.toFixed(2),
        'Is One-Off': 'Yes',
        'Loss Status': 'Loss',
        'Loss Date': mDate,
        'Loss Reason': String(body.lossReason || '').trim() || 'Manual Loss',
        'Loss Source Fund': String(body.lossSourceFund || '').trim(),
        'Loss By': 'PIC:' + addLossPic.picName
      };
      var mRes = batchAppendOperationalRows_(billingSs, 'SOA', null, [mRec], 1);
      invalidateCachedTabPayload_(billingSs.getId(), 'SOA');
      appendAuditLogsSafe_(userSs, [
        buildAuditEntry_({
          auditMeta: {
            actorUsername: 'PIC:' + addLossPic.picName,
            moduleSource: 'Online Payment Desk · Losses',
            actionType: 'CREATE',
            summary: 'Added Manual Loss ' + mSoaId + ' (' + mType + ' ₱' + mAmt.toFixed(2) + ')'
          },
          dbScope: 'billing_db',
          sheetName: 'SOA',
          actionType: 'CREATE',
          recordKey: mSoaId,
          targetRowIndex: (mRes && mRes.startRow) || 2,
          batchId: 'DESK-LOSS-' + Date.now(),
          summary: 'Manual Loss: ' + mType + ' ₱' + mAmt.toFixed(2),
          beforeObj: null,
          afterObj: mRec
        })
      ]);
      return jsonResponse_({ ok: true, data: { soaId: mSoaId, rowIndex: (mRes && mRes.startRow) || 2 } });
    }

    case 'deskMarkPaidOnline': {
      var payer = validateOnlineDeskToken_(userSs, token, ['online_payer', 'all', 'desk_approvals_gcash']);
      var items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0) throw new Error('Select at least one Online Payment row to mark paid.');

      // Ensure additive native payment headers exist on Online_Payment (Phase 2A: unified Source Fund)
      var opSheetForDesk = findSheetCaseInsensitive_(billingSs, 'Online_Payment');
      var opHasLegacyChannelCol = false;
      if (opSheetForDesk) {
        syncMissingHeaders_(opSheetForDesk, 1, ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS);
        var opDeskLastCol = opSheetForDesk.getLastColumn();
        if (opDeskLastCol > 0) {
          var opDeskHeaders = opSheetForDesk.getRange(1, 1, 1, opDeskLastCol).getDisplayValues()[0];
          for (var dhi = 0; dhi < opDeskHeaders.length; dhi++) {
            if (normalizePhase2Header_(opDeskHeaders[dhi]) === 'channelsourcefund') {
              opHasLegacyChannelCol = true;
              break;
            }
          }
        }
      }

      var updates = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        var rowIndex = Number(it.rowIndex || 0);
        if (rowIndex < 2) continue;
        var unifiedSourceFund = String(it.sourceFund || it.channelSourceFund || '').trim();
        var rowRec = {
          'Status': String(it.status || 'Paid Online').trim() || 'Paid Online',
          'Payment Date': String(it.paymentDate || '').trim(),
          'Actual Amount Paid': it.actualAmountPaid !== undefined && it.actualAmountPaid !== '' ? it.actualAmountPaid : '',
          'Transaction Fee': it.transactionFee !== undefined && it.transactionFee !== '' ? it.transactionFee : '',
          'Transfer Fee': it.transferFee !== undefined && it.transferFee !== '' ? it.transferFee : '',
          'Source Fund': unifiedSourceFund,
          'Payment Ref / OR': String(it.paymentRef || '').trim(),
          'Paid By': payer.picName,
          'Payment Remarks': String(it.paymentRemarks || '').trim()
        };
        if (opHasLegacyChannelCol) {
          rowRec['Channel / Source Fund'] = unifiedSourceFund;
        }
        if (it.coveredPeriods) {
          rowRec['CoveredPeriods'] = String(it.coveredPeriods).trim();
        }
        if (it.partialPaymentsJson !== undefined) {
          rowRec['Partial Payments JSON'] = String(it.partialPaymentsJson || '').trim();
        }
        updates.push({
          rowIndex: rowIndex,
          expectedKeyColumn: it.soaId ? 'SOA ID' : '',
          expectedKeyValue: String(it.soaId || ''),
          recordKey: String(it.soaId || it.accountNo || ('Row #' + rowIndex)),
          summary: String(it.summary || ('Marked Paid Online via Online Payment Desk (' + payer.picName + ')')),
          record: rowRec
        });
      }
      if (updates.length === 0) throw new Error('No valid Online_Payment row indices provided.');

      var auditMetaPaid = {
        actorUsername: 'PIC:' + payer.picName,
        moduleSource: 'Online Payment Desk',
        actionType: 'UPDATE',
        summary: 'Marked ' + updates.length + ' bill(s) Paid Online by ' + payer.picName
      };
      var batchRes = batchUpdateOperationalRows_(billingSs, 'Online_Payment', updates, 1);
      invalidateCachedTabPayload_(billingSs.getId(), 'Online_Payment');
      var auditEntries = [];
      var batchId = 'DESK-PAID-' + Date.now();
      var batchAuditItems = batchRes._auditItems || batchRes.items || [];
      for (var bi = 0; bi < batchAuditItems.length; bi++) {
        var bItem = batchAuditItems[bi];
        auditEntries.push(
          buildAuditEntry_({
            auditMeta: auditMetaPaid,
            dbScope: 'billing_db',
            sheetName: 'Online_Payment',
            actionType: 'UPDATE',
            recordKey: bItem.recordKey || ('Row #' + bItem.rowIndex),
            targetRowIndex: bItem.rowIndex,
            batchId: batchId,
            summary: bItem.summary || auditMetaPaid.summary,
            beforeObj: bItem.beforeObj,
            afterObj: bItem.afterObj
          })
        );
      }

      // Optional auto-generated separate SOA entries for specified add-on fees (Transaction Fee, Transfer Fee, Surcharge, Penalties, etc.)
      var addOnFees = Array.isArray(body.addOnFees) ? body.addOnFees : [];
      var createdFeeSoas = 0;
      if (addOnFees.length > 0) {
        var feeRecords = [];
        var tsTag = Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyyMMddHHmmss');
        for (var fi = 0; fi < addOnFees.length; fi++) {
          var fee = addOnFees[fi] || {};
          var fAmt = Number(fee.amount || 0);
          var fType = String(fee.type || '').trim();
          var fAcc = String(fee.accountNo || '').trim();
          if (!fType || !fAcc || !(fAmt > 0)) continue;
          var feeSoaId = 'SOA-FEE-' + tsTag + '-' + (fi + 1);
          feeRecords.push({
            'SOA ID': feeSoaId,
            'Type': fType,
            'Year': String(fee.year || '').trim(),
            'Month': String(fee.month || '').trim(),
            'Account No': fAcc,
            'Payee': String(fee.payee || '').trim(),
            'Developer': String(fee.developer || '').trim(),
            'Link': String(fee.link || '').trim(),
            'Due Date': String(fee.dueDate || '').trim(),
            'Current Due': fAmt,
            'Total Due': fAmt
          });
        }
        if (feeRecords.length > 0) {
          var feeAppendRes = batchAppendOperationalRows_(billingSs, 'SOA', null, feeRecords, 1);
          invalidateCachedTabPayload_(billingSs.getId(), 'SOA');
          createdFeeSoas = feeRecords.length;
          auditEntries.push(
            buildAuditEntry_({
              auditMeta: auditMetaPaid,
              dbScope: 'billing_db',
              sheetName: 'SOA',
              actionType: 'CREATE',
              recordKey: feeRecords[0]['SOA ID'],
              targetRowIndex: (feeAppendRes && feeAppendRes.startRow) || 2,
              batchId: batchId,
              summary: 'Auto-created ' + feeRecords.length + ' add-on fee SOA row(s) via Online Payment Desk (' + payer.picName + ')',
              beforeObj: null,
              afterObj: { count: feeRecords.length, types: feeRecords.map(function (r) { return r['Type']; }) }
            })
          );
        }
      }

      appendAuditLogsSafe_(auditEntries);
      return jsonResponse_({
        ok: true,
        data: {
          updatedCount: updates.length,
          createdFeeSoas: createdFeeSoas,
          picName: payer.picName
        }
      });
    }

    case 'deskLogGlStatus': {
      var glPic = validateOnlineDeskToken_(userSs, token, ['liquidation_gl', 'all', 'desk_approvals_gcash']);
      var rfpKey = String(body.rfpKey || '').trim();
      var glStatus = String(body.glStatus || '').trim();
      if (!rfpKey || !glStatus) throw new Error('RFP Key and GL Status are required.');
      var dateChecked = String(body.dateChecked || '').trim() || Utilities.formatDate(new Date(), 'Asia/Manila', 'M/d/yyyy');
      var glDate = String(body.glDate || '').trim() || dateChecked;
      var resGl = appendGlTrackerRows_(
        billingSs,
        [{ dateChecked: dateChecked, rfpKey: rfpKey, glDate: glDate, glStatus: glStatus, encodedBy: glPic.picName }],
        {
          actorUsername: 'PIC:' + glPic.picName,
          moduleSource: 'Online Payment Desk (GL Tracker)',
          actionType: 'CREATE',
          summary: 'Logged GL Status "' + glStatus + '" for ' + rfpKey + ' (GL Date: ' + glDate + ')'
        }
      );
      return jsonResponse_({ ok: true, data: resGl });
    }

    case 'deskTagReplenished': {
      var liqPic = validateOnlineDeskToken_(userSs, token, ['liquidation_gl', 'all', 'desk_approvals_gcash']);
      var rawList = Array.isArray(body.records)
        ? body.records
        : [body.record || body];
      var repItems = [];
      for (var ri = 0; ri < rawList.length; ri++) {
        var liqPayload = rawList[ri] || {};
        var rk = String(liqPayload.rfpKey || liqPayload.RfpKey || '').trim();
        if (!rk) continue;
        var nextRepStatus = String(liqPayload.replenishmentStatus || 'Replenished').trim();
        var isRevert = /for\s*replenish|pending/i.test(nextRepStatus);
        repItems.push({
          RfpKey: rk,
          Developer: String(liqPayload.developer || '').trim(),
          'RFP No': String(liqPayload.rfpNo || '').trim(),
          'RFP Date': String(liqPayload.rfpDate || '').trim(),
          AccountCount: Number(liqPayload.accountCount || 0),
          CoveredLines: String(liqPayload.coveredLines || ''),
          RfpTotalAmount: Number(liqPayload.rfpTotalAmount || 0),
          OnlinePaidPrincipal: Number(liqPayload.onlinePaidPrincipal || 0),
          OnlinePaidFees: Number(liqPayload.onlinePaidFees || 0),
          VarianceAmount: Number(liqPayload.varianceAmount || 0),
          CheckStatus: String(liqPayload.checkStatus || 'VERIFIED'),
          ReplenishmentStatus: isRevert ? 'For Replenishment' : 'Replenished',
          DateReplenished: isRevert ? '' : String(liqPayload.dateReplenished || '').trim(),
          ExpectedDate: String(liqPayload.expectedDate || '').trim(),
          SyncSource: 'Online Payment Desk (' + liqPic.picName + ')',
          Remarks: String(liqPayload.remarks || '').trim(),
          SourceFund: String(liqPayload.sourceFund || '').trim()
        });
      }
      if (repItems.length === 0) {
        throw new Error('At least one valid RFP Key (Developer-RFPNo) is required to tag replenishment.');
      }
      var isBatchRevert = repItems.every(function (x) { return x.ReplenishmentStatus === 'For Replenishment'; });
      var repRes = upsertOnlineReplenishment_(
        billingSs,
        { items: repItems },
        {
          actorUsername: 'PIC:' + liqPic.picName,
          moduleSource: 'Online Payment Desk (Liquidation)',
          actionType: 'UPDATE',
          recordKey: repItems.length === 1 ? repItems[0].RfpKey : ('BATCH_REPL_' + repItems.length),
          summary: (isBatchRevert ? 'Reverted ' : 'Tagged ') + repItems.length + ' RFP(s) ' + (isBatchRevert ? 'to For Replenishment' : 'Replenished') + ' by ' + liqPic.picName
        }
      );
      return jsonResponse_({ ok: true, data: repRes });
    }

    case 'deskSaveBorrowed': {
      var brwPic = validateOnlineDeskToken_(userSs, token, ['online_payer', 'liquidation_gl', 'all', 'desk_approvals_gcash']);
      var brwRes = saveOnlineBorrowedRow_(billingSs, body.record || body, {
        actorUsername: 'PIC:' + brwPic.picName,
        moduleSource: 'Online Payment Desk (Borrowed)',
        summary: String(body.summary || ('Saved Borrowed entry via Online Payment Desk (' + brwPic.picName + ')'))
      });
      return jsonResponse_({ ok: true, data: brwRes });
    }

    case 'deskDeleteBorrowed': {
      var delPic = validateOnlineDeskToken_(userSs, token, ['online_payer', 'liquidation_gl', 'all', 'desk_approvals_gcash']);
      var delRes = deleteOnlineBorrowedRow_(
        billingSs,
        Number(body.rowIndex || 0),
        String(body.borrowId || ''),
        {
          actorUsername: 'PIC:' + delPic.picName,
          moduleSource: 'Online Payment Desk (Borrowed)',
          summary: String(body.summary || ('Deleted Borrowed entry via Online Payment Desk (' + delPic.picName + ')'))
        }
      );
      return jsonResponse_({ ok: true, data: delRes });
    }

    default:
      throw new Error('Unsupported Online Payment Desk action: ' + action);
  }
}

/* ==================== APPROVAL REQUESTS QUEUE (v2.15.0) ==================== */

function ensureApprovalRequestsSheet_(billingSs) {
  var sheet = billingSs.getSheetByName(APPROVAL_REQUESTS_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(APPROVAL_REQUESTS_SHEET);
    sheet.getRange(1, 1, 1, APPROVAL_REQUESTS_HEADERS.length).setValues([APPROVAL_REQUESTS_HEADERS]);
    sheet.getRange(1, 1, 1, APPROVAL_REQUESTS_HEADERS.length)
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    return sheet;
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, APPROVAL_REQUESTS_HEADERS.length).setValues([APPROVAL_REQUESTS_HEADERS]);
    sheet.getRange(1, 1, 1, APPROVAL_REQUESTS_HEADERS.length)
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  } else {
    syncMissingHeaders_(sheet, 1, APPROVAL_REQUESTS_HEADERS);
  }
  return sheet;
}

function readApprovalRequests_(billingSs) {
  var sheet = ensureApprovalRequestsSheet_(billingSs);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { headers: APPROVAL_REQUESTS_HEADERS, rows: [] };
  }
  var lastCol = Math.max(sheet.getLastColumn(), APPROVAL_REQUESTS_HEADERS.length);
  var values = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  var headers = values[0].map(function(h) { return String(h || '').trim(); });
  var idxMap = {};
  for (var c = 0; c < headers.length; c++) {
    if (headers[c]) idxMap[headers[c]] = c;
  }
  function getVal(row, name) {
    var i = idxMap[name];
    return i === undefined ? '' : String(row[i] || '').trim();
  }
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var approvalId = getVal(row, 'Approval ID');
    if (!approvalId) continue;
    rows.push({
      rowIndex: r + 1,
      approvalId: approvalId,
      requestType: getVal(row, 'Request Type'),
      status: getVal(row, 'Status') || 'Pending',
      targetLabel: getVal(row, 'Target Label'),
      targetKey: getVal(row, 'Target Key'),
      summary: getVal(row, 'Summary'),
      reason: getVal(row, 'Reason'),
      diffJson: getVal(row, 'Diff JSON'),
      payloadJson: getVal(row, 'Payload JSON'),
      requestedBy: getVal(row, 'Requested By'),
      requestedByName: getVal(row, 'Requested By Name'),
      requestedAt: getVal(row, 'Requested At'),
      reviewedBy: getVal(row, 'Reviewed By'),
      reviewedAt: getVal(row, 'Reviewed At'),
      reviewerRemarks: getVal(row, 'Reviewer Remarks')
    });
  }
  rows.reverse();
  return { headers: headers, rows: rows };
}

function createApprovalRequest_(billingSs, req, auditMeta) {
  var sheet = ensureApprovalRequestsSheet_(billingSs);
  var nowIso = new Date().toISOString();
  var rand = Math.floor(1000 + Math.random() * 9000);
  var approvalId = String(req.approvalId || '').trim() || ('APR-' + nowIso.slice(0, 10).replace(/-/g, '') + '-' + rand);
  var requestType = String(req.requestType || '').trim();
  var targetLabel = String(req.targetLabel || '').trim();
  var targetKey = String(req.targetKey || '').trim();
  var summary = String(req.summary || '').trim();
  var reason = String(req.reason || '').trim();
  var diffJson = typeof req.diffJson === 'string' ? req.diffJson : JSON.stringify(req.diffJson || []);
  var payloadJson = typeof req.payloadJson === 'string' ? req.payloadJson : JSON.stringify(req.payloadJson || {});
  var requestedBy = String(req.requestedBy || (auditMeta && auditMeta.actorUsername) || '').trim();
  var requestedByName = String(req.requestedByName || requestedBy).trim();
  var requestedAt = String(req.requestedAt || nowIso).trim();

  if (!requestType) throw new Error('Approval requestType is required.');
  if (!targetKey) throw new Error('Approval targetKey is required.');

  var rowValues = [
    approvalId,
    requestType,
    'Pending',
    targetLabel,
    targetKey,
    summary,
    reason,
    diffJson,
    payloadJson,
    requestedBy,
    requestedByName,
    requestedAt,
    '',
    '',
    ''
  ];

  var targetRow = sheet.getLastRow() + 1;
  sheet.getRange(targetRow, 1, 1, APPROVAL_REQUESTS_HEADERS.length).setValues([rowValues]);
  invalidateCachedTabPayload_(billingSs.getId(), APPROVAL_REQUESTS_SHEET);

  try {
    appendAuditLogSafe_(auditMeta, {
      sheetName: APPROVAL_REQUESTS_SHEET,
      rowIndex: targetRow,
      actionType: 'CREATE',
      recordKey: approvalId,
      summary: (auditMeta && auditMeta.summary) || ('Submitted approval request ' + approvalId + ' (' + requestType + ': ' + targetLabel + ')'),
      afterObj: {
        'Approval ID': approvalId,
        'Request Type': requestType,
        'Status': 'Pending',
        'Target Label': targetLabel,
        'Target Key': targetKey,
        'Summary': summary,
        'Reason': reason,
        'Requested By': requestedBy
      }
    });
  } catch (e) {}

  try {
    var notifUserSsForAppr = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
    appendNotificationSafe_(notifUserSsForAppr, {
      category: 'APPROVAL',
      eventKey: 'APR_NEW_' + approvalId,
      targetScope: 'approvers',
      targetUser: '',
      title: 'Approval Requested · ' + requestType,
      body: (requestedByName || requestedBy) + ' requested ' + requestType + ' for ' + targetLabel + (reason ? ' — ' + reason : ''),
      deepLink: 'approvals:' + approvalId
    });
  } catch (e) {}

  return {
    rowIndex: targetRow,
    approvalId: approvalId,
    requestType: requestType,
    status: 'Pending',
    targetLabel: targetLabel,
    targetKey: targetKey,
    summary: summary,
    reason: reason,
    diffJson: diffJson,
    payloadJson: payloadJson,
    requestedBy: requestedBy,
    requestedByName: requestedByName,
    requestedAt: requestedAt,
    reviewedBy: '',
    reviewedAt: '',
    reviewerRemarks: ''
  };
}

function resolveApprovalRequest_(billingSs, body, auditMeta) {
  var sheet = ensureApprovalRequestsSheet_(billingSs);
  var approvalId = String(body.approvalId || '').trim();
  var newStatus = String(body.status || '').trim();
  var reviewedBy = String(body.reviewedBy || (auditMeta && auditMeta.actorUsername) || '').trim();
  var reviewerRemarks = String(body.reviewerRemarks || '').trim();
  var expectedStatus = String(body.expectedStatus || 'Pending').trim();
  var nowIso = new Date().toISOString();

  if (!approvalId) throw new Error('approvalId is required.');
  if (['Approved', 'Rejected', 'Withdrawn'].indexOf(newStatus) === -1) {
    throw new Error('Invalid approval status: ' + newStatus);
  }

  var lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error('Approval request ' + approvalId + ' not found.');

  var lastCol = Math.max(sheet.getLastColumn(), APPROVAL_REQUESTS_HEADERS.length);
  var values = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  var headers = values[0].map(function(h) { return String(h || '').trim(); });
  var idxId = headers.indexOf('Approval ID');
  var idxStatus = headers.indexOf('Status');
  var idxRevBy = headers.indexOf('Reviewed By');
  var idxRevAt = headers.indexOf('Reviewed At');
  var idxRemarks = headers.indexOf('Reviewer Remarks');
  var idxReqBy = headers.indexOf('Requested By');
  var idxTargetLabel = headers.indexOf('Target Label');
  var idxReqType = headers.indexOf('Request Type');

  var foundRow = -1;
  var currentRowVals = null;
  for (var r = 1; r < values.length; r++) {
    if (String(values[r][idxId] || '').trim() === approvalId) {
      foundRow = r + 1;
      currentRowVals = values[r];
      break;
    }
  }
  if (foundRow < 2) {
    throw new Error('Approval request ' + approvalId + ' not found.');
  }

  var currentStatus = String(currentRowVals[idxStatus] || '').trim() || 'Pending';
  if (expectedStatus && currentStatus !== expectedStatus) {
    throw new Error('Approval request ' + approvalId + ' is already "' + currentStatus + '" (expected "' + expectedStatus + '"). Please refresh.');
  }

  var beforeStatus = currentStatus;
  if (idxStatus >= 0) sheet.getRange(foundRow, idxStatus + 1).setValue(newStatus);
  if (idxRevBy >= 0) sheet.getRange(foundRow, idxRevBy + 1).setValue(reviewedBy);
  if (idxRevAt >= 0) sheet.getRange(foundRow, idxRevAt + 1).setValue(nowIso);
  if (idxRemarks >= 0) sheet.getRange(foundRow, idxRemarks + 1).setValue(reviewerRemarks);

  invalidateCachedTabPayload_(billingSs.getId(), APPROVAL_REQUESTS_SHEET);

  try {
    appendAuditLogSafe_(auditMeta, {
      sheetName: APPROVAL_REQUESTS_SHEET,
      rowIndex: foundRow,
      actionType: 'UPDATE',
      recordKey: approvalId,
      summary: (auditMeta && auditMeta.summary) || (newStatus + ' approval request ' + approvalId + ' by ' + reviewedBy),
      beforeObj: { 'Approval ID': approvalId, 'Status': beforeStatus },
      afterObj: {
        'Approval ID': approvalId,
        'Status': newStatus,
        'Reviewed By': reviewedBy,
        'Reviewed At': nowIso,
        'Reviewer Remarks': reviewerRemarks
      }
    });
  } catch (e) {}

  if (newStatus === 'Approved' || newStatus === 'Rejected') {
    try {
      var origReqBy = idxReqBy >= 0 ? String(currentRowVals[idxReqBy] || '').trim() : '';
      var origTarget = idxTargetLabel >= 0 ? String(currentRowVals[idxTargetLabel] || '').trim() : approvalId;
      var origType = idxReqType >= 0 ? String(currentRowVals[idxReqType] || '').trim() : 'Request';
      if (origReqBy) {
        var notifUserSsForDec = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
        appendNotificationSafe_(notifUserSsForDec, {
          category: 'APPROVAL_DECISION',
          eventKey: 'APR_DEC_' + approvalId + '_' + newStatus,
          targetScope: 'user',
          targetUser: origReqBy,
          title: origType + ' ' + newStatus + ' · ' + origTarget,
          body: reviewedBy + ' ' + newStatus.toLowerCase() + ' your request' + (reviewerRemarks ? ' — ' + reviewerRemarks : ''),
          deepLink: 'approvals:' + approvalId
        });
      }
    } catch (e) {}
  }

  return {
    rowIndex: foundRow,
    approvalId: approvalId,
    status: newStatus,
    reviewedBy: reviewedBy,
    reviewedAt: nowIso,
    reviewerRemarks: reviewerRemarks
  };
}

/* ==================== PARALLEL-USER CONCURRENCY GUARDS, SOFT-LOCKS & DATA VERSIONS (v2.17.2) ==================== */

var SOFT_LOCKS_CACHE_KEY = 'ubpp_soft_locks_v1';
var SOFT_LOCK_DEFAULT_TTL_MS = 12 * 60 * 1000; // 12 minutes
var SOFT_LOCK_CACHE_SECONDS = 3600; // 1 hour outer ScriptCache TTL
var DATA_VERSIONS_CACHE_KEY = 'ubpp_data_rev_v1';
var DATA_VERSIONS_CACHE_SECONDS = 21600; // 6 hours (ScriptCache max)

function readOperationalDataVersions_() {
  var base = { soa: 0, onlinePayment: 0, rfp: 0, updatedAt: 0 };
  try {
    var raw = CacheService.getScriptCache().get(DATA_VERSIONS_CACHE_KEY);
    if (!raw) return base;
    var parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        soa: Number(parsed.soa || 0),
        onlinePayment: Number(parsed.onlinePayment || 0),
        rfp: Number(parsed.rfp || 0),
        updatedAt: Number(parsed.updatedAt || 0)
      };
    }
  } catch (_) {}
  return base;
}

function bumpOperationalDataVersion_(sheetName) {
  try {
    var norm = String(sheetName || '').trim().toLowerCase();
    var field = '';
    if (norm === 'soa') {
      field = 'soa';
    } else if (norm === 'online_payment') {
      field = 'onlinePayment';
    } else if (norm === 'rfp_request' || norm === 'cv_or') {
      field = 'rfp';
    } else {
      return;
    }
    var current = readOperationalDataVersions_();
    current[field] = Number(current[field] || 0) + 1;
    current.updatedAt = new Date().getTime();
    CacheService.getScriptCache().put(
      DATA_VERSIONS_CACHE_KEY,
      JSON.stringify(current),
      DATA_VERSIONS_CACHE_SECONDS
    );
  } catch (_) {}
}

function normConcKey_(v) {
  return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normConcAcct_(v) {
  return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function findHeaderColIndex_(headers, aliases) {
  var normHeaders = headers.map(function (h) {
    return String(h || '').trim().toLowerCase().replace(/[_\s]+/g, ' ');
  });
  for (var a = 0; a < aliases.length; a++) {
    var target = String(aliases[a] || '').trim().toLowerCase().replace(/[_\s]+/g, ' ');
    var idx = normHeaders.indexOf(target);
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Layer 1 Hard Uniqueness Guards — executed atomically inside ScriptLock BEFORE any write.
 * Throws "CONFLICT: ..." if another parallel user has already processed the same SOA / RFP.
 */
function runConcurrencyGuards_(ss, guards) {
  if (!Array.isArray(guards) || guards.length === 0) return;

  for (var gi = 0; gi < guards.length; gi++) {
    var guard = guards[gi];
    if (!guard || !guard.type) continue;

    if (guard.type === 'soa_unique') {
      var soaSheet = findSheetCaseInsensitive_(ss, 'SOA');
      if (!soaSheet || soaSheet.getLastRow() < 2) continue;
      var soaLastRow = soaSheet.getLastRow();
      var soaLastCol = Math.max(1, soaSheet.getLastColumn());
      var soaVals = soaSheet.getRange(1, 1, soaLastRow, soaLastCol).getDisplayValues();
      var soaHeaders = soaVals[0];
      var iSoaId = findHeaderColIndex_(soaHeaders, ['SOA ID', 'Request ID']);
      var iType = findHeaderColIndex_(soaHeaders, ['Type', 'Transaction Type']);
      var iYear = findHeaderColIndex_(soaHeaders, ['Year']);
      var iMonth = findHeaderColIndex_(soaHeaders, ['Month']);
      var iAcct = findHeaderColIndex_(soaHeaders, ['Account No', 'Account_No']);

      var existingSoaIds = {};
      var existingComposite = {};
      for (var sr = 1; sr < soaVals.length; sr++) {
        var sRow = soaVals[sr];
        var sType = iType >= 0 ? String(sRow[iType] || '').trim() : '';
        if (/^cancel(led)?$/i.test(sType)) continue;
        var sId = iSoaId >= 0 ? normConcKey_(sRow[iSoaId]) : '';
        if (sId) existingSoaIds[sId] = String(sRow[iSoaId] || '').trim();
        var sAcct = iAcct >= 0 ? normConcAcct_(sRow[iAcct]) : '';
        var sYr = iYear >= 0 ? normConcKey_(sRow[iYear]) : '';
        var sMo = iMonth >= 0 ? normConcKey_(sRow[iMonth]) : '';
        if (sAcct && sYr && sMo) {
          existingComposite[sAcct + '|' + sYr + '|' + sMo + '|' + normConcKey_(sType || 'bills')] =
            (sId ? String(sRow[iSoaId] || '').trim() : ('Row #' + (sr + 1)));
        }
      }

      var soaItemsToCheck = Array.isArray(guard.items) && guard.items.length > 0
        ? guard.items
        : [
            {
              soaId: guard.soaId,
              accountNo: guard.accountNo,
              year: guard.year,
              month: guard.month,
              transactionType: guard.transactionType,
              allowDuplicateOverride: guard.allowDuplicateOverride
            }
          ];

      for (var sci = 0; sci < soaItemsToCheck.length; sci++) {
        var soaItem = soaItemsToCheck[sci] || {};
        var checkSoaId = normConcKey_(soaItem.soaId);
        if (checkSoaId && existingSoaIds[checkSoaId]) {
          throw new Error(
            'CONFLICT: SOA "' + existingSoaIds[checkSoaId] +
            '" was already saved by another user. Your workspace will refresh automatically.'
          );
        }

        if (!soaItem.allowDuplicateOverride) {
          var compKey =
            normConcAcct_(soaItem.accountNo) + '|' +
            normConcKey_(soaItem.year) + '|' +
            normConcKey_(soaItem.month) + '|' +
            normConcKey_(soaItem.transactionType || 'bills');
          if (normConcAcct_(soaItem.accountNo) && normConcKey_(soaItem.year) && normConcKey_(soaItem.month) && existingComposite[compKey]) {
            throw new Error(
              'CONFLICT: An active SOA for Account "' + String(soaItem.accountNo || '').trim() +
              '" (' + String(soaItem.month || '').trim() + ' ' + String(soaItem.year || '').trim() +
              ' · ' + String(soaItem.transactionType || 'Bills').trim() +
              ') already exists (' + existingComposite[compKey] + '). Please refresh.'
            );
          }
        }
      }
    } else if (guard.type === 'online_payment_unique') {
      var opSheet = findSheetCaseInsensitive_(ss, 'Online_Payment');
      if (!opSheet || opSheet.getLastRow() < 2) continue;
      var opVals = opSheet.getRange(1, 1, opSheet.getLastRow(), Math.max(1, opSheet.getLastColumn())).getDisplayValues();
      var opHeaders = opVals[0];
      var iOpSoa = findHeaderColIndex_(opHeaders, ['SOA ID', 'Request ID']);
      var iOpStatus = findHeaderColIndex_(opHeaders, ['Status']);
      var existingOpSoas = {};
      for (var opr = 1; opr < opVals.length; opr++) {
        var opSt = iOpStatus >= 0 ? String(opVals[opr][iOpStatus] || '').trim() : '';
        if (/cancel|moved\s+to\s+che(?:que|ck)|^cheque$|^zero\s+bill$/i.test(opSt)) continue;
        var opSid = iOpSoa >= 0 ? normConcKey_(opVals[opr][iOpSoa]) : '';
        if (opSid) existingOpSoas[opSid] = String(opVals[opr][iOpSoa] || '').trim();
      }
      var incomingOpSoas = Array.isArray(guard.soaIds) ? guard.soaIds : [];
      var dupOp = [];
      for (var oi2 = 0; oi2 < incomingOpSoas.length; oi2++) {
        var kOp = normConcKey_(incomingOpSoas[oi2]);
        if (kOp && existingOpSoas[kOp]) dupOp.push(existingOpSoas[kOp]);
      }
      if (dupOp.length > 0) {
        throw new Error(
          'CONFLICT: SOA(s) ' + dupOp.slice(0, 4).join(', ') +
          ' were already queued to Online Payment by another user. Please refresh.'
        );
      }
    } else if (guard.type === 'rfp_unique') {
      var rfpSheet = findSheetCaseInsensitive_(ss, 'RFP_Request');
      if (rfpSheet && rfpSheet.getLastRow() >= 2) {
        var rfpVals = rfpSheet.getRange(1, 1, rfpSheet.getLastRow(), Math.max(1, rfpSheet.getLastColumn())).getDisplayValues();
        var rfpHeaders = rfpVals[0];
        var iRfpNo = findHeaderColIndex_(rfpHeaders, ['RFP No', 'RFP Number']);
        var iRfpDev = findHeaderColIndex_(rfpHeaders, ['Developer', 'Dev']);
        var iRfpReqId = findHeaderColIndex_(rfpHeaders, ['Request ID', 'SOA ID']);
        var iRfpCancel = findHeaderColIndex_(rfpHeaders, ['RFP Cancel']);
        var iRfpStatus = findHeaderColIndex_(rfpHeaders, ['RFP Status', 'Status']);

        var activeRfpNos = {};
        var activeRfpDevNos = {};
        var activeRfpSoaIds = {};
        for (var rr = 1; rr < rfpVals.length; rr++) {
          var rNoRaw = iRfpNo >= 0 ? String(rfpVals[rr][iRfpNo] || '').trim() : '';
          var rDevRaw = iRfpDev >= 0 ? String(rfpVals[rr][iRfpDev] || '').trim() : '';
          var rCan = iRfpCancel >= 0 ? String(rfpVals[rr][iRfpCancel] || '').trim() : '';
          var rSt = iRfpStatus >= 0 ? String(rfpVals[rr][iRfpStatus] || '').trim() : '';
          if (/-removed$/i.test(rNoRaw) || /cancel|void|removed/i.test(rCan) || /cancel|void|removed/i.test(rSt)) {
            continue;
          }
          var rNoKey = normConcKey_(rNoRaw);
          var rDevKey = normConcKey_(rDevRaw);
          if (rNoKey) {
            activeRfpNos[rNoKey] = rNoRaw;
            activeRfpDevNos[rDevKey + '|' + rNoKey] = rNoRaw;
          }
          var rReqRaw = iRfpReqId >= 0 ? String(rfpVals[rr][iRfpReqId] || '').trim() : '';
          var rReqKey = normConcKey_(rReqRaw);
          if (rReqKey && rNoKey) {
            activeRfpSoaIds[rReqKey] = rNoRaw;
          }
        }

        if (!guard.allowExistingRfpNo && guard.rfpNo) {
          var targetRfpKey = normConcKey_(guard.rfpNo);
          var targetDevKey = normConcKey_(guard.developer || '');
          if (targetRfpKey) {
            if (targetDevKey) {
              if (activeRfpDevNos[targetDevKey + '|' + targetRfpKey]) {
                throw new Error(
                  'CONFLICT: RFP Number "' + activeRfpDevNos[targetDevKey + '|' + targetRfpKey] +
                  '" already exists for developer "' + String(guard.developer).trim() +
                  '". Please refresh and use a different RFP Number.'
                );
              }
            } else if (activeRfpNos[targetRfpKey]) {
              throw new Error(
                'CONFLICT: RFP Number "' + activeRfpNos[targetRfpKey] +
                '" was already created by another user. Please refresh and use a new RFP Number.'
              );
            }
          }
        }

        var checkSoaIds = Array.isArray(guard.soaIds) ? guard.soaIds : [];
        var conflictingSoas = [];
        for (var si = 0; si < checkSoaIds.length; si++) {
          var ck = normConcKey_(checkSoaIds[si]);
          if (ck && activeRfpSoaIds[ck]) {
            conflictingSoas.push(String(checkSoaIds[si]).trim() + ' (in ' + activeRfpSoaIds[ck] + ')');
          }
        }
        if (conflictingSoas.length > 0) {
          throw new Error(
            'CONFLICT: Selected SOA(s) already belong to an active RFP: ' +
            conflictingSoas.slice(0, 4).join(', ') +
            '. Please refresh your workspace.'
          );
        }
      }

      var checkOnlineSoaIds = Array.isArray(guard.onlineSoaIds) ? guard.onlineSoaIds : [];
      if (checkOnlineSoaIds.length > 0) {
        var opSheet2 = findSheetCaseInsensitive_(ss, 'Online_Payment');
        if (opSheet2 && opSheet2.getLastRow() >= 2) {
          var opVals2 = opSheet2.getRange(1, 1, opSheet2.getLastRow(), Math.max(1, opSheet2.getLastColumn())).getDisplayValues();
          var opHeaders2 = opVals2[0];
          var iOpSoa2 = findHeaderColIndex_(opHeaders2, ['SOA ID', 'Request ID']);
          var iOpSt2 = findHeaderColIndex_(opHeaders2, ['Status']);
          var alreadyRfpCreated = {};
          for (var o2 = 1; o2 < opVals2.length; o2++) {
            var st2 = iOpSt2 >= 0 ? String(opVals2[o2][iOpSt2] || '').trim() : '';
            if (/rfp\s*created/i.test(st2)) {
              var sid2 = iOpSoa2 >= 0 ? normConcKey_(opVals2[o2][iOpSoa2]) : '';
              if (sid2) alreadyRfpCreated[sid2] = String(opVals2[o2][iOpSoa2] || '').trim();
            }
          }
          var badOp = [];
          for (var coi = 0; coi < checkOnlineSoaIds.length; coi++) {
            var ck2 = normConcKey_(checkOnlineSoaIds[coi]);
            if (ck2 && alreadyRfpCreated[ck2]) badOp.push(alreadyRfpCreated[ck2]);
          }
          if (badOp.length > 0) {
            throw new Error(
              'CONFLICT: Online Payment row(s) ' + badOp.slice(0, 4).join(', ') +
              ' are already marked "RFP Created" by another user. Please refresh.'
            );
          }
        }
      }
    }
  }
}

/* ==================== LAYER 2: ZERO-SHEET-WRITE SOFT-LOCKS (CacheService) ==================== */

function readSoftLocksMap_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get(SOFT_LOCKS_CACHE_KEY);
  var map = {};
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') map = parsed;
    } catch (e) {
      map = {};
    }
  }
  var nowMs = new Date().getTime();
  var pruned = {};
  var keys = Object.keys(map);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var entry = map[k];
    if (entry && Number(entry.expiresAtMs || 0) > nowMs) {
      pruned[k] = entry;
    }
  }
  return pruned;
}

function writeSoftLocksMap_(map) {
  var cache = CacheService.getScriptCache();
  var json = JSON.stringify(map || {});
  if (json.length > 95000) {
    // Safety cap under ScriptCache 100KB limit: keep newest 250 locks
    var arr = Object.keys(map).map(function (k) { return map[k]; });
    arr.sort(function (a, b) { return Number(b.expiresAtMs || 0) - Number(a.expiresAtMs || 0); });
    var trimmed = {};
    for (var i = 0; i < Math.min(arr.length, 250); i++) {
      trimmed[arr[i].key] = arr[i];
    }
    json = JSON.stringify(trimmed);
  }
  cache.put(SOFT_LOCKS_CACHE_KEY, json, SOFT_LOCK_CACHE_SECONDS);
}

function softLocksMapToArray_(map) {
  return Object.keys(map).map(function (k) { return map[k]; });
}

function listSoftLocks_() {
  var map = readSoftLocksMap_();
  return {
    locks: softLocksMapToArray_(map),
    dataVersions: readOperationalDataVersions_(),
    serverTime: new Date().toISOString()
  };
}

function acquireSoftLocks_(body) {
  var items = Array.isArray(body.items) ? body.items : [];
  var ownerUsername = String(body.ownerUsername || '').trim();
  var ownerName = String(body.ownerName || ownerUsername).trim();
  var ttlMs = Math.max(60000, Math.min(30 * 60 * 1000, Number(body.ttlMs || SOFT_LOCK_DEFAULT_TTL_MS)));
  if (!ownerUsername) throw new Error('ownerUsername is required to acquire soft locks.');

  var map = readSoftLocksMap_();
  var nowMs = new Date().getTime();
  var nowIso = new Date(nowMs).toISOString();
  var expMs = nowMs + ttlMs;
  var expIso = new Date(expMs).toISOString();
  var ownerLower = ownerUsername.toLowerCase();

  var conflicts = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var k = String(it.key || '').trim();
    if (!k) continue;
    var existing = map[k];
    if (existing && String(existing.ownerUsername || '').toLowerCase() !== ownerLower) {
      conflicts.push(existing);
    }
  }

  if (conflicts.length > 0) {
    return {
      acquired: false,
      conflicts: conflicts,
      locks: softLocksMapToArray_(map),
      dataVersions: readOperationalDataVersions_(),
      serverTime: nowIso
    };
  }

  for (var j = 0; j < items.length; j++) {
    var it2 = items[j] || {};
    var k2 = String(it2.key || '').trim();
    if (!k2) continue;
    map[k2] = {
      key: k2,
      scope: String(it2.scope || 'general'),
      label: String(it2.label || k2),
      mode: String(it2.mode || 'editing'),
      ownerUsername: ownerUsername,
      ownerName: ownerName,
      acquiredAt: (map[k2] && map[k2].acquiredAt) || nowIso,
      expiresAt: expIso,
      expiresAtMs: expMs
    };
  }

  writeSoftLocksMap_(map);
  return {
    acquired: true,
    conflicts: [],
    locks: softLocksMapToArray_(map),
    dataVersions: readOperationalDataVersions_(),
    serverTime: nowIso
  };
}

function releaseSoftLocks_(body) {
  var ownerUsername = String(body.ownerUsername || '').trim().toLowerCase();
  var keys = Array.isArray(body.keys) ? body.keys : [];
  var scope = String(body.scope || '').trim();
  if (!ownerUsername) return { releasedCount: 0, locks: softLocksMapToArray_(readSoftLocksMap_()) };

  var map = readSoftLocksMap_();
  var releasedCount = 0;
  if (keys.length > 0) {
    for (var i = 0; i < keys.length; i++) {
      var k = String(keys[i] || '').trim();
      if (k && map[k] && String(map[k].ownerUsername || '').toLowerCase() === ownerUsername) {
        delete map[k];
        releasedCount += 1;
      }
    }
  } else if (scope) {
    var allKeys = Object.keys(map);
    for (var j = 0; j < allKeys.length; j++) {
      var ak = allKeys[j];
      if (
        map[ak] &&
        String(map[ak].ownerUsername || '').toLowerCase() === ownerUsername &&
        String(map[ak].scope || '') === scope
      ) {
        delete map[ak];
        releasedCount += 1;
      }
    }
  }

  if (releasedCount > 0) {
    writeSoftLocksMap_(map);
  }
  return {
    releasedCount: releasedCount,
    locks: softLocksMapToArray_(map),
    dataVersions: readOperationalDataVersions_()
  };
}

function forceReleaseSoftLocks_(body, auditMeta) {
  var keys = Array.isArray(body.keys) ? body.keys : [];
  var actorUsername = String(body.actorUsername || (auditMeta && auditMeta.actorUsername) || '').trim();
  var map = readSoftLocksMap_();
  var released = [];
  for (var i = 0; i < keys.length; i++) {
    var k = String(keys[i] || '').trim();
    if (k && map[k]) {
      released.push(map[k]);
      delete map[k];
    }
  }
  if (released.length > 0) {
    writeSoftLocksMap_(map);
    try {
      appendAuditLogsSafe_([
        buildAuditEntry_({
          auditMeta: auditMeta || { actorUsername: actorUsername, moduleSource: 'Concurrency' },
          dbScope: 'billing_db',
          sheetName: 'Soft_Locks',
          actionType: 'UPDATE',
          recordKey: released.length === 1 ? released[0].key : ('FORCE_UNLOCK_' + released.length),
          targetRowIndex: 0,
          summary: 'Force-unlocked ' + released.length + ' soft lock(s) by ' + actorUsername +
            ' (was held by ' + released.map(function (r) { return r.ownerName || r.ownerUsername; }).join(', ') + ')',
          beforeObj: { released: released.map(function (r) { return r.key + ' (' + r.ownerUsername + ')'; }) },
          afterObj: { status: 'Unlocked' }
        })
      ]);
    } catch (e) {}
  }
  return {
    releasedCount: released.length,
    locks: softLocksMapToArray_(map),
    dataVersions: readOperationalDataVersions_()
  };
}

/* ==================== NOTIFICATIONS ENGINE & DAILY DIGEST (v2.18.0) ==================== */

var NOTIFICATIONS_LOG_SHEET = 'Notifications_Log';
var NOTIFICATIONS_LOG_HEADERS = [
  'NotifID',
  'CreatedAt',
  'Category',
  'EventKey',
  'TargetScope',
  'TargetUser',
  'Title',
  'Body',
  'DeepLink',
  'ReadBy',
  'ExpiresAt'
];

var PUSH_SUBSCRIPTIONS_SHEET = 'Push_Subscriptions';
var PUSH_SUBSCRIPTIONS_HEADERS = [
  'SubID',
  'OwnerType',
  'OwnerKey',
  'RoleScope',
  'Endpoint',
  'P256dh',
  'Auth',
  'DigestTimePHT',
  'DeviceLabel',
  'UpdatedAt'
];

var NOTIF_CONFIG_PROP_KEY = 'UBPP_NOTIF_CONFIG_V1';

function getNotifConfig_() {
  var def = {
    digestEnabled: true,
    digestTimePht: '07:00',
    lastDigestDatePht: '',
    lastDigestCount: 0,
    pushRelayUrl: ''
  };
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(NOTIF_CONFIG_PROP_KEY);
    if (!raw) return def;
    var parsed = JSON.parse(raw);
    return {
      digestEnabled: parsed.digestEnabled !== false,
      digestTimePht: /^\d{2}:\d{2}$/.test(String(parsed.digestTimePht || '')) ? String(parsed.digestTimePht) : '07:00',
      lastDigestDatePht: String(parsed.lastDigestDatePht || ''),
      lastDigestCount: Number(parsed.lastDigestCount || 0),
      pushRelayUrl: String(parsed.pushRelayUrl || '').trim()
    };
  } catch (_) {
    return def;
  }
}

function saveNotifConfig_(partial) {
  var cur = getNotifConfig_();
  var next = {
    digestEnabled: partial.digestEnabled !== undefined ? Boolean(partial.digestEnabled) : cur.digestEnabled,
    digestTimePht: /^\d{2}:\d{2}$/.test(String(partial.digestTimePht || '')) ? String(partial.digestTimePht) : cur.digestTimePht,
    lastDigestDatePht: partial.lastDigestDatePht !== undefined ? String(partial.lastDigestDatePht) : cur.lastDigestDatePht,
    lastDigestCount: partial.lastDigestCount !== undefined ? Number(partial.lastDigestCount || 0) : cur.lastDigestCount,
    pushRelayUrl: partial.pushRelayUrl !== undefined ? String(partial.pushRelayUrl || '').trim() : cur.pushRelayUrl
  };
  PropertiesService.getScriptProperties().setProperty(NOTIF_CONFIG_PROP_KEY, JSON.stringify(next));
  return next;
}

function ensureNotificationsLogSheet_(userSs) {
  var sheet = userSs.getSheetByName(NOTIFICATIONS_LOG_SHEET);
  if (!sheet) {
    sheet = userSs.insertSheet(NOTIFICATIONS_LOG_SHEET);
    sheet.getRange(1, 1, 1, NOTIFICATIONS_LOG_HEADERS.length).setValues([NOTIFICATIONS_LOG_HEADERS]);
    sheet.getRange(1, 1, 1, NOTIFICATIONS_LOG_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function ensurePushSubscriptionsSheet_(userSs) {
  var sheet = userSs.getSheetByName(PUSH_SUBSCRIPTIONS_SHEET);
  if (!sheet) {
    sheet = userSs.insertSheet(PUSH_SUBSCRIPTIONS_SHEET);
    sheet.getRange(1, 1, 1, PUSH_SUBSCRIPTIONS_HEADERS.length).setValues([PUSH_SUBSCRIPTIONS_HEADERS]);
    sheet.getRange(1, 1, 1, PUSH_SUBSCRIPTIONS_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function appendNotificationSafe_(userSs, item) {
  try {
    var sheet = ensureNotificationsLogSheet_(userSs);
    var now = new Date();
    var nowIso = now.toISOString();
    var expIso = new Date(now.getTime() + 14 * 86400000).toISOString();
    var notifId = 'NTF-' + Utilities.formatDate(now, 'Asia/Manila', 'yyyyMMddHHmmss') + '-' + Math.floor(100 + Math.random() * 900);
    var row = [
      notifId,
      nowIso,
      String(item.category || 'SYSTEM'),
      String(item.eventKey || ''),
      String(item.targetScope || 'all_non_accounting'),
      String(item.targetUser || ''),
      String(item.title || ''),
      String(item.body || ''),
      String(item.deepLink || ''),
      '',
      expIso
    ];
    sheet.appendRow(row);

    // Optional Phase 2 Web Push Relay dispatch (non-blocking if configured in Script Properties)
    var cfg = getNotifConfig_();
    var relaySecret = '';
    try { relaySecret = String(PropertiesService.getScriptProperties().getProperty('UBPP_PUSH_RELAY_SECRET') || '').trim(); } catch (_) {}
    if (cfg.pushRelayUrl) {
      try {
        UrlFetchApp.fetch(cfg.pushRelayUrl, {
          method: 'post',
          contentType: 'application/json',
          muteHttpExceptions: true,
          headers: relaySecret ? { 'X-Relay-Secret': relaySecret } : {},
          payload: JSON.stringify({
            notifId: notifId,
            category: row[2],
            targetScope: row[4],
            targetUser: row[5],
            title: row[6],
            body: row[7],
            deepLink: row[8]
          })
        });
      } catch (_) {}
    }
    return notifId;
  } catch (err) {
    return '';
  }
}

function pruneExpiredNotifications_(userSs) {
  try {
    var sheet = userSs.getSheetByName(NOTIFICATIONS_LOG_SHEET);
    if (!sheet || sheet.getLastRow() < 2) return;
    var lastRow = sheet.getLastRow();
    var vals = sheet.getRange(2, 1, lastRow - 1, NOTIFICATIONS_LOG_HEADERS.length).getDisplayValues();
    var nowIso = new Date().toISOString();
    var keep = [];
    var removed = 0;
    for (var i = 0; i < vals.length; i++) {
      var exp = String(vals[i][10] || '').trim();
      if (exp && exp < nowIso) {
        removed++;
      } else {
        keep.push(vals[i]);
      }
    }
    if (removed > 0) {
      sheet.getRange(2, 1, lastRow - 1, NOTIFICATIONS_LOG_HEADERS.length).clearContent();
      if (keep.length > 0) {
        sheet.getRange(2, 1, keep.length, NOTIFICATIONS_LOG_HEADERS.length).setValues(keep);
      }
    }
  } catch (_) {}
}

function formatPesoSimple_(num) {
  var n = Number(num || 0);
  if (!isFinite(n)) n = 0;
  return '₱' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function parseMoneySimple_(val) {
  var s = String(val === undefined || val === null ? '' : val).replace(/[₱,\s]/g, '');
  if (!s) return 0;
  var n = Number(s);
  return isFinite(n) ? n : 0;
}

function parseDateIsoSimple_(val) {
  var s = String(val || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) {
    return m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
  }
  var d = new Date(s);
  if (!isNaN(d.getTime())) {
    return Utilities.formatDate(d, 'Asia/Manila', 'yyyy-MM-dd');
  }
  return '';
}

/**
 * Generates up to 6 SEPARATE daily Desk notifications (only for non-zero buckets):
 *  1. To Pay: Past Due (count + total)
 *  2. To Pay: Due Today (count + total)
 *  3. To Pay: Next Due (single next upcoming due date, matching group-by due date)
 *  4. For RFP (Paid Online awaiting RFP: count + total)
 *  5. Liquidation (Awaiting Replenishment: count + total)
 *  6. Critical GL (count + total)
 */
function generateDailyDeskNotifications_(userSs, billingSs, opts) {
  opts = opts || {};
  var now = new Date();
  var todayPht = Utilities.formatDate(now, 'Asia/Manila', 'yyyy-MM-dd');
  var cfg = getNotifConfig_();
  if (!opts.force && cfg.lastDigestDatePht === todayPht) {
    return { skipped: true, reason: 'Already sent for ' + todayPht, createdCount: 0, datePht: todayPht };
  }

  pruneExpiredNotifications_(userSs);

  var opData = readOperationalSheet_(billingSs, 'Online_Payment', 1, 0, 0, false);
  var rfpData = readOperationalSheet_(billingSs, 'RFP_Request', 1, 0, 0, false);
  var replData = readOperationalSheet_(billingSs, 'Online_Replenishment', 1, 0, 0, false);
  var glData = readOperationalSheet_(billingSs, 'GL_Tracker', 1, 0, 0, false);

  var findCol = function (headers, aliases) {
    return findHeaderColIndex_(headers || [], aliases);
  };

  // Active RFP SOA IDs & Online Liquidation RFP groups
  var activeRfpSoaIds = {};
  var onlineRfpGroups = {};
  var rh = rfpData.headers || [];
  var rReq = findCol(rh, ['Request ID', 'SOA ID']);
  var rNo = findCol(rh, ['RFP No', 'RFP Number']);
  var rDev = findCol(rh, ['Developer', 'Dev']);
  var rPay = findCol(rh, ['Pay Type', 'Payment Type', 'Mode']);
  var rAmt = findCol(rh, ['RFP Amount', 'Amount']);
  var rCan = findCol(rh, ['RFP Cancel']);
  var rSt = findCol(rh, ['RFP Status', 'Status']);
  var rRows = rfpData.rows || [];
  for (var ri = 0; ri < rRows.length; ri++) {
    var rv = rRows[ri].values || [];
    var canV = rCan >= 0 ? String(rv[rCan] || '').trim() : '';
    var stV = rSt >= 0 ? String(rv[rSt] || '').trim() : '';
    if (/cancel|void/i.test(canV) || /cancel|void/i.test(stV)) continue;
    var reqId = rReq >= 0 ? String(rv[rReq] || '').trim().toLowerCase() : '';
    if (reqId) activeRfpSoaIds[reqId] = true;
    var payV = rPay >= 0 ? String(rv[rPay] || '').trim().toLowerCase() : '';
    var isOnlLiq = payV.indexOf('online') >= 0 || payV.indexOf('prf') >= 0 || payV.indexOf('e-bank') >= 0 || stV.toLowerCase().indexOf('liquidat') >= 0;
    var rfpNum = rNo >= 0 ? String(rv[rNo] || '').trim() : '';
    var devV = rDev >= 0 ? String(rv[rDev] || '').trim() : '';
    if (isOnlLiq && rfpNum) {
      var gk = (devV + '-' + rfpNum).toLowerCase().replace(/\s+/g, '');
      if (!onlineRfpGroups[gk]) {
        onlineRfpGroups[gk] = { key: gk, rfpNo: rfpNum, amount: 0 };
      }
      onlineRfpGroups[gk].amount += parseMoneySimple_(rAmt >= 0 ? rv[rAmt] : 0);
    }
  }

  // Replenished keys
  var replenishedKeys = {};
  var reph = replData.headers || [];
  var repK = findCol(reph, ['RFP Key', 'RfpKey']);
  var repSt = findCol(reph, ['ReplenishmentStatus', 'Status']);
  var repDt = findCol(reph, ['DateReplenished', 'Date Replenished']);
  var repRows = replData.rows || [];
  for (var pi = 0; pi < repRows.length; pi++) {
    var pv = repRows[pi].values || [];
    var rk = repK >= 0 ? String(pv[repK] || '').trim().toLowerCase().replace(/\s+/g, '') : '';
    var rs = repSt >= 0 ? String(pv[repSt] || '').trim() : '';
    var rd = repDt >= 0 ? String(pv[repDt] || '').trim() : '';
    if (rk && (rd || /replenished/i.test(rs))) {
      replenishedKeys[rk] = true;
    }
  }

  // Latest GL status per RFP key
  var latestGlByKey = {};
  var glh = glData.headers || [];
  var glK = findCol(glh, ['RFP Key', 'RfpKey']);
  var glSt = findCol(glh, ['GL Status', 'Status', 'GL Accounting Status']);
  var glRows = glData.rows || [];
  for (var gi = 0; gi < glRows.length; gi++) {
    var gv = glRows[gi].values || [];
    var gk2 = glK >= 0 ? String(gv[glK] || '').trim().toLowerCase().replace(/\s+/g, '') : '';
    var gs = glSt >= 0 ? String(gv[glSt] || '').trim() : '';
    if (gk2 && gs) latestGlByKey[gk2] = gs;
  }

  // Analyze Online_Payment rows
  var oh = opData.headers || [];
  var oSoa = findCol(oh, ['SOA ID', 'Request ID']);
  var oDue = findCol(oh, ['Due Date']);
  var oTot = findCol(oh, ['Total Due', 'Total Amount', 'Amount']);
  var oSt = findCol(oh, ['Status', 'Payment Status']);
  var oPaidDt = findCol(oh, ['Payment Date', 'Date Paid']);
  var oAct = findCol(oh, ['Actual Amount Paid', 'Actual Paid']);
  var oTx = findCol(oh, ['Transaction Fee', 'Tx Fee']);
  var oTr = findCol(oh, ['Transfer Fee']);
  var oRows = opData.rows || [];

  var pastDueCount = 0, pastDueTotal = 0;
  var dueTodayCount = 0, dueTodayTotal = 0;
  var futureByDueDate = {};
  var forRfpCount = 0, forRfpTotal = 0;

  for (var oi = 0; oi < oRows.length; oi++) {
    var ov = oRows[oi].values || [];
    var st = oSt >= 0 ? String(ov[oSt] || '').trim() : '';
    var stLow = st.toLowerCase();
    if (/moved to che|cancel|zero bill|consolidated into|contested/i.test(stLow)) continue;
    var sid = oSoa >= 0 ? String(ov[oSoa] || '').trim().toLowerCase() : '';
    var paidDt = oPaidDt >= 0 ? String(ov[oPaidDt] || '').trim() : '';
    var actAmt = parseMoneySimple_(oAct >= 0 ? ov[oAct] : 0);
    var totDue = parseMoneySimple_(oTot >= 0 ? ov[oTot] : 0);
    var txAmt = parseMoneySimple_(oTx >= 0 ? ov[oTx] : 0);
    var trAmt = parseMoneySimple_(oTr >= 0 ? ov[oTr] : 0);
    var isPaid = Boolean(paidDt || actAmt > 0 || (stLow.indexOf('paid') >= 0 && sid.indexOf('mig-') !== 0));

    if (isPaid) {
      if (stLow.indexOf('rfp created') >= 0 || stLow.indexOf('liquidat') >= 0) continue;
      if (sid && activeRfpSoaIds[sid]) continue;
      forRfpCount += 1;
      forRfpTotal += (actAmt > 0 ? actAmt : totDue) + txAmt + trAmt;
    } else {
      if (stLow.indexOf('rfp created') >= 0 || stLow.indexOf('liquidat') >= 0) continue;
      var dueIso = parseDateIsoSimple_(oDue >= 0 ? ov[oDue] : '');
      if (!dueIso) continue;
      if (dueIso < todayPht) {
        pastDueCount += 1;
        pastDueTotal += totDue;
      } else if (dueIso === todayPht) {
        dueTodayCount += 1;
        dueTodayTotal += totDue;
      } else {
        if (!futureByDueDate[dueIso]) futureByDueDate[dueIso] = { count: 0, total: 0 };
        futureByDueDate[dueIso].count += 1;
        futureByDueDate[dueIso].total += totDue;
      }
    }
  }

  // Single next upcoming due date (in line with Group by Due Date)
  var futureDates = Object.keys(futureByDueDate).sort();
  var nextDueIso = futureDates.length > 0 ? futureDates[0] : '';
  var nextDueCount = nextDueIso ? futureByDueDate[nextDueIso].count : 0;
  var nextDueTotal = nextDueIso ? futureByDueDate[nextDueIso].total : 0;

  // Liquidation & Critical GL
  var liqCount = 0, liqTotal = 0;
  var critCount = 0, critTotal = 0;
  var gKeys = Object.keys(onlineRfpGroups);
  for (var ki = 0; ki < gKeys.length; ki++) {
    var grp = onlineRfpGroups[gKeys[ki]];
    if (replenishedKeys[grp.key]) continue;
    liqCount += 1;
    liqTotal += grp.amount;
    var gStat = String(latestGlByKey[grp.key] || '').trim().toLowerCase();
    var isCrit = !gStat || gStat.indexOf('return') >= 0 || gStat.indexOf('cancel') >= 0 || gStat.indexOf('not submit') >= 0;
    if (isCrit) {
      critCount += 1;
      critTotal += grp.amount;
    }
  }

  // Emit SEPARATE notifications (one each, only when count > 0)
  var emitted = [];
  var emit = function (cat, key, scope, title, bodyText, link) {
    var id = appendNotificationSafe_(userSs, {
      category: cat,
      eventKey: key + '_' + todayPht,
      targetScope: scope,
      targetUser: '',
      title: title,
      body: bodyText,
      deepLink: link
    });
    if (id) emitted.push({ id: id, category: cat, title: title });
  };

  if (pastDueCount > 0) {
    emit(
      'DESK_PAST_DUE',
      'PAST_DUE',
      'desk_to_pay',
      'To Pay · Past Due (' + pastDueCount + ')',
      pastDueCount + ' past-due online bill' + (pastDueCount === 1 ? '' : 's') + ' totaling ' + formatPesoSimple_(pastDueTotal),
      'desk:to_pay'
    );
  }
  if (dueTodayCount > 0) {
    emit(
      'DESK_DUE_TODAY',
      'DUE_TODAY',
      'desk_to_pay',
      'To Pay · Due Today (' + dueTodayCount + ')',
      dueTodayCount + ' online bill' + (dueTodayCount === 1 ? '' : 's') + ' due today totaling ' + formatPesoSimple_(dueTodayTotal),
      'desk:to_pay'
    );
  }
  if (nextDueCount > 0 && nextDueIso) {
    emit(
      'DESK_NEXT_DUE',
      'NEXT_DUE',
      'desk_to_pay',
      'To Pay · Next Due ' + nextDueIso + ' (' + nextDueCount + ')',
      nextDueCount + ' online bill' + (nextDueCount === 1 ? '' : 's') + ' on next due date (' + nextDueIso + ') totaling ' + formatPesoSimple_(nextDueTotal),
      'desk:to_pay'
    );
  }
  if (forRfpCount > 0) {
    emit(
      'DESK_FOR_RFP',
      'FOR_RFP',
      'desk_to_pay',
      'For RFP · Paid Online (' + forRfpCount + ')',
      forRfpCount + ' paid online bill' + (forRfpCount === 1 ? '' : 's') + ' awaiting RFP totaling ' + formatPesoSimple_(forRfpTotal),
      'desk:for_rfp'
    );
  }
  if (liqCount > 0) {
    emit(
      'DESK_LIQUIDATION',
      'LIQUIDATION',
      'desk_liquidation',
      'Liquidation · Awaiting Replenishment (' + liqCount + ')',
      liqCount + ' online RFP' + (liqCount === 1 ? '' : 's') + ' awaiting replenishment totaling ' + formatPesoSimple_(liqTotal),
      'desk:liquidation_gl'
    );
  }
  if (critCount > 0) {
    emit(
      'DESK_CRITICAL_GL',
      'CRITICAL_GL',
      'desk_liquidation',
      'Critical GL · Needs Attention (' + critCount + ')',
      critCount + ' liquidation RFP' + (critCount === 1 ? '' : 's') + ' flagged Critical GL totaling ' + formatPesoSimple_(critTotal),
      'desk:liquidation_gl:critical'
    );
  }

  saveNotifConfig_({
    lastDigestDatePht: todayPht,
    lastDigestCount: emitted.length
  });

  return {
    skipped: false,
    datePht: todayPht,
    createdCount: emitted.length,
    notifications: emitted
  };
}

/**
 * Public entry point for Apps Script Time-Driven Trigger (attach every 15 minutes).
 * Automatically runs generateDailyDeskNotifications_ once per day once current PHT time >= digestTimePht.
 */
function runScheduledDeskNotifications() {
  var cfg = getNotifConfig_();
  if (!cfg.digestEnabled) return;
  var now = new Date();
  var todayPht = Utilities.formatDate(now, 'Asia/Manila', 'yyyy-MM-dd');
  if (cfg.lastDigestDatePht === todayPht) return;
  var curHhMm = Utilities.formatDate(now, 'Asia/Manila', 'HH:mm');
  if (curHhMm < cfg.digestTimePht) return;

  var userSs = openSpreadsheetFast_(USER_DB_SPREADSHEET_ID);
  var billingSs = openSpreadsheetFast_(BILLING_DB_SPREADSHEET_ID);
  generateDailyDeskNotifications_(userSs, billingSs, { force: false, actor: 'TRIGGER' });
}

function isNotifVisibleToReader_(rowScope, rowTargetUser, ctx) {
  var ts = String(rowScope || '').trim().toLowerCase();
  var tu = String(rowTargetUser || '').trim().toLowerCase();
  if (ctx.isAccounting) return false;
  if (ts === 'user') {
    return Boolean(ctx.username && tu && ctx.username.toLowerCase() === tu);
  }
  if (ts === 'approvers') {
    return Boolean(ctx.canApprove);
  }
  if (ts === 'desk_to_pay') {
    return Boolean(ctx.canToPay);
  }
  if (ts === 'desk_liquidation') {
    return Boolean(ctx.canLiquidation);
  }
  if (ts === 'gcash') {
    return Boolean(ctx.canGcash);
  }
  return Boolean(ctx.canToPay || ctx.canLiquidation || ctx.canApprove);
}

function handleNotifAction_(userSs, billingSs, action, body) {
  switch (action) {
    case 'notifGetConfig': {
      return jsonResponse_({ ok: true, data: getNotifConfig_() });
    }

    case 'notifSaveConfig': {
      var saved = saveNotifConfig_(body || {});
      return jsonResponse_({ ok: true, data: saved });
    }

    case 'notifRunDailyDigest': {
      var resDigest = generateDailyDeskNotifications_(userSs, billingSs, {
        force: body.force !== false,
        actor: String(body.actorUsername || 'Admin')
      });
      return jsonResponse_({ ok: true, data: resDigest });
    }

    case 'notifPushGcashSnapshot': {
      var gTitle = String(body.title || 'GCash Balance Update').trim();
      var gBody = String(body.body || '').trim();
      if (!gBody) throw new Error('GCash notification body is required.');
      var gNotifId = appendNotificationSafe_(userSs, {
        category: 'GCASH',
        eventKey: 'GCASH_MANUAL_' + Date.now(),
        targetScope: 'gcash',
        targetUser: '',
        title: gTitle,
        body: gBody,
        deepLink: 'gcash'
      });
      return jsonResponse_({
        ok: true,
        data: { notifId: gNotifId, title: gTitle, body: gBody }
      });
    }

    case 'notifRead': {
      var readerKey = '';
      var ctx = {
        isAccounting: false,
        canToPay: false,
        canLiquidation: false,
        canApprove: false,
        canGcash: false,
        username: ''
      };
      if (body.token) {
        var pic = validateOnlineDeskToken_(userSs, body.token, null);
        readerKey = 'pic:' + pic.accessId;
        if (pic.roleScope === 'accounting_view') {
          ctx.isAccounting = true;
        } else {
          ctx.canToPay = pic.roleScope === 'online_payer' || pic.roleScope === 'all' || pic.roleScope === 'desk_approvals_gcash';
          ctx.canLiquidation = pic.roleScope === 'liquidation_gl' || pic.roleScope === 'all' || pic.roleScope === 'desk_approvals_gcash';
          ctx.canApprove = pic.roleScope === 'desk_approvals_gcash';
          ctx.canGcash = pic.roleScope === 'desk_approvals_gcash' || pic.roleScope === 'all';
        }
      } else {
        var uname = String(body.username || '').trim();
        readerKey = 'user:' + uname.toLowerCase();
        ctx.username = uname;
        ctx.canApprove = Boolean(body.canApprove);
        ctx.canToPay = Boolean(body.canToPay);
        ctx.canLiquidation = Boolean(body.canLiquidation);
        ctx.canGcash = Boolean(body.canGcash);
      }

      if (ctx.isAccounting) {
        return jsonResponse_({ ok: true, data: { items: [], unreadCount: 0, config: getNotifConfig_() } });
      }

      var nSheet = ensureNotificationsLogSheet_(userSs);
      var lastRow = nSheet.getLastRow();
      var items = [];
      var unreadCount = 0;
      if (lastRow >= 2) {
        var vals = nSheet.getRange(2, 1, lastRow - 1, NOTIFICATIONS_LOG_HEADERS.length).getDisplayValues();
        var nowIso = new Date().toISOString();
        for (var i = vals.length - 1; i >= 0; i--) {
          var v = vals[i];
          var exp = String(v[10] || '').trim();
          if (exp && exp < nowIso) continue;
          if (!isNotifVisibleToReader_(v[4], v[5], ctx)) continue;
          var readByStr = String(v[9] || '');
          var readList = readByStr ? readByStr.split(',').map(function (s) { return s.trim().toLowerCase(); }) : [];
          var isRead = readerKey ? readList.indexOf(readerKey.toLowerCase()) >= 0 : false;
          if (!isRead) unreadCount += 1;
          items.push({
            notifId: v[0],
            createdAt: v[1],
            category: v[2],
            eventKey: v[3],
            targetScope: v[4],
            targetUser: v[5],
            title: v[6],
            body: v[7],
            deepLink: v[8],
            isRead: isRead
          });
          if (items.length >= 60) break;
        }
      }
      return jsonResponse_({
        ok: true,
        data: { items: items, unreadCount: unreadCount, config: getNotifConfig_() }
      });
    }

    case 'notifMarkRead': {
      var rkMark = '';
      if (body.token) {
        var picM = validateOnlineDeskToken_(userSs, body.token, null);
        rkMark = 'pic:' + picM.accessId;
      } else {
        rkMark = 'user:' + String(body.username || '').trim().toLowerCase();
      }
      if (!rkMark) throw new Error('Reader identity is required.');
      var mSheet = ensureNotificationsLogSheet_(userSs);
      var mLast = mSheet.getLastRow();
      var targetIds = Array.isArray(body.notifIds)
        ? body.notifIds.map(function (x) { return String(x || '').trim(); })
        : (body.notifId ? [String(body.notifId).trim()] : []);
      var markAll = Boolean(body.markAll);
      var updated = 0;
      if (mLast >= 2) {
        var mVals = mSheet.getRange(2, 1, mLast - 1, NOTIFICATIONS_LOG_HEADERS.length).getDisplayValues();
        for (var mi = 0; mi < mVals.length; mi++) {
          var nid = String(mVals[mi][0] || '').trim();
          if (!markAll && targetIds.indexOf(nid) === -1) continue;
          var curRead = String(mVals[mi][9] || '').trim();
          var parts = curRead ? curRead.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [];
          var hasAlready = parts.some(function (p) { return p.toLowerCase() === rkMark.toLowerCase(); });
          if (!hasAlready) {
            parts.push(rkMark);
            mSheet.getRange(mi + 2, 10).setValue(parts.join(', '));
            updated += 1;
          }
        }
      }
      return jsonResponse_({ ok: true, data: { updated: updated } });
    }

    case 'notifSavePushSub': {
      var subSheet = ensurePushSubscriptionsSheet_(userSs);
      var ownerType = body.token ? 'DESK' : 'PORTAL';
      var ownerKey = '';
      var roleScope = '';
      if (body.token) {
        var picSub = validateOnlineDeskToken_(userSs, body.token, null);
        if (picSub.roleScope === 'accounting_view') {
          throw new Error('Notifications are disabled for Accounting View links.');
        }
        ownerKey = picSub.accessId;
        roleScope = picSub.roleScope;
      } else {
        ownerKey = String(body.username || '').trim();
        roleScope = String(body.roleScope || 'portal').trim();
      }
      var endpoint = String(body.endpoint || '').trim();
      var p256dh = String(body.p256dh || '').trim();
      var authKey = String(body.auth || '').trim();
      var digestTime = /^\d{2}:\d{2}$/.test(String(body.digestTimePht || '')) ? String(body.digestTimePht) : getNotifConfig_().digestTimePht;
      var deviceLabel = String(body.deviceLabel || '').trim();
      var nowSub = new Date().toISOString();
      var subId = 'SUB-' + Date.now();
      subSheet.appendRow([subId, ownerType, ownerKey, roleScope, endpoint, p256dh, authKey, digestTime, deviceLabel, nowSub]);
      return jsonResponse_({ ok: true, data: { subId: subId, saved: true } });
    }

    default:
      throw new Error('Unsupported notification action: ' + action);
  }
}

/* ==================== GCASH RUNNING BALANCE LEDGER (v2.18.1) ==================== */

var GCASH_LEDGER_SHEET = 'GCash_Ledger';
var GCASH_LEDGER_HEADERS = [
  'EntryID',
  'Date',
  'Type',
  'Amount',
  'Payee / Source',
  'Account / Ref No',
  'Remarks',
  'SourceFund',
  'ScreenshotLink',
  'EncodedBy',
  'CreatedAt'
];
var GCASH_CONFIG_PROP_KEY = 'UBPP_GCASH_CONFIG_V1';

function getGcashConfig_() {
  var def = {
    cutoffDateIso: '2026-12-30',
    trackedSourceFunds: ['GCash', 'Rej GCash'],
    openingBalance: 0
  };
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(GCASH_CONFIG_PROP_KEY);
    if (!raw) return def;
    var parsed = JSON.parse(raw);
    var funds = Array.isArray(parsed.trackedSourceFunds)
      ? parsed.trackedSourceFunds.map(function (s) { return String(s || '').trim(); }).filter(Boolean)
      : def.trackedSourceFunds;
    return {
      cutoffDateIso: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.cutoffDateIso || ''))
        ? String(parsed.cutoffDateIso)
        : def.cutoffDateIso,
      trackedSourceFunds: funds.length > 0 ? funds : def.trackedSourceFunds,
      openingBalance: Number(parsed.openingBalance || 0) || 0
    };
  } catch (_) {
    return def;
  }
}

function saveGcashConfig_(partial, auditMeta) {
  var before = getGcashConfig_();
  var funds = Array.isArray(partial.trackedSourceFunds)
    ? partial.trackedSourceFunds.map(function (s) { return String(s || '').trim(); }).filter(Boolean)
    : before.trackedSourceFunds;
  var next = {
    cutoffDateIso: /^\d{4}-\d{2}-\d{2}$/.test(String(partial.cutoffDateIso || ''))
      ? String(partial.cutoffDateIso)
      : before.cutoffDateIso,
    trackedSourceFunds: funds.length > 0 ? funds : before.trackedSourceFunds,
    openingBalance: partial.openingBalance !== undefined ? (Number(partial.openingBalance) || 0) : before.openingBalance
  };
  PropertiesService.getScriptProperties().setProperty(GCASH_CONFIG_PROP_KEY, JSON.stringify(next));
  try {
    appendAuditLogsSafe_([
      buildAuditEntry_({
        auditMeta: auditMeta || { actorUsername: 'Admin', moduleSource: 'GCash Ledger' },
        dbScope: 'billing_db',
        sheetName: GCASH_LEDGER_SHEET,
        actionType: 'UPDATE',
        recordKey: 'GCASH_CONFIG',
        targetRowIndex: 0,
        summary: 'Updated GCash Ledger config (Cutoff: ' + next.cutoffDateIso + ', Funds: ' + next.trackedSourceFunds.join(', ') + ')',
        beforeObj: before,
        afterObj: next
      })
    ]);
  } catch (_) {}
  return next;
}

function ensureGcashLedgerSheet_(billingSs) {
  var sheet = billingSs.getSheetByName(GCASH_LEDGER_SHEET);
  if (!sheet) {
    sheet = billingSs.insertSheet(GCASH_LEDGER_SHEET);
    sheet.getRange(1, 1, 1, GCASH_LEDGER_HEADERS.length).setValues([GCASH_LEDGER_HEADERS]);
    sheet.getRange(1, 1, 1, GCASH_LEDGER_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
    return sheet;
  }
  if (sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) {
    sheet.getRange(1, 1, 1, GCASH_LEDGER_HEADERS.length).setValues([GCASH_LEDGER_HEADERS]);
    sheet.getRange(1, 1, 1, GCASH_LEDGER_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readGcashLedgerWorkspace_(billingSs) {
  var sheet = ensureGcashLedgerSheet_(billingSs);
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), GCASH_LEDGER_HEADERS.length);
  var headers = lastRow >= 1
    ? sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0]
    : GCASH_LEDGER_HEADERS;
  var rows = [];
  if (lastRow >= 2) {
    var vals = sheet.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues();
    for (var i = 0; i < vals.length; i++) {
      var hasAny = vals[i].some(function (c) { return String(c || '').trim() !== ''; });
      if (!hasAny) continue;
      rows.push({ rowIndex: i + 2, values: vals[i] });
    }
  }
  var opData = readOperationalSheet_(billingSs, 'Online_Payment', 1, 0, 0, false);
  var soaData = readOperationalSheet_(billingSs, 'SOA', 1, 0, 0, false);
  return {
    config: getGcashConfig_(),
    ledger: { headers: headers, rows: rows },
    onlinePayment: { headers: opData.headers || [], rows: opData.rows || [] },
    soa: { headers: soaData.headers || [], rows: soaData.rows || [] }
  };
}

function appendGcashLedgerRow_(billingSs, rec, auditMeta) {
  var sheet = ensureGcashLedgerSheet_(billingSs);
  var dateStr = String(rec.date || '').trim();
  var typeStr = String(rec.type || 'CREDIT').trim().toUpperCase();
  if (typeStr !== 'CREDIT' && typeStr !== 'DEBIT' && typeStr !== 'OPENING') {
    typeStr = 'CREDIT';
  }
  var amountNum = parseMoneySimple_(rec.amount);
  if (!(amountNum > 0) && typeStr !== 'OPENING') {
    throw new Error('Amount must be greater than zero.');
  }
  var now = new Date();
  var entryId = String(rec.entryId || '').trim() ||
    ('GCL-' + Utilities.formatDate(now, 'Asia/Manila', 'yyyyMMddHHmmss') + '-' + Math.floor(100 + Math.random() * 900));
  var actor = String((auditMeta && auditMeta.actorUsername) || rec.encodedBy || 'User').trim();
  var rowVals = [
    entryId,
    dateStr || Utilities.formatDate(now, 'Asia/Manila', 'yyyy-MM-dd'),
    typeStr,
    Number(amountNum.toFixed(2)),
    String(rec.payeeOrSource || '').trim(),
    String(rec.accountOrRef || '').trim(),
    String(rec.remarks || '').trim(),
    String(rec.sourceFund || 'GCash').trim(),
    String(rec.screenshotLink || '').trim(),
    actor,
    now.toISOString()
  ];
  sheet.appendRow(rowVals);
  var rowIndex = sheet.getLastRow();
  try {
    appendAuditLogsSafe_([
      buildAuditEntry_({
        auditMeta: auditMeta || { actorUsername: actor, moduleSource: 'GCash Ledger' },
        dbScope: 'billing_db',
        sheetName: GCASH_LEDGER_SHEET,
        actionType: 'CREATE',
        recordKey: entryId,
        targetRowIndex: rowIndex,
        summary: 'Added GCash ' + typeStr + ' ' + formatPesoSimple_(amountNum) + (rec.payeeOrSource ? ' (' + rec.payeeOrSource + ')' : ''),
        beforeObj: null,
        afterObj: {
          EntryID: entryId,
          Date: rowVals[1],
          Type: typeStr,
          Amount: rowVals[3],
          'Payee / Source': rowVals[4],
          Remarks: rowVals[6],
          SourceFund: rowVals[7]
        }
      })
    ]);
  } catch (_) {}
  return { rowIndex: rowIndex, entryId: entryId, values: rowVals };
}

function deleteGcashLedgerRow_(billingSs, rowIndex, entryId, auditMeta) {
  var sheet = ensureGcashLedgerSheet_(billingSs);
  var lastRow = sheet.getLastRow();
  if (rowIndex < 2 || rowIndex > lastRow) {
    throw new Error('GCash ledger row #' + rowIndex + ' not found.');
  }
  var lastCol = Math.max(sheet.getLastColumn(), GCASH_LEDGER_HEADERS.length);
  var current = sheet.getRange(rowIndex, 1, 1, lastCol).getDisplayValues()[0];
  var curId = String(current[0] || '').trim();
  if (entryId && curId && curId !== entryId) {
    throw new Error('Row mismatch on GCash_Ledger (expected ' + entryId + ', found ' + curId + '). Please refresh.');
  }
  sheet.deleteRow(rowIndex);
  try {
    appendAuditLogsSafe_([
      buildAuditEntry_({
        auditMeta: auditMeta || { actorUsername: 'User', moduleSource: 'GCash Ledger' },
        dbScope: 'billing_db',
        sheetName: GCASH_LEDGER_SHEET,
        actionType: 'DELETE',
        recordKey: curId || ('Row #' + rowIndex),
        targetRowIndex: rowIndex,
        summary: 'Deleted GCash Ledger entry ' + (curId || ('Row #' + rowIndex)) + ' (' + current[2] + ' ' + current[3] + ')',
        beforeObj: { EntryID: curId, Date: current[1], Type: current[2], Amount: current[3], Remarks: current[6] },
        afterObj: null
      })
    ]);
  } catch (_) {}
  return { deleted: true, entryId: curId || entryId };
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
