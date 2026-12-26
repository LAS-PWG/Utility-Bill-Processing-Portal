import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  CheckSquare,
  FastForward,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot, RfpBatchGroup } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  AdvanceDateSource,
  PendingAdvanceRfpDraft,
  buildAdvanceTargetPreviews,
  buildPendingAdvanceCandidatesFromGroups,
  forceRfpsToZeroBill,
  movePendingRfpsToAdvanceProcessing,
} from '../services/advanceRfpMigrationService';
import {
  formatPesoDisplay,
  isMovedToChequeStatus,
  parseMoneyNumber,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { NumericDateInput } from './NumericDateInput';

export type ForceRfpProcessMode = 'advance' | 'zero_bill';

interface ForceRfpAdvOrZeroModalProps {
  snapshot: BillingWorkspaceSnapshot;
  selectedGroups: RfpBatchGroup[];
  initialMode?: ForceRfpProcessMode;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canApply?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onRefreshSnapshot: () => Promise<void>;
  onAppliedNotice?: (message: string) => void;
  onCompleted?: () => void;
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

/**
 * TEMPORARY MODAL — Force selected Pending CV / Pending OR RFP(s) through either:
 *  1) Advance Payment Processing (`Pay Type = ADVANCE`, `-ADV` RFP/CV, `RFP Status = Paid`, `CV_OR = ADVANCE`)
 *  2) Zero Bill Processing (Cancels RFP as `Zero Bill`, zeroes linked SOA to ₱0.00 so it auto-closes as `Zero Bill`,
 *     and closes any linked Online_Payment row as `Cancelled (Zero Bill)`).
 *
 * Tracked in Monitored Temporary / Non-Primary Code Registry for future removal.
 */
export function ForceRfpAdvOrZeroModal({
  snapshot,
  selectedGroups,
  initialMode = 'advance',
  dbConfig,
  currentUser,
  canApply = true,
  onRequestConfirm,
  onRefreshSnapshot,
  onAppliedNotice,
  onCompleted,
  onClose,
}: ForceRfpAdvOrZeroModalProps) {
  const [mode, setMode] = useState<ForceRfpProcessMode>(initialMode);
  const [keepExistingRfpNo, setKeepExistingRfpNo] = useState(false);
  const [zeroOutLinkedSoas, setZeroOutLinkedSoas] = useState(true);
  const [zeroReasonNote, setZeroReasonNote] = useState('');

  const candidates = useMemo(
    () => buildPendingAdvanceCandidatesFromGroups(snapshot, selectedGroups),
    [snapshot, selectedGroups]
  );

  const activeOnlineSoaIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const op of snapshot.onlinePaymentRows || []) {
      if (isMovedToChequeStatus(op.status)) continue;
      const stLow = (op.status || '').trim().toLowerCase();
      if (stLow.includes('consolidated into') || stLow.includes('cancel')) continue;
      if (op.soaId) set.add(op.soaId.trim().toLowerCase());
    }
    return set;
  }, [snapshot.onlinePaymentRows]);

  const [datesById, setDatesById] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isApplying, setIsApplying] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  useEffect(() => {
    const nextDates: Record<string, string> = {};
    const nextSelected = new Set<string>();
    for (const c of candidates) {
      nextDates[c.id] = c.defaultSettlementDate;
      nextSelected.add(c.id);
    }
    setDatesById(nextDates);
    setSelectedIds(nextSelected);
  }, [candidates]);

  const targetPreviews = useMemo(
    () => buildAdvanceTargetPreviews(snapshot, candidates, datesById, keepExistingRfpNo),
    [snapshot, candidates, datesById, keepExistingRfpNo]
  );

  const selectedCandidates = useMemo(
    () => candidates.filter((c) => selectedIds.has(c.id)),
    [candidates, selectedIds]
  );

  const selectedAdvanceDrafts = useMemo<PendingAdvanceRfpDraft[]>(() => {
    const out: PendingAdvanceRfpDraft[] = [];
    for (const c of selectedCandidates) {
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
  }, [selectedCandidates, targetPreviews]);

  const selectedTotalAmount = useMemo(
    () =>
      selectedCandidates.reduce(
        (sum, c) => sum + (parseMoneyNumber(c.row.rfpAmount) ?? 0),
        0
      ),
    [selectedCandidates]
  );

  const selectedLinkedSoaCount = useMemo(() => {
    const seen = new Set<number>();
    for (const c of selectedCandidates) {
      if (c.matchedSoa) seen.add(c.matchedSoa.rowIndex);
    }
    return seen.size;
  }, [selectedCandidates]);

  const selectedLinkedOnlineCount = useMemo(() => {
    const seen = new Set<string>();
    for (const c of selectedCandidates) {
      const key = (c.row.requestId || c.matchedSoa?.soaId || '').trim().toLowerCase();
      if (key && activeOnlineSoaIdSet.has(key)) seen.add(key);
    }
    return seen.size;
  }, [selectedCandidates, activeOnlineSoaIdSet]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === candidates.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(candidates.map((c) => c.id)));
    }
  };

  const executeForceAdvance = async (draftsToMove: PendingAdvanceRfpDraft[]) => {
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
          moduleSource: 'Force ADV / Zero Bill Tool [TEMP]',
          onProgress: (done, total) => setProgress({ done, total }),
        }
      );
      await onRefreshSnapshot();
      const onlineNote =
        res.onlineUpdatedCount > 0
          ? `, synced ${res.onlineUpdatedCount} linked Online_Payment row(s)`
          : '';
      const msg = `Forced ${res.movedCount} RFP line${
        res.movedCount === 1 ? '' : 's'
      } through Advance Payment Processing (${res.cvOrCreatedCount} ADVANCE receipt${
        res.cvOrCreatedCount === 1 ? '' : 's'
      } created in CV_OR${onlineNote}).`;
      onAppliedNotice?.(msg);
      onCompleted?.();
      onClose();
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to force selected RFP(s) to Advance Payment Processing.',
      });
    } finally {
      setIsApplying(false);
      setProgress(null);
    }
  };

  const executeForceZeroBill = async () => {
    const items = [...selectedCandidates];
    setIsApplying(true);
    setFeedback(null);
    setProgress({ done: 0, total: items.length });
    try {
      const res = await forceRfpsToZeroBill(
        dbConfig,
        snapshot,
        items,
        currentUser.username,
        {
          zeroOutLinkedSoas,
          reasonNote: zeroReasonNote,
          onProgress: (done, total) => setProgress({ done, total }),
        }
      );
      await onRefreshSnapshot();
      const parts = [
        `cancelled ${res.cancelledRfpCount} RFP line${res.cancelledRfpCount === 1 ? '' : 's'} as Zero Bill`,
      ];
      if (res.zeroedSoaCount > 0) {
        parts.push(
          `zeroed ${res.zeroedSoaCount} linked SOA row${res.zeroedSoaCount === 1 ? '' : 's'} to ₱0.00 (auto-closed)`
        );
      }
      if (res.closedOnlineCount > 0) {
        parts.push(
          `closed ${res.closedOnlineCount} linked Online_Payment row${res.closedOnlineCount === 1 ? '' : 's'}`
        );
      }
      const msg = `Forced Zero Bill complete: ${parts.join(', ')}.`;
      onAppliedNotice?.(msg);
      onCompleted?.();
      onClose();
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to force selected RFP(s) through Zero Bill Processing.',
      });
    } finally {
      setIsApplying(false);
      setProgress(null);
    }
  };

  const handleConfirmTrigger = () => {
    if (!canApply || selectedCandidates.length === 0 || isApplying) return;

    if (mode === 'advance') {
      const draftsSnapshot = [...selectedAdvanceDrafts];
      const cvOrToCreateCount = draftsSnapshot.filter((d) => d.willAppendCvOr).length;
      const sample = draftsSnapshot[0];
      const rfpLabels = Array.from(
        new Set(draftsSnapshot.map((d) => d.candidate.row.rfpNo || d.candidate.group.rfpNo))
      );

      onRequestConfirm({
        title: `Force ${draftsSnapshot.length} RFP Line${
          draftsSnapshot.length === 1 ? '' : 's'
        } into Advance Payment Processing?`,
        description:
          'Updates each selected RFP_Request row to Pay Type = ADVANCE, RFP Status = Paid, assigns -ADV CV & settlement dates, appends matching ADVANCE receipt row(s) in CV_OR, and syncs outbound status feeds.',
        details: [
          `Selected RFPs (${rfpLabels.length}): ${rfpLabels.slice(0, 6).join(', ')}${
            rfpLabels.length > 6 ? ` +${rfpLabels.length - 6} more` : ''
          }`,
          `Target Sheets: RFP_Request (${draftsSnapshot.length} update${
            draftsSnapshot.length === 1 ? '' : 's'
          }) + CV_OR (${cvOrToCreateCount} ADVANCE receipt${
            cvOrToCreateCount === 1 ? '' : 's'
          })${selectedLinkedOnlineCount > 0 ? ` + Online_Payment (${selectedLinkedOnlineCount} sync)` : ''}`,
          `Total Amount: ${formatPesoDisplay(selectedTotalAmount)}`,
          keepExistingRfpNo
            ? `RFP Numbering: Existing RFP No(s) preserved (CV e.g. ${sample.targetCvNumber})`
            : `RFP Numbering: Standardized to unique YYYY-MM-NNNNNNN-ADV (e.g. ${sample.targetRfpNo} / ${sample.targetCvNumber})`,
          'Audit Trail: Every row update and CV_OR insert is recorded in Audit_Change_Log.',
        ],
        confirmLabel: `Yes, Force Advance (${draftsSnapshot.length})`,
        tone: 'primary',
        onConfirm: () => executeForceAdvance(draftsSnapshot),
      });
      return;
    }

    const rfpLabels = Array.from(
      new Set(selectedCandidates.map((c) => c.row.rfpNo || c.group.rfpNo))
    );
    onRequestConfirm({
      title: `Force ${selectedCandidates.length} RFP Line${
        selectedCandidates.length === 1 ? '' : 's'
      } into Zero Bill Processing?`,
      description: zeroOutLinkedSoas
        ? 'Cancels the selected RFP_Request row(s) as Zero Bill, updates each linked SOA row to ₱0.00 so it auto-closes as Zero Bill (never re-entering Online or RFP queues), closes any linked Online_Payment row, and syncs outbound status feeds.'
        : 'Cancels the selected RFP_Request row(s) as Zero Bill without changing linked SOA amounts (and closes any linked Online_Payment row).',
      details: [
        `Selected RFPs (${rfpLabels.length}): ${rfpLabels.slice(0, 6).join(', ')}${
          rfpLabels.length > 6 ? ` +${rfpLabels.length - 6} more` : ''
        }`,
        `RFP_Request: ${selectedCandidates.length} row(s) → Cancelled (Zero Bill)`,
        zeroOutLinkedSoas
          ? `SOA: ${selectedLinkedSoaCount} linked SOA row(s) → Arrear 0.00 / Current 0.00 / Total Due 0.00 (Auto-Closed as Zero Bill)`
          : 'SOA: Linked SOA rows left unchanged (unchecked)',
        ...(selectedLinkedOnlineCount > 0
          ? [`Online_Payment: ${selectedLinkedOnlineCount} linked row(s) → Cancelled (Zero Bill)`]
          : []),
        ...(zeroReasonNote.trim() ? [`Reason Note: ${zeroReasonNote.trim()}`] : []),
        'Audit Trail: All RFP, SOA, and Online_Payment updates are recorded in Audit_Change_Log.',
      ],
      confirmLabel: `Yes, Force Zero Bill (${selectedCandidates.length})`,
      tone: 'danger',
      onConfirm: executeForceZeroBill,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Temporary Tool: Force Selected RFP to Advance or Zero Bill Process"
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div
          className={`flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5 ${
            mode === 'advance' ? 'bg-amber-50/80' : 'bg-indigo-50/80'
          }`}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {mode === 'advance' ? (
                <FastForward className="h-4 w-4 shrink-0 text-amber-700" />
              ) : (
                <Ban className="h-4 w-4 shrink-0 text-indigo-700" />
              )}
              <h2 className="text-sm font-bold text-slate-900">
                Force Selected RFP(s) &mdash; Advance or Zero Bill Process
              </h2>
              <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
                Temporary Tool
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {mode === 'advance' ? (
                <>
                  Forces the selected Pending CV / Cheque Released RFP line(s) straight into{' '}
                  <span className="font-semibold">Advance Payment Processing</span> (
                  <span className="font-mono">Pay Type = ADVANCE</span>,{' '}
                  <span className="font-mono">-ADV</span> RFP &amp; CV,{' '}
                  <span className="font-mono">RFP Status = Paid</span>, and{' '}
                  <span className="font-mono">CV_OR = ADVANCE</span>).
                </>
              ) : (
                <>
                  Forces the selected Pending CV / Cheque Released RFP line(s) through{' '}
                  <span className="font-semibold">Zero Bill Processing</span> (cancels the RFP as{' '}
                  <span className="font-mono">Zero Bill</span>, zeroes linked SOA rows to{' '}
                  <span className="font-mono">₱0.00</span> so they auto-close as{' '}
                  <span className="font-semibold">Zero Bill</span>, and closes any linked Online row).
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
            aria-label="Close Force ADV / Zero Bill Modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher & Options Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs">
          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
            <button
              type="button"
              onClick={() => setMode('advance')}
              disabled={isApplying}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'advance'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <FastForward className="h-3.5 w-3.5" />
              1. Force Advance Process
            </button>
            <button
              type="button"
              onClick={() => setMode('zero_bill')}
              disabled={isApplying}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'zero_bill'
                  ? 'bg-indigo-700 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Ban className="h-3.5 w-3.5" />
              2. Force Zero Bill Process
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {mode === 'advance' ? (
              <label
                className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700"
                title="Unchecked (default): assigns canonical unique YYYY-MM-NNNNNNN-ADV & CV-YYYY-MM-NNNNNNN-ADV per row. Checked: preserves existing RFP No and attaches -ADV CV + ADVANCE OR."
              >
                <input
                  type="checkbox"
                  checked={keepExistingRfpNo}
                  onChange={(e) => setKeepExistingRfpNo(e.target.checked)}
                  disabled={isApplying}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600"
                />
                Keep existing RFP No
              </label>
            ) : (
              <>
                <label
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700"
                  title="Sets linked SOA Arrear, Current Due, and Total Due to 0.00 (and clears Amount Before Due) so the SOA auto-closes as Zero Bill instead of returning to Without RFP."
                >
                  <input
                    type="checkbox"
                    checked={zeroOutLinkedSoas}
                    onChange={(e) => setZeroOutLinkedSoas(e.target.checked)}
                    disabled={isApplying}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                  />
                  Zero out linked SOA to ₱0.00 (Auto-Close)
                </label>
                <input
                  type="text"
                  value={zeroReasonNote}
                  onChange={(e) => setZeroReasonNote(e.target.value)}
                  disabled={isApplying}
                  placeholder="Optional reason note..."
                  className="w-52 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                />
              </>
            )}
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
          {candidates.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-xs text-slate-500">
              <AlertTriangle className="h-8 w-8 text-amber-500" />
              <p className="font-semibold text-slate-800">
                No eligible active RFP lines found in the current selection.
              </p>
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-center">
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      disabled={isApplying}
                      title="Toggle all lines"
                      className="text-slate-600 hover:text-slate-900"
                    >
                      {selectedIds.size === candidates.length ? (
                        <CheckSquare className="h-4 w-4 text-blue-700" />
                      ) : (
                        <Square className="h-4 w-4 text-slate-400" />
                      )}
                    </button>
                  </th>
                  <th className="px-3 py-2.5">Current RFP &amp; Stage</th>
                  <th className="px-3 py-2.5">Account / Bill</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  {mode === 'advance' && <th className="px-3 py-2.5">Settlement Date</th>}
                  <th className="px-3 py-2.5">
                    {mode === 'advance'
                      ? 'Advance Processing Preview'
                      : 'Zero Bill Processing Preview'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {candidates.map((c) => {
                  const isChecked = selectedIds.has(c.id);
                  const preview = targetPreviews[c.id];
                  const dateBadge = DATE_SOURCE_BADGE[c.dateSource];
                  const currentRfpNo = c.row.rfpNo || c.group.rfpNo || `Row #${c.row.rowIndex}`;
                  const currentCvNo = c.row.cvNumber || c.group.cvNumber || '';
                  const onlineKey = (c.row.requestId || c.matchedSoa?.soaId || '')
                    .trim()
                    .toLowerCase();
                  const hasActiveOnline = Boolean(onlineKey && activeOnlineSoaIdSet.has(onlineKey));

                  return (
                    <tr
                      key={c.id}
                      className={
                        isChecked
                          ? 'bg-blue-50/30 hover:bg-blue-50/55'
                          : 'opacity-60 hover:bg-slate-50'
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
                            Existing CV:{' '}
                            <span className="font-mono font-medium">{currentCvNo}</span>
                          </div>
                        )}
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
                        {(c.row.requestId || c.matchedSoa?.soaId) && (
                          <div className="font-mono text-[10px] text-slate-400">
                            SOA: {c.row.requestId || c.matchedSoa?.soaId}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatPesoDisplay(c.row.rfpAmount)}
                      </td>

                      {mode === 'advance' && (
                        <td className="px-3 py-2.5 align-top">
                          <div className="space-y-1">
                            <NumericDateInput
                              value={datesById[c.id] ?? c.defaultSettlementDate}
                              onChange={(val) =>
                                setDatesById((prev) => ({ ...prev, [c.id]: val }))
                              }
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
                      )}

                      <td className="px-3 py-2.5 align-top">
                        {mode === 'advance' ? (
                          preview && (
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
                                CV:{' '}
                                <span className="font-semibold">{preview.targetCvNumber}</span>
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
                                {hasActiveOnline && (
                                  <span className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-semibold text-teal-800">
                                    Online → Paid &amp; Liquidated
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        ) : (
                          <div className="space-y-1 text-[10.5px]">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="inline-flex items-center gap-0.5 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 font-semibold text-rose-800">
                                RFP: {c.pendingStage}
                                <ArrowRight className="h-2.5 w-2.5" />
                                Cancelled (Zero Bill)
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              {c.matchedSoa ? (
                                zeroOutLinkedSoas ? (
                                  <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-800">
                                    SOA {c.matchedSoa.soaId} → ₱0.00 (Zero Bill Auto-Close)
                                  </span>
                                ) : (
                                  <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
                                    SOA {c.matchedSoa.soaId} unchanged
                                  </span>
                                )
                              ) : (
                                <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
                                  No linked SOA row (RFP cancel only)
                                </span>
                              )}
                              {hasActiveOnline && (
                                <span className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-semibold text-slate-700">
                                  Online → Cancelled (Zero Bill)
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
                <strong className="font-mono text-slate-900">
                  {selectedCandidates.length}
                </strong>{' '}
                of <strong className="font-mono text-slate-900">{candidates.length}</strong> line
                {candidates.length === 1 ? '' : 's'} across{' '}
                <strong className="font-mono text-slate-900">{selectedGroups.length}</strong> RFP
                {selectedGroups.length === 1 ? '' : 's'}
                {selectedCandidates.length > 0 && (
                  <>
                    {' '}
                    · Total{' '}
                    <strong className="font-mono text-slate-900">
                      {formatPesoDisplay(selectedTotalAmount)}
                    </strong>
                  </>
                )}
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
              Cancel
            </button>
            {canApply && (
              <button
                type="button"
                onClick={handleConfirmTrigger}
                disabled={selectedCandidates.length === 0 || isApplying}
                className={`inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-semibold text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-50 ${
                  mode === 'advance'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-indigo-700 hover:bg-indigo-800'
                }`}
              >
                {mode === 'advance' ? (
                  <>
                    <FastForward className="h-3.5 w-3.5" />
                    Force Advance Process ({selectedCandidates.length})
                  </>
                ) : (
                  <>
                    <Ban className="h-3.5 w-3.5" />
                    Force Zero Bill Process ({selectedCandidates.length})
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
