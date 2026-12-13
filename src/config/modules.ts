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
  {
    key: ModuleKey.BillsIntake,
    label: 'Bill Intake (SOA Processing)',
    tabGroup: '1. Billing Pipeline',
    stepBadge: 'Step 1 · Bill Intake',
    category: 'Operations',
    description:
      'Review For_Process submissions, detect RFP/Migrated duplicates, and encode or update SOA records.',
    availableNow: true,
  },
  {
    key: ModuleKey.SoaDirectory,
    label: 'SOA List (Directory)',
    tabGroup: '1. Billing Pipeline',
    stepBadge: 'Step 2 · SOA List',
    category: 'Operations',
    description:
      'Search, filter, export, and edit encoded SOA records with live disbursement lifecycle status.',
    availableNow: true,
  },
  {
    key: ModuleKey.PaymentBatching,
    label: 'Online Pay (PRF Queue)',
    tabGroup: '1. Billing Pipeline',
    stepBadge: 'Step 3 · Online Pay',
    category: 'Finance',
    description:
      'Review latest bill scans, consolidate multi-month bills, queue Online_Payment batches, and sync PRF_Outbound_Feed.',
    availableNow: true,
  },
  {
    key: ModuleKey.InvoiceApproval,
    label: 'RFP & CV Disbursement',
    tabGroup: '1. Billing Pipeline',
    stepBadge: 'Step 4a · RFP & CV',
    category: 'Finance',
    description:
      'Create single or multi-account RFPs (Regular SOA, Manual SOA, or Online Liquidation), release CV/Cheques, encode ORs in CV_OR, and print smart packets.',
    availableNow: true,
  },
  {
    key: ModuleKey.OnlineReplenishment,
    label: 'Online Replenishment (PRF)',
    tabGroup: '1. Billing Pipeline',
    stepBadge: 'Step 4b · Replenishment',
    category: 'Finance',
    description:
      'Run 2-level online RFP verification against PRF Schedule (read-only) and tag fund replenishments independently of CV release.',
    availableNow: true,
  },
  {
    key: ModuleKey.Reports,
    label: 'Reports & Account Ledgers',
    tabGroup: '2. Reports & Directories',
    stepBadge: 'Tab 5 · Reports',
    category: 'Oversight',
    description:
      'View and print 12-month Account Historical Ledgers (with Advance/Credit balances, RFP/CV/OR breakdowns) and export CSVs.',
    availableNow: true,
  },
  {
    key: ModuleKey.AccountLedger,
    label: 'Accounts & Billers Directory',
    tabGroup: '2. Reports & Directories',
    stepBadge: 'Tab 6 · Accounts',
    category: 'Operations',
    description:
      'Manage effective-dated accounts (LUT_Accnts, LUT_AccntUsage, LUT_AccntStatus) and biller master directory (LUT_Billers).',
    availableNow: true,
  },
  {
    key: ModuleKey.LegacyCutover,
    label: '2026 Cutover & Old DB Closeout',
    tabGroup: '3. Tools & Admin',
    stepBadge: 'Tools · Cutover',
    category: 'Administration',
    description:
      'Promote in-flight 2026 Migrated_Bills_2026 rows to live, track Old DB Closeout changes, and run formula-safe rollbacks.',
    availableNow: true,
  },
  {
    key: ModuleKey.AuditReports,
    label: 'Activity Log & Revert',
    tabGroup: '3. Tools & Admin',
    stepBadge: 'Tools · Activity Log',
    category: 'Oversight',
    description:
      'Inspect 7–14 day user change activity across all tabs with before/after diffs, safe conflict-checked revert, and Admin-only prune.',
    availableNow: true,
  },
  {
    key: ModuleKey.AdminUsers,
    label: 'Admin Console',
    tabGroup: '3. Tools & Admin',
    stepBadge: 'Tools · Admin',
    category: 'Administration',
    description:
      'Manage user accounts, password resets, role default modules, per-user overrides, migrations, and Apps Script tools.',
    availableNow: true,
  },
  {
    key: ModuleKey.MeterValidation,
    label: 'Meter & Usage Validation',
    tabGroup: '4. Upcoming Modules',
    stepBadge: 'Upcoming',
    category: 'Operations',
    description: 'Verify meter readings, consumption thresholds, and anomaly flags.',
    availableNow: false,
  },
  {
    key: ModuleKey.TariffComputation,
    label: 'Rate & Tariff Computation',
    tabGroup: '4. Upcoming Modules',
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
  [AccessLevel.SubAdministrator]: [
    ModuleKey.BillsIntake,
    ModuleKey.SoaDirectory,
    ModuleKey.PaymentBatching,
    ModuleKey.InvoiceApproval,
    ModuleKey.OnlineReplenishment,
    ModuleKey.Reports,
    ModuleKey.AccountLedger,
    ModuleKey.LegacyCutover,
    ModuleKey.AuditReports,
    ModuleKey.AdminUsers,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
  ],
  [AccessLevel.Supervisor]: [
    ModuleKey.BillsIntake,
    ModuleKey.SoaDirectory,
    ModuleKey.PaymentBatching,
    ModuleKey.InvoiceApproval,
    ModuleKey.OnlineReplenishment,
    ModuleKey.Reports,
    ModuleKey.AccountLedger,
    ModuleKey.AuditReports,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
  ],
  [AccessLevel.Processor]: [
    ModuleKey.BillsIntake,
    ModuleKey.SoaDirectory,
    ModuleKey.PaymentBatching,
    ModuleKey.Reports,
    ModuleKey.AccountLedger,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
  ],
  [AccessLevel.Viewer]: [
    ModuleKey.SoaDirectory,
    ModuleKey.Reports,
    ModuleKey.AccountLedger,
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
