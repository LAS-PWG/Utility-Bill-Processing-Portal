import { FormEvent, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, Moon, RefreshCw, Sun } from 'lucide-react';
import { AccessLevel, ConfirmDialogState, ConnectionMode, PortalUser, SpreadsheetInspection, UserStatus } from '../types/portal';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { PASSWORD_POLICY_MODE, hashPassword, validatePasswordStrength, verifyPassword } from '../utils/crypto';
import { GoogleSignInButton } from './GoogleSignInButton';
import { PortalLogo } from './PortalLogo';

interface LoginViewProps {
  dbConfig: DatabaseConfig;
  googleConnected: boolean;
  googleAccountEmail: string | null;
  isConnecting: boolean;
  isLoadingUsers: boolean;
  users: PortalUser[];
  inspection: SpreadsheetInspection | null;
  connectionError: string | null;
  onGoogleConnect: () => Promise<void>;
  onGoogleDisconnect: () => Promise<void>;
  onSwitchMode: (mode: ConnectionMode, appsScriptUrl?: string) => Promise<void>;
  onRefreshDirectory: () => Promise<void>;
  onInitializeAndCreateAdmin: (adminUser: Omit<PortalUser, 'rowIndex'>) => Promise<void>;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onLoginSuccess: (user: PortalUser) => void;
  onRequirePasswordChange: (user: PortalUser) => void;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
}

export function LoginView({
  dbConfig,
  googleConnected,
  googleAccountEmail,
  isConnecting,
  isLoadingUsers,
  users,
  inspection,
  connectionError,
  onGoogleConnect,
  onGoogleDisconnect,
  onSwitchMode,
  onRefreshDirectory,
  onInitializeAndCreateAdmin,
  onRequestConfirm,
  onLoginSuccess,
  onRequirePasswordChange,
  theme = 'light',
  onToggleTheme,
}: LoginViewProps) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const [selectedMode, setSelectedMode] = useState<ConnectionMode>(dbConfig.mode);
  const isEnvAppsScript = Boolean(
    (import.meta.env.VITE_APPS_SCRIPT_URL || '').trim() &&
      dbConfig.appsScriptUrl === (import.meta.env.VITE_APPS_SCRIPT_URL || '').trim()
  );
  const [editingScriptUrl, setEditingScriptUrl] = useState(!dbConfig.appsScriptUrl);
  const [scriptUrlInput, setScriptUrlInput] = useState(
    isEnvAppsScript ? '' : dbConfig.appsScriptUrl
  );
  const [scriptUrlError, setScriptUrlError] = useState<string | null>(null);

  // First-run Administrator bootstrap state (shown only when connected and Users sheet is empty)
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminFullName, setAdminFullName] = useState('Portal Administrator');
  const [adminEmail, setAdminEmail] = useState(googleAccountEmail || '');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState('');
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const isDatabaseReady =
    (dbConfig.mode === 'sheets_oauth' && googleConnected) ||
    (dbConfig.mode === 'apps_script' && Boolean(dbConfig.appsScriptUrl));

  const needsInitialSetup =
    isDatabaseReady &&
    !isLoadingUsers &&
    !connectionError &&
    ((inspection && !inspection.hasUsersSheet) || users.length === 0);

  const handleConnectAppsScript = async (e: FormEvent) => {
    e.preventDefault();
    setScriptUrlError(null);
    const trimmed = scriptUrlInput.trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(trimmed)) {
      setScriptUrlError(
        'Enter a valid Google Apps Script Web App URL ending in /exec.'
      );
      return;
    }
    await onSwitchMode('apps_script', trimmed);
    setEditingScriptUrl(false);
  };

  const handlePortalLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    const lookup = identifier.trim().toLowerCase();
    if (!lookup || !password) {
      setAuthError('Enter both your username (or email) and password.');
      return;
    }

    setIsVerifying(true);
    try {
      const matched = users.find(
        (u) =>
          u.username.trim().toLowerCase() === lookup ||
          (u.email && u.email.trim().toLowerCase() === lookup)
      );

      if (!matched) {
        setAuthError('Invalid username or password.');
        return;
      }

      if (matched.status !== UserStatus.Active) {
        setAuthError('This account is disabled. Contact an Administrator for assistance.');
        return;
      }

      const hasCurrentPassword = Boolean(matched.currentPasswordHash.trim());

      if (hasCurrentPassword) {
        // Strict rule: when a current password is present, ONLY allow current password.
        const validCurrent = await verifyPassword(password, matched.currentPasswordHash);
        if (!validCurrent) {
          setAuthError(
            'Invalid password. Because a personal password is active on this account, default passwords are no longer accepted.'
          );
          return;
        }
        onLoginSuccess(matched);
      } else {
        // No current password set: verify against default password and force password change.
        if (!matched.defaultPasswordHash.trim()) {
          setAuthError('No password is configured for this account. Ask an Administrator to issue a default password.');
          return;
        }

        const validDefault = await verifyPassword(password, matched.defaultPasswordHash);
        if (!validDefault) {
          setAuthError('Invalid username or password.');
          return;
        }

        onRequirePasswordChange(matched);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  const handleBootstrapSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBootstrapError(null);

    const cleanUsername = adminUsername.trim();
    const cleanFullName = adminFullName.trim();
    const cleanEmail = adminEmail.trim();

    if (!cleanUsername || cleanUsername.length < 3) {
      setBootstrapError('Administrator username must be at least 3 characters.');
      return;
    }
    if (!cleanFullName) {
      setBootstrapError('Enter the administrator full name.');
      return;
    }

    const strength = validatePasswordStrength(adminPassword);
    if (!strength.valid) {
      setBootstrapError(strength.message);
      return;
    }
    if (adminPassword !== adminPasswordConfirm) {
      setBootstrapError('Password confirmation does not match.');
      return;
    }

    const hashedCurrent = await hashPassword(adminPassword);
    const now = new Date().toISOString();

    const newAdmin: Omit<PortalUser, 'rowIndex'> = {
      userId: 'USR-0001',
      username: cleanUsername,
      fullName: cleanFullName,
      email: cleanEmail || googleAccountEmail || '',
      accessLevel: AccessLevel.Administrator,
      defaultPasswordHash: hashedCurrent,
      currentPasswordHash: hashedCurrent,
      addedModules: [],
      removedModules: [],
      status: UserStatus.Active,
      createdAt: now,
      updatedAt: now,
      lastLogin: '',
    };

    onRequestConfirm({
      title: 'Initialize Portal Spreadsheet & Create Administrator',
      description:
        'This will prepare the Users and AccessLevelDefaults tabs in your Google Spreadsheet and add the first Administrator account with a PBKDF2-SHA256 hashed password.',
      details: [
        `Target spreadsheet: ${dbConfig.spreadsheetId}`,
        `Sheets to initialize: ${dbConfig.usersSheetName} and AccessLevelDefaults`,
        `First Administrator: ${cleanFullName} (${cleanUsername})`,
      ],
      confirmLabel: 'Initialize & Create Admin',
      tone: 'primary',
      onConfirm: async () => {
        await onInitializeAndCreateAdmin(newAdmin);
        setIdentifier(cleanUsername);
        setPassword('');
      },
    });
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto grid min-h-screen max-w-[1440px] grid-cols-1 lg:grid-cols-12 lg:items-stretch">
        {/* Left institutional context panel */}
        <section className="flex flex-col justify-between border-b border-slate-200 bg-slate-900 px-8 py-12 text-slate-100 lg:col-span-5 lg:border-r lg:border-b-0 lg:px-12 lg:py-16">
          <div>
            <div className="flex items-center gap-3.5">
              <PortalLogo className="h-11 w-11 shrink-0" />
              <p className="text-sm font-medium tracking-wide text-slate-400">
                Operations &amp; Settlement Infrastructure
              </p>
            </div>
            <h1 className="mt-5 max-w-md text-3xl font-semibold tracking-tight text-white lg:text-4xl">
              Utility Bills Processing Portal
            </h1>
            <p className="mt-4 max-w-md text-base leading-relaxed text-slate-300">
              Centralized account access and module governance for utility bill capture, meter
              verification, rate computation, and disbursement oversight.
            </p>

            <div className="mt-12 space-y-6 border-t border-slate-800 pt-8">
              <div>
                <h2 className="text-sm font-semibold text-white">Module-Restricted Access</h2>
                <p className="mt-1 text-sm leading-relaxed text-slate-400">
                  Every access level inherits configurable default modules, with support for
                  per-user manual grants and revocations managed in the Admin Dashboard.
                </p>
              </div>
              <div>
                <h2 className="text-sm font-semibold text-white">Hashed Credential Policy</h2>
                <p className="mt-1 text-sm leading-relaxed text-slate-400">
                  Passwords are stored strictly as salted PBKDF2-SHA256 digests. First-time logins
                  using a default password enforce immediate credential rotation before access is
                  granted.
                </p>
              </div>
              <div>
                <h2 className="text-sm font-semibold text-white">Google Sheets Directory</h2>
                <p className="mt-1 font-mono text-xs text-slate-400 break-all">
                  {dbConfig.spreadsheetId} / {dbConfig.usersSheetName}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-12 border-t border-slate-800 pt-6 text-xs text-slate-400">
            <span>Utility Bills Processing Portal</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>Access-Controlled Workspace</span>
          </div>
        </section>

        {/* Right authentication workspace */}
        <main className="relative flex flex-col justify-center px-6 py-12 sm:px-12 lg:col-span-7 lg:px-20">
          {onToggleTheme && (
            <div className="mb-6 flex justify-end lg:absolute lg:top-6 lg:right-8 lg:mb-0">
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                aria-pressed={theme === 'dark'}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                {theme === 'dark' ? (
                  <>
                    <Sun className="h-3.5 w-3.5 text-amber-500" />
                    <span>Light</span>
                  </>
                ) : (
                  <>
                    <Moon className="h-3.5 w-3.5 text-slate-600" />
                    <span>Dark</span>
                  </>
                )}
              </button>
            </div>
          )}
          <div className="mx-auto w-full max-w-md">
            {/* Database connection switcher */}
            <div className="mb-8 border-b border-slate-200 pb-6">
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm font-semibold text-slate-900">Directory Connection</span>
                <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMode('sheets_oauth');
                      if (dbConfig.mode !== 'sheets_oauth') {
                        void onSwitchMode('sheets_oauth');
                      }
                    }}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selectedMode === 'sheets_oauth'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Google Sheets
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedMode('apps_script')}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selectedMode === 'apps_script'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Apps Script URL
                  </button>
                </div>
              </div>

              {selectedMode === 'sheets_oauth' ? (
                <div className="mt-4">
                  {googleConnected ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white px-4 py-3">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-emerald-700">Connected to Google Sheets</p>
                        <p className="truncate text-xs text-slate-600">
                          {googleAccountEmail || 'Authenticated Google account'}
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="tabular-nums">{users.length} users loaded</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void onRefreshDirectory()}
                          disabled={isLoadingUsers}
                          title="Reload users from Google Sheets"
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${isLoadingUsers ? 'animate-spin' : ''}`} />
                          Sync
                        </button>
                        <button
                          type="button"
                          onClick={() => void onGoogleDisconnect()}
                          className="text-xs font-medium text-slate-500 underline-offset-4 hover:text-slate-900 hover:underline whitespace-nowrap"
                        >
                          Disconnect
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-md border border-slate-200 bg-white p-4">
                      <p className="text-xs leading-relaxed text-slate-600">
                        Connect your Google account with permission to read and update the{' '}
                        <span className="font-medium text-slate-900">{dbConfig.usersSheetName}</span>{' '}
                        worksheet before signing into the portal.
                      </p>
                      <GoogleSignInButton
                        onClick={() => void onGoogleConnect()}
                        disabled={isConnecting}
                        label={isConnecting ? 'Connecting to Google...' : 'Sign in with Google'}
                        fullWidth
                      />
                    </div>
                  )}
                </div>
              ) : dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl && !editingScriptUrl ? (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-emerald-700">
                      Connected via Apps Script Bridge
                    </p>
                    <p className="truncate text-xs text-slate-600">
                      {isEnvAppsScript ? 'Configured from environment secret' : 'Custom endpoint URL'}
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {isLoadingUsers ? 'Syncing...' : `${users.length} users loaded`}
                      </span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onRefreshDirectory()}
                      disabled={isLoadingUsers}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isLoadingUsers ? 'animate-spin' : ''}`} />
                      Sync
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingScriptUrl(true)}
                      className="text-xs font-medium text-slate-500 underline-offset-4 hover:text-slate-900 hover:underline whitespace-nowrap"
                    >
                      Change URL
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleConnectAppsScript} className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4">
                  <label htmlFor="apps-script-url" className="block text-xs font-medium text-slate-700">
                    Deployed Google Apps Script Web App URL (for GitHub Pages)
                  </label>
                  <input
                    id="apps-script-url"
                    type="url"
                    value={scriptUrlInput}
                    onChange={(e) => setScriptUrlInput(e.target.value)}
                    placeholder="https://script.google.com/macros/s/.../exec"
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                  />
                  {scriptUrlError && <p className="text-xs text-red-700">{scriptUrlError}</p>}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-500">
                      See <span className="font-mono">scripts/google-apps-script/Code.gs</span>
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {dbConfig.appsScriptUrl && (
                        <button
                          type="button"
                          onClick={() => setEditingScriptUrl(false)}
                          className="text-xs font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={isLoadingUsers}
                        className="rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        {isLoadingUsers ? 'Connecting...' : 'Connect Endpoint'}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {connectionError && (
                <div
                  role="alert"
                  className="mt-3 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-800"
                >
                  {connectionError}
                </div>
              )}
            </div>

            {/* First-run Admin bootstrap when Users tab is missing or empty */}
            {needsInitialSetup ? (
              <form onSubmit={handleBootstrapSubmit} className="space-y-5">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
                    Initialize First Administrator
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                    No accounts were found in <span className="font-mono text-xs">{dbConfig.usersSheetName}</span>.
                    Create the initial Administrator account to initialize the sheet headers and default module matrix.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label htmlFor="admin-username" className="block text-sm font-medium text-slate-700">
                      Administrator Username
                    </label>
                    <input
                      id="admin-username"
                      type="text"
                      required
                      value={adminUsername}
                      onChange={(e) => setAdminUsername(e.target.value)}
                      className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="admin-fullname" className="block text-sm font-medium text-slate-700">
                        Full Name
                      </label>
                      <input
                        id="admin-fullname"
                        type="text"
                        required
                        value={adminFullName}
                        onChange={(e) => setAdminFullName(e.target.value)}
                        className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                      />
                    </div>
                    <div>
                      <label htmlFor="admin-email" className="block text-sm font-medium text-slate-700">
                        Email Address
                      </label>
                      <input
                        id="admin-email"
                        type="email"
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        placeholder="Enter email address"
                        className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="admin-password" className="block text-sm font-medium text-slate-700">
                      Administrator Password
                    </label>
                    <input
                      id="admin-password"
                      type="password"
                      required
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder={
                        PASSWORD_POLICY_MODE === 'testing'
                          ? 'Min 4 characters (temporary testing policy)'
                          : 'Min 8 chars, upper, lower, number, symbol'
                      }
                      className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-password-confirm" className="block text-sm font-medium text-slate-700">
                      Confirm Password
                    </label>
                    <input
                      id="admin-password-confirm"
                      type="password"
                      required
                      value={adminPasswordConfirm}
                      onChange={(e) => setAdminPasswordConfirm(e.target.value)}
                      className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                    />
                  </div>
                </div>

                {bootstrapError && (
                  <div
                    role="alert"
                    className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
                  >
                    {bootstrapError}
                  </div>
                )}

                <button
                  type="submit"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                >
                  <KeyRound className="h-4 w-4" />
                  Create Initial Administrator
                </button>
              </form>
            ) : (
              /* Standard Portal Credentials Sign-In Form */
              <form onSubmit={handlePortalLogin} className="space-y-5">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
                    Sign in to Portal
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600">
                    Enter your assigned portal credentials. First-time sign-ins with a default
                    password will prompt for an immediate password update.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label htmlFor="portal-username" className="block text-sm font-medium text-slate-700">
                      Username or Email
                    </label>
                    <input
                      id="portal-username"
                      type="text"
                      autoComplete="username"
                      disabled={!isDatabaseReady || isLoadingUsers}
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="Enter username or email"
                      className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 disabled:bg-slate-100 disabled:text-slate-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="portal-password" className="block text-sm font-medium text-slate-700">
                      Password
                    </label>
                    <div className="relative mt-1.5">
                      <input
                        id="portal-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        disabled={!isDatabaseReady || isLoadingUsers}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter current or assigned default password"
                        className="w-full rounded-md border border-slate-300 bg-white py-2.5 pr-10 pl-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 disabled:bg-slate-100 disabled:text-slate-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {authError && (
                  <div
                    role="alert"
                    className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
                  >
                    {authError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={!isDatabaseReady || isLoadingUsers || isVerifying}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-300 disabled:text-slate-500"
                >
                  <Lock className="h-4 w-4" />
                  {isVerifying
                    ? 'Verifying credentials...'
                    : isLoadingUsers
                      ? 'Loading directory...'
                      : 'Sign In'}
                </button>
              </form>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
