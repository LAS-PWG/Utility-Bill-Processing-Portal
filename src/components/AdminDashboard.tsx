import { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Database,
  Download,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import appsScriptSource from '../../scripts/google-apps-script/Code.gs?raw';
import appsScriptReadme from '../../scripts/google-apps-script/README.md?raw';
import sheetsDbScriptSource from '../../scripts/sheets-db.mjs?raw';
import hashPasswordScriptSource from '../../scripts/hash-password.mjs?raw';
import {
  ACCESS_LEVELS,
  ACCESS_LEVEL_BY_KEY,
  INITIAL_ACCESS_LEVEL_DEFAULTS,
  PORTAL_MODULES,
  computeEffectiveModules,
} from '../config/modules';
import {
  AccessLevel,
  AccessLevelDefaultsMap,
  ConfirmDialogState,
  ModuleKey,
  PortalUser,
  SpreadsheetInspection,
  UserStatus,
} from '../types/portal';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { hashPassword } from '../utils/crypto';
import { PasswordResetModal } from './PasswordResetModal';
import { UserEditorModal } from './UserEditorModal';

export type AdminTab = 'users' | 'defaults' | 'database';

type ScriptTabKey = 'apps_script' | 'sheets_cli' | 'hash_cli' | 'setup_guide';

const BUNDLED_SCRIPTS: Array<{
  key: ScriptTabKey;
  label: string;
  filename: string;
  path: string;
  description: string;
  content: string;
}> = [
  {
    key: 'apps_script',
    label: 'Code.gs (Apps Script)',
    filename: 'Code.gs',
    path: 'scripts/google-apps-script/Code.gs',
    description:
      'Deploy inside the User DB Google Sheet (Extensions -> Apps Script) as a Web App to read/write Users & AccessLevelDefaults from GitHub Pages.',
    content: appsScriptSource,
  },
  {
    key: 'sheets_cli',
    label: 'sheets-db.mjs (Node CLI)',
    filename: 'sheets-db.mjs',
    path: 'scripts/sheets-db.mjs',
    description:
      'Node.js CLI script to inspect, initialize, read, and write the User DB spreadsheet using Google Sheets API v4.',
    content: sheetsDbScriptSource,
  },
  {
    key: 'hash_cli',
    label: 'hash-password.mjs',
    filename: 'hash-password.mjs',
    path: 'scripts/hash-password.mjs',
    description:
      'Standalone PBKDF2-SHA256 password hash and verification CLI matching the portal crypto module.',
    content: hashPasswordScriptSource,
  },
  {
    key: 'setup_guide',
    label: 'Deployment Guide',
    filename: 'README.md',
    path: 'scripts/google-apps-script/README.md',
    description:
      'Step-by-step instructions to publish Code.gs and connect it to GitHub Pages.',
    content: appsScriptReadme,
  },
];

interface AdminDashboardProps {
  currentUser: PortalUser;
  users: PortalUser[];
  defaultsMap: AccessLevelDefaultsMap;
  dbConfig: DatabaseConfig;
  inspection: SpreadsheetInspection | null;
  isLoading: boolean;
  initialTab?: AdminTab;
  isBypassSession?: boolean;
  isDatabaseConnected?: boolean;
  onConnectGoogle?: () => Promise<void>;
  onRefresh: () => Promise<void>;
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
  initialTab = 'users',
  isBypassSession = false,
  isDatabaseConnected = true,
  onConnectGoogle,
  onRefresh,
  onRequestConfirm,
  onCreateUser,
  onUpdateUser,
  onDeleteUser,
  onSaveDefaults,
  onInitializeSheets,
}: AdminDashboardProps) {
  const isFullAdmin = currentUser.accessLevel === AccessLevel.Administrator;

  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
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

  // Standalone PBKDF2 Hash Generator in Database & Tools tab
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
    // Sub Administrators cannot edit/reset/delete Administrator accounts
    return target.accessLevel !== AccessLevel.Administrator;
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

  return (
    <main className="mx-auto max-w-[1440px] px-6 py-8 lg:px-8">
      {/* Page header & contextual toolbar */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 md:flex-row md:items-end">
        <div>
          <p className="text-xs text-slate-500">
            Administration
            <span className="mx-1.5" aria-hidden="true">/</span>
            {ACCESS_LEVEL_BY_KEY[currentUser.accessLevel]?.label}
          </p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-900">
            User Accounts &amp; Module Permissions
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={isLoading || !isDatabaseConnected}
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Sync Sheet
          </button>

          <button
            type="button"
            disabled={!isDatabaseConnected}
            onClick={() => setEditorState({ open: true, mode: 'create', user: null })}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            Add User
          </button>
        </div>
      </div>

      {/* Temporary Bypass Notice */}
      {isBypassSession && (
        <div
          role="status"
          className="mt-6 flex flex-col justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50/75 px-5 py-4 sm:flex-row sm:items-center"
        >
          <div className="text-sm text-amber-950">
            <p className="font-semibold">Temporary Admin Bypass Active (Setup Preview)</p>
            <p className="mt-0.5 text-xs leading-relaxed text-amber-900">
              {isDatabaseConnected
                ? 'Connected to the User DB spreadsheet. Remove the temporary bypass before production launch.'
                : 'You can view, copy, and download all User DB scripts below. Connect Google Sheets to read or modify live rows in the Users sheet.'}
            </p>
          </div>
          {!isDatabaseConnected && onConnectGoogle && (
            <button
              type="button"
              onClick={() => void onConnectGoogle()}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Connect Google Sheets
            </button>
          )}
        </div>
      )}

      {/* Summary metrics strip (flat hairline grid, tabular numbers, zero nested cards) */}
      <section
        aria-label="Directory summary"
        className="mt-6 grid grid-cols-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Total Accounts</p>
          <p className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
            {stats.total}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Active Accounts</p>
          <p className="mt-1 font-display text-2xl font-semibold text-emerald-700 tabular-nums">
            {stats.active}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Default Password Pending</p>
          <p className="mt-1 font-display text-2xl font-semibold text-amber-700 tabular-nums">
            {stats.pendingRotation}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Manual Module Overrides</p>
          <p className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
            {stats.withOverrides}
          </p>
        </div>
      </section>

      {/* One-time temporary default password handoff banner */}
      {recentCredentialBanner && (
        <div
          role="status"
          className="mt-6 flex flex-col justify-between gap-4 rounded-lg border border-blue-200 bg-blue-50/70 px-5 py-4 sm:flex-row sm:items-center"
        >
          <div className="text-sm text-slate-800">
            <p className="font-semibold text-slate-900">
              Temporary default password ready for {recentCredentialBanner.fullName} (
              <span className="font-mono text-xs">{recentCredentialBanner.username}</span>)
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Copy and deliver this password securely. Only its PBKDF2-SHA256 hash is saved in
              Google Sheets.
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
              {copiedBanner ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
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

      {/* Workspace segmented tabs */}
      <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200">
        <div className="flex items-center gap-6" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'users'}
            onClick={() => setActiveTab('users')}
            className={`relative pb-3 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'users' ? 'text-slate-950' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            User Directory
            {activeTab === 'users' && (
              <span className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'defaults'}
            onClick={() => setActiveTab('defaults')}
            className={`relative pb-3 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'defaults' ? 'text-slate-950' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            Access Level Defaults
            {activeTab === 'defaults' && (
              <span className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'database'}
            onClick={() => setActiveTab('database')}
            className={`relative pb-3 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'database' ? 'text-slate-950' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            Database &amp; Scripts
            {activeTab === 'database' && (
              <span className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700" />
            )}
          </button>
        </div>
      </div>

      {/* TAB 1: User Directory */}
      {activeTab === 'users' && (
        <section className="mt-6 space-y-4">
          <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
            <div className="relative w-full md:max-w-sm">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, username, email, or ID..."
                className="w-full rounded-md border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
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
                      <tr key={`${user.userId}-${user.rowIndex}`} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">
                            {user.fullName}
                            {isSelf && (
                              <span className="ml-2 text-xs font-normal text-slate-500">(You)</span>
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
                            <span className="font-medium text-emerald-700">Personal password active</span>
                          ) : (
                            <span className="font-medium text-amber-700">Default password pending</span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs text-slate-700 tabular-nums whitespace-nowrap">
                          <span className="font-medium text-slate-900">
                            {grantedCount} / {PORTAL_MODULES.length}
                          </span>
                          {(user.addedModules.length > 0 || user.removedModules.length > 0) && (
                            <span className="ml-2 text-slate-500">
                              ({user.addedModules.length > 0 ? `+${user.addedModules.length}` : ''}
                              {user.addedModules.length > 0 && user.removedModules.length > 0 ? ', ' : ''}
                              {user.removedModules.length > 0 ? `-${user.removedModules.length}` : ''})
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              user.status === UserStatus.Active ? 'text-emerald-700' : 'text-red-700'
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

      {/* TAB 2: Access Level Default Modules Matrix */}
      {activeTab === 'defaults' && (
        <section className="mt-6 space-y-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Default Accessible Modules by Access Level
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                {isFullAdmin
                  ? 'Modify the baseline modules inherited by each access level. Per-user manual additions and removals override these defaults.'
                  : 'Read-only view. Only an Administrator can modify default modules per access level.'}
              </p>
            </div>

            {isFullAdmin && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setDraftDefaults(INITIAL_ACCESS_LEVEL_DEFAULTS);
                    setDefaultsDirty(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Restore Recommended
                </button>
                <button
                  type="button"
                  disabled={!defaultsDirty}
                  onClick={handleSaveDefaultMatrix}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Default Matrix
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="px-4 py-3.5">Portal Module</th>
                  {ACCESS_LEVELS.map((lvl) => (
                    <th key={lvl.level} className="px-4 py-3.5 text-center whitespace-nowrap">
                      <div>{lvl.label}</div>
                      <div className="mt-0.5 text-[11px] font-normal text-slate-400 tabular-nums">
                        {(effectiveDraftDefaults[lvl.level] || []).length} / {PORTAL_MODULES.length}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {PORTAL_MODULES.map((mod) => (
                  <tr key={mod.key} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{mod.label}</div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {mod.category}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        {mod.description}
                      </div>
                    </td>
                    {ACCESS_LEVELS.map((lvl) => {
                      const checked = (effectiveDraftDefaults[lvl.level] || []).includes(mod.key);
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
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: Database, Scripts Viewer & PBKDF2 Hash Utility */}
      {activeTab === 'database' && (() => {
        const selectedScript =
          BUNDLED_SCRIPTS.find((s) => s.key === activeScriptKey) || BUNDLED_SCRIPTS[0];

        const handleCopyScript = async () => {
          try {
            await navigator.clipboard.writeText(selectedScript.content);
            setCopiedScriptKey(selectedScript.key);
            setTimeout(() => setCopiedScriptKey(null), 1800);
          } catch {
            // ignore clipboard errors
          }
        };

        const handleDownloadScript = () => {
          const blob = new Blob([selectedScript.content], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = selectedScript.filename;
          link.click();
          URL.revokeObjectURL(url);
        };

        return (
          <section className="mt-6 space-y-6">
            {/* Full Database Scripts Viewer */}
            <div className="rounded-lg border border-slate-200 bg-white">
              <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-5 lg:flex-row lg:items-center">
                <div className="flex items-start gap-3">
                  <Code2 className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" />
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      User Database Read &amp; Write Scripts
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Dedicated strictly to the User DB spreadsheet (
                      <span className="font-mono">1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY</span>
                      ). Separate spreadsheets will be used for operational billing features.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyScript()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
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
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download {selectedScript.filename}
                  </button>
                </div>
              </div>

              {/* Script selector segmented bar */}
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-6 py-3">
                {BUNDLED_SCRIPTS.map((script) => (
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
                    {script.label}
                  </button>
                ))}
              </div>

              <div className="px-6 py-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>{selectedScript.description}</span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {selectedScript.path}
                  </span>
                </div>
                <pre className="max-h-[440px] overflow-auto rounded-md border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  <code>{selectedScript.content}</code>
                </pre>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white p-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      User DB Spreadsheet Target
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      User accounts &amp; module permissions only (separate from utility bills sheets).
                    </p>
                  </div>
                  <Database className="h-4 w-4 shrink-0 text-slate-400" />
                </div>

                <dl className="mt-5 divide-y divide-slate-100 border-t border-slate-100 text-sm">
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-slate-500">Spreadsheet ID</dt>
                    <dd className="font-mono text-xs text-slate-900 break-all text-right">
                      {dbConfig.spreadsheetId}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-slate-500">Database Scope</dt>
                    <dd className="text-xs font-medium text-slate-900">
                      User Directory &amp; Access Defaults Only
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-slate-500">Connection Mode</dt>
                    <dd className="text-xs font-medium text-slate-900">
                      {!isDatabaseConnected
                        ? 'Not Connected (Bypass Preview)'
                        : dbConfig.mode === 'sheets_oauth'
                          ? 'Google Sheets API v4 (OAuth)'
                          : 'Google Apps Script Bridge'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-slate-500">Users Sheet</dt>
                    <dd className="text-xs font-medium text-slate-900">
                      {dbConfig.usersSheetName}{' '}
                      {inspection && (
                        <span
                          className={
                            inspection.hasUsersSheet ? 'text-emerald-700' : 'text-amber-700'
                          }
                        >
                          ({inspection.hasUsersSheet ? 'Present' : 'Not initialized'})
                        </span>
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-slate-500">Access Defaults Sheet</dt>
                    <dd className="text-xs font-medium text-slate-900">
                      AccessLevelDefaults{' '}
                      {inspection && (
                        <span
                          className={
                            inspection.hasDefaultsSheet ? 'text-emerald-700' : 'text-amber-700'
                          }
                        >
                          ({inspection.hasDefaultsSheet ? 'Present' : 'Not initialized'})
                        </span>
                      )}
                    </dd>
                  </div>
                </dl>

                {isFullAdmin && (
                  <div className="mt-5 border-t border-slate-100 pt-4">
                    <button
                      type="button"
                      disabled={!isDatabaseConnected}
                      onClick={handleInitSheetsRequest}
                      className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Verify &amp; Initialize Missing Tabs/Headers
                    </button>
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-6">
                <h2 className="text-base font-semibold text-slate-900">
                  PBKDF2-SHA256 Password Hash Generator
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  Generate salted PBKDF2-SHA256 hashes (100,000 iterations) if you need to insert a
                  default password directly into the <span className="font-mono">Users</span> sheet or
                  CLI seed scripts.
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
                        <span className="text-xs font-medium text-slate-600">Generated Digest</span>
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

                <div className="mt-6 border-t border-slate-100 pt-4 text-xs text-slate-600">
                  <p className="font-medium text-slate-800">GitHub Sync &amp; Hosting Records</p>
                  <ul className="mt-2 space-y-1 font-mono text-[11px] text-slate-600">
                    <li>PATCH_NOTES.md — Versioned changelog</li>
                    <li>ANTIGRAVITY_SYNC.md &amp; antigravity-sync.json — Antigravity handoff</li>
                    <li>.github/workflows/deploy-pages.yml — GitHub Pages CI/CD</li>
                  </ul>
                </div>
              </div>
            </div>
          </section>
        );
      })()}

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
