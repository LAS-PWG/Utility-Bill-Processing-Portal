import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  BackfillDateSource,
  OnlinePaymentBackfillCandidate,
  OnlinePaymentBackfillDraftRow,
  applyOnlinePaymentRfpBackfill,
  scanOnlinePaymentRfpBackfillCandidates,
} from '../services/onlinePaymentBackfillService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatPesoDisplay, matchesAccountAwareQuery } from '../services/billingService';
import { NumericDateInput } from './NumericDateInput';

interface OnlinePaymentRfpBackfillModalProps {
  snapshot: BillingWorkspaceSnapshot;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canApply?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onRefreshSnapshot: () => Promise<void>;
  onAppliedNotice?: (message: string) => void;
  onClose: () => void;
}

interface RowEditValues {
  paymentDate: string;
  actualAmountPaid: string;
  paymentRef: string;
}

const SOURCE_BADGE_MAP: Record<
  BackfillDateSource,
  { label: string; className: string }
> = {
  cv_or: {
    label: 'CV_OR Receipt Date',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  rfp_payment_date: {
    label: 'RFP Payment Date',
    className: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  rfp_date: {
    label: 'RFP Date (fallback)',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  none: {
    label: 'Manual Date Needed',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

export function OnlinePaymentRfpBackfillModal({
  snapshot,
  dbConfig,
  currentUser,
  canApply = true,
  onRequestConfirm,
  onRefreshSnapshot,
  onAppliedNotice,
  onClose,
}: OnlinePaymentRfpBackfillModalProps) {
  const report = useMemo(
    () => scanOnlinePaymentRfpBackfillCandidates(snapshot),
    [snapshot]
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<
    'all' | 'fee_fix' | 'missing_date' | 'migrated_only'
  >('all');
  const [includeRfpDateFallback, setIncludeRfpDateFallback] = useState(true);
  const [fillBlankPaidBy, setFillBlankPaidBy] = useState(false);

  const [editsById, setEditsById] = useState<Record<string, RowEditValues>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isApplying, setIsApplying] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Initialize editable values & default selection whenever snapshot scan changes
  useEffect(() => {
    const nextEdits: Record<string, RowEditValues> = {};
    const nextSelected = new Set<string>();
    for (const c of report.candidates) {
      nextEdits[c.id] = {
        paymentDate: c.proposedPaymentDate,
        actualAmountPaid: c.proposedActualAmountPaid,
        paymentRef: c.proposedPaymentRef,
      };
      const hasReadyData = Boolean(
        c.proposedPaymentDate ||
          c.proposedActualAmountPaid ||
          c.proposedPaymentRef ||
          c.proposedTransactionFee ||
          c.proposedTransferFee ||
          c.proposedStatus
      );
      if (hasReadyData && (includeRfpDateFallback || c.paymentDateSource !== 'rfp_date')) {
        nextSelected.add(c.id);
      }
    }
    setEditsById(nextEdits);
    setSelectedIds(nextSelected);
  }, [report, includeRfpDateFallback]);

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return report.candidates.filter((c) => {
      if (!includeRfpDateFallback && c.missingPaymentDate && c.paymentDateSource === 'rfp_date') {
        return false;
      }
      if (filterMode === 'fee_fix' && !c.hasFeeDoubleCount) return false;
      if (filterMode === 'missing_date' && !c.missingPaymentDate) return false;
      if (filterMode === 'migrated_only' && !c.isMigrated) return false;
      if (!q) return true;
      const hay = [
        c.opRow.soaId,
        c.opRow.accountNo,
        c.opRow.payee,
        c.opRow.developer,
        c.opRow.month,
        c.opRow.year,
        c.rfpNo,
        c.cvNumber,
      ].join(' ');
      return matchesAccountAwareQuery(hay, c.opRow.accountNo, q, snapshot);
    });
  }, [report.candidates, snapshot, searchQuery, filterMode, includeRfpDateFallback]);

  const visibleSelectedCount = useMemo(
    () => filteredCandidates.filter((c) => selectedIds.has(c.id)).length,
    [filteredCandidates, selectedIds]
  );

  const selectedDrafts = useMemo<OnlinePaymentBackfillDraftRow[]>(() => {
    const out: OnlinePaymentBackfillDraftRow[] = [];
    for (const c of report.candidates) {
      if (!selectedIds.has(c.id)) continue;
      const edit = editsById[c.id] || {
        paymentDate: c.proposedPaymentDate,
        actualAmountPaid: c.proposedActualAmountPaid,
        paymentRef: c.proposedPaymentRef,
      };
      out.push({
        candidate: c,
        paymentDate: edit.paymentDate,
        actualAmountPaid: edit.actualAmountPaid,
        paymentRef: edit.paymentRef,
        includeStatusSync: true,
        includeFees: true,
      });
    }
    return out;
  }, [report.candidates, selectedIds, editsById]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of filteredCandidates) next.add(c.id);
      return next;
    });
  };

  const deselectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of filteredCandidates) next.delete(c.id);
      return next;
    });
  };

  const updateRowEdit = (id: string, field: keyof RowEditValues, value: string) => {
    setEditsById((prev) => {
      const cur = prev[id] || { paymentDate: '', actualAmountPaid: '', paymentRef: '' };
      return { ...prev, [id]: { ...cur, [field]: value } };
    });
  };

  const executeBackfill = async (draftsToApply: OnlinePaymentBackfillDraftRow[]) => {
    setIsApplying(true);
    setFeedback(null);
    setProgress({ done: 0, total: draftsToApply.length });
    try {
      const res = await applyOnlinePaymentRfpBackfill(
        dbConfig,
        snapshot,
        draftsToApply,
        currentUser.username,
        {
          fillBlankPaidBy,
          onProgress: (done, total) => setProgress({ done, total }),
        }
      );
      await onRefreshSnapshot();
      const msg =
        res.updatedCount > 0
          ? `Backfilled ${res.updatedCount} Online_Payment row${res.updatedCount === 1 ? '' : 's'} with existing RFPs.${
              res.skippedCount > 0 ? ` (${res.skippedCount} had no blank fields to write.)` : ''
            }`
          : 'No blank fields were written (selected rows had no values to backfill).';
      setFeedback({ type: 'success', text: msg });
      onAppliedNotice?.(msg);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Backfill failed.',
      });
    } finally {
      setIsApplying(false);
      setProgress(null);
    }
  };

  const handleRequestApply = () => {
    if (!canApply || selectedDrafts.length === 0 || isApplying) return;
    const withDateCount = selectedDrafts.filter(
      (d) => !d.candidate.existingPaymentDate && d.paymentDate.trim()
    ).length;
    const withAmtCount = selectedDrafts.filter(
      (d) => !d.candidate.existingActualAmountPaid && d.actualAmountPaid.trim()
    ).length;
    const withFeeFixCount = selectedDrafts.filter(
      (d) => d.candidate.hasFeeDoubleCount && d.actualAmountPaid.trim()
    ).length;
    const withStatusCount = selectedDrafts.filter((d) => Boolean(d.candidate.proposedStatus)).length;

    const draftsSnapshot = [...selectedDrafts];
    onRequestConfirm({
      title: `Backfill ${draftsSnapshot.length} Online_Payment Row${draftsSnapshot.length === 1 ? '' : 's'}?`,
      description:
        withFeeFixCount > 0
          ? 'Populates blank native fields on Online_Payment and repairs Actual Amount Paid on rows where add-on fees were previously double-counted.'
          : 'Only currently BLANK native fields on Online_Payment will be populated. Existing values will never be overwritten.',
      details: [
        `Selected Rows: ${draftsSnapshot.length}`,
        `Payment Dates to Backfill: ${withDateCount}`,
        `Actual Paid Amounts to Backfill: ${withAmtCount}`,
        ...(withFeeFixCount > 0
          ? [`Fee Double-Count Fixes (Actual Paid → Principal Only): ${withFeeFixCount}`]
          : []),
        `Statuses to Sync (RFP Created / Paid & Liquidated): ${withStatusCount}`,
        ...(fillBlankPaidBy ? [`Blank Paid By will be set to: ${currentUser.username}`] : []),
      ],
      confirmLabel: `Yes, Backfill ${draftsSnapshot.length} Row${draftsSnapshot.length === 1 ? '' : 's'}`,
      tone: 'primary',
      onConfirm: () => executeBackfill(draftsSnapshot),
    });
  };

  const renderDateCell = (c: OnlinePaymentBackfillCandidate) => {
    if (c.existingPaymentDate) {
      return (
        <div className="space-y-0.5">
          <div className="font-mono text-xs text-slate-700">{c.existingPaymentDate}</div>
          <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
            Already set
          </span>
        </div>
      );
    }
    const edit = editsById[c.id];
    const badge = SOURCE_BADGE_MAP[c.paymentDateSource];
    return (
      <div className="space-y-1">
        <NumericDateInput
          value={edit?.paymentDate ?? c.proposedPaymentDate}
          onChange={(val) => updateRowEdit(c.id, 'paymentDate', val)}
          disabled={isApplying || !canApply}
          aria-label="Payment Date"
          className="w-[148px] rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-50"
        />
        <div>
          <span
            className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
          >
            {badge.label}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Temporary Backfill Online Payment Rows with Existing RFP"
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-amber-50/70 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CalendarClock className="h-4 w-4 text-amber-700 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900">
                Backfill Previous Online SOAs with Existing RFP
              </h2>
              <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
                Temporary Tool
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Scans <span className="font-mono font-semibold">Online_Payment</span> rows already
              linked to an active RFP and fills blank{' '}
              <span className="font-semibold">Payment Date</span>,{' '}
              <span className="font-semibold">Actual Amount Paid</span>,{' '}
              <span className="font-semibold">Payment Ref / OR</span>,{' '}
              <span className="font-semibold">Fees</span>, and{' '}
              <span className="font-semibold">Status</span> from{' '}
              <span className="font-mono">CV_OR</span> &amp;{' '}
              <span className="font-mono">RFP_Request</span>. Existing values are never overwritten.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
            aria-label="Close Backfill Modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3 sm:grid-cols-5">
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Online SOAs w/ RFP
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums">
              {report.totalOnlineRowsWithActiveRfp}
            </div>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">
              Needs Backfill
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-amber-900 tabular-nums">
              {report.candidates.length}
            </div>
          </div>
          <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-rose-700">
              Missing Pay Date
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-rose-800 tabular-nums">
              {report.missingPaymentDateCount}
            </div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
              From CV_OR / RFP Paid
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-emerald-900 tabular-nums">
              {report.fromCvOrDateCount + report.fromRfpPaymentDateCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Already Complete
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-emerald-700 tabular-nums">
              {report.alreadyCompleteCount}
            </div>
          </div>
        </div>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-white px-5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SOA ID, Account, RFP No, Biller..."
                className="w-60 rounded-md border border-slate-300 py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded-md border border-slate-300 bg-slate-50 p-0.5">
              {(
                [
                  { id: 'all', label: `All (${report.candidates.length})` },
                  ...(report.feeDoubleCountCount > 0
                    ? [{ id: 'fee_fix' as const, label: `Fee 2× Fix (${report.feeDoubleCountCount})` }]
                    : []),
                  { id: 'missing_date', label: `No Pay Date (${report.missingPaymentDateCount})` },
                  {
                    id: 'migrated_only',
                    label: `MIG-* (${report.candidates.filter((c) => c.isMigrated).length})`,
                  },
                ] as Array<{
                  id: 'all' | 'fee_fix' | 'missing_date' | 'migrated_only';
                  label: string;
                }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    filterMode === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700">
              <input
                type="checkbox"
                checked={includeRfpDateFallback}
                onChange={(e) => setIncludeRfpDateFallback(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
              Use RFP Date fallback ({report.fromRfpDateFallbackCount})
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700">
              <input
                type="checkbox"
                checked={fillBlankPaidBy}
                onChange={(e) => setFillBlankPaidBy(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
              Fill blank Paid By ({currentUser.username})
            </label>
            <div className="flex items-center gap-1.5 border-l border-slate-200 pl-3">
              <button
                type="button"
                onClick={selectAllVisible}
                disabled={filteredCandidates.length === 0 || isApplying}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                Select Visible ({filteredCandidates.length})
              </button>
              <button
                type="button"
                onClick={deselectAllVisible}
                disabled={visibleSelectedCount === 0 || isApplying}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                Deselect
              </button>
            </div>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`flex items-center gap-2 border-b px-5 py-2.5 text-xs font-medium ${
              feedback.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Table */}
        <div className="flex-1 overflow-auto">
          {filteredCandidates.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
              <CheckCircle2 className="h-9 w-9 text-emerald-500" />
              <div className="text-sm font-semibold text-slate-800">
                {report.candidates.length === 0
                  ? 'All Online_Payment rows with existing RFPs are already complete!'
                  : 'No rows match the current filter.'}
              </div>
              <p className="max-w-md text-xs text-slate-500">
                {report.candidates.length === 0
                  ? `${report.totalOnlineRowsWithActiveRfp} linked Online_Payment row(s) already have Payment Date, Actual Amount Paid, and RFP status populated.`
                  : 'Adjust your search query or toggle "Use RFP Date fallback" above to see more rows.'}
              </p>
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-center">Pick</th>
                  <th className="px-3 py-2.5">SOA / Account</th>
                  <th className="px-3 py-2.5">Linked RFP</th>
                  <th className="px-3 py-2.5">Payment Date</th>
                  <th className="px-3 py-2.5">Actual Paid</th>
                  <th className="px-3 py-2.5">Payment Ref / OR</th>
                  <th className="px-3 py-2.5">Status / Fees Sync</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredCandidates.map((c) => {
                  const isChecked = selectedIds.has(c.id);
                  const edit = editsById[c.id];
                  return (
                    <tr
                      key={c.id}
                      className={isChecked ? 'bg-blue-50/35 hover:bg-blue-50/60' : 'hover:bg-slate-50'}
                    >
                      <td className="px-3 py-2.5 text-center align-top">
                        <button
                          type="button"
                          onClick={() => toggleSelect(c.id)}
                          disabled={isApplying}
                          className="mt-0.5 text-slate-600 hover:text-blue-700 disabled:opacity-40"
                          aria-label={`Toggle ${c.opRow.soaId || c.opRow.accountNo}`}
                        >
                          {isChecked ? (
                            <CheckSquare className="h-4 w-4 text-blue-700" />
                          ) : (
                            <Square className="h-4 w-4 text-slate-400" />
                          )}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-slate-900">
                            {c.opRow.soaId || '—'}
                          </span>
                          {c.isMigrated && (
                            <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800">
                              MIG
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-600">
                          {c.opRow.accountNo}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {c.opRow.payee} · {c.opRow.month} {c.opRow.year}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-mono font-semibold text-blue-800">{c.rfpNo}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          RFP Date: <span className="font-mono">{c.rfpDate || '—'}</span>
                        </div>
                        {c.cvNumber && (
                          <div className="text-[11px] text-emerald-700">
                            CV: <span className="font-mono font-medium">{c.cvNumber}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top">{renderDateCell(c)}</td>
                      <td className="px-3 py-2.5 align-top">
                        {c.existingActualAmountPaid && !c.hasFeeDoubleCount ? (
                          <div className="space-y-0.5">
                            <div className="font-mono text-xs text-slate-700">
                              {formatPesoDisplay(c.existingActualAmountPaid)}
                            </div>
                            <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                              Already set
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={edit?.actualAmountPaid ?? c.proposedActualAmountPaid}
                              onChange={(e) =>
                                updateRowEdit(c.id, 'actualAmountPaid', e.target.value)
                              }
                              disabled={isApplying || !canApply}
                              placeholder="0.00"
                              className={`w-24 rounded border bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-50 ${
                                c.hasFeeDoubleCount
                                  ? 'border-amber-400 bg-amber-50/40'
                                  : 'border-slate-300'
                              }`}
                            />
                            {c.hasFeeDoubleCount && (
                              <div className="text-[10px] font-semibold text-amber-800">
                                Fix 2× fee (was {formatPesoDisplay(c.existingActualAmountPaid)})
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        {c.existingPaymentRef ? (
                          <div className="space-y-0.5">
                            <div className="max-w-[140px] truncate font-mono text-xs text-slate-700">
                              {c.existingPaymentRef}
                            </div>
                            <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                              Already set
                            </span>
                          </div>
                        ) : (
                          <input
                            type="text"
                            value={edit?.paymentRef ?? c.proposedPaymentRef}
                            onChange={(e) => updateRowEdit(c.id, 'paymentRef', e.target.value)}
                            disabled={isApplying || !canApply}
                            placeholder="Optional OR/Ref"
                            className="w-32 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none disabled:bg-slate-50"
                          />
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex flex-col gap-1">
                          {c.proposedStatus ? (
                            <span className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                              {c.existingStatus || 'Blank'} → {c.proposedStatus}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-500">
                              Status: <span className="font-medium">{c.existingStatus}</span>
                            </span>
                          )}
                          {c.proposedTransactionFee && (
                            <span className="inline-block rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-teal-800">
                              + Tx Fee {formatPesoDisplay(c.proposedTransactionFee)}
                            </span>
                          )}
                          {c.proposedTransferFee && (
                            <span className="inline-block rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-teal-800">
                              + Tr Fee {formatPesoDisplay(c.proposedTransferFee)}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div className="text-xs text-slate-600">
            {progress ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Writing {progress.done} / {progress.total} rows to Online_Payment...
              </span>
            ) : (
              <span>
                Selected <strong className="font-mono text-slate-900">{selectedDrafts.length}</strong>{' '}
                of <strong className="font-mono text-slate-900">{report.candidates.length}</strong>{' '}
                candidate row{report.candidates.length === 1 ? '' : 's'}
                {!canApply && ' · Read-only role cannot apply updates.'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isApplying}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            >
              Close
            </button>
            {canApply && (
              <button
                type="button"
                onClick={handleRequestApply}
                disabled={selectedDrafts.length === 0 || isApplying}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                Backfill Selected ({selectedDrafts.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
