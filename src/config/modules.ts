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
    label: 'SOA Processing',
    category: 'Operations',
    description:
      'Review For_Process submissions, detect RFP/Migrated duplicates, and encode or update SOA records.',
    availableNow: true,
  },
  {
    key: ModuleKey.MeterValidation,
    label: 'Meter & Usage Validation',
    category: 'Operations',
    description: 'Verify meter readings, consumption thresholds, and anomaly flags.',
    availableNow: false,
  },
  {
    key: ModuleKey.TariffComputation,
    label: 'Rate & Tariff Computation',
    category: 'Finance',
    description: 'Validate tiered utility rates, surcharges, and tax schedules.',
    availableNow: false,
  },
  {
    key: ModuleKey.InvoiceApproval,
    label: 'RFP & CV Disbursement',
    category: 'Finance',
    description:
      'Create single or multi-account RFPs (Regular SOA, Manual SOA, or Online Liquidation), release CV/Cheques, encode ORs in CV_OR, and print half-letter ledgers.',
    availableNow: true,
  },
  {
    key: ModuleKey.PaymentBatching,
    label: 'Online Payment',
    category: 'Finance',
    description:
      'Filter un-RFP’d SOAs by suggested payment method (LUT_Dropdown H:I) and queue batches into Online_Payment.',
    availableNow: true,
  },
  {
    key: ModuleKey.AccountLedger,
    label: 'Utility Accounts & Meters',
    category: 'Operations',
    description: 'Maintain facility meters, provider accounts, and cost centers.',
    availableNow: false,
  },
  {
    key: ModuleKey.AuditReports,
    label: 'Site-Wide Change Log',
    category: 'Oversight',
    description:
      'Inspect 7–14 day user change activity across all tabs with before/after diffs and safe conflict-checked revert.',
    availableNow: true,
  },
  {
    key: ModuleKey.AdminUsers,
    label: 'Admin Dashboard',
    category: 'Administration',
    description: 'Manage user accounts, password resets, access levels, and module overrides.',
    availableNow: true,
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
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
    ModuleKey.InvoiceApproval,
    ModuleKey.AccountLedger,
    ModuleKey.AuditReports,
    ModuleKey.AdminUsers,
  ],
  [AccessLevel.Supervisor]: [
    ModuleKey.BillsIntake,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
    ModuleKey.InvoiceApproval,
    ModuleKey.PaymentBatching,
    ModuleKey.AccountLedger,
    ModuleKey.AuditReports,
  ],
  [AccessLevel.Processor]: [
    ModuleKey.BillsIntake,
    ModuleKey.MeterValidation,
    ModuleKey.TariffComputation,
    ModuleKey.AccountLedger,
  ],
  [AccessLevel.Viewer]: [ModuleKey.AccountLedger, ModuleKey.AuditReports],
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
  const defaultSet = new Set<ModuleKey>(defaultsMap[user.accessLevel] || []);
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
