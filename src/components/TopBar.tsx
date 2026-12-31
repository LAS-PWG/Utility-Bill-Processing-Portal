import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowRightLeft,
  ChevronDown,
  Clock,
  CreditCard,
  FileSpreadsheet,
  HandCoins,
  History,
  Home,
  KeyRound,
  Landmark,
  LogOut,
  Menu,
  Moon,
  Palette,
  ShieldCheck,
  Sparkles,
  Sun,
  Table2,
  X,
} from 'lucide-react';
import { ACCESS_LEVEL_BY_KEY } from '../config/modules';
import { OnlineDeskTab } from '../services/onlineDeskService';
import { VISUAL_THEMES, VisualThemeId } from '../themes/themeRegistry';
import { PortalRoute } from '../types/navigation';
import { PortalUser } from '../types/portal';
import { PortalLogo } from './PortalLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { NotificationBellDropdown } from './NotificationBellDropdown';

interface TopBarProps {
  appsScriptUrl?: string;
  currentUser: PortalUser;
  activeRoute: PortalRoute;
  canAccessSoa: boolean;
  canAccessSoaDirectory: boolean;
  canAccessOnlinePayment: boolean;
  canAccessOnlineDesk?: boolean;
  canAccessGcash?: boolean;
  canViewDeskToPay?: boolean;
  canViewDeskForRfp?: boolean;
  canViewDeskLiquidation?: boolean;
  canViewDeskBorrowed?: boolean;
  activeDeskTab?: OnlineDeskTab;
  onSelectDeskTab?: (tab: OnlineDeskTab) => void;
  canAccessRfp: boolean;
  canAccessLegacyCutover: boolean;
  canAccessReports: boolean;
  canViewAccountLedger?: boolean;
  canViewCvReport?: boolean;
  canViewHartReport?: boolean;
  canViewOnlineReport?: boolean;
  canViewHistoricalArchive?: boolean;
  activeReportTab?:
    | 'account_ledger'
    | 'cv_report'
    | 'hart_report'
    | 'online_report'
    | 'historical_archive';
  onSelectReport?: (
    tab: 'account_ledger' | 'cv_report' | 'hart_report' | 'online_report' | 'historical_archive'
  ) => void;
  canAccessAccounts: boolean;
  canAccessApprovals?: boolean;
  canApproveRequests?: boolean;
  canAccessChangeLog: boolean;
  canAccessAdmin: boolean;
  queueBadges?: {
    billIntake?: number;
    onlinePay?: number;
    rfpCv?: number;
    approvals?: number;
  };
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  visualTheme: VisualThemeId;
  onToggleVisualTheme: () => void;
  onNavigate: (route: PortalRoute) => void;
  onEnterExperimental?: () => void;
  onSignOut: () => void;
}

function getUserInitials(user: PortalUser): string {
  const source = (user.fullName || user.username || '?').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function getShortName(user: PortalUser): string {
  const full = (user.fullName || '').trim();
  if (!full) return user.username;
  const first = full.split(/\s+/)[0];
  return first || user.username;
}

export function TopBar({
  appsScriptUrl,
  currentUser,
  activeRoute,
  canAccessSoa,
  canAccessSoaDirectory,
  canAccessOnlinePayment,
  canAccessOnlineDesk = false,
  canAccessGcash = false,
  canViewDeskToPay = false,
  canViewDeskForRfp = false,
  canViewDeskLiquidation = false,
  canViewDeskBorrowed = false,
  activeDeskTab = 'to_pay',
  onSelectDeskTab,
  canAccessRfp,
  canAccessLegacyCutover,
  canAccessReports,
  canViewAccountLedger = true,
  canViewCvReport = true,
  canViewHartReport = true,
  canViewOnlineReport = true,
  canViewHistoricalArchive = true,
  activeReportTab = 'account_ledger',
  onSelectReport,
  canAccessAccounts,
  canAccessApprovals = false,
  canApproveRequests = false,
  canAccessChangeLog,
  canAccessAdmin,
  queueBadges,
  theme,
  onToggleTheme,
  visualTheme,
  onToggleVisualTheme,
  onNavigate,
  onEnterExperimental,
  onSignOut,
}: TopBarProps) {
  const [openMenu, setOpenMenu] = useState<'desk' | 'reports' | 'tools' | 'appearance' | 'account' | 'mobile' | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  const allPrimaryItems: Array<{
    route: PortalRoute;
    label: string;
    visible: boolean;
    badge?: number;
  }> = [
    {
      route: 'soa_processing',
      label: 'Bill Intake',
      visible: canAccessSoa,
      badge: queueBadges?.billIntake,
    },
    { route: 'soa_directory', label: 'SOA List', visible: canAccessSoaDirectory },
    {
      route: 'online_payment',
      label: 'Online Pay',
      visible: canAccessOnlinePayment,
      badge: queueBadges?.onlinePay,
    },
    {
      route: 'rfp_disbursement',
      label: 'RFP & CV',
      visible: canAccessRfp,
      badge: queueBadges?.rfpCv,
    },
    {
      route: 'approvals',
      label: 'Approvals',
      visible: canAccessApprovals,
      badge: queueBadges?.approvals,
    },
  ];
  const primaryItems = allPrimaryItems.filter((item) => item.visible);

  const allReportItems: Array<{
    tab: 'account_ledger' | 'cv_report' | 'hart_report' | 'online_report' | 'historical_archive';
    label: string;
    description: string;
    icon: typeof FileSpreadsheet;
    visible: boolean;
  }> = [
    {
      tab: 'account_ledger',
      label: 'Account Ledger',
      description: '12-month historical ledger & printout',
      icon: FileSpreadsheet,
      visible: canViewAccountLedger,
    },
    {
      tab: 'cv_report',
      label: 'CV Report',
      description: 'Streetlight multi-month CV matrix & CSV',
      icon: Table2,
      visible: canViewCvReport,
    },
    {
      tab: 'hart_report',
      label: 'HART Report',
      description: 'All-accounts HART multi-month matrix & CSV',
      icon: Table2,
      visible: canViewHartReport,
    },
    {
      tab: 'online_report',
      label: 'Online Payment Report',
      description: 'Online payments, source funds, fees & replenishment CSV',
      icon: CreditCard,
      visible: canViewOnlineReport,
    },
    {
      tab: 'historical_archive',
      label: 'Historical Archive',
      description: 'Multi-year archive reference & CSV exports',
      icon: Archive,
      visible: canViewHistoricalArchive,
    },
  ];
  const reportItems = allReportItems.filter((item) => item.visible);

  const activeReportItem =
    activeRoute === 'reports'
      ? reportItems.find((item) => item.tab === activeReportTab) || reportItems[0] || null
      : null;

  const allDeskItems: Array<{
    tab: OnlineDeskTab;
    label: string;
    description: string;
    icon: typeof CreditCard;
    visible: boolean;
  }> = [
    {
      tab: 'to_pay',
      label: '1. To Pay Online',
      description: 'Queued bills by due date & payee, mark paid online',
      icon: CreditCard,
      visible: canViewDeskToPay,
    },
    {
      tab: 'for_rfp',
      label: '2. For RFP',
      description: 'Paid online bills awaiting RFP creation & CSV export',
      icon: Clock,
      visible: canViewDeskForRfp,
    },
    {
      tab: 'liquidation_gl',
      label: '3. Fund Liquidation & GL',
      description: 'GL milestones, historical GL entries & tag replenished',
      icon: Landmark,
      visible: canViewDeskLiquidation,
    },
    {
      tab: 'borrowed',
      label: '4. Borrowed',
      description: 'Non-SOA borrowed funds & return tracker',
      icon: HandCoins,
      visible: canViewDeskBorrowed,
    },
  ];
  const deskItems = allDeskItems.filter((item) => item.visible);

  const activeDeskItem =
    activeRoute === 'online_desk'
      ? deskItems.find((item) => item.tab === activeDeskTab) || deskItems[0] || null
      : null;

  const handleSelectDeskItem = (tab: OnlineDeskTab) => {
    setOpenMenu(null);
    if (onSelectDeskTab) {
      onSelectDeskTab(tab);
    } else {
      onNavigate('online_desk');
    }
  };

  const handleSelectReportItem = (
    tab: 'account_ledger' | 'cv_report' | 'hart_report' | 'online_report' | 'historical_archive'
  ) => {
    setOpenMenu(null);
    if (onSelectReport) {
      onSelectReport(tab);
    } else {
      onNavigate('reports');
    }
  };

  const allToolItems: Array<{
    route: PortalRoute;
    label: string;
    description: string;
    icon: typeof ArrowRightLeft;
    visible: boolean;
  }> = [
    {
      route: 'legacy_cutover',
      label: '2026 Cutover',
      description: 'Temporary · Transitory 2026 staging',
      icon: ArrowRightLeft,
      visible: canAccessLegacyCutover,
    },
    {
      route: 'change_log',
      label: 'Activity Log',
      description: '7–14 day audit trail & safe revert',
      icon: History,
      visible: canAccessChangeLog,
    },
    {
      route: 'admin',
      label: 'Admin Console',
      description: 'Users, roles, migration & scripts',
      icon: ShieldCheck,
      visible: canAccessAdmin,
    },
  ];
  const toolItems = allToolItems.filter((item) => item.visible);

  const activeToolItem = toolItems.find((item) => item.route === activeRoute) || null;
  const isAccountRouteActive = activeRoute === 'password' || activeRoute === 'welcome';

  const handleSelectRoute = (route: PortalRoute) => {
    setOpenMenu(null);
    onNavigate(route);
  };

  const roleLabel = ACCESS_LEVEL_BY_KEY[currentUser.accessLevel]?.label || currentUser.accessLevel;

  return (
    <header ref={headerRef} className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-16 max-w-[1680px] items-center justify-between gap-3 px-4 sm:px-5 xl:gap-4">
        {/* Zone 1: Enlarged brand lockup (clicks home) */}
        <button
          type="button"
          onClick={() => handleSelectRoute('welcome')}
          title="Home / Overview"
          className="inline-flex items-center gap-2.5 font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700"
        >
          <PortalLogo className="h-9 w-9 shrink-0" />
          <span className="hidden 2xl:inline">Utility Bills Processing</span>
          <span className="2xl:hidden">Utility Bills</span>
        </button>

        {/* Zone 2: Clean single-line pipeline links + consolidated Tools menu */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-3.5 xl:gap-5"
        >
          {primaryItems.map((item) => {
            const isActive = activeRoute === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => handleSelectRoute(item.route)}
                className={`relative py-4.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                  isActive
                    ? 'text-slate-950'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <span>{item.label}</span>
                  {typeof item.badge === 'number' && item.badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tabular-nums ${
                        isActive
                          ? 'bg-blue-700 text-white'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </span>
                {isActive && (
                  <span
                    className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}

          {/* Online Desk Dropdown */}
          {canAccessOnlineDesk && deskItems.length > 0 && (
            <div className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={openMenu === 'desk'}
                onClick={() => setOpenMenu((prev) => (prev === 'desk' ? null : 'desk'))}
                className={`relative inline-flex items-center gap-1 py-4.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                  activeDeskItem || openMenu === 'desk'
                    ? 'text-slate-950'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Online Desk</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    openMenu === 'desk' ? 'rotate-180' : ''
                  }`}
                />
                {activeDeskItem && (
                  <span
                    className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                    aria-hidden="true"
                  />
                )}
              </button>

              {openMenu === 'desk' && (
                <div
                  role="menu"
                  className="absolute left-0 top-full mt-1 w-72 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
                >
                  {deskItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeRoute === 'online_desk' && activeDeskTab === item.tab;
                    return (
                      <button
                        key={item.tab}
                        type="button"
                        role="menuitem"
                        onClick={() => handleSelectDeskItem(item.tab)}
                        className={`flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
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
                        <div className="min-w-0">
                          <div className="text-xs font-semibold leading-snug">{item.label}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {item.description}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {canAccessGcash && (
            <button
              type="button"
              onClick={() => {
                setOpenMenu(null);
                onNavigate('gcash_ledger');
              }}
              className={`relative flex h-14 items-center px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                activeRoute === 'gcash_ledger'
                  ? 'font-semibold text-blue-700'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              GCash
              {activeRoute === 'gcash_ledger' && (
                <span
                  className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                  aria-hidden="true"
                />
              )}
            </button>
          )}

          {/* Reports Dropdown */}
          {canAccessReports && reportItems.length > 0 && (
            <div className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={openMenu === 'reports'}
                onClick={() => setOpenMenu((prev) => (prev === 'reports' ? null : 'reports'))}
                className={`relative inline-flex items-center gap-1 py-4.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                  activeReportItem || openMenu === 'reports'
                    ? 'text-slate-950'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Reports</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    openMenu === 'reports' ? 'rotate-180' : ''
                  }`}
                />
                {activeReportItem && (
                  <span
                    className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                    aria-hidden="true"
                  />
                )}
              </button>

              {openMenu === 'reports' && (
                <div
                  role="menu"
                  className="absolute left-0 top-full mt-1 w-64 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
                >
                  {reportItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeRoute === 'reports' && activeReportTab === item.tab;
                    return (
                      <button
                        key={item.tab}
                        type="button"
                        role="menuitem"
                        onClick={() => handleSelectReportItem(item.tab)}
                        className={`flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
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
                        <div className="min-w-0">
                          <div className="text-xs font-semibold leading-snug">{item.label}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {item.description}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Accounts */}
          {canAccessAccounts && (
            <button
              type="button"
              onClick={() => handleSelectRoute('accounts_billers')}
              className={`relative py-4.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                activeRoute === 'accounts_billers'
                  ? 'text-slate-950'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Accounts</span>
              {activeRoute === 'accounts_billers' && (
                <span
                  className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                  aria-hidden="true"
                />
              )}
            </button>
          )}

          {toolItems.length > 0 && (
            <div className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={openMenu === 'tools'}
                onClick={() => setOpenMenu((prev) => (prev === 'tools' ? null : 'tools'))}
                className={`relative inline-flex items-center gap-1 py-4.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                  activeToolItem || openMenu === 'tools'
                    ? 'text-slate-950'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Tools</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    openMenu === 'tools' ? 'rotate-180' : ''
                  }`}
                />
                {activeToolItem && (
                  <span
                    className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                    aria-hidden="true"
                  />
                )}
              </button>

              {openMenu === 'tools' && (
                <div
                  role="menu"
                  className="absolute left-0 top-full mt-1 w-64 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
                >
                  {toolItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeRoute === item.route;
                    return (
                      <button
                        key={item.route}
                        type="button"
                        role="menuitem"
                        onClick={() => handleSelectRoute(item.route)}
                        className={`flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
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
                        <div className="min-w-0">
                          <div className="text-xs font-semibold leading-snug">{item.label}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {item.description}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Zone 3: Install App + Notifications + Dedicated Appearance Selector + Compact Account Menu + Mobile Hamburger */}
        <div className="flex items-center gap-2 shrink-0">
          {appsScriptUrl &&
            (canApproveRequests || canAccessApprovals || canAccessOnlineDesk || canAccessGcash) && (
            <NotificationBellDropdown
              appsScriptUrl={appsScriptUrl}
              identity={{
                mode: 'portal',
                username: currentUser.username,
                canApprove: Boolean(canApproveRequests),
                canToPay: Boolean(
                  canAccessOnlineDesk && (canViewDeskToPay || canViewDeskForRfp)
                ),
                canLiquidation: Boolean(canAccessOnlineDesk && canViewDeskLiquidation),
                canGcash: Boolean(canAccessGcash),
              }}
              onOpenDeepLink={(deepLink) => {
                const dl = (deepLink || '').trim().toLowerCase();
                if (dl.startsWith('gcash') && canAccessGcash) {
                  onNavigate('gcash_ledger');
                } else if (dl.startsWith('approvals') && canAccessApprovals) {
                  onNavigate('approvals');
                } else if (dl.includes('for_rfp') && canAccessOnlineDesk && onSelectDeskTab) {
                  onSelectDeskTab('for_rfp');
                } else if (dl.includes('liquidation_gl') && canAccessOnlineDesk && onSelectDeskTab) {
                  onSelectDeskTab('liquidation_gl');
                } else if (dl.includes('to_pay') && canAccessOnlineDesk && onSelectDeskTab) {
                  onSelectDeskTab('to_pay');
                }
              }}
            />
          )}
          <div className="hidden sm:flex">
            <PWAInstallButton compact />
          </div>

          {/* Dedicated Appearance & Theme Selector */}
          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'appearance'}
              onClick={() => setOpenMenu((prev) => (prev === 'appearance' ? null : 'appearance'))}
              title={`Appearance: ${VISUAL_THEMES[visualTheme].label} · ${theme === 'dark' ? 'Dark' : 'Light'}`}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                openMenu === 'appearance'
                  ? 'border-slate-300 bg-slate-50 text-slate-950'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950'
              }`}
            >
              {theme === 'dark' ? (
                <Moon className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              ) : (
                <Sun className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              )}
              <span className="hidden lg:inline">
                {VISUAL_THEMES[visualTheme].shortLabel} · {theme === 'dark' ? 'Dark' : 'Light'}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                  openMenu === 'appearance' ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openMenu === 'appearance' && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1.5 w-64 rounded-lg border border-slate-200 bg-white p-3 shadow-lg space-y-3"
              >
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Mode
                  </p>
                  <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (theme !== 'light') onToggleTheme();
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        theme === 'light'
                          ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200'
                          : 'text-slate-600 hover:text-slate-950'
                      }`}
                    >
                      <Sun className="h-3.5 w-3.5 text-amber-600" />
                      Light
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (theme !== 'dark') onToggleTheme();
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        theme === 'dark'
                          ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200'
                          : 'text-slate-600 hover:text-slate-950'
                      }`}
                    >
                      <Moon className="h-3.5 w-3.5 text-amber-500" />
                      Dark
                    </button>
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Color Theme
                  </p>
                  <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (visualTheme !== 'warm') onToggleVisualTheme();
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                        visualTheme === 'warm'
                          ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200'
                          : 'text-slate-600 hover:text-slate-950'
                      }`}
                    >
                      <span className="h-2.5 w-2.5 rounded-full bg-[#c86428] shrink-0" />
                      Warm
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (visualTheme !== 'classic') onToggleVisualTheme();
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                        visualTheme === 'classic'
                          ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200'
                          : 'text-slate-600 hover:text-slate-950'
                      }`}
                    >
                      <span className="h-2.5 w-2.5 rounded-full bg-[#1d4ed8] shrink-0" />
                      Classic
                    </button>
                  </div>
                </div>

                {onEnterExperimental && (
                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      View Type
                    </p>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5">
                      <button
                        type="button"
                        onClick={() => setOpenMenu(null)}
                        className="inline-flex items-center justify-center gap-1.5 rounded bg-white px-2 py-1.5 text-xs font-medium text-slate-950 shadow-xs ring-1 ring-slate-200 transition-colors"
                      >
                        Original
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onEnterExperimental();
                        }}
                        className="inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-50"
                      >
                        <Sparkles className="h-3 w-3 shrink-0" />
                        Experimental
                      </button>
                    </div>
                  </div>
                )}

                <p className="border-t border-slate-100 pt-2 text-[10.5px] leading-snug text-slate-500 flex items-center gap-1.5">
                  <Palette className="h-3 w-3 shrink-0 text-blue-700" />
                  <span>Printouts always use standard white paper mode.</span>
                </p>
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'account'}
              onClick={() => setOpenMenu((prev) => (prev === 'account' ? null : 'account'))}
              className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                openMenu === 'account' || isAccountRouteActive
                  ? 'border-slate-300 bg-slate-50 text-slate-950'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950'
              }`}
            >
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900 text-[10px] font-semibold text-white">
                {getUserInitials(currentUser)}
              </span>
              <span className="hidden sm:inline max-w-[110px] truncate">
                {getShortName(currentUser)}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                  openMenu === 'account' ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openMenu === 'account' && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1.5 w-60 rounded-lg border border-slate-200 bg-white py-1.5 shadow-lg"
              >
                <div className="border-b border-slate-100 px-3.5 py-2.5">
                  <p className="truncate text-xs font-semibold text-slate-900">
                    {currentUser.fullName || currentUser.username}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">
                    <span className="font-mono">{currentUser.username}</span>
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span>{roleLabel}</span>
                  </p>
                </div>

                <div className="p-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleSelectRoute('welcome')}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                      activeRoute === 'welcome'
                        ? 'bg-blue-50/70 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-slate-950'
                    }`}
                  >
                    <Home className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>Home Overview</span>
                  </button>

                  {onEnterExperimental && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenu(null);
                        onEnterExperimental();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-50/70"
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                      <span>Switch to Experimental View</span>
                    </button>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleSelectRoute('password')}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                      activeRoute === 'password'
                        ? 'bg-blue-50/70 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-slate-950'
                    }`}
                  >
                    <KeyRound className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>Change Password</span>
                  </button>
                </div>

                <div className="border-t border-slate-100 p-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      onSignOut();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium text-red-700 transition-colors hover:bg-red-50"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Mobile navigation menu trigger */}
          <button
            type="button"
            aria-label={openMenu === 'mobile' ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={openMenu === 'mobile'}
            onClick={() => setOpenMenu((prev) => (prev === 'mobile' ? null : 'mobile'))}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 md:hidden"
          >
            {openMenu === 'mobile' ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile collapsible navigation drawer */}
      {openMenu === 'mobile' && (
        <nav
          aria-label="Mobile navigation"
          className="border-t border-slate-200 bg-white px-4 py-3 md:hidden"
        >
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-500">Billing Pipeline</p>
            {primaryItems.map((item) => {
              const isActive = activeRoute === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => handleSelectRoute(item.route)}
                  className={`flex w-full items-center rounded-md px-2.5 py-2 text-left text-sm font-medium ${
                    isActive
                      ? 'bg-blue-50/70 text-blue-700'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                  <span>{item.label}</span>
                  {typeof item.badge === 'number' && item.badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tabular-nums ${
                        isActive
                          ? 'bg-blue-700 text-white'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </span>
                </button>
              );
            })}
            {canAccessAccounts && (
              <button
                type="button"
                onClick={() => handleSelectRoute('accounts_billers')}
                className={`flex w-full items-center rounded-md px-2.5 py-2 text-left text-sm font-medium ${
                  activeRoute === 'accounts_billers'
                    ? 'bg-blue-50/70 text-blue-700'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                Accounts
              </button>
            )}
          </div>

          {canAccessOnlineDesk && deskItems.length > 0 && (
            <div className="mt-3 space-y-1 border-t border-slate-100 pt-3">
              <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-500">Online Desk</p>
              {deskItems.map((item) => {
                const isActive = activeRoute === 'online_desk' && activeDeskTab === item.tab;
                return (
                  <button
                    key={item.tab}
                    type="button"
                    onClick={() => handleSelectDeskItem(item.tab)}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm font-medium ${
                      isActive
                        ? 'bg-blue-50/70 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span className="text-[11px] font-normal text-slate-400">
                      {item.description.split(',')[0].trim()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {canAccessReports && reportItems.length > 0 && (
            <div className="mt-3 space-y-1 border-t border-slate-100 pt-3">
              <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-500">Reports</p>
              {reportItems.map((item) => {
                const isActive = activeRoute === 'reports' && activeReportTab === item.tab;
                return (
                  <button
                    key={item.tab}
                    type="button"
                    onClick={() => handleSelectReportItem(item.tab)}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm font-medium ${
                      isActive
                        ? 'bg-blue-50/70 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span className="text-[11px] font-normal text-slate-400">
                      {item.description.split('&')[0].trim()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {toolItems.length > 0 && (
            <div className="mt-3 space-y-1 border-t border-slate-100 pt-3">
              <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-500">Manage &amp; Tools</p>
              {toolItems.map((item) => {
                const isActive = activeRoute === item.route;
                return (
                  <button
                    key={item.route}
                    type="button"
                    onClick={() => handleSelectRoute(item.route)}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm font-medium ${
                      isActive
                        ? 'bg-blue-50/70 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span className="text-[11px] font-normal text-slate-400">
                      {item.description.split('·')[0].trim()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-3 border-t border-slate-100 pt-3">
            <PWAInstallButton fullWidth onActionComplete={() => setOpenMenu(null)} />
          </div>
        </nav>
      )}
    </header>
  );
}
