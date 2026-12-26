import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Layers,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import {
  ACCESS_LEVEL_BY_KEY,
  computeEffectiveModules,
} from '../config/modules';
import {
  buildOldDbCloseoutRows,
  fetchBillingWorkspaceSnapshot,
  formatPesoDisplay,
  getCachedBillingSnapshot,
  isMigratedSoaId,
  isMovedToChequeStatus,
  isOnlinePayMethod,
  isOnlinePaymentRecordPaid,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { BillingWorkspaceSnapshot, SoaRecord } from '../types/billing';
import { PortalRoute } from '../types/navigation';
import { AccessLevelDefaultsMap, ModuleKey, PortalUser } from '../types/portal';
import { formatDisplayDate, getDueDateUrgency } from '../utils/billingUi';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';

interface OperationsOverviewProps {
  user: PortalUser;
  defaultsMap: AccessLevelDefaultsMap;
  dbConfig: DatabaseConfig;
  onNavigate: (route: PortalRoute, intent?: { tab?: string; search?: string }) => void;
  onSnapshotLoaded?: (snapshot: BillingWorkspaceSnapshot) => void;
}

interface AgingBucket {
  label: string;
  count: number;
  amount: number;
  barClass: string;
  textClass: string;
}

interface AgingSummary {
  title: string;
  subtitle: string;
  totalCount: number;
  totalAmount: number;
  oldestDays: number;
  buckets: AgingBucket[];
  route: PortalRoute;
}

function diffDaysFromToday(isoDate: string): number | null {
  if (!isoDate) return null;
  const parsed = Date.parse(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed)) return null;
  const now = new Date();
  const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.floor((todayMs - parsed) / 86400000));
}

function buildAgingBuckets(
  items: Array<{ dateIso: string; amount: number }>
): { buckets: AgingBucket[]; totalAmount: number; oldestDays: number } {
  const b0: AgingBucket = {
    label: '0–3d',
    count: 0,
    amount: 0,
    barClass: 'bg-emerald-500',
    textClass: 'text-emerald-700',
  };
  const b1: AgingBucket = {
    label: '4–7d',
    count: 0,
    amount: 0,
    barClass: 'bg-amber-400',
    textClass: 'text-amber-700',
  };
  const b2: AgingBucket = {
    label: '8–14d',
    count: 0,
    amount: 0,
    barClass: 'bg-orange-500',
    textClass: 'text-orange-700',
  };
  const b3: AgingBucket = {
    label: '15d+',
    count: 0,
    amount: 0,
    barClass: 'bg-red-600',
    textClass: 'text-red-700',
  };

  let totalAmount = 0;
  let oldestDays = 0;

  for (const item of items) {
    const amt = Number.isFinite(item.amount) ? item.amount : 0;
    totalAmount += amt;
    const days = diffDaysFromToday(item.dateIso) ?? 0;
    if (days > oldestDays) oldestDays = days;
    if (days <= 3) {
      b0.count++;
      b0.amount += amt;
    } else if (days <= 7) {
      b1.count++;
      b1.amount += amt;
    } else if (days <= 14) {
      b2.count++;
      b2.amount += amt;
    } else {
      b3.count++;
      b3.amount += amt;
    }
  }

  return { buckets: [b0, b1, b2, b3], totalAmount, oldestDays };
}

export function OperationsOverview({
  user,
  defaultsMap,
  dbConfig,
  onNavigate,
  onSnapshotLoaded,
}: OperationsOverviewProps) {
  const roleDef = ACCESS_LEVEL_BY_KEY[user.accessLevel];
  const grantedSet = useMemo(() => {
    const list = computeEffectiveModules(user, defaultsMap)
      .filter((m) => m.granted)
      .map((m) => m.key);
    return new Set<ModuleKey>(list);
  }, [user, defaultsMap]);

  const hasAny = (...keys: ModuleKey[]) => keys.some((k) => grantedSet.has(k));

  const canAccessBillIntake = hasAny(ModuleKey.BillsIntake, ModuleKey.BillsIntakeEncode);
  const canAccessSoaList = hasAny(ModuleKey.SoaDirectory, ModuleKey.SoaDirectoryEdit);
  const canAccessOnlinePay = hasAny(
    ModuleKey.PaymentBatching,
    ModuleKey.OnlinePayQueue,
    ModuleKey.OnlinePayPrfSync
  );
  const canAccessRfpCore = hasAny(
    ModuleKey.InvoiceApproval,
    ModuleKey.RfpCreate,
    ModuleKey.RfpCvView,
    ModuleKey.RfpCvRecord,
    ModuleKey.RfpCancel,
    ModuleKey.RfpForceAdvZero,
    ModuleKey.RfpOrManage,
    ModuleKey.RfpCancelledView
  );
  const canAccessReplenishment = hasAny(
    ModuleKey.OnlineReplenishment,
    ModuleKey.OnlineReplenishmentTag
  );
  const canAccessRfp = canAccessRfpCore || canAccessReplenishment;
  const canAccessReports = hasAny(ModuleKey.Reports, ModuleKey.CvReport);
  const canAccessAccounts = hasAny(
    ModuleKey.AccountLedger,
    ModuleKey.AccountsManage,
    ModuleKey.BillersView,
    ModuleKey.BillersManage
  );
  const canAccessCutover = hasAny(ModuleKey.LegacyCutover);
  const canAccessChangeLog = hasAny(ModuleKey.AuditReports, ModuleKey.AuditRevert);
  const canAccessAdmin = hasAny(
    ModuleKey.AdminUsers,
    ModuleKey.AdminRoles,
    ModuleKey.SpecialRulesView,
    ModuleKey.SpecialRulesManage
  );

  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [loading, setLoading] = useState(() => !snapshot);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(() => (snapshot ? new Date() : null));

  // Priority Due Dates filters
  const [dueFilter, setDueFilter] = useState<'all' | 'overdue' | 'online' | 'cheque'>('all');
  const [hideMigrated, setHideMigrated] = useState(false);

  const loadSnapshot = useCallback(
    async (forceRefresh: boolean) => {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const snap = await fetchBillingWorkspaceSnapshot(
          dbConfig,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          { forceRefresh }
        );
        setSnapshot(snap);
        setLastSyncedAt(new Date());
        onSnapshotLoaded?.(snap);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Unable to load live overview metrics.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [dbConfig, onSnapshotLoaded]
  );

  useEffect(() => {
    void loadSnapshot(false);
    const unsub = subscribeBillingSnapshotUpdates((updated) => {
      setSnapshot(updated);
      onSnapshotLoaded?.(updated);
    });
    return unsub;
  }, [loadSnapshot, onSnapshotLoaded]);

  // Derived operational metrics (zero extra network calls)
  const metrics = useMemo(() => {
    if (!snapshot) return null;

    // 1. Bill Intake (For_Process pending)
    const pendingIntake = snapshot.forProcessQueue || [];
    const intakeWarnings = pendingIntake.filter(
      (fp) => fp.unreadableFields.length > 0 || fp.hasMathWarning
    ).length;

    // 2. Active Un-RFP'd SOAs requiring disbursement
    const activeUnrfpSoas = (snapshot.soaAll || []).filter(
      (s) => !s.isCancelled && !s.hasRfp && s.requiresDisbursement
    );
    let soaReadyTotal = 0;
    let overdueSoaCount = 0;
    let dueSoonSoaCount = 0;
    for (const s of activeUnrfpSoas) {
      soaReadyTotal += parseMoneyNumber(s.totalDue) ?? 0;
      const urg = getDueDateUrgency(s.dueDate);
      if (urg?.kind === 'overdue') overdueSoaCount++;
      else if (urg?.kind === 'today' || urg?.kind === 'soon') dueSoonSoaCount++;
    }

    // 3. Online Pay queue (excluding Moved to Cheque, Consolidated & already RFP'd)
    const activeOnlineRows = (snapshot.onlinePaymentRows || []).filter(
      (op) =>
        !isMovedToChequeStatus(op.status) &&
        !/rfp|liquidat|cancel|consolidated into/i.test(op.status || '')
    );
    const onlineTotal = activeOnlineRows.reduce(
      (acc, op) => acc + (parseMoneyNumber(op.totalDue) ?? 0),
      0
    );
    const paidOnlineAwaitingRfp = activeOnlineRows.filter((op) => isOnlinePaymentRecordPaid(op)).length;

    // 4. Open RFPs (Pending CV + Cheque Released awaiting OR)
    const activeGroups = (snapshot.rfpGroups || []).filter((g) => !g.isCancelled);
    const openRfpGroups = activeGroups.filter(
      (g) => g.stage === 'Pending CV' || g.stage === 'Cheque Released'
    );
    const openRfpTotal = openRfpGroups.reduce((acc, g) => acc + (g.totalAmount || 0), 0);
    const chequeAwaitingOr = openRfpGroups.filter((g) => g.stage === 'Cheque Released').length;

    // 5. Online Replenishment
    const onlineRfpGroups = (snapshot.rfpGroups || []).filter((g) => g.isOnlineLiquidation);
    const repByKey = new Map(
      (snapshot.onlineReplenishmentRows || []).map((r) => [r.rfpKey.trim().toLowerCase(), r])
    );
    let awaitingReplenishmentCount = 0;
    let awaitingReplenishmentTotal = 0;
    let cancelUnwindAlerts = 0;
    for (const g of onlineRfpGroups) {
      const key = `${(g.developer || '').trim().toUpperCase()}-${(g.rfpNo || '').trim()}`.toLowerCase();
      const rep = repByKey.get(key);
      const isReplenished = rep?.replenishmentStatus === 'Replenished';
      if (g.isCancelled && isReplenished) {
        cancelUnwindAlerts++;
      } else if (!g.isCancelled && !isReplenished) {
        awaitingReplenishmentCount++;
        awaitingReplenishmentTotal += g.totalAmount || 0;
      }
    }

    // 6. Disbursed / Liquidated total (Paid + Paid & Liquidated)
    const disbursedTotal = activeGroups
      .filter((g) => g.stage === 'Paid' || g.stage === 'Paid & Liquidated')
      .reduce((acc, g) => acc + (g.totalAmount || 0), 0);

    // 7. Old DB Closeout pending count
    const closeoutPendingCount = canAccessCutover
      ? buildOldDbCloseoutRows(snapshot).filter((r) => !r.isClosedInOldDb).length
      : 0;

    // 8. Active Accounts count
    const activeAccountCount = (snapshot.masterAccounts || []).filter(
      (a) => (a.currentStatus || 'ACTIVE').toUpperCase() === 'ACTIVE'
    ).length;

    // 9. Pipeline Aging Breakdown (SOA · Online Pay · RFP)
    const soaAgingData = buildAgingBuckets(
      activeUnrfpSoas.map((s) => ({
        dateIso:
          parseSheetDateToIso(s.dateSubmitted || '') ||
          parseSheetDateToIso(s.dueDate || '') ||
          '',
        amount: parseMoneyNumber(s.totalDue) ?? 0,
      }))
    );

    const onlineAgingData = buildAgingBuckets(
      activeOnlineRows.map((op) => ({
        dateIso:
          parseSheetDateToIso(op.dateAdded || '') ||
          parseSheetDateToIso(op.dueDate || '') ||
          '',
        amount: parseMoneyNumber(op.totalDue) ?? 0,
      }))
    );

    const rfpAgingData = buildAgingBuckets(
      openRfpGroups.map((g) => ({
        dateIso: parseSheetDateToIso(g.rfpDate || '') || '',
        amount: g.totalAmount || 0,
      }))
    );

    return {
      pendingIntakeCount: pendingIntake.length,
      intakeWarnings,
      activeUnrfpSoas,
      soaReadyCount: activeUnrfpSoas.length,
      soaReadyTotal,
      overdueSoaCount,
      dueSoonSoaCount,
      onlineCount: activeOnlineRows.length,
      onlineTotal,
      paidOnlineAwaitingRfp,
      openRfpCount: openRfpGroups.length,
      openRfpTotal,
      chequeAwaitingOr,
      awaitingReplenishmentCount,
      awaitingReplenishmentTotal,
      cancelUnwindAlerts,
      disbursedTotal,
      closeoutPendingCount,
      activeAccountCount,
      soaAging: {
        title: 'SOA Aging',
        subtitle: 'Active Without RFP · since Date Submitted',
        totalCount: activeUnrfpSoas.length,
        totalAmount: soaAgingData.totalAmount,
        oldestDays: soaAgingData.oldestDays,
        buckets: soaAgingData.buckets,
        route: 'soa_directory' as PortalRoute,
      } satisfies AgingSummary,
      onlineAging: {
        title: 'Online Pay Aging',
        subtitle: 'Queued Online_Payment · since Date Added',
        totalCount: activeOnlineRows.length,
        totalAmount: onlineAgingData.totalAmount,
        oldestDays: onlineAgingData.oldestDays,
        buckets: onlineAgingData.buckets,
        route: 'online_payment' as PortalRoute,
      } satisfies AgingSummary,
      rfpAging: {
        title: 'RFP Aging',
        subtitle: 'Pending CV / Awaiting OR · since RFP Date',
        totalCount: openRfpGroups.length,
        totalAmount: rfpAgingData.totalAmount,
        oldestDays: rfpAgingData.oldestDays,
        buckets: rfpAgingData.buckets,
        route: 'rfp_disbursement' as PortalRoute,
      } satisfies AgingSummary,
    };
  }, [snapshot, canAccessCutover]);

  // Priority Upcoming Due Dates list (top 15 sorted by Due Date ascending)
  const priorityDueRows = useMemo<SoaRecord[]>(() => {
    if (!metrics) return [];
    return [...metrics.activeUnrfpSoas]
      .filter((s) => {
        if (hideMigrated && isMigratedSoaId(s.soaId)) return false;
        const urg = getDueDateUrgency(s.dueDate);
        if (dueFilter === 'overdue' && urg?.kind !== 'overdue') return false;
        const isOnline = isOnlinePayMethod(s.recommendedPayType) || s.isInOnlinePayment;
        if (dueFilter === 'online' && !isOnline) return false;
        if (dueFilter === 'cheque' && isOnline) return false;
        return true;
      })
      .sort((a, b) => {
        const da = parseSheetDateToIso(a.dueDate || '') || '9999-12-31';
        const db = parseSheetDateToIso(b.dueDate || '') || '9999-12-31';
        return da.localeCompare(db);
      })
      .slice(0, 15);
  }, [metrics, dueFilter, hideMigrated]);

  // Primary CTA tailored to user's granted modules
  const primaryCta: { label: string; route: PortalRoute } | null = canAccessBillIntake
    ? { label: 'Open Bill Intake', route: 'soa_processing' }
    : canAccessOnlinePay
      ? { label: 'Open Online Pay', route: 'online_payment' }
      : canAccessRfp
        ? { label: 'Open RFP & CV', route: 'rfp_disbursement' }
        : canAccessSoaList
          ? { label: 'Open SOA List', route: 'soa_directory' }
          : canAccessReports
            ? { label: 'Open Reports', route: 'reports' }
            : null;

  const agingCards = useMemo(() => {
    if (!metrics) return [];
    const list: AgingSummary[] = [];
    if (canAccessSoaList) list.push(metrics.soaAging);
    if (canAccessOnlinePay) list.push(metrics.onlineAging);
    if (canAccessRfpCore) list.push(metrics.rfpAging);
    return list;
  }, [metrics, canAccessSoaList, canAccessOnlinePay, canAccessRfpCore]);

  const attentionPills = useMemo(() => {
    if (!metrics) return [];
    const pills: Array<{
      key: string;
      label: string;
      tone: 'red' | 'amber' | 'blue' | 'indigo';
      route: PortalRoute;
    }> = [];
    if (canAccessSoaList && metrics.overdueSoaCount > 0) {
      pills.push({
        key: 'overdue',
        label: `${metrics.overdueSoaCount} Overdue SOA${metrics.overdueSoaCount === 1 ? '' : 's'}`,
        tone: 'red',
        route: 'soa_directory',
      });
    }
    if (canAccessSoaList && metrics.dueSoonSoaCount > 0) {
      pills.push({
        key: 'due_soon',
        label: `${metrics.dueSoonSoaCount} Due ≤ 3d`,
        tone: 'amber',
        route: 'soa_directory',
      });
    }
    if ((canAccessOnlinePay || canAccessRfpCore) && metrics.paidOnlineAwaitingRfp > 0) {
      pills.push({
        key: 'paid_online',
        label: `${metrics.paidOnlineAwaitingRfp} Paid Online Awaiting RFP`,
        tone: 'blue',
        route: canAccessRfpCore ? 'rfp_disbursement' : 'online_payment',
      });
    }
    if (canAccessRfpCore && metrics.chequeAwaitingOr > 0) {
      pills.push({
        key: 'awaiting_or',
        label: `${metrics.chequeAwaitingOr} Cheque Awaiting OR`,
        tone: 'amber',
        route: 'rfp_disbursement',
      });
    }
    if (canAccessReplenishment && metrics.cancelUnwindAlerts > 0) {
      pills.push({
        key: 'unwind',
        label: `${metrics.cancelUnwindAlerts} Replenishment Cancel Alert${metrics.cancelUnwindAlerts === 1 ? '' : 's'}`,
        tone: 'red',
        route: 'rfp_disbursement',
      });
    }
    if (canAccessCutover && metrics.closeoutPendingCount > 0) {
      pills.push({
        key: 'cutover',
        label: `${metrics.closeoutPendingCount} Cutover Pending Old DB Closeout`,
        tone: 'indigo',
        route: 'legacy_cutover',
      });
    }
    return pills;
  }, [
    metrics,
    canAccessSoaList,
    canAccessOnlinePay,
    canAccessRfpCore,
    canAccessReplenishment,
    canAccessCutover,
  ]);

  const quickWorkspaces: Array<{ label: string; desc: string; route: PortalRoute }> = [
    ...(canAccessBillIntake
      ? [{ label: 'Bill Intake', desc: 'Process AI-read bills & manual SOAs', route: 'soa_processing' as PortalRoute }]
      : []),
    ...(canAccessSoaList
      ? [{ label: 'SOA List', desc: 'Search, edit & track SOA lifecycle', route: 'soa_directory' as PortalRoute }]
      : []),
    ...(canAccessOnlinePay
      ? [{ label: 'Online Pay', desc: 'Queue bills, consolidate & sync PRF', route: 'online_payment' as PortalRoute }]
      : []),
    ...(canAccessRfp
      ? [{ label: 'RFP & CV', desc: 'Create RFPs, release CVs, ORs & Replenishment', route: 'rfp_disbursement' as PortalRoute }]
      : []),
    ...(canAccessReports
      ? [{ label: 'Reports', desc: '12-month Account Historical Ledgers', route: 'reports' as PortalRoute }]
      : []),
    ...(canAccessAccounts
      ? [{ label: 'Accounts & Billers', desc: 'Master account & biller registries', route: 'accounts_billers' as PortalRoute }]
      : []),
    ...(canAccessCutover
      ? [{ label: '2026 Cutover', desc: 'Promote migrated bills & Old DB Closeout', route: 'legacy_cutover' as PortalRoute }]
      : []),
    ...(canAccessChangeLog
      ? [{ label: 'Activity Log', desc: '7–14 day audit trail & safe revert', route: 'change_log' as PortalRoute }]
      : []),
    ...(canAccessAdmin
      ? [{ label: 'Admin Console', desc: 'Users, granular roles & system tools', route: 'admin' as PortalRoute }]
      : []),
  ];

  const pillToneClasses = (tone: 'red' | 'amber' | 'blue' | 'indigo') => {
    if (tone === 'red') return 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100';
    if (tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100';
    if (tone === 'indigo') return 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100';
    return 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100';
  };

  return (
    <main className="mx-auto max-w-[1680px] px-4 py-6 sm:px-6 lg:px-8 space-y-5">
      {/* Zone 1: Compact Header Strip */}
      <section className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-medium text-slate-700">{roleDef?.label || user.accessLevel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{user.username}</span>
            {lastSyncedAt && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Clock className="h-3 w-3" />
                  Synced {lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </>
            )}
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Welcome back, {user.fullName}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadSnapshot(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing || loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {primaryCta && (
            <button
              type="button"
              onClick={() => onNavigate(primaryCta.route)}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
            >
              {primaryCta.label}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </section>

      {loadError && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
          <div>
            <p className="font-semibold">Unable to load live overview data</p>
            <p className="mt-0.5">{loadError}</p>
          </div>
        </div>
      )}

      {/* Zone 2: Clickable Pipeline KPI Cards (Role-Filtered) */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {canAccessBillIntake && (
          <button
            type="button"
            onClick={() => onNavigate('soa_processing')}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-400 hover:bg-slate-50/50"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Bill Intake</span>
              <FileText className="h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {loading && !metrics ? '—' : (metrics?.pendingIntakeCount ?? 0).toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              Pending AI bills
              {(metrics?.intakeWarnings ?? 0) > 0 && (
                <span className="ml-1.5 font-semibold text-amber-700">
                  · {metrics?.intakeWarnings} warning{metrics?.intakeWarnings === 1 ? '' : 's'}
                </span>
              )}
            </div>
          </button>
        )}

        {canAccessSoaList && (
          <button
            type="button"
            onClick={() => onNavigate('soa_directory')}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-400 hover:bg-slate-50/50"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>SOA Ready</span>
              <Layers className="h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {loading && !metrics ? '—' : (metrics?.soaReadyCount ?? 0).toLocaleString()}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 tabular-nums">
              <span className="font-mono font-medium text-slate-700">
                {metrics ? formatPesoDisplay(metrics.soaReadyTotal) : '—'}
              </span>
              {(metrics?.overdueSoaCount ?? 0) > 0 && (
                <span className="font-semibold text-red-700">
                  · {metrics?.overdueSoaCount} overdue
                </span>
              )}
            </div>
          </button>
        )}

        {canAccessOnlinePay && (
          <button
            type="button"
            onClick={() => onNavigate('online_payment')}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-400 hover:bg-slate-50/50"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Online Pay</span>
              <CreditCard className="h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {loading && !metrics ? '—' : (metrics?.onlineCount ?? 0).toLocaleString()}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 tabular-nums">
              <span className="font-mono font-medium text-slate-700">
                {metrics ? formatPesoDisplay(metrics.onlineTotal) : '—'}
              </span>
              {(metrics?.paidOnlineAwaitingRfp ?? 0) > 0 && (
                <span className="font-semibold text-emerald-700">
                  · {metrics?.paidOnlineAwaitingRfp} paid
                </span>
              )}
            </div>
          </button>
        )}

        {canAccessRfpCore && (
          <button
            type="button"
            onClick={() => onNavigate('rfp_disbursement')}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-400 hover:bg-slate-50/50"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>RFP &amp; CV Open</span>
              <ShieldCheck className="h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {loading && !metrics ? '—' : (metrics?.openRfpCount ?? 0).toLocaleString()}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 tabular-nums">
              <span className="font-mono font-medium text-slate-700">
                {metrics ? formatPesoDisplay(metrics.openRfpTotal) : '—'}
              </span>
              {(metrics?.chequeAwaitingOr ?? 0) > 0 && (
                <span className="font-semibold text-amber-700">
                  · {metrics?.chequeAwaitingOr} awaiting OR
                </span>
              )}
            </div>
          </button>
        )}

        {canAccessReplenishment && (
          <button
            type="button"
            onClick={() => onNavigate('rfp_disbursement', { tab: 'replenishment' })}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-400 hover:bg-slate-50/50"
          >
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Replenishment</span>
              <TrendingUp className="h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {loading && !metrics ? '—' : (metrics?.awaitingReplenishmentCount ?? 0).toLocaleString()}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 tabular-nums">
              <span className="font-mono font-medium text-slate-700">
                {metrics ? formatPesoDisplay(metrics.awaitingReplenishmentTotal) : '—'}
              </span>
              {(metrics?.cancelUnwindAlerts ?? 0) > 0 && (
                <span className="font-semibold text-red-700">
                  · {metrics?.cancelUnwindAlerts} unwind alert
                </span>
              )}
            </div>
          </button>
        )}
      </section>

      {/* Zone 3A: Conditional Needs Attention Strip */}
      {attentionPills.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 mr-1">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
            Needs Attention:
          </span>
          {attentionPills.map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => onNavigate(pill.route)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${pillToneClasses(
                pill.tone
              )}`}
            >
              {pill.label}
            </button>
          ))}
        </section>
      )}

      {/* Zone 3B: Pipeline Aging Breakdown (SOA · Online Pay · RFP) */}
      {agingCards.length > 0 && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {agingCards.map((card) => (
            <div
              key={card.title}
              className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    {card.title}
                  </h2>
                  <p className="mt-0.5 text-[11px] text-slate-500">{card.subtitle}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate(card.route)}
                  className="text-[11px] font-semibold text-blue-700 hover:underline whitespace-nowrap"
                >
                  Open →
                </button>
              </div>

              {/* Stacked Aging Bar */}
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
                {card.totalCount > 0 &&
                  card.buckets.map((b) =>
                    b.count > 0 ? (
                      <div
                        key={b.label}
                        style={{ width: `${(b.count / card.totalCount) * 100}%` }}
                        className={b.barClass}
                        title={`${b.label}: ${b.count} (${formatPesoDisplay(b.amount)})`}
                      />
                    ) : null
                  )}
              </div>

              {/* 4 Bucket Breakdown */}
              <div className="grid grid-cols-4 gap-2 pt-0.5">
                {card.buckets.map((b) => (
                  <div
                    key={b.label}
                    className="rounded-lg border border-slate-100 bg-slate-50/70 px-2 py-1.5 text-center"
                  >
                    <div className={`text-[10px] font-bold ${b.textClass}`}>{b.label}</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 tabular-nums">
                      {b.count}
                    </div>
                    <div className="truncate font-mono text-[10px] text-slate-500 tabular-nums">
                      {b.amount > 0 ? formatPesoDisplay(b.amount) : '₱0'}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                <span className="tabular-nums">
                  Total: <strong className="font-mono text-slate-800">{card.totalCount}</strong> ·{' '}
                  <strong className="font-mono text-slate-800">{formatPesoDisplay(card.totalAmount)}</strong>
                </span>
                <span className="tabular-nums">
                  Oldest:{' '}
                  <strong className={card.oldestDays >= 15 ? 'text-red-700' : 'text-slate-700'}>
                    {card.totalCount > 0 ? `${card.oldestDays}d` : '—'}
                  </strong>
                </span>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Zone 4: Two-Column Body (Priority Upcoming Due Dates + Billing Pulse & Workspaces) */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12 items-start">
        {/* Left 8 Cols: Priority Upcoming Due Dates */}
        <div className="xl:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Priority Upcoming Due Dates</h2>
              <p className="text-[11px] text-slate-500">
                Top 15 active un-RFP&apos;d SOAs requiring disbursement, ordered by most urgent due date
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', 'All Urgent'],
                  ['overdue', 'Overdue Only'],
                  ['online', 'Online'],
                  ['cheque', 'Cheque'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setDueFilter(key)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    dueFilter === key
                      ? 'bg-blue-700 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
              <label className="ml-1 inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hideMigrated}
                  onChange={(e) => setHideMigrated(e.target.checked)}
                  className="h-3 w-3 rounded border-slate-300 accent-blue-700"
                />
                Hide Migrated
              </label>
            </div>
          </div>

          {!canAccessSoaList && !canAccessOnlinePay && !canAccessRfpCore ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500">
              Priority due date queue is hidden for your current role permissions.
            </div>
          ) : loading && !metrics ? (
            <div className="space-y-2.5 p-4">
              <div className="h-10 animate-pulse rounded bg-slate-100" />
              <div className="h-10 animate-pulse rounded bg-slate-100" />
              <div className="h-10 animate-pulse rounded bg-slate-100" />
            </div>
          ) : priorityDueRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
              <CheckCircle2 className="h-8 w-8 text-emerald-600" />
              <p className="text-sm font-semibold text-slate-800">All caught up!</p>
              <p className="text-xs text-slate-500">
                No active un-RFP&apos;d SOAs match this priority filter.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3.5 py-2.5 text-left">Account No</th>
                    <th className="px-3.5 py-2.5 text-left">Payee / Site</th>
                    <th className="px-3.5 py-2.5 text-left">Period</th>
                    <th className="px-3.5 py-2.5 text-left">Pay Method</th>
                    <th className="px-3.5 py-2.5 text-left">Due Date</th>
                    <th className="px-3.5 py-2.5 text-right">Total Due</th>
                    <th className="px-3.5 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {priorityDueRows.map((s) => {
                    const urg = getDueDateUrgency(s.dueDate);
                    const isOnline = isOnlinePayMethod(s.recommendedPayType) || s.isInOnlinePayment;
                    const targetRoute: PortalRoute = isOnline && canAccessOnlinePay
                      ? 'online_payment'
                      : canAccessSoaList
                        ? 'soa_directory'
                        : 'rfp_disbursement';
                    return (
                      <tr key={`${s.rowIndex}-${s.soaId}`} className="hover:bg-slate-50/70">
                        <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <span>{s.accountNo || '—'}</span>
                            {isMigratedSoaId(s.soaId) && (
                              <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-700">
                                Migrated
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="max-w-[200px] px-3.5 py-2.5">
                          <div className="truncate font-medium text-slate-800">{s.payee || '—'}</div>
                          <div className="truncate text-[11px] text-slate-500">
                            {s.site || '—'} · {s.developer || '—'}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                          {[s.month, s.year].filter(Boolean).join(' ') || '—'}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              isOnline
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {s.recommendedPayType || (s.isInOnlinePayment ? 'Online' : 'Unassigned')}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 font-mono text-slate-800 tabular-nums">
                            <span>{formatDisplayDate(s.dueDate) || '—'}</span>
                            {urg && (
                              <span
                                className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-semibold ${
                                  urg.kind === 'overdue'
                                    ? 'bg-red-100 text-red-700'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {urg.label}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatPesoDisplay(s.totalDue)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onNavigate(targetRoute, { search: s.accountNo })}
                            className="text-xs font-semibold text-blue-700 hover:underline"
                          >
                            Open →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right 4 Cols: Billing Pulse + My Workspaces */}
        <div className="xl:col-span-4 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Billing Pulse
            </h2>
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5">
                <span className="text-slate-600">Active Unpaid SOAs</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {metrics ? formatPesoDisplay(metrics.soaReadyTotal) : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5">
                <span className="text-slate-600">Disbursed / Liquidated</span>
                <span className="font-mono font-bold text-emerald-700 tabular-nums">
                  {metrics ? formatPesoDisplay(metrics.disbursedTotal) : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5">
                <span className="text-slate-600">Active Registered Accounts</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {metrics ? metrics.activeAccountCount.toLocaleString() : '—'}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              My Workspaces ({quickWorkspaces.length})
            </h2>
            <div className="divide-y divide-slate-100">
              {quickWorkspaces.map((ws) => (
                <button
                  key={ws.route}
                  type="button"
                  onClick={() => onNavigate(ws.route)}
                  className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-slate-50/70 rounded px-1.5 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">{ws.label}</div>
                    <div className="truncate text-[11px] text-slate-500">{ws.desc}</div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
