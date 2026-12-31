import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Check,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  KeyRound,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Shield,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  ACCESS_LEVELS,
  ACCESS_LEVEL_BY_KEY,
  INITIAL_ACCESS_LEVEL_DEFAULTS,
  PORTAL_MODULES,
  computeEffectiveModules,
} from '../config/modules';
import { PortalRoute } from '../types/navigation';
import {
  AccessLevel,
  AccessLevelDefaultsMap,
  ConfirmDialogState,
  ModuleKey,
  PortalUser,
  SpreadsheetInspection,
  UserStatus,
} from '../types/portal';
import {
  DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  DatabaseConfig,
} from '../services/sheetsDatabase';
import {
  LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID,
  PRF_SCHEDULE_SPREADSHEET_ID,
} from '../services/billingService';
import { DEFAULT_AUDIT_LOG_SPREADSHEET_ID } from '../types/audit';
import { HISTORICAL_ARCHIVE_SPREADSHEET_ID } from '../types/archive';
import { EXTERNAL_OUTBOUND_SPREADSHEET_ID } from '../types/billing';
import { hashPassword } from '../utils/crypto';
import { AccountMigrationPanel } from './AccountMigrationPanel';
import { HistoricalArchiveMigrationPanel } from './HistoricalArchiveMigrationPanel';
import { OnlineDeskAccessPanel } from './OnlineDeskAccessPanel';
import { PasswordResetModal } from './PasswordResetModal';
import { Phase2SchemaOutboundPanel } from './Phase2SchemaOutboundPanel';
import { SpecialRulesAdminPanel } from './SpecialRulesAdminPanel';
import { UserEditorModal } from './UserEditorModal';

export type AdminTab =
  | 'users'
  | 'defaults'
  | 'special_rules'
  | 'notifications'
  | 'online_desk'
  | 'phase2_schema'
  | 'migration'
  | 'workbooks'
  | 'scripts';

type ScriptTabKey = 'apps_script' | 'setup_guide';

const SCRIPT_DEFINITIONS: Array<{
  key: ScriptTabKey;
  label: string;
  filename: string;
  path: string;
  description: string;
}> = [
  {
    key: 'apps_script',
    label: 'Code.gs (Unified Bridge)',
    filename: 'Code.gs',
    path: 'scripts/google-apps-script/Code.gs',
    description:
      'Unified Apps Script Web App strictly isolating User DB (1Wxh...YaY), Operational Billing DB (1gcA...swc), Dedicated Change Log DB (1Dz-...MxY), Dedicated Historical Archive DB (1JFx...4mc), and External Outbound Status DB (1yUb...NUA). Loaded on demand to keep Admin Console fast.',
  },
  {
    key: 'setup_guide',
    label: 'Deployment Guide',
    filename: 'README.md',
    path: 'scripts/google-apps-script/README.md',
    description:
      'Step-by-step instructions to publish Code.gs and connect it to GitHub Pages.',
  },
];

interface AdminNavSection {
  group: string;
  items: Array<{
    key: AdminTab;
    label: string;
    subtitle: string;
    icon: typeof Users;
  }>;
}

const ADMIN_NAV_GROUPS: AdminNavSection[] = [
  {
    group: 'Access & People',
    items: [
      {
        key: 'users',
        label: 'User Directory',
        subtitle: 'Accounts, passwords & overrides',
        icon: Users,
      },
      {
        key: 'defaults',
        label: 'Role Defaults',
        subtitle: 'Module access by access level',
        icon: Shield,
      },
      {
        key: 'online_desk',
        label: 'Online Desk Access',
        subtitle: 'Per-PIC no-login links & scopes',
        icon: KeyRound,
      },
    ],
  },
  {
    group: 'Rules & Governance',
    items: [
      {
        key: 'special_rules',
        label: 'Special Rules',
        subtitle: 'Biller exceptions & all system rules',
        icon: SlidersHorizontal,
      },
      {
        key: 'notifications',
        label: 'Notifications & Alerts',
        subtitle: 'Daily PHT schedule & manual run',
        icon: Bell,
      },
    ],
  },
  {
    group: 'Data & Migration',
    items: [
      {
        key: 'phase2_schema',
        label: 'Lean Schema & Outbound',
        subtitle: 'Phase 2A slimming & 2B feeds',
        icon: Layers,
      },
      {
        key: 'migration',
        label: 'Migration & Cleanup',
        subtitle: '2026 archive & test data wipe',
        icon: ArrowRightLeft,
      },
      {
        key: 'workbooks',
        label: 'Workbooks & Health',
        subtitle: 'User DB schema & connection status',
        icon: Database,
      },
    ],
  },
  {
    group: 'System & Developer',
    items: [
      {
        key: 'scripts',
        label: 'Scripts & Tools',
        subtitle: 'Code.gs bridge & hash utility',
        icon: Code2,
      },
    ],
  },
];

interface AdminDashboardProps {
  currentUser: PortalUser;
  users: PortalUser[];
  defaultsMap: AccessLevelDefaultsMap;
  dbConfig: DatabaseConfig;
  inspection: SpreadsheetInspection | null;
  isLoading: boolean;
  googleConnected: boolean;
  googleAccountEmail: string | null;
  isConnectingGoogle: boolean;
  canAdminUsers?: boolean;
  canAdminRoles?: boolean;
  canViewSpecialRules?: boolean;
  canManageSpecialRules?: boolean;
  onConnectGoogleReadOnly: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onNavigate?: (route: PortalRoute) => void;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onCreateUser: (user: Omit<PortalUser, 'rowIndex'>) => Promise<void>;
  onUpdateUser: (user: PortalUser) => Promise<void>;
  onDeleteUser: (user: PortalUser) => Promise<void>;
  onSaveDefaults: (nextDefaults: AccessLevelDefaultsMap) => Promise<void>;
  onInitializeSheets: () => Promise<void>;
}

export function AdminDashboard({
  currentUser,
  users,
  defaultsMap,
  dbConfig,
  inspection,
  isLoading,
  googleConnected,
  googleAccountEmail,
  isConnectingGoogle,
  canAdminUsers = true,
  canAdminRoles = true,
  canViewSpecialRules = true,
  canManageSpecialRules = true,
  onConnectGoogleReadOnly,
  onRefresh,
  onNavigate,
  onRequestConfirm,
  onCreateUser,
  onUpdateUser,
  onDeleteUser,
  onSaveDefaults,
  onInitializeSheets,
}: AdminDashboardProps) {
  const isFullAdmin = currentUser.accessLevel === AccessLevel.Administrator;
  const canAccessSpecialRulesTab = canViewSpecialRules || canManageSpecialRules;

  const isTabAllowed = (tab: AdminTab): boolean => {
    if (tab === 'users') return canAdminUsers;
    if (tab === 'defaults') return canAdminRoles;
    if (tab === 'special_rules') return canAccessSpecialRulesTab;
    return isFullAdmin || canAdminUsers;
  };

  const visibleNavGroups = useMemo(
    () =>
      ADMIN_NAV_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) => isTabAllowed(item.key)),
      })).filter((group) => group.items.length > 0),
    [canAdminUsers, canAdminRoles, canAccessSpecialRulesTab, isFullAdmin]
  );

  const firstAllowedTab: AdminTab = visibleNavGroups[0]?.items[0]?.key || 'users';
  const [activeTab, setActiveTab] = useState<AdminTab>(firstAllowedTab);
  const resolvedTab: AdminTab = isTabAllowed(activeTab) ? activeTab : firstAllowedTab;
  const [activeScriptKey, setActiveScriptKey] = useState<ScriptTabKey>('apps_script');
  const [copiedScriptKey, setCopiedScriptKey] = useState<ScriptTabKey | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<'all' | AccessLevel>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | UserStatus>('all');

  const [editorState, setEditorState] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    user: PortalUser | null;
  }>({ open: false, mode: 'create', user: null });

  const [resetTarget, setResetTarget] = useState<PortalUser | null>(null);
  const [recentCredentialBanner, setRecentCredentialBanner] = useState<{
    username: string;
    fullName: string;
    tempPassword: string;
  } | null>(null);
  const [copiedBanner, setCopiedBanner] = useState(false);

  // Draft state for Access Level Default Modules Matrix
  const [draftDefaults, setDraftDefaults] = useState<AccessLevelDefaultsMap>(defaultsMap);
  const [defaultsDirty, setDefaultsDirty] = useState(false);

  // Lazy-loaded raw script contents (loaded only when user opens Scripts & Tools)
  const [loadedScripts, setLoadedScripts] = useState<Partial<Record<ScriptTabKey, string>>>({});
  const [isLoadingScript, setIsLoadingScript] = useState(false);

  useEffect(() => {
    if (resolvedTab !== 'scripts') return;
    if (loadedScripts[activeScriptKey] !== undefined) return;
    let cancelled = false;
    setIsLoadingScript(true);
    const loader =
      activeScriptKey === 'apps_script'
        ? import('../../scripts/google-apps-script/Code.gs?raw')
        : import('../../scripts/google-apps-script/README.md?raw');
    loader
      .then((mod) => {
        if (!cancelled) {
          setLoadedScripts((prev) => ({ ...prev, [activeScriptKey]: mod.default }));
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingScript(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resolvedTab, activeScriptKey, loadedScripts]);

  const appsScriptVersion = useMemo(() => {
    const src = loadedScripts.apps_script || '';
    return src.match(/version:\s*'([^']+)'/)?.[1] || '2.8.6';
  }, [loadedScripts.apps_script]);

  // Standalone PBKDF2 Hash Generator in Scripts & Tools
  const [plainInput, setPlainInput] = useState('');
  const [generatedHash, setGeneratedHash] = useState('');
  const [copiedHash, setCopiedHash] = useState(false);

  // Keep draftDefaults synced when not dirty
  const effectiveDraftDefaults = defaultsDirty ? draftDefaults : defaultsMap;

  const stats = useMemo(() => {
    const total = users.length;
    const active = users.filter((u) => u.status === UserStatus.Active).length;
    const pendingRotation = users.filter((u) => !u.currentPasswordHash.trim()).length;
    const withOverrides = users.filter(
      (u) => u.addedModules.length > 0 || u.removedModules.length > 0
    ).length;
    return { total, active, pendingRotation, withOverrides };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (levelFilter !== 'all' && u.accessLevel !== levelFilter) return false;
      if (statusFilter !== 'all' && u.status !== statusFilter) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.userId.toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, levelFilter, statusFilter]);

  const canManageTarget = (target: PortalUser): boolean => {
    if (isFullAdmin) return true;
    return target.accessLevel !== AccessLevel.Administrator;
  };

  const handleApplyRoleGroupPreset = (
    level: AccessLevel,
    groupMods: typeof PORTAL_MODULES,
    preset: 'all' | 'view_only' | 'remove_all'
  ) => {
    if (!isFullAdmin) return;
    setDraftDefaults((prev) => {
      const base = prev || { ...defaultsMap };
      const currentSet = new Set<ModuleKey>(base[level] || []);
      for (const mod of groupMods) {
        if (level === AccessLevel.Administrator && mod.key === ModuleKey.AdminUsers) continue;
        const want =
          preset === 'all' ? true : preset === 'view_only' ? Boolean(mod.isViewPermission) : false;
        if (want) currentSet.add(mod.key);
        else currentSet.delete(mod.key);
      }
      return {
        ...base,
        [level]: Array.from(currentSet),
      };
    });
  };

  const handleToggleDefaultModule = (level: AccessLevel, moduleKey: ModuleKey) => {
    if (!isFullAdmin) return;
    if (level === AccessLevel.Administrator && moduleKey === ModuleKey.AdminUsers) return;

    const base = defaultsDirty ? draftDefaults : defaultsMap;
    const currentList = base[level] || [];
    const exists = currentList.includes(moduleKey);
    const nextList = exists
      ? currentList.filter((k) => k !== moduleKey)
      : [...currentList, moduleKey];

    setDraftDefaults({
      ...base,
      [level]: nextList,
    });
    setDefaultsDirty(true);
  };

  const handleSaveDefaultMatrix = () => {
    if (!isFullAdmin) return;
    onRequestConfirm({
      title: 'Save Default Module Matrix to Google Sheets',
      description:
        'This updates the AccessLevelDefaults worksheet. All users without conflicting manual overrides will immediately inherit the updated default modules for their access level.',
      details: [
        `Spreadsheet: ${dbConfig.spreadsheetId} / AccessLevelDefaults`,
        ...ACCESS_LEVELS.map(
          (lvl) =>
            `${lvl.label}: ${(effectiveDraftDefaults[lvl.level] || []).length} default modules`
        ),
      ],
      confirmLabel: 'Save Defaults',
      tone: 'primary',
      onConfirm: async () => {
        await onSaveDefaults(effectiveDraftDefaults);
        setDefaultsDirty(false);
      },
    });
  };

  const handleDeleteRequest = (target: PortalUser) => {
    onRequestConfirm({
      title: `Delete Account "${target.username}"`,
      description:
        'This permanently deletes the user row from the Users worksheet in Google Sheets. This action cannot be undone.',
      details: [
        `Spreadsheet: ${dbConfig.spreadsheetId} / ${dbConfig.usersSheetName}`,
        `Row to remove: #${target.rowIndex}`,
        `User: ${target.fullName} (${target.username}) — ${ACCESS_LEVEL_BY_KEY[target.accessLevel]?.label}`,
      ],
      confirmLabel: 'Delete User Row',
      tone: 'danger',
      onConfirm: async () => {
        await onDeleteUser(target);
      },
    });
  };

  const handleInitSheetsRequest = () => {
    onRequestConfirm({
      title: 'Verify & Initialize Spreadsheet Schema',
      description:
        'Creates missing Users or AccessLevelDefaults worksheet tabs and populates missing header rows without deleting existing user rows.',
      details: [
        `Spreadsheet: ${dbConfig.spreadsheetId}`,
        `Required sheets: ${dbConfig.usersSheetName}, AccessLevelDefaults`,
      ],
      confirmLabel: 'Initialize Schema',
      tone: 'primary',
      onConfirm: async () => {
        await onInitializeSheets();
      },
    });
  };

  const handleGenerateManualHash = async () => {
    if (!plainInput) return;
    const digest = await hashPassword(plainInput);
    setGeneratedHash(digest);
  };

  const handleCopyHash = async () => {
    if (!generatedHash) return;
    try {
      await navigator.clipboard.writeText(generatedHash);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyBannerPassword = async () => {
    if (!recentCredentialBanner) return;
    try {
      await navigator.clipboard.writeText(recentCredentialBanner.tempPassword);
      setCopiedBanner(true);
      setTimeout(() => setCopiedBanner(false), 1800);
    } catch {
      // ignore
    }
  };

  const selectedScript =
    SCRIPT_DEFINITIONS.find((s) => s.key === activeScriptKey) || SCRIPT_DEFINITIONS[0];
  const selectedScriptContent = loadedScripts[selectedScript.key] || '';

  const handleCopyScript = async () => {
    if (!selectedScriptContent) return;
    try {
      await navigator.clipboard.writeText(selectedScriptContent);
      setCopiedScriptKey(selectedScript.key);
      setTimeout(() => setCopiedScriptKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadScript = () => {
    if (!selectedScriptContent) return;
    const blob = new Blob([selectedScriptContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = selectedScript.filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  const sectionMeta: Record<AdminTab, { title: string; subtitle: string }> = {
    users: {
      title: 'User Directory',
      subtitle: 'Manage portal accounts, temporary password resets, and per-user module overrides.',
    },
    defaults: {
      title: 'Access Level Defaults',
      subtitle: isFullAdmin
        ? 'Configure the baseline modules inherited by each access level.'
        : 'Read-only view. Only an Administrator can modify default modules per access level.',
    },
    special_rules: {
      title: 'Special Rules & System Rules Registry',
      subtitle: canManageSpecialRules
        ? 'Manage biller-specific exceptions (such as Alt Account No. substitution on RFP print files) and inspect all built-in portal rules.'
        : 'Read-only registry of active biller-specific exceptions and built-in portal processing rules.',
    },
    online_desk: {
      title: 'Online Payment Desk Access',
      subtitle:
        'Generate, rotate, or revoke per-PIC no-login bookmark links and configure Desk scopes.',
    },
    notifications: {
      title: 'Notifications & Daily Alerts',
      subtitle:
        'Configure the daily PHT desk notification schedule (excluding Accounting View) and trigger alerts on demand.',
    },
    phase2_schema: {
      title: 'Lean Schema & Outbound Bridge',
      subtitle:
        'Execute audited Phase 2A sheet slimming (For_Process, SOA, RFP_Request, Online_Payment) and manage Phase 2B Internal & External Outbound status feeds.',
    },
    migration: {
      title: 'Migration & Cleanup',
      subtitle:
        'Run legacy 2026 archive migration, isolated archive resets, and formula-safe operational test data cleanup.',
    },
    workbooks: {
      title: 'Workbooks & Health',
      subtitle:
        'Verify User DB schema configuration and live spreadsheet connectivity.',
    },
    scripts: {
      title: 'Scripts & Developer Tools',
      subtitle: `Copy or download unified Code.gs v${appsScriptVersion} and generate PBKDF2-SHA256 hashes.`,
    },
  };

  const activeMeta = sectionMeta[resolvedTab];

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        {/* Left Sidebar Navigation (Desktop) + Horizontal Strip (Mobile/Tablet) */}
        <aside className="w-full shrink-0 lg:sticky lg:top-20 lg:w-60">
          <div className="mb-4 px-1">
            <p className="text-xs text-slate-500">
              Administration
              <span className="mx-1.5" aria-hidden="true">/</span>
              {ACCESS_LEVEL_BY_KEY[currentUser.accessLevel]?.label}
            </p>
            <h1 className="mt-1 text-lg font-semibold tracking-tight text-slate-900">
              Admin Console
            </h1>
          </div>

          {/* Mobile/tablet compact tab strip */}
          <div
            role="tablist"
            aria-label="Admin sections"
            className="flex items-center gap-1.5 overflow-x-auto pb-2 lg:hidden"
          >
            {visibleNavGroups.flatMap((group) => group.items).map((item) => {
              const Icon = item.icon;
              const isActive = resolvedTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(item.key)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-blue-200 bg-blue-50/70 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Desktop structured sidebar */}
          <nav
            aria-label="Admin navigation"
            className="hidden rounded-lg border border-slate-200 bg-white p-2 lg:block"
          >
            <div className="space-y-4">
              {visibleNavGroups.map((section, idx) => (
                <div
                  key={section.group}
                  className={idx > 0 ? 'border-t border-slate-100 pt-3' : ''}
                >
                  <p className="px-2.5 pb-1.5 text-[11px] font-medium text-slate-500">
                    {section.group}
                  </p>
                  <div className="space-y-0.5">
                    {section.items.map((item) => {
                      const Icon = item.icon;
                      const isActive = resolvedTab === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setActiveTab(item.key)}
                          className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? 'bg-blue-50/70 text-blue-700'
                              : 'text-slate-700 hover:bg-slate-50 hover:text-slate-950'
                          }`}
                        >
                          <Icon
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              isActive ? 'text-blue-700' : 'text-slate-400'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold">{item.label}</span>
                              {item.key === 'users' && (
                                <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                                  {stats.total}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-slate-500">
                              {item.subtitle}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {onNavigate && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => onNavigate('legacy_cutover')}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-blue-700"
                >
                  <span>Open Legacy Cutover</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                </button>
              </div>
            )}
          </nav>
        </aside>

        {/* Main Contextual Workspace */}
        <div className="min-w-0 flex-1 space-y-6">
          {/* Contextual section header (changes per active admin section) */}
          <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-slate-900">
                {activeMeta.title}
              </h2>
              <p className="mt-1 text-xs text-slate-500">{activeMeta.subtitle}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {resolvedTab === 'users' && (
                <>
                  <button
                    type="button"
                    onClick={() => void onRefresh()}
                    disabled={isLoading}
                    className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                    Sync Sheet
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorState({ open: true, mode: 'create', user: null })}
                    className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add User
                  </button>
                </>
              )}

              {resolvedTab === 'defaults' && isFullAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftDefaults(INITIAL_ACCESS_LEVEL_DEFAULTS);
                      setDefaultsDirty(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restore Recommended
                  </button>
                  <button
                    type="button"
                    disabled={!defaultsDirty}
                    onClick={handleSaveDefaultMatrix}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save Default Matrix
                  </button>
                </>
              )}

              {resolvedTab === 'migration' && onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('legacy_cutover')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <span>Go to Legacy Cutover</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}

              {resolvedTab === 'workbooks' && (
                <button
                  type="button"
                  onClick={() => void onRefresh()}
                  disabled={isLoading}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  Refresh Status
                </button>
              )}

              {resolvedTab === 'scripts' && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyScript()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    {copiedScriptKey === selectedScript.key ? (
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedScriptKey === selectedScript.key ? 'Copied' : 'Copy Script'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadScript}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download {selectedScript.filename}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* SECTION 1: User Directory */}
          {resolvedTab === 'users' && (
            <section className="space-y-5">
              {/* Summary metrics strip (only shown in User Directory where relevant) */}
              <div
                aria-label="Directory summary"
                className="grid grid-cols-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0"
              >
                <div className="px-5 py-3.5">
                  <p className="text-xs text-slate-500">Total Accounts</p>
                  <p className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                    {stats.total}
                  </p>
                </div>
                <div className="px-5 py-3.5">
                  <p className="text-xs text-slate-500">Active Accounts</p>
                  <p className="mt-1 font-display text-2xl font-semibold text-emerald-700 tabular-nums">
                    {stats.active}
                  </p>
                </div>
                <div className="px-5 py-3.5">
                  <p className="text-xs text-slate-500">Default PW Pending</p>
                  <p className="mt-1 font-display text-2xl font-semibold text-amber-700 tabular-nums">
                    {stats.pendingRotation}
                  </p>
                </div>
                <div className="px-5 py-3.5">
                  <p className="text-xs text-slate-500">Module Overrides</p>
                  <p className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                    {stats.withOverrides}
                  </p>
                </div>
              </div>

              {/* One-time temporary default password handoff banner */}
              {recentCredentialBanner && (
                <div
                  role="status"
                  className="flex flex-col justify-between gap-4 rounded-lg border border-blue-200 bg-blue-50/70 px-5 py-4 sm:flex-row sm:items-center"
                >
                  <div className="text-sm text-slate-800">
                    <p className="font-semibold text-slate-900">
                      Temporary default password ready for {recentCredentialBanner.fullName} (
                      <span className="font-mono text-xs">{recentCredentialBanner.username}</span>)
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      Copy and deliver this password securely. Only its PBKDF2-SHA256 hash is saved
                      in Google Sheets.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <code className="rounded border border-blue-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900">
                      {recentCredentialBanner.tempPassword}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyBannerPassword}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      {copiedBanner ? (
                        <Check className="h-3.5 w-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedBanner ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecentCredentialBanner(null)}
                      className="text-xs font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {/* Search & filters */}
              <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
                <div className="relative w-full md:max-w-sm">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by name, username, email, or ID..."
                    className="w-full rounded-md border border-slate-300 bg-white py-2 pr-8 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear user search"
                      title="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <select
                    aria-label="Filter by access level"
                    value={levelFilter}
                    onChange={(e) => setLevelFilter(e.target.value as 'all' | AccessLevel)}
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="all">All Access Levels</option>
                    {ACCESS_LEVELS.map((def) => (
                      <option key={def.level} value={def.level}>
                        {def.label}
                      </option>
                    ))}
                  </select>

                  <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
                    {(['all', UserStatus.Active, UserStatus.Disabled] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          statusFilter === st
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {st === 'all' ? 'All' : st === UserStatus.Active ? 'Active' : 'Disabled'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                      <th className="px-4 py-3">Account</th>
                      <th className="px-4 py-3">Access Level</th>
                      <th className="px-4 py-3">Password State</th>
                      <th className="px-4 py-3">Module Access</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredUsers.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-6 py-12 text-center text-sm text-slate-500">
                          No user accounts match the current filters.
                        </td>
                      </tr>
                    ) : (
                      filteredUsers.map((user) => {
                        const effective = computeEffectiveModules(user, defaultsMap);
                        const grantedCount = effective.filter((e) => e.granted).length;
                        const hasCurrentPw = Boolean(user.currentPasswordHash.trim());
                        const manageable = canManageTarget(user);
                        const isSelf = user.userId === currentUser.userId;

                        return (
                          <tr
                            key={`${user.userId}-${user.rowIndex}`}
                            className="hover:bg-slate-50/70"
                          >
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-900">
                                {user.fullName}
                                {isSelf && (
                                  <span className="ml-2 text-xs font-normal text-slate-500">
                                    (You)
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-xs text-slate-500">
                                <span className="font-mono">{user.username}</span>
                                {user.email && (
                                  <>
                                    <span className="mx-1.5" aria-hidden="true">·</span>
                                    <span>{user.email}</span>
                                  </>
                                )}
                              </div>
                            </td>

                            <td className="px-4 py-3 text-xs font-medium text-slate-800 whitespace-nowrap">
                              {ACCESS_LEVEL_BY_KEY[user.accessLevel]?.label || user.accessLevel}
                            </td>

                            <td className="px-4 py-3 text-xs whitespace-nowrap">
                              {hasCurrentPw ? (
                                <span className="font-medium text-emerald-700">
                                  Personal password active
                                </span>
                              ) : (
                                <span className="font-medium text-amber-700">
                                  Default password pending
                                </span>
                              )}
                            </td>

                            <td className="px-4 py-3 text-xs text-slate-700 tabular-nums whitespace-nowrap">
                              <span className="font-medium text-slate-900">
                                {grantedCount} / {PORTAL_MODULES.length}
                              </span>
                              {(user.addedModules.length > 0 || user.removedModules.length > 0) && (
                                <span className="ml-2 text-slate-500">
                                  ({user.addedModules.length > 0 ? `+${user.addedModules.length}` : ''}
                                  {user.addedModules.length > 0 && user.removedModules.length > 0
                                    ? ', '
                                    : ''}
                                  {user.removedModules.length > 0
                                    ? `-${user.removedModules.length}`
                                    : ''}
                                  )
                                </span>
                              )}
                            </td>

                            <td className="px-4 py-3 text-xs whitespace-nowrap">
                              <span
                                className={`font-medium ${
                                  user.status === UserStatus.Active
                                    ? 'text-emerald-700'
                                    : 'text-red-700'
                                }`}
                              >
                                {user.status === UserStatus.Active ? 'Active' : 'Disabled'}
                              </span>
                            </td>

                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={!manageable}
                                  onClick={() =>
                                    setEditorState({ open: true, mode: 'edit', user })
                                  }
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                                >
                                  <Pencil className="h-3 w-3" />
                                  Edit
                                </button>

                                <button
                                  type="button"
                                  disabled={!manageable}
                                  onClick={() => setResetTarget(user)}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                                >
                                  <KeyRound className="h-3 w-3" />
                                  Reset PW
                                </button>

                                <button
                                  type="button"
                                  disabled={!manageable || isSelf}
                                  onClick={() => handleDeleteRequest(user)}
                                  aria-label={`Delete ${user.username}`}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:border-red-200 hover:bg-red-50 disabled:opacity-35"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* SECTION 2: Access Level Default Modules Matrix */}
          {resolvedTab === 'defaults' && (
            <section>
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                      <th className="px-4 py-3.5">Portal Module</th>
                      {ACCESS_LEVELS.map((lvl) => (
                        <th key={lvl.level} className="px-4 py-3.5 text-center whitespace-nowrap">
                          <div>{lvl.label}</div>
                          <div className="mt-0.5 text-[11px] font-normal text-slate-400 tabular-nums">
                            {(effectiveDraftDefaults[lvl.level] || []).length} /{' '}
                            {PORTAL_MODULES.length}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {PORTAL_MODULES.map((mod, idx) => {
                      const showGroupHeader =
                        idx === 0 || PORTAL_MODULES[idx - 1].tabGroup !== mod.tabGroup;
                      const groupMods = showGroupHeader
                        ? PORTAL_MODULES.filter((m) => m.tabGroup === mod.tabGroup)
                        : [];
                      return (
                        <Fragment key={mod.key}>
                          {showGroupHeader && (
                            <tr className="bg-slate-100/80">
                              <td className="px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                                {mod.tabGroup}
                              </td>
                              {ACCESS_LEVELS.map((lvl) => (
                                <td key={lvl.level} className="px-2 py-1.5 text-center">
                                  {isFullAdmin && (
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => handleApplyRoleGroupPreset(lvl.level, groupMods, 'all')}
                                        title={`Grant all ${mod.tabGroup} to ${lvl.label}`}
                                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[9px] font-semibold text-slate-600 hover:bg-blue-50 hover:text-blue-700"
                                      >
                                        All
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleApplyRoleGroupPreset(lvl.level, groupMods, 'view_only')}
                                        title={`View Only ${mod.tabGroup} for ${lvl.label}`}
                                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[9px] font-semibold text-slate-600 hover:bg-emerald-50 hover:text-emerald-700"
                                      >
                                        View
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleApplyRoleGroupPreset(lvl.level, groupMods, 'remove_all')}
                                        title={`Remove all ${mod.tabGroup} from ${lvl.label}`}
                                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[9px] font-semibold text-red-600 hover:bg-red-50"
                                      >
                                        Off
                                      </button>
                                    </div>
                                  )}
                                </td>
                              ))}
                            </tr>
                          )}
                          <tr className="hover:bg-slate-50/60">
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                                  {mod.stepBadge}
                                </span>
                                <span className="font-medium text-slate-900">{mod.label}</span>
                              </div>
                              <div className="mt-0.5 text-xs text-slate-500">
                                {mod.description}
                              </div>
                            </td>
                        {ACCESS_LEVELS.map((lvl) => {
                          const checked = (effectiveDraftDefaults[lvl.level] || []).includes(
                            mod.key
                          );
                          const locked =
                            !isFullAdmin ||
                            (lvl.level === AccessLevel.Administrator &&
                              mod.key === ModuleKey.AdminUsers);
                          return (
                            <td key={lvl.level} className="px-4 py-3 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={locked}
                                aria-label={`${mod.label} default access for ${lvl.label}`}
                                onChange={() => handleToggleDefaultModule(lvl.level, mod.key)}
                                className="h-4 w-4 rounded border-slate-300 text-blue-700 accent-blue-700 focus:ring-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                              />
                            </td>
                          );
                        })}
                            </tr>
                          </Fragment>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* SECTION 2B: Online Payment Desk Access (PIC Links & Scopes only) */}
          {resolvedTab === 'online_desk' && (
            <section>
              <OnlineDeskAccessPanel
                currentUser={currentUser}
                dbConfig={dbConfig}
                isFullAdmin={isFullAdmin}
                onRequestConfirm={onRequestConfirm}
                section="links"
              />
            </section>
          )}

          {/* SECTION 2B-2: Notifications & Daily Alerts */}
          {resolvedTab === 'notifications' && (
            <section>
              <OnlineDeskAccessPanel
                currentUser={currentUser}
                dbConfig={dbConfig}
                isFullAdmin={isFullAdmin}
                onRequestConfirm={onRequestConfirm}
                section="notifications"
              />
            </section>
          )}

          {/* SECTION 2C: Special Rules & All System Rules Registry */}
          {resolvedTab === 'special_rules' && (
            <SpecialRulesAdminPanel
              currentUser={currentUser}
              dbConfig={dbConfig}
              canManage={canManageSpecialRules}
              onRequestConfirm={onRequestConfirm}
            />
          )}

          {/* SECTION 2D: Phase 2A Lean Schema & Phase 2B Split Outbound */}
          {resolvedTab === 'phase2_schema' && (
            <Phase2SchemaOutboundPanel
              currentUser={currentUser}
              dbConfig={dbConfig}
              isFullAdmin={isFullAdmin}
              onRequestConfirm={onRequestConfirm}
            />
          )}

          {/* SECTION 3: Migration & Cleanup */}
          {resolvedTab === 'migration' && (
            <section className="space-y-6">
              {onNavigate && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      2026 Cutover Transitory Workbench
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Promote or roll back historical 2026 bills from Migrated_Bills_2026 into active V2027 queues.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('legacy_cutover')}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    Open 2026 Cutover
                  </button>
                </div>
              )}
              <OnlineDeskAccessPanel
                currentUser={currentUser}
                dbConfig={dbConfig}
                isFullAdmin={isFullAdmin}
                onRequestConfirm={onRequestConfirm}
                section="prf_import"
              />
              <HistoricalArchiveMigrationPanel
                currentUser={currentUser}
                dbConfig={dbConfig}
                isFullAdmin={isFullAdmin}
                onRequestConfirm={onRequestConfirm}
              />
              <AccountMigrationPanel
                currentUser={currentUser}
                dbConfig={dbConfig}
                onCommitted={onRefresh}
              />
            </section>
          )}

          {/* SECTION 4: Workbooks & Health */}
          {resolvedTab === 'workbooks' && (() => {
            const connectedWorkbooks: Array<{
              key: string;
              name: string;
              role: 'Read / Write' | 'Read-Only';
              spreadsheetId: string;
              purpose: string;
              tabs: string;
            }> = [
              {
                key: 'operational',
                name: 'Operational Billing DB (Utility Bill V2027)',
                role: 'Read / Write',
                spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
                purpose: 'Primary live workspace for billing intake, SOA, Online Payments, RFPs, CV/OR, Outbound PRF Feed, Special Rules, and lookups.',
                tabs: 'For_Process · SOA · Online_Payment · RFP_Request · CV_OR · PRF_Outbound_Feed · Online_Replenishment · Special_Rules · Migrated_Bills_2026 · LUT_*',
              },
              {
                key: 'user_db',
                name: 'User & Permissions DB',
                role: 'Read / Write',
                spreadsheetId: dbConfig.spreadsheetId,
                purpose: 'Isolated user accounts, password hashes, access roles, and module permission defaults.',
                tabs: `${dbConfig.usersSheetName} · AccessLevelDefaults`,
              },
              {
                key: 'audit_log',
                name: 'Audit & Change Log DB',
                role: 'Read / Write',
                spreadsheetId: DEFAULT_AUDIT_LOG_SPREADSHEET_ID,
                purpose: 'Append-only field-level audit trail and revert history for all portal mutations.',
                tabs: 'Audit_Change_Log',
              },
              {
                key: 'archive',
                name: 'Historical Archive DB',
                role: 'Read / Write',
                spreadsheetId: HISTORICAL_ARCHIVE_SPREADSHEET_ID,
                purpose: 'Year-partitioned archival reference and historical reporting exports.',
                tabs: '_Archive_Manifest · Archive_2024 · Archive_2025 · Archive_2026',
              },
              {
                key: 'external_outbound',
                name: 'External Outbound Status DB (Phase 2B)',
                role: 'Read / Write',
                spreadsheetId: EXTERNAL_OUTBOUND_SPREADSHEET_ID,
                purpose: 'Dedicated 14-column live request status feed (RFP/CV/Pay Type/Pay Date) for external Submission System lookups.',
                tabs: 'Request_Status_Feed',
              },
              {
                key: 'legacy_source',
                name: 'Legacy 2026 Source (POWER WATER BILLS)',
                role: 'Read-Only',
                spreadsheetId: LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID,
                purpose: 'External read-only source workbook used for 2026 Cutover & Historical Archive migration.',
                tabs: 'Database · RFP_Request · CV_OR',
              },
              {
                key: 'prf_schedule',
                name: 'External PRF Schedule',
                role: 'Read-Only',
                spreadsheetId: PRF_SCHEDULE_SPREADSHEET_ID,
                purpose: 'External Accounting / Finance workbook synced with PRF Outbound Feed and Online Replenishment verification.',
                tabs: 'IR_RFPReq · PRF To Pay V2 · For RFP V2 · Liquidation V2',
              },
            ];

            return (
              <section className="space-y-6">
                {/* Connected Google Sheets Quick-Open Directory */}
                <div className="rounded-lg border border-slate-200 bg-white p-6">
                  <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
                    <div>
                      <h3 className="text-base font-semibold text-slate-900">
                        Connected Google Sheets Workbooks
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Direct links to open every Google Spreadsheet used by the Utility Bills Processing Portal.
                      </p>
                    </div>
                    <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
                      {connectedWorkbooks.length} Workbooks Connected
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {connectedWorkbooks.map((wb) => {
                      const sheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
                        wb.spreadsheetId
                      )}/edit`;
                      const isReadOnly = wb.role === 'Read-Only';
                      return (
                        <div
                          key={wb.key}
                          className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 flex flex-col justify-between gap-3 hover:border-slate-300 transition-colors"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <h4 className="text-sm font-semibold text-slate-900 leading-snug">
                                {wb.name}
                              </h4>
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap shrink-0 ${
                                  isReadOnly
                                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                }`}
                              >
                                {wb.role}
                              </span>
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed">{wb.purpose}</p>
                            <div className="text-[11px] text-slate-500">
                              <span className="font-semibold text-slate-700">Tabs:</span> {wb.tabs}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-3">
                            <code className="text-[10.5px] font-mono text-slate-600 truncate max-w-[230px]">
                              {wb.spreadsheetId}
                            </code>
                            <a
                              href={sheetUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              Open Sheet
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* User DB Spreadsheet Target */}
                <div className="rounded-lg border border-slate-200 bg-white p-6">
                  <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
                    <div>
                      <h3 className="text-base font-semibold text-slate-900">
                        User DB Spreadsheet Target &amp; Schema Health
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Dedicated spreadsheet for user accounts and module permissions only (isolated
                        from billing tabs).
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <a
                        href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(
                          dbConfig.spreadsheetId
                        )}/edit`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open User DB
                      </a>
                      {isFullAdmin && (
                        <button
                          type="button"
                          onClick={handleInitSheetsRequest}
                          className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          Verify &amp; Initialize Schema
                        </button>
                      )}
                    </div>
                  </div>

                  <dl className="mt-4 grid grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <dt className="text-xs text-slate-500">Spreadsheet ID</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-900 break-all">
                        {dbConfig.spreadsheetId}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Connection Mode</dt>
                      <dd className="mt-0.5 text-xs font-medium text-slate-900">
                        {dbConfig.mode === 'sheets_oauth'
                          ? 'Google Sheets API v4 (OAuth)'
                          : 'Google Apps Script Bridge'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Required Tabs</dt>
                      <dd className="mt-0.5 text-xs font-medium text-slate-900">
                        {dbConfig.usersSheetName}
                        {inspection && (
                          <span
                            className={`ml-1 ${
                              inspection.hasUsersSheet ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            ({inspection.hasUsersSheet ? 'OK' : 'Missing'})
                          </span>
                        )}
                        <span className="mx-1.5 text-slate-300" aria-hidden="true">/</span>
                        AccessLevelDefaults
                        {inspection && (
                          <span
                            className={`ml-1 ${
                              inspection.hasDefaultsSheet ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            ({inspection.hasDefaultsSheet ? 'OK' : 'Missing'})
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>
              </section>
            );
          })()}

          {/* SECTION 5: Scripts & Developer Tools */}
          {resolvedTab === 'scripts' && (
            <section className="space-y-6">
              {/* Bundled Scripts Viewer */}
              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {SCRIPT_DEFINITIONS.map((script) => (
                      <button
                        key={script.key}
                        type="button"
                        onClick={() => setActiveScriptKey(script.key)}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          activeScriptKey === script.key
                            ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {script.key === 'apps_script'
                          ? `Code.gs (v${appsScriptVersion})`
                          : script.label}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">
                    {selectedScript.path}
                  </span>
                </div>

                <div className="px-5 py-4">
                  <p className="mb-3 text-xs leading-relaxed text-slate-600">
                    {selectedScript.description}
                  </p>
                  <pre className="max-h-[460px] overflow-auto rounded-md border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                    <code>
                      {isLoadingScript && !selectedScriptContent
                        ? 'Loading script source…'
                        : selectedScriptContent}
                    </code>
                  </pre>
                </div>
              </div>

              {/* PBKDF2 Hash Generator & Sync Reference */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-white p-6">
                  <h3 className="text-base font-semibold text-slate-900">
                    PBKDF2-SHA256 Password Hash Generator
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">
                    Generate salted PBKDF2-SHA256 hashes (100,000 iterations) for manual{' '}
                    <span className="font-mono">Users</span> sheet seeding or CLI scripts.
                  </p>

                  <div className="mt-4 space-y-3">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={plainInput}
                        onChange={(e) => setPlainInput(e.target.value)}
                        placeholder="Enter plaintext password to hash..."
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                      />
                      <button
                        type="button"
                        onClick={() => void handleGenerateManualHash()}
                        disabled={!plainInput}
                        className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
                      >
                        Hash
                      </button>
                    </div>

                    {generatedHash && (
                      <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-600">
                            Generated Digest
                          </span>
                          <button
                            type="button"
                            onClick={handleCopyHash}
                            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                          >
                            {copiedHash ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedHash ? 'Copied' : 'Copy Hash'}
                          </button>
                        </div>
                        <p className="mt-1.5 font-mono text-[11px] break-all text-slate-800">
                          {generatedHash}
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-6">
                  <h3 className="text-base font-semibold text-slate-900">
                    Deployment &amp; Sync Records
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">
                    Key repository manifests kept synchronized across AI Studio, Antigravity, and
                    GitHub Pages.
                  </p>
                  <dl className="mt-4 divide-y divide-slate-100 border-t border-slate-100 text-xs">
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="font-mono text-slate-800">Code.gs</dt>
                      <dd className="text-slate-500">Unified bridge v{appsScriptVersion}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="font-mono text-slate-800">PATCH_NOTES.md</dt>
                      <dd className="text-slate-500">Versioned release changelog</dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="font-mono text-slate-800">ANTIGRAVITY_SYNC.md</dt>
                      <dd className="text-slate-500">Architecture &amp; handoff manifest</dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="font-mono text-slate-800">deploy-pages.yml</dt>
                      <dd className="text-slate-500">GitHub Pages CI/CD workflow</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Create / Edit User Modal */}
      {editorState.open && (
        <UserEditorModal
          mode={editorState.mode}
          editingUser={editorState.user}
          existingUsers={users}
          currentActor={currentUser}
          defaultsMap={defaultsMap}
          spreadsheetId={dbConfig.spreadsheetId}
          usersSheetName={dbConfig.usersSheetName}
          onRequestConfirm={onRequestConfirm}
          onCreateUser={async (newUser, tempPassword) => {
            await onCreateUser(newUser);
            setRecentCredentialBanner({
              username: newUser.username,
              fullName: newUser.fullName,
              tempPassword,
            });
          }}
          onUpdateUser={onUpdateUser}
          onClose={() => setEditorState({ open: false, mode: 'create', user: null })}
        />
      )}

      {/* Password Reset Modal */}
      {resetTarget && (
        <PasswordResetModal
          user={resetTarget}
          spreadsheetId={dbConfig.spreadsheetId}
          usersSheetName={dbConfig.usersSheetName}
          onRequestConfirm={onRequestConfirm}
          onResetPassword={async (updatedUser, tempPassword) => {
            await onUpdateUser(updatedUser);
            setRecentCredentialBanner({
              username: updatedUser.username,
              fullName: updatedUser.fullName,
              tempPassword,
            });
          }}
          onClose={() => setResetTarget(null)}
        />
      )}
    </main>
  );
}
