import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  CreditCard,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Info,
  Landmark,
  Receipt,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import {
  fetchBillingWorkspaceSnapshot,
  formatPesoDisplay,
  getCachedBillingSnapshot,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { PortalUser } from '../types/portal';
import { formatDisplayDate } from '../utils/billingUi';
import { fetchPortalGcashLedger } from '../services/gcashLedgerService';
import { buildRfpAgingDashboardSummary } from '../utils/rfpAging';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';
import { ExpPermissions, ExpRouteIntent } from './types';

interface ExpOperationsOverviewProps {
  user: PortalUser;
  dbConfig: DatabaseConfig;
  permissions: ExpPermissions;
  onNavigate: (intent: ExpRouteIntent) => void;
  onSnapshotLoaded?: (snapshot: BillingWorkspaceSnapshot) => void;
}

interface OperationalTaskItem {
  id: string;
  priority: 'high' | 'medium' | 'info';
  title: string;
  description: string;
  count: number;
  dateHint: string;
  actionLabel: string;
  intent: ExpRouteIntent;
}

interface RecentOperationalEvent {
  id: string;
  kind: 'bill' | 'online' | 'rfp' | 'cv';
  title: string;
  subtitle: string;
  dateLabel: string;
  amount?: string;
  intent: ExpRouteIntent;
}

function getFirstName(user: PortalUser): string {
  const full = (user.fullName || '').trim();
  if (!full) return user.username;
  return full.split(/\s+/)[0] || user.username;
}

function calcDaysOld(iso: string): number | null {
  if (!iso) return null;
  const t = Date.parse(`${iso}T00:00:00`);
  if (Number.isNaN(t)) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.floor((today - t) / 86400000));
}

export function ExpOperationsOverview({
  user,
  dbConfig,
  permissions,
  onNavigate,
  onSnapshotLoaded,
}: ExpOperationsOverviewProps) {
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () => !getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [error, setError] = useState<string | null>(null);
  const [gcashBalance, setGcashBalance] = useState<{ balance: number; dateIso: string } | null>(null);

  useEffect(() => {
    if (!permissions.canAccessGcash || !dbConfig.appsScriptUrl) return;
    let active = true;
    fetchPortalGcashLedger(dbConfig.appsScriptUrl)
      .then((ws) => {
        if (active) {
          setGcashBalance({
            balance: ws.currentBalance,
            dateIso: ws.dailySummary.length > 0 ? ws.dailySummary[0].dateIso : '',
          });
        }
      })
      .catch(() => {
        // Non-blocking
      });
    return () => {
      active = false;
    };
  }, [permissions.canAccessGcash, dbConfig.appsScriptUrl, snapshot?.loadedAt]);

  const loadSnapshot = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      setError(null);
      try {
        const data = await fetchBillingWorkspaceSnapshot(
          dbConfig,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          { forceRefresh }
        );
        setSnapshot(data);
        onSnapshotLoaded?.(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load operational workspace data.');
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig, onSnapshotLoaded]
  );

  useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  useEffect(() => {
    return subscribeBillingSnapshotUpdates((updated) => {
      setSnapshot(updated);
      onSnapshotLoaded?.(updated);
    });
  }, [onSnapshotLoaded]);

  const metrics = useMemo(() => {
    if (!snapshot) return null;

    // 1. Bills requiring verification (For_Process pending intake)
    const pendingIntake = snapshot.forProcessQueue || [];
    const intakeOldestIso = pendingIntake
      .map((r) => parseSheetDateToIso(r.dateSubmitted || r.rawAiDueDate))
      .filter(Boolean)
      .sort()[0];

    // 2. Active SOAs (verified bills)
    const activeSoas = (snapshot.soaAll || []).filter((s) => !s.isCancelled);
    const contestedSoas = activeSoas.filter((s) => s.isContested);

    // 3. Online Payment Queue & Paid Awaiting RFP
    const activeOnline = (snapshot.onlinePaymentRows || []).filter(
      (op) => !isMovedToChequeStatus(op.status)
    );
    const onlineToPay = activeOnline.filter(
      (op) =>
        !isOnlinePaymentRecordPaid(op) &&
        !(op.status || '').toLowerCase().includes('rfp created') &&
        !(op.status || '').toLowerCase().includes('contested') &&
        !(op.status || '').toLowerCase().includes('tagged as loss') &&
        !(op.status || '').toLowerCase().includes('deferred')
    );
    const activeRfpSoaIds = new Set(
      (snapshot.rfpAll || [])
        .filter((r) => !r.isCancelled && r.requestId)
        .map((r) => r.requestId.trim().toLowerCase())
    );
    const paidAwaitingRfp = activeOnline.filter((op) => {
      if (!isOnlinePaymentRecordPaid(op)) return false;
      const st = (op.status || '').toLowerCase();
      if (st.includes('rfp created') || st.includes('liquidated')) return false;
      if (op.soaId && activeRfpSoaIds.has(op.soaId.trim().toLowerCase())) return false;
      return true;
    });
    const paidAwaitingOldestIso = paidAwaitingRfp
      .map((op) => parseSheetDateToIso(op.paymentDate || op.dateAdded))
      .filter(Boolean)
      .sort()[0];

    // 4. RFPs Awaiting CV & Pending OR Encoding (grouped by unique Developer + RFP No)
    const activeRfpGroups = new Map<
      string,
      {
        rfpNo: string;
        rfpDateIso: string;
        hasCv: boolean;
        isOnlineLiq: boolean;
        isPaid: boolean;
        totalAmount: number;
        biller: string;
      }
    >();
    const cvOrRfpKeys = new Set(
      (snapshot.cvOrAll || [])
        .map((c) => `${(c.developer || '').trim().toUpperCase()}|${(c.rfpNo || '').trim().toLowerCase()}`)
        .filter((k) => !k.endsWith('|'))
    );
    const cvOrRfpNoSet = new Set(
      (snapshot.cvOrAll || []).map((c) => (c.rfpNo || '').trim().toLowerCase()).filter(Boolean)
    );

    for (const r of snapshot.rfpAll || []) {
      if (r.isCancelled || !r.rfpNo) continue;
      const devKey = (r.developer || '').trim().toUpperCase();
      const rfpLower = r.rfpNo.trim().toLowerCase();
      const key = `${devKey}|${rfpLower}`;
      const existing = activeRfpGroups.get(key) || {
        rfpNo: r.rfpNo.trim(),
        rfpDateIso: parseSheetDateToIso(r.rfpDate),
        hasCv: false,
        isOnlineLiq: Boolean(r.isOnlineLiquidation),
        isPaid: false,
        totalAmount: 0,
        biller: r.biller || '',
      };
      if ((r.cvNumber || '').trim()) existing.hasCv = true;
      if (r.isOnlineLiquidation) existing.isOnlineLiq = true;
      const st = (r.rfpStatus || '').toLowerCase();
      if (
        st.includes('paid') ||
        st.includes('liquidated') ||
        cvOrRfpKeys.has(key) ||
        cvOrRfpNoSet.has(rfpLower)
      ) {
        existing.isPaid = true;
      }
      existing.totalAmount += parseMoneyNumber(r.rfpAmount) ?? 0;
      activeRfpGroups.set(key, existing);
    }

    const rfpList = Array.from(activeRfpGroups.values());
    const rfpsAwaitingCv = rfpList.filter((g) => !g.hasCv && !g.isPaid);
    const rfpsAwaitingCvOldest = rfpsAwaitingCv
      .map((g) => g.rfpDateIso)
      .filter(Boolean)
      .sort()[0];

    const pendingOrEncoding = rfpList.filter((g) => !g.isOnlineLiq && g.hasCv && !g.isPaid);
    const pendingOrOldest = pendingOrEncoding
      .map((g) => g.rfpDateIso)
      .filter(Boolean)
      .sort()[0];

    const completedRfps = rfpList.filter((g) => g.isPaid || (g.isOnlineLiq && g.hasCv));

    // 5. Replenishment items requiring attention (Pending in Online_Replenishment)
    const pendingReplenishment = (snapshot.onlineReplenishmentRows || []).filter((rep) => {
      const st = (rep.replenishmentStatus || '').trim().toLowerCase();
      return !st.includes('replenished') && !st.includes('liquidated') && !st.includes('cancelled');
    });
    const replOldestIso = pendingReplenishment
      .map((r) => parseSheetDateToIso(r.rfpDate))
      .filter(Boolean)
      .sort()[0];

    // Build Recent Operational Activity (latest 6 operational events)
    const recentEvents: RecentOperationalEvent[] = [];
    for (const s of [...activeSoas].slice(-8).reverse()) {
      recentEvents.push({
        id: `soa-${s.rowIndex}`,
        kind: 'bill',
        title: `Bill verified · ${s.accountNo}`,
        subtitle: `${s.payee || 'Utility'} · ${s.month} ${s.year}`,
        dateLabel: s.dateCreated ? formatDisplayDate(s.dateCreated) : s.dueDate ? formatDisplayDate(s.dueDate) : 'Recent',
        amount: s.totalDue ? formatPesoDisplay(s.totalDue) : undefined,
        intent: { route: 'soa_directory', search: s.accountNo },
      });
      if (recentEvents.length >= 2) break;
    }
    for (const op of [...activeOnline].filter((o) => isOnlinePaymentRecordPaid(o)).slice(-4).reverse()) {
      recentEvents.push({
        id: `op-${op.rowIndex}`,
        kind: 'online',
        title: `Paid online · ${op.accountNo}`,
        subtitle: `${op.payee || 'Utility'} · ${op.month} ${op.year}`,
        dateLabel: op.paymentDate ? formatDisplayDate(op.paymentDate) : 'Recent',
        amount: formatPesoDisplay(op.actualAmountPaid || op.totalDue),
        intent: { route: 'online_desk', deskTab: 'for_rfp' },
      });
      if (recentEvents.length >= 4) break;
    }
    for (const g of rfpList.slice(-4).reverse()) {
      recentEvents.push({
        id: `rfp-${g.rfpNo}`,
        kind: g.hasCv ? 'cv' : 'rfp',
        title: g.hasCv ? `CV recorded · ${g.rfpNo}` : `RFP created · ${g.rfpNo}`,
        subtitle: g.biller || 'Disbursement batch',
        dateLabel: g.rfpDateIso ? formatDisplayDate(g.rfpDateIso) : 'Recent',
        amount: formatPesoDisplay(g.totalAmount.toFixed(2)),
        intent: { route: 'cv_releases', search: g.rfpNo, rfpTab: 'releasing' },
      });
      if (recentEvents.length >= 6) break;
    }

    const rfpAging = buildRfpAgingDashboardSummary(snapshot.rfpGroups || []);

    return {
      pendingIntakeCount: pendingIntake.length,
      intakeOldestIso,
      activeSoaCount: activeSoas.length,
      contestedCount: contestedSoas.length,
      onlineToPayCount: onlineToPay.length,
      paidAwaitingRfpCount: paidAwaitingRfp.length,
      paidAwaitingOldestIso,
      rfpsAwaitingCvCount: rfpsAwaitingCv.length,
      rfpsAwaitingCvOldest,
      pendingOrCount: pendingOrEncoding.length,
      pendingOrOldest,
      pendingReplenishmentCount: pendingReplenishment.length,
      replOldestIso,
      totalLossesCount: (snapshot.soaAll || []).filter((s) => !s.isCancelled && Boolean(s.isLoss)).length,
      totalLossesAmount: (snapshot.soaAll || [])
        .filter((s) => !s.isCancelled && Boolean(s.isLoss))
        .reduce((sum, s) => sum + (parseMoneyNumber(s.totalDue) ?? parseMoneyNumber(s.currentDue) ?? 0), 0),
      activeRfpCount: rfpList.length,
      completedRfpCount: completedRfps.length,
      rfpAging,
      recentEvents,
    };
  }, [snapshot]);

  const tasks = useMemo<OperationalTaskItem[]>(() => {
    if (!metrics) return [];
    const list: OperationalTaskItem[] = [];

    if (permissions.canAccessSoa && metrics.pendingIntakeCount > 0) {
      const days = calcDaysOld(metrics.intakeOldestIso || '');
      list.push({
        id: 'task-intake',
        priority: 'high',
        title: `${metrics.pendingIntakeCount} bill${metrics.pendingIntakeCount === 1 ? '' : 's'} require verification`,
        description: 'Submitted utility bills waiting in Bill Intake for OCR review and SOA encoding.',
        count: metrics.pendingIntakeCount,
        dateHint: metrics.intakeOldestIso
          ? `Oldest: ${formatDisplayDate(metrics.intakeOldestIso)}${days !== null ? ` (${days}d)` : ''}`
          : 'Ready for review',
        actionLabel: 'Review Intake',
        intent: { route: 'bill_intake' },
      });
    }

    if (permissions.canAccessCreateRfp && metrics.paidAwaitingRfpCount > 0) {
      const days = calcDaysOld(metrics.paidAwaitingOldestIso || '');
      list.push({
        id: 'task-online-rfp',
        priority: 'high',
        title: `${metrics.paidAwaitingRfpCount} online payment${metrics.paidAwaitingRfpCount === 1 ? '' : 's'} awaiting RFP`,
        description: 'Already paid online — create liquidation RFP to initiate fund replenishment.',
        count: metrics.paidAwaitingRfpCount,
        dateHint: metrics.paidAwaitingOldestIso
          ? `Oldest paid: ${formatDisplayDate(metrics.paidAwaitingOldestIso)}${days !== null ? ` (${days}d)` : ''}`
          : 'Awaiting RFP',
        actionLabel: 'Create RFP',
        intent: { route: 'create_rfp', rfpTab: 'create' },
      });
    }

    if (permissions.canAccessCvReleases && metrics.rfpsAwaitingCvCount > 0) {
      const days = calcDaysOld(metrics.rfpsAwaitingCvOldest || '');
      list.push({
        id: 'task-cv',
        priority: 'medium',
        title: `${metrics.rfpsAwaitingCvCount} RFP${metrics.rfpsAwaitingCvCount === 1 ? '' : 's'} awaiting CV`,
        description: 'Created RFPs waiting for Check Voucher number and release date.',
        count: metrics.rfpsAwaitingCvCount,
        dateHint: metrics.rfpsAwaitingCvOldest
          ? `Oldest RFP: ${formatDisplayDate(metrics.rfpsAwaitingCvOldest)}${days !== null ? ` (${days}d)` : ''}`
          : 'Pending CV',
        actionLabel: 'Record CV',
        intent: { route: 'cv_releases', rfpTab: 'releasing' },
      });
    }

    if (permissions.canAccessRfpOr && metrics.pendingOrCount > 0) {
      const days = calcDaysOld(metrics.pendingOrOldest || '');
      list.push({
        id: 'task-or',
        priority: 'medium',
        title: `${metrics.pendingOrCount} cheque RFP${metrics.pendingOrCount === 1 ? '' : 's'} pending OR encoding`,
        description: 'Cheque released — encode Official Receipt details to close payment.',
        count: metrics.pendingOrCount,
        dateHint: metrics.pendingOrOldest
          ? `Oldest: ${formatDisplayDate(metrics.pendingOrOldest)}${days !== null ? ` (${days}d)` : ''}`
          : 'Awaiting OR',
        actionLabel: 'Encode OR',
        intent: { route: 'cv_releases', rfpTab: 'or_register' },
      });
    }

    if (
      (permissions.canViewDeskLiquidation || permissions.canViewReplenishment) &&
      metrics.pendingReplenishmentCount > 0
    ) {
      const days = calcDaysOld(metrics.replOldestIso || '');
      list.push({
        id: 'task-replenishment',
        priority: 'info',
        title: `${metrics.pendingReplenishmentCount} replenishment item${metrics.pendingReplenishmentCount === 1 ? '' : 's'} require attention`,
        description: 'Track GL milestones and confirm fund replenishment credit dates.',
        count: metrics.pendingReplenishmentCount,
        dateHint: metrics.replOldestIso
          ? `Expected: ${formatDisplayDate(metrics.replOldestIso)}${days !== null ? ` (${days}d)` : ''}`
          : 'Pending liquidation',
        actionLabel: 'Open Tracker',
        intent: permissions.canAccessOnlineDesk
          ? { route: 'online_desk', deskTab: 'liquidation_gl' }
          : { route: 'cv_releases', rfpTab: 'replenishment' },
      });
    }

    return list;
  }, [metrics, permissions]);

  const quickActions = useMemo(() => {
    const items: Array<{
      id: string;
      label: string;
      caption: string;
      icon: typeof FilePlus2;
      intent: ExpRouteIntent;
    }> = [];

    if (permissions.canAccessSoa) {
      items.push({
        id: 'qa-intake',
        label: 'New Bill Intake',
        caption: 'Verify OCR & encode SOA',
        icon: FilePlus2,
        intent: { route: 'bill_intake' },
      });
    }
    if (permissions.canAccessOnlinePayment) {
      items.push({
        id: 'qa-queue-online',
        label: 'Queue for Online Pay',
        caption: 'Stage SOAs for online payment',
        icon: CreditCard,
        intent: { route: 'online_pay' },
      });
    }
    if (permissions.canAccessOnlineDesk && permissions.canViewDeskToPay) {
      items.push({
        id: 'qa-mark-paid',
        label: 'Mark Paid (Online)',
        caption: 'Pay queued bills in Desk',
        icon: Wallet,
        intent: { route: 'online_desk', deskTab: 'to_pay' },
      });
    }
    if (permissions.canAccessCreateRfp) {
      items.push({
        id: 'qa-create-rfp',
        label: 'Create RFP',
        caption: 'Batch SOAs or online bills',
        icon: FileSpreadsheet,
        intent: { route: 'create_rfp', rfpTab: 'create' },
      });
    }
    if (permissions.canAccessCvReleases) {
      items.push({
        id: 'qa-record-cv',
        label: 'Record CV',
        caption: 'Log CV, cheque & ORs',
        icon: Landmark,
        intent: { route: 'cv_releases', rfpTab: 'releasing' },
      });
    }
    if (permissions.canAccessReports) {
      items.push({
        id: 'qa-report',
        label: 'Generate Report',
        caption: 'Ledgers, CV & Online reports',
        icon: BarChart3,
        intent: { route: 'reports' },
      });
    }
    return items;
  }, [permissions]);

  const todayDisplay = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
    []
  );

  return (
    <div className="space-y-5">
      {/* Greeting & Refresh Strip */}
      <div className="exp-card flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-xl">
            Welcome back, {getFirstName(user)}
          </h1>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 sm:text-sm">
            Here is your operational summary and pending work across utility bill processing.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <Clock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            {todayDisplay}
          </span>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => void loadSnapshot(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void loadSnapshot(true)}
            className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
          >
            Retry
          </button>
        </div>
      )}

      {/* 1. Operational Summary KPI Cards */}
      <section aria-label="Operational Summary">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            {
              label: 'Bills for Verification',
              value: metrics ? metrics.pendingIntakeCount : '—',
              hint: 'Pending in Bill Intake',
              icon: FileText,
              iconWrap: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-400',
              enabled: permissions.canAccessSoa,
              intent: { route: 'bill_intake' } as ExpRouteIntent,
            },
            {
              label: 'Payments Awaiting RFP',
              value: metrics ? metrics.paidAwaitingRfpCount : '—',
              hint: 'Paid online, no RFP yet',
              icon: CreditCard,
              iconWrap: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400',
              enabled: permissions.canAccessCreateRfp,
              intent: { route: 'create_rfp', rfpTab: 'create' } as ExpRouteIntent,
            },
            {
              label: 'RFPs Awaiting CV',
              value: metrics ? metrics.rfpsAwaitingCvCount : '—',
              hint: 'Pending Check Voucher',
              icon: FileSpreadsheet,
              iconWrap: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-400',
              enabled: permissions.canAccessCvReleases,
              intent: { route: 'cv_releases', rfpTab: 'releasing' } as ExpRouteIntent,
            },
            {
              label: 'Pending OR Encoding',
              value: metrics ? metrics.pendingOrCount : '—',
              hint: 'Cheque released, no OR',
              icon: Receipt,
              iconWrap: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400',
              enabled: permissions.canAccessRfpOr,
              intent: { route: 'cv_releases', rfpTab: 'or_register' } as ExpRouteIntent,
            },
            {
              label: 'Replenishment Attention',
              value: metrics ? metrics.pendingReplenishmentCount : '—',
              hint: 'Pending liquidation / GL',
              icon: Wallet,
              iconWrap: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400',
              enabled: permissions.canAccessOnlineDesk || permissions.canViewReplenishment,
              intent: (permissions.canAccessOnlineDesk
                ? { route: 'online_desk', deskTab: 'liquidation_gl' }
                : { route: 'cv_releases', rfpTab: 'replenishment' }) as ExpRouteIntent,
            },
            ...(permissions.canAccessGcash
              ? [
                  {
                    label: 'GCash Balance',
                    value: gcashBalance ? formatPesoDisplay(gcashBalance.balance) : '—',
                    hint: gcashBalance?.dateIso
                      ? `As of ${formatDisplayDate(gcashBalance.dateIso)}`
                      : 'Running balance ledger',
                    icon: Wallet,
                    iconWrap: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-400',
                    enabled: true,
                    intent: { route: 'gcash_ledger' } as ExpRouteIntent,
                  },
                ]
              : []),
            ...(permissions.canViewLosses
              ? [
                  {
                    label: 'Online Losses',
                    value: metrics ? formatPesoDisplay(metrics.totalLossesAmount) : '—',
                    hint: metrics
                      ? `${metrics.totalLossesCount} tagged / manual SOA${metrics.totalLossesCount === 1 ? '' : 's'}`
                      : 'Reversible loss log',
                    icon: AlertTriangle,
                    iconWrap: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400',
                    enabled: permissions.canAccessOnlinePayment,
                    intent: { route: 'online_pay' } as ExpRouteIntent,
                  },
                ]
              : []),
          ].map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.label}
                type="button"
                disabled={!card.enabled}
                onClick={() => card.enabled && onNavigate(card.intent)}
                className="exp-card group flex items-start justify-between gap-3 p-4 text-left transition-colors hover:border-blue-300 disabled:cursor-default disabled:opacity-60 dark:hover:border-blue-700/70"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    {card.label}
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-slate-900 tabular-nums dark:text-slate-100">
                    {isLoading && !metrics ? '…' : card.value}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {card.hint}
                  </div>
                </div>
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${card.iconWrap}`}
                >
                  <Icon className="h-4.5 w-4.5" />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. My Tasks + Quick Actions */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* My Tasks */}
        <section className="exp-card lg:col-span-7 flex flex-col">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700/80">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-blue-700 dark:text-blue-400" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">My Tasks</h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {tasks.length}
              </span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Prioritized operational queues
            </span>
          </div>

          <div className="divide-y divide-slate-200/80 p-2 dark:divide-slate-800">
            {isLoading && !metrics ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Loading operational tasks…
              </div>
            ) : tasks.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center">
                <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  All caught up
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No urgent pending items in your permitted operational queues.
                </p>
              </div>
            ) : (
              tasks.map((task) => {
                const prioBadge =
                  task.priority === 'high'
                    ? {
                        cls: 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300',
                        icon: AlertTriangle,
                        text: 'High',
                      }
                    : task.priority === 'medium'
                    ? {
                        cls: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300',
                        icon: Clock,
                        text: 'Medium',
                      }
                    : {
                        cls: 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-blue-300',
                        icon: Info,
                        text: 'Info',
                      };
                const PrioIcon = prioBadge.icon;
                return (
                  <div
                    key={task.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${prioBadge.cls}`}
                        >
                          <PrioIcon className="h-3 w-3" />
                          {prioBadge.text}
                        </span>
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 sm:text-[13px]">
                          {task.title}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        {task.description}
                      </p>
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {task.dateHint}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate(task.intent)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                    >
                      {task.actionLabel}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Quick Actions */}
        <section className="exp-card lg:col-span-5 flex flex-col">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700/80">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Quick Actions</h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Permitted operations
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 p-3.5 sm:grid-cols-3 lg:grid-cols-2">
            {quickActions.map((qa) => {
              const Icon = qa.icon;
              return (
                <button
                  key={qa.id}
                  type="button"
                  onClick={() => onNavigate(qa.intent)}
                  className="exp-card-subtle group flex flex-col items-start gap-2 p-3 text-left transition-colors hover:border-blue-300 hover:bg-blue-50/40 dark:hover:border-blue-700/70 dark:hover:bg-blue-950/30"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-700 transition-colors group-hover:bg-blue-700 group-hover:text-white dark:bg-blue-950/60 dark:text-blue-400 dark:group-hover:bg-blue-600 dark:group-hover:text-white">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {qa.label}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {qa.caption}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* 2.5 RFP Aging Breakdown & Oldest Open RFPs */}
      {permissions.canAccessCvReleases && metrics && (
        <section className="exp-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-blue-700 dark:text-blue-400" />
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  RFP Aging
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Open RFPs by age — Pending CV (since RFP Date) &amp; Cheque Released (since CV Received / Date)
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate({ route: 'cv_releases', rfpTab: 'releasing' })}
              className="text-xs font-semibold text-blue-700 hover:underline dark:text-blue-400"
            >
              Open RFP Directory →
            </button>
          </div>

          <div className="mt-3.5 grid grid-cols-1 gap-3.5 lg:grid-cols-12">
            {/* Stage Aging Breakdowns (Pending CV + Awaiting OR) */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-7">
              {[
                {
                  title: 'Pending CV',
                  subtitle: 'Days since RFP Date',
                  data: metrics.rfpAging.pendingCv,
                },
                {
                  title: 'Cheque Released · Awaiting OR',
                  subtitle: 'Days since CV Received / Date',
                  data: metrics.rfpAging.awaitingOr,
                },
              ].map((panel) => (
                <div key={panel.title} className="exp-card-subtle p-3.5 flex flex-col justify-between gap-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        {panel.title}
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                        {panel.subtitle}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-sm font-bold text-slate-900 tabular-nums dark:text-slate-100">
                        {panel.data.totalCount} RFP{panel.data.totalCount === 1 ? '' : 's'}
                      </div>
                      <div className="font-mono text-[10.5px] text-slate-500 tabular-nums dark:text-slate-400">
                        {formatPesoDisplay(panel.data.totalAmount.toFixed(2))}
                        {panel.data.totalCount > 0 ? ` · max ${panel.data.oldestDays}d` : ''}
                      </div>
                    </div>
                  </div>

                  {/* Stacked Proportion Bar */}
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700/70">
                    {panel.data.totalCount > 0 &&
                      panel.data.buckets.map((b) =>
                        b.count > 0 ? (
                          <div
                            key={b.key}
                            style={{ width: `${(b.count / panel.data.totalCount) * 100}%` }}
                            className={b.barClass}
                            title={`${b.label}: ${b.count} RFP(s) · ${formatPesoDisplay(b.amount.toFixed(2))}`}
                          />
                        ) : null
                      )}
                  </div>

                  {/* 4 Buckets Grid */}
                  <div className="grid grid-cols-4 gap-1.5 text-center">
                    {panel.data.buckets.map((b) => (
                      <div
                        key={b.key}
                        className="rounded border border-slate-200/80 bg-white/80 px-1.5 py-1 dark:border-slate-700/70 dark:bg-slate-900/40"
                      >
                        <div className={`text-[10px] font-bold ${b.textClass}`}>{b.label}</div>
                        <div className="font-mono text-xs font-bold text-slate-900 tabular-nums dark:text-slate-100">
                          {b.count}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Oldest Open RFPs List */}
            <div className="exp-card-subtle lg:col-span-5 flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-200/80 px-3 py-2 dark:border-slate-700/70">
                <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Oldest Open RFPs
                </span>
                <span className="font-mono text-[10px] text-slate-500 tabular-nums dark:text-slate-400">
                  {metrics.rfpAging.allOpen.totalCount} open · max {metrics.rfpAging.allOpen.oldestDays}d
                </span>
              </div>
              <div className="divide-y divide-slate-200/70 p-1.5 dark:divide-slate-800">
                {metrics.rfpAging.oldestOpen.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    All active RFPs are settled.
                  </div>
                ) : (
                  metrics.rfpAging.oldestOpen.map(({ group, aging }) => (
                    <button
                      key={group.groupKey}
                      type="button"
                      onClick={() =>
                        onNavigate({
                          route: 'cv_releases',
                          search: group.rfpNo,
                          rfpTab: 'releasing',
                        })
                      }
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-slate-100/80 dark:hover:bg-slate-800/60"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.2 font-mono text-[10px] font-bold tabular-nums ${aging.badgeClass}`}
                          >
                            {aging.label}
                          </span>
                          <span className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {group.rfpNo}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-slate-500 dark:text-slate-400">
                          {group.developer} · {group.billerSummary} · {group.stage}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        {formatPesoDisplay(String(group.totalAmount))}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 3. Processing Lifecycle + Recent Operational Activity */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Processing Lifecycle */}
        <section className="exp-card lg:col-span-7 p-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Processing Lifecycle
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                End-to-end bill progression across operational stages
              </p>
            </div>
          </div>

          <ol className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            {[
              {
                step: 1,
                label: 'Bill Received',
                count: metrics ? metrics.pendingIntakeCount : '—',
                sub: 'Intake Queue',
                enabled: permissions.canAccessSoa,
                intent: { route: 'bill_intake' } as ExpRouteIntent,
              },
              {
                step: 2,
                label: 'Verified (SOA)',
                count: metrics ? metrics.activeSoaCount : '—',
                sub: metrics && metrics.contestedCount > 0 ? `${metrics.contestedCount} contested` : 'Active SOAs',
                enabled: permissions.canAccessSoaDirectory,
                intent: { route: 'soa_directory' } as ExpRouteIntent,
              },
              {
                step: 3,
                label: 'Online Queue',
                count: metrics ? metrics.onlineToPayCount : '—',
                sub: 'To Pay Online',
                enabled: permissions.canAccessOnlineDesk || permissions.canAccessOnlinePayment,
                intent: (permissions.canAccessOnlineDesk
                  ? { route: 'online_desk', deskTab: 'to_pay' }
                  : { route: 'online_pay' }) as ExpRouteIntent,
              },
              {
                step: 4,
                label: 'RFP Created',
                count: metrics ? metrics.activeRfpCount : '—',
                sub: 'Active RFPs',
                enabled: permissions.canAccessCvReleases || permissions.canAccessCreateRfp,
                intent: { route: 'cv_releases', rfpTab: 'releasing' } as ExpRouteIntent,
              },
              {
                step: 5,
                label: 'Completed',
                count: metrics ? metrics.completedRfpCount : '—',
                sub: 'Paid / Liquidated',
                enabled: permissions.canAccessCvReleases,
                intent: { route: 'cv_releases', rfpTab: 'or_register' } as ExpRouteIntent,
              },
            ].map((stage) => (
              <li key={stage.step}>
                <button
                  type="button"
                  disabled={!stage.enabled}
                  onClick={() => stage.enabled && onNavigate(stage.intent)}
                  className="exp-card-subtle flex h-full w-full flex-col items-start justify-between gap-2 p-3 text-left transition-colors hover:border-blue-300 disabled:cursor-default dark:hover:border-blue-700/70"
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-700 font-mono text-[10px] font-bold text-white dark:bg-blue-600">
                      {stage.step}
                    </span>
                    <span className="font-mono text-base font-bold text-slate-900 tabular-nums dark:text-slate-100">
                      {stage.count}
                    </span>
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {stage.label}
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      {stage.sub}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ol>
        </section>

        {/* Recent Operational Activity */}
        <section className="exp-card lg:col-span-5 flex flex-col">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700/80">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Recent Activity
            </h2>
            {permissions.canAccessSoaDirectory && (
              <button
                type="button"
                onClick={() => onNavigate({ route: 'soa_directory' })}
                className="text-xs font-semibold text-blue-700 hover:underline dark:text-blue-400"
              >
                View Directory →
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-200/80 p-2 dark:divide-slate-800">
            {!metrics || metrics.recentEvents.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                {isLoading ? 'Loading recent activity…' : 'No recent operational activity yet.'}
              </div>
            ) : (
              metrics.recentEvents.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onNavigate(ev.intent)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {ev.title}
                    </div>
                    <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {ev.subtitle}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    {ev.amount && (
                      <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                        {ev.amount}
                      </div>
                    )}
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      {ev.dateLabel}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
