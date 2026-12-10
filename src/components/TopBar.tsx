import { PortalRoute } from '../types/navigation';
import { PortalLogo } from './PortalLogo';

interface TopBarProps {
  activeRoute: PortalRoute;
  canAccessSoa: boolean;
  canAccessOnlinePayment: boolean;
  canAccessAdmin: boolean;
  onNavigate: (route: PortalRoute) => void;
  onSignOut: () => void;
}

export function TopBar({
  activeRoute,
  canAccessSoa,
  canAccessOnlinePayment,
  canAccessAdmin,
  onNavigate,
  onSignOut,
}: TopBarProps) {
  const navItems: Array<{ route: PortalRoute; label: string; visible: boolean }> = [
    { route: 'welcome', label: 'Welcome', visible: true },
    { route: 'soa_processing', label: 'SOA Processing', visible: canAccessSoa },
    { route: 'online_payment', label: 'Online Payment', visible: canAccessOnlinePayment },
    { route: 'admin', label: 'Admin Dashboard', visible: canAccessAdmin },
    { route: 'password', label: 'Change Password', visible: true },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-6 lg:px-8">
        {/* Zone 1: Single-line brand lockup */}
        <button
          type="button"
          onClick={() => onNavigate('welcome')}
          className="inline-flex items-center gap-2.5 font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700"
        >
          <PortalLogo className="h-7 w-7 shrink-0" />
          <span>Utility Bills Portal</span>
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav aria-label="Primary navigation" className="flex items-center gap-6 overflow-x-auto">
          {navItems
            .filter((item) => item.visible)
            .map((item) => {
              const isActive = activeRoute === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => onNavigate(item.route)}
                  className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    isActive
                      ? 'text-slate-950'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      className="absolute right-0 bottom-0 left-0 h-0.5 bg-blue-700"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={onSignOut}
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
          >
            Sign Out
          </button>
        </div>
      </div>
    </header>
  );
}
