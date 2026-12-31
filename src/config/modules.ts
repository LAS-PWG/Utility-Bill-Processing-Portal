import {
  AccessLevel,
  AccessLevelDefaultsMap,
  AccessLevelDefinition,
  EffectiveModuleState,
  ModuleKey,
  PortalModuleDefinition,
  PortalUser,
} from '../types/portal';

export const DEFAULT_SPREADSHEET_ID =
  import.meta.env.VITE_SPREADSHEET_ID || '1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY';

export const USERS_SHEET_NAME = import.meta.env.VITE_USERS_SHEET_NAME || 'Users';
export const DEFAULTS_SHEET_NAME = 'AccessLevelDefaults';

export const USERS_SHEET_HEADERS = [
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
  'last_login',
] as const;

export const DEFAULTS_SHEET_HEADERS = [
  'access_level',
  'default_modules',
  'updated_at',
  'updated_by',
] as const;

export const PORTAL_MODULES: PortalModuleDefinition[] = [
  // 1. Bill Intake & SOA
  {
    key: ModuleKey.BillsIntake,
    label: 'Bill Intake · View',
    tabGroup: '1. Bill Intake & SOA',
    stepBadge: 'Bill Intake',
    isViewPermission: true,
    category: 'Operations',
    description: 'View For_Process queue, inspect bill scans, and check duplicates.',
    availableNow: true,
  },
  {
    key: ModuleKey.BillsIntakeEncode,
    label: 'Bill Intake · Encode & Save',
    tabGroup: '1. Bill Intake & SOA',
    stepBadge: 'Bill Intake',
    category: 'Operations',
    description: 'Save AI-read bills, encode manual paper bills, and set ₱0 bills into SOA.',
    availableNow: true,
  },
  {
    key: ModuleKey.SoaDirectory,
    label: 'SOA List · View & Export',
    tabGroup: '1. Bill Intake & SOA',
    stepBadge: 'SOA List',
    isViewPermission: true,
    category: 'Operations',
    description: 'Search SOA directory, inspect specific SOAs & scans, and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.SoaDirectoryEdit,
    label: 'SOA List · Edit & Cancel',
    tabGroup: '1. Bill Intake & SOA',
    stepBadge: 'SOA List',
    category: 'Operations',
    description: 'Edit existing SOA fields or cancel un-RFP’d SOA records.',
    availableNow: true,
  },
  {
    key: ModuleKey.SoaAmountOverride,
    label: 'SOA Amounts · Admin Total Override',
    tabGroup: '1. Bill Intake & SOA',
    stepBadge: 'Intake & SOA',
    category: 'Oversight',
    description:
      'Unlock manual override of auto-calculated Total Due / Amount Before Due in Bills Intake, SOA List Edit, and RFP Paper Bill (default Administrator only).',
    availableNow: true,
  },
  {
    key: ModuleKey.SoaContest,
    label: 'SOA Contested · Tag & Resolve',
    tabGroup: '1. Bill Intake & SOA',
    stepBadge: 'Contested',
    category: 'Operations',
    description: 'Mark SOAs as Contested (holding them from payment/RFP) and resolve contests across SOA List, Online Pay, and RFP Creation.',
    availableNow: true,
  },

  // 2. Online Pay
  {
    key: ModuleKey.PaymentBatching,
    label: 'Online Pay · View & Export',
    tabGroup: '2. Online Pay',
    stepBadge: 'Online Pay',
    isViewPermission: true,
    category: 'Finance',
    description: 'View un-RFP’d SOA queue, Online_Payment list, bill scans, and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlinePayQueue,
    label: 'Online Pay · Queue & Override',
    tabGroup: '2. Online Pay',
    stepBadge: 'Online Pay',
    category: 'Finance',
    description: 'Add SOAs to Online Pay, defer low-value bills to next cycle, review/override amounts & due dates, consolidate multi-month bills, or switch to Cheque.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeferOverride,
    label: 'Online Pay · Release Deferred Early (Admin Override)',
    tabGroup: '2. Online Pay',
    stepBadge: 'Online Pay',
    category: 'Finance',
    description: 'Admin override to manually release a Deferred (Next Cycle) Online SOA back into Online Pay before its next bill or maturity date.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlinePayPrfSync,
    label: 'Online Pay · PRF Sync & Outbound',
    tabGroup: '2. Online Pay',
    stepBadge: 'Online Pay',
    category: 'Finance',
    description: 'Run Sync PRF (Read-Only) and Sync PRF_Outbound_Feed to bridge PRF Schedule.',
    availableNow: true,
  },

  // 2b. Online Desk (Built-In)
  {
    key: ModuleKey.GcashView,
    label: 'GCash · View Ledger',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'GCash',
    isViewPermission: true,
    category: 'Finance',
    description: 'View GCash running balance ledger (Credits, automatic post-cutoff Online Desk Debits, and Daily Summary).',
    availableNow: true,
  },
  {
    key: ModuleKey.GcashManage,
    label: 'GCash · Add Credits & Adjustments',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'GCash',
    category: 'Finance',
    description: 'Add inward GCash Credits, manual non-SOA Debits, delete manual entries, and configure GCash Cutoff Date & tracked Source Funds.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineLossesView,
    label: 'Online Losses · View',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Losses',
    isViewPermission: true,
    category: 'Finance',
    description: 'View tagged Non-Bill SOA losses and manual loss entries in Online Pay, Online Desk, and Online Report.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineLossesManage,
    label: 'Online Losses · Tag, Add & Reverse',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Losses',
    category: 'Finance',
    description: 'Tag Non-Bill SOAs as Losses, add manual loss SOA entries, and reverse/restore loss tags (audit-logged).',
    availableNow: true,
  },

  {
    key: ModuleKey.OnlineDeskAccess,
    label: 'Online Desk · Tab Visibility',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Online Desk',
    isViewPermission: true,
    category: 'Finance',
    description: 'Show the Online Desk dropdown tab in the Portal TopBar.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskToPayView,
    label: 'Online Desk · To Pay (View)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'To Pay',
    isViewPermission: true,
    category: 'Finance',
    description: 'View Tab 1 (To Pay Online) queue, consolidated bills, and scan details.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskToPayTag,
    label: 'Online Desk · To Pay (Tag Paid)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'To Pay',
    category: 'Finance',
    description: 'Mark bills Paid Online with fees, source fund, and reference numbers.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskForRfpView,
    label: 'Online Desk · For RFP (View)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'For RFP',
    isViewPermission: true,
    category: 'Finance',
    description: 'View Tab 2 (For RFP — Paid Online bills awaiting RFP creation) and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskLiqView,
    label: 'Online Desk · Liquidation & GL (View)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Liquidation',
    isViewPermission: true,
    category: 'Finance',
    description: 'View Tab 3 (Fund Liquidation & GL Tracker), GL history, and Critical flags.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskLiqTag,
    label: 'Online Desk · Liquidation (Tag GL & Replenish)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Liquidation',
    category: 'Finance',
    description: 'Log GL_Tracker milestones and tag RFPs as Replenished in Online Desk.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskBorrowedView,
    label: 'Online Desk · Borrowed (View)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Borrowed',
    isViewPermission: true,
    category: 'Finance',
    description: 'View Tab 4 (Borrowed non-SOA funds & return status) in Online Desk.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineDeskBorrowedTag,
    label: 'Online Desk · Borrowed (Add & Tag Returned)',
    tabGroup: '2b. Online Desk (Built-In)',
    stepBadge: 'Borrowed',
    category: 'Finance',
    description: 'Add, edit, delete, and tag Borrowed entries as Returned in Online Desk.',
    availableNow: true,
  },

  // 3. RFP & CV
  {
    key: ModuleKey.InvoiceApproval,
    label: 'Create RFP · View & Draft Print',
    tabGroup: '3. RFP & CV',
    stepBadge: 'Create RFP',
    isViewPermission: true,
    category: 'Finance',
    description: 'View eligible Regular/Online RFP queues and open draft Print Window to reprint packets.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpCreate,
    label: 'Create RFP · Create',
    tabGroup: '3. RFP & CV',
    stepBadge: 'Create RFP',
    category: 'Finance',
    description: 'Create new Cheque or E-Banking RFPs (Regular SOA, Manual SOA, or Online Liquidation).',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpEditData,
    label: 'RFP · Edit Details',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    category: 'Finance',
    description: 'Edit RFP Date, Pay Type, Expected E-Banking, and line amounts on an active RFP.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpAddSoa,
    label: 'RFP · Add SOA',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    category: 'Finance',
    description: 'Append additional same-Developer & same-Payee SOAs into an existing active RFP.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpRemoveSoa,
    label: 'RFP · Remove SOA',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    category: 'Finance',
    description: 'Remove an individual SOA from an active RFP (archived as -REMOVED history, returning the SOA to Without RFP).',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpCvView,
    label: 'CV & Releases · View & Print',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    isViewPermission: true,
    category: 'Finance',
    description: 'View active RFPs, inspect line breakdowns, and print/reprint full RFP packets.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpCvRecord,
    label: 'CV & Releases · Record CV',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    category: 'Finance',
    description: 'Record CV & Cheque release or Online Liquidation CV-only release.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpCancel,
    label: 'CV & Releases · Cancel RFP',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    category: 'Finance',
    description: 'High-impact: void an active RFP, archive it to Cancelled RFPs, and return SOAs to Without RFP.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpForceAdvZero,
    label: 'CV & Releases · Force ADV / Zero Bill [TEMP]',
    tabGroup: '3. RFP & CV',
    stepBadge: 'CV & Releases',
    category: 'Oversight',
    description:
      'Temporary high-impact tool: select active Pending CV / Cheque Released RFPs and force them through Advance Payment Processing or Zero Bill auto-close (default Administrator only).',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpOrManage,
    label: 'Receipts (OR) · View & Encode',
    tabGroup: '3. RFP & CV',
    stepBadge: 'Receipts (OR)',
    isViewPermission: true,
    category: 'Finance',
    description: 'View CV_OR register, export CSV, and encode Official Receipts for released cheques.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineReplenishment,
    label: 'Replenishment · View & Verify',
    tabGroup: '3. RFP & CV',
    stepBadge: 'Replenishment',
    isViewPermission: true,
    category: 'Finance',
    description: 'Inspect 2-level online RFP checks and pull read-only paid/liquidation data from PRF Schedule.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineReplenishmentTag,
    label: 'Replenishment · Tag & Sync',
    tabGroup: '3. RFP & CV',
    stepBadge: 'Replenishment',
    category: 'Finance',
    description: 'Tag RFPs as Replenished, log Cancel Unwinds, and sync PRF_Outbound_Feed.',
    availableNow: true,
  },
  {
    key: ModuleKey.RfpCancelledView,
    label: 'Cancelled RFPs · View & Print',
    tabGroup: '3. RFP & CV',
    stepBadge: 'Cancelled',
    isViewPermission: true,
    category: 'Finance',
    description: 'View Cancelled RFPs archive, print CANCELLED COPY packets, and export history CSV.',
    availableNow: true,
  },

  // 4. Reports & Directories
  {
    key: ModuleKey.Reports,
    label: 'Account Ledger Report · View & Export',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Reports',
    isViewPermission: true,
    category: 'Oversight',
    description: 'View and print 12-month Account Historical Ledgers (with Advance/Credit & RFP/CV/OR breakdowns) and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.CvReport,
    label: 'CV Report · Generate & Export',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Reports',
    isViewPermission: true,
    category: 'Oversight',
    description: 'Generate multi-month CV Report matrices by account (Account ID, Service Rate, RFP Amount/No, CV No/Date) and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.HartReport,
    label: 'HART Report · Generate & Export',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Reports',
    isViewPermission: true,
    category: 'Oversight',
    description: 'Generate multi-month HART Report matrices across all accounts (Service ID, CAN, Provider, Blk & Lot, Pay Type, Amount Paid, Consumption, RFP/CV dates) and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineReport,
    label: 'Online Payment Report · View & Export',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Reports',
    isViewPermission: true,
    category: 'Oversight',
    description: 'View Online Payment Report with date range, status, source fund breakdown, print view, and plain-number CSV export.',
    availableNow: true,
  },
  {
    key: ModuleKey.HistoricalArchive,
    label: 'Historical Archive · View & Export',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Reports',
    isViewPermission: true,
    category: 'Oversight',
    description: 'Load multi-year Historical Archive tabs (Archive_YYYY) on demand, inspect historical records by Account/AccntID, and export CSV reports.',
    availableNow: true,
  },
  {
    key: ModuleKey.AccountLedger,
    label: 'Accounts Directory · View',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Accounts',
    isViewPermission: true,
    category: 'Operations',
    description: 'Search accounts (LUT_Accnts), inspect linked account numbers, usage history, and status timelines.',
    availableNow: true,
  },
  {
    key: ModuleKey.AccountsManage,
    label: 'Accounts Directory · Manage',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Accounts',
    category: 'Operations',
    description: 'Add accounts, edit profiles, change account numbers, and log usage or status updates.',
    availableNow: true,
  },
  {
    key: ModuleKey.BillersView,
    label: 'Billers Directory · View',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Billers',
    isViewPermission: true,
    category: 'Operations',
    description: 'View canonical billers (LUT_Billers), default pay methods, RFP formats, and OCR aliases.',
    availableNow: true,
  },
  {
    key: ModuleKey.BillersManage,
    label: 'Billers Directory · Manage',
    tabGroup: '4. Reports & Directories',
    stepBadge: 'Billers',
    category: 'Operations',
    description: 'Add, edit, or deactivate biller profiles and OCR alias mappings.',
    availableNow: true,
  },

  // 5. Tools & Admin
  {
    key: ModuleKey.ApprovalQueue,
    label: 'Approvals · Review & Approve',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Approvals',
    category: 'Oversight',
    description:
      'Review pending RFP Edit, RFP Cancel/Transfer, and SOA Edit requests, inspect Before/After diffs, and Approve or Reject them.',
    availableNow: true,
  },
  {
    key: ModuleKey.BypassApproval,
    label: 'Approvals · Direct Edit & Cancel (No Approval Needed)',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Approvals',
    category: 'Oversight',
    description:
      'When allowed, user can freely Edit SOAs and Edit/Cancel/Transfer RFPs immediately. When unchecked, those actions submit a Pending Approval Request instead.',
    availableNow: true,
  },
  {
    key: ModuleKey.ConcurrencyForceUnlock,
    label: 'Concurrency · Force Unlock',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Concurrency',
    category: 'Oversight',
    description:
      'Break or take over another user’s active soft-lock on a Bills Intake item or Create RFP SOA (e.g., if a user closed their laptop mid-edit).',
    availableNow: true,
  },
  {
    key: ModuleKey.LegacyCutover,
    label: '2026 Cutover · Access',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Tools · Cutover',
    category: 'Administration',
    description: 'Promote Migrated_Bills_2026 rows to live, track Old DB Closeout, and run formula-safe rollbacks.',
    availableNow: true,
  },
  {
    key: ModuleKey.AuditReports,
    label: 'Activity Log · View & Export',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Tools · Activity Log',
    isViewPermission: true,
    category: 'Oversight',
    description: 'Inspect 7–14 day site-wide change history, before/after diffs, and export CSV.',
    availableNow: true,
  },
  {
    key: ModuleKey.AuditRevert,
    label: 'Activity Log · Revert',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Tools · Activity Log',
    category: 'Oversight',
    description: 'Execute conflict-checked Revert / Remove on logged changes (Prune stays Administrator-only).',
    availableNow: true,
  },
  {
    key: ModuleKey.AdminUsers,
    label: 'Admin · User Directory',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Tools · Admin',
    category: 'Administration',
    description: 'View, add, edit, reset passwords, and manage per-user module overrides (Migration/Workbooks/Scripts stay Admin-only).',
    availableNow: true,
  },
  {
    key: ModuleKey.AdminRoles,
    label: 'Admin · Role Defaults',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Tools · Admin',
    category: 'Administration',
    description: 'View Role Defaults matrix (editing defaults stays Administrator-only).',
    availableNow: true,
  },
  {
    key: ModuleKey.SpecialRulesView,
    label: 'Admin · Special Rules (View)',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Special Rules',
    isViewPermission: true,
    category: 'Administration',
    description:
      'Open the Admin Special Rules window to view biller-specific exceptions (e.g. Bocaue Water District Alt Account No. on RFP print files) and all built-in system rules.',
    availableNow: true,
  },
  {
    key: ModuleKey.SpecialRulesManage,
    label: 'Admin · Special Rules (Manage)',
    tabGroup: '5. Tools & Admin',
    stepBadge: 'Special Rules',
    category: 'Administration',
    description:
      'Add, edit, enable/disable, and delete biller-specific special rules in Google Sheets (Special_Rules) with full Activity Log auditing.',
    availableNow: true,
  },

  // 6. Upcoming Modules
  {
    key: ModuleKey.MeterValidation,
    label: 'Meter & Usage Validation',
    tabGroup: '6. Upcoming Modules',
    stepBadge: 'Upcoming',
    category: 'Operations',
    description: 'Verify meter readings, consumption thresholds, and anomaly flags.',
    availableNow: false,
  },
  {
    key: ModuleKey.TariffComputation,
    label: 'Rate & Tariff Computation',
    tabGroup: '6. Upcoming Modules',
    stepBadge: 'Upcoming',
    category: 'Finance',
    description: 'Validate tiered utility rates, surcharges, and tax schedules.',
    availableNow: false,
  },
];

export const MODULE_BY_KEY: Record<ModuleKey, PortalModuleDefinition> = PORTAL_MODULES.reduce(
  (acc, item) => {
    acc[item.key] = item;
    return acc;
  },
  {} as Record<ModuleKey, PortalModuleDefinition>
);

export const ALL_MODULE_KEYS: ModuleKey[] = PORTAL_MODULES.map((m) => m.key);

export const ACCESS_LEVELS: AccessLevelDefinition[] = [
  {
    level: AccessLevel.Administrator,
    label: 'Administrator',
    shortDescription: 'Full system governance, default module matrix editing, and all accounts.',
    rank: 100,
    canAccessAdmin: true,
    canEditDefaults: true,
    canManageAdmins: true,
  },
  {
    level: AccessLevel.SubAdministrator,
    label: 'Sub Administrator',
    shortDescription: 'Manages non-administrator accounts, password resets, and per-user overrides.',
    rank: 80,
    canAccessAdmin: true,
    canEditDefaults: false,
    canManageAdmins: false,
  },
  {
    level: AccessLevel.Supervisor,
    label: 'Billing Supervisor',
    shortDescription: 'Oversees intake, validation, approvals, and audit reporting.',
    rank: 60,
    canAccessAdmin: false,
    canEditDefaults: false,
    canManageAdmins: false,
  },
  {
    level: AccessLevel.Processor,
    label: 'Billing Processor',
    shortDescription: 'Handles daily bill capture, meter checks, and rate verification.',
    rank: 40,
    canAccessAdmin: false,
    canEditDefaults: false,
    canManageAdmins: false,
  },
  {
    level: AccessLevel.Viewer,
    label: 'Auditor / Viewer',
    shortDescription: 'Read-only visibility into utility accounts and variance reports.',
    rank: 20,
    canAccessAdmin: false,
    canEditDefaults: false,
    canManageAdmins: false,
  },
];

export const ACCESS_LEVEL_BY_KEY: Record<AccessLevel, AccessLevelDefinition> = ACCESS_LEVELS.reduce(
  (acc, item) => {
    acc[item.level] = item;
    return acc;
  },
  {} as Record<AccessLevel, AccessLevelDefinition>
);

export const INITIAL_ACCESS_LEVEL_DEFAULTS: AccessLevelDefaultsMap = {
  [AccessLevel.Administrator]: [...ALL_MODULE_KEYS],
  [AccessLevel.SubAdministrator]: ALL_MODULE_KEYS.filter(
    (k) =>
      k !== ModuleKey.SoaAmountOverride &&
      k !== ModuleKey.RfpForceAdvZero &&
      k !== ModuleKey.OnlineDeferOverride
  ),
  [AccessLevel.Supervisor]: [
    ModuleKey.BillsIntake,
    ModuleKey.BillsIntakeEncode,
    ModuleKey.SoaDirectory,
    ModuleKey.SoaDirectoryEdit,
    ModuleKey.SoaContest,
    ModuleKey.PaymentBatching,
    ModuleKey.OnlinePayQueue,
    ModuleKey.OnlinePayPrfSync,
    ModuleKey.OnlineDeskAccess,
    ModuleKey.OnlineDeskToPayView,
    ModuleKey.OnlineDeskToPayTag,
    ModuleKey.OnlineDeskForRfpView,
    ModuleKey.OnlineDeskLiqView,
    ModuleKey.OnlineDeskLiqTag,
    ModuleKey.OnlineDeskBorrowedView,
    ModuleKey.OnlineDeskBorrowedTag,
    ModuleKey.GcashView,
    ModuleKey.OnlineLossesView,
    ModuleKey.OnlineLossesManage,
    ModuleKey.InvoiceApproval,
    ModuleKey.RfpCreate,
    ModuleKey.RfpEditData,
    ModuleKey.RfpAddSoa,
    ModuleKey.RfpRemoveSoa,
    ModuleKey.RfpCvView,
    ModuleKey.RfpCvRecord,
    ModuleKey.RfpCancel,
    ModuleKey.RfpOrManage,
    ModuleKey.OnlineReplenishment,
    ModuleKey.OnlineReplenishmentTag,
    ModuleKey.RfpCancelledView,
    ModuleKey.Reports,
    ModuleKey.CvReport,
    ModuleKey.HartReport,
    ModuleKey.OnlineReport,
    ModuleKey.HistoricalArchive,
    ModuleKey.AccountLedger,
    ModuleKey.AccountsManage,
    ModuleKey.BillersView,
    ModuleKey.BillersManage,
    ModuleKey.ApprovalQueue,
    ModuleKey.ConcurrencyForceUnlock,
    ModuleKey.AuditReports,
    ModuleKey.SpecialRulesView,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
  ],
  [AccessLevel.Processor]: [
    ModuleKey.BillsIntake,
    ModuleKey.BillsIntakeEncode,
    ModuleKey.SoaDirectory,
    ModuleKey.SoaDirectoryEdit,
    ModuleKey.SoaContest,
    ModuleKey.PaymentBatching,
    ModuleKey.OnlinePayQueue,
    ModuleKey.OnlineDeskAccess,
    ModuleKey.OnlineDeskToPayView,
    ModuleKey.OnlineDeskForRfpView,
    ModuleKey.OnlineDeskLiqView,
    ModuleKey.OnlineDeskBorrowedView,
    ModuleKey.Reports,
    ModuleKey.CvReport,
    ModuleKey.HartReport,
    ModuleKey.OnlineReport,
    ModuleKey.HistoricalArchive,
    ModuleKey.AccountLedger,
    ModuleKey.BillersView,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
  ],
  [AccessLevel.Viewer]: [
    ModuleKey.SoaDirectory,
    ModuleKey.RfpCvView,
    ModuleKey.RfpCancelledView,
    ModuleKey.Reports,
    ModuleKey.CvReport,
    ModuleKey.HartReport,
    ModuleKey.OnlineReport,
    ModuleKey.HistoricalArchive,
    ModuleKey.AccountLedger,
    ModuleKey.BillersView,
    ModuleKey.AuditReports,
  ],
};

export function isValidAccessLevel(value: string): value is AccessLevel {
  return Object.values(AccessLevel).includes(value as AccessLevel);
}

export function isValidModuleKey(value: string): value is ModuleKey {
  return Object.values(ModuleKey).includes(value as ModuleKey);
}

export function parseModuleList(raw: string | undefined): ModuleKey[] {
  if (!raw) return [];
  const unique = new Set<ModuleKey>();
  for (const part of raw.split(',')) {
    const cleaned = part.trim();
    if (isValidModuleKey(cleaned)) {
      unique.add(cleaned);
    }
  }
  return Array.from(unique);
}

export function serializeModuleList(modules: ModuleKey[]): string {
  return Array.from(new Set(modules)).join(',');
}

/**
 * Computes effective module access for a user:
 * Effective = (AccessLevelDefaults[user.accessLevel] ∪ user.addedModules) \ user.removedModules
 */
export function computeEffectiveModules(
  user: Pick<PortalUser, 'accessLevel' | 'addedModules' | 'removedModules'>,
  defaultsMap: AccessLevelDefaultsMap
): EffectiveModuleState[] {
  // Administrator always inherits all registered modules by default (including newly introduced
  // modules not yet saved to an older AccessLevelDefaults sheet row) unless explicitly removed.
  const baseDefaults =
    user.accessLevel === AccessLevel.Administrator
      ? Array.from(new Set([...ALL_MODULE_KEYS, ...(defaultsMap[user.accessLevel] || [])]))
      : defaultsMap[user.accessLevel] || [];
  const defaultSet = new Set<ModuleKey>(baseDefaults);
  const addedSet = new Set<ModuleKey>(user.addedModules || []);
  const removedSet = new Set<ModuleKey>(user.removedModules || []);

  return ALL_MODULE_KEYS.map((key) => {
    const inDefault = defaultSet.has(key);
    const inAdded = addedSet.has(key);
    const inRemoved = removedSet.has(key);

    if (inRemoved) {
      return {
        key,
        granted: false,
        source: inDefault ? 'removed' : 'none',
      };
    }
    if (inAdded && !inDefault) {
      return {
        key,
        granted: true,
        source: 'added',
      };
    }
    if (inDefault) {
      return {
        key,
        granted: true,
        source: 'default',
      };
    }
    return {
      key,
      granted: false,
      source: 'none',
    };
  });
}

export function getGrantedModuleKeys(
  user: Pick<PortalUser, 'accessLevel' | 'addedModules' | 'removedModules'>,
  defaultsMap: AccessLevelDefaultsMap
): ModuleKey[] {
  return computeEffectiveModules(user, defaultsMap)
    .filter((entry) => entry.granted)
    .map((entry) => entry.key);
}

export function userHasModule(
  user: Pick<PortalUser, 'accessLevel' | 'addedModules' | 'removedModules'>,
  defaultsMap: AccessLevelDefaultsMap,
  moduleKey: ModuleKey
): boolean {
  return getGrantedModuleKeys(user, defaultsMap).includes(moduleKey);
}
