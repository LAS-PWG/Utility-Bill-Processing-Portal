import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CheckSquare,
  FastForward,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  AdvanceDateSource,
  PendingAdvanceRfpCandidate,
  PendingAdvanceRfpDraft,
  buildAdvanceTargetPreviews,
  movePendingRfpsToAdvanceProcessing,
  scanPendingAdvanceRfpCandidates,
} from '../services/advanceRfpMigrationService';
import {
  formatPesoDisplay,
  matchesAccountAwareQuery,
  parseMoneyNumber,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { NumericDateInput } from './NumericDateInput';

interface PendingAdvanceRfpModalProps {
  snapshot: BillingWorkspaceSnapshot;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canApply?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onRefreshSnapshot: () => Promise<void>;
  onAppliedNotice?: (message: string) => void;
  onClose: () => void;
}

const DATE_SOURCE_BADGE: Record<
  AdvanceDateSource,
  { label: string; className: string }
> = {
  soa_due_date: {
    label: 'SOA Due Date',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  rfp_due_date: {
    label: 'RFP Due Date',
    className: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  rfp_date: {
    label: 'RFP Date',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  today: {
    label: 'Today (fallback)',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
  },
};

export function PendingAdvanceRfpModal({
  snapshot,
  dbConfig,
  currentUser,
  canApply = true,
  onRequestConfirm,
  onRefreshSnapshot,
  onAppliedNotice,
  onClose,
}: PendingAdvanceRfpModalProps) {
  const report = useMemo(() => scanPendingAdvanceRfpCandidates(snapshot), [snapshot]);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<
    'all' | 'rfp_no_match' | 'pending_cv' | 'pending_or' | 'deposit_verify'
  >('all');
  const [keepExistingRfpNo, setKeepExistingRfpNo] = useState(false);

  const [datesById, setDatesById] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isApplying, setIsApplying] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Initialize default per-row dates & selection whenever scan refreshes
  useEffect(() => {
    const nextDates: Record<string, string> = {};
    const nextSelected = new Set<string>();
    for (const c of report.candidates) {
      nextDates[c.id] = c.defaultSettlementDate;
      // Auto-select all ADV / advance matches except deposit-only rows that need manual verification
      if (!c.isAdvanceDepositOnly) {
        nextSelected.add(c.id);
      }
    }
    setDatesById(nextDates);
    setSelectedIds(nextSelected);
  }, [report]);

  const targetPreviews = useMemo(
    () => buildAdvanceTargetPreviews(snapshot, report.candidates, datesById, keepExistingRfpNo),
    [snapshot, report.candidates, datesById, keepExistingRfpNo]
  );

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return report.candidates.filter((c) => {
      if (filterMode === 'rfp_no_match' && !c.matchedRfpNo) return false;
      if (filterMode === 'pending_cv' && c.pendingStage !== 'Pending CV') return false;
      if (filterMode === 'pending_or' && c.pendingStage !== 'Pending OR') return false;
      if (filterMode === 'deposit_verify' && !c.isAdvanceDepositOnly) return false;
      if (!q) return true;
      const hay = [
        c.row.rfpNo,
        c.group.rfpNo,
        c.row.cvNumber,
        c.row.accountNo,
        c.row.requestId,
        c.row.developer,
        c.row.biller,
        c.row.month,
        c.row.year,
        c.row.payType,
        c.row.transactionType,
        c.row.rfpStatus,
        c.matchFields.join(' '),
      ].join(' ');
      return matchesAccountAwareQuery(hay, c.row.accountNo, q, snapshot);
    });
  }, [report.candidates, snapshot, searchQuery, filterMode]);

  const visibleSelectedCount = useMemo(
    () => filteredCandidates.filter((c) => selectedIds.has(c.id)).length,
    [filteredCandidates, selectedIds]
  );

  const selectedDrafts = useMemo<PendingAdvanceRfpDraft[]>(() => {
    const out: PendingAdvanceRfpDraft[] = [];
    for (const c of report.candidates) {
      if (!selectedIds.has(c.id)) continue;
      const prev = targetPreviews[c.id];
      if (!prev) continue;
      out.push({
        candidate: c,
        settlementDate: prev.settlementDate,
        targetRfpNo: prev.targetRfpNo,
        targetCvNumber: prev.targetCvNumber,
        targetRfpDate: prev.targetRfpDate,
        willAppendCvOr: prev.willAppendCvOr,
      });
    }
    return out;
  }, [report.candidates, selectedIds, targetPreviews]);

  const selectedTotalAmount = useMemo(
    () =>
      selectedDrafts.reduce(
        (sum, d) => sum + (parseMoneyNumber(d.candidate.row.rfpAmount) ?? 0),
        0
      ),
    [selectedDrafts]
  );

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

  const updateRowDate = (id: string, value: string) => {
    setDatesById((prev) => ({ ...prev, [id]: value }));
  };

  const executeMoveToAdvance = async (draftsToMove: PendingAdvanceRfpDraft[]) => {
    setIsApplying(true);
    setFeedback(null);
    setProgress({ done: 0, total: draftsToMove.length });
    try {
      const res = await movePendingRfpsToAdvanceProcessing(
        dbConfig,
        snapshot,
        draftsToMove,
        currentUser.username,
        {
          onProgress: (done, total) => setProgress({ done, total }),
        }
      );
      await onRefreshSnapshot();
      const onlineNote =
        res.onlineUpdatedCount > 0
          ? `, synced ${res.onlineUpdatedCount} linked Online_Payment row(s)`
          : '';
      const msg = `Moved ${res.movedCount} pending ADV RFP line${
        res.movedCount === 1 ? '' : 's'
      } to Advance Payment Processing (${res.cvOrCreatedCount} ADVANCE OR row${
        res.cvOrCreatedCount === 1 ? '' : 's'
      } created in CV_OR${onlineNote}).`;
      setFeedback({ type: 'success', text: msg });
      onAppliedNotice?.(msg);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to move RFPs to Advance Payment Processing.',
      });
    } finally {
      setIsApplying(false);
      setProgress(null);
    }
  };

  const handleRequestMove = () => {
    if (!canApply || selectedDrafts.length === 0 || isApplying) return;
    const draftsSnapshot = [...selectedDrafts];
    const pendingCvCount = draftsSnapshot.filter(
      (d) => d.candidate.pendingStage === 'Pending CV'
    ).length;
    const pendingOrCount = draftsSnapshot.filter(
      (d) => d.candidate.pendingStage === 'Pending OR'
    ).length;
    const renumberedCount = draftsSnapshot.filter(
      (d) =>
        d.targetRfpNo.trim().toLowerCase() !==
        (d.candidate.row.rfpNo || d.candidate.group.rfpNo || '').trim().toLowerCase()
    ).length;
    const cvOrToCreateCount = draftsSnapshot.filter((d) => d.willAppendCvOr).length;
    const sample = draftsSnapshot[0];

    onRequestConfirm({
      title: `Move ${draftsSnapshot.length} Pending RFP Line${
        draftsSnapshot.length === 1 ? '' : 's'
      } to Advance Payment Processing?`,
      description:
        'Updates each selected RFP_Request row to Pay Type = ADVANCE, RFP Status = Paid, assigns -ADV CV & settlement dates, appends matching ADVANCE receipt row(s) into CV_OR, and syncs outbound status feeds.',
      details: [
        `Target Sheets: RFP_Request (${draftsSnapshot.length} update${
          draftsSnapshot.length === 1 ? '' : 's'
        }) + CV_OR (${cvOrToCreateCount} ADVANCE receipt${
          cvOrToCreateCount === 1 ? '' : 's'
        }) + Outbound Status Feeds`,
        `Breakdown: ${pendingCvCount} Pending CV · ${pendingOrCount} Pending OR · Total ${formatPesoDisplay(
          selectedTotalAmount
        )}`,
        renumberedCount > 0
          ? `RFP Numbering: ${renumberedCount} row(s) standardized to unique YYYY-MM-NNNNNNN-ADV (e.g. ${sample.targetRfpNo} / ${sample.targetCvNumber})`
          : `RFP Numbering: Existing RFP Nos preserved (CV e.g. ${sample.targetCvNumber})`,
        `Audit Trail: Every row update and CV_OR insert is recorded in Audit_Change_Log.`,
      ],
      confirmLabel: `Yes, Move ${draftsSnapshot.length} to Advance Processing`,
      tone: 'primary',
      onConfirm: () => executeMoveToAdvance(draftsSnapshot),
    });
  };

  const renderMatchBadges = (c: PendingAdvanceRfpCandidate) => (
    <div className="mt-1 flex flex-wrap gap-1">
      {c.matchFields.map((field) => (
        <span
          key={field}
          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
            field === 'RFP No'
              ? 'border-indigo-200 bg-indigo-50 text-indigo-800'
              : field === 'Pay Type'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          Match: {field}
        </span>
      ))}
      {c.isAdvanceDepositOnly && (
        <span
          title="Matched only on Transaction Type = Advance Payment with a regular RFP No & non-advance Pay Type. Verify this is not an upfront cash/cheque deposit that still needs a real CV & OR."
          className="inline-block rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800"
        >
          Verify: Advance Deposit?
        </span>
      )}
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Temporary Tool: Pending CV and OR Advance RFP Check"
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-amber-50/75 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <FastForward className="h-4 w-4 text-amber-700 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900">
                Pending CV / OR &mdash; Advance RFP Check &amp; Migration
              </h2>
              <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
                Temporary Tool
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Scans all active RFPs currently <span className="font-semibold">Pending CV</span> or{' '}
              <span className="font-semibold">Pending OR (Cheque Released)</span> for the word{' '}
              <span className="font-mono font-semibold">ADV</span> or{' '}
              <span className="font-mono font-semibold">advance</span>, then moves selected rows
              into standard <span className="font-semibold">Advance Payment Processing</span>{' '}
              (<span className="font-mono">Pay Type = ADVANCE</span>, unique{' '}
              <span className="font-mono">-ADV</span> RFP &amp; CV,{' '}
              <span className="font-mono">RFP Status = Paid</span>, and{' '}
              <span className="font-mono">CV_OR = ADVANCE</span>).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
            aria-label="Close Advance RFP Check Modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3 sm:grid-cols-5">
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Pending CV/OR Scanned
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums">
              {report.totalPendingCvOrGroups}
              <span className="ml-1 text-[11px] font-normal text-slate-500">
                ({report.totalPendingCvOrRows} rows)
              </span>
            </div>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">
              Matched ADV / Advance
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-amber-900 tabular-nums">
              {report.matchedRowCount}
              <span className="ml-1 text-[11px] font-normal text-amber-700">
                ({report.matchedGroupCount} RFP{report.matchedGroupCount === 1 ? '' : 's'})
              </span>
            </div>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-indigo-800">
              RFP No Contains ADV
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-indigo-900 tabular-nums">
              {report.rfpNoMatchCount}
            </div>
          </div>
          <div className="rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-sky-800">
              Pending CV
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-sky-900 tabular-nums">
              {report.pendingCvRowCount}
            </div>
          </div>
          <div className="rounded-lg border border-teal-200 bg-teal-50/60 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-teal-800">
              Pending OR
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-teal-900 tabular-nums">
              {report.pendingOrRowCount}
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
                placeholder="Search RFP No, Account, Developer, Biller..."
                className="w-64 rounded-md border border-slate-300 py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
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
                  { id: 'all', label: `All (${report.matchedRowCount})` },
                  { id: 'rfp_no_match', label: `RFP No Match (${report.rfpNoMatchCount})` },
                  { id: 'pending_cv', label: `Pending CV (${report.pendingCvRowCount})` },
                  { id: 'pending_or', label: `Pending OR (${report.pendingOrRowCount})` },
                  ...(report.depositVerifyCount > 0
                    ? [
                        {
                          id: 'deposit_verify' as const,
                          label: `Deposit? (${report.depositVerifyCount})`,
                        },
                      ]
                    : []),
                ] as Array<{
                  id: 'all' | 'rfp_no_match' | 'pending_cv' | 'pending_or' | 'deposit_verify';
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
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700"
              title="Unchecked (default): assigns canonical unique YYYY-MM-NNNNNNN-ADV & CV-YYYY-MM-NNNNNNN-ADV per row. Checked: keeps existing RFP No as-is and only attaches -ADV CV + ADVANCE OR."
            >
              <input
                type="checkbox"
                checked={keepExistingRfpNo}
                onChange={(e) => setKeepExistingRfpNo(e.target.checked)}
                disabled={isApplying}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
              Keep existing RFP No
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
                {report.matchedRowCount === 0
                  ? 'No pending CV or OR RFPs contain ADV or advance!'
                  : 'No matched RFPs fit the current filter.'}
              </div>
              <p className="max-w-md text-xs text-slate-500">
                {report.matchedRowCount === 0
                  ? `Scanned ${report.totalPendingCvOrGroups} active pending CV/OR RFP batch${
                      report.totalPendingCvOrGroups === 1 ? '' : 'es'
                    } (${report.totalPendingCvOrRows} row${
                      report.totalPendingCvOrRows === 1 ? '' : 's'
                    }). None contained ADV or advance.`
                  : 'Clear your search query or switch filter tabs above to view all matched RFPs.'}
              </p>
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-center">Pick</th>
                  <th className="px-3 py-2.5">Current RFP &amp; Stage</th>
                  <th className="px-3 py-2.5">Account / Bill</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="px-3 py-2.5">Settlement Date</th>
                  <th className="px-3 py-2.5">Move To Advance Processing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredCandidates.map((c) => {
                  const isChecked = selectedIds.has(c.id);
                  const preview = targetPreviews[c.id];
                  const dateBadge = DATE_SOURCE_BADGE[c.dateSource];
                  const currentRfpNo = c.row.rfpNo || c.group.rfpNo || `Row #${c.row.rowIndex}`;
                  const currentCvNo = c.row.cvNumber || c.group.cvNumber || '';

                  return (
                    <tr
                      key={c.id}
                      className={
                        isChecked
                          ? 'bg-blue-50/35 hover:bg-blue-50/60'
                          : c.isAdvanceDepositOnly
                            ? 'bg-rose-50/20 hover:bg-rose-50/40'
                            : 'hover:bg-slate-50'
                      }
                    >
                      <td className="px-3 py-2.5 text-center align-top">
                        <button
                          type="button"
                          onClick={() => toggleSelect(c.id)}
                          disabled={isApplying}
                          className="mt-0.5 text-slate-600 hover:text-blue-700 disabled:opacity-40"
                          aria-label={`Toggle ${currentRfpNo} ${c.row.accountNo}`}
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
                            {currentRfpNo}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                              c.pendingStage === 'Pending CV'
                                ? 'border-sky-200 bg-sky-50 text-sky-800'
                                : 'border-teal-200 bg-teal-50 text-teal-800'
                            }`}
                          >
                            {c.pendingStage}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-600">
                          Pay Type:{' '}
                          <span className="font-medium text-slate-800">
                            {c.row.payType || c.group.payType || '—'}
                          </span>
                          {' · '}
                          Type:{' '}
                          <span className="font-medium text-slate-800">
                            {c.row.transactionType || '—'}
                          </span>
                        </div>
                        {currentCvNo && (
                          <div className="text-[11px] text-slate-500">
                            Existing CV: <span className="font-mono font-medium">{currentCvNo}</span>
                          </div>
                        )}
                        {renderMatchBadges(c)}
                      </td>

                      <td className="px-3 py-2.5 align-top">
                        <div className="font-mono font-semibold text-slate-900">
                          {c.row.accountNo || '—'}
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-slate-700">
                          {c.row.developer || c.group.developer || '—'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {c.row.biller || '—'} · {c.row.month} {c.row.year}
                        </div>
                        {c.row.requestId && (
                          <div className="font-mono text-[10px] text-slate-400">
                            SOA: {c.row.requestId}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatPesoDisplay(c.row.rfpAmount)}
                      </td>

                      <td className="px-3 py-2.5 align-top">
                        <div className="space-y-1">
                          <NumericDateInput
                            value={datesById[c.id] ?? c.defaultSettlementDate}
                            onChange={(val) => updateRowDate(c.id, val)}
                            disabled={isApplying || !canApply}
                            aria-label="Settlement Date"
                            className="w-[148px] rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-50"
                          />
                          <div>
                            <span
                              className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${dateBadge.className}`}
                            >
                              {dateBadge.label}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 align-top">
                        {preview && (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
                              <span className="font-semibold text-emerald-800">
                                {preview.targetRfpNo}
                              </span>
                              {preview.rfpNoWillChange && (
                                <span className="rounded bg-amber-100 px-1 py-0.5 text-[9px] font-sans font-bold uppercase text-amber-900">
                                  Renumbered
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-slate-700">
                              CV: <span className="font-semibold">{preview.targetCvNumber}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1 text-[10px]">
                              <span className="inline-flex items-center gap-0.5 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-800">
                                {c.pendingStage}
                                <ArrowRight className="h-2.5 w-2.5" />
                                Paid (ADVANCE)
                              </span>
                              {preview.willAppendCvOr ? (
                                <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-800">
                                  + CV_OR: ADVANCE
                                </span>
                              ) : (
                                <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
                                  CV_OR exists
                                </span>
                              )}
                            </div>
                          </div>
                        )}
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
                Processing {progress.done} / {progress.total} RFP row(s)...
              </span>
            ) : (
              <span>
                Selected{' '}
                <strong className="font-mono text-slate-900">{selectedDrafts.length}</strong> of{' '}
                <strong className="font-mono text-slate-900">{report.matchedRowCount}</strong>{' '}
                matched row{report.matchedRowCount === 1 ? '' : 's'}
                {selectedDrafts.length > 0 && (
                  <>
                    {' '}
                    · Total{' '}
                    <strong className="font-mono text-slate-900">
                      {formatPesoDisplay(selectedTotalAmount)}
                    </strong>
                  </>
                )}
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
                onClick={handleRequestMove}
                disabled={selectedDrafts.length === 0 || isApplying}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FastForward className="h-3.5 w-3.5" />
                Move to Advance Processing ({selectedDrafts.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
