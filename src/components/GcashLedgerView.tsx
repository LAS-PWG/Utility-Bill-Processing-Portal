import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowDownLeft,
  ArrowUp,
  ArrowUpRight,
  BellRing,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import {
  appendGcashLedgerEntry,
  deleteGcashLedgerEntry,
  fetchDeskGcashLedger,
  fetchPortalGcashLedger,
  GcashEntryType,
  GcashLedgerEntry,
  GcashLedgerWorkspace,
  saveGcashLedgerConfig,
} from '../services/gcashLedgerService';
import { pushGcashSnapshotNotification } from '../services/notificationService';
import { formatPesoDisplay, parseMoneyNumber } from '../services/billingService';
import { exportRowsToCsv, formatDisplayDate, getTodayIsoDate } from '../utils/billingUi';
import {
  compileSmartSearch,
  matchesSmartSearch,
  normalizeSmartSearchPaste,
  SMART_SEARCH_TOOLTIP,
} from '../utils/smartSearch';
import { NumericDateInput } from './NumericDateInput';

interface GcashLedgerViewProps {
  appsScriptUrl: string;
  mode: 'portal' | 'desk';
  deskToken?: string;
  actorUsername?: string;
  canManage: boolean;
  /** Forces mobile card feed layout (used inside Executive Desk Mobile view & preview). */
  forceMobileLayout?: boolean;
  experimentalMode?: boolean;
}

export function GcashLedgerView({
  appsScriptUrl,
  mode,
  deskToken,
  actorUsername = 'User',
  canManage,
  forceMobileLayout = false,
  experimentalMode = false,
}: GcashLedgerViewProps) {
  const [workspace, setWorkspace] = useState<GcashLedgerWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // View, sort, date range, pagination & smart search filters
  const [viewTab, setViewTab] = useState<'statement' | 'daily'>('statement');
  const [sortOrder, setSortOrder] = useState<'newest' | 'earliest'>('newest');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'CREDIT' | 'DEBIT'>('ALL');
  const [originFilter, setOriginFilter] = useState<'ALL' | 'manual' | 'online_desk'>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);

  // Add Entry Modal (Main Portal canManage only)
  const [showAddModal, setShowAddModal] = useState(false);
  const [addType, setAddType] = useState<GcashEntryType>('CREDIT');
  const [addDate, setAddDate] = useState(() => getTodayIsoDate());
  const [addAmount, setAddAmount] = useState('');
  const [addPayeeOrSource, setAddPayeeOrSource] = useState('');
  const [addAccountOrRef, setAddAccountOrRef] = useState('');
  const [addRemarks, setAddRemarks] = useState('');
  const [addSourceFund, setAddSourceFund] = useState('GCash');
  const [addScreenshot, setAddScreenshot] = useState('');
  const [savingAdd, setSavingAdd] = useState(false);

  // Settings Modal (Cutoff Date + Tracked Source Funds + Opening Balance)
  const [showSettings, setShowSettings] = useState(false);
  const [cfgCutoff, setCfgCutoff] = useState('2026-12-30');
  const [cfgFundsText, setCfgFundsText] = useState('GCash, Rej GCash');
  const [cfgOpening, setCfgOpening] = useState('0');
  const [savingCfg, setSavingCfg] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pushingNotif, setPushingNotif] = useState(false);
  const [expandedMobileDays, setExpandedMobileDays] = useState<Set<string>>(() => new Set());

  const loadLedger = useCallback(async () => {
    if (!appsScriptUrl) return;
    setLoading(true);
    setError(null);
    try {
      const data =
        mode === 'desk' && deskToken
          ? await fetchDeskGcashLedger(appsScriptUrl, deskToken)
          : await fetchPortalGcashLedger(appsScriptUrl);
      setWorkspace(data);
      setCfgCutoff(data.config.cutoffDateIso);
      setCfgFundsText(data.config.trackedSourceFunds.join(', '));
      setCfgOpening(String(data.config.openingBalance || 0));
      if (data.config.trackedSourceFunds.length > 0) {
        setAddSourceFund(data.config.trackedSourceFunds[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load GCash Ledger.');
    } finally {
      setLoading(false);
    }
  }, [appsScriptUrl, mode, deskToken]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  const filteredEntries = useMemo<GcashLedgerEntry[]>(() => {
    if (!workspace) return [];
    const compiled = compileSmartSearch(search);
    const list = workspace.entries.filter((e) => {
      if (typeFilter === 'CREDIT' && e.type === 'DEBIT') return false;
      if (typeFilter === 'DEBIT' && e.type !== 'DEBIT') return false;
      if (originFilter !== 'ALL' && e.origin !== originFilter) return false;
      if (fromDate && e.dateIso < fromDate) return false;
      if (toDate && e.dateIso > toDate) return false;
      if (compiled.isEmpty) return true;
      return matchesSmartSearch(compiled, {
        haystack: [
          e.dateIso,
          formatDisplayDate(e.dateIso),
          e.type,
          e.entryId,
          e.payeeOrSource,
          e.accountOrRef,
          e.remarks,
          e.sourceFund,
          e.encodedBy,
          e.origin === 'online_desk' ? 'online desk auto' : 'manual',
        ].join(' '),
        fields: {
          biller: e.payeeOrSource,
          acc: e.accountOrRef,
          ref: e.accountOrRef,
          fund: e.sourceFund,
          type: e.type,
          status: e.origin === 'online_desk' ? 'online' : 'manual',
        },
        flags: {
          online: e.origin === 'online_desk',
          fee: Boolean(e.feeBreakdown),
        },
        amount: e.amount,
      });
    });
    return sortOrder === 'newest' ? list : [...list].reverse();
  }, [workspace, typeFilter, originFilter, fromDate, toDate, search, sortOrder]);

  const filteredDailySummary = useMemo(() => {
    if (!workspace) return [];
    const compiled = compileSmartSearch(search);
    const list = workspace.dailySummary.filter((d) => {
      if (fromDate && d.dateIso < fromDate) return false;
      if (toDate && d.dateIso > toDate) return false;
      if (typeFilter === 'CREDIT' && d.creditTotal <= 0) return false;
      if (typeFilter === 'DEBIT' && d.debitTotal <= 0) return false;
      if (compiled.isEmpty) return true;
      const dayHaystack = [
        d.dateIso,
        formatDisplayDate(d.dateIso),
        d.creditRemarks,
        d.debitRemarks,
        ...d.entries.map((e) => `${e.payeeOrSource} ${e.accountOrRef} ${e.remarks} ${e.sourceFund}`),
      ].join(' ');
      return matchesSmartSearch(compiled, {
        haystack: dayHaystack,
        amount: Math.max(d.creditTotal, d.debitTotal),
      });
    });
    return sortOrder === 'newest' ? list : [...list].reverse();
  }, [workspace, fromDate, toDate, typeFilter, search, sortOrder]);

  // Reset to page 1 when filters/view/sort change
  useEffect(() => {
    setPage(1);
  }, [viewTab, typeFilter, originFilter, fromDate, toDate, search, sortOrder, pageSize]);

  const activeTotalCount =
    viewTab === 'daily' && !forceMobileLayout ? filteredDailySummary.length : filteredEntries.length;
  const effectivePageSize = pageSize <= 0 ? Math.max(1, activeTotalCount) : pageSize;
  const totalPages = Math.max(1, Math.ceil(activeTotalCount / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const pageStartIdx = (safePage - 1) * effectivePageSize;

  const pagedEntries = useMemo(
    () => filteredEntries.slice(pageStartIdx, pageStartIdx + effectivePageSize),
    [filteredEntries, pageStartIdx, effectivePageSize]
  );

  const pagedDailySummary = useMemo(
    () => filteredDailySummary.slice(pageStartIdx, pageStartIdx + effectivePageSize),
    [filteredDailySummary, pageStartIdx, effectivePageSize]
  );

  const groupedMobileDays = useMemo(() => {
    const map = new Map<
      string,
      {
        dateIso: string;
        endBalance: number;
        creditTotal: number;
        debitTotal: number;
        entries: GcashLedgerEntry[];
      }
    >();
    for (const e of pagedEntries) {
      const existing = map.get(e.dateIso);
      if (!existing) {
        map.set(e.dateIso, {
          dateIso: e.dateIso,
          endBalance: e.runningBalance,
          creditTotal: e.creditAmount,
          debitTotal: e.debitAmount,
          entries: [e],
        });
      } else {
        existing.entries.push(e);
        existing.creditTotal = Math.round((existing.creditTotal + e.creditAmount) * 100) / 100;
        existing.debitTotal = Math.round((existing.debitTotal + e.debitAmount) * 100) / 100;
        if (sortOrder === 'earliest') {
          existing.endBalance = e.runningBalance;
        }
      }
    }
    return Array.from(map.values());
  }, [pagedEntries, sortOrder]);

  const toggleMobileDay = (dateIso: string) => {
    setExpandedMobileDays((prev) => {
      const next = new Set(prev);
      if (next.has(dateIso)) next.delete(dateIso);
      else next.add(dateIso);
      return next;
    });
  };

  const latestSnapshot = useMemo(() => {
    if (!workspace) return null;
    const latestEntryDateIso =
      workspace.dailySummary.length > 0
        ? workspace.dailySummary[0].dateIso
        : getTodayIsoDate();
    const lastCreditDay =
      workspace.dailySummary.find((d) => d.creditTotal > 0) || null;
    const lastDebitDay =
      workspace.dailySummary.find((d) => d.debitTotal > 0) || null;
    const lastDebitCount = lastDebitDay
      ? lastDebitDay.entries.filter((e) => e.type === 'DEBIT').length
      : 0;
    return {
      balanceAmount: workspace.currentBalance,
      balanceDateIso: latestEntryDateIso,
      creditAmount: lastCreditDay ? lastCreditDay.creditTotal : 0,
      creditDateIso: lastCreditDay ? lastCreditDay.dateIso : '',
      debitAmount: lastDebitDay ? lastDebitDay.debitTotal : 0,
      debitDateIso: lastDebitDay ? lastDebitDay.dateIso : '',
      debitCount: lastDebitCount,
    };
  }, [workspace]);

  const handlePushGcashNotif = async () => {
    if (!workspace || !latestSnapshot || mode !== 'portal' || !canManage) return;
    setPushingNotif(true);
    setNotice(null);
    try {
      const balDate = formatDisplayDate(latestSnapshot.balanceDateIso);
      const credPart = latestSnapshot.creditDateIso
        ? `${formatPesoDisplay(latestSnapshot.creditAmount)} (${formatDisplayDate(latestSnapshot.creditDateIso)})`
        : `${formatPesoDisplay(0)} (None)`;
      const debPart = latestSnapshot.debitDateIso
        ? `${formatPesoDisplay(latestSnapshot.debitAmount)} (${formatDisplayDate(latestSnapshot.debitDateIso)}, ${latestSnapshot.debitCount} tx)`
        : `${formatPesoDisplay(0)} (None, 0 tx)`;
      const notifBody = `Balance: ${formatPesoDisplay(latestSnapshot.balanceAmount)} (${balDate}) | Credit: ${credPart} | Debit: ${debPart}`;
      await pushGcashSnapshotNotification(appsScriptUrl, {
        actorUsername,
        title: 'GCash Balance Update',
        body: notifBody,
      });
      setNotice({
        tone: 'success',
        text: `Pushed GCash notification — ${notifBody}`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to push GCash notification.',
      });
    } finally {
      setPushingNotif(false);
    }
  };

  const handleSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    const amt = parseMoneyNumber(addAmount);
    if (amt === null || (amt <= 0 && addType !== 'OPENING')) {
      setNotice({ tone: 'error', text: 'Enter a valid amount greater than 0.' });
      return;
    }
    setSavingAdd(true);
    setNotice(null);
    try {
      await appendGcashLedgerEntry(appsScriptUrl, actorUsername, {
        date: addDate || getTodayIsoDate(),
        type: addType,
        amount: amt,
        payeeOrSource: addPayeeOrSource.trim(),
        accountOrRef: addAccountOrRef.trim(),
        remarks: addRemarks.trim(),
        sourceFund: addSourceFund.trim() || 'GCash',
        screenshotLink: addScreenshot.trim(),
      });
      setShowAddModal(false);
      setAddAmount('');
      setAddPayeeOrSource('');
      setAddAccountOrRef('');
      setAddRemarks('');
      setAddScreenshot('');
      setNotice({
        tone: 'success',
        text: `Added GCash ${addType} (${formatPesoDisplay(amt)}).`,
      });
      await loadLedger();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to save GCash entry.',
      });
    } finally {
      setSavingAdd(false);
    }
  };

  const handleDeleteManual = async (entry: GcashLedgerEntry) => {
    if (!canManage || entry.origin !== 'manual' || !entry.rowIndex) return;
    if (!window.confirm(`Delete manual ${entry.type} entry (${formatPesoDisplay(entry.amount)} on ${entry.dateIso})?`)) {
      return;
    }
    setDeletingId(entry.id);
    setNotice(null);
    try {
      await deleteGcashLedgerEntry(appsScriptUrl, actorUsername, entry.rowIndex, entry.entryId);
      setNotice({ tone: 'success', text: `Deleted ${entry.entryId}.` });
      await loadLedger();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to delete entry.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    const funds = cfgFundsText
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (funds.length === 0) {
      setNotice({ tone: 'error', text: 'Specify at least one GCash Source Fund keyword.' });
      return;
    }
    setSavingCfg(true);
    setNotice(null);
    try {
      await saveGcashLedgerConfig(appsScriptUrl, actorUsername, {
        cutoffDateIso: cfgCutoff,
        trackedSourceFunds: funds,
        openingBalance: parseMoneyNumber(cfgOpening) ?? 0,
      });
      setShowSettings(false);
      setNotice({
        tone: 'success',
        text: `Saved GCash settings (Cutoff: ${cfgCutoff} · Funds: ${funds.join(', ')}).`,
      });
      await loadLedger();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to save GCash settings.',
      });
    } finally {
      setSavingCfg(false);
    }
  };

  const handleExportCsv = () => {
    if (!workspace) return;
    if (viewTab === 'daily') {
      exportRowsToCsv(
        `GCash_Daily_Summary_${getTodayIsoDate()}.csv`,
        ['Date', 'Credit', 'Debit', 'End Balance', 'Tx Count', 'Credit Remarks', 'Debit Remarks'],
        filteredDailySummary.map((d) => [
          d.dateIso,
          d.creditTotal > 0 ? d.creditTotal.toFixed(2) : '',
          d.debitTotal > 0 ? d.debitTotal.toFixed(2) : '',
          d.endBalance.toFixed(2),
          String(d.txCount),
          d.creditRemarks,
          d.debitRemarks,
        ])
      );
      return;
    }
    exportRowsToCsv(
      `GCash_Ledger_${getTodayIsoDate()}.csv`,
      [
        'Date',
        'Origin',
        'Type',
        'Payee / Source',
        'Account / Ref',
        'Source Fund',
        'Credit',
        'Debit',
        'Running Balance',
        'Remarks',
        'Encoded By',
      ],
      filteredEntries.map((r) => [
        r.dateIso,
        r.origin === 'online_desk' ? 'Online Desk (Auto)' : 'Manual',
        r.type,
        r.payeeOrSource,
        r.accountOrRef,
        r.sourceFund,
        r.creditAmount > 0 ? r.creditAmount.toFixed(2) : '',
        r.debitAmount > 0 ? r.debitAmount.toFixed(2) : '',
        r.runningBalance.toFixed(2),
        r.remarks,
        r.encodedBy,
      ])
    );
  };

  return (
    <div className={forceMobileLayout ? 'space-y-3' : 'space-y-4'}>
      {/* Top Header & Actions (shown in Main Portal or non-forced-mobile Desktop) */}
      {!forceMobileLayout && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-700 dark:bg-[#222932] ${
            experimentalMode ? '' : 'shadow-xs'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
              <Wallet className="h-4 w-4" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  GCash Running Balance Ledger
                </h1>
                {!canManage && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    View Only
                  </span>
                )}
              </div>
              {workspace && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Auto-extracting Online Desk debits after{' '}
                  <strong className="font-mono">{formatDisplayDate(workspace.config.cutoffDateIso)}</strong>{' '}
                  for: <span className="font-medium">{workspace.config.trackedSourceFunds.join(', ')}</span>
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAddType('CREDIT');
                    setAddDate(getTodayIsoDate());
                    setShowAddModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Credit / Entry
                </button>
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  title="Configure Cutoff Date & Tracked GCash Funds"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Settings className="h-3.5 w-3.5" />
                  Cutoff &amp; Funds
                </button>
                {mode === 'portal' && (
                  <button
                    type="button"
                    onClick={() => void handlePushGcashNotif()}
                    disabled={pushingNotif || !workspace}
                    title={
                      latestSnapshot
                        ? `Preview: Balance: ${formatPesoDisplay(latestSnapshot.balanceAmount)} (${formatDisplayDate(latestSnapshot.balanceDateIso)}) | Credit: ${formatPesoDisplay(latestSnapshot.creditAmount)} (${latestSnapshot.creditDateIso ? formatDisplayDate(latestSnapshot.creditDateIso) : 'None'}) | Debit: ${formatPesoDisplay(latestSnapshot.debitAmount)} (${latestSnapshot.debitDateIso ? `${formatDisplayDate(latestSnapshot.debitDateIso)}, ${latestSnapshot.debitCount} tx` : 'None'})`
                        : 'Send GCash Balance, Last Credit Day & Last Debit Day notification'
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                  >
                    <BellRing className={`h-3.5 w-3.5 ${pushingNotif ? 'animate-pulse' : ''}`} />
                    {pushingNotif ? 'Pushing…' : 'Push Notif'}
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!workspace || workspace.entries.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={() => void loadLedger()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Sync
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium ${
            notice.tone === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {error}
        </div>
      )}

      {/* Running Balance Hero Strip (No cumulative Total Credit/Debit — shows Running Balance + Last Credit/Debit Day) */}
      <div
        className={`grid gap-2.5 ${
          forceMobileLayout ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-3'
        }`}
      >
        <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3.5 dark:border-sky-800/70 dark:bg-sky-950/30">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-sky-800 dark:text-sky-300">
              Current GCash Balance
            </span>
            <div className="flex items-center gap-1.5">
              {latestSnapshot && (
                <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800 dark:bg-slate-800/80 dark:text-sky-300">
                  {formatDisplayDate(latestSnapshot.balanceDateIso)}
                </span>
              )}
              {forceMobileLayout && (
                <button
                  type="button"
                  onClick={() => void loadLedger()}
                  disabled={loading}
                  className="rounded p-1 text-sky-700 hover:bg-sky-100 dark:text-sky-300"
                  title="Refresh"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {workspace ? formatPesoDisplay(workspace.currentBalance) : '—'}
          </div>
          {workspace && (
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
              <span>
                Auto debits &gt; {formatDisplayDate(workspace.config.cutoffDateIso)} ·{' '}
                {workspace.config.trackedSourceFunds.join(', ')}
              </span>
              <span className="rounded bg-white/80 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold text-indigo-700 dark:bg-slate-800/80 dark:text-indigo-300">
                {workspace.autoDebitCount} auto-debit{workspace.autoDebitCount === 1 ? '' : 's'}
              </span>
            </div>
          )}
          {forceMobileLayout && latestSnapshot && (
            <div className="mt-2 grid grid-cols-2 gap-2 border-t border-sky-200/70 pt-2 text-[11px] dark:border-sky-800/50">
              <div className="min-w-0">
                <div className="text-[9.5px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
                  Last Credit Day
                </div>
                <div className="truncate font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                  {formatPesoDisplay(latestSnapshot.creditAmount)}
                </div>
                <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {latestSnapshot.creditDateIso
                    ? formatDisplayDate(latestSnapshot.creditDateIso)
                    : 'No credit'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[9.5px] font-bold uppercase text-rose-700 dark:text-rose-400">
                  Last Debit Day
                </div>
                <div className="truncate font-mono font-bold tabular-nums text-rose-700 dark:text-rose-300">
                  {formatPesoDisplay(latestSnapshot.debitAmount)}
                </div>
                <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {latestSnapshot.debitDateIso
                    ? `${formatDisplayDate(latestSnapshot.debitDateIso)} · ${latestSnapshot.debitCount} tx`
                    : 'No debit'}
                </div>
              </div>
            </div>
          )}
        </div>

        {!forceMobileLayout && (
          <>
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-[#222932]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                  Last Credit Day
                </span>
                {latestSnapshot?.creditDateIso && (
                  <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                    {formatDisplayDate(latestSnapshot.creditDateIso)}
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                {latestSnapshot ? formatPesoDisplay(latestSnapshot.creditAmount) : '—'}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                Total credit on latest inward day
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-[#222932]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-rose-700 dark:text-rose-400">
                  Last Debit Day
                </span>
                {latestSnapshot?.debitDateIso && (
                  <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                    {formatDisplayDate(latestSnapshot.debitDateIso)}
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-rose-700 dark:text-rose-300">
                {latestSnapshot ? formatPesoDisplay(latestSnapshot.debitAmount) : '—'}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                {latestSnapshot
                  ? `${latestSnapshot.debitCount} debit tx on latest payment day`
                  : 'Payments out'}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Filter, Date Range, Sort & View Switcher Bar */}
      <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-[#222932]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {!forceMobileLayout && (
              <div className="mr-1 inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setViewTab('statement')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    viewTab === 'statement'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Statement ({filteredEntries.length})
                </button>
                <button
                  type="button"
                  onClick={() => setViewTab('daily')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    viewTab === 'daily'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Daily Summary ({filteredDailySummary.length})
                </button>
              </div>
            )}

            {(['ALL', 'CREDIT', 'DEBIT'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setTypeFilter(k)}
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${
                  typeFilter === k
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {k === 'ALL' ? 'All' : k === 'CREDIT' ? 'Credits (+)' : 'Debits (-)'}
              </button>
            ))}

            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'earliest' : 'newest'))}
              title="Toggle sort order between Newest first and Earliest first"
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {sortOrder === 'newest' ? (
                <ArrowDown className="h-3 w-3 text-blue-700 dark:text-blue-400" />
              ) : (
                <ArrowUp className="h-3 w-3 text-blue-700 dark:text-blue-400" />
              )}
              {sortOrder === 'newest' ? 'Newest' : 'Earliest'}
            </button>

            {!forceMobileLayout && viewTab === 'statement' && (
              <select
                value={originFilter}
                onChange={(e) => setOriginFilter(e.target.value as 'ALL' | 'manual' | 'online_desk')}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="ALL">All Sources</option>
                <option value="manual">Manual GCash_Ledger</option>
                <option value="online_desk">Auto Online Desk</option>
              </select>
            )}
          </div>

          <div className="relative min-w-[180px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onPaste={(e) => {
                const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                if (normalized) {
                  e.preventDefault();
                  setSearch(normalized);
                }
              }}
              title={SMART_SEARCH_TOOLTIP}
              placeholder="Smart search: payee, ref, >5000, -manual, a, b…"
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Date Range Filter Row */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="font-semibold text-slate-500 dark:text-slate-400">Date:</span>
          <NumericDateInput
            aria-label="GCash from date"
            value={fromDate}
            onChange={setFromDate}
            className={`${forceMobileLayout ? 'w-[112px]' : 'w-[130px]'} rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100`}
          />
          <span className="text-slate-400">–</span>
          <NumericDateInput
            aria-label="GCash to date"
            value={toDate}
            onChange={setToDate}
            className={`${forceMobileLayout ? 'w-[112px]' : 'w-[130px]'} rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100`}
          />
          <button
            type="button"
            onClick={() => {
              const t = getTodayIsoDate();
              if (fromDate === t && toDate === t) {
                setFromDate('');
                setToDate('');
              } else {
                setFromDate(t);
                setToDate(t);
              }
            }}
            className={`rounded border px-2 py-0.5 font-semibold ${
              fromDate === getTodayIsoDate() && toDate === getTodayIsoDate()
                ? 'border-blue-700 bg-blue-700 text-white'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => {
              const now = new Date();
              const y = now.getFullYear();
              const m = now.getMonth();
              const start = `${y}-${String(m + 1).padStart(2, '0')}-01`;
              const lastDay = new Date(y, m + 1, 0).getDate();
              const end = `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
              if (fromDate === start && toDate === end) {
                setFromDate('');
                setToDate('');
              } else {
                setFromDate(start);
                setToDate(end);
              }
            }}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >
            This Month
          </button>
          <button
            type="button"
            onClick={() => {
              const now = new Date();
              const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
              const y = d.getFullYear();
              const m = d.getMonth();
              const start = `${y}-${String(m + 1).padStart(2, '0')}-01`;
              const lastDay = new Date(y, m + 1, 0).getDate();
              const end = `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
              if (fromDate === start && toDate === end) {
                setFromDate('');
                setToDate('');
              } else {
                setFromDate(start);
                setToDate(end);
              }
            }}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >
            Last Month
          </button>
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              aria-label="Clear date range"
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* MOBILE BANK-APP FEED (Collapsible day cards; always shown when forceMobileLayout OR on <md screens) */}
      <div className={forceMobileLayout ? 'space-y-2' : 'space-y-2 md:hidden'}>
        {groupedMobileDays.length > 0 && (
          <div className="flex items-center justify-between px-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            <span>Tap a date to view transactions</span>
            <button
              type="button"
              onClick={() => {
                if (expandedMobileDays.size >= groupedMobileDays.length) {
                  setExpandedMobileDays(new Set());
                } else {
                  setExpandedMobileDays(new Set(groupedMobileDays.map((d) => d.dateIso)));
                }
              }}
              className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
            >
              {expandedMobileDays.size >= groupedMobileDays.length ? 'Collapse All' : 'Expand All'}
            </button>
          </div>
        )}
        {groupedMobileDays.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-[#222932] dark:text-slate-400">
            {loading ? 'Loading GCash ledger…' : 'No transactions match your filter.'}
          </div>
        ) : (
          groupedMobileDays.map((day) => {
            const isOpen = expandedMobileDays.has(day.dateIso);
            return (
              <div
                key={day.dateIso}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-[#222932]"
              >
                <button
                  type="button"
                  onClick={() => toggleMobileDay(day.dateIso)}
                  aria-expanded={isOpen}
                  className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40 ${
                    isOpen ? 'border-b border-slate-100 bg-slate-50/90 dark:border-slate-700/70 dark:bg-[#1A2028]' : ''
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isOpen ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                          {formatDisplayDate(day.dateIso)}
                        </span>
                        <span className="rounded-full bg-slate-100 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {day.entries.length} tx
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums">
                        {day.creditTotal > 0 && (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            +{formatPesoDisplay(day.creditTotal)}
                          </span>
                        )}
                        {day.debitTotal > 0 && (
                          <span className="font-semibold text-rose-700 dark:text-rose-400">
                            -{formatPesoDisplay(day.debitTotal)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400">
                      End Bal
                    </div>
                    <div className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatPesoDisplay(day.endBalance)}
                    </div>
                  </div>
                </button>
                {isOpen && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {day.entries.map((e) => {
                      const isCredit = e.type !== 'DEBIT';
                      return (
                        <div key={e.id} className="flex items-start justify-between gap-2.5 px-3.5 py-2.5">
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <span
                              className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                                isCredit
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                              }`}
                            >
                              {isCredit ? (
                                <ArrowDownLeft className="h-3.5 w-3.5" />
                              ) : (
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                                {e.payeeOrSource || (isCredit ? 'GCash Credit' : 'GCash Debit')}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                                <span
                                  className={`rounded px-1.5 py-0.2 text-[9.5px] font-semibold ${
                                    e.origin === 'online_desk'
                                      ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                  }`}
                                >
                                  {e.origin === 'online_desk' ? 'Online Desk' : 'Manual'}
                                </span>
                                {e.sourceFund && <span>· {e.sourceFund}</span>}
                                {e.accountOrRef && <span className="truncate">· {e.accountOrRef}</span>}
                              </div>
                              {e.remarks && (
                                <div className="mt-0.5 whitespace-normal break-words text-[10.5px] text-slate-500 dark:text-slate-400">
                                  {e.remarks}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <div
                              className={`font-mono text-xs font-bold tabular-nums ${
                                isCredit
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-rose-700 dark:text-rose-400'
                              }`}
                            >
                              {isCredit ? '+' : '-'}
                              {formatPesoDisplay(e.amount)}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 tabular-nums dark:text-slate-400">
                              Bal {formatPesoDisplay(e.runningBalance)}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* DESKTOP TABLE (Statement or Daily Summary) */}
      {!forceMobileLayout && (
        <div className="hidden overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-[#222932] md:block">
          <div className="max-h-[62vh] overflow-auto">
            {viewTab === 'statement' ? (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-[#1A2028] dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5">Source</th>
                    <th className="px-3 py-2.5">Payee / Particulars</th>
                    <th className="px-3 py-2.5">Account / Ref</th>
                    <th className="px-3 py-2.5 text-right">Credit (+)</th>
                    <th className="px-3 py-2.5 text-right">Debit (-)</th>
                    <th className="px-3 py-2.5 text-right">Balance</th>
                    <th className="px-3 py-2.5">Remarks</th>
                    {canManage && <th className="px-3 py-2.5 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {pagedEntries.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canManage ? 9 : 8}
                        className="px-4 py-10 text-center text-slate-500 dark:text-slate-400"
                      >
                        {loading ? 'Loading GCash ledger…' : 'No GCash ledger entries yet.'}
                      </td>
                    </tr>
                  ) : (
                    pagedEntries.map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700 dark:text-slate-300">
                          {formatDisplayDate(e.dateIso)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              e.origin === 'online_desk'
                                ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {e.origin === 'online_desk' ? 'Online Desk' : 'Manual'}
                          </span>
                          <div className="mt-0.5 text-[10px] text-slate-400">{e.sourceFund}</div>
                        </td>
                        <td className="max-w-[220px] truncate px-3 py-2 font-medium text-slate-900 dark:text-slate-100">
                          {e.payeeOrSource || '—'}
                        </td>
                        <td className="max-w-[180px] truncate px-3 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                          {e.accountOrRef || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                          {e.creditAmount > 0 ? formatPesoDisplay(e.creditAmount) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums text-rose-700 dark:text-rose-400">
                          {e.debitAmount > 0 ? formatPesoDisplay(e.debitAmount) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                          {formatPesoDisplay(e.runningBalance)}
                        </td>
                        <td
                          className="max-w-[240px] break-words px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300"
                          title={e.feeBreakdown || e.remarks || undefined}
                        >
                          {e.remarks || '—'}
                        </td>
                        {canManage && (
                          <td className="whitespace-nowrap px-3 py-2 text-right">
                            {e.origin === 'manual' && e.rowIndex ? (
                              <button
                                type="button"
                                disabled={deletingId === e.id}
                                onClick={() => void handleDeleteManual(e)}
                                title="Delete manual entry"
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-400">Auto</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-[#1A2028] dark:text-slate-300">
                  <tr>
                    <th className="whitespace-nowrap px-3 py-2.5">Date</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right">Credit</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right">Debit</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right">Balance</th>
                    <th className="min-w-[180px] px-3 py-2.5">Credit Remarks</th>
                    <th className="min-w-[180px] px-3 py-2.5">Debit Remarks</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right">Tx</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {pagedDailySummary.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                        {loading ? 'Loading daily summary…' : 'No daily summary rows match your filter.'}
                      </td>
                    </tr>
                  ) : (
                    pagedDailySummary.map((d) => (
                      <tr key={d.dateIso} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {formatDisplayDate(d.dateIso)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                          {d.creditTotal > 0 ? formatPesoDisplay(d.creditTotal) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums text-rose-700 dark:text-rose-400">
                          {d.debitTotal > 0 ? formatPesoDisplay(d.debitTotal) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                          {formatPesoDisplay(d.endBalance)}
                        </td>
                        <td className="whitespace-normal break-words px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                          {d.creditRemarks || '—'}
                        </td>
                        <td className="whitespace-normal break-words px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                          {d.debitRemarks || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[11px] text-slate-500">
                          {d.txCount}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Pagination Bar (shared by Statement, Daily Summary & Mobile Feed) */}
      {activeTotalCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-[#222932] dark:text-slate-300">
          <div className="font-mono text-[11px] tabular-nums">
            Showing {pageStartIdx + 1}–{Math.min(pageStartIdx + effectivePageSize, activeTotalCount)} of{' '}
            {activeTotalCount}
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
              <option value={0}>All</option>
            </select>
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] font-semibold tabular-nums">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD CREDIT / MANUAL DEBIT MODAL */}
      {showAddModal && canManage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingAdd) setShowAddModal(false);
          }}
        >
          <form
            onSubmit={handleSubmitAdd}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-[#222932]"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-700">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Add GCash Ledger Entry
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['CREDIT', 'Credit (In)'],
                    ['DEBIT', 'Manual Debit'],
                    ['OPENING', 'Opening Bal'],
                  ] as const
                ).map(([tKey, tLabel]) => (
                  <button
                    key={tKey}
                    type="button"
                    onClick={() => setAddType(tKey)}
                    className={`rounded-lg border px-2 py-2 font-semibold ${
                      addType === tKey
                        ? tKey === 'DEBIT'
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {tLabel}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Date *
                  </label>
                  <NumericDateInput
                    value={addDate}
                    onChange={setAddDate}
                    aria-label="GCash entry date"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Amount (₱) *
                  </label>
                  <input
                    type="text"
                    required
                    value={addAmount}
                    onChange={(e) => setAddAmount(e.target.value)}
                    placeholder="e.g. 30000.00"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Source / Payee
                  </label>
                  <input
                    type="text"
                    value={addPayeeOrSource}
                    onChange={(e) => setAddPayeeOrSource(e.target.value)}
                    placeholder={addType === 'CREDIT' ? 'e.g. EO Abono' : 'e.g. Transferred to EO MB'}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    GCash Fund
                  </label>
                  <input
                    type="text"
                    value={addSourceFund}
                    onChange={(e) => setAddSourceFund(e.target.value)}
                    placeholder="e.g. GCash / Rej GCash"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Reference No. / Account (Optional)
                </label>
                <input
                  type="text"
                  value={addAccountOrRef}
                  onChange={(e) => setAddAccountOrRef(e.target.value)}
                  placeholder="GCash reference number"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Remarks
                </label>
                <input
                  type="text"
                  value={addRemarks}
                  onChange={(e) => setAddRemarks(e.target.value)}
                  placeholder="e.g. Excess from TERWD / Fund Top-up"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Screenshot Link (Optional)
                </label>
                <input
                  type="url"
                  value={addScreenshot}
                  onChange={(e) => setAddScreenshot(e.target.value)}
                  placeholder="https://drive.google.com/..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingAdd}
                className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {savingAdd ? 'Saving…' : 'Save Entry'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SETTINGS MODAL: CUTOFF DATE & TRACKED GCASH SOURCE FUNDS */}
      {showSettings && canManage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingCfg) setShowSettings(false);
          }}
        >
          <form
            onSubmit={handleSaveSettings}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-[#222932]"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-700">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-blue-700" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  GCash Cutoff &amp; Fund Sources
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Online Desk Extraction Cutoff Date
                </label>
                <NumericDateInput
                  value={cfgCutoff}
                  onChange={setCfgCutoff}
                  aria-label="GCash cutoff date"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
                <p className="mt-1 text-[10.5px] text-slate-500">
                  Only Online Desk payments strictly <strong>after</strong> this date are auto-extracted as debits (historical dates on or before this date come from your manual <code>GCash_Ledger</code> sheet).
                </p>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Tracked GCash Source Funds (comma-separated)
                </label>
                <input
                  type="text"
                  value={cfgFundsText}
                  onChange={(e) => setCfgFundsText(e.target.value)}
                  placeholder="GCash, Rej GCash"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
                {workspace && workspace.detectedOnlineFunds.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {workspace.detectedOnlineFunds.map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => {
                          const cur = cfgFundsText
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean);
                          if (!cur.some((x) => x.toLowerCase() === f.toLowerCase())) {
                            setCfgFundsText([...cur, f].join(', '));
                          }
                        }}
                        className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        + {f}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Base Opening Balance (Optional, ₱)
                </label>
                <input
                  type="text"
                  value={cfgOpening}
                  onChange={(e) => setCfgOpening(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCfg}
                className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {savingCfg ? 'Saving…' : 'Save Settings'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
