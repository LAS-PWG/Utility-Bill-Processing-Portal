import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot, SoaRecord } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  appendOnlinePaymentRecords,
  fetchBillingWorkspaceSnapshot,
  formatPesoDisplay,
  isOnlinePayMethod,
  parseMoneyNumber,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';

interface OnlinePaymentWorkbenchProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

const FILTER_ONLINE = '__ONLINE__';
const FILTER_ALL = '__ALL__';
const FILTER_UNASSIGNED = '__UNASSIGNED__';

function compareTextAsc(a: string, b: string): number {
  const normA = (a || '').trim();
  const normB = (b || '').trim();
  if (!normA && !normB) return 0;
  if (!normA) return 1;
  if (!normB) return -1;
  return normA.localeCompare(normB, undefined, { numeric: true, sensitivity: 'base' });
}

function payTypeSortRank(payType: string): number {
  const trimmed = (payType || '').trim();
  if (!trimmed) return 3;
  if (isOnlinePayMethod(trimmed)) return 0;
  return 1;
}

function isMoneyColumnHeader(header: string): boolean {
  return /(amount|total|due|arrear|payable|before due)/i.test(header);
}

function isLinkColumnHeader(header: string): boolean {
  return /(link|url|drive|scan)/i.test(header);
}

function isMonoColumnHeader(header: string): boolean {
  return /(id|account|year|date|due|amount|total|arrear|payable|consumption)/i.test(header);
}

export function OnlinePaymentWorkbench({
  currentUser,
  dbConfig,
  onRequestConfirm,
}: OnlinePaymentWorkbenchProps) {
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Left pane filters & multi-selection (auto-filtered to Online by default)
  const [leftSearch, setLeftSearch] = useState('');
  const [payTypeFilter, setPayTypeFilter] = useState<string>(FILTER_ONLINE);
  const [showAlreadyAdded, setShowAlreadyAdded] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(() => new Set());

  // Right pane search
  const [rightSearch, setRightSearch] = useState('');

  const loadWorkspace = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const next = await fetchBillingWorkspaceSnapshot(
        dbConfig,
        DEFAULT_OPERATIONAL_SPREADSHEET_ID
      );
      setSnapshot(next);
      setSelectedRowKeys(new Set());
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to load Online_Payment and SOA tabs from Utility Bill V2027.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [dbConfig]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // All active (non-cancelled) SOAs without an RFP tag, sorted by Suggested Pay Type -> Payee -> Developer
  const unRfpActiveSoas = useMemo(() => {
    const active = (snapshot?.soaWithoutRfp || []).filter((r) => !r.isCancelled);
    return [...active].sort((a, b) => {
      const rankDiff =
        payTypeSortRank(a.recommendedPayType) - payTypeSortRank(b.recommendedPayType);
      if (rankDiff !== 0) return rankDiff;
      return (
        compareTextAsc(a.recommendedPayType, b.recommendedPayType) ||
        compareTextAsc(a.payee, b.payee) ||
        compareTextAsc(a.developer, b.developer) ||
        compareTextAsc(a.accountNo, b.accountNo)
      );
    });
  }, [snapshot]);

  // Available distinct non-Online pay types for the filter bar
  const payTypeCounts = useMemo(() => {
    const base = showAlreadyAdded
      ? unRfpActiveSoas
      : unRfpActiveSoas.filter((r) => !r.isInOnlinePayment);

    let onlineCount = 0;
    let unassignedCount = 0;
    const otherTypes = new Map<string, number>();

    for (const r of base) {
      const pt = (r.recommendedPayType || '').trim();
      if (!pt) {
        unassignedCount += 1;
      } else if (isOnlinePayMethod(pt)) {
        onlineCount += 1;
      } else {
        otherTypes.set(pt, (otherTypes.get(pt) || 0) + 1);
      }
    }

    return {
      total: base.length,
      onlineCount,
      unassignedCount,
      otherTypes: Array.from(otherTypes.entries()).sort((a, b) =>
        compareTextAsc(a[0], b[0])
      ),
    };
  }, [unRfpActiveSoas, showAlreadyAdded]);

  // Filtered left list
  const leftQuery = leftSearch.trim().toLowerCase();

  const visibleLeftSoas = useMemo(() => {
    return unRfpActiveSoas.filter((r) => {
      if (!showAlreadyAdded && r.isInOnlinePayment) return false;

      const pt = (r.recommendedPayType || '').trim();
      if (payTypeFilter === FILTER_ONLINE) {
        if (!isOnlinePayMethod(pt)) return false;
      } else if (payTypeFilter === FILTER_UNASSIGNED) {
        if (pt !== '') return false;
      } else if (payTypeFilter !== FILTER_ALL) {
        if (pt.toLowerCase() !== payTypeFilter.toLowerCase()) return false;
      }

      if (!leftQuery) return true;
      return (
        r.accountNo.toLowerCase().includes(leftQuery) ||
        r.payee.toLowerCase().includes(leftQuery) ||
        r.developer.toLowerCase().includes(leftQuery) ||
        r.month.toLowerCase().includes(leftQuery) ||
        r.year.toLowerCase().includes(leftQuery) ||
        r.type.toLowerCase().includes(leftQuery) ||
        r.soaId.toLowerCase().includes(leftQuery) ||
        pt.toLowerCase().includes(leftQuery)
      );
    });
  }, [unRfpActiveSoas, showAlreadyAdded, payTypeFilter, leftQuery]);

  const rowKeyFor = (record: SoaRecord) => `${record.rowIndex}:${record.soaId}`;

  const selectableVisibleSoas = useMemo(
    () => visibleLeftSoas.filter((r) => !r.isInOnlinePayment),
    [visibleLeftSoas]
  );

  const selectedVisibleRecords = useMemo(
    () => selectableVisibleSoas.filter((r) => selectedRowKeys.has(rowKeyFor(r))),
    [selectableVisibleSoas, selectedRowKeys]
  );

  const allVisibleSelected =
    selectableVisibleSoas.length > 0 &&
    selectedVisibleRecords.length === selectableVisibleSoas.length;

  const toggleRowSelection = (record: SoaRecord) => {
    if (record.isInOnlinePayment) return;
    const key = rowKeyFor(record);
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const r of selectableVisibleSoas) {
          next.delete(rowKeyFor(r));
        }
      } else {
        for (const r of selectableVisibleSoas) {
          next.add(rowKeyFor(r));
        }
      }
      return next;
    });
  };

  const requestAddRecordsToOnlinePayment = (recordsToAdd: SoaRecord[]) => {
    if (recordsToAdd.length === 0) return;

    const totalSum = recordsToAdd.reduce(
      (sum, r) => sum + (parseMoneyNumber(r.totalDue) ?? 0),
      0
    );

    const previewLines = recordsToAdd.slice(0, 5).map(
      (r) =>
        `${r.accountNo} (${r.month} ${r.year}) · ${r.payee || '—'} · ${
          r.recommendedPayType || 'Online'
        } · ${formatPesoDisplay(r.totalDue)}`
    );
    if (recordsToAdd.length > 5) {
      previewLines.push(`…and ${recordsToAdd.length - 5} more SOA record(s)`);
    }

    onRequestConfirm({
      title:
        recordsToAdd.length === 1
          ? `Add ${recordsToAdd[0].accountNo} to Online Payment`
          : `Add ${recordsToAdd.length} SOAs to Online Payment`,
      description:
        'Appends the selected un-RFP’d SOA record(s) into the Online_Payment worksheet of Utility Bill V2027.',
      details: [
        `Target: Utility Bill V2027 / Online_Payment`,
        `Records: ${recordsToAdd.length} · Combined Total Due: ${formatPesoDisplay(
          totalSum.toFixed(2)
        )}`,
        ...previewLines,
      ],
      confirmLabel:
        recordsToAdd.length === 1 ? 'Add to Online List' : `Add ${recordsToAdd.length} Selected`,
      tone: 'primary',
      onConfirm: async () => {
        const res = await appendOnlinePaymentRecords(
          dbConfig,
          recordsToAdd,
          snapshot?.onlinePaymentHeaders || [],
          currentUser.username,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID
        );
        setStatusNotice(
          `Added ${res.createdCount} SOA record${res.createdCount === 1 ? '' : 's'} to Online_Payment.`
        );
        await loadWorkspace();
      },
    });
  };

  // Right pane: Online_Payment live rows & search
  const rightQuery = rightSearch.trim().toLowerCase();

  const filteredOnlineRows = useMemo(() => {
    const rows = snapshot?.onlinePaymentRows || [];
    if (!rightQuery) return rows;
    return rows.filter((row) =>
      Object.values(row.cells).some((val) => (val || '').toLowerCase().includes(rightQuery))
    );
  }, [snapshot, rightQuery]);

  const onlineListTotalAmount = useMemo(() => {
    return filteredOnlineRows.reduce((sum, row) => {
      const amount = parseMoneyNumber(row.totalDue);
      return sum + (amount ?? 0);
    }, 0);
  }, [filteredOnlineRows]);

  const visibleRightHeaders = useMemo(() => {
    const headers = snapshot?.onlinePaymentHeaders || [];
    return headers.filter((h) => h && !/^column_[a-z]+$/i.test(h));
  }, [snapshot]);

  const pendingOnlineCount = useMemo(
    () =>
      unRfpActiveSoas.filter(
        (r) => !r.isInOnlinePayment && isOnlinePayMethod(r.recommendedPayType)
      ).length,
    [unRfpActiveSoas]
  );

  return (
    <main className="mx-auto flex max-w-[1600px] flex-col px-4 py-4 lg:h-[calc(100vh-4rem)] lg:px-6">
      {/* Compact Header Toolbar */}
      <header className="flex flex-col justify-between gap-3 border-b border-slate-200 pb-3.5 md:flex-row md:items-center shrink-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-lg font-semibold tracking-tight text-slate-900">
              Online Payment
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
              <span>{snapshot ? unRfpActiveSoas.length : '—'} Un-RFP&apos;d SOAs</span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-emerald-700">
                {snapshot ? pendingOnlineCount : '—'} Ready Online
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {snapshot ? snapshot.onlinePaymentRows.length : '—'} In Online_Payment
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Sync
          </button>
        </div>
      </header>

      {/* Inline Feedback Banners */}
      {loadError && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800 shrink-0"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="font-medium underline underline-offset-2 whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-4 rounded-md border border-emerald-200 bg-emerald-50/80 px-4 py-2 text-xs text-emerald-900 shrink-0"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
            {statusNotice}
          </span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-emerald-700 hover:text-emerald-950 whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {snapshot?.onlinePaymentTabMissing && (
        <div
          role="alert"
          className="mt-3 flex items-center gap-2.5 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950 shrink-0"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            The <span className="font-mono font-semibold">Online_Payment</span> worksheet tab was
            not found in <span className="font-medium">Utility Bill V2027</span>. Create the{' '}
            <span className="font-mono">Online_Payment</span> tab with column headers, then click{' '}
            <span className="font-medium">Sync</span>.
          </span>
        </div>
      )}

      {/* 2-PANE WORKBENCH GRID */}
      <div className="mt-3.5 grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[410px_minmax(0,1fr)] xl:grid-cols-[440px_minmax(0,1fr)]">
        {/* LEFT PANE: UN-RFP'D SOAS WITH SUGGESTED PAY TYPE & MULTI-SELECT ADD */}
        <section
          aria-label="Un-RFP'd SOAs eligible for Online Payment"
          className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
        >
          {/* Left Pane Header */}
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-xs font-semibold text-slate-900 truncate">
                  Un-RFP&apos;d SOAs
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {visibleLeftSoas.length}
                </span>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600 select-none whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={showAlreadyAdded}
                  onChange={(e) => setShowAlreadyAdded(e.target.checked)}
                  className="h-3 w-3 rounded border-slate-300 accent-blue-700"
                />
                Show added
              </label>
            </div>

            {/* Compact Search with Clear Button */}
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={leftSearch}
                onChange={(e) => setLeftSearch(e.target.value)}
                placeholder="Search payee, developer, account, pay type..."
                aria-label="Search un-RFP'd SOAs"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
              {leftSearch && (
                <button
                  type="button"
                  onClick={() => setLeftSearch('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Interactive Suggested Pay Type Filter Bar (Auto-filtered to Online) */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPayTypeFilter(FILTER_ONLINE)}
                className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                  payTypeFilter === FILTER_ONLINE
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                Online ({payTypeCounts.onlineCount})
              </button>

              <button
                type="button"
                onClick={() => setPayTypeFilter(FILTER_ALL)}
                className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                  payTypeFilter === FILTER_ALL
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                All ({payTypeCounts.total})
              </button>

              {payTypeCounts.otherTypes.map(([typeName, count]) => (
                <button
                  key={typeName}
                  type="button"
                  onClick={() => setPayTypeFilter(typeName)}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    payTypeFilter.toLowerCase() === typeName.toLowerCase()
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {typeName} ({count})
                </button>
              ))}

              {payTypeCounts.unassignedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setPayTypeFilter(FILTER_UNASSIGNED)}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    payTypeFilter === FILTER_UNASSIGNED
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Unassigned ({payTypeCounts.unassignedCount})
                </button>
              )}
            </div>

            <p className="mt-1.5 text-[11px] text-slate-400">
              Sorted by Suggested Pay Type (LUT_Dropdown H:I) · Payee · Developer
            </p>
          </div>

          {/* Batch Selection Bar */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2 shrink-0">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 select-none">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                disabled={selectableVisibleSoas.length === 0}
                onChange={toggleSelectAllVisible}
                className="h-3.5 w-3.5 rounded border-slate-300 accent-blue-700 disabled:opacity-40"
              />
              <span className="tabular-nums">
                Select all ({selectableVisibleSoas.length})
              </span>
            </label>

            <button
              type="button"
              disabled={
                selectedVisibleRecords.length === 0 || Boolean(snapshot?.onlinePaymentTabMissing)
              }
              onClick={() => requestAddRecordsToOnlinePayment(selectedVisibleRecords)}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0 tabular-nums"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Selected ({selectedVisibleRecords.length})
            </button>
          </div>

          {/* Left Pane Scrollable List */}
          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {isLoading && !snapshot ? (
              <div className="space-y-2.5 p-4">
                <div className="h-16 animate-pulse rounded bg-slate-100" />
                <div className="h-16 animate-pulse rounded bg-slate-100" />
                <div className="h-16 animate-pulse rounded bg-slate-100" />
              </div>
            ) : visibleLeftSoas.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-slate-500">
                {leftQuery ? (
                  <p>No un-RFP&apos;d SOAs match your search.</p>
                ) : payTypeFilter === FILTER_ONLINE ? (
                  <div className="space-y-2">
                    <p>
                      No pending un-RFP&apos;d SOAs have a suggested pay type of{' '}
                      <span className="font-semibold text-slate-700">Online</span>.
                    </p>
                    {payTypeCounts.total > 0 && (
                      <button
                        type="button"
                        onClick={() => setPayTypeFilter(FILTER_ALL)}
                        className="font-medium text-blue-700 underline underline-offset-2"
                      >
                        Show all {payTypeCounts.total} un-RFP&apos;d SOAs
                      </button>
                    )}
                  </div>
                ) : (
                  <p>No un-RFP&apos;d SOAs match the selected filter.</p>
                )}
              </div>
            ) : (
              visibleLeftSoas.map((record) => {
                const key = rowKeyFor(record);
                const isChecked = selectedRowKeys.has(key);
                const suggestedPayType = record.recommendedPayType || 'Unassigned';
                const isOnline = isOnlinePayMethod(record.recommendedPayType);

                return (
                  <div
                    key={key}
                    className={`flex items-start gap-3 px-4 py-2.5 transition-colors ${
                      record.isInOnlinePayment
                        ? 'bg-slate-50/70 opacity-75'
                        : isChecked
                        ? 'bg-blue-50/60'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={record.isInOnlinePayment}
                      onChange={() => toggleRowSelection(record)}
                      aria-label={`Select ${record.accountNo} ${record.month} ${record.year}`}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-blue-700 disabled:opacity-40"
                    />

                    <div
                      className="min-w-0 flex-1 cursor-pointer"
                      onClick={() => toggleRowSelection(record)}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex items-baseline gap-1.5 min-w-0">
                          <span className="truncate font-mono text-xs font-semibold text-slate-900">
                            {record.accountNo}
                          </span>
                          <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                            · {record.month} {record.year}
                          </span>
                        </div>
                        <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap shrink-0">
                          {formatPesoDisplay(record.totalDue)}
                        </span>
                      </div>

                      <div className="mt-0.5 flex items-baseline justify-between gap-2 text-xs">
                        <span className="truncate text-slate-700">
                          {record.payee || record.type}
                        </span>
                        <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {record.developer}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={
                              isOnline
                                ? 'font-semibold text-emerald-700'
                                : record.recommendedPayType
                                ? 'font-medium text-slate-700'
                                : 'text-slate-400'
                            }
                          >
                            {suggestedPayType}
                          </span>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="truncate text-slate-500">{record.type}</span>
                          {record.dueDate && (
                            <>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="font-mono text-slate-500 tabular-nums whitespace-nowrap">
                                Due {record.dueDate}
                              </span>
                            </>
                          )}
                        </div>

                        {record.isInOnlinePayment ? (
                          <span className="font-medium text-emerald-700 whitespace-nowrap shrink-0">
                            In Online List
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(snapshot?.onlinePaymentTabMissing)}
                            onClick={(e) => {
                              e.stopPropagation();
                              requestAddRecordsToOnlinePayment([record]);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-800 transition-colors hover:border-blue-700 hover:text-blue-700 disabled:opacity-40 whitespace-nowrap shrink-0"
                          >
                            <Plus className="h-3 w-3" />
                            Add
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* RIGHT PANE: LIVE ONLINE_PAYMENT WORKSHEET LIST */}
        <section
          aria-label="Online_Payment sheet records"
          className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
        >
          <div className="flex flex-col justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3 sm:flex-row sm:items-center shrink-0">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-sm font-semibold text-slate-900">Online Payment List</h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {filteredOnlineRows.length} row{filteredOnlineRows.length === 1 ? '' : 's'}
                </span>
                {onlineListTotalAmount > 0 && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      Total {formatPesoDisplay(onlineListTotalAmount.toFixed(2))}
                    </span>
                  </>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Live records from <span className="font-mono text-slate-700">Online_Payment</span>{' '}
                in Utility Bill V2027
              </p>
            </div>

            <div className="relative w-full sm:w-64 shrink-0">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={rightSearch}
                onChange={(e) => setRightSearch(e.target.value)}
                placeholder="Filter Online_Payment rows..."
                aria-label="Filter Online_Payment rows"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
              {rightSearch && (
                <button
                  type="button"
                  onClick={() => setRightSearch('')}
                  aria-label="Clear Online_Payment search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {isLoading && !snapshot ? (
              <div className="space-y-2.5 p-5">
                <div className="h-9 animate-pulse rounded bg-slate-100" />
                <div className="h-9 animate-pulse rounded bg-slate-100" />
                <div className="h-9 animate-pulse rounded bg-slate-100" />
              </div>
            ) : filteredOnlineRows.length === 0 ? (
              <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-8 text-center">
                <p className="font-display text-sm font-semibold text-slate-900">
                  {rightQuery ? 'No matching Online Payment rows' : 'Online Payment list is empty'}
                </p>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                  {rightQuery
                    ? 'Clear the filter to view all queued Online_Payment records.'
                    : 'Select one or more un-RFP’d SOAs on the left pane and click Add or Add Selected to populate Online_Payment.'}
                </p>
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50">
                  <tr>
                    <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-500 tabular-nums whitespace-nowrap">
                      #
                    </th>
                    {visibleRightHeaders.map((header) => (
                      <th
                        key={header}
                        className={`px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap ${
                          isMoneyColumnHeader(header) ? 'text-right' : 'text-left'
                        }`}
                      >
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {filteredOnlineRows.map((row, idx) => (
                    <tr key={`op-${row.rowIndex}-${idx}`} className="hover:bg-slate-50/80">
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                        {row.rowIndex}
                      </td>
                      {visibleRightHeaders.map((header) => {
                        const rawVal = (row.cells[header] || '').trim();
                        const isLinkCol = isLinkColumnHeader(header);
                        const isMoneyCol = isMoneyColumnHeader(header);
                        const isMonoCol = isMonoColumnHeader(header);

                        if (isLinkCol && /^https?:\/\//i.test(rawVal)) {
                          return (
                            <td key={header} className="px-3.5 py-2.5 whitespace-nowrap">
                              <a
                                href={rawVal}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                              >
                                View
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </td>
                          );
                        }

                        if (isMoneyCol && rawVal) {
                          const formatted = formatPesoDisplay(rawVal);
                          return (
                            <td
                              key={header}
                              className="px-3.5 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums whitespace-nowrap"
                            >
                              {formatted !== '—' ? formatted : rawVal}
                            </td>
                          );
                        }

                        return (
                          <td
                            key={header}
                            className={`px-3.5 py-2.5 whitespace-nowrap ${
                              isMonoCol ? 'font-mono text-slate-800 tabular-nums' : 'text-slate-700'
                            }`}
                          >
                            {rawVal || '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
