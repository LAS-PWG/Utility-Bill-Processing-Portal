import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  Landmark,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
  X,
} from 'lucide-react';
import {
  GL_STATUS_PRESETS,
  GlTrackerRecord,
  OnlineDeskWorkspaceData,
  OnlinePaymentRecord,
  RfpBatchGroup,
} from '../types/billing';
import { getInitialDatabaseConfig } from '../services/sheetsDatabase';
import {
  fetchOnlineDeskWorkspace,
  submitDeskLogGlStatus,
  submitDeskMarkPaidOnline,
  submitDeskTagReplenished,
} from '../services/onlineDeskService';
import {
  formatPesoDisplay,
  isMovedToChequeStatus,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import {
  exportRowsToCsv,
  formatDisplayDate,
  getTodayIsoDate,
  isUrgentDueDate,
} from '../utils/billingUi';
import { NumericDateInput } from '../components/NumericDateInput';
import { PortalLogo } from '../components/PortalLogo';
import { ScannedBillViewer } from '../components/ScannedBillViewer';

type DeskTab = 'to_pay' | 'awaiting_rfp' | 'liquidation_gl';

function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const a = parseSheetDateToIso(fromIso);
  const b = parseSheetDateToIso(toIso);
  if (!a || !b) return null;
  const da = new Date(`${a}T00:00:00`);
  const db = new Date(`${b}T00:00:00`);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return null;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

function isRowPaidOnline(row: OnlinePaymentRecord): boolean {
  if (isMovedToChequeStatus(row.status)) return false;
  if (row.paymentDate && row.paymentDate.trim() !== '') return true;
  return /^paid/i.test((row.status || '').trim());
}

function isRowQueuedToPay(row: OnlinePaymentRecord): boolean {
  if (isMovedToChequeStatus(row.status)) return false;
  if (/rfp created|cancel|paid/i.test(row.status || '')) return false;
  if (row.paymentDate && row.paymentDate.trim() !== '') return false;
  return true;
}

export function OnlinePaymentDeskApp() {
  const [token] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('k') || params.get('token') || '').trim();
  });

  const [appsScriptUrl] = useState<string>(() => getInitialDatabaseConfig().appsScriptUrl);
  const [darkMode, setDarkMode] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );

  const [data, setData] = useState<OnlineDeskWorkspaceData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const [activeTab, setActiveTab] = useState<DeskTab>('to_pay');
  const [search, setSearch] = useState('');
  const [devFilter, setDevFilter] = useState('ALL');

  // Tab 1: Selection & Mark Paid Modal
  const [selectedRowIndices, setSelectedRowIndices] = useState<Set<number>>(new Set());
  const [markPaidRows, setMarkPaidRows] = useState<OnlinePaymentRecord[] | null>(null);
  const [payDate, setPayDate] = useState<string>(getTodayIsoDate());
  const [txFee, setTxFee] = useState<string>('');
  const [transferFee, setTransferFee] = useState<string>('');
  const [channelSource, setChannelSource] = useState<string>('GCash');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // Scanned Bill Viewer Modal
  const [previewScan, setPreviewScan] = useState<{
    title: string;
    subtitle: string;
    url: string;
  } | null>(null);

  // Tab 3: Liquidation & GL_Tracker
  const [liqStatusFilter, setLiqStatusFilter] = useState<'pending' | 'replenished' | 'all'>('pending');
  const [expandedRfpKey, setExpandedRfpKey] = useState<string | null>(null);
  const [glModalGroup, setGlModalGroup] = useState<RfpBatchGroup | null>(null);
  const [glDateChecked, setGlDateChecked] = useState<string>(getTodayIsoDate());
  const [glMilestoneDate, setGlMilestoneDate] = useState<string>(getTodayIsoDate());
  const [glStatusPreset, setGlStatusPreset] = useState<string>(GL_STATUS_PRESETS[0]);
  const [glStatusCustom, setGlStatusCustom] = useState<string>('');

  const [repModalGroup, setRepModalGroup] = useState<RfpBatchGroup | null>(null);
  const [repDateReceived, setRepDateReceived] = useState<string>(getTodayIsoDate());
  const [repRemarks, setRepRemarks] = useState<string>('');

  const todayIso = getTodayIsoDate();

  const toggleDarkMode = () => {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle('dark', next);
    try {
      window.localStorage.setItem('ubpp_theme', next ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  };

  const loadWorkspace = useCallback(async () => {
    if (!token) {
      setError(
        'Missing Online Payment Desk access link token (?k=...). Please open the private bookmark link provided by your Administrator.'
      );
      setLoading(false);
      return;
    }
    if (!appsScriptUrl) {
      setError('Apps Script bridge URL is not configured in this build.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const ws = await fetchOnlineDeskWorkspace(appsScriptUrl, token);
      setData(ws);
      setSelectedRowIndices(new Set());
      // Default tab based on roleScope
      if (ws.pic.roleScope === 'liquidation_gl') {
        setActiveTab((prev) => (prev === 'to_pay' ? 'liquidation_gl' : prev));
      } else if (ws.pic.roleScope === 'online_payer') {
        setActiveTab((prev) => (prev === 'liquidation_gl' ? 'to_pay' : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Online Payment Desk.');
    } finally {
      setLoading(false);
    }
  }, [appsScriptUrl, token]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const canTab1 = data ? data.pic.roleScope === 'online_payer' || data.pic.roleScope === 'all' : false;
  const canTab3 = data ? data.pic.roleScope === 'liquidation_gl' || data.pic.roleScope === 'all' : false;

  // Derived Tab 1 rows (Queued Online, not paid, not in active RFP)
  const toPayRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlinePaymentRows
      .filter((r) => {
        if (!isRowQueuedToPay(r)) return false;
        if (r.soaId && data.activeRfpSoaIds.has(r.soaId.toLowerCase())) return false;
        if (devFilter !== 'ALL' && (r.developer || '').toUpperCase() !== devFilter) return false;
        if (!q) return true;
        return (
          r.accountNo.toLowerCase().includes(q) ||
          r.payee.toLowerCase().includes(q) ||
          r.developer.toLowerCase().includes(q) ||
          r.month.toLowerCase().includes(q) ||
          r.soaId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99'));
  }, [data, search, devFilter]);

  // Derived Tab 2 rows (Paid Online, NOT in active RFP — left-behind tracker!)
  const awaitingRfpRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlinePaymentRows
      .filter((r) => {
        if (!isRowPaidOnline(r)) return false;
        if (/rfp created/i.test(r.status || '')) return false;
        if (r.soaId && data.activeRfpSoaIds.has(r.soaId.toLowerCase())) return false;
        if (devFilter !== 'ALL' && (r.developer || '').toUpperCase() !== devFilter) return false;
        if (!q) return true;
        return (
          r.accountNo.toLowerCase().includes(q) ||
          r.payee.toLowerCase().includes(q) ||
          r.developer.toLowerCase().includes(q) ||
          r.month.toLowerCase().includes(q) ||
          (r.paidBy || '').toLowerCase().includes(q) ||
          (r.channelSourceFund || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (a.paymentDate || '9999-99-99').localeCompare(b.paymentDate || '9999-99-99'));
  }, [data, search, devFilter]);

  // Index Online_Replenishment & GL_Tracker by rfpKey
  const replenishmentByKey = useMemo(() => {
    const m = new Map<string, OnlineDeskWorkspaceData['onlineReplenishmentRows'][number]>();
    for (const r of data?.onlineReplenishmentRows || []) {
      m.set(r.rfpKey.trim().toLowerCase(), r);
    }
    return m;
  }, [data]);

  const glTimelineByKey = useMemo(() => {
    const m = new Map<string, GlTrackerRecord[]>();
    for (const g of data?.glTrackerRows || []) {
      const k = g.rfpKey.trim().toLowerCase();
      if (!k) continue;
      const list = m.get(k) || [];
      list.push(g);
      m.set(k, list);
    }
    for (const [, list] of m.entries()) {
      list.sort((a, b) => {
        const da = parseSheetDateToIso(a.glDate) || parseSheetDateToIso(a.dateChecked) || '';
        const db = parseSheetDateToIso(b.glDate) || parseSheetDateToIso(b.dateChecked) || '';
        if (da !== db) return da.localeCompare(db);
        return (a.rowIndex || 0) - (b.rowIndex || 0);
      });
    }
    return m;
  }, [data]);

  // Derived Tab 3 RFPs + Exposure & Aging Buckets
  const tab3Metrics = useMemo(() => {
    const paidNoRfpTotal = awaitingRfpRows.reduce(
      (sum, r) =>
        sum +
        (parseMoneyNumber(r.totalDue) ?? 0) +
        (parseMoneyNumber(r.transactionFee) ?? 0) +
        (parseMoneyNumber(r.transferFee) ?? 0),
      0
    );
    let rfpAwaitingTotal = 0;
    let rfpAwaitingCount = 0;
    const buckets = {
      d0_3: { count: 0, amount: 0 },
      d4_7: { count: 0, amount: 0 },
      d8_14: { count: 0, amount: 0 },
      d15p: { count: 0, amount: 0 },
    };

    for (const g of data?.onlineRfpGroups || []) {
      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
      const isReplenished = Boolean(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      if (!isReplenished) {
        rfpAwaitingTotal += g.totalAmount;
        rfpAwaitingCount += 1;
        const age = daysBetweenIso(g.rfpDate, todayIso) ?? 0;
        if (age <= 3) {
          buckets.d0_3.count += 1;
          buckets.d0_3.amount += g.totalAmount;
        } else if (age <= 7) {
          buckets.d4_7.count += 1;
          buckets.d4_7.amount += g.totalAmount;
        } else if (age <= 14) {
          buckets.d8_14.count += 1;
          buckets.d8_14.amount += g.totalAmount;
        } else {
          buckets.d15p.count += 1;
          buckets.d15p.amount += g.totalAmount;
        }
      }
    }

    return {
      paidNoRfpTotal,
      rfpAwaitingTotal,
      rfpAwaitingCount,
      totalExposure: paidNoRfpTotal + rfpAwaitingTotal,
      buckets,
    };
  }, [awaitingRfpRows, data, replenishmentByKey, todayIso]);

  const filteredRfpGroups = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlineRfpGroups.filter((g) => {
      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
      const isReplenished = Boolean(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      if (liqStatusFilter === 'pending' && isReplenished) return false;
      if (liqStatusFilter === 'replenished' && !isReplenished) return false;
      if (devFilter !== 'ALL' && g.developer.toUpperCase() !== devFilter) return false;
      if (!q) return true;
      const glList = glTimelineByKey.get(g.groupKey.toLowerCase()) || [];
      return (
        g.rfpNo.toLowerCase().includes(q) ||
        g.developer.toLowerCase().includes(q) ||
        g.billerSummary.toLowerCase().includes(q) ||
        g.rows.some((r) => r.accountNo.toLowerCase().includes(q)) ||
        glList.some((gl) => gl.glStatus.toLowerCase().includes(q))
      );
    });
  }, [data, replenishmentByKey, glTimelineByKey, liqStatusFilter, devFilter, search]);

  const developers = useMemo(() => {
    const s = new Set<string>();
    (data?.onlinePaymentRows || []).forEach((r) => {
      if (r.developer) s.add(r.developer.toUpperCase());
    });
    (data?.onlineRfpGroups || []).forEach((g) => {
      if (g.developer) s.add(g.developer.toUpperCase());
    });
    return Array.from(s).sort();
  }, [data]);

  const openMarkPaidModal = (rows: OnlinePaymentRecord[]) => {
    setMarkPaidRows(rows);
    setPayDate(getTodayIsoDate());
    setTxFee('');
    setTransferFee('');
    setChannelSource('GCash');
    setPaymentRef('');
  };

  const handleConfirmMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markPaidRows || markPaidRows.length === 0) return;
    setSubmitting(true);
    setToast(null);
    try {
      const txNum = parseMoneyNumber(txFee) ?? 0;
      const trNum = parseMoneyNumber(transferFee) ?? 0;
      // Put batch fees on first row if multi-bill so total fees aren't multiplied
      const payload = markPaidRows.map((r, idx) => ({
        rowIndex: r.rowIndex,
        soaId: r.soaId,
        accountNo: r.accountNo,
        paymentDate: payDate,
        transactionFee: idx === 0 && txNum > 0 ? String(txNum) : '',
        transferFee: idx === 0 && trNum > 0 ? String(trNum) : '',
        channelSourceFund: channelSource.trim(),
        paymentRef: paymentRef.trim(),
      }));
      const res = await submitDeskMarkPaidOnline(appsScriptUrl, token, payload);
      setMarkPaidRows(null);
      setToast({
        tone: 'success',
        text: `Marked ${res.updatedCount} bill(s) Paid Online (${res.picName}). Moved to "Paid Online · Awaiting RFP".`,
      });
      await loadWorkspace();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to mark paid online.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmLogGl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!glModalGroup) return;
    const statusText = glStatusPreset === '__CUSTOM__' ? glStatusCustom.trim() : glStatusPreset;
    if (!statusText) return;
    setSubmitting(true);
    setToast(null);
    try {
      const res = await submitDeskLogGlStatus(appsScriptUrl, token, {
        rfpKey: glModalGroup.groupKey,
        dateChecked: glDateChecked,
        glDate: glMilestoneDate,
        glStatus: statusText,
      });
      setGlModalGroup(null);
      setToast({
        tone: 'success',
        text:
          res.appended > 0
            ? `Logged GL Status "${statusText}" for ${glModalGroup.groupKey}.`
            : `Milestone "${statusText}" (${glMilestoneDate}) is already logged for ${glModalGroup.groupKey}.`,
      });
      await loadWorkspace();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to log GL status.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmTagReplenished = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repModalGroup) return;
    setSubmitting(true);
    setToast(null);
    try {
      await submitDeskTagReplenished(appsScriptUrl, token, {
        group: repModalGroup,
        dateReplenished: repDateReceived,
        remarks: repRemarks.trim(),
      });
      setRepModalGroup(null);
      setToast({
        tone: 'success',
        text: `Tagged ${repModalGroup.groupKey} as Replenished (${formatDisplayDate(repDateReceived)}).`,
      });
      await loadWorkspace();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to tag replenished.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportAwaitingRfpCsv = () => {
    const headers = [
      'Account No',
      'Period',
      'Payee',
      'Developer',
      'Principal',
      'Tx Fee',
      'Transfer Fee',
      'Total Paid',
      'Payment Date',
      'Days Since Paid',
      'Channel / Source Fund',
      'Payment Ref / OR',
      'Paid By',
    ];
    const rows = awaitingRfpRows.map((r) => {
      const principal = parseMoneyNumber(r.totalDue) ?? 0;
      const tx = parseMoneyNumber(r.transactionFee) ?? 0;
      const tr = parseMoneyNumber(r.transferFee) ?? 0;
      const days = daysBetweenIso(r.paymentDate || '', todayIso);
      return [
        r.accountNo,
        `${r.month} ${r.year}`.trim(),
        r.payee,
        r.developer,
        principal.toFixed(2),
        tx.toFixed(2),
        tr.toFixed(2),
        (principal + tx + tr).toFixed(2),
        r.paymentDate || '',
        days !== null ? String(days) : '',
        r.channelSourceFund || '',
        r.paymentRef || '',
        r.paidBy || '',
      ];
    });
    exportRowsToCsv(`Paid_Online_Awaiting_RFP_${todayIso}.csv`, headers, rows);
  };

  // Error / Revoked / Missing Token Screen
  if (!loading && error && !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-base font-bold text-slate-900 dark:text-white">
            Online Payment Desk — Access Restricted
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{error}</p>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry Connection
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Focused Header (No Main Portal Navigation) */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <PortalLogo className="h-8 w-8" />
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-900 dark:text-white sm:text-base">
                Online Payment Desk
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Utility Bills · Simplified PIC Workbench
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                <span>PIC: {data.pic.picName}</span>
                <span className="text-[10px] font-normal opacity-75">
                  ({data.pic.roleScope === 'online_payer' ? 'Payer' : data.pic.roleScope === 'liquidation_gl' ? 'Liquidation/GL' : 'Full'})
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={toggleDarkMode}
              className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* 3-Tab Navigation Bar */}
        <div className="mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-4 sm:px-6">
          {canTab1 && (
            <button
              type="button"
              onClick={() => setActiveTab('to_pay')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                activeTab === 'to_pay'
                  ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              1. To Pay Online
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
                {toPayRows.length}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('awaiting_rfp')}
            className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === 'awaiting_rfp'
                ? 'border-amber-600 text-amber-800 dark:border-amber-400 dark:text-amber-300'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            2. Paid Online · Awaiting RFP
            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
              {awaitingRfpRows.length}
            </span>
          </button>
          {canTab3 && (
            <button
              type="button"
              onClick={() => setActiveTab('liquidation_gl')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                activeTab === 'liquidation_gl'
                  ? 'border-teal-600 text-teal-800 dark:border-teal-400 dark:text-teal-300'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
              }`}
            >
              <Landmark className="h-3.5 w-3.5" />
              3. Fund Liquidation &amp; GL Tracker
              <span className="rounded-full bg-teal-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-teal-900 dark:bg-teal-900/50 dark:text-teal-200">
                {tab3Metrics.rfpAwaitingCount}
              </span>
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] space-y-4 px-4 py-5 sm:px-6">
        {toast && (
          <div
            className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs font-medium ${
              toast.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-3 opacity-70 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Shared Search & Developer Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search account, payee, RFP No, GL status…"
                className="w-64 rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <select
              value={devFilter}
              onChange={(e) => setDevFilter(e.target.value)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Developers</option>
              {developers.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            {activeTab === 'to_pay' && selectedRowIndices.size > 0 && (
              <button
                type="button"
                onClick={() =>
                  openMarkPaidModal(toPayRows.filter((r) => selectedRowIndices.has(r.rowIndex)))
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Mark Selected Paid ({selectedRowIndices.size})
              </button>
            )}
            {activeTab === 'awaiting_rfp' && (
              <button
                type="button"
                onClick={handleExportAwaitingRfpCsv}
                disabled={awaitingRfpRows.length === 0}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            )}
            {activeTab === 'liquidation_gl' && (
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                {(['pending', 'replenished', 'all'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setLiqStatusFilter(st)}
                    className={`rounded px-2.5 py-1 font-semibold capitalize ${
                      liqStatusFilter === st
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ==================== TAB 1: TO PAY ONLINE ==================== */}
        {activeTab === 'to_pay' && canTab1 && (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                <tr>
                  <th className="w-9 px-3 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={toPayRows.length > 0 && selectedRowIndices.size === toPayRows.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedRowIndices(new Set(toPayRows.map((r) => r.rowIndex)));
                        } else {
                          setSelectedRowIndices(new Set());
                        }
                      }}
                    />
                  </th>
                  <th className="px-3 py-2.5 text-left">Account No</th>
                  <th className="px-3 py-2.5 text-left">Period</th>
                  <th className="px-3 py-2.5 text-left">Payee &amp; Developer</th>
                  <th className="px-3 py-2.5 text-left">Due Date</th>
                  <th className="px-3 py-2.5 text-right">Amount Due</th>
                  <th className="px-3 py-2.5 text-center">SOA Scan</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {toPayRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      {loading ? 'Loading bills to pay online…' : 'All queued online bills are paid!'}
                    </td>
                  </tr>
                ) : (
                  toPayRows.map((r) => {
                    const urgent = isUrgentDueDate(r.dueDate);
                    const checked = selectedRowIndices.has(r.rowIndex);
                    const coveredPeriods = r.cells?.CoveredPeriods || '';
                    return (
                      <tr key={r.rowIndex} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedRowIndices((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(r.rowIndex);
                                else next.delete(r.rowIndex);
                                return next;
                              });
                            }}
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold text-slate-900 dark:text-white">
                            {r.accountNo}
                          </div>
                          <div className="text-[10.5px] text-slate-500">{r.soaId}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium">
                            {r.month} {r.year}
                          </div>
                          {coveredPeriods && (
                            <span className="mt-0.5 inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                              Consolidated: {coveredPeriods}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-white">{r.payee || '—'}</div>
                          <div className="text-[11px] text-slate-500">{r.developer || '—'}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              urgent
                                ? 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {urgent && <AlertTriangle className="h-3 w-3" />}
                            {r.dueDate ? formatDisplayDate(r.dueDate) : '—'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 dark:text-white">
                          {formatPesoDisplay(r.totalDue)}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          {r.link ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewScan({
                                    title: `${r.accountNo} · ${r.month} ${r.year}`,
                                    subtitle: `${r.payee} (${r.developer}) — ${formatPesoDisplay(r.totalDue)}`,
                                    url: r.link,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                              >
                                <Eye className="h-3 w-3" /> View
                              </button>
                              <a
                                href={r.link}
                                target="_blank"
                                rel="noreferrer"
                                className="rounded p-1 text-slate-400 hover:text-indigo-600"
                                title="Open scan in new tab"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => openMarkPaidModal([r])}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-3 w-3" /> Mark Paid
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* ==================== TAB 2: PAID ONLINE · AWAITING RFP (LEFT-BEHIND CHECK) ==================== */}
        {activeTab === 'awaiting_rfp' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <div>
                <strong>Left-Behind Payment Check:</strong> Bills listed here are already tagged{' '}
                <strong>Paid Online</strong> but have <strong>no active RFP yet</strong> in{' '}
                <code>RFP_Request</code>.
              </div>
              <div className="font-mono font-bold">
                Total Un-RFP&apos;d: {formatPesoDisplay(tab3Metrics.paidNoRfpTotal)} ({awaitingRfpRows.length} bills)
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Account &amp; Period</th>
                    <th className="px-3 py-2.5 text-left">Payee / Dev</th>
                    <th className="px-3 py-2.5 text-right">Principal</th>
                    <th className="px-3 py-2.5 text-right">Fees (Tx + Tr)</th>
                    <th className="px-3 py-2.5 text-right">Total Paid</th>
                    <th className="px-3 py-2.5 text-left">Paid Date &amp; Age</th>
                    <th className="px-3 py-2.5 text-left">Channel / Ref / PIC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {awaitingRfpRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        Zero left-behind bills — every paid online SOA already has an active RFP!
                      </td>
                    </tr>
                  ) : (
                    awaitingRfpRows.map((r) => {
                      const principal = parseMoneyNumber(r.totalDue) ?? 0;
                      const fees =
                        (parseMoneyNumber(r.transactionFee) ?? 0) +
                        (parseMoneyNumber(r.transferFee) ?? 0);
                      const age = daysBetweenIso(r.paymentDate || '', todayIso);
                      return (
                        <tr key={r.rowIndex} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2.5">
                            <div className="font-mono font-semibold">{r.accountNo}</div>
                            <div className="text-[11px] text-slate-500">
                              {r.month} {r.year}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-medium">{r.payee || '—'}</div>
                            <div className="text-[11px] text-slate-500">{r.developer || '—'}</div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono">
                            {formatPesoDisplay(principal)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-slate-600 dark:text-slate-400">
                            {fees > 0 ? formatPesoDisplay(fees) : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold">
                            {formatPesoDisplay(principal + fees)}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-mono text-[11px]">
                              {r.paymentDate ? formatDisplayDate(r.paymentDate) : '—'}
                            </div>
                            {age !== null && (
                              <span
                                className={`mt-0.5 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                  age >= 7
                                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                                    : age >= 3
                                    ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200'
                                    : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
                                }`}
                              >
                                {age}d awaiting RFP
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-[11px]">
                            <div className="font-medium">{r.channelSourceFund || '—'}</div>
                            <div className="text-slate-500">
                              {[r.paymentRef, r.paidBy].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: FUND LIQUIDATION & GL_TRACKER ==================== */}
        {activeTab === 'liquidation_gl' && canTab3 && (
          <div className="space-y-4">
            {/* Revolving Fund Exposure & Aging Strip */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Paid Online (No RFP Yet)
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-amber-700 dark:text-amber-300">
                  {formatPesoDisplay(tab3Metrics.paidNoRfpTotal)}
                </div>
                <div className="text-[11px] text-slate-500">{awaitingRfpRows.length} bill(s)</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  RFP Created (Awaiting Credit)
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-indigo-700 dark:text-indigo-300">
                  {formatPesoDisplay(tab3Metrics.rfpAwaitingTotal)}
                </div>
                <div className="text-[11px] text-slate-500">{tab3Metrics.rfpAwaitingCount} RFP(s)</div>
              </div>
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5 dark:border-teal-800/60 dark:bg-teal-950/30">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-300">
                  Total Unreplenished Exposure
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-teal-900 dark:text-teal-200">
                  {formatPesoDisplay(tab3Metrics.totalExposure)}
                </div>
                <div className="text-[11px] text-teal-700 dark:text-teal-400">Revolving fund cash out</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Pending RFP Aging Buckets
                </div>
                <div className="mt-1.5 grid grid-cols-4 gap-1 text-center font-mono text-[10.5px]">
                  <div className="rounded bg-emerald-50 py-1 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    <div className="font-bold">{tab3Metrics.buckets.d0_3.count}</div>
                    <div>0–3d</div>
                  </div>
                  <div className="rounded bg-sky-50 py-1 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                    <div className="font-bold">{tab3Metrics.buckets.d4_7.count}</div>
                    <div>4–7d</div>
                  </div>
                  <div className="rounded bg-amber-50 py-1 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    <div className="font-bold">{tab3Metrics.buckets.d8_14.count}</div>
                    <div>8–14d</div>
                  </div>
                  <div className="rounded bg-rose-50 py-1 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200">
                    <div className="font-bold">{tab3Metrics.buckets.d15p.count}</div>
                    <div>15d+</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Online RFPs & GL_Tracker Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="w-8 px-2 py-2.5" />
                    <th className="px-3 py-2.5 text-left">RFP Key &amp; Date</th>
                    <th className="px-3 py-2.5 text-right">RFP Amount</th>
                    <th className="px-3 py-2.5 text-left">Expected &amp; Age</th>
                    <th className="px-3 py-2.5 text-left">Latest GL Status</th>
                    <th className="px-3 py-2.5 text-left">Replenishment</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRfpGroups.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        No Online RFPs match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRfpGroups.map((g) => {
                      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
                      const isReplenished = Boolean(
                        rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus))
                      );
                      const glList = glTimelineByKey.get(g.groupKey.toLowerCase()) || [];
                      const latestGl = glList.length > 0 ? glList[glList.length - 1] : null;
                      const rfpAge = daysBetweenIso(g.rfpDate, todayIso);
                      const overdueDays =
                        !isReplenished && g.expectedEbanking
                          ? daysBetweenIso(g.expectedEbanking, todayIso)
                          : null;
                      const daysSinceCheck = latestGl
                        ? daysBetweenIso(latestGl.dateChecked || latestGl.glDate, todayIso)
                        : null;
                      const isExpanded = expandedRfpKey === g.groupKey;

                      return (
                        <>
                          <tr
                            key={g.groupKey}
                            className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                          >
                            <td className="px-2 py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRfpKey(isExpanded ? null : g.groupKey)
                                }
                                className="rounded p-1 text-slate-400 hover:text-slate-700"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-mono font-bold text-slate-900 dark:text-white">
                                {g.groupKey}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {g.rfpDate ? formatDisplayDate(g.rfpDate) : '—'} · {g.accountCount}{' '}
                                bill{g.accountCount === 1 ? '' : 's'}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold">
                              {formatPesoDisplay(g.totalAmount)}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-mono text-[11px]">
                                Exp: {g.expectedEbanking ? formatDisplayDate(g.expectedEbanking) : '—'}
                              </div>
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {rfpAge !== null && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                    {rfpAge}d old
                                  </span>
                                )}
                                {overdueDays !== null && overdueDays > 0 && (
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-800 dark:bg-rose-900/50 dark:text-rose-200">
                                    +{overdueDays}d overdue
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              {latestGl ? (
                                <div>
                                  <span className="inline-block rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                                    {latestGl.glStatus}
                                  </span>
                                  <div className="mt-0.5 text-[10.5px] text-slate-500">
                                    GL: {latestGl.glDate ? formatDisplayDate(latestGl.glDate) : '—'}
                                    {daysSinceCheck !== null ? ` · checked ${daysSinceCheck}d ago` : ''}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-slate-400">No GL update yet</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              {isReplenished ? (
                                <div>
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
                                    <CheckCircle2 className="h-3 w-3" /> Replenished
                                  </span>
                                  <div className="mt-0.5 font-mono text-[10.5px] text-slate-500">
                                    {rep?.dateReplenished ? formatDisplayDate(rep.dateReplenished) : ''}
                                  </div>
                                </div>
                              ) : (
                                <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-semibold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
                                  For Replenishment
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setGlModalGroup(g);
                                    setGlDateChecked(todayIso);
                                    setGlMilestoneDate(todayIso);
                                    setGlStatusPreset(GL_STATUS_PRESETS[0]);
                                    setGlStatusCustom('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                                >
                                  <Plus className="h-3 w-3" /> Log GL
                                </button>
                                {!isReplenished && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRepModalGroup(g);
                                      setRepDateReceived(todayIso);
                                      setRepRemarks('');
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700"
                                  >
                                    <CheckCircle2 className="h-3 w-3" /> Tag Replenished
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {/* Expanded GL_Tracker Milestone Timeline + Covered SOAs */}
                          {isExpanded && (
                            <tr key={`${g.groupKey}-exp`} className="bg-slate-50/70 dark:bg-slate-800/30">
                              <td colSpan={7} className="px-5 py-4">
                                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                  {/* GL_Tracker Timeline with Stage Bottleneck Duration */}
                                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                                      GL_Tracker Milestone Timeline ({glList.length})
                                    </div>
                                    {glList.length === 0 ? (
                                      <p className="mt-2 text-xs text-slate-500">
                                        No GL milestones logged yet. Click &quot;+ Log GL&quot; to record the first accounting status.
                                      </p>
                                    ) : (
                                      <ol className="mt-2.5 space-y-2 border-l-2 border-indigo-200 pl-3 dark:border-indigo-800">
                                        {glList.map((gl, idx) => {
                                          const prevGl = idx > 0 ? glList[idx - 1] : null;
                                          const stageDays = prevGl
                                            ? daysBetweenIso(
                                                prevGl.glDate || prevGl.dateChecked,
                                                gl.glDate || gl.dateChecked
                                              )
                                            : daysBetweenIso(g.rfpDate, gl.glDate || gl.dateChecked);
                                          return (
                                            <li key={`${gl.rfpKey}-${idx}`} className="text-xs">
                                              <div className="flex flex-wrap items-center gap-2">
                                                <span className="font-semibold text-slate-900 dark:text-white">
                                                  {gl.glStatus}
                                                </span>
                                                {stageDays !== null && (
                                                  <span
                                                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                                      stageDays >= 5
                                                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                                                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                                    }`}
                                                  >
                                                    +{stageDays}d from {idx === 0 ? 'RFP' : 'prev stage'}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="text-[11px] text-slate-500">
                                                GL Date: {gl.glDate ? formatDisplayDate(gl.glDate) : '—'} · Checked:{' '}
                                                {gl.dateChecked ? formatDisplayDate(gl.dateChecked) : '—'}
                                                {gl.encodedBy ? ` · by ${gl.encodedBy}` : ''}
                                              </div>
                                            </li>
                                          );
                                        })}
                                      </ol>
                                    )}
                                  </div>

                                  {/* Covered SOAs */}
                                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                                      Covered SOAs ({g.rows.length})
                                    </div>
                                    <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                                      {g.rows.map((r) => (
                                        <div
                                          key={r.rowIndex}
                                          className="flex items-center justify-between py-1.5 text-xs"
                                        >
                                          <div>
                                            <span className="font-mono font-semibold">{r.accountNo}</span>{' '}
                                            <span className="text-slate-500">
                                              · {r.month} {r.year} · {r.biller}
                                            </span>
                                          </div>
                                          <span className="font-mono font-semibold">
                                            {formatPesoDisplay(r.rfpAmount)}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* ==================== MARK PAID ONLINE MODAL ==================== */}
      {markPaidRows && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleConfirmMarkPaid}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Mark Paid Online ({markPaidRows.length} bill{markPaidRows.length === 1 ? '' : 's'})
              </h3>
              <button type="button" onClick={() => setMarkPaidRows(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800">
              <div className="font-medium">
                Principal Total:{' '}
                <strong className="font-mono">
                  {formatPesoDisplay(
                    markPaidRows.reduce((s, r) => s + (parseMoneyNumber(r.totalDue) ?? 0), 0)
                  )}
                </strong>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {markPaidRows.map((r) => `${r.accountNo} (${r.month} ${r.year})`).join(', ')}
              </div>
            </div>

            <div className="mt-3 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Payment Date
                </label>
                <NumericDateInput
                  value={payDate}
                  onChange={setPayDate}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Transaction Fee (₱)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={txFee}
                    onChange={(e) => setTxFee(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Transfer Fee (₱)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={transferFee}
                    onChange={(e) => setTransferFee(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Channel / Source Fund
                </label>
                <input
                  type="text"
                  value={channelSource}
                  onChange={(e) => setChannelSource(e.target.value)}
                  placeholder="e.g., GCash · EO Funds / Maya / BDO Online"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Payment Ref / OR No (Optional)
                </label>
                <input
                  type="text"
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder="e.g., GCash Ref #123456"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMarkPaidRows(null)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !payDate}
                className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {submitting ? 'Saving…' : 'Confirm Paid Online'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== LOG GL_TRACKER MILESTONE MODAL ==================== */}
      {glModalGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleConfirmLogGl}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Log GL_Tracker Update — {glModalGroup.groupKey}</h3>
              <button type="button" onClick={() => setGlModalGroup(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold">Date Checked</label>
                  <NumericDateInput
                    value={glDateChecked}
                    onChange={setGlDateChecked}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold">GL Date (Milestone)</label>
                  <NumericDateInput
                    value={glMilestoneDate}
                    onChange={setGlMilestoneDate}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold">GL Accounting Status</label>
                <select
                  value={glStatusPreset}
                  onChange={(e) => setGlStatusPreset(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                >
                  {GL_STATUS_PRESETS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Custom GL Status…</option>
                </select>
              </div>
              {glStatusPreset === '__CUSTOM__' && (
                <div>
                  <label className="block text-xs font-semibold">Custom GL Status</label>
                  <input
                    type="text"
                    value={glStatusCustom}
                    onChange={(e) => setGlStatusCustom(e.target.value)}
                    placeholder="Enter exact GL status…"
                    required
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGlModalGroup(null)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting ? 'Saving…' : 'Append GL Milestone'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== TAG REPLENISHED MODAL ==================== */}
      {repModalGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleConfirmTagReplenished}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Tag Replenished — {repModalGroup.groupKey}</h3>
              <button type="button" onClick={() => setRepModalGroup(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="mt-2 rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-900 dark:bg-teal-950/50 dark:text-teal-200">
              RFP Amount: <strong className="font-mono">{formatPesoDisplay(repModalGroup.totalAmount)}</strong>
            </div>

            <div className="mt-3 space-y-3">
              <div>
                <label className="block text-xs font-semibold">Date Funds Received</label>
                <NumericDateInput
                  value={repDateReceived}
                  onChange={setRepDateReceived}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold">Bank Credit Ref / Remarks (Optional)</label>
                <input
                  type="text"
                  value={repRemarks}
                  onChange={(e) => setRepRemarks(e.target.value)}
                  placeholder="e.g., Credited to BDO payroll account"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRepModalGroup(null)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !repDateReceived}
                className="rounded-md bg-teal-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
              >
                {submitting ? 'Saving…' : 'Confirm Replenished'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== SCANNED BILL VIEWER MODAL ==================== */}
      {previewScan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div className="flex h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <div>
                <div className="text-sm font-bold">{previewScan.title}</div>
                <div className="text-xs text-slate-500">{previewScan.subtitle}</div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewScan(null)}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <ScannedBillViewer link={previewScan.url} title={previewScan.title} subtitle={previewScan.subtitle} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
