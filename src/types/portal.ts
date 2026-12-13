export enum AccessLevel {
  Administrator = 'administrator',
  SubAdministrator = 'sub_administrator',
  Supervisor = 'supervisor',
  Processor = 'processor',
  Viewer = 'viewer',
}

export enum ModuleKey {
  BillsIntake = 'bills_intake',
  SoaDirectory = 'soa_directory',
  PaymentBatching = 'payment_batching',
  InvoiceApproval = 'invoice_approval',
  OnlineReplenishment = 'online_replenishment',
  Reports = 'reports',
  AccountLedger = 'account_ledger',
  LegacyCutover = 'legacy_cutover',
  AuditReports = 'audit_reports',
  AdminUsers = 'admin_users',
  MeterValidation = 'meter_validation',
  TariffComputation = 'tariff_computation',
}

export enum UserStatus {
  Active = 'active',
  Disabled = 'disabled',
}

export type ConnectionMode = 'sheets_oauth' | 'apps_script';

export interface PortalModuleDefinition {
  key: ModuleKey;
  label: string;
  tabGroup:
    | '1. Billing Pipeline'
    | '2. Reports & Directories'
    | '3. Tools & Admin'
    | '4. Upcoming Modules';
  stepBadge: string;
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
