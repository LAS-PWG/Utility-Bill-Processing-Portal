import { ReactNode, Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRightLeft,
  BarChart3,
  BookOpen,
  Building2,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FilePlus2,
  FileSpreadsheet,
  FolderKanban,
  History,
  Landmark,
  LayoutDashboard,
  LogOut,
  Maximize2,
  Menu,
  Minimize2,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Table2,
  Wallet,
  X,
} from 'lucide-react';
import { ACCESS_LEVEL_BY_KEY } from '../config/modules';
import { OnlineDeskTab } from '../services/onlineDeskService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import { PortalLogo } from '../components/PortalLogo';
import { ExpOperationsOverview } from './ExpOperationsOverview';
import { ExpGlobalSearchBar } from './ExpGlobalSearchBar';
import { NotificationBellDropdown } from '../components/NotificationBellDropdown';
import { ExpPermissions, ExpReportTab, ExpRoute, ExpRouteIntent } from './types';
import './experimental.css';

// Reuse existing production workbenches (zero duplicated business logic or backend mutations)
const SoaProcessingWorkbench = lazy(() =>
  import('../components/SoaProcessingWorkbench').then((m) => ({
    default: m.SoaProcessingWorkbench,
  }))
);
const SoaDirectoryView = lazy(() =>
  import('../components/SoaDirectoryView').then((m) => ({
    default: m.SoaDirectoryView,
  }))
);
const OnlinePaymentWorkbench = lazy(() =>
  import('../components/OnlinePaymentWorkbench').then((m) => ({
    default: m.OnlinePaymentWorkbench,
  }))
);
const OnlinePaymentDeskApp = lazy(() =>
  import('../online-desk/OnlinePaymentDeskApp').then((m) => ({
    default: m.OnlinePaymentDeskApp,
  }))
);
const GcashLedgerView = lazy(() =>
  import('../components/GcashLedgerView').then((m) => ({
    default: m.GcashLedgerView,
  }))
);
const RfpDisbursementWorkbench = lazy(() =>
  import('../components/RfpDisbursementWorkbench').then((m) => ({
    default: m.RfpDisbursementWorkbench,
  }))
);
const ReportsView = lazy(() =>
  import('../components/ReportsView').then((m) => ({
    default: m.ReportsView,
  }))
);

interface ExperimentalPortalShellProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  permissions: ExpPermissions;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  queueBadges?: {
    billIntake?: number;
    onlinePay?: number;
    rfpCv?: number;
    approvals?: number;
  };
  autoResumeRfpLockToken: number;
  externalNavRequest?: {
    intent: ExpRouteIntent;
    accountNo?: string;
    token: number;
  } | null;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onSnapshotLoaded?: (snapshot: BillingWorkspaceSnapshot) => void;
  approvalsSlot?: ReactNode;
  accountsSlot?: ReactNode;
  cutoverSlot?: ReactNode;
  activityLogSlot?: ReactNode;
  adminSlot?: ReactNode;
  onExitExperimental: () => void;
  onSignOut: () => void;
}

const EXP_SIDEBAR_STORAGE_KEY = 'ubpp_exp_sidebar_collapsed_v1';
const EXP_ROUTE_STORAGE_KEY = 'ubpp_exp_route_v1';
const EXP_FULL_WIDTH_STORAGE_KEY = 'ubpp_exp_full_width_v1';

function getUserInitials(user: PortalUser): string {
  const src = (user.fullName || user.username || '?').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

function ExpModuleFallback() {
  return (
    <div
      className="exp-card flex items-center justify-center px-6 py-20 text-sm text-slate-500 dark:text-slate-400"
      role="status"
    >
      <span className="mr-3 inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600 dark:border-slate-600 dark:border-t-blue-400" />
      Loading workbench…
    </div>
  );
}

export function ExperimentalPortalShell({
  currentUser,
  dbConfig,
  permissions,
  theme,
  onToggleTheme,
  queueBadges,
  autoResumeRfpLockToken,
  externalNavRequest,
  onRequestConfirm,
  onSnapshotLoaded,
  approvalsSlot,
  accountsSlot,
  cutoverSlot,
  activityLogSlot,
  adminSlot,
  onExitExperimental,
  onSignOut,
}: ExperimentalPortalShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(EXP_SIDEBAR_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [fullWidthLayout, setFullWidthLayout] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(EXP_FULL_WIDTH_STORAGE_KEY);
      return saved !== '0';
    } catch {
      return true;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [reportsSubmenuOpen, setReportsSubmenuOpen] = useState(false);
  const [reportDrawerOpen, setReportDrawerOpen] = useState(false);
  const [reportFocusAccountNo, setReportFocusAccountNo] = useState<string | undefined>(undefined);

  const [activeRoute, setActiveRoute] = useState<ExpRoute>(() => {
    try {
      const saved = window.localStorage.getItem(EXP_ROUTE_STORAGE_KEY) as ExpRoute | null;
      if (
        saved &&
        [
          'overview',
          'bill_intake',
          'create_rfp',
          'soa_directory',
          'online_pay',
          'online_desk',
          'gcash_ledger',
          'cv_releases',
          'reports',
          'approvals',
          'accounts',
          'legacy_cutover',
          'change_log',
          'admin',
        ].includes(saved)
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'overview';
  });

  const [routeIntent, setRouteIntent] = useState<ExpRouteIntent | null>(null);
  const [activeDeskTab, setActiveDeskTab] = useState<OnlineDeskTab>('to_pay');
  const [activeReportTab, setActiveReportTab] = useState<ExpReportTab>(() => {
    if (permissions.canViewAccountLedgerReport) return 'account_ledger';
    if (permissions.canViewCvReport) return 'cv_report';
    if (permissions.canViewHartReport) return 'hart_report';
    if (permissions.canViewOnlineReport) return 'online_report';
    return 'historical_archive';
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(EXP_SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      window.localStorage.setItem(EXP_ROUTE_STORAGE_KEY, activeRoute);
    } catch {
      // ignore
    }
  }, [activeRoute]);

  useEffect(() => {
    try {
      window.localStorage.setItem(EXP_FULL_WIDTH_STORAGE_KEY, fullWidthLayout ? '1' : '0');
    } catch {
      // ignore
    }
  }, [fullWidthLayout]);

  useEffect(() => {
    if (!externalNavRequest) return;
    if (externalNavRequest.accountNo !== undefined) {
      setReportFocusAccountNo(externalNavRequest.accountNo);
    }
    setActiveRoute(externalNavRequest.intent.route);
    setRouteIntent(externalNavRequest.intent);
    if (externalNavRequest.intent.reportTab) {
      setActiveReportTab(externalNavRequest.intent.reportTab);
    }
  }, [externalNavRequest]);

  const navItems = useMemo(
    () =>
      [
        {
          route: 'overview' as ExpRoute,
          label: 'Operations Overview',
          icon: LayoutDashboard,
          visible: true,
          badge: undefined,
          group: 'core',
        },
        {
          route: 'bill_intake' as ExpRoute,
          label: 'Bill Intake',
          icon: FilePlus2,
          visible: permissions.canAccessSoa,
          badge: queueBadges?.billIntake,
          group: 'intake',
        },
        {
          route: 'create_rfp' as ExpRoute,
          label: 'Create RFP',
          icon: FileSpreadsheet,
          visible: permissions.canAccessCreateRfp,
          badge: undefined,
          group: 'intake',
        },
        {
          route: 'online_pay' as ExpRoute,
          label: 'Online Pay',
          icon: CreditCard,
          visible: permissions.canAccessOnlinePayment,
          badge: queueBadges?.onlinePay,
          group: 'online',
        },
        {
          route: 'online_desk' as ExpRoute,
          label: 'Online Payment Desk',
          icon: Wallet,
          visible: permissions.canAccessOnlineDesk,
          badge: undefined,
          group: 'online',
        },
        {
          route: 'gcash_ledger' as ExpRoute,
          label: 'GCash Ledger',
          icon: Wallet,
          visible: permissions.canAccessGcash,
          badge: undefined,
          group: 'online',
        },
        {
          route: 'soa_directory' as ExpRoute,
          label: 'SOA Directory',
          icon: FolderKanban,
          visible: permissions.canAccessSoaDirectory,
          badge: undefined,
          group: 'directory',
        },
        {
          route: 'cv_releases' as ExpRoute,
          label: 'RFP Directory',
          icon: Landmark,
          visible: permissions.canAccessCvReleases,
          badge: queueBadges?.rfpCv,
          group: 'directory',
        },
        {
          route: 'reports' as ExpRoute,
          label: 'Reports',
          icon: BarChart3,
          visible: permissions.canAccessReports,
          badge: undefined,
          group: 'reports',
        },
      ].filter((item) => item.visible),
    [permissions, queueBadges]
  );

  const adminNavItems = useMemo(
    () =>
      [
        {
          route: 'approvals' as ExpRoute,
          label: 'Approvals',
          icon: CheckSquare,
          visible: permissions.canAccessApprovals,
          badge: queueBadges?.approvals,
        },
        {
          route: 'accounts' as ExpRoute,
          label: 'Accounts & Billers',
          icon: Building2,
          visible: permissions.canAccessAccounts,
          badge: undefined,
        },
        {
          route: 'legacy_cutover' as ExpRoute,
          label: '2026 Cutover',
          icon: ArrowRightLeft,
          visible: permissions.canAccessLegacyCutover,
          badge: undefined,
        },
        {
          route: 'change_log' as ExpRoute,
          label: 'Activity Log',
          icon: History,
          visible: permissions.canAccessChangeLog,
          badge: undefined,
        },
        {
          route: 'admin' as ExpRoute,
          label: 'Admin Console',
          icon: ShieldCheck,
          visible: permissions.canAccessAdmin,
          badge: undefined,
        },
      ].filter((item) => item.visible),
    [permissions, queueBadges?.approvals]
  );

  const resolvedRoute: ExpRoute =
    navItems.some((n) => n.route === activeRoute) ||
    adminNavItems.some((n) => n.route === activeRoute)
      ? activeRoute
      : 'overview';

  const reportOptions = useMemo(
    () =>
      [
        {
          key: 'account_ledger' as ExpReportTab,
          label: 'Account Ledger',
          description: '12-month corporate account ledger with print & CSV export',
          icon: BookOpen,
          allowed: permissions.canViewAccountLedgerReport,
        },
        {
          key: 'cv_report' as ExpReportTab,
          label: 'CV Report (Streetlights)',
          description: 'Multi-month streetlight matrix with pinned account columns',
          icon: Table2,
          allowed: permissions.canViewCvReport,
        },
        {
          key: 'hart_report' as ExpReportTab,
          label: 'HART Report',
          description: 'All-accounts HART matrix with 13 master & 9 monthly columns',
          icon: FileSpreadsheet,
          allowed: permissions.canViewHartReport,
        },
        {
          key: 'online_report' as ExpReportTab,
          label: 'Online Payment Report',
          description: '3-stage reconciliation: Original SOA, Actual Paid & In RFP',
          icon: CreditCard,
          allowed: permissions.canViewOnlineReport,
        },
        {
          key: 'historical_archive' as ExpReportTab,
          label: 'Historical Archive',
          description: 'On-demand lookup across multi-year archived records',
          icon: Archive,
          allowed: permissions.canViewHistoricalArchive,
        },
      ].filter((r) => r.allowed),
    [
      permissions.canViewAccountLedgerReport,
      permissions.canViewCvReport,
      permissions.canViewHartReport,
      permissions.canViewOnlineReport,
      permissions.canViewHistoricalArchive,
    ]
  );

  const handleNavigate = (intent: ExpRouteIntent) => {
    setRouteIntent(intent);
    if (intent.deskTab) setActiveDeskTab(intent.deskTab);
    if (intent.reportTab) setActiveReportTab(intent.reportTab);
    setActiveRoute(intent.route);
    setMobileMenuOpen(false);
  };

  const roleLabel = ACCESS_LEVEL_BY_KEY[currentUser.accessLevel]?.label || currentUser.accessLevel;

  const renderSidebarBody = (isMobile = false) => {
    const collapsed = !isMobile && sidebarCollapsed && !sidebarHovered;
    return (
      <div className="flex h-full flex-col">
        {/* Authentic Portal Logo & Branding (icon stays anchored at fixed left offset; exact h-14 match with exp-topbar) */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 dark:border-slate-700">
          <button
            type="button"
            onClick={() => handleNavigate({ route: 'overview' })}
            className="flex min-w-0 items-center gap-2.5 text-left"
            title="Utility Bills Processing Portal"
          >
            <PortalLogo className="h-9 w-9 shrink-0" />
            <div
              className={`min-w-0 overflow-hidden whitespace-nowrap transition-opacity duration-150 ${
                collapsed ? 'w-0 opacity-0' : 'opacity-100'
              }`}
            >
              <div className="truncate text-xs font-bold leading-tight text-slate-900 dark:text-slate-100">
                Utility Bills
              </div>
              <div className="truncate text-[11px] font-medium leading-tight text-slate-500 dark:text-slate-400">
                Processing Portal
              </div>
            </div>
          </button>

          {!isMobile && !collapsed && (
            <button
              type="button"
              onClick={() => {
                if (sidebarCollapsed) {
                  setSidebarCollapsed(false);
                  setSidebarHovered(false);
                } else {
                  setSidebarCollapsed(true);
                  setSidebarHovered(false);
                }
              }}
              title={sidebarCollapsed ? 'Pin sidebar open' : 'Collapse sidebar (hover to expand)'}
              aria-label={sidebarCollapsed ? 'Pin sidebar open' : 'Collapse sidebar'}
              className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              {sidebarCollapsed ? (
                <ChevronRight className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
            </button>
          )}
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Experimental Badge (fixed height so nav items never shift vertically) */}
        <div className="px-3.5 pt-3">
          <div
            className={`flex h-7 items-center overflow-hidden whitespace-nowrap rounded-lg border border-blue-200/80 bg-blue-50/70 px-2.5 text-[11px] font-semibold text-blue-800 transition-opacity duration-150 dark:border-blue-800/60 dark:bg-blue-950/40 dark:text-blue-300 ${
              collapsed ? 'justify-center px-0' : 'justify-between'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span className={collapsed ? 'w-0 overflow-hidden opacity-0' : 'opacity-100 transition-opacity duration-150'}>
                Experimental UI v2
              </span>
            </span>
            {!collapsed && <span className="font-mono text-[10px] opacity-80">8 Views</span>}
          </div>
        </div>

        {/* Primary Operational Navigation with Group Separators */}
        <nav aria-label="Operational navigation" className="flex-1 space-y-1 overflow-visible px-2.5 py-3">
          {navItems.map((item, idx) => {
            const Icon = item.icon;
            const active = resolvedRoute === item.route;
            const prevGroup = idx > 0 ? navItems[idx - 1].group : item.group;
            const showSeparator =
              idx > 0 &&
              prevGroup !== item.group &&
              !(prevGroup === 'core' && item.group === 'intake');
            const isReportsItem = item.route === 'reports';
            return (
              <div key={item.route}>
                {showSeparator && (
                  <div
                    role="separator"
                    className="my-2 border-t border-slate-200 dark:border-slate-800"
                  />
                )}
                {isReportsItem ? (
                  <div
                    className="relative"
                    onMouseEnter={() => {
                      if (!isMobile) setReportsSubmenuOpen(true);
                    }}
                    onMouseLeave={() => {
                      if (!isMobile) setReportsSubmenuOpen(false);
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (isMobile) {
                          setMobileMenuOpen(false);
                          handleNavigate({ route: 'reports', reportTab: activeReportTab });
                          setReportDrawerOpen(true);
                        } else {
                          setReportsSubmenuOpen((prev) => !prev);
                          if (resolvedRoute !== 'reports') {
                            handleNavigate({ route: 'reports', reportTab: activeReportTab });
                          }
                        }
                      }}
                      title={collapsed ? item.label : undefined}
                      aria-current={active ? 'page' : undefined}
                      aria-haspopup="menu"
                      aria-expanded={!isMobile && reportsSubmenuOpen}
                      className={`exp-nav-item flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium ${
                        active ? 'exp-nav-item-active' : ''
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span
                          className={`truncate whitespace-nowrap transition-opacity duration-150 ${
                            collapsed ? 'w-0 overflow-hidden opacity-0' : 'opacity-100'
                          }`}
                        >
                          {item.label}
                        </span>
                      </span>
                      {!collapsed && (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      )}
                    </button>

                    {/* Floating Right Slide-Out Flyout (zero vertical UI shift) */}
                    {!isMobile && reportsSubmenuOpen && (
                      <div
                        role="menu"
                        aria-label="Select report"
                        className="absolute left-full top-0 z-50 pl-1.5"
                      >
                        <div className="w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                            Select Report
                          </div>
                          <div className="space-y-0.5">
                            {reportOptions.map((opt) => {
                              const OptIcon = opt.icon;
                              const isOptActive = active && activeReportTab === opt.key;
                              return (
                                <button
                                  key={opt.key}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setReportsSubmenuOpen(false);
                                    setSidebarHovered(false);
                                    handleNavigate({ route: 'reports', reportTab: opt.key });
                                  }}
                                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                                    isOptActive
                                      ? 'bg-blue-50 text-blue-700 font-semibold dark:bg-blue-950/60 dark:text-blue-300'
                                      : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <OptIcon className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">{opt.label}</span>
                                  </span>
                                  {isOptActive && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-blue-700 dark:text-blue-400" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleNavigate({ route: item.route })}
                    title={collapsed ? item.label : undefined}
                    aria-current={active ? 'page' : undefined}
                    className={`exp-nav-item flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium ${
                      active ? 'exp-nav-item-active' : ''
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span
                        className={`truncate whitespace-nowrap transition-opacity duration-150 ${
                          collapsed ? 'w-0 overflow-hidden opacity-0' : 'opacity-100'
                        }`}
                      >
                        {item.label}
                      </span>
                    </span>
                    {!collapsed && typeof item.badge === 'number' && item.badge > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                          active
                            ? 'bg-blue-700 text-white dark:bg-blue-500'
                            : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                )}
              </div>
            );
          })}
          {adminNavItems.length > 0 && (
            <div className="mt-3 border-t border-slate-200 pt-3 dark:border-slate-800">
              <div
                className={`mb-1 h-4 overflow-hidden whitespace-nowrap px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400 transition-opacity duration-150 dark:text-slate-500 ${
                  collapsed ? 'opacity-0' : 'opacity-100'
                }`}
              >
                Administration
              </div>
              <div className="space-y-0.5">
                {adminNavItems.map((item) => {
                  const Icon = item.icon;
                  const active = resolvedRoute === item.route;
                  return (
                    <button
                      key={item.route}
                      type="button"
                      onClick={() => handleNavigate({ route: item.route })}
                      title={collapsed ? item.label : undefined}
                      aria-current={active ? 'page' : undefined}
                      className={`exp-nav-item flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium ${
                        active ? 'exp-nav-item-active' : ''
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span
                          className={`truncate whitespace-nowrap transition-opacity duration-150 ${
                            collapsed ? 'w-0 overflow-hidden opacity-0' : 'opacity-100'
                          }`}
                        >
                          {item.label}
                        </span>
                      </span>
                      {!collapsed && typeof item.badge === 'number' && item.badge > 0 && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                            active
                              ? 'bg-blue-700 text-white dark:bg-blue-500'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </nav>

        {/* Sidebar Footer: Theme Switcher + Return to Original View (fixed left icon anchor) */}
        <div className="space-y-1.5 border-t border-slate-200 p-2.5 dark:border-slate-800">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            className="exp-nav-item flex w-full items-center gap-2.5 px-3 py-2 text-xs font-medium"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 shrink-0 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4 shrink-0 text-slate-600" />
            )}
            <span
              className={`truncate whitespace-nowrap transition-opacity duration-150 ${
                collapsed ? 'w-0 overflow-hidden opacity-0' : 'opacity-100'
              }`}
            >
              {theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
            </span>
          </button>

          <button
            type="button"
            onClick={onExitExperimental}
            title="Return to Original View"
            className="exp-return-btn flex w-full items-center gap-2.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span
              className={`truncate whitespace-nowrap transition-opacity duration-150 ${
                collapsed ? 'w-0 overflow-hidden opacity-0' : 'opacity-100'
              }`}
            >
              Return to Original View
            </span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className={`exp-v2-root flex min-h-screen w-full ${fullWidthLayout ? 'exp-full-width' : ''}`}
    >
      {/* Desktop Collapsible Sidebar (expands as overlay on hover when collapsed) */}
      <div
        className={`relative z-40 hidden shrink-0 transition-[width] duration-150 md:block ${
          sidebarCollapsed ? 'md:w-[72px]' : 'md:w-[248px]'
        }`}
        onMouseEnter={() => {
          if (sidebarCollapsed) setSidebarHovered(true);
        }}
        onMouseLeave={() => {
          if (sidebarCollapsed) setSidebarHovered(false);
        }}
      >
        <aside
          className={`exp-sidebar sticky top-0 z-40 flex h-screen flex-col transition-[width,box-shadow] duration-150 ${
            sidebarCollapsed && sidebarHovered
              ? 'fixed left-0 top-0 z-50 w-[248px] shadow-2xl'
              : sidebarCollapsed
              ? 'w-[72px]'
              : 'w-[248px]'
          }`}
        >
          {renderSidebarBody(false)}
        </aside>
      </div>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="exp-sidebar relative z-10 flex h-full w-64 max-w-[82vw] flex-col shadow-2xl">
            {renderSidebarBody(true)}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Utility Bar */}
        <header className="exp-topbar sticky top-0 z-30 flex h-14 items-center justify-between gap-3 px-4 sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 md:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2 md:hidden">
              <PortalLogo className="h-7 w-7 shrink-0" />
              <span className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">
                Utility Bills Portal
              </span>
            </div>

            {/* File-Explorer Site-Wide Smart Record Search (RBAC-Filtered, Ctrl+K) */}
            <ExpGlobalSearchBar
              dbConfig={dbConfig}
              permissions={permissions}
              onNavigate={handleNavigate}
              onOpenAccountLedger={(accountNo) => {
                setReportFocusAccountNo(accountNo);
                handleNavigate({ route: 'reports', reportTab: 'account_ledger' });
              }}
            />
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Temporary scaling fallback toggle: Full Width (100% fluid) vs Standard Centered (1600px) */}
            <button
              type="button"
              onClick={() => setFullWidthLayout((prev) => !prev)}
              title={
                fullWidthLayout
                  ? 'Full Width active — click to revert to Standard Centered (1600px) fallback'
                  : 'Standard Centered (1600px) fallback — click to maximize to Full Width'
              }
              className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 lg:inline-flex"
            >
              {fullWidthLayout ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
              {fullWidthLayout ? 'Full' : 'Boxed'}
            </button>

            <button
              type="button"
              onClick={onExitExperimental}
              className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 sm:inline-flex"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Original View
            </button>

            {dbConfig.appsScriptUrl &&
              (permissions.canApproveRequests ||
                permissions.canAccessApprovals ||
                permissions.canAccessOnlineDesk ||
                permissions.canAccessGcash) && (
              <NotificationBellDropdown
                appsScriptUrl={dbConfig.appsScriptUrl}
                identity={{
                  mode: 'portal',
                  username: currentUser.username,
                  canApprove: permissions.canApproveRequests,
                  canToPay:
                    permissions.canAccessOnlineDesk &&
                    (permissions.canViewDeskToPay || permissions.canViewDeskForRfp),
                  canLiquidation:
                    permissions.canAccessOnlineDesk && permissions.canViewDeskLiquidation,
                  canGcash: permissions.canAccessGcash,
                }}
                onOpenDeepLink={(deepLink) => {
                  const dl = (deepLink || '').trim().toLowerCase();
                  if (dl.startsWith('gcash') && permissions.canAccessGcash) {
                    handleNavigate({ route: 'gcash_ledger' });
                  } else if (dl.startsWith('approvals') && permissions.canAccessApprovals) {
                    handleNavigate({ route: 'approvals' });
                  } else if (dl.includes('for_rfp') && permissions.canAccessOnlineDesk) {
                    handleNavigate({ route: 'online_desk', deskTab: 'for_rfp' });
                  } else if (dl.includes('liquidation_gl') && permissions.canAccessOnlineDesk) {
                    handleNavigate({ route: 'online_desk', deskTab: 'liquidation_gl' });
                  } else if (dl.includes('to_pay') && permissions.canAccessOnlineDesk) {
                    handleNavigate({ route: 'online_desk', deskTab: 'to_pay' });
                  }
                }}
              />
            )}

            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <div className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 dark:border-slate-700 dark:bg-slate-800/80 sm:flex">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-700 text-[10px] font-bold text-white dark:bg-blue-600">
                {getUserInitials(currentUser)}
              </span>
              <div className="leading-tight">
                <div className="max-w-[130px] truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {currentUser.fullName || currentUser.username}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">{roleLabel}</div>
              </div>
            </div>

            <button
              type="button"
              onClick={onSignOut}
              title="Sign out"
              aria-label="Sign out"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-red-900/60 dark:hover:bg-red-950/40 dark:hover:text-red-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main
          className={
            fullWidthLayout
              ? 'w-full max-w-none flex-1 p-2.5 sm:p-3'
              : 'mx-auto w-full max-w-[1600px] flex-1 p-4 sm:p-5'
          }
        >
          <Suspense fallback={<ExpModuleFallback />}>
            {/* 1. Operations Overview */}
            {resolvedRoute === 'overview' && (
              <ExpOperationsOverview
                user={currentUser}
                dbConfig={dbConfig}
                permissions={permissions}
                onNavigate={handleNavigate}
                onSnapshotLoaded={onSnapshotLoaded}
              />
            )}

            {/* 2. Bill Intake */}
            {resolvedRoute === 'bill_intake' && permissions.canAccessSoa && (
              <div className="exp-workbench-host min-w-0">
                <SoaProcessingWorkbench
                  currentUser={currentUser}
                  dbConfig={dbConfig}
                  canEdit={permissions.canEditSoa}
                  canForceUnlock={permissions.canForceUnlock}
                  canOverrideTotal={permissions.canOverrideSoaTotal}
                  onRequestConfirm={onRequestConfirm}
                  experimentalMode
                />
              </div>
            )}

            {/* 3. SOA Directory */}
            {resolvedRoute === 'soa_directory' && permissions.canAccessSoaDirectory && (
              <div className="exp-workbench-host min-w-0">
                <SoaDirectoryView
                  currentUser={currentUser}
                  dbConfig={dbConfig}
                  canEdit={permissions.canEditSoaDirectory}
                  canBypassApproval={permissions.canBypassApproval}
                  canOverrideTotal={permissions.canOverrideSoaTotal}
                  canContest={permissions.canContestSoa}
                  canDefer={permissions.canQueueOnlinePay}
                  canDeferOverride={permissions.canDeferOverride}
                  initialSearch={
                    routeIntent?.route === 'soa_directory' ? routeIntent.search : undefined
                  }
                  onRequestConfirm={onRequestConfirm}
                  experimentalMode
                />
              </div>
            )}

            {/* 4. Online Pay */}
            {resolvedRoute === 'online_pay' && permissions.canAccessOnlinePayment && (
              <div className="exp-workbench-host min-w-0">
                <OnlinePaymentWorkbench
                  currentUser={currentUser}
                  dbConfig={dbConfig}
                  canQueue={permissions.canQueueOnlinePay}
                  canSyncPrf={permissions.canSyncOnlinePrf}
                  canContest={permissions.canContestSoa}
                  canDeferOverride={permissions.canDeferOverride}
                  initialSearch={
                    routeIntent?.route === 'online_pay' ? routeIntent.search : undefined
                  }
                  onRequestConfirm={onRequestConfirm}
                  experimentalMode
                />
              </div>
            )}

            {/* 5. Online Payment Desk */}
            {resolvedRoute === 'online_desk' && permissions.canAccessOnlineDesk && (
              <div className="exp-workbench-host min-w-0">
                <OnlinePaymentDeskApp
                  portalMode={{
                    currentUserName: currentUser.fullName || currentUser.username,
                    actorUsername: currentUser.username,
                    appsScriptUrl: dbConfig.appsScriptUrl,
                    roleScope: permissions.deskRoleScope,
                    activeTabOverride: activeDeskTab,
                    onTabChange: setActiveDeskTab,
                    readOnly: permissions.deskReadOnly,
                    experimentalMode: true,
                    permissions: {
                      canViewToPay: permissions.canViewDeskToPay,
                      canTagToPay: permissions.canTagDeskToPay,
                      canViewForRfp: permissions.canViewDeskForRfp,
                      canViewLiquidation: permissions.canViewDeskLiquidation,
                      canTagLiquidation: permissions.canTagDeskLiquidation,
                      canViewBorrowed: permissions.canViewDeskBorrowed,
                      canTagBorrowed: permissions.canTagDeskBorrowed,
                    },
                  }}
                />
              </div>
            )}

            {/* 5b. GCash Running Balance Ledger */}
            {resolvedRoute === 'gcash_ledger' && permissions.canAccessGcash && (
              <div className="exp-workbench-host min-w-0">
                <GcashLedgerView
                  appsScriptUrl={dbConfig.appsScriptUrl}
                  mode="portal"
                  actorUsername={currentUser.username}
                  canManage={permissions.canManageGcash}
                  experimentalMode
                />
              </div>
            )}

            {/* 6. Create RFP */}
            {resolvedRoute === 'create_rfp' && permissions.canAccessCreateRfp && (
              <div className="exp-workbench-host min-w-0">
                <RfpDisbursementWorkbench
                  key="exp-create-rfp"
                  currentUser={currentUser}
                  dbConfig={dbConfig}
                  onRequestConfirm={onRequestConfirm}
                  initialTab="create"
                  initialSearch={
                    routeIntent?.route === 'create_rfp' ? routeIntent.search : undefined
                  }
                  autoResumeLockToken={autoResumeRfpLockToken}
                  canViewCreate={permissions.canAccessCreateRfp}
                  canCreateRfp={permissions.canCreateRfp}
                  canEditRfpData={permissions.canEditRfpData}
                  canAddRfpSoa={permissions.canAddRfpSoa}
                  canRemoveRfpSoa={permissions.canRemoveRfpSoa}
                  canViewCv={permissions.canAccessCvReleases}
                  canRecordCv={permissions.canRecordCv}
                  canCancelRfp={permissions.canCancelRfp}
                  canForceAdvOrZero={permissions.canForceAdvOrZero}
                  canBypassApproval={permissions.canBypassApproval}
                  canForceUnlock={permissions.canForceUnlock}
                  canOverrideSoaTotal={permissions.canOverrideSoaTotal}
                  canAccessOr={permissions.canAccessRfpOr}
                  canEncodeOr={!permissions.isViewer && permissions.canAccessRfpOr}
                  canViewReplenishment={permissions.canViewReplenishment}
                  canTagReplenishment={permissions.canTagReplenishment}
                  canViewCancelled={permissions.canViewCancelledRfps}
                  canContest={permissions.canContestSoa}
                  canDefer={permissions.canQueueOnlinePay}
                  canDeferOverride={permissions.canDeferOverride}
                  experimentalMode="create_rfp"
                />
              </div>
            )}

            {/* 7. RFP Directory (formerly CV & Releases) */}
            {resolvedRoute === 'cv_releases' && permissions.canAccessCvReleases && (
              <div className="exp-workbench-host min-w-0">
                <RfpDisbursementWorkbench
                  key={`exp-rfp-directory-${routeIntent?.rfpTab || 'releasing'}`}
                  currentUser={currentUser}
                  dbConfig={dbConfig}
                  onRequestConfirm={onRequestConfirm}
                  initialTab={
                    routeIntent?.route === 'cv_releases' &&
                    routeIntent.rfpTab &&
                    routeIntent.rfpTab !== 'create'
                      ? routeIntent.rfpTab
                      : 'releasing'
                  }
                  initialSearch={
                    routeIntent?.route === 'cv_releases' ? routeIntent.search : undefined
                  }
                  autoResumeLockToken={autoResumeRfpLockToken}
                  canViewCreate={false}
                  canCreateRfp={false}
                  canEditRfpData={permissions.canEditRfpData}
                  canAddRfpSoa={permissions.canAddRfpSoa}
                  canRemoveRfpSoa={permissions.canRemoveRfpSoa}
                  canViewCv={permissions.canAccessCvReleases}
                  canRecordCv={permissions.canRecordCv}
                  canCancelRfp={permissions.canCancelRfp}
                  canForceAdvOrZero={permissions.canForceAdvOrZero}
                  canBypassApproval={permissions.canBypassApproval}
                  canForceUnlock={permissions.canForceUnlock}
                  canOverrideSoaTotal={permissions.canOverrideSoaTotal}
                  canAccessOr={permissions.canAccessRfpOr}
                  canEncodeOr={!permissions.isViewer && permissions.canAccessRfpOr}
                  canViewReplenishment={permissions.canViewReplenishment}
                  canTagReplenishment={permissions.canTagReplenishment}
                  canViewCancelled={permissions.canViewCancelledRfps}
                  canContest={permissions.canContestSoa}
                  canDefer={permissions.canQueueOnlinePay}
                  canDeferOverride={permissions.canDeferOverride}
                  experimentalMode="rfp_directory"
                />
              </div>
            )}

            {/* 8. Reports (with slide-out report selector) */}
            {resolvedRoute === 'reports' && permissions.canAccessReports && (() => {
              const activeReportMeta =
                reportOptions.find((r) => r.key === activeReportTab) || reportOptions[0];

              return (
                <div className="space-y-4">
                  <div className="exp-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-200/80 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-400">
                        <BarChart3 className="h-4 w-4" />
                      </div>
                      <h1 className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                        Reports
                      </h1>
                      {activeReportMeta && (
                        <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-300">
                          {activeReportMeta.label}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setReportDrawerOpen(true)}
                      className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Select Report
                    </button>
                  </div>

                  <div className="exp-workbench-host min-w-0">
                    <ReportsView
                      currentUser={currentUser}
                      dbConfig={dbConfig}
                      initialAccountNo={reportFocusAccountNo}
                      initialReport={activeReportTab}
                      onReportChange={setActiveReportTab}
                      canViewAccountLedger={permissions.canViewAccountLedgerReport}
                      canViewCvReport={permissions.canViewCvReport}
                      canViewHartReport={permissions.canViewHartReport}
                      canViewOnlineReport={permissions.canViewOnlineReport}
                      canViewHistoricalArchive={permissions.canViewHistoricalArchive}
                      experimentalMode
                    />
                  </div>

                  {/* Slide-out Report Selector Drawer */}
                  {reportDrawerOpen && (
                    <div
                      className="fixed inset-0 z-50 flex justify-end"
                      role="dialog"
                      aria-modal="true"
                      aria-label="Select report"
                    >
                      <div
                        className="fixed inset-0 bg-slate-950/55"
                        onClick={() => setReportDrawerOpen(false)}
                      />
                      <aside className="relative z-10 flex h-full w-80 max-w-[88vw] flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
                        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5 dark:border-slate-800">
                          <div className="flex items-center gap-2">
                            <BarChart3 className="h-4 w-4 text-blue-700 dark:text-blue-400" />
                            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                              Select Report
                            </h2>
                          </div>
                          <button
                            type="button"
                            onClick={() => setReportDrawerOpen(false)}
                            aria-label="Close report selector"
                            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="flex-1 space-y-2 overflow-y-auto p-3">
                          {reportOptions.map((opt) => {
                            const Icon = opt.icon;
                            const isSelected = activeReportTab === opt.key;
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                onClick={() => {
                                  setActiveReportTab(opt.key);
                                  setReportDrawerOpen(false);
                                }}
                                className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
                                  isSelected
                                    ? 'border-blue-300 bg-blue-50/70 dark:border-blue-700/70 dark:bg-blue-950/40'
                                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                <div
                                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                                    isSelected
                                      ? 'bg-blue-700 text-white dark:bg-blue-600'
                                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                  }`}
                                >
                                  <Icon className="h-4 w-4" />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                      {opt.label}
                                    </span>
                                    {isSelected && (
                                      <Check className="h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" />
                                    )}
                                  </div>
                                  <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                                    {opt.description}
                                  </p>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </aside>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Administration & Tools Views */}
            {resolvedRoute === 'approvals' && permissions.canAccessApprovals && approvalsSlot && (
              <div className="exp-workbench-host min-w-0">{approvalsSlot}</div>
            )}

            {resolvedRoute === 'accounts' && permissions.canAccessAccounts && accountsSlot && (
              <div className="exp-workbench-host min-w-0">{accountsSlot}</div>
            )}

            {resolvedRoute === 'legacy_cutover' &&
              permissions.canAccessLegacyCutover &&
              cutoverSlot && <div className="exp-workbench-host min-w-0">{cutoverSlot}</div>}

            {resolvedRoute === 'change_log' &&
              permissions.canAccessChangeLog &&
              activityLogSlot && <div className="exp-workbench-host min-w-0">{activityLogSlot}</div>}

            {resolvedRoute === 'admin' && permissions.canAccessAdmin && adminSlot && (
              <div className="exp-workbench-host min-w-0">{adminSlot}</div>
            )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
