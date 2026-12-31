export enum AccessLevel {
  Administrator = 'administrator',
  SubAdministrator = 'sub_administrator',
  Supervisor = 'supervisor',
  Processor = 'processor',
  Viewer = 'viewer',
}

export enum ModuleKey {
  // 1. Bill Intake & SOA
  BillsIntake = 'bills_intake',
  BillsIntakeEncode = 'bills_intake_encode',
  SoaDirectory = 'soa_directory',
  SoaDirectoryEdit = 'soa_directory_edit',
  SoaAmountOverride = 'soa_amount_override',
  SoaContest = 'soa_contest',
  // 2. Online Pay
  PaymentBatching = 'payment_batching',
  OnlinePayQueue = 'online_pay_queue',
  OnlineDeferOverride = 'online_defer_override',
  OnlinePayPrfSync = 'online_pay_prf_sync',
  // 2b. Online Desk (Built-In)
  OnlineDeskAccess = 'online_desk_access',
  OnlineDeskToPayView = 'online_desk_to_pay_view',
  OnlineDeskToPayTag = 'online_desk_to_pay_tag',
  OnlineDeskForRfpView = 'online_desk_for_rfp_view',
  OnlineDeskLiqView = 'online_desk_liq_view',
  OnlineDeskLiqTag = 'online_desk_liq_tag',
  OnlineDeskBorrowedView = 'online_desk_borrowed_view',
  OnlineDeskBorrowedTag = 'online_desk_borrowed_tag',
  // 2c. GCash Ledger & Losses
  GcashView = 'gcash_view',
  GcashManage = 'gcash_manage',
  OnlineLossesView = 'online_losses_view',
  OnlineLossesManage = 'online_losses_manage',
  // 3. RFP & CV
  InvoiceApproval = 'invoice_approval',
  RfpCreate = 'rfp_create',
  RfpEditData = 'rfp_edit_data',
  RfpAddSoa = 'rfp_add_soa',
  RfpRemoveSoa = 'rfp_remove_soa',
  RfpCvView = 'rfp_cv_view',
  RfpCvRecord = 'rfp_cv_record',
  RfpCancel = 'rfp_cancel',
  RfpForceAdvZero = 'rfp_force_adv_zero',
  RfpOrManage = 'rfp_or_view_encode',
  OnlineReplenishment = 'online_replenishment',
  OnlineReplenishmentTag = 'online_replenishment_tag',
  RfpCancelledView = 'rfp_cancelled_view',
  // 4. Reports & Directories
  Reports = 'reports',
  CvReport = 'cv_report',
  HartReport = 'hart_report',
  OnlineReport = 'online_report',
  HistoricalArchive = 'historical_archive',
  AccountLedger = 'account_ledger',
  AccountsManage = 'accounts_manage',
  BillersView = 'billers_view',
  BillersManage = 'billers_manage',
  // 5. Tools & Admin
  ApprovalQueue = 'approval_queue',
  BypassApproval = 'bypass_approval',
  ConcurrencyForceUnlock = 'concurrency_force_unlock',
  LegacyCutover = 'legacy_cutover',
  AuditReports = 'audit_reports',
  AuditRevert = 'audit_revert',
  AdminUsers = 'admin_users',
  AdminRoles = 'admin_roles',
  SpecialRulesView = 'special_rules_view',
  SpecialRulesManage = 'special_rules_manage',
  // 6. Upcoming
  MeterValidation = 'meter_validation',
  TariffComputation = 'tariff_computation',
}

export enum UserStatus {
  Active = 'active',
  Disabled = 'disabled',
}

export type ConnectionMode = 'sheets_oauth' | 'apps_script';

export type ModuleTabGroup =
  | '1. Bill Intake & SOA'
  | '2. Online Pay'
  | '2b. Online Desk (Built-In)'
  | '3. RFP & CV'
  | '4. Reports & Directories'
  | '5. Tools & Admin'
  | '6. Upcoming Modules';

export interface PortalModuleDefinition {
  key: ModuleKey;
  label: string;
  tabGroup: ModuleTabGroup;
  stepBadge: string;
  isViewPermission?: boolean;
  category: 'Operations' | 'Finance' | 'Oversight' | 'Administration';
  description: string;
  availableNow: boolean;
}

export interface AccessLevelDefinition {
  level: AccessLevel;
  label: string;
  shortDescription: string;
  rank: number;
  canAccessAdmin: boolean;
  canEditDefaults: boolean;
  canManageAdmins: boolean;
}

export interface PortalUser {
  rowIndex: number; // 1-indexed row number in Google Sheet (row 1 = headers, >=2 = user)
  userId: string;
  username: string;
  fullName: string;
  email: string;
  accessLevel: AccessLevel;
  defaultPasswordHash: string;
  currentPasswordHash: string;
  addedModules: ModuleKey[];
  removedModules: ModuleKey[];
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
  lastLogin: string;
}

export type AccessLevelDefaultsMap = Record<AccessLevel, ModuleKey[]>;

export interface EffectiveModuleState {
  key: ModuleKey;
  granted: boolean;
  source: 'default' | 'added' | 'removed' | 'none';
}

export interface SpreadsheetInspection {
  spreadsheetId: string;
  spreadsheetTitle: string;
  sheetTitles: string[];
  hasUsersSheet: boolean;
  hasDefaultsSheet: boolean;
}

export interface ConfirmDialogState {
  title: string;
  description: string;
  details?: string[];
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => Promise<void>;
}
