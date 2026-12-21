import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  HandCoins,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { OnlineBorrowedRecord, OnlineBorrowedSaveInput } from '../types/billing';
import { formatPesoDisplay, parseMoneyNumber } from '../services/billingService';
import {
  deleteOnlineBorrowedEntry,
  saveOnlineBorrowedEntry,
} from '../services/onlineDeskService';
import { exportRowsToCsv, formatDisplayDate } from '../utils/billingUi';
import { NumericDateInput } from '../components/NumericDateInput';

const DEFAULT_SOURCE_FUND_OPTIONS = ['EO Funds', 'Rej GCash', 'E Louie', 'Other'];

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface OnlineBorrowedPanelProps {
  rows: OnlineBorrowedRecord[];
  appsScriptUrl: string;
  token?: string;
  actorName: string;
  compactMobile?: boolean;
  syncing?: boolean;
  canEdit?: boolean;
  onChanged: () => Promise<void> | void;
  onNotice?: (message: string, tone?: 'success' | 'error') => void;
}

interface BorrowedFormState {
  rowIndex?: number;
  borrowId?: string;
  dateBorrowed: string;
  borrower: string;
  sourceFund: string;
  customSourceFund: string;
  purpose: string;
  amount: string;
  status: 'Borrowed' | 'Partial' | 'Returned';
  amountReturned: string;
  dateReturned: string;
  reference: string;
  remarks: string;
}

function makeEmptyForm(): BorrowedFormState {
  return {
    dateBorrowed: todayIso(),
    borrower: '',
    sourceFund: 'EO Funds',
    customSourceFund: '',
    purpose: '',
    amount: '',
    status: 'Borrowed',
    amountReturned: '',
    dateReturned: '',
    reference: '',
    remarks: '',
  };
}

export function OnlineBorrowedPanel({
  rows,
  appsScriptUrl,
  token,
  actorName,
  compactMobile = false,
  syncing = false,
  canEdit = true,
  onChanged,
  onNotice,
}: OnlineBorrowedPanelProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'returned'>('active');
  const [fundFilter, setFundFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<BorrowedFormState>(makeEmptyForm);
  const [saving, setSaving] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [confirmDeleteRow, setConfirmDeleteRow] = useState<OnlineBorrowedRecord | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [returnTarget, setReturnTarget] = useState<(typeof enrichedRows)[number] | null>(null);
  const [returnDate, setReturnDate] = useState('');
  const [returnAmount, setReturnAmount] = useState('');
  const [returnRemarks, setReturnRemarks] = useState('');
  const [returnError, setReturnError] = useState<string | null>(null);
  const [savingReturn, setSavingReturn] = useState(false);

  const sourceFundOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_SOURCE_FUND_OPTIONS);
    for (const r of rows) {
      if (r.sourceFund) set.add(r.sourceFund);
    }
    return Array.from(set);
  }, [rows]);

  const enrichedRows = useMemo(() => {
    return rows
      .map((r) => {
        const amt = parseMoneyNumber(r.amount) ?? 0;
        const ret = parseMoneyNumber(r.amountReturned) ?? 0;
        const stNorm = (r.status || '').trim().toLowerCase();
        const isReturned = stNorm === 'returned' || (amt > 0 && ret >= amt - 0.005);
        const outstanding = isReturned ? 0 : Math.max(0, amt - ret);
        const effectiveStatus: 'Borrowed' | 'Partial' | 'Returned' = isReturned
          ? 'Returned'
          : ret > 0
            ? 'Partial'
            : 'Borrowed';
        return {
          ...r,
          amtNum: amt,
          retNum: isReturned && ret === 0 ? amt : ret,
          outstanding,
          isReturned,
          effectiveStatus,
        };
      })
      .sort((a, b) => {
        if (a.isReturned !== b.isReturned) return a.isReturned ? 1 : -1;
        return (b.dateBorrowed || '').localeCompare(a.dateBorrowed || '') || b.rowIndex - a.rowIndex;
      });
  }, [rows]);

  const metrics = useMemo(() => {
    let activeCount = 0;
    let returnedCount = 0;
    let totalBorrowedActive = 0;
    let totalReturned = 0;
    let totalOutstanding = 0;
    const byFund = new Map<string, number>();

    for (const r of enrichedRows) {
      if (r.isReturned) {
        returnedCount += 1;
        totalReturned += r.retNum;
      } else {
        activeCount += 1;
        totalBorrowedActive += r.amtNum;
        totalReturned += r.retNum;
        totalOutstanding += r.outstanding;
        const fk = r.sourceFund || 'Unspecified';
        byFund.set(fk, (byFund.get(fk) || 0) + r.outstanding);
      }
    }
    return {
      activeCount,
      returnedCount,
      totalBorrowedActive,
      totalReturned,
      totalOutstanding,
      byFund: Array.from(byFund.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [enrichedRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedRows.filter((r) => {
      if (statusFilter === 'active' && r.isReturned) return false;
      if (statusFilter === 'returned' && !r.isReturned) return false;
      if (fundFilter !== 'ALL' && (r.sourceFund || '') !== fundFilter) return false;
      if (q) {
        const hay = [
          r.borrowId,
          r.borrower,
          r.sourceFund,
          r.purpose,
          r.reference,
          r.remarks,
          r.dateBorrowed,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [enrichedRows, statusFilter, fundFilter, search]);

  const openCreateModal = () => {
    setForm(makeEmptyForm());
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditModal = (r: (typeof enrichedRows)[number]) => {
    const knownFund = DEFAULT_SOURCE_FUND_OPTIONS.includes(r.sourceFund);
    setForm({
      rowIndex: r.rowIndex,
      borrowId: r.borrowId,
      dateBorrowed: r.dateBorrowed || todayIso(),
      borrower: r.borrower,
      sourceFund: knownFund ? r.sourceFund : r.sourceFund ? 'Other' : 'EO Funds',
      customSourceFund: knownFund ? '' : r.sourceFund,
      purpose: r.purpose,
      amount: r.amtNum ? r.amtNum.toFixed(2) : '',
      status: r.effectiveStatus,
      amountReturned: r.retNum > 0 ? r.retNum.toFixed(2) : '',
      dateReturned: r.dateReturned || '',
      reference: r.reference || '',
      remarks: r.remarks || '',
    });
    setFormError(null);
    setEditorOpen(true);
  };

  const openQuickReturnModal = (r: (typeof enrichedRows)[number]) => {
    setReturnTarget(r);
    setReturnDate(todayIso());
    setReturnAmount((r.outstanding > 0 ? r.outstanding : r.amtNum).toFixed(2));
    setReturnRemarks(r.remarks || '');
    setReturnError(null);
  };

  const handleConfirmReturn = async () => {
    if (!returnTarget) return;
    setReturnError(null);
    const enteredAmt = parseMoneyNumber(returnAmount);
    if (enteredAmt === null || enteredAmt <= 0) {
      setReturnError('Enter a valid returned amount greater than 0.');
      return;
    }
    const cumulativeReturned =
      returnTarget.retNum > 0 && returnTarget.outstanding > 0
        ? returnTarget.retNum + enteredAmt
        : enteredAmt;
    const isFull = cumulativeReturned >= returnTarget.amtNum - 0.005;

    const payload: OnlineBorrowedSaveInput = {
      rowIndex: returnTarget.rowIndex,
      borrowId: returnTarget.borrowId,
      dateBorrowed: returnTarget.dateBorrowed,
      borrower: returnTarget.borrower,
      sourceFund: returnTarget.sourceFund,
      purpose: returnTarget.purpose,
      amount: returnTarget.amtNum,
      status: isFull ? 'Returned' : 'Partial',
      amountReturned: cumulativeReturned,
      dateReturned: returnDate || todayIso(),
      reference: returnTarget.reference,
      remarks: returnRemarks.trim(),
      createdBy: returnTarget.createdBy || actorName,
    };

    setSavingReturn(true);
    try {
      await saveOnlineBorrowedEntry(appsScriptUrl, payload, {
        token,
        actorUsername: actorName,
      });
      setReturnTarget(null);
      onNotice?.(
        isFull
          ? `Tagged ${returnTarget.borrower} as Returned.`
          : `Logged partial return for ${returnTarget.borrower}.`,
        'success'
      );
      await onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to tag return.';
      setReturnError(msg);
      onNotice?.(msg, 'error');
    } finally {
      setSavingReturn(false);
    }
  };

  const handleSave = async () => {
    setFormError(null);
    const borrower = form.borrower.trim();
    const purpose = form.purpose.trim();
    const amt = parseMoneyNumber(form.amount);
    const resolvedFund =
      form.sourceFund === 'Other' ? form.customSourceFund.trim() || 'Other' : form.sourceFund;

    if (!borrower) {
      setFormError('Borrower name is required.');
      return;
    }
    if (amt === null || amt <= 0) {
      setFormError('Enter a valid borrowed amount greater than 0.');
      return;
    }

    const retAmt = form.amountReturned.trim() ? parseMoneyNumber(form.amountReturned) ?? 0 : 0;
    let statusVal = form.status;
    if (statusVal === 'Returned' && retAmt <= 0) {
      // Auto-fill returned amount if marked Returned
    }

    const payload: OnlineBorrowedSaveInput = {
      rowIndex: form.rowIndex,
      borrowId: form.borrowId,
      dateBorrowed: form.dateBorrowed || todayIso(),
      borrower,
      sourceFund: resolvedFund,
      purpose,
      amount: amt,
      status: statusVal,
      amountReturned: statusVal === 'Returned' && retAmt <= 0 ? amt : retAmt,
      dateReturned:
        statusVal === 'Returned' && !form.dateReturned ? todayIso() : form.dateReturned,
      reference: form.reference.trim(),
      remarks: form.remarks.trim(),
      createdBy: actorName,
    };

    setSaving(true);
    try {
      await saveOnlineBorrowedEntry(appsScriptUrl, payload, {
        token,
        actorUsername: actorName,
      });
      setEditorOpen(false);
      onNotice?.(
        form.rowIndex ? 'Updated Borrowed entry.' : 'Logged new Borrowed entry.',
        'success'
      );
      await onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save Borrowed entry.';
      setFormError(msg);
      onNotice?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmDeleteRow) return;
    setDeletingKey(confirmDeleteRow.borrowId);
    try {
      await deleteOnlineBorrowedEntry(
        appsScriptUrl,
        confirmDeleteRow.rowIndex,
        confirmDeleteRow.borrowId,
        { token, actorUsername: actorName }
      );
      setConfirmDeleteRow(null);
      onNotice?.(`Deleted Borrowed entry ${confirmDeleteRow.borrowId}.`, 'success');
      await onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete Borrowed entry.';
      onNotice?.(msg, 'error');
    } finally {
      setDeletingKey(null);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Borrow ID',
      'Date Borrowed',
      'Borrower',
      'Source Fund',
      'Purpose',
      'Amount',
      'Status',
      'Amount Returned',
      'Outstanding Balance',
      'Date Returned',
      'Reference / Proof',
      'Remarks',
      'Created By',
    ];
    const csvRows = filteredRows.map((r) => [
      r.borrowId,
      r.dateBorrowed,
      r.borrower,
      r.sourceFund,
      r.purpose,
      r.amtNum.toFixed(2),
      r.effectiveStatus,
      r.retNum > 0 ? r.retNum.toFixed(2) : '',
      r.outstanding.toFixed(2),
      r.dateReturned,
      r.reference,
      r.remarks,
      r.createdBy,
    ]);
    exportRowsToCsv(`Online_Desk_Borrowed_${todayIso()}.csv`, headers, csvRows);
  };

  return (
    <div className={compactMobile ? 'space-y-2.5' : 'space-y-4'}>
      {compactMobile ? (
        <>
          {/* Compact Mobile Controls: Status Tabs + Search + Add */}
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5 text-[11px]">
              {(
                [
                  { key: 'active', label: `Active (${metrics.activeCount})` },
                  { key: 'returned', label: `Returned (${metrics.returnedCount})` },
                  { key: 'all', label: `All (${enrichedRows.length})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setStatusFilter(opt.key)}
                  className={`rounded-md py-1.5 font-semibold transition-colors ${
                    statusFilter === opt.key
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search borrower, purpose..."
                  className="h-8 w-full rounded-lg border border-slate-200 pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-blue-700 px-3 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              )}
            </div>
          </div>

          {/* Shrunk 2-Pane KPI Strip Below Search */}
          <div className="grid grid-cols-2 gap-1.5">
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5">
              <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wide text-amber-800">
                <span>Outstanding</span>
                <span className="font-mono">{metrics.activeCount}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-amber-950">
                {formatPesoDisplay(metrics.totalOutstanding)}
              </div>
            </div>

            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5">
              <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wide text-emerald-800">
                <span>Returned</span>
                <span className="font-mono">{metrics.returnedCount}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-emerald-950">
                {formatPesoDisplay(metrics.totalReturned)}
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Desktop KPI Summary Strip */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wide text-amber-800">
                Outstanding Borrowed
              </div>
              <div className="mt-1 text-lg font-bold tabular-nums text-amber-950">
                {formatPesoDisplay(metrics.totalOutstanding)}
              </div>
              <div className="mt-0.5 text-[11px] text-amber-700">
                {metrics.activeCount} active item{metrics.activeCount === 1 ? '' : 's'}
              </div>
            </div>

            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
              <div className="text-[11px] font-medium uppercase tracking-wide text-emerald-800">
                Total Returned
              </div>
              <div className="mt-1 text-lg font-bold tabular-nums text-emerald-950">
                {formatPesoDisplay(metrics.totalReturned)}
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-700">
                {metrics.returnedCount} returned item{metrics.returnedCount === 1 ? '' : 's'}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Active Balance by Fund
              </div>
              {metrics.byFund.length === 0 ? (
                <div className="mt-1 text-xs text-slate-400">No active borrowed balances.</div>
              ) : (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {metrics.byFund.map(([fund, amt]) => (
                    <span
                      key={fund}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                    >
                      <span>{fund}:</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {formatPesoDisplay(amt)}
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Desktop Controls Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
                {(
                  [
                    { key: 'active', label: `Active (${metrics.activeCount})` },
                    { key: 'returned', label: `Returned (${metrics.returnedCount})` },
                    { key: 'all', label: `All (${enrichedRows.length})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setStatusFilter(opt.key)}
                    className={`rounded px-2.5 py-1 font-medium transition-colors ${
                      statusFilter === opt.key
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <select
                value={fundFilter}
                onChange={(e) => setFundFilter(e.target.value)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="ALL">All Source Funds</option>
                {sourceFundOptions
                  .filter((f) => f !== 'Other')
                  .map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
              </select>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search borrower, purpose, ref..."
                  className="w-48 rounded-md border border-slate-200 py-1.5 pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void onChanged()}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                Sync
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredRows.length === 0}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* Empty State */}
      {filteredRows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-8 text-center">
          <HandCoins className="mx-auto h-7 w-7 text-slate-400" />
          <p className="mt-2 text-sm font-medium text-slate-700">No Borrowed entries found</p>
          <p className="mt-1 text-xs text-slate-500">
            Track non-SOA funds borrowed from EO Funds, Rej GCash, or E Louie in the{' '}
            <span className="font-mono font-medium">Online_Borrowed</span> sheet.
          </p>
          {canEdit && (
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Log First Borrowed Entry
            </button>
          )}
        </div>
      ) : compactMobile ? (
        /* Mobile Cards */
        <div className="space-y-2.5">
          {filteredRows.map((r) => (
            <div
              key={`${r.borrowId}-${r.rowIndex}`}
              className="rounded-xl border border-slate-200 bg-white p-3 shadow-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {r.borrower || '—'}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        r.effectiveStatus === 'Returned'
                          ? 'bg-emerald-100 text-emerald-800'
                          : r.effectiveStatus === 'Partial'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {r.effectiveStatus}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-600">{r.purpose || 'No purpose noted'}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono text-sm font-bold text-slate-900">
                    {formatPesoDisplay(r.amtNum)}
                  </div>
                  {!r.isReturned && r.retNum > 0 && (
                    <div className="font-mono text-[10px] text-amber-700">
                      Bal: {formatPesoDisplay(r.outstanding)}
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                <span>Date: {formatDisplayDate(r.dateBorrowed) || '—'}</span>
                <span>Fund: {r.sourceFund || '—'}</span>
                {r.dateReturned && <span>Returned: {formatDisplayDate(r.dateReturned)}</span>}
                {r.reference && <span>Ref: {r.reference}</span>}
              </div>
              {r.remarks && (
                <div className="mt-1.5 rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-600">
                  {r.remarks}
                </div>
              )}

              {canEdit && (
                <div className="mt-2.5 flex items-center justify-end gap-1.5 border-t border-slate-100 pt-2">
                  {!r.isReturned && (
                    <button
                      type="button"
                      onClick={() => openQuickReturnModal(r)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      Mark Returned
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEditModal(r)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Edit3 className="h-3 w-3" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRow(r)}
                    disabled={deletingKey === r.borrowId}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        /* Desktop Table */
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <th className="px-3 py-2.5">Date</th>
                <th className="px-3 py-2.5">Borrower</th>
                <th className="px-3 py-2.5">Source Fund</th>
                <th className="px-3 py-2.5">Purpose / Remarks</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5 text-right">Returned</th>
                <th className="px-3 py-2.5 text-right">Balance</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Return Date / Ref</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRows.map((r) => (
                <tr key={`${r.borrowId}-${r.rowIndex}`} className="hover:bg-slate-50/80">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700">
                    {formatDisplayDate(r.dateBorrowed) || '—'}
                  </td>
                  <td className="px-3 py-2 font-medium text-slate-900">
                    <div>{r.borrower || '—'}</div>
                    <div className="font-mono text-[10px] text-slate-400">{r.borrowId}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-700">
                    {r.sourceFund || '—'}
                  </td>
                  <td className="max-w-[260px] px-3 py-2 text-slate-700">
                    <div className="font-medium text-slate-800">{r.purpose || '—'}</div>
                    {r.remarks && (
                      <div className="mt-0.5 text-[11px] text-slate-500">{r.remarks}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold text-slate-900">
                    {formatPesoDisplay(r.amtNum)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-emerald-700">
                    {r.retNum > 0 ? formatPesoDisplay(r.retNum) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold text-amber-800">
                    {r.outstanding > 0 ? formatPesoDisplay(r.outstanding) : '0.00'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        r.effectiveStatus === 'Returned'
                          ? 'bg-emerald-100 text-emerald-800'
                          : r.effectiveStatus === 'Partial'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {r.effectiveStatus}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-[11px] text-slate-600">
                    <div>{r.dateReturned ? formatDisplayDate(r.dateReturned) : '—'}</div>
                    {r.reference && <div className="font-mono text-[10px] text-slate-400">{r.reference}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {canEdit ? (
                      <div className="inline-flex items-center gap-1">
                        {!r.isReturned && (
                          <button
                            type="button"
                            onClick={() => openQuickReturnModal(r)}
                            title="Mark Returned"
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Return
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditModal(r)}
                          title="Edit"
                          className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteRow(r)}
                          title="Delete"
                          disabled={deletingKey === r.borrowId}
                          className="rounded border border-rose-200 p-1 text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400">View only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit Modal (Bottom sheet on mobile, centered dialog on desktop) */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4">
          <div className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:max-w-lg sm:rounded-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {form.rowIndex ? 'Edit Borrowed Entry' : 'Log Borrowed Fund'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Saved directly to <span className="font-mono">Online_Borrowed</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4 text-xs">
              {formError && (
                <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Date Borrowed</label>
                  <NumericDateInput
                    value={form.dateBorrowed}
                    onChange={(val) => setForm((p) => ({ ...p, dateBorrowed: val }))}
                    aria-label="Date Borrowed"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Borrower *</label>
                  <input
                    type="text"
                    value={form.borrower}
                    onChange={(e) => setForm((p) => ({ ...p, borrower: e.target.value }))}
                    placeholder="Person / Department"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Source Fund</label>
                  <select
                    value={form.sourceFund}
                    onChange={(e) => setForm((p) => ({ ...p, sourceFund: e.target.value }))}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                  >
                    {DEFAULT_SOURCE_FUND_OPTIONS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                  {form.sourceFund === 'Other' && (
                    <input
                      type="text"
                      value={form.customSourceFund}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, customSourceFund: e.target.value }))
                      }
                      placeholder="Specify source fund"
                      className="mt-1.5 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                    />
                  )}
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Amount *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.amount}
                    onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
                    placeholder="0.00"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Purpose / Description</label>
                <input
                  type="text"
                  value={form.purpose}
                  onChange={(e) => setForm((p) => ({ ...p, purpose: e.target.value }))}
                  placeholder="Reason / particulars"
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Status</label>
                  <select
                    value={form.status}
                    onChange={(e) => {
                      const next = e.target.value as 'Borrowed' | 'Partial' | 'Returned';
                      setForm((p) => ({
                        ...p,
                        status: next,
                        amountReturned:
                          next === 'Returned' && !p.amountReturned ? p.amount : p.amountReturned,
                        dateReturned:
                          next === 'Returned' && !p.dateReturned ? todayIso() : p.dateReturned,
                      }));
                    }}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                  >
                    <option value="Borrowed">Borrowed</option>
                    <option value="Partial">Partial</option>
                    <option value="Returned">Returned</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Amount Returned</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.amountReturned}
                    onChange={(e) => setForm((p) => ({ ...p, amountReturned: e.target.value }))}
                    placeholder="0.00"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Date Returned</label>
                  <NumericDateInput
                    value={form.dateReturned}
                    onChange={(val) => setForm((p) => ({ ...p, dateReturned: val }))}
                    aria-label="Date Returned"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Reference / Proof</label>
                  <input
                    type="text"
                    value={form.reference}
                    onChange={(e) => setForm((p) => ({ ...p, reference: e.target.value }))}
                    placeholder="GCash ref, receipt, etc."
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Remarks</label>
                  <input
                    type="text"
                    value={form.remarks}
                    onChange={(e) => setForm((p) => ({ ...p, remarks: e.target.value }))}
                    placeholder="Optional notes"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                disabled={saving}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Entry
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Simplified Quick Return Modal (Date, Amount, Remarks only) */}
      {returnTarget && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4">
          <div className="w-full rounded-t-2xl bg-white shadow-xl sm:max-w-sm sm:rounded-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Tag Returned</h3>
                <p className="text-[11px] text-slate-500">
                  {returnTarget.borrower} · {returnTarget.sourceFund || '—'} ·{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {formatPesoDisplay(returnTarget.amtNum)}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReturnTarget(null)}
                disabled={savingReturn}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4 text-xs">
              {returnError && (
                <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                  {returnError}
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium text-slate-700">Date Returned</label>
                <NumericDateInput
                  value={returnDate}
                  onChange={setReturnDate}
                  aria-label="Date Returned"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Amount Returned</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={returnAmount}
                  onChange={(e) => setReturnAmount(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-slate-900"
                />
                {returnTarget.retNum > 0 && returnTarget.outstanding > 0 && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Already returned: {formatPesoDisplay(returnTarget.retNum)} · Remaining:{' '}
                    {formatPesoDisplay(returnTarget.outstanding)}
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Remarks</label>
                <textarea
                  rows={2}
                  value={returnRemarks}
                  onChange={(e) => setReturnRemarks(e.target.value)}
                  placeholder="Optional remarks / reference..."
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-900"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <button
                type="button"
                onClick={() => setReturnTarget(null)}
                disabled={savingReturn}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmReturn()}
                disabled={savingReturn}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {savingReturn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Confirm Return
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {confirmDeleteRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-xl bg-white p-4 shadow-xl">
            <h4 className="text-sm font-semibold text-slate-900">Delete Borrowed Entry?</h4>
            <p className="mt-1.5 text-xs text-slate-600">
              Permanently remove <strong>{confirmDeleteRow.borrower}</strong> (
              {formatPesoDisplay(confirmDeleteRow.amount)}) from{' '}
              <span className="font-mono">Online_Borrowed</span>?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteRow(null)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteConfirmed()}
                disabled={Boolean(deletingKey)}
                className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deletingKey && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
