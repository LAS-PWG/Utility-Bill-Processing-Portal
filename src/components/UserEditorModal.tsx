import { FormEvent, useMemo, useState } from 'react';
import { Check, Copy, RefreshCw, RotateCcw, X } from 'lucide-react';
import {
  ACCESS_LEVELS,
  PORTAL_MODULES,
  computeEffectiveModules,
} from '../config/modules';
import {
  AccessLevel,
  AccessLevelDefaultsMap,
  ConfirmDialogState,
  ModuleKey,
  PortalUser,
  UserStatus,
} from '../types/portal';
import {
  generateTemporaryPassword,
  hashPassword,
  validatePasswordStrength,
} from '../utils/crypto';

interface UserEditorModalProps {
  mode: 'create' | 'edit';
  editingUser: PortalUser | null;
  existingUsers: PortalUser[];
  currentActor: PortalUser;
  defaultsMap: AccessLevelDefaultsMap;
  spreadsheetId: string;
  usersSheetName: string;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onCreateUser: (user: Omit<PortalUser, 'rowIndex'>, plainTempPassword: string) => Promise<void>;
  onUpdateUser: (user: PortalUser) => Promise<void>;
  onClose: () => void;
}

export function UserEditorModal({
  mode,
  editingUser,
  existingUsers,
  currentActor,
  defaultsMap,
  spreadsheetId,
  usersSheetName,
  onRequestConfirm,
  onCreateUser,
  onUpdateUser,
  onClose,
}: UserEditorModalProps) {
  const isActorFullAdmin = currentActor.accessLevel === AccessLevel.Administrator;

  const [username, setUsername] = useState(editingUser?.username || '');
  const [fullName, setFullName] = useState(editingUser?.fullName || '');
  const [email, setEmail] = useState(editingUser?.email || '');
  const [accessLevel, setAccessLevel] = useState<AccessLevel>(
    editingUser?.accessLevel || AccessLevel.Processor
  );
  const [status, setStatus] = useState<UserStatus>(editingUser?.status || UserStatus.Active);
  const [addedModules, setAddedModules] = useState<ModuleKey[]>(editingUser?.addedModules || []);
  const [removedModules, setRemovedModules] = useState<ModuleKey[]>(
    editingUser?.removedModules || []
  );

  const [tempPassword, setTempPassword] = useState(() =>
    mode === 'create' ? generateTemporaryPassword() : ''
  );
  const [copiedTemp, setCopiedTemp] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const availableAccessLevels = useMemo(() => {
    if (isActorFullAdmin) return ACCESS_LEVELS;
    return ACCESS_LEVELS.filter((lvl) => lvl.level !== AccessLevel.Administrator);
  }, [isActorFullAdmin]);

  const effectiveModules = useMemo(
    () =>
      computeEffectiveModules(
        { accessLevel, addedModules, removedModules },
        defaultsMap
      ),
    [accessLevel, addedModules, removedModules, defaultsMap]
  );

  const handleToggleModule = (moduleKey: ModuleKey) => {
    const defaultSet = new Set(defaultsMap[accessLevel] || []);
    const isDefault = defaultSet.has(moduleKey);
    const currentEntry = effectiveModules.find((e) => e.key === moduleKey);
    const currentlyGranted = currentEntry?.granted ?? false;

    if (currentlyGranted) {
      // Turn OFF
      if (isDefault) {
        setAddedModules((prev) => prev.filter((k) => k !== moduleKey));
        setRemovedModules((prev) => (prev.includes(moduleKey) ? prev : [...prev, moduleKey]));
      } else {
        setAddedModules((prev) => prev.filter((k) => k !== moduleKey));
      }
    } else {
      // Turn ON
      if (isDefault) {
        setRemovedModules((prev) => prev.filter((k) => k !== moduleKey));
      } else {
        setRemovedModules((prev) => prev.filter((k) => k !== moduleKey));
        setAddedModules((prev) => (prev.includes(moduleKey) ? prev : [...prev, moduleKey]));
      }
    }
  };

  const handleChangeAccessLevel = (nextLevel: AccessLevel) => {
    setAccessLevel(nextLevel);
    // Clean up redundant overrides relative to the newly selected access level
    const nextDefaults = new Set(defaultsMap[nextLevel] || []);
    setAddedModules((prev) => prev.filter((k) => !nextDefaults.has(k)));
    setRemovedModules((prev) => prev.filter((k) => nextDefaults.has(k)));
  };

  const handleApplyPreset = (
    targetMods: typeof PORTAL_MODULES,
    preset: 'all' | 'view_only' | 'level_default' | 'remove_all'
  ) => {
    const levelDefaults = new Set<ModuleKey>(
      accessLevel === AccessLevel.Administrator
        ? PORTAL_MODULES.map((m) => m.key)
        : defaultsMap[accessLevel] || []
    );
    const nextAdded = new Set<ModuleKey>(addedModules);
    const nextRemoved = new Set<ModuleKey>(removedModules);

    for (const mod of targetMods) {
      const isSelfAdminLock =
        editingUser?.userId === currentActor.userId && mod.key === ModuleKey.AdminUsers;
      if (isSelfAdminLock) continue;

      const inDefault = levelDefaults.has(mod.key);
      if (preset === 'level_default') {
        nextAdded.delete(mod.key);
        nextRemoved.delete(mod.key);
        continue;
      }

      const wantGranted =
        preset === 'all' ? true : preset === 'view_only' ? Boolean(mod.isViewPermission) : false;

      if (wantGranted) {
        nextRemoved.delete(mod.key);
        if (!inDefault) nextAdded.add(mod.key);
        else nextAdded.delete(mod.key);
      } else {
        nextAdded.delete(mod.key);
        if (inDefault) nextRemoved.add(mod.key);
        else nextRemoved.delete(mod.key);
      }
    }

    setAddedModules(Array.from(nextAdded));
    setRemovedModules(Array.from(nextRemoved));
  };

  const handleCopyTempPassword = async () => {
    try {
      await navigator.clipboard.writeText(tempPassword);
      setCopiedTemp(true);
      setTimeout(() => setCopiedTemp(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const generateNextUserId = (): string => {
    let maxNum = 0;
    for (const u of existingUsers) {
      const match = /^USR-(\d+)$/i.exec(u.userId);
      if (match) {
        maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
      }
    }
    return `USR-${String(maxNum + 1).padStart(4, '0')}`;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanUsername = username.trim();
    const cleanFullName = fullName.trim();
    const cleanEmail = email.trim();

    if (!cleanUsername || cleanUsername.length < 3 || /\s/.test(cleanUsername)) {
      setError('Username must be at least 3 characters with no spaces.');
      return;
    }

    if (!cleanFullName) {
      setError('Full name is required.');
      return;
    }

    const duplicate = existingUsers.find(
      (u) =>
        u.username.toLowerCase() === cleanUsername.toLowerCase() &&
        (mode === 'create' || u.userId !== editingUser?.userId)
    );
    if (duplicate) {
      setError(`Username "${cleanUsername}" is already assigned to another account.`);
      return;
    }

    if (!isActorFullAdmin && accessLevel === AccessLevel.Administrator) {
      setError('Only an Administrator can assign the Administrator access level.');
      return;
    }

    const now = new Date().toISOString();

    if (mode === 'create') {
      const strength = validatePasswordStrength(tempPassword);
      if (!strength.valid) {
        setError(`Default password issue: ${strength.message}`);
        return;
      }

      const defaultPasswordHash = await hashPassword(tempPassword);
      const newUser: Omit<PortalUser, 'rowIndex'> = {
        userId: generateNextUserId(),
        username: cleanUsername,
        fullName: cleanFullName,
        email: cleanEmail,
        accessLevel,
        defaultPasswordHash,
        currentPasswordHash: '', // Empty so user is required to change password on first login
        addedModules,
        removedModules,
        status,
        createdAt: now,
        updatedAt: now,
        lastLogin: '',
      };

      onRequestConfirm({
        title: 'Add New User to Google Sheets',
        description:
          'This appends a new account row to the Users worksheet with a PBKDF2-SHA256 hashed default password. The user will be prompted to set a personal password on first sign-in.',
        details: [
          `Spreadsheet: ${spreadsheetId} / ${usersSheetName}`,
          `User: ${cleanFullName} (${cleanUsername}) — ${accessLevel}`,
          `Module overrides: +${addedModules.length} added, -${removedModules.length} removed`,
        ],
        confirmLabel: 'Create User',
        tone: 'primary',
        onConfirm: async () => {
          await onCreateUser(newUser, tempPassword);
          onClose();
        },
      });
    } else if (editingUser) {
      const updatedUser: PortalUser = {
        ...editingUser,
        username: cleanUsername,
        fullName: cleanFullName,
        email: cleanEmail,
        accessLevel,
        addedModules,
        removedModules,
        status,
        updatedAt: now,
      };

      onRequestConfirm({
        title: 'Save Account & Permission Changes',
        description:
          'This updates the existing user row in Google Sheets with the modified access level, status, and module overrides.',
        details: [
          `Spreadsheet: ${spreadsheetId} / ${usersSheetName} (Row #${editingUser.rowIndex})`,
          `User: ${cleanFullName} (${cleanUsername})`,
          `Access Level: ${accessLevel} · Status: ${status}`,
          `Manual overrides: +${addedModules.length} added, -${removedModules.length} removed`,
        ],
        confirmLabel: 'Save Changes',
        tone: 'primary',
        onConfirm: async () => {
          await onUpdateUser(updatedUser);
          onClose();
        },
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-editor-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="user-editor-title" className="text-lg font-semibold text-slate-900">
              {mode === 'create' ? 'Create User Account' : `Edit Account — ${editingUser?.fullName}`}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Configure account profile, access level, and manual module grants or revocations.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close user editor"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5">
          <div className="space-y-6">
            {/* Identity fields */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="edit-username" className="block text-xs font-medium text-slate-700">
                  Username
                </label>
                <input
                  id="edit-username"
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter username"
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                />
              </div>

              <div>
                <label htmlFor="edit-fullname" className="block text-xs font-medium text-slate-700">
                  Full Name
                </label>
                <input
                  id="edit-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Enter full name"
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                />
              </div>

              <div>
                <label htmlFor="edit-email" className="block text-xs font-medium text-slate-700">
                  Email Address
                </label>
                <input
                  id="edit-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter email address"
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-access-level" className="block text-xs font-medium text-slate-700">
                    Access Level
                  </label>
                  <select
                    id="edit-access-level"
                    value={accessLevel}
                    onChange={(e) => handleChangeAccessLevel(e.target.value as AccessLevel)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                  >
                    {availableAccessLevels.map((def) => (
                      <option key={def.level} value={def.level}>
                        {def.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="edit-status" className="block text-xs font-medium text-slate-700">
                    Status
                  </label>
                  <select
                    id="edit-status"
                    value={status}
                    disabled={editingUser?.userId === currentActor.userId}
                    onChange={(e) => setStatus(e.target.value as UserStatus)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 disabled:bg-slate-100"
                  >
                    <option value={UserStatus.Active}>Active</option>
                    <option value={UserStatus.Disabled}>Disabled</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Default password section on Create */}
            {mode === 'create' && (
              <div className="border-t border-slate-200 pt-5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Assigned Default Password
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Stored as a salted PBKDF2-SHA256 hash. User must set a personal password upon first sign-in.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTempPassword(generateTemporaryPassword())}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Regenerate
                  </button>
                </div>

                <div className="mt-3 flex gap-2">
                  <input
                    type="text"
                    required
                    value={tempPassword}
                    onChange={(e) => setTempPassword(e.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-700 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-700"
                  />
                  <button
                    type="button"
                    onClick={handleCopyTempPassword}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    {copiedTemp ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedTemp ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            {/* Module Access & Manual Overrides */}
            <div className="border-t border-slate-200 pt-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Module Access &amp; Manual Overrides
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Toggle individual modules to manually grant or revoke access beyond the selected access level defaults.
                  </p>
                </div>
                {(addedModules.length > 0 || removedModules.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setAddedModules([]);
                      setRemovedModules([]);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset to Defaults
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-500">
                  Quick apply to all {PORTAL_MODULES.length} permissions:
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(PORTAL_MODULES, 'all')}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-300"
                  >
                    Allow All
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(PORTAL_MODULES, 'view_only')}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300"
                  >
                    View Only
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(PORTAL_MODULES, 'level_default')}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    Level Default
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(PORTAL_MODULES, 'remove_all')}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-50 hover:border-red-300"
                  >
                    Remove All
                  </button>
                </div>
              </div>

              <div className="mt-2.5 divide-y divide-slate-100 rounded-md border border-slate-200 overflow-hidden">
                {PORTAL_MODULES.map((mod, idx) => {
                  const showGroupHeader =
                    idx === 0 || PORTAL_MODULES[idx - 1].tabGroup !== mod.tabGroup;
                  const groupMods = showGroupHeader
                    ? PORTAL_MODULES.filter((m) => m.tabGroup === mod.tabGroup)
                    : [];
                  const state = effectiveModules.find((e) => e.key === mod.key);
                  const granted = state?.granted ?? false;
                  const source = state?.source ?? 'none';
                  const isSelfAdminLock =
                    editingUser?.userId === currentActor.userId && mod.key === ModuleKey.AdminUsers;

                  return (
                    <div key={mod.key}>
                      {showGroupHeader && (
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100/80 px-4 py-1.5 border-b border-slate-200/70">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
                            {mod.tabGroup}
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleApplyPreset(groupMods, 'all')}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                            >
                              All
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApplyPreset(groupMods, 'view_only')}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700"
                            >
                              View Only
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApplyPreset(groupMods, 'level_default')}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              Level Base
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApplyPreset(groupMods, 'remove_all')}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-red-700 hover:bg-red-50"
                            >
                              Remove All
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-slate-50/70">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                              {mod.stepBadge}
                            </span>
                            <span className="text-sm font-medium text-slate-900">{mod.label}</span>
                            <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                            <span
                              className={`text-xs font-medium ${
                                source === 'added'
                                  ? 'text-blue-700'
                                  : source === 'removed'
                                    ? 'text-red-700'
                                    : source === 'default'
                                      ? 'text-emerald-700'
                                      : 'text-slate-400'
                              }`}
                            >
                              {source === 'added'
                                ? 'Manually added'
                                : source === 'removed'
                                  ? 'Manually removed'
                                  : source === 'default'
                                    ? 'Level default'
                                    : 'Not assigned'}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500">{mod.description}</p>
                        </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={granted}
                        disabled={isSelfAdminLock}
                        onClick={() => handleToggleModule(mod.key)}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 ${
                          granted
                            ? 'border-blue-700 bg-blue-700'
                            : 'border-slate-300 bg-slate-200'
                        }`}
                      >
                        <span className="sr-only">Toggle {mod.label}</span>
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                            granted ? 'translate-x-5.5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
              >
                {error}
              </div>
            )}
          </div>

          <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {mode === 'create' ? 'Review & Create User' : 'Review & Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
