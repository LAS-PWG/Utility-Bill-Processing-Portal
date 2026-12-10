import { useCallback, useEffect, useState } from 'react';
import { User } from 'firebase/auth';
import {
  INITIAL_ACCESS_LEVEL_DEFAULTS,
  userHasModule,
} from './config/modules';
import {
  AccessLevel,
  AccessLevelDefaultsMap,
  ConfirmDialogState,
  ConnectionMode,
  ModuleKey,
  PortalUser,
  SpreadsheetInspection,
} from './types/portal';
import { PortalRoute } from './types/navigation';
import { googleLogout, googleSignIn, initAuth } from './services/googleAuth';
import {
  DatabaseConfig,
  createUserInSheet,
  deleteUserInSheet,
  fetchFullDirectory,
  getInitialDatabaseConfig,
  initializeDatabaseSheets,
  saveAccessDefaultsInSheet,
  updateUserInSheet,
} from './services/sheetsDatabase';
import { AdminDashboard } from './components/AdminDashboard';
import { BlankWelcomeView } from './components/BlankWelcomeView';
import { ConfirmModal } from './components/ConfirmModal';
import { LoginView } from './components/LoginView';
import { OnlinePaymentWorkbench } from './components/OnlinePaymentWorkbench';
import { PasswordChangeView } from './components/PasswordChangeView';
import { SoaDirectoryView } from './components/SoaDirectoryView';
import { SoaProcessingWorkbench } from './components/SoaProcessingWorkbench';
import { TopBar } from './components/TopBar';

export default function App() {
  const [dbConfig, setDbConfig] = useState<DatabaseConfig>(() => getInitialDatabaseConfig());
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);

  const [users, setUsers] = useState<PortalUser[]>([]);
  const [defaultsMap, setDefaultsMap] = useState<AccessLevelDefaultsMap>(
    INITIAL_ACCESS_LEVEL_DEFAULTS
  );
  const [inspection, setInspection] = useState<SpreadsheetInspection | null>(null);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  // Authenticated portal session (held strictly in memory)
  const [activeUser, setActiveUser] = useState<PortalUser | null>(null);
  const [pendingPasswordRotationUser, setPendingPasswordRotationUser] = useState<PortalUser | null>(
    null
  );
  const [activeRoute, setActiveRoute] = useState<PortalRoute>('welcome');

  // Theme state (persisted in localStorage)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem('ubpp_theme') === 'dark' ? 'dark' : 'light';
    }
    return 'light';
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('ubpp_theme', theme);
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Explicit confirmation modal state for every Google Sheets write
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  const loadDirectoryData = useCallback(async (config: DatabaseConfig) => {
    setIsLoadingData(true);
    setConnectionError(null);
    try {
      const snapshot = await fetchFullDirectory(config);
      setInspection(snapshot.inspection);
      setDefaultsMap(snapshot.defaultsMap);
      setUsers(snapshot.users);
      setActiveUser((prev) => {
        if (!prev) return null;
        return snapshot.users.find((u) => u.userId === prev.userId) || prev;
      });
    } catch (err) {
      setConnectionError(
        err instanceof Error ? err.message : 'Unable to read from the Google Spreadsheet.'
      );
    } finally {
      setIsLoadingData(false);
    }
  }, []);

  // Initialize Firebase Auth listener on mount
  useEffect(() => {
    const unsubscribe = initAuth(
      (user) => {
        setGoogleUser(user);
        setGoogleConnected(true);
      },
      () => {
        setGoogleUser(null);
        setGoogleConnected(false);
      }
    );
    return () => unsubscribe();
  }, []);

  // Auto-load directory when Apps Script mode is active (single deduplicated sync)
  useEffect(() => {
    if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
      void loadDirectoryData(dbConfig);
    }
  }, [dbConfig, loadDirectoryData]);

  const handleGoogleConnect = async () => {
    setIsConnecting(true);
    setConnectionError(null);
    try {
      const result = await googleSignIn();
      setGoogleUser(result.user);
      setGoogleConnected(true);
      const nextConfig: DatabaseConfig = { ...dbConfig, mode: 'sheets_oauth' };
      setDbConfig(nextConfig);
      await loadDirectoryData(nextConfig);
    } catch (err) {
      setConnectionError(
        err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.'
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const handleConnectGoogleReadOnly = async () => {
    setIsConnecting(true);
    try {
      const result = await googleSignIn();
      setGoogleUser(result.user);
      setGoogleConnected(true);
    } finally {
      setIsConnecting(false);
    }
  };

  const handleGoogleDisconnect = async () => {
    await googleLogout();
    setGoogleUser(null);
    setGoogleConnected(false);
    setUsers([]);
    setInspection(null);
    setActiveUser(null);
    setPendingPasswordRotationUser(null);
  };

  const handleSwitchMode = async (mode: ConnectionMode, appsScriptUrl?: string) => {
    const nextUrl = appsScriptUrl !== undefined ? appsScriptUrl : dbConfig.appsScriptUrl;
    if (typeof window !== 'undefined' && appsScriptUrl !== undefined) {
      window.localStorage.setItem('ubpp_apps_script_url', appsScriptUrl);
    }
    const nextConfig: DatabaseConfig = {
      ...dbConfig,
      mode,
      appsScriptUrl: nextUrl,
    };
    setDbConfig(nextConfig);
    setConnectionError(null);

    // Apps Script mode loads automatically via the dbConfig useEffect; only trigger Sheets OAuth directly.
    if (mode === 'sheets_oauth' && googleConnected) {
      await loadDirectoryData(nextConfig);
    }
  };

  const handleInitializeAndCreateAdmin = async (adminUser: Omit<PortalUser, 'rowIndex'>) => {
    const meta = await initializeDatabaseSheets(dbConfig, adminUser.username);
    const created = await createUserInSheet(dbConfig, adminUser, 2);
    setInspection(meta);
    setUsers([created]);
  };

  const handleCreateUser = async (user: Omit<PortalUser, 'rowIndex'>) => {
    const nextRowFallback =
      users.reduce((maxRow, u) => Math.max(maxRow, u.rowIndex), 1) + 1;
    const created = await createUserInSheet(dbConfig, user, nextRowFallback);
    setUsers((prev) => [...prev, created]);
  };

  const handleUpdateUser = async (user: PortalUser) => {
    const saved = await updateUserInSheet(dbConfig, user);
    setUsers((prev) => prev.map((u) => (u.userId === saved.userId ? saved : u)));
    setActiveUser((prev) => (prev && prev.userId === saved.userId ? saved : prev));
  };

  const handleDeleteUser = async (user: PortalUser) => {
    const deletedRowIndex = await deleteUserInSheet(dbConfig, user);
    setUsers((prev) =>
      prev
        .filter((u) => u.userId !== user.userId)
        .map((u) =>
          u.rowIndex > deletedRowIndex ? { ...u, rowIndex: u.rowIndex - 1 } : u
        )
    );
  };

  const handleSaveDefaults = async (nextDefaults: AccessLevelDefaultsMap) => {
    await saveAccessDefaultsInSheet(
      dbConfig,
      nextDefaults,
      activeUser?.username || 'administrator'
    );
    setDefaultsMap(nextDefaults);
  };

  const handleInitializeSheets = async () => {
    await initializeDatabaseSheets(dbConfig, activeUser?.username || 'administrator');
    await loadDirectoryData(dbConfig);
  };

  const handlePortalSignOut = () => {
    setActiveUser(null);
    setPendingPasswordRotationUser(null);
    setActiveRoute('welcome');
  };

  // Forced password rotation view when user logged in via default password with no current password set
  if (pendingPasswordRotationUser && !activeUser) {
    return (
      <>
        <PasswordChangeView
          user={pendingPasswordRotationUser}
          isForcedRotation={true}
          spreadsheetId={dbConfig.spreadsheetId}
          usersSheetName={dbConfig.usersSheetName}
          onRequestConfirm={setConfirmDialog}
          onSaveNewPassword={async (updatedUser) => {
            const saved = await updateUserInSheet(dbConfig, updatedUser);
            setUsers((prev) => prev.map((u) => (u.userId === saved.userId ? saved : u)));
            setPendingPasswordRotationUser(null);
            setActiveUser(saved);
            setActiveRoute('welcome');
          }}
          onCancel={() => setPendingPasswordRotationUser(null)}
        />
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      </>
    );
  }

  // Unauthenticated login screen
  if (!activeUser) {
    return (
      <>
        <LoginView
          dbConfig={dbConfig}
          googleConnected={googleConnected}
          googleAccountEmail={googleUser?.email || null}
          isConnecting={isConnecting}
          isLoadingUsers={isLoadingData}
          users={users}
          inspection={inspection}
          connectionError={connectionError}
          onGoogleConnect={handleGoogleConnect}
          onGoogleDisconnect={handleGoogleDisconnect}
          onSwitchMode={handleSwitchMode}
          onRefreshDirectory={() => loadDirectoryData(dbConfig)}
          onInitializeAndCreateAdmin={handleInitializeAndCreateAdmin}
          onRequestConfirm={setConfirmDialog}
          onLoginSuccess={(user) => {
            setActiveUser(user);
            setActiveRoute('welcome');
          }}
          onRequirePasswordChange={(user) => {
            setPendingPasswordRotationUser(user);
          }}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      </>
    );
  }

  const canAccessAdmin = userHasModule(activeUser, defaultsMap, ModuleKey.AdminUsers);
  const canAccessSoa = userHasModule(activeUser, defaultsMap, ModuleKey.BillsIntake);
  const canAccessOnlinePayment =
    canAccessSoa || userHasModule(activeUser, defaultsMap, ModuleKey.PaymentBatching);
  const canAccessSoaDirectory =
    canAccessSoa ||
    canAccessOnlinePayment ||
    userHasModule(activeUser, defaultsMap, ModuleKey.AuditReports);
  const canEditSoa = canAccessSoa && activeUser.accessLevel !== AccessLevel.Viewer;

  // Guard module routes strictly by effective module access
  const resolvedRoute: PortalRoute =
    (activeRoute === 'admin' && !canAccessAdmin) ||
    (activeRoute === 'soa_processing' && !canAccessSoa) ||
    (activeRoute === 'soa_directory' && !canAccessSoaDirectory) ||
    (activeRoute === 'online_payment' && !canAccessOnlinePayment)
      ? 'welcome'
      : activeRoute;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        activeRoute={resolvedRoute}
        canAccessSoa={canAccessSoa}
        canAccessSoaDirectory={canAccessSoaDirectory}
        canAccessOnlinePayment={canAccessOnlinePayment}
        canAccessAdmin={canAccessAdmin}
        theme={theme}
        onToggleTheme={toggleTheme}
        onNavigate={setActiveRoute}
        onSignOut={handlePortalSignOut}
      />

      {resolvedRoute === 'welcome' && (
        <BlankWelcomeView
          user={activeUser}
          defaultsMap={defaultsMap}
          onNavigate={setActiveRoute}
        />
      )}

      {resolvedRoute === 'soa_processing' && canAccessSoa && (
        <SoaProcessingWorkbench
          currentUser={activeUser}
          dbConfig={dbConfig}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'soa_directory' && canAccessSoaDirectory && (
        <SoaDirectoryView
          currentUser={activeUser}
          dbConfig={dbConfig}
          canEdit={canEditSoa}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'online_payment' && canAccessOnlinePayment && (
        <OnlinePaymentWorkbench
          currentUser={activeUser}
          dbConfig={dbConfig}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'admin' && canAccessAdmin && (
        <AdminDashboard
          currentUser={activeUser}
          users={users}
          defaultsMap={defaultsMap}
          dbConfig={dbConfig}
          inspection={inspection}
          isLoading={isLoadingData}
          googleConnected={googleConnected}
          googleAccountEmail={googleUser?.email || null}
          isConnectingGoogle={isConnecting}
          onConnectGoogleReadOnly={handleConnectGoogleReadOnly}
          onRefresh={() => loadDirectoryData(dbConfig)}
          onRequestConfirm={setConfirmDialog}
          onCreateUser={handleCreateUser}
          onUpdateUser={handleUpdateUser}
          onDeleteUser={handleDeleteUser}
          onSaveDefaults={handleSaveDefaults}
          onInitializeSheets={handleInitializeSheets}
        />
      )}

      {resolvedRoute === 'password' && (
        <PasswordChangeView
          user={activeUser}
          isForcedRotation={false}
          spreadsheetId={dbConfig.spreadsheetId}
          usersSheetName={dbConfig.usersSheetName}
          onRequestConfirm={setConfirmDialog}
          onSaveNewPassword={async (updatedUser) => {
            const saved = await updateUserInSheet(dbConfig, updatedUser);
            setUsers((prev) => prev.map((u) => (u.userId === saved.userId ? saved : u)));
            setActiveUser(saved);
          }}
          onCancel={() => setActiveRoute('welcome')}
        />
      )}

      <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
}
