import { ArrowRight } from 'lucide-react';
import {
  ACCESS_LEVEL_BY_KEY,
  MODULE_BY_KEY,
  computeEffectiveModules,
} from '../config/modules';
import { AccessLevelDefaultsMap, ModuleKey, PortalUser } from '../types/portal';
import { PortalRoute } from '../types/navigation';

interface BlankWelcomeViewProps {
  user: PortalUser;
  defaultsMap: AccessLevelDefaultsMap;
  onNavigate: (route: PortalRoute) => void;
}

export function BlankWelcomeView({ user, defaultsMap, onNavigate }: BlankWelcomeViewProps) {
  const roleDef = ACCESS_LEVEL_BY_KEY[user.accessLevel];
  const effectiveModules = computeEffectiveModules(user, defaultsMap).filter((m) => m.granted);
  const canAccessAdmin = effectiveModules.some((m) => m.key === ModuleKey.AdminUsers);
  const canAccessSoa = effectiveModules.some((m) => m.key === ModuleKey.BillsIntake);
  const canAccessOnlinePayment =
    canAccessSoa || effectiveModules.some((m) => m.key === ModuleKey.PaymentBatching);
  const canAccessRfp =
    canAccessSoa ||
    canAccessOnlinePayment ||
    effectiveModules.some((m) => m.key === ModuleKey.InvoiceApproval);
  const canAccessChangeLog =
    canAccessAdmin || effectiveModules.some((m) => m.key === ModuleKey.AuditReports);
  const canAccessSoaDirectory =
    canAccessSoa ||
    canAccessOnlinePayment ||
    canAccessRfp ||
    effectiveModules.some((m) => m.key === ModuleKey.AuditReports);
  const canAccessReports =
    canAccessSoaDirectory ||
    canAccessChangeLog ||
    effectiveModules.some((m) => m.key === ModuleKey.AccountLedger);
  const canAccessLegacyCutover = canAccessAdmin || canAccessRfp || canAccessSoa;

  return (
    <main className="mx-auto max-w-[1200px] px-6 py-12 lg:px-8 lg:py-16">
      {/* Quiet account context header */}
      <section className="border-b border-slate-200 pb-8">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>{roleDef?.label || user.accessLevel}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">{user.username}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{effectiveModules.length} modules accessible</span>
        </div>

        <div className="mt-3 flex flex-col justify-between gap-6 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-slate-900">
              Welcome, {user.fullName}
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
              Your session is active. Select an enabled module below to process utility billing
              statements or manage portal accounts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
            {canAccessSoa && (
              <button
                type="button"
                onClick={() => onNavigate('soa_processing')}
                className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                Open SOA Processing
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessSoaDirectory && (
              <button
                type="button"
                onClick={() => onNavigate('soa_directory')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                View SOA
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessOnlinePayment && (
              <button
                type="button"
                onClick={() => onNavigate('online_payment')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                Online Payment
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessRfp && (
              <button
                type="button"
                onClick={() => onNavigate('rfp_disbursement')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                RFP &amp; CV
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessLegacyCutover && (
              <button
                type="button"
                onClick={() => onNavigate('legacy_cutover')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                Legacy Cutover
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessReports && (
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                Reports
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessChangeLog && (
              <button
                type="button"
                onClick={() => onNavigate('change_log')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                Change Log
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            {canAccessAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('admin')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
              >
                Admin Dashboard
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Workspace module scope list */}
      <section
        aria-label="Workspace canvas"
        className="mt-10 min-h-[380px] rounded-lg border border-slate-200 bg-white p-8 lg:p-12"
      >
        <div className="max-w-xl">
          <p className="text-sm font-medium text-slate-900">Assigned Module Scope</p>
          <p className="mt-1 text-sm text-slate-500">
            Access is restricted to the modules granted to your role and account overrides.
          </p>
        </div>

        {effectiveModules.length === 0 ? (
          <p className="mt-8 text-sm text-slate-500">
            No modules are currently assigned to this account. Contact an Administrator to configure
            module access.
          </p>
        ) : (
          <div className="mt-8 divide-y divide-slate-100 border-t border-slate-100">
            {effectiveModules.map((entry) => {
              const def = MODULE_BY_KEY[entry.key];
              if (!def) return null;
              return (
                <div
                  key={entry.key}
                  className="flex flex-col justify-between gap-2 py-3.5 sm:flex-row sm:items-center"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-900">{def.label}</p>
                    <p className="text-xs text-slate-500">{def.description}</p>
                  </div>
                  <div className="flex items-center gap-4 text-xs shrink-0">
                    <span className="text-slate-400">
                      {entry.source === 'added' ? 'Manual override' : 'Role default'}
                    </span>
                    {entry.key === ModuleKey.BillsIntake ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('soa_processing')}
                        className="font-medium text-blue-700 underline-offset-4 hover:underline whitespace-nowrap"
                      >
                        Open
                      </button>
                    ) : entry.key === ModuleKey.PaymentBatching ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('online_payment')}
                        className="font-medium text-blue-700 underline-offset-4 hover:underline whitespace-nowrap"
                      >
                        Open
                      </button>
                    ) : entry.key === ModuleKey.InvoiceApproval ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('rfp_disbursement')}
                        className="font-medium text-blue-700 underline-offset-4 hover:underline whitespace-nowrap"
                      >
                        Open
                      </button>
                    ) : entry.key === ModuleKey.AuditReports ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('change_log')}
                        className="font-medium text-blue-700 underline-offset-4 hover:underline whitespace-nowrap"
                      >
                        Open
                      </button>
                    ) : entry.key === ModuleKey.AdminUsers ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('admin')}
                        className="font-medium text-blue-700 underline-offset-4 hover:underline whitespace-nowrap"
                      >
                        Open
                      </button>
                    ) : (
                      <span className="text-slate-400 whitespace-nowrap">Pending release</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
