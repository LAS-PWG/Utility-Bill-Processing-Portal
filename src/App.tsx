import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  INITIAL_ACCESS_LEVEL_DEFAULTS,
  isValidAccessLevel,
  isValidModuleKey,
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
import { setAuditActorContext } from './services/auditLogService';
import {
  VisualThemeId,
  applyVisualThemeToDocument,
  loadInitialVisualTheme,
} from './themes/themeRegistry';
import { BillingWorkspaceSnapshot } from './types/billing';
import { subscribeBillingSnapshotUpdates } from './utils/snapshotBus';
import {
  fetchApprovalRequests,
  subscribeApprovalQueueCount,
} from './services/approvalService';
import { ConfirmModal } from './components/ConfirmModal';
import { LoginView } from './components/LoginView';
import { PasswordChangeView } from './components/PasswordChangeView';
import { PendingRfpLockoutModal } from './components/PendingRfpLockoutModal';
import { TopBar } from './components/TopBar';
import {
  PendingRfpLockRecord,
  clearPendingRfpLock,
  loadPendingRfpLock,
  subscribePendingRfpLock,
} from './utils/pendingRfpLock';

// Route-level code splitting: heavy workbenches load on first visit instead of inflating the initial bundle.
const OperationsOverview = lazy(() =>
  import('./components/OperationsOverview').then((m) => ({
    default: m.OperationsOverview,
  }))
);
const AccountsBillersView = lazy(() =>
  import('./components/AccountsBillersView').then((m) => ({
    default: m.AccountsBillersView,
  }))
);
const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const ChangeLogView = lazy(() =>
  import('./components/ChangeLogView').then((m) => ({ default: m.ChangeLogView }))
);
const ApprovalsView = lazy(() =>
  import('./components/ApprovalsView').then((m) => ({ default: m.ApprovalsView }))
);
const OnlinePaymentWorkbench = lazy(() =>
  import('./components/OnlinePaymentWorkbench').then((m) => ({
    default: m.OnlinePaymentWorkbench,
  }))
);
const GcashLedgerView = lazy(() =>
  import('./components/GcashLedgerView').then((m) => ({
    default: m.GcashLedgerView,
  }))
);
const OnlinePaymentDeskApp = lazy(() =>
  import('./online-desk/OnlinePaymentDeskApp').then((m) => ({
    default: m.OnlinePaymentDeskApp,
  }))
);
const ReportsView = lazy(() =>
  import('./components/ReportsView').then((m) => ({ default: m.ReportsView }))
);
const RfpDisbursementWorkbench = lazy(() =>
  import('./components/RfpDisbursementWorkbench').then((m) => ({
    default: m.RfpDisbursementWorkbench,
  }))
);
const SoaDirectoryView = lazy(() =>
  import('./components/SoaDirectoryView').then((m) => ({ default: m.SoaDirectoryView }))
);
const SoaProcessingWorkbench = lazy(() =>
  import('./components/SoaProcessingWorkbench').then((m) => ({
    default: m.SoaProcessingWorkbench,
  }))
);
const TransitoryCutoverWorkbench = lazy(() =>
  import('./components/TransitoryCutoverWorkbench').then((m) => ({
    default: m.TransitoryCutoverWorkbench,
  }))
);
const ExperimentalPortalShell = lazy(() =>
  import('./experimental/ExperimentalPortalShell').then((m) => ({
    default: m.ExperimentalPortalShell,
  }))
);

function RouteLoadingFallback() {
  return (
    <div className="flex items-center justify-center px-6 py-24 text-sm text-slate-500" role="status">
      <span className="mr-3 inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />
      Loading module…
    </div>
  );
}

const PORTAL_SESSION_STORAGE_KEY = 'ubpp_portal_session_v1';
const PORTAL_ROUTE_STORAGE_KEY = 'ubpp_portal_route_v1';
const PORTAL_EXP_UI_STORAGE_KEY = 'ubpp_experimental_ui_v2';

interface PersistedPortalSession {
  rowIndex: number;
  userId: string;
  username: string;
  fullName: string;
  email: string;
  accessLevel: string;
  addedModules: string[];
  removedModules: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
  lastLogin: string;
}

function savePersistedPortalSession(user: PortalUser): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedPortalSession = {
      rowIndex: user.rowIndex,
      userId: user.userId,
      username: user.username,
      fullName: user.fullName,
      email: user.email,
      accessLevel: user.accessLevel,
      addedModules: user.addedModules,
      removedModules: user.removedModules,
      status: user.status,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      lastLogin: user.lastLogin,
    };
    window.localStorage.setItem(PORTAL_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage write failures
  }
}

function clearPersistedPortalSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PORTAL_SESSION_STORAGE_KEY);
    window.localStorage.removeItem(PORTAL_ROUTE_STORAGE_KEY);
  } catch {
    // ignore storage removal failures
  }
}

function loadPersistedPortalSession(): PortalUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PORTAL_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedPortalSession>;
    if (
      !parsed ||
      typeof parsed.userId !== 'string' ||
      !parsed.userId.trim() ||
      typeof parsed.username !== 'string' ||
      !parsed.username.trim() ||
      typeof parsed.accessLevel !== 'string' ||
      !isValidAccessLevel(parsed.accessLevel) ||
      parsed.status !== UserStatus.Active
    ) {
      clearPersistedPortalSession();
      return null;
    }

    return {
      rowIndex: typeof parsed.rowIndex === 'number' ? parsed.rowIndex : 2,
      userId: parsed.userId,
      username: parsed.username,
      fullName: typeof parsed.fullName === 'string' ? parsed.fullName : parsed.username,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      accessLevel: parsed.accessLevel,
      defaultPasswordHash: '',
      currentPasswordHash: '',
      addedModules: Array.isArray(parsed.addedModules)
        ? parsed.addedModules.filter((m): m is ModuleKey => typeof m === 'string' && isValidModuleKey(m))
        : [],
      removedModules: Array.isArray(parsed.removedModules)
        ? parsed.removedModules.filter((m): m is ModuleKey => typeof m === 'string' && isValidModuleKey(m))
        : [],
      status: UserStatus.Active,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      lastLogin: typeof parsed.lastLogin === 'string' ? parsed.lastLogin : '',
    };
  } catch {
    clearPersistedPortalSession();
    return null;
  }
}

const PERSISTABLE_ROUTES = new Set<PortalRoute>([
  'welcome',
  'soa_processing',
  'soa_directory',
  'online_payment',
  'online_desk',
  'rfp_disbursement',
  'legacy_cutover',
  'reports',
  'accounts_billers',
  'approvals',
  'change_log',
  'admin',
]);

const ROUTE_AUDIT_LABELS: Record<PortalRoute, string> = {
  welcome: 'Welcome',
  soa_processing: 'SOA Processing',
  soa_directory: 'SOA Directory',
  online_payment: 'Online Payment',
  online_desk: 'Online Payment Desk',
  gcash_ledger: 'GCash Ledger',
  rfp_disbursement: 'RFP & CV Disbursement',
  legacy_cutover: 'Legacy Cutover (Transitory)',
  reports: 'Reports',
  accounts_billers: 'Account & Biller Management',
  approvals: 'Change Approvals Queue',
  change_log: 'Site-Wide Change Log',
  admin: 'Admin Dashboard',
  password: 'Password Rotation',
};

function loadPersistedPortalRoute(): PortalRoute {
  if (typeof window === 'undefined') return 'welcome';
  try {
    const saved = window.localStorage.getItem(PORTAL_ROUTE_STORAGE_KEY) as PortalRoute | null;
    if (saved && PERSISTABLE_ROUTES.has(saved)) {
      return saved;
    }
  } catch {
    // ignore storage read errors
  }
  return 'welcome';
}

export default function App() {
  const [dbConfig, setDbConfig] = useState<DatabaseConfig>(() => getInitialDatabaseConfig());
  const googleConnected = false;
  const isConnecting = false;
  const [routeIntent, setRouteIntent] = useState<{
    route: PortalRoute;
    tab?: string;
    search?: string;
  } | null>(null);

  const [users, setUsers] = useState<PortalUser[]>([]);
  const [defaultsMap, setDefaultsMap] = useState<AccessLevelDefaultsMap>(
    INITIAL_ACCESS_LEVEL_DEFAULTS
  );
  const [inspection, setInspection] = useState<SpreadsheetInspection | null>(null);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  // Authenticated portal session (persisted across reloads until explicit sign-out; password hashes are never stored)
  const [activeUser, setActiveUser] = useState<PortalUser | null>(() =>
    loadPersistedPortalSession()
  );
  const [pendingPasswordRotationUser, setPendingPasswordRotationUser] = useState<PortalUser | null>(
    null
  );
  const [activeRoute, setActiveRoute] = useState<PortalRoute>(() =>
    loadPersistedPortalSession() ? loadPersistedPortalRoute() : 'welcome'
  );
  const [reportFocusAccountNo, setReportFocusAccountNo] = useState<string>('');
  const [activeReportTab, setActiveReportTab] = useState<
    'account_ledger' | 'cv_report' | 'hart_report' | 'online_report' | 'historical_archive'
  >('account_ledger');
  const [activeDeskTab, setActiveDeskTab] = useState<
    'to_pay' | 'for_rfp' | 'liquidation_gl' | 'borrowed' | 'losses' | 'gcash'
  >('to_pay');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (activeUser && PERSISTABLE_ROUTES.has(activeRoute)) {
      try {
        window.localStorage.setItem(PORTAL_ROUTE_STORAGE_KEY, activeRoute);
      } catch {
        // ignore storage write failures
      }
    }
  }, [activeUser, activeRoute]);

  // Keep global audit actor context synced for every User DB & Operational DB write
  useEffect(() => {
    if (activeUser) {
      setAuditActorContext({
        actorUsername: activeUser.username,
        actorRole: activeUser.accessLevel,
        moduleSource: ROUTE_AUDIT_LABELS[activeRoute] || 'Portal',
      });
    } else if (pendingPasswordRotationUser) {
      setAuditActorContext({
        actorUsername: pendingPasswordRotationUser.username,
        actorRole: pendingPasswordRotationUser.accessLevel,
        moduleSource: 'Password Rotation',
      });
    } else {
      setAuditActorContext({
        actorUsername: 'system',
        actorRole: '',
        moduleSource: 'Login',
      });
    }
  }, [activeUser, pendingPasswordRotationUser, activeRoute]);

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

  const [isExperimentalUi, setIsExperimentalUi] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem(PORTAL_EXP_UI_STORAGE_KEY);
      // Default to Experimental UI unless the user explicitly opted into Original View ('0')
      return saved !== '0';
    } catch {
      return true;
    }
  });

  const [expExternalNav, setExpExternalNav] = useState<{
    intent: import('./experimental/types').ExpRouteIntent;
    accountNo?: string;
    token: number;
  } | null>(null);

  const navigateInsideExperimental = useCallback(
    (route: import('./experimental/types').ExpRoute, extra?: { reportTab?: import('./experimental/types').ExpReportTab; accountNo?: string }) => {
      setExpExternalNav({
        intent: {
          route,
          ...(extra?.reportTab ? { reportTab: extra.reportTab } : {}),
        },
        accountNo: extra?.accountNo,
        token: Date.now(),
      });
    },
    []
  );

  const toggleExperimentalUi = useCallback((next: boolean) => {
    setIsExperimentalUi(next);
    try {
      window.localStorage.setItem(PORTAL_EXP_UI_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // ignore
    }
  }, []);

  // Switchable visual theme preset ('warm' | 'classic', persisted in localStorage)
  const [visualTheme, setVisualTheme] = useState<VisualThemeId>(() => loadInitialVisualTheme());

  useEffect(() => {
    applyVisualThemeToDocument(visualTheme);
  }, [visualTheme]);

  const toggleVisualTheme = useCallback(() => {
    setVisualTheme((prev) => (prev === 'warm' ? 'classic' : 'warm'));
  }, []);

  // Explicit confirmation modal state for every Google Sheets write
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [queueBadges, setQueueBadges] = useState<{
    billIntake?: number;
    onlinePay?: number;
    rfpCv?: number;
    approvals?: number;
  }>({});

  // App-wide Official RFP Number Lockout (persists across refresh, tab close, browser reopen & re-login)
  const [pendingRfpLock, setPendingRfpLock] = useState<PendingRfpLockRecord | null>(() => {
    const restored = loadPersistedPortalSession();
    return restored ? loadPendingRfpLock(restored.username) : null;
  });
  const [lockoutModalState, setLockoutModalState] = useState<{
    reason: 'reopened' | 'navigation';
    blockedTargetLabel?: string;
  } | null>(() => {
    const restored = loadPersistedPortalSession();
    return restored && loadPendingRfpLock(restored.username) ? { reason: 'reopened' } : null;
  });
  const [autoResumeRfpLockToken, setAutoResumeRfpLockToken] = useState(0);

  // Sync pending RFP lock on user login/change and cross-component localStorage updates
  useEffect(() => {
    if (!activeUser) {
      setPendingRfpLock(null);
      setLockoutModalState(null);
      return;
    }
    const initial = loadPendingRfpLock(activeUser.username);
    setPendingRfpLock(initial);
    if (initial) {
      setLockoutModalState((prev) => prev || { reason: 'reopened' });
    }
    return subscribePendingRfpLock(() => {
      const updated = loadPendingRfpLock(activeUser.username);
      setPendingRfpLock(updated);
      if (!updated) {
        setLockoutModalState(null);
      }
    });
  }, [activeUser?.username]);

  // Warn before closing or refreshing the browser tab whenever an unsaved RFP lock is active
  useEffect(() => {
    if (!pendingRfpLock) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue =
        'An RFP Print View was opened without saving its official RFP Number. Are you sure you want to leave?';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [pendingRfpLock]);

  const handleNavigateGuarded = useCallback(
    (nextRoute: PortalRoute) => {
      if (pendingRfpLock && nextRoute !== 'rfp_disbursement') {
        setLockoutModalState({
          reason: 'navigation',
          blockedTargetLabel: ROUTE_AUDIT_LABELS[nextRoute] || nextRoute,
        });
        return;
      }
      setActiveRoute(nextRoute);
    },
    [pendingRfpLock]
  );

  const handleSelectReportGuarded = useCallback(
    (tab: 'account_ledger' | 'cv_report' | 'hart_report' | 'online_report' | 'historical_archive') => {
      if (pendingRfpLock) {
        setLockoutModalState({
          reason: 'navigation',
          blockedTargetLabel: 'Reports',
        });
        return;
      }
      setActiveReportTab(tab);
      setActiveRoute('reports');
    },
    [pendingRfpLock]
  );

  const handleSelectDeskTabGuarded = useCallback(
    (tab: 'to_pay' | 'for_rfp' | 'liquidation_gl' | 'borrowed' | 'losses' | 'gcash') => {
      if (pendingRfpLock) {
        setLockoutModalState({
          reason: 'navigation',
          blockedTargetLabel: 'Online Payment Desk',
        });
        return;
      }
      setActiveDeskTab(tab);
      setActiveRoute('online_desk');
    },
    [pendingRfpLock]
  );

  const handleOverviewSnapshotLoaded = useCallback(
    (snap: BillingWorkspaceSnapshot) => {
      const billIntake = (snap.forProcessQueue || []).length;
      const onlinePay = (snap.onlinePaymentRows || []).filter(
        (op) => !/moved\s*to\s*cheque|rfp|liquidat|cancel/i.test(op.status || '')
      ).length;
      const rfpCv = (snap.rfpGroups || []).filter(
        (g) => !g.isCancelled && (g.stage === 'Pending CV' || g.stage === 'Cheque Released')
      ).length;
      setQueueBadges((prev) => ({ ...prev, billIntake, onlinePay, rfpCv }));

      // Auto-clear pending RFP lock if all locked SOAs were already saved into active RFP_Request
      if (activeUser) {
        const currentLock = loadPendingRfpLock(activeUser.username);
        if (currentLock && currentLock.lines.length > 0) {
          const activeSoaIds = new Set(
            (snap.rfpGroups || [])
              .filter((g) => !g.isCancelled)
              .flatMap((g) => g.rows.map((r) => (r.requestId || '').trim().toLowerCase()))
              .filter(Boolean)
          );
          const allSaved = currentLock.lines.every(
            (l) => l.soaId && activeSoaIds.has(l.soaId.trim().toLowerCase())
          );
          if (allSaved) {
            clearPendingRfpLock(activeUser.username);
          }
        }
      }
    },
    [activeUser]
  );

  // Keep Approvals badge live when requests are submitted or resolved
  useEffect(() => {
    const unsubscribe = subscribeApprovalQueueCount((pendingCount) => {
      setQueueBadges((prev) => ({ ...prev, approvals: pendingCount }));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!activeUser || dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) return;
    fetchApprovalRequests(dbConfig).catch(() => {});
  }, [activeUser?.username, dbConfig.mode, dbConfig.appsScriptUrl]);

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
        const liveUser = snapshot.users.find(
          (u) =>
            u.userId === prev.userId ||
            u.username.trim().toLowerCase() === prev.username.trim().toLowerCase()
        );
        if (
          !liveUser ||
          liveUser.status !== UserStatus.Active ||
          !liveUser.currentPasswordHash.trim()
        ) {
          clearPersistedPortalSession();
          return null;
        }
        savePersistedPortalSession(liveUser);
        return liveUser;
      });
    } catch (err) {
      setConnectionError(
        err instanceof Error ? err.message : 'Unable to read from the Google Spreadsheet.'
      );
    } finally {
      setIsLoadingData(false);
    }
  }, []);

  // Subscribe to snapshot updates from ANY workbench (zero network cost) to keep TopBar badges live (RW3)
  useEffect(() => {
    return subscribeBillingSnapshotUpdates(handleOverviewSnapshotLoaded);
  }, [handleOverviewSnapshotLoaded]);

  // Auto-load directory when Apps Script mode is active (single deduplicated sync)
  useEffect(() => {
    if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
      void loadDirectoryData(dbConfig);
    }
  }, [dbConfig, loadDirectoryData]);

  const handleGoogleConnect = async () => {
    setConnectionError('Google Sign-In is disabled. Sign in with your portal username and password.');
  };

  const handleConnectGoogleReadOnly = async () => {
    setConnectionError('Google Sign-In is disabled. Portal uses the Apps Script Bridge.');
  };

  const handleGoogleDisconnect = async () => {
    // Google Sign-In disabled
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
    setActiveUser((prev) => {
      if (prev && prev.userId === saved.userId) {
        savePersistedPortalSession(saved);
        return saved;
      }
      return prev;
    });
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
    clearPersistedPortalSession();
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
            savePersistedPortalSession(saved);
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
          googleAccountEmail={null}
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
            savePersistedPortalSession(user);
            setActiveUser(user);
            setActiveRoute('welcome');
          }}
          onRequirePasswordChange={(user) => {
            setPendingPasswordRotationUser(user);
          }}
          theme={theme}
          onToggleTheme={toggleTheme}
          visualTheme={visualTheme}
          onToggleVisualTheme={toggleVisualTheme}
        />
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      </>
    );
  }

  // Strict granular per-module access checks (honors Role Defaults & per-user overrides)
  const isViewer = activeUser.accessLevel === AccessLevel.Viewer;

  // 1. Bill Intake & SOA
  const canViewSoa = userHasModule(activeUser, defaultsMap, ModuleKey.BillsIntake);
  const canEditSoa = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.BillsIntakeEncode);
  const canAccessSoa = canViewSoa || canEditSoa;
  const canViewSoaDir = userHasModule(activeUser, defaultsMap, ModuleKey.SoaDirectory);
  const canEditSoaDirectory =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.SoaDirectoryEdit);
  const canContestSoa =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.SoaContest);
  const canAccessSoaDirectory = canViewSoaDir || canEditSoaDirectory;

  // 2. Online Pay
  const canViewOnlinePay = userHasModule(activeUser, defaultsMap, ModuleKey.PaymentBatching);
  const canQueueOnlinePay =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlinePayQueue);
  const canDeferOverride =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeferOverride);
  const canSyncOnlinePrf =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlinePayPrfSync);
  const canAccessOnlinePayment = canViewOnlinePay || canQueueOnlinePay || canSyncOnlinePrf;

  // 3. RFP & CV
  const canViewCreateRfp = userHasModule(activeUser, defaultsMap, ModuleKey.InvoiceApproval);
  const canCreateRfp = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpCreate);
  const canEditRfpData = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpEditData);
  const canAddRfpSoa = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpAddSoa);
  const canRemoveRfpSoa = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpRemoveSoa);
  const canViewCvReleases = userHasModule(activeUser, defaultsMap, ModuleKey.RfpCvView);
  const canRecordCv = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpCvRecord);
  const canCancelRfp = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpCancel);
  const canForceAdvOrZero =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.RfpForceAdvZero);
  const canAccessRfpOr = userHasModule(activeUser, defaultsMap, ModuleKey.RfpOrManage);
  const canViewReplenishment = userHasModule(activeUser, defaultsMap, ModuleKey.OnlineReplenishment);
  const canTagReplenishment =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlineReplenishmentTag);
  const canViewCancelledRfps = userHasModule(activeUser, defaultsMap, ModuleKey.RfpCancelledView);
  const canAccessRfp =
    canViewCreateRfp ||
    canCreateRfp ||
    canEditRfpData ||
    canAddRfpSoa ||
    canRemoveRfpSoa ||
    canViewCvReleases ||
    canRecordCv ||
    canCancelRfp ||
    canForceAdvOrZero ||
    canAccessRfpOr ||
    canViewReplenishment ||
    canTagReplenishment ||
    canViewCancelledRfps;

  // 4. Reports & Directories
  const canViewAccountLedgerReport = userHasModule(activeUser, defaultsMap, ModuleKey.Reports);
  const canViewCvReport = userHasModule(activeUser, defaultsMap, ModuleKey.CvReport);
  const canViewHartReport = userHasModule(activeUser, defaultsMap, ModuleKey.HartReport);
  const canViewOnlineReport = userHasModule(activeUser, defaultsMap, ModuleKey.OnlineReport);
  const canViewHistoricalArchive = userHasModule(
    activeUser,
    defaultsMap,
    ModuleKey.HistoricalArchive
  );
  const canAccessReports =
    canViewAccountLedgerReport ||
    canViewCvReport ||
    canViewHartReport ||
    canViewOnlineReport ||
    canViewHistoricalArchive;
  const canViewAccountsDir = userHasModule(activeUser, defaultsMap, ModuleKey.AccountLedger);
  const canEditAccounts =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.AccountsManage);
  const canViewBillersDir = userHasModule(activeUser, defaultsMap, ModuleKey.BillersView);
  const canEditBillers =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.BillersManage);
  const canAccessAccounts =
    canViewAccountsDir || canEditAccounts || canViewBillersDir || canEditBillers;

  // 5. Tools & Admin
  const canAccessLegacyCutover = userHasModule(activeUser, defaultsMap, ModuleKey.LegacyCutover);
  const canApproveRequests = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.ApprovalQueue);
  const canBypassApproval = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.BypassApproval);
  const canForceUnlock = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.ConcurrencyForceUnlock);
  const canOverrideSoaTotal = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.SoaAmountOverride);
  const canViewChangeLog = userHasModule(activeUser, defaultsMap, ModuleKey.AuditReports);
  const canRevertAudit = !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.AuditRevert);
  const canAccessChangeLog = canViewChangeLog || canRevertAudit;
  const canAccessApprovals =
    canApproveRequests ||
    (!canBypassApproval &&
      (canEditSoaDirectory || canEditRfpData || canAddRfpSoa || canRemoveRfpSoa || canCancelRfp));
  const canAdminUsers = userHasModule(activeUser, defaultsMap, ModuleKey.AdminUsers);
  const canAdminRoles = userHasModule(activeUser, defaultsMap, ModuleKey.AdminRoles);
  const canManageSpecialRules =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.SpecialRulesManage);
  const canViewSpecialRules =
    userHasModule(activeUser, defaultsMap, ModuleKey.SpecialRulesView) || canManageSpecialRules;
  const canAccessAdmin = canAdminUsers || canAdminRoles || canViewSpecialRules;

  // 5b. Integrated Online Payment Desk (granular built-in RBAC modules)
  const canAccessOnlineDeskTab = userHasModule(
    activeUser,
    defaultsMap,
    ModuleKey.OnlineDeskAccess
  );
  const canTagDeskToPay =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeskToPayTag);
  const canViewDeskToPay =
    userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeskToPayView) || canTagDeskToPay;
  const canViewDeskForRfp = userHasModule(
    activeUser,
    defaultsMap,
    ModuleKey.OnlineDeskForRfpView
  );
  const canTagDeskLiquidation =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeskLiqTag);
  const canViewDeskLiquidation =
    userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeskLiqView) || canTagDeskLiquidation;
  const canTagDeskBorrowed =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeskBorrowedTag);
  const canViewDeskBorrowed =
    userHasModule(activeUser, defaultsMap, ModuleKey.OnlineDeskBorrowedView) || canTagDeskBorrowed;
  const canAccessOnlineDesk =
    canAccessOnlineDeskTab &&
    (canViewDeskToPay || canViewDeskForRfp || canViewDeskLiquidation || canViewDeskBorrowed);
  const deskRoleScope: 'online_payer' | 'liquidation_gl' | 'all' =
    canViewDeskToPay && canViewDeskLiquidation
      ? 'all'
      : canViewDeskToPay
      ? 'online_payer'
      : 'liquidation_gl';
  const deskReadOnly =
    isViewer || (!canTagDeskToPay && !canTagDeskLiquidation && !canTagDeskBorrowed);
  const canManageGcash =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.GcashManage);
  const canAccessGcash =
    userHasModule(activeUser, defaultsMap, ModuleKey.GcashView) || canManageGcash;
  const canManageLosses =
    !isViewer && userHasModule(activeUser, defaultsMap, ModuleKey.OnlineLossesManage);
  const canViewLosses =
    userHasModule(activeUser, defaultsMap, ModuleKey.OnlineLossesView) || canManageLosses;

  // Guard module routes strictly by effective module access
  const resolvedRoute: PortalRoute =
    (activeRoute === 'admin' && !canAccessAdmin) ||
    (activeRoute === 'soa_processing' && !canAccessSoa) ||
    (activeRoute === 'soa_directory' && !canAccessSoaDirectory) ||
    (activeRoute === 'online_payment' && !canAccessOnlinePayment) ||
    (activeRoute === 'online_desk' && !canAccessOnlineDesk) ||
    (activeRoute === 'gcash_ledger' && !canAccessGcash) ||
    (activeRoute === 'rfp_disbursement' && !canAccessRfp) ||
    (activeRoute === 'legacy_cutover' && !canAccessLegacyCutover) ||
    (activeRoute === 'reports' && !canAccessReports) ||
    (activeRoute === 'accounts_billers' && !canAccessAccounts) ||
    (activeRoute === 'approvals' && !canAccessApprovals) ||
    (activeRoute === 'change_log' && !canAccessChangeLog)
      ? 'welcome'
      : activeRoute;

  if (isExperimentalUi) {
    return (
      <>
        <Suspense fallback={<RouteLoadingFallback />}>
          <ExperimentalPortalShell
            currentUser={activeUser}
            dbConfig={dbConfig}
            permissions={{
              isViewer,
              canAccessSoa,
              canEditSoa,
              canAccessSoaDirectory,
              canEditSoaDirectory,
              canContestSoa,
              canAccessOnlinePayment,
              canQueueOnlinePay,
              canDeferOverride,
              canSyncOnlinePrf,
              canAccessOnlineDesk,
              canViewDeskToPay,
              canTagDeskToPay,
              canViewDeskForRfp,
              canViewDeskLiquidation,
              canTagDeskLiquidation,
              canViewDeskBorrowed,
              canTagDeskBorrowed,
              canAccessGcash,
              canManageGcash,
              canViewLosses,
              canManageLosses,
              deskRoleScope,
              deskReadOnly,
              canAccessCreateRfp: canViewCreateRfp || canCreateRfp,
              canCreateRfp,
              canAccessCvReleases:
                canViewCvReleases ||
                canRecordCv ||
                canCancelRfp ||
                canForceAdvOrZero ||
                canEditRfpData ||
                canAddRfpSoa ||
                canRemoveRfpSoa ||
                canAccessRfpOr ||
                canViewReplenishment ||
                canTagReplenishment ||
                canViewCancelledRfps,
              canRecordCv,
              canEditRfpData,
              canAddRfpSoa,
              canRemoveRfpSoa,
              canCancelRfp,
              canForceAdvOrZero,
              canAccessRfpOr,
              canViewReplenishment: canViewReplenishment || canTagReplenishment,
              canTagReplenishment,
              canViewCancelledRfps,
              canAccessReports,
              canViewAccountLedgerReport,
              canViewCvReport,
              canViewHartReport,
              canViewOnlineReport,
              canViewHistoricalArchive,
              canBypassApproval,
              canForceUnlock,
              canOverrideSoaTotal,
              canAccessApprovals,
              canApproveRequests,
              canAccessAccounts,
              canAccessLegacyCutover,
              canAccessChangeLog,
              canAccessAdmin,
            }}
            theme={theme}
            onToggleTheme={toggleTheme}
            queueBadges={queueBadges}
            autoResumeRfpLockToken={autoResumeRfpLockToken}
            externalNavRequest={expExternalNav}
            onRequestConfirm={setConfirmDialog}
            onSnapshotLoaded={handleOverviewSnapshotLoaded}
            approvalsSlot={
              canAccessApprovals ? (
                <ApprovalsView
                  dbConfig={dbConfig}
                  currentUser={activeUser}
                  canApprove={canApproveRequests}
                  onRequestConfirm={setConfirmDialog}
                />
              ) : undefined
            }
            accountsSlot={
              canAccessAccounts ? (
                <AccountsBillersView
                  currentUser={activeUser}
                  dbConfig={dbConfig}
                  canEdit={canEditAccounts}
                  canViewAccounts={canViewAccountsDir || canEditAccounts}
                  canViewBillers={canViewBillersDir || canEditBillers}
                  canEditBillers={canEditBillers}
                  canOpenAdminMigration={activeUser.accessLevel === AccessLevel.Administrator}
                  onOpenAccountLedger={(accountNo) => {
                    setReportFocusAccountNo(accountNo);
                    setActiveReportTab('account_ledger');
                    navigateInsideExperimental('reports', {
                      reportTab: 'account_ledger',
                      accountNo,
                    });
                  }}
                  onOpenAdminMigration={() => {
                    navigateInsideExperimental('admin');
                  }}
                  onRequestConfirm={setConfirmDialog}
                />
              ) : undefined
            }
            cutoverSlot={
              canAccessLegacyCutover ? (
                <TransitoryCutoverWorkbench
                  currentUser={activeUser}
                  dbConfig={dbConfig}
                  onRequestConfirm={setConfirmDialog}
                />
              ) : undefined
            }
            activityLogSlot={
              canAccessChangeLog ? (
                <ChangeLogView
                  currentUser={activeUser}
                  dbConfig={dbConfig}
                  canRevertOverride={canRevertAudit}
                  onRequestConfirm={setConfirmDialog}
                  onDataReverted={() => void loadDirectoryData(dbConfig)}
                />
              ) : undefined
            }
            adminSlot={
              canAccessAdmin ? (
                <AdminDashboard
                  currentUser={activeUser}
                  users={users}
                  defaultsMap={defaultsMap}
                  dbConfig={dbConfig}
                  inspection={inspection}
                  isLoading={isLoadingData}
                  googleConnected={googleConnected}
                  googleAccountEmail={null}
                  isConnectingGoogle={isConnecting}
                  canAdminUsers={canAdminUsers}
                  canAdminRoles={canAdminRoles}
                  canViewSpecialRules={canViewSpecialRules}
                  canManageSpecialRules={canManageSpecialRules}
                  onConnectGoogleReadOnly={handleConnectGoogleReadOnly}
                  onRefresh={() => loadDirectoryData(dbConfig)}
                  onNavigate={(r) => {
                    const routeMap: Record<string, import('./experimental/types').ExpRoute> = {
                      overview: 'overview',
                      soa: 'bill_intake',
                      soa_directory: 'soa_directory',
                      online_payment: 'online_pay',
                      online_desk: 'online_desk',
                      rfp: 'create_rfp',
                      reports: 'reports',
                      approvals: 'approvals',
                      accounts: 'accounts',
                      legacy_cutover: 'legacy_cutover',
                      change_log: 'change_log',
                      admin: 'admin',
                    };
                    navigateInsideExperimental(routeMap[r] || 'overview');
                  }}
                  onRequestConfirm={setConfirmDialog}
                  onCreateUser={handleCreateUser}
                  onUpdateUser={handleUpdateUser}
                  onDeleteUser={handleDeleteUser}
                  onSaveDefaults={handleSaveDefaults}
                  onInitializeSheets={handleInitializeSheets}
                />
              ) : undefined
            }
            onExitExperimental={() => toggleExperimentalUi(false)}
            onSignOut={handlePortalSignOut}
          />
        </Suspense>

        <PendingRfpLockoutModal
          record={lockoutModalState ? pendingRfpLock : null}
          reason={lockoutModalState?.reason}
          blockedTargetLabel={lockoutModalState?.blockedTargetLabel}
          onResumeAndEnterRfp={() => {
            setLockoutModalState(null);
            setAutoResumeRfpLockToken((t) => t + 1);
          }}
          onConfirmDiscardAndUnlock={() => {
            clearPendingRfpLock(activeUser.username);
            setPendingRfpLock(null);
            setLockoutModalState(null);
          }}
        />

        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
      </>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        appsScriptUrl={dbConfig.appsScriptUrl}
        currentUser={activeUser}
        activeRoute={resolvedRoute}
        canAccessSoa={canAccessSoa}
        canAccessSoaDirectory={canAccessSoaDirectory}
        canAccessOnlinePayment={canAccessOnlinePayment}
        canAccessOnlineDesk={canAccessOnlineDesk}
        canAccessGcash={canAccessGcash}
        canViewDeskToPay={canViewDeskToPay}
        canViewDeskForRfp={canViewDeskForRfp}
        canViewDeskLiquidation={canViewDeskLiquidation}
        canViewDeskBorrowed={canViewDeskBorrowed}
        activeDeskTab={activeDeskTab}
        onSelectDeskTab={handleSelectDeskTabGuarded}
        canAccessRfp={canAccessRfp}
        canAccessLegacyCutover={canAccessLegacyCutover}
        canAccessReports={canAccessReports}
        canViewAccountLedger={canViewAccountLedgerReport}
        canViewCvReport={canViewCvReport}
        canViewHartReport={canViewHartReport}
        canViewOnlineReport={canViewOnlineReport}
        canViewHistoricalArchive={canViewHistoricalArchive}
        activeReportTab={activeReportTab}
        onSelectReport={handleSelectReportGuarded}
        canAccessAccounts={canAccessAccounts}
        canAccessApprovals={canAccessApprovals}
        canApproveRequests={canApproveRequests}
        canAccessChangeLog={canAccessChangeLog}
        canAccessAdmin={canAccessAdmin}
        queueBadges={queueBadges}
        theme={theme}
        onToggleTheme={toggleTheme}
        visualTheme={visualTheme}
        onToggleVisualTheme={toggleVisualTheme}
        onNavigate={handleNavigateGuarded}
        onEnterExperimental={() => toggleExperimentalUi(true)}
        onSignOut={handlePortalSignOut}
      />

      <Suspense fallback={<RouteLoadingFallback />}>
      {resolvedRoute === 'welcome' && (
        <OperationsOverview
          user={activeUser}
          defaultsMap={defaultsMap}
          dbConfig={dbConfig}
          onNavigate={(route, intent) => {
            setRouteIntent(intent ? { route, ...intent } : null);
            setActiveRoute(route);
          }}
          onSnapshotLoaded={handleOverviewSnapshotLoaded}
        />
      )}

      {resolvedRoute === 'soa_processing' && canAccessSoa && (
        <SoaProcessingWorkbench
          currentUser={activeUser}
          dbConfig={dbConfig}
          canEdit={canEditSoa}
          canForceUnlock={canForceUnlock}
          canOverrideTotal={canOverrideSoaTotal}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'soa_directory' && canAccessSoaDirectory && (
        <SoaDirectoryView
          currentUser={activeUser}
          dbConfig={dbConfig}
          canEdit={canEditSoaDirectory}
          canBypassApproval={canBypassApproval}
          canOverrideTotal={canOverrideSoaTotal}
          canContest={canContestSoa}
          canDefer={canQueueOnlinePay}
          canDeferOverride={canDeferOverride}
          initialSearch={routeIntent?.route === 'soa_directory' ? routeIntent.search : undefined}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'online_payment' && canAccessOnlinePayment && (
        <OnlinePaymentWorkbench
          currentUser={activeUser}
          dbConfig={dbConfig}
          canQueue={canQueueOnlinePay}
          canSyncPrf={canSyncOnlinePrf}
          canContest={canContestSoa}
          canDeferOverride={canDeferOverride}
          canViewLosses={canViewLosses}
          canManageLosses={canManageLosses}
          initialSearch={routeIntent?.route === 'online_payment' ? routeIntent.search : undefined}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'gcash_ledger' && canAccessGcash && (
        <main className="mx-auto max-w-[1600px] px-4 py-5 sm:px-6">
          <GcashLedgerView
            appsScriptUrl={dbConfig.appsScriptUrl}
            mode="portal"
            actorUsername={activeUser.username}
            canManage={canManageGcash}
          />
        </main>
      )}

      {resolvedRoute === 'online_desk' && canAccessOnlineDesk && (
        <OnlinePaymentDeskApp
          portalMode={{
            currentUserName: activeUser.fullName || activeUser.username,
            actorUsername: activeUser.username,
            appsScriptUrl: dbConfig.appsScriptUrl,
            roleScope: deskRoleScope,
            activeTabOverride: activeDeskTab,
            onTabChange: setActiveDeskTab,
            readOnly: deskReadOnly,
            permissions: {
              canViewToPay: canViewDeskToPay,
              canTagToPay: canTagDeskToPay,
              canViewForRfp: canViewDeskForRfp,
              canViewLiquidation: canViewDeskLiquidation,
              canTagLiquidation: canTagDeskLiquidation,
              canViewBorrowed: canViewDeskBorrowed,
              canTagBorrowed: canTagDeskBorrowed,
            },
          }}
        />
      )}

      {resolvedRoute === 'rfp_disbursement' && canAccessRfp && (
        <RfpDisbursementWorkbench
          currentUser={activeUser}
          dbConfig={dbConfig}
          onRequestConfirm={setConfirmDialog}
          initialTab={routeIntent?.route === 'rfp_disbursement' ? routeIntent.tab : undefined}
          initialSearch={routeIntent?.route === 'rfp_disbursement' ? routeIntent.search : undefined}
          autoResumeLockToken={autoResumeRfpLockToken}
          canViewCreate={canViewCreateRfp || canCreateRfp}
          canCreateRfp={canCreateRfp}
          canEditRfpData={canEditRfpData}
          canAddRfpSoa={canAddRfpSoa}
          canRemoveRfpSoa={canRemoveRfpSoa}
          canViewCv={canViewCvReleases || canRecordCv || canCancelRfp || canForceAdvOrZero || canEditRfpData || canAddRfpSoa || canRemoveRfpSoa}
          canRecordCv={canRecordCv}
          canCancelRfp={canCancelRfp}
          canForceAdvOrZero={canForceAdvOrZero}
          canBypassApproval={canBypassApproval}
          canForceUnlock={canForceUnlock}
          canOverrideSoaTotal={canOverrideSoaTotal}
          canAccessOr={canAccessRfpOr}
          canEncodeOr={!isViewer && canAccessRfpOr}
          canViewReplenishment={canViewReplenishment || canTagReplenishment}
          canTagReplenishment={canTagReplenishment}
          canViewCancelled={canViewCancelledRfps}
          canContest={canContestSoa}
          canDefer={canQueueOnlinePay}
          canDeferOverride={canDeferOverride}
        />
      )}

      {resolvedRoute === 'legacy_cutover' && canAccessLegacyCutover && (
        <TransitoryCutoverWorkbench
          currentUser={activeUser}
          dbConfig={dbConfig}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'reports' && canAccessReports && (
        <ReportsView
          currentUser={activeUser}
          dbConfig={dbConfig}
          initialAccountNo={reportFocusAccountNo}
          initialReport={activeReportTab}
          onReportChange={setActiveReportTab}
          canViewAccountLedger={canViewAccountLedgerReport}
          canViewCvReport={canViewCvReport}
          canViewHartReport={canViewHartReport}
          canViewOnlineReport={canViewOnlineReport}
          canViewHistoricalArchive={canViewHistoricalArchive}
        />
      )}

      {resolvedRoute === 'accounts_billers' && canAccessAccounts && (
        <AccountsBillersView
          currentUser={activeUser}
          dbConfig={dbConfig}
          canEdit={canEditAccounts}
          canViewAccounts={canViewAccountsDir || canEditAccounts}
          canViewBillers={canViewBillersDir || canEditBillers}
          canEditBillers={canEditBillers}
          canOpenAdminMigration={activeUser.accessLevel === AccessLevel.Administrator}
          onOpenAccountLedger={(accountNo) => {
            setReportFocusAccountNo(accountNo);
            setActiveReportTab('account_ledger');
            setActiveRoute('reports');
          }}
          onOpenAdminMigration={() => setActiveRoute('admin')}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'approvals' && canAccessApprovals && (
        <ApprovalsView
          dbConfig={dbConfig}
          currentUser={activeUser}
          canApprove={canApproveRequests}
          onRequestConfirm={setConfirmDialog}
        />
      )}

      {resolvedRoute === 'change_log' && canAccessChangeLog && (
        <ChangeLogView
          currentUser={activeUser}
          dbConfig={dbConfig}
          canRevertOverride={canRevertAudit}
          onRequestConfirm={setConfirmDialog}
          onDataReverted={() => void loadDirectoryData(dbConfig)}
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
          googleAccountEmail={null}
          isConnectingGoogle={isConnecting}
          canAdminUsers={canAdminUsers}
          canAdminRoles={canAdminRoles}
          canViewSpecialRules={canViewSpecialRules}
          canManageSpecialRules={canManageSpecialRules}
          onConnectGoogleReadOnly={handleConnectGoogleReadOnly}
          onRefresh={() => loadDirectoryData(dbConfig)}
          onNavigate={setActiveRoute}
          onRequestConfirm={setConfirmDialog}
          onCreateUser={handleCreateUser}
          onUpdateUser={handleUpdateUser}
          onDeleteUser={handleDeleteUser}
          onSaveDefaults={handleSaveDefaults}
          onInitializeSheets={handleInitializeSheets}
        />
      )}

      </Suspense>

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
            savePersistedPortalSession(saved);
            setActiveUser(saved);
          }}
          onCancel={() => setActiveRoute('welcome')}
        />
      )}

      <PendingRfpLockoutModal
        record={lockoutModalState ? pendingRfpLock : null}
        reason={lockoutModalState?.reason}
        blockedTargetLabel={lockoutModalState?.blockedTargetLabel}
        onResumeAndEnterRfp={() => {
          setLockoutModalState(null);
          setActiveRoute('rfp_disbursement');
          setAutoResumeRfpLockToken((t) => t + 1);
        }}
        onConfirmDiscardAndUnlock={() => {
          clearPendingRfpLock(activeUser.username);
          setPendingRfpLock(null);
          setLockoutModalState(null);
        }}
      />

      <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
}
