import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  Home,
  Landmark,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wallet,
  XCircle,
} from 'lucide-react';
import { ApprovalRequestRecord } from '../types/approval';
import { DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import {
  approveAndExecuteRequest,
  parseApprovalDiffs,
  resolveApprovalRequestStatus,
} from '../services/approvalService';
import {
  fetchDeskApprovalRequests,
  PortalNotificationItem,
} from '../services/notificationService';
import { fetchDeskGcashLedger } from '../services/gcashLedgerService';
import { formatPesoDisplay } from '../services/billingService';
import { formatDisplayDate } from '../utils/billingUi';
import { NotificationBellDropdown } from '../components/NotificationBellDropdown';
import { GcashLedgerView } from '../components/GcashLedgerView';

export type ExecutiveHubView = 'hub' | 'desk' | 'approvals' | 'gcash';

interface ExecutiveDeskHubProps {
  appsScriptUrl: string;
  token: string;
  picName: string;
  canApprovals?: boolean;
  view: Exclude<ExecutiveHubView, 'desk'>;
  onSelectView: (view: ExecutiveHubView) => void;
  onJumpToDeskTab?: (tab: 'to_pay' | 'for_rfp' | 'liquidation_gl' | 'losses') => void;
  onOpenDeepLink: (deepLink: string, item: PortalNotificationItem) => void;
  showMobileView: boolean;
  onSetLayoutMode: (mode: 'desktop' | 'mobile') => void;
  deskBadges: {
    toPayCount: number;
    forRfpCount: number;
    liqPendingCount: number;
  };
  kpiSummary?: {
    toPayTotal: number;
    toPayCount: number;
    forRfpTotal: number;
    forRfpCount: number;
    forLiqTotal: number;
    forLiqCount: number;
    lossesTotal: number;
    lossesCount: number;
  };
}

export function ExecutiveDeskHub({
  appsScriptUrl,
  token,
  picName,
  canApprovals = true,
  view,
  onSelectView,
  onJumpToDeskTab,
  onOpenDeepLink,
  showMobileView,
  onSetLayoutMode,
  deskBadges,
  kpiSummary,
}: ExecutiveDeskHubProps) {
  const [approvals, setApprovals] = useState<ApprovalRequestRecord[]>([]);
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [gcashSnap, setGcashSnap] = useState<{ balance: number; dateIso: string } | null>(null);
  const [apprTab, setApprTab] = useState<'pending' | 'history'>('pending');
  const [remarksById, setRemarksById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const loadApprovals = useCallback(async () => {
    if (!appsScriptUrl || !token || !canApprovals) return;
    setLoadingApprovals(true);
    try {
      const list = await fetchDeskApprovalRequests(appsScriptUrl, token);
      setApprovals(list);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to load approval requests.',
      });
    } finally {
      setLoadingApprovals(false);
    }
  }, [appsScriptUrl, token, canApprovals]);

  useEffect(() => {
    if (canApprovals) void loadApprovals();
  }, [loadApprovals, canApprovals]);

  useEffect(() => {
    if (!appsScriptUrl || !token || view !== 'hub') return;
    if (gcashSnap !== null) return;
    let active = true;
    fetchDeskGcashLedger(appsScriptUrl, token)
      .then((ws) => {
        if (active) {
          setGcashSnap({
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
  }, [appsScriptUrl, token, view, gcashSnap]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'Pending'),
    [approvals]
  );
  const historyApprovals = useMemo(
    () => approvals.filter((a) => a.status !== 'Pending'),
    [approvals]
  );

  const reviewerActor = `PIC:${picName}`;

  const dbConfig = useMemo(
    () => ({
      mode: 'apps_script' as const,
      appsScriptUrl,
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      usersSheetName: 'Users',
    }),
    [appsScriptUrl]
  );

  const handleApprove = async (req: ApprovalRequestRecord) => {
    setBusyId(req.approvalId);
    setNotice(null);
    try {
      await approveAndExecuteRequest(
        dbConfig,
        req,
        reviewerActor,
        (remarksById[req.approvalId] || '').trim()
      );
      setNotice({
        tone: 'success',
        text: `Approved & executed ${req.approvalId} (${req.targetLabel}).`,
      });
      await loadApprovals();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to approve request.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (req: ApprovalRequestRecord) => {
    setBusyId(req.approvalId);
    setNotice(null);
    try {
      await resolveApprovalRequestStatus(dbConfig, {
        approvalId: req.approvalId,
        status: 'Rejected',
        reviewedBy: reviewerActor,
        reviewerRemarks: (remarksById[req.approvalId] || '').trim() || 'Rejected via Executive Desk',
      });
      setNotice({
        tone: 'success',
        text: `Rejected ${req.approvalId} (${req.targetLabel}).`,
      });
      await loadApprovals();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to reject request.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const isMobilePreviewFrame =
    showMobileView && typeof window !== 'undefined' && window.innerWidth >= 768;

  const [previewScale, setPreviewScale] = useState(1);
  useEffect(() => {
    if (!isMobilePreviewFrame) {
      setPreviewScale(1);
      return;
    }
    const recompute = () => {
      const availH = Math.max(480, window.innerHeight - 96);
      setPreviewScale(Math.min(1, Number((availH / 856).toFixed(3))));
    };
    recompute();
    window.addEventListener('resize', recompute);
    return () => window.removeEventListener('resize', recompute);
  }, [isMobilePreviewFrame]);

  const content = (
    <div
      className={
        isMobilePreviewFrame
          ? 'relative flex h-[844px] w-[390px] flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#14171C] dark:text-slate-100'
          : 'flex min-h-[100dvh] flex-col overflow-x-hidden bg-slate-50 text-slate-900 dark:bg-[#14171C] dark:text-slate-100'
      }
    >
      {/* Shared Top Bar */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-[#1C222A]/95">
        <div
          className={`mx-auto flex items-center justify-between gap-2 px-3 py-2.5 ${
            showMobileView ? 'max-w-md' : view === 'gcash' ? 'max-w-7xl px-4 py-3' : 'max-w-4xl px-4 py-3'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {view !== 'hub' ? (
              <button
                type="button"
                onClick={() => onSelectView('hub')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Hub
              </button>
            ) : (
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-700 text-white">
                <Home className="h-4 w-4" />
              </span>
            )}
            <div className="min-w-0">
              <div className="truncate text-sm font-bold">
                {view === 'hub'
                  ? canApprovals
                    ? 'Executive Hub'
                    : 'PIC Overview Hub'
                  : view === 'approvals'
                  ? 'Approvals Queue'
                  : 'GCash (View Only)'}
              </div>
              <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">
                {picName} · {canApprovals ? 'Executive Desk' : 'Full PIC'}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isMobilePreviewFrame && (
              <div
                className="hidden items-center rounded-md border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-700 dark:bg-slate-800/80 md:inline-flex"
                role="group"
                aria-label="Layout view mode"
              >
                <button
                  type="button"
                  onClick={() => onSetLayoutMode('desktop')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    !showMobileView
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                  title="Desktop layout"
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>Desktop</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSetLayoutMode('mobile')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    showMobileView
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                  title="Mobile touch layout"
                >
                  <Smartphone className="h-3.5 w-3.5" />
                  <span>Mobile</span>
                </button>
              </div>
            )}
            {view === 'approvals' && (
              <button
                type="button"
                onClick={() => void loadApprovals()}
                disabled={loadingApprovals}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                title="Refresh approvals"
              >
                <RefreshCw className={`h-4 w-4 ${loadingApprovals ? 'animate-spin' : ''}`} />
              </button>
            )}
            <NotificationBellDropdown
              appsScriptUrl={appsScriptUrl}
              identity={{ mode: 'desk', token }}
              onOpenDeepLink={onOpenDeepLink}
              compact={showMobileView}
            />
          </div>
        </div>
      </header>

      <main
        className={`mx-auto w-full min-h-0 flex-1 overflow-x-hidden [scrollbar-width:thin] ${
          isMobilePreviewFrame
            ? 'max-w-md overflow-y-auto px-3 py-3'
            : showMobileView
            ? 'max-w-md px-3 py-3 pb-24'
            : view === 'gcash'
            ? 'max-w-7xl px-4 py-5'
            : 'max-w-4xl px-4 py-5'
        }`}
      >
        {view === 'hub' && (
          <div className={showMobileView ? 'space-y-3' : 'space-y-4'}>
            {/* 5 Live Financial Snapshot Cards */}
            {kpiSummary && (
              <div
                className={`grid gap-2 ${
                  showMobileView ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-5'
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    onJumpToDeskTab ? onJumpToDeskTab('to_pay') : onSelectView('desk')
                  }
                  className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-2.5 text-left transition-all hover:border-indigo-400 active:scale-[0.99] dark:border-indigo-800/70 dark:bg-indigo-950/30"
                >
                  <div className="text-[9.5px] font-bold uppercase tracking-wide text-indigo-800 dark:text-indigo-300">
                    To Pay ({kpiSummary.toPayCount})
                  </div>
                  <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-indigo-950 dark:text-white">
                    {formatPesoDisplay(kpiSummary.toPayTotal)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onJumpToDeskTab ? onJumpToDeskTab('for_rfp') : onSelectView('desk')
                  }
                  className="rounded-xl border border-blue-200 bg-blue-50/70 p-2.5 text-left transition-all hover:border-blue-400 active:scale-[0.99] dark:border-blue-800/70 dark:bg-blue-950/30"
                >
                  <div className="text-[9.5px] font-bold uppercase tracking-wide text-blue-800 dark:text-blue-300">
                    For RFP ({kpiSummary.forRfpCount})
                  </div>
                  <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-blue-950 dark:text-white">
                    {formatPesoDisplay(kpiSummary.forRfpTotal)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onJumpToDeskTab ? onJumpToDeskTab('liquidation_gl') : onSelectView('desk')
                  }
                  className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-left transition-all hover:border-amber-400 active:scale-[0.99] dark:border-amber-800/70 dark:bg-amber-950/30"
                >
                  <div className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                    <Landmark className="h-3 w-3" />
                    Liquidation ({kpiSummary.forLiqCount})
                  </div>
                  <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-amber-950 dark:text-white">
                    {formatPesoDisplay(kpiSummary.forLiqTotal)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onJumpToDeskTab ? onJumpToDeskTab('losses') : onSelectView('desk')
                  }
                  className="rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 text-left transition-all hover:border-rose-400 active:scale-[0.99] dark:border-rose-800/70 dark:bg-rose-950/30"
                >
                  <div className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-wide text-rose-800 dark:text-rose-300">
                    <AlertOctagon className="h-3 w-3" />
                    Losses ({kpiSummary.lossesCount})
                  </div>
                  <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-rose-950 dark:text-white">
                    {formatPesoDisplay(kpiSummary.lossesTotal)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onSelectView('gcash')}
                  className={`rounded-xl border border-sky-200 bg-sky-50/80 p-2.5 text-left transition-all hover:border-sky-400 active:scale-[0.99] dark:border-sky-800/70 dark:bg-sky-950/30 ${
                    showMobileView ? 'col-span-2 flex items-center justify-between' : ''
                  }`}
                >
                  <div>
                    <div className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-wide text-sky-800 dark:text-sky-300">
                      <Wallet className="h-3 w-3" />
                      GCash Balance
                    </div>
                    <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-sky-950 dark:text-white">
                      {gcashSnap ? formatPesoDisplay(gcashSnap.balance) : '—'}
                    </div>
                  </div>
                  {showMobileView && gcashSnap?.dateIso && (
                    <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800 dark:bg-slate-800 dark:text-sky-300">
                      {formatDisplayDate(gcashSnap.dateIso)}
                    </span>
                  )}
                </button>
              </div>
            )}

            {/* Workspace Launchers (Desktop: full launcher cards; Mobile: 5 KPI cards above ARE the direct launchers, plus Approvals card for Executive Desk) */}
            {!showMobileView ? (
              <>
                <div>
                  <h1 className="text-base font-bold">Select Workspace</h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {canApprovals
                      ? 'Switch between Online Payment Desk, Approvals, and GCash anytime.'
                      : 'Switch between Online Payment Desk and GCash Ledger anytime.'}
                  </p>
                </div>

                <div
                  className={`grid ${
                    canApprovals
                      ? 'grid-cols-1 gap-3 sm:grid-cols-3'
                      : 'grid-cols-1 gap-3 sm:grid-cols-2'
                  }`}
                >
                  {/* Card 1: Online Payment Desk */}
                  <button
                    type="button"
                    onClick={() => onSelectView('desk')}
                    className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs transition-all hover:border-blue-400 hover:shadow-md active:scale-[0.99] dark:border-slate-700 dark:bg-[#222932]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                        <CreditCard className="h-5 w-5" />
                      </span>
                      {deskBadges.toPayCount > 0 && (
                        <span className="rounded-full bg-rose-100 px-2.5 py-0.5 font-mono text-xs font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          {deskBadges.toPayCount} To Pay
                        </span>
                      )}
                    </div>
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        Online Payment Desk
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        To Pay, For RFP ({deskBadges.forRfpCount}), Liquidation ({deskBadges.liqPendingCount}), &amp; Borrowed.
                      </p>
                    </div>
                  </button>

                  {/* Card 2: Approvals (Executive Desk only) */}
                  {canApprovals && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectView('approvals');
                        void loadApprovals();
                      }}
                      className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs transition-all hover:border-indigo-400 hover:shadow-md active:scale-[0.99] dark:border-slate-700 dark:bg-[#222932]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                          <ShieldCheck className="h-5 w-5" />
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-bold ${
                            pendingApprovals.length > 0
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          }`}
                        >
                          {pendingApprovals.length} Pending
                        </span>
                      </div>
                      <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white">Approvals</div>
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          Review SOA edits, RFP changes, transfers, and cancellations in real time.
                        </p>
                      </div>
                    </button>
                  )}

                  {/* Card 3: GCash (View Only) */}
                  <button
                    type="button"
                    onClick={() => onSelectView('gcash')}
                    className="flex flex-col justify-between gap-4 rounded-2xl border border-sky-200 bg-white p-4 text-left shadow-xs transition-all hover:border-sky-400 hover:shadow-md active:scale-[0.99] dark:border-sky-800/70 dark:bg-[#222932]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300">
                        <Wallet className="h-5 w-5" />
                      </span>
                      <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-700 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                        View Only
                      </span>
                    </div>
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        GCash Ledger
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Live running balance, inward credits, and auto-extracted Online Desk debits.
                      </p>
                    </div>
                  </button>
                </div>
              </>
            ) : (
              /* Mobile Hub: 5 KPI Cards above jump directly to To Pay / For RFP / Liquidation / Losses / GCash; show Approvals card cleanly below (zero scroll) */
              <div className="space-y-2.5">
                {canApprovals && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectView('approvals');
                      void loadApprovals();
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-white p-3.5 text-left shadow-xs transition-all hover:border-indigo-400 active:scale-[0.99] dark:border-indigo-800/70 dark:bg-[#222932]"
                  >
                    <div className="flex items-center gap-3">
                      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                        <ShieldCheck className="h-5 w-5" />
                      </span>
                      <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white">
                          Approvals Queue
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Review SOA edits, RFP changes &amp; cancellations
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 font-mono text-xs font-bold ${
                        pendingApprovals.length > 0
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      }`}
                    >
                      {pendingApprovals.length}
                    </span>
                  </button>
                )}
                <p className="px-1 text-center text-[11px] text-slate-400 dark:text-slate-500">
                  Tap any card above to open that workspace directly.
                </p>
              </div>
            )}
          </div>
        )}

        {view === 'approvals' && (
          <div className="space-y-3">
            {notice && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  notice.tone === 'success'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {notice.text}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setApprTab('pending')}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                  apprTab === 'pending'
                    ? 'bg-blue-700 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                Pending ({pendingApprovals.length})
              </button>
              <button
                type="button"
                onClick={() => setApprTab('history')}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                  apprTab === 'history'
                    ? 'bg-blue-700 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                History ({historyApprovals.length})
              </button>
            </div>

            {(apprTab === 'pending' ? pendingApprovals : historyApprovals).length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-[#222932] dark:text-slate-400">
                {loadingApprovals
                  ? 'Loading approval requests…'
                  : apprTab === 'pending'
                  ? 'No pending approval requests right now.'
                  : 'No processed approval history yet.'}
              </div>
            ) : (
              (apprTab === 'pending' ? pendingApprovals : historyApprovals).map((req) => (
                <div
                  key={req.approvalId}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-700 dark:bg-[#222932]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                          {req.requestType}
                        </span>
                        <span className="font-mono text-xs font-bold">{req.targetLabel}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        Requested by <strong>{req.requestedByName || req.requestedBy}</strong> ·{' '}
                        {req.requestedAt ? new Date(req.requestedAt).toLocaleString() : ''}
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ${
                        req.status === 'Pending'
                          ? 'bg-amber-100 text-amber-800'
                          : req.status === 'Approved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>

                  {req.summary && (
                    <p className="mt-2 text-xs text-slate-700 dark:text-slate-200">{req.summary}</p>
                  )}
                  {req.reason && (
                    <div className="mt-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                      <strong>Reason:</strong> {req.reason}
                    </div>
                  )}

                  {(() => {
                    const diffs = parseApprovalDiffs(req.diffJson);
                    if (diffs.length === 0) return null;
                    return (
                      <div className="mt-2.5 space-y-1 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2.5 text-[11px] dark:border-slate-700 dark:bg-slate-900/50">
                        {diffs.map((d, i) => (
                          <div key={i} className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-600 dark:text-slate-300">
                              {d.field}:
                            </span>
                            <span className="font-mono text-rose-700 line-through dark:text-rose-400">
                              {d.before || '—'}
                            </span>
                            <span>→</span>
                            <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                              {d.after || '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}

                  {req.status === 'Pending' ? (
                    <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-700">
                      <input
                        type="text"
                        value={remarksById[req.approvalId] || ''}
                        onChange={(e) =>
                          setRemarksById((prev) => ({ ...prev, [req.approvalId]: e.target.value }))
                        }
                        placeholder="Optional reviewer remarks…"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={busyId === req.approvalId}
                          onClick={() => void handleApprove(req)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          {busyId === req.approvalId ? 'Working…' : 'Approve & Execute'}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === req.approvalId}
                          onClick={() => void handleReject(req)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
                        >
                          <XCircle className="h-4 w-4" />
                          Reject
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <Clock className="h-3.5 w-3.5" />
                      <span>
                        {req.status} by <strong>{req.reviewedBy || '—'}</strong>
                        {req.reviewerRemarks ? ` · "${req.reviewerRemarks}"` : ''}
                      </span>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {view === 'gcash' && (
          <GcashLedgerView
            appsScriptUrl={appsScriptUrl}
            mode="desk"
            deskToken={token}
            canManage={false}
            forceMobileLayout={showMobileView}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation Bar (Hub · Desk · Approvals · GCash) */}
      {showMobileView && (
        <nav
          aria-label="Executive Hub mobile navigation"
          className={`${
            isMobilePreviewFrame
              ? 'shrink-0'
              : 'fixed inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)]'
          } z-30 border-t border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-[#1C222A]/95`}
        >
          <div
            className={`mx-auto grid max-w-md ${
              canApprovals ? 'grid-cols-4' : 'grid-cols-3'
            } gap-1 px-2 py-1.5`}
          >
            {(
              [
                { key: 'hub', label: 'Hub', icon: Home, badge: 0 },
                { key: 'desk', label: 'Online Desk', icon: CreditCard, badge: deskBadges.toPayCount },
                ...(canApprovals
                  ? [{ key: 'approvals' as const, label: 'Approvals', icon: ShieldCheck, badge: pendingApprovals.length }]
                  : []),
                { key: 'gcash', label: 'GCash', icon: Wallet, badge: 0 },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = view === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    onSelectView(tab.key);
                    if (tab.key === 'approvals') void loadApprovals();
                  }}
                  className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10.5px] font-semibold transition-colors ${
                    isActive
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span className="truncate">{tab.label}</span>
                  {tab.badge > 0 && (
                    <span className="absolute right-2 top-0.5 rounded-full bg-rose-600 px-1.5 font-mono text-[9px] font-bold text-white">
                      {tab.badge > 99 ? '99+' : tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );

  if (isMobilePreviewFrame) {
    const scaledWidth = Math.round(402 * previewScale);
    const scaledHeight = Math.round(856 * previewScale);
    return (
      <div className="min-h-screen bg-slate-200/70 px-4 py-3 dark:bg-slate-950">
        <div className="mx-auto mb-2.5 flex max-w-[402px] items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            Mobile Preview · 390×844 (9:19.5)
          </span>
          <button
            type="button"
            onClick={() => onSetLayoutMode('desktop')}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Monitor className="h-3.5 w-3.5" />
            Switch to Desktop
          </button>
        </div>
        <div
          className="mx-auto"
          style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
        >
          <div
            className="origin-top-left overflow-hidden rounded-[36px] border-[6px] border-slate-800 bg-white shadow-2xl dark:border-slate-700"
            style={{
              width: '402px',
              height: '856px',
              transform: `scale(${previewScale})`,
            }}
          >
            {content}
          </div>
        </div>
      </div>
    );
  }

  return content;
}
