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
  UserStatus,
} from './types/portal';
import { PortalRoute } from './types/navigation';
import { googleLogout, googleSignIn, initAuth } from './services/googleAuth';
import {
  DatabaseConfig,
  createUserInSheet,
  deleteUserInSheet,
  fetchAccessDefaults,
  fetchUsers,
  getInitialDatabaseConfig,
  initializeDatabaseSheets,
  inspectSpreadsheet,
  saveAccessDefaultsInSheet,
  updateUserInSheet,
} from './services/sheetsDatabase';
import { AdminDashboard, AdminTab } from './components/AdminDashboard';
import { BlankWelcomeView } from './components/BlankWelcomeView';
import { ConfirmModal } from './components/ConfirmModal';
import { LoginView } from './components/LoginView';
import { PasswordChangeView } from './components/PasswordChangeView';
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
  const [isBypassSession, setIsBypassSession] = useState(false);
  const [initialAdminTab, setInitialAdminTab] = useState<AdminTab>('users');
  const [pendingPasswordRotationUser, setPendingPasswordRotationUser] = useState<PortalUser | null>(
    null
  );
  const [activeRoute, setActiveRoute] = useState<PortalRoute>('welcome');

  // Explicit confirmation modal state for every Google Sheets write
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  const loadDirectoryData = useCallback(async (config: DatabaseConfig) => {
    setIsLoadingData(true);
    setConnectionError(null);
    try {
      const meta = await inspectSpreadsheet(config);
      setInspection(meta);

      const loadedDefaults = await fetchAccessDefaults(config);
      setDefaultsMap(loadedDefaults);

      if (meta.hasUsersSheet) {
        const loadedUsers = await fetchUsers(config);
        setUsers(loadedUsers);
        // Keep active session user synced with fresh spreadsheet state if signed in
        setActiveUser((prev) => {
          if (!prev) return null;
          return loadedUsers.find((u) => u.userId === prev.userId) || prev;
        });
      } else {
        setUsers([]);
      }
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

  // Auto-load directory if Apps Script URL is preconfigured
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

    if (mode === 'apps_script' && nextUrl) {
      await loadDirectoryData(nextConfig);
    } else if (mode === 'sheets_oauth' && googleConnected) {
      await loadDirectoryData(nextConfig);
    }
  };

  const handleInitializeAndCreateAdmin = async (adminUser: Omit<PortalUser, 'rowIndex'>) => {
    await initializeDatabaseSheets(dbConfig, adminUser.username);
    await createUserInSheet(dbConfig, adminUser);
    await loadDirectoryData(dbConfig);
  };

  const handleCreateUser = async (user: Omit<PortalUser, 'rowIndex'>) => {
    await createUserInSheet(dbConfig, user);
    await loadDirectoryData(dbConfig);
  };

  const handleUpdateUser = async (user: PortalUser) => {
    await updateUserInSheet(dbConfig, user);
    await loadDirectoryData(dbConfig);
  };

  const handleDeleteUser = async (user: PortalUser) => {
    await deleteUserInSheet(dbConfig, user);
    await loadDirectoryData(dbConfig);
  };

  const handleSaveDefaults = async (nextDefaults: AccessLevelDefaultsMap) => {
    await saveAccessDefaultsInSheet(
      dbConfig,
      nextDefaults,
      activeUser?.username || 'administrator'
    );
    await loadDirectoryData(dbConfig);
  };

  const handleInitializeSheets = async () => {
    await initializeDatabaseSheets(dbConfig, activeUser?.username || 'administrator');
    await loadDirectoryData(dbConfig);
  };

  const handlePortalSignOut = () => {
    setActiveUser(null);
    setIsBypassSession(false);
    setInitialAdminTab('users');
    setPendingPasswordRotationUser(null);
    setActiveRoute('welcome');
  };

  const handleBypassLogin = () => {
    const now = new Date().toISOString();
    const bypassAdmin: PortalUser = {
      rowIndex: 0,
      userId: 'BYPASS-ADMIN',
      username: 'temp.bypass.admin',
      fullName: 'Temporary Admin (Bypass Preview)',
      email: googleUser?.email || '',
      accessLevel: AccessLevel.Administrator,
      defaultPasswordHash: '',
      currentPasswordHash: '',
      addedModules: [],
      removedModules: [],
      status: UserStatus.Active,
      createdAt: now,
      updatedAt: now,
      lastLogin: now,
    };
    setActiveUser(bypassAdmin);
    setIsBypassSession(true);
    setInitialAdminTab('database');
    setActiveRoute('admin');
  };

  const isDatabaseConnected =
    (dbConfig.mode === 'sheets_oauth' && googleConnected) ||
    (dbConfig.mode === 'apps_script' && Boolean(dbConfig.appsScriptUrl));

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
            await updateUserInSheet(dbConfig, updatedUser);
            await loadDirectoryData(dbConfig);
            setPendingPasswordRotationUser(null);
            setActiveUser(updatedUser);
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
            setIsBypassSession(false);
            setInitialAdminTab('users');
            setActiveUser(user);
            setActiveRoute('welcome');
          }}
          onRequirePasswordChange={(user) => {
            setIsBypassSession(false);
            setPendingPasswordRotationUser(user);
          }}
          onBypassLogin={handleBypassLogin}
        />
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      </>
    );
  }

  const canAccessAdmin = userHasModule(activeUser, defaultsMap, ModuleKey.AdminUsers);

  // Guard Admin Dashboard route strictly by module access
  const resolvedRoute: PortalRoute =
    activeRoute === 'admin' && !canAccessAdmin ? 'welcome' : activeRoute;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        activeRoute={resolvedRoute}
        canAccessAdmin={canAccessAdmin}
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

      {resolvedRoute === 'admin' && canAccessAdmin && (
        <AdminDashboard
          key={initialAdminTab}
          currentUser={activeUser}
          users={users}
          defaultsMap={defaultsMap}
          dbConfig={dbConfig}
          inspection={inspection}
          isLoading={isLoadingData}
          initialTab={initialAdminTab}
          isBypassSession={isBypassSession}
          isDatabaseConnected={isDatabaseConnected}
          onConnectGoogle={handleGoogleConnect}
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
            await updateUserInSheet(dbConfig, updatedUser);
            await loadDirectoryData(dbConfig);
            setActiveUser(updatedUser);
          }}
          onCancel={() => setActiveRoute('welcome')}
        />
      )}

      <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
}
