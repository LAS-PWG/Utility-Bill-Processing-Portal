import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Split,
  Trash2,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  CreateRfpLineInput,
  RfpBatchGroup,
  RfpRecord,
  SOA_MONTH_OPTIONS,
  TransferRfpTargetInput,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  cancelAndTransferRfpBatch,
  formatPesoDisplay,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  matchesAccountAwareQuery,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
  previewCancelRfpImpact,
  resolveEbankingLookup,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate, getTodayIsoDate } from '../utils/billingUi';
import { NumericDateInput } from './NumericDateInput';
import { submitApprovalRequest } from '../services/approvalService';
import { ApprovalDiffItem } from '../types/approval';

export interface RfpTransferCompletedResult {
  sourceRfpNo: string;
  developer: string;
  createdRfpNos: string[];
  createdRowCount: number;
  returnedSoaCount: number;
}

interface RfpTransferModalProps {
  group: RfpBatchGroup;
  snapshot: BillingWorkspaceSnapshot;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canBypassApproval?: boolean;
  initialReason?: string;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onSwitchToCancelOnly?: (reason: string) => void;
  onTransferred: (result: RfpTransferCompletedResult) => Promise<void>;
  onApprovalSubmitted?: (notice: string) => void;
  onClose: () => void;
}

interface TargetRfpDraft {
  id: string;
  rfpYear: string;
  rfpMonth: string;
  rfpSeq: string;
  rfpDate: string;
  payType: string;
  expectedEbanking: string;
}

interface EditableTransferLine {
  uid: string;
  isOriginal: boolean;
  originalRow?: RfpRecord;
  destinationId: string; // TargetRfpDraft.id OR 'UNASSIGNED'
  soaId: string;
  accountNo: string;
  year: string;
  month: string;
  transactionType: string;
  biller: string;
  site: string;
  developer: string;
  submitted: string;
  link: string;
  dateFrom: string;
  dateTo: string;
  dueDate: string;
  consumption: string;
  amount: string;
  onlinePaymentRowIndex?: number;
  priorOnlineStatus?: string;
}

const TARGET_BADGE_STYLES = [
  'border-blue-200 bg-blue-50 text-blue-800',
  'border-indigo-200 bg-indigo-50 text-indigo-800',
  'border-teal-200 bg-teal-50 text-teal-800',
  'border-violet-200 bg-violet-50 text-violet-800',
  'border-cyan-200 bg-cyan-50 text-cyan-800',
  'border-amber-200 bg-amber-50 text-amber-800',
];

function composeRfpNumber(year: string, month: string, seq: string): {
  rfpNo: string;
  isValid: boolean;
  yearClean: string;
  monthPadded: string;
  seqPadded: string;
} {
  const yearClean = year.replace(/\D/g, '').slice(0, 4);
  const monthDigits = month.replace(/\D/g, '').slice(0, 2);
  const monthNum = Number(monthDigits);
  const monthPadded =
    monthDigits && monthNum >= 1 && monthNum <= 12 ? String(monthNum).padStart(2, '0') : '';
  const seqDigits = seq.replace(/\D/g, '').slice(0, 7);
  const seqPadded = seqDigits && Number(seqDigits) > 0 ? seqDigits.padStart(7, '0') : '';
  const isValid =
    /^\d{4}$/.test(yearClean) &&
    Number(yearClean) >= 2000 &&
    Boolean(monthPadded) &&
    Boolean(seqPadded);
  const rfpNo = isValid ? `${yearClean}-${monthPadded}-${seqPadded}` : '';
  return { rfpNo, isValid, yearClean, monthPadded, seqPadded };
}

function isLineModifiedFromOriginal(line: EditableTransferLine): boolean {
  const orig = line.originalRow;
  if (!orig) return true;
  const origAmt = (parseMoneyNumber(orig.rfpAmount) ?? 0).toFixed(2);
  const curAmt = (parseMoneyNumber(line.amount) ?? 0).toFixed(2);
  return (
    origAmt !== curAmt ||
    (orig.biller || '').trim() !== line.biller.trim() ||
    (orig.site || '').trim() !== line.site.trim() ||
    (orig.developer || '').trim() !== line.developer.trim() ||
    (orig.month || '').trim() !== line.month.trim() ||
    (orig.year || '').trim() !== line.year.trim() ||
    (orig.transactionType || 'Bills').trim() !== (line.transactionType || 'Bills').trim() ||
    (parseSheetDateToIso(orig.dateFrom) || orig.dateFrom || '').trim() !== line.dateFrom.trim() ||
    (parseSheetDateToIso(orig.dateTo) || orig.dateTo || '').trim() !== line.dateTo.trim() ||
    (parseSheetDateToIso(orig.dueDate) || orig.dueDate || '').trim() !== line.dueDate.trim() ||
    (orig.consumption || '').trim() !== line.consumption.trim()
  );
}

export const RfpTransferModal: React.FC<RfpTransferModalProps> = ({
  group,
  snapshot,
  dbConfig,
  currentUser,
  canBypassApproval = true,
  initialReason = '',
  onRequestConfirm,
  onSwitchToCancelOnly,
  onTransferred,
  onApprovalSubmitted,
  onClose,
}) => {
  const todayIso = getTodayIsoDate();
  const defaultYear = String(new Date().getFullYear());
  const defaultMonth = String(new Date().getMonth() + 1).padStart(2, '0');
  const defaultPayType = group.payType || (group.isOnlineLiquidation ? 'E-Banking' : 'Cheque');

  const [cancelReason, setCancelReason] = useState(initialReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [targets, setTargets] = useState<TargetRfpDraft[]>(() => [
    {
      id: 'target-1',
      rfpYear: defaultYear,
      rfpMonth: defaultMonth,
      rfpSeq: '',
      rfpDate: todayIso,
      payType: defaultPayType,
      expectedEbanking: group.expectedEbanking || '',
    },
  ]);

  const [lines, setLines] = useState<EditableTransferLine[]>(() =>
    group.rows.map((r, idx) => ({
      uid: `orig-${r.rowIndex}-${idx}`,
      isOriginal: true,
      originalRow: r,
      destinationId: 'target-1',
      soaId: r.requestId || '',
      accountNo: r.accountNo || '',
      year: r.year || '',
      month: r.month || '',
      transactionType: r.transactionType || 'Bills',
      biller: r.biller || '',
      site: r.site || '',
      developer: r.developer || group.developer || '',
      submitted: parseSheetDateToIso(r.submitted) || r.submitted || '',
      link: r.link || '',
      dateFrom: parseSheetDateToIso(r.dateFrom) || r.dateFrom || '',
      dateTo: parseSheetDateToIso(r.dateTo) || r.dateTo || '',
      dueDate: parseSheetDateToIso(r.dueDate) || r.dueDate || '',
      consumption: r.consumption || '',
      amount: r.rfpAmount || '',
    }))
  );

  const [expandedEditUids, setExpandedEditUids] = useState<Record<string, boolean>>({});
  const [showAddSoaDrawer, setShowAddSoaDrawer] = useState(false);
  const [addSoaSearch, setAddSoaSearch] = useState('');
  const [addSoaTargetId, setAddSoaTargetId] = useState('target-1');

  const activeRfpNoSet = useMemo(() => {
    const set = new Set<string>();
    const devNorm = (group.developer || group.rows[0]?.developer || '').trim().toLowerCase();
    for (const g of snapshot.rfpGroups || []) {
      if (
        !g.isCancelled &&
        g.rfpNo &&
        (!devNorm || (g.developer || '').trim().toLowerCase() === devNorm)
      ) {
        set.add(g.rfpNo.trim().toLowerCase());
      }
    }
    return set;
  }, [snapshot.rfpGroups, group.developer, group.rows]);

  const payTypeOptions = useMemo(() => {
    const set = new Set<string>(['Cheque', 'E-Banking', 'Cheque-URGENT']);
    if (group.payType?.trim()) set.add(group.payType.trim());
    for (const pm of snapshot.payMethodLookups || []) {
      if (pm.payMethod?.trim()) set.add(pm.payMethod.trim());
    }
    return Array.from(set);
  }, [group.payType, snapshot.payMethodLookups]);

  const transactionTypeOptions = useMemo(() => {
    const set = new Set<string>(['Bills', 'Transaction Fee', 'Transfer Fee', 'Convenience Fee']);
    for (const t of snapshot.transactionTypes || []) {
      if (t.trim()) set.add(t.trim());
    }
    return Array.from(set);
  }, [snapshot.transactionTypes]);

  // Eligible extra SOAs / Online Payments (same Developer & Payee, not currently in any active RFP or already added here)
  const existingLineSoaIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of snapshot.rfpAll || []) {
      if (!r.isCancelled && r.requestId) set.add(r.requestId.trim().toLowerCase());
    }
    for (const l of lines) {
      if (l.soaId.trim()) set.add(l.soaId.trim().toLowerCase());
    }
    return set;
  }, [snapshot.rfpAll, lines]);

  const eligibleExtraSoas = useMemo(() => {
    const q = addSoaSearch.trim().toLowerCase();
    const targetDev = (group.developer || group.rows[0]?.developer || '').trim().toLowerCase();
    const targetPayee = (group.rows[0]?.biller || group.billerSummary || '').trim().toLowerCase();
    const out: Array<{ key: string; label: string; sublabel: string; line: Omit<EditableTransferLine, 'uid' | 'isOriginal' | 'destinationId'> }> = [];

    if (group.isOnlineLiquidation) {
      const soaById = new Map(
        (snapshot.soaAll || []).map((s) => [s.soaId.trim().toLowerCase(), s])
      );
      for (const op of snapshot.onlinePaymentRows || []) {
        if (isMovedToChequeStatus(op.status)) continue;
        const stLow = (op.status || '').toLowerCase();
        if (
          stLow.includes('liquidat') ||
          stLow.includes('rfp created') ||
          stLow.includes('consolidated into') ||
          stLow.includes('cancel')
        ) {
          continue;
        }
        if (op.soaId && existingLineSoaIds.has(op.soaId.trim().toLowerCase())) continue;
        const soa = op.soaId ? soaById.get(op.soaId.trim().toLowerCase()) : undefined;
        const dev = (op.developer || soa?.developer || '').trim();
        const payee = (op.payee || soa?.payee || '').trim();
        if (targetDev && dev.toLowerCase() !== targetDev) continue;
        if (targetPayee && payee.toLowerCase() !== targetPayee) continue;
        const hay = `${op.soaId} ${op.accountNo} ${payee} ${op.month} ${op.year}`;
        if (q && !matchesAccountAwareQuery(hay, op.accountNo, q, snapshot)) continue;
        out.push({
          key: `op-${op.rowIndex}`,
          label: `${op.accountNo} · ${op.month} ${op.year}`,
          sublabel: `${isOnlinePaymentRecordPaid(op) ? 'Paid Online' : 'Queued Online'} · ${formatPesoDisplay(op.totalDue || soa?.totalDue || '0')}`,
          line: {
            soaId: op.soaId,
            accountNo: op.accountNo,
            year: op.year || soa?.year || '',
            month: op.month || soa?.month || '',
            transactionType: op.type || soa?.type || 'Bills',
            biller: payee,
            site: soa?.site || '',
            developer: dev,
            submitted: soa?.dateSubmitted || '',
            link: op.link || soa?.link || '',
            dateFrom: soa?.from || '',
            dateTo: soa?.to || '',
            dueDate: op.dueDate || soa?.dueDate || '',
            consumption: soa?.consumption || '',
            amount: op.totalDue || soa?.totalDue || '',
            onlinePaymentRowIndex: op.rowIndex,
            priorOnlineStatus: op.status || 'Paid',
          },
        });
      }
    } else {
      for (const soa of snapshot.soaWithoutRfp || []) {
        if (soa.isCancelled || soa.hasRfp || soa.isInOnlinePayment || !soa.requiresDisbursement) {
          continue;
        }
        if (soa.soaId && existingLineSoaIds.has(soa.soaId.trim().toLowerCase())) continue;
        if (targetDev && soa.developer.trim().toLowerCase() !== targetDev) continue;
        if (targetPayee && soa.payee.trim().toLowerCase() !== targetPayee) continue;
        const hay = `${soa.soaId} ${soa.accountNo} ${soa.payee} ${soa.site} ${soa.month} ${soa.year}`;
        if (q && !matchesAccountAwareQuery(hay, soa.accountNo, q, snapshot)) continue;
        out.push({
          key: `soa-${soa.rowIndex}`,
          label: `${soa.accountNo} · ${soa.month} ${soa.year}`,
          sublabel: `${soa.site || '—'} · ${soa.type || 'Bills'} · ${formatPesoDisplay(soa.totalDue)}`,
          line: {
            soaId: soa.soaId,
            accountNo: soa.accountNo,
            year: soa.year,
            month: soa.month,
            transactionType: soa.type || 'Bills',
            biller: soa.payee,
            site: soa.site,
            developer: soa.developer,
            submitted: soa.dateSubmitted,
            link: soa.link,
            dateFrom: soa.from,
            dateTo: soa.to,
            dueDate: soa.dueDate,
            consumption: soa.consumption,
            amount: soa.totalDue,
          },
        });
      }
    }
    return out;
  }, [addSoaSearch, group, snapshot, existingLineSoaIds]);

  // Compute per-target diagnostics, totals, and validation
  const targetStats = useMemo(() => {
    const composedByTarget = targets.map((t) => ({
      target: t,
      composed: composeRfpNumber(t.rfpYear, t.rfpMonth, t.rfpSeq),
    }));

    const rfpNoCounts = new Map<string, number>();
    for (const item of composedByTarget) {
      if (item.composed.isValid) {
        const low = item.composed.rfpNo.toLowerCase();
        rfpNoCounts.set(low, (rfpNoCounts.get(low) || 0) + 1);
      }
    }

    const sourceRfpLower = group.rfpNo.trim().toLowerCase();

    return composedByTarget.map(({ target, composed }, index) => {
      const assignedLines = lines.filter((l) => l.destinationId === target.id);
      const totalAmount = assignedLines.reduce(
        (sum, l) => sum + (parseMoneyNumber(l.amount) ?? 0),
        0
      );
      const low = composed.rfpNo.toLowerCase();
      const isSameAsSource = composed.isValid && low === sourceRfpLower;
      const isDuplicateActive = composed.isValid && !isSameAsSource && activeRfpNoSet.has(low);
      const isDuplicateTarget = composed.isValid && (rfpNoCounts.get(low) || 0) > 1;
      const hasInvalidAmount = assignedLines.some((l) => (parseMoneyNumber(l.amount) ?? 0) <= 0);

      let statusError: string | null = null;
      if (assignedLines.length === 0) {
        statusError = 'No lines assigned (assign lines or remove this split RFP)';
      } else if (!composed.isValid) {
        statusError = 'Enter a valid YYYY-MM-NNNNNNN RFP number';
      } else if (isSameAsSource) {
        statusError = 'Must differ from the cancelled RFP number';
      } else if (isDuplicateActive) {
        statusError = `RFP ${composed.rfpNo} already exists as an active RFP for ${group.developer || 'this developer'}`;
      } else if (isDuplicateTarget) {
        statusError = `Duplicate RFP number ${composed.rfpNo} in this split`;
      } else if (hasInvalidAmount) {
        statusError = 'One or more assigned lines have a zero or invalid amount';
      }

      return {
        index,
        target,
        composed,
        assignedLines,
        totalAmount,
        isSameAsSource,
        isDuplicateActive,
        isDuplicateTarget,
        statusError,
      };
    });
  }, [targets, lines, group.rfpNo, activeRfpNoSet]);

  const unassignedOriginalLines = useMemo(
    () => lines.filter((l) => l.isOriginal && l.destinationId === 'UNASSIGNED'),
    [lines]
  );

  const transferredLineCount = useMemo(
    () => lines.filter((l) => l.destinationId !== 'UNASSIGNED').length,
    [lines]
  );

  const modifiedLineCount = useMemo(
    () => lines.filter((l) => l.destinationId !== 'UNASSIGNED' && isLineModifiedFromOriginal(l)).length,
    [lines]
  );

  // Preview which Online_Payment rows will be restored (strictly untransferred original lines)
  const untransferredOnlineRestores = useMemo(() => {
    if (!group.isOnlineLiquidation) return [];
    const impact = previewCancelRfpImpact(group, snapshot);
    const transferredSoaSet = new Set(
      lines
        .filter((l) => l.destinationId !== 'UNASSIGNED' && l.soaId.trim())
        .map((l) => l.soaId.trim().toLowerCase())
    );
    return impact.onlineRestores.filter((item) => {
      const key = (item.op.soaId || '').trim().toLowerCase();
      return !key || !transferredSoaSet.has(key);
    });
  }, [group, snapshot, lines]);

  const activeReadyTargets = useMemo(
    () => targetStats.filter((ts) => ts.assignedLines.length > 0),
    [targetStats]
  );

  const validationError = useMemo(() => {
    if (transferredLineCount === 0) {
      return 'Assign at least 1 line to a replacement RFP (or switch to Cancel Only to return all SOAs).';
    }
    const emptyTarget = targetStats.find((ts) => ts.assignedLines.length === 0);
    if (emptyTarget) {
      return `RFP #${emptyTarget.index + 1} has 0 assigned lines. Assign at least 1 line or remove it.`;
    }
    const firstIssue = targetStats.find((ts) => ts.statusError);
    if (firstIssue) {
      return `RFP #${firstIssue.index + 1}: ${firstIssue.statusError}`;
    }
    return null;
  }, [transferredLineCount, targetStats]);

  // Handlers
  const handleAddTargetRfp = () => {
    const nextNum = targets.length + 1;
    const nextId = `target-${Date.now()}-${nextNum}`;
    setTargets((prev) => [
      ...prev,
      {
        id: nextId,
        rfpYear: prev[0]?.rfpYear || defaultYear,
        rfpMonth: prev[0]?.rfpMonth || defaultMonth,
        rfpSeq: '',
        rfpDate: prev[0]?.rfpDate || todayIso,
        payType: prev[0]?.payType || defaultPayType,
        expectedEbanking: prev[0]?.expectedEbanking || group.expectedEbanking || '',
      },
    ]);
  };

  const handleRemoveTargetRfp = (targetId: string) => {
    if (targets.length <= 1) return;
    const fallbackId = targets.find((t) => t.id !== targetId)?.id || 'UNASSIGNED';
    setTargets((prev) => prev.filter((t) => t.id !== targetId));
    setLines((prev) =>
      prev.map((l) => (l.destinationId === targetId ? { ...l, destinationId: fallbackId } : l))
    );
    if (addSoaTargetId === targetId) setAddSoaTargetId(fallbackId);
  };

  const updateTarget = (targetId: string, patch: Partial<TargetRfpDraft>) => {
    setTargets((prev) => prev.map((t) => (t.id === targetId ? { ...t, ...patch } : t)));
  };

  const updateLine = (uid: string, patch: Partial<EditableTransferLine>) => {
    setLines((prev) => prev.map((l) => (l.uid === uid ? { ...l, ...patch } : l)));
  };

  const resetOriginalLine = (uid: string) => {
    setLines((prev) =>
      prev.map((l) => {
        if (l.uid !== uid || !l.originalRow) return l;
        const r = l.originalRow;
        return {
          ...l,
          biller: r.biller || '',
          site: r.site || '',
          developer: r.developer || group.developer || '',
          year: r.year || '',
          month: r.month || '',
          transactionType: r.transactionType || 'Bills',
          dateFrom: parseSheetDateToIso(r.dateFrom) || r.dateFrom || '',
          dateTo: parseSheetDateToIso(r.dateTo) || r.dateTo || '',
          dueDate: parseSheetDateToIso(r.dueDate) || r.dueDate || '',
          consumption: r.consumption || '',
          amount: r.rfpAmount || '',
        };
      })
    );
  };

  const handleAssignAllToFirst = () => {
    const firstId = targets[0]?.id;
    if (!firstId) return;
    setLines((prev) => prev.map((l) => ({ ...l, destinationId: firstId })));
  };

  const handleUnassignAll = () => {
    setLines((prev) =>
      prev
        .filter((l) => l.isOriginal)
        .map((l) => ({ ...l, destinationId: 'UNASSIGNED' }))
    );
  };

  const handleSplitOnePerAccount = () => {
    if (lines.length <= 1) return;
    const base = targets[0];
    const nextTargets: TargetRfpDraft[] = lines.map((_, idx) => ({
      id: idx === 0 && base ? base.id : `target-split-${Date.now()}-${idx + 1}`,
      rfpYear: base?.rfpYear || defaultYear,
      rfpMonth: base?.rfpMonth || defaultMonth,
      rfpSeq: idx === 0 && base ? base.rfpSeq : '',
      rfpDate: base?.rfpDate || todayIso,
      payType: base?.payType || defaultPayType,
      expectedEbanking: base?.expectedEbanking || group.expectedEbanking || '',
    }));
    setTargets(nextTargets);
    setLines((prev) =>
      prev.map((l, idx) => ({
        ...l,
        destinationId: nextTargets[idx].id,
      }))
    );
  };

  const handleAddExtraSoa = (item: (typeof eligibleExtraSoas)[number]) => {
    const destId = targets.some((t) => t.id === addSoaTargetId)
      ? addSoaTargetId
      : targets[0]?.id || 'UNASSIGNED';
    setLines((prev) => [
      ...prev,
      {
        uid: `extra-${item.key}-${Date.now()}`,
        isOriginal: false,
        destinationId: destId,
        ...item.line,
      },
    ]);
  };

  const handleRemoveExtraLine = (uid: string) => {
    setLines((prev) => prev.filter((l) => l.uid !== uid));
  };

  const handleRequestTransferConfirm = () => {
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);

    const payloadTargets: TransferRfpTargetInput[] = activeReadyTargets.map((ts) => ({
      rfpNo: ts.composed.rfpNo,
      rfpDate: ts.target.rfpDate || todayIso,
      payType: ts.target.payType || defaultPayType,
      expectedEbanking: ts.target.expectedEbanking || undefined,
      lines: ts.assignedLines.map(
        (l): CreateRfpLineInput => ({
          soaId: l.soaId,
          accountNo: l.accountNo,
          year: l.year,
          month: l.month,
          transactionType: l.transactionType || 'Bills',
          biller: l.biller,
          site: l.site,
          developer: l.developer,
          submitted: l.submitted,
          link: l.link,
          dateFrom: l.dateFrom,
          dateTo: l.dateTo,
          dueDate: l.dueDate,
          consumption: l.consumption,
          amount: l.amount,
          onlinePaymentRowIndex: l.onlinePaymentRowIndex,
          priorOnlineStatus: l.priorOnlineStatus,
        })
      ),
    }));

    const targetSummaryLines = activeReadyTargets.map(
      (ts, i) =>
        `New RFP #${i + 1}: ${ts.composed.rfpNo} (${ts.assignedLines.length} line${
          ts.assignedLines.length === 1 ? '' : 's'
        } · ${formatPesoDisplay(String(ts.totalAmount))} · ${ts.target.payType})`
    );

    const newRfpCount = payloadTargets.length;

    onRequestConfirm({
      title: `Cancel RFP ${group.rfpNo} & Transfer to ${newRfpCount} New RFP${
        newRfpCount > 1 ? 's' : ''
      }`,
      description: `Cancel ${group.rfpNo} (archived permanently in Cancelled RFPs) and atomically create ${newRfpCount} replacement RFP${
        newRfpCount > 1 ? 's' : ''
      }? Each new RFP will automatically display "Cancelled RFP: ${group.rfpNo}" at the top of the printed form.${
        unassignedOriginalLines.length > 0
          ? ` ${unassignedOriginalLines.length} untransferred SOA(s) will return to Without RFP.`
          : ''
      }`,
      details: [
        `Cancelled RFP: ${group.rfpNo} (${group.accountCount} original line(s) · ${formatPesoDisplay(String(group.totalAmount))})`,
        ...targetSummaryLines,
        `Top Printed Reference: "Cancelled RFP: ${group.rfpNo}"`,
        ...(unassignedOriginalLines.length > 0
          ? [
              `Returning to Without RFP (${unassignedOriginalLines.length}): ${unassignedOriginalLines
                .map((l) => `${l.accountNo} (${l.month} ${l.year})`)
                .join(', ')}`,
            ]
          : ['All original lines are being transferred (0 left behind)']),
        ...(untransferredOnlineRestores.length > 0
          ? [
              `Online_Payment Restores (${untransferredOnlineRestores.length}): ${untransferredOnlineRestores
                .map((r) => `${r.op.accountNo} → ${r.restoreStatus}`)
                .join('; ')}`,
            ]
          : []),
        ...(cancelReason.trim() ? [`Cancellation Reason: ${cancelReason.trim()}`] : []),
        newRfpCount > 1
          ? 'After transfer: Redirects to the RFP List (CV Releasing) so you can print each new RFP.'
          : 'After transfer: Opens the Print Window immediately for the new RFP.',
      ],
      confirmLabel: canBypassApproval
        ? `Confirm Cancel & Create ${newRfpCount} RFP${newRfpCount > 1 ? 's' : ''}`
        : 'Submit Transfer for Approval',
      tone: 'danger',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          if (!canBypassApproval) {
            const diffs: ApprovalDiffItem[] = [
              {
                field: `Cancel Source RFP`,
                before: `Active ${group.rfpNo} (${group.accountCount} line(s))`,
                after: `Cancelled & transferred into ${payloadTargets.map((t) => t.rfpNo).join(', ')}`,
              },
              ...payloadTargets.map((t) => ({
                field: `New RFP ${t.rfpNo}`,
                before: 'New',
                after: `${t.lines.length} line(s) · ${t.payType} · RFP Date ${t.rfpDate}`,
              })),
              ...(unassignedOriginalLines.length > 0
                ? [
                    {
                      field: 'Return to Without RFP',
                      before: `In ${group.rfpNo}`,
                      after: `${unassignedOriginalLines.length} line(s) returned`,
                    },
                  ]
                : []),
            ];
            const created = await submitApprovalRequest(dbConfig, {
              requestType: 'RFP_TRANSFER',
              targetLabel: `RFP ${group.rfpNo} → ${payloadTargets.map((t) => t.rfpNo).join(', ')}`,
              targetKey: group.rfpNo,
              summary: `Cancel & transfer RFP ${group.rfpNo} into ${payloadTargets.length} new RFP(s)`,
              reason: cancelReason.trim() || `RFP transfer requested for ${group.rfpNo}`,
              diffs,
              payload: {
                type: 'RFP_TRANSFER',
                rfpNo: group.rfpNo,
                developer: group.developer,
                groupKey: group.groupKey,
                cancelReason: cancelReason.trim(),
                targets: payloadTargets,
              },
              requestedBy: currentUser.username,
              requestedByName: currentUser.fullName || currentUser.username,
            });
            onApprovalSubmitted?.(
              `Submitted approval request ${created.approvalId} to transfer RFP ${group.rfpNo}.`
            );
            onClose();
            return;
          }
          const res = await cancelAndTransferRfpBatch(
            dbConfig,
            group,
            payloadTargets,
            snapshot,
            currentUser.username,
            cancelReason
          );
          await onTransferred({
            sourceRfpNo: group.rfpNo,
            developer: group.developer,
            ...res,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to cancel and transfer RFP.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Cancel &amp; Transfer RFP {group.rfpNo} to New RFP(s)
              </h3>
              <p className="text-[11px] text-slate-600">
                {group.developer || '—'} · {group.billerSummary} ·{' '}
                {group.isOnlineLiquidation ? 'Online Liquidation' : 'Regular Cheque'} ·{' '}
                {group.accountCount} original line{group.accountCount === 1 ? '' : 's'} (
                {formatPesoDisplay(String(group.totalAmount))})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onSwitchToCancelOnly && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onSwitchToCancelOnly(cancelReason)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                Switch to Cancel Only
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded p-1.5 text-slate-500 hover:bg-slate-200/70"
              aria-label="Close Transfer RFP Modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {/* Top Bar: Cancellation Reason + Auto Top-Banner Notice */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="md:col-span-7">
              <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                Cancellation Reason (Archived on Cancelled RFP {group.rfpNo})
              </label>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Split by account, revised amount, changed mode of payment, reissued RFP..."
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="md:col-span-5 flex items-end">
              <div className="w-full rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-[11px] text-indigo-950">
                <div className="font-semibold text-indigo-900">
                  Auto-Printed Header on New RFP(s)
                </div>
                <div className="mt-0.5 font-mono text-[11px] font-bold text-indigo-800">
                  Cancelled RFP: {group.rfpNo}
                </div>
              </div>
            </div>
          </div>

          {/* SECTION 1: Target Replacement RFP(s) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold text-slate-900">
                  1. Replacement RFP{targets.length > 1 ? 's' : ''} ({targets.length})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Enter the official 3-part RFP number for each replacement RFP. Add splits to move lines into separate RFPs.
                </p>
              </div>
              <button
                type="button"
                onClick={handleAddTargetRfp}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 bg-blue-50 px-3 py-1.5 text-[11px] font-semibold text-blue-800 hover:bg-blue-100"
              >
                <Split className="h-3.5 w-3.5" />
                + Split into Another RFP
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {targetStats.map(({ index, target, composed, assignedLines, totalAmount, statusError }) => {
                const badgeCls = TARGET_BADGE_STYLES[index % TARGET_BADGE_STYLES.length];
                const isEbanking =
                  target.payType.toLowerCase().includes('ebanking') ||
                  target.payType.toLowerCase().includes('e-banking');
                const ebMatch = resolveEbankingLookup(
                  snapshot.ebankingLookups,
                  target.expectedEbanking
                );

                return (
                  <div
                    key={target.id}
                    className={`rounded-lg border bg-white p-3 space-y-2.5 ${
                      statusError ? 'border-amber-300' : 'border-emerald-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${badgeCls}`}
                        >
                          RFP #{index + 1}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-700">
                          {assignedLines.length} line{assignedLines.length === 1 ? '' : 's'} ·{' '}
                          <span className="font-mono font-bold text-slate-900">
                            {formatPesoDisplay(String(totalAmount))}
                          </span>
                        </span>
                      </div>
                      {targets.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveTargetRfp(target.id)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-red-600 hover:bg-red-50"
                          title="Remove this split RFP"
                        >
                          <Trash2 className="h-3 w-3" /> Remove
                        </button>
                      )}
                    </div>

                    {/* 3-Part Official RFP Number */}
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <label className="text-[10.5px] font-semibold text-slate-600">
                          Official RFP Number (YYYY-MM-NNNNNNN)
                        </label>
                        {composed.isValid && !statusError ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> {composed.rfpNo}
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-amber-700">
                            {statusError || 'Incomplete'}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 font-mono">
                        <input
                          type="text"
                          maxLength={4}
                          value={target.rfpYear}
                          onChange={(e) =>
                            updateTarget(target.id, {
                              rfpYear: e.target.value.replace(/\D/g, '').slice(0, 4),
                            })
                          }
                          placeholder="YYYY"
                          className="w-16 rounded border border-slate-300 px-2 py-1 text-center text-xs font-semibold focus:border-blue-600 focus:outline-none"
                        />
                        <span className="text-slate-400 font-bold">-</span>
                        <input
                          type="text"
                          maxLength={2}
                          value={target.rfpMonth}
                          onChange={(e) =>
                            updateTarget(target.id, {
                              rfpMonth: e.target.value.replace(/\D/g, '').slice(0, 2),
                            })
                          }
                          onBlur={() => {
                            const n = Number(target.rfpMonth);
                            if (n >= 1 && n <= 12) {
                              updateTarget(target.id, { rfpMonth: String(n).padStart(2, '0') });
                            }
                          }}
                          placeholder="MM"
                          className="w-12 rounded border border-slate-300 px-2 py-1 text-center text-xs font-semibold focus:border-blue-600 focus:outline-none"
                        />
                        <span className="text-slate-400 font-bold">-</span>
                        <input
                          type="text"
                          maxLength={7}
                          value={target.rfpSeq}
                          onChange={(e) =>
                            updateTarget(target.id, {
                              rfpSeq: e.target.value.replace(/\D/g, '').slice(0, 7),
                            })
                          }
                          onBlur={() => {
                            const d = target.rfpSeq.replace(/\D/g, '');
                            if (d && Number(d) > 0) {
                              updateTarget(target.id, { rfpSeq: d.padStart(7, '0') });
                            }
                          }}
                          placeholder="0001234"
                          className="flex-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-bold tracking-wider focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* RFP Date & Pay Type */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-0.5 block text-[10.5px] font-semibold text-slate-600">
                          RFP Date
                        </label>
                        <NumericDateInput
                          value={target.rfpDate}
                          onChange={(val) => updateTarget(target.id, { rfpDate: val })}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[10.5px] font-semibold text-slate-600">
                          Mode / Pay Type
                        </label>
                        <select
                          value={target.payType}
                          onChange={(e) => updateTarget(target.id, { payType: e.target.value })}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs focus:border-blue-600 focus:outline-none"
                        >
                          {payTypeOptions.map((pt) => (
                            <option key={pt} value={pt}>
                              {pt}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {isEbanking && (snapshot.ebankingLookups || []).length > 0 && (
                      <div>
                        <label className="mb-0.5 block text-[10.5px] font-semibold text-slate-600">
                          E-Banking Account
                        </label>
                        <select
                          value={ebMatch?.remark || target.expectedEbanking}
                          onChange={(e) =>
                            updateTarget(target.id, { expectedEbanking: e.target.value })
                          }
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs focus:border-blue-600 focus:outline-none"
                        >
                          <option value="">Default / Auto</option>
                          {(snapshot.ebankingLookups || []).map((eb) => (
                            <option key={`${eb.remark}-${eb.accountNo}`} value={eb.remark}>
                              {eb.remark} — {eb.accountName} ({eb.accountNo})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* SECTION 2: Line Assignment & Edit Before Transfer */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div>
                <h4 className="text-xs font-bold text-slate-900">
                  2. Assign &amp; Edit Lines Before Transfer ({transferredLineCount} transferring ·{' '}
                  {unassignedOriginalLines.length} returning to Without RFP
                  {modifiedLineCount > 0 ? ` · ${modifiedLineCount} edited` : ''})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Move all lines to RFP #1, split lines across multiple RFPs, leave lines untransferred to return them to Without RFP, or edit amounts &amp; details before transferring.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleAssignAllToFirst}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  All → RFP #1
                </button>
                {lines.length > 1 && lines.length <= 8 && (
                  <button
                    type="button"
                    onClick={handleSplitOnePerAccount}
                    className="rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[10.5px] font-semibold text-blue-800 hover:bg-blue-100"
                  >
                    Split 1 per Line
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleUnassignAll}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Clear Assignments
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddSoaDrawer((v) => !v)}
                  className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[10.5px] font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Plus className="h-3 w-3" /> Add Available SOA
                </button>
              </div>
            </div>

            {/* Optional Add Available SOA Drawer */}
            {showAddSoaDrawer && (
              <div className="border-b border-emerald-200 bg-emerald-50/50 px-3.5 py-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={addSoaSearch}
                      onChange={(e) => setAddSoaSearch(e.target.value)}
                      placeholder="Search available SOAs (same Developer & Payee)..."
                      className="w-full rounded border border-slate-300 bg-white py-1 pl-8 pr-7 text-xs focus:border-emerald-600 focus:outline-none"
                    />
                    {addSoaSearch && (
                      <button
                        type="button"
                        onClick={() => setAddSoaSearch('')}
                        aria-label="Clear search"
                        title="Clear search"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-slate-600">Add into:</span>
                    <select
                      value={addSoaTargetId}
                      onChange={(e) => setAddSoaTargetId(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      {targetStats.map((ts) => (
                        <option key={ts.target.id} value={ts.target.id}>
                          RFP #{ts.index + 1}
                          {ts.composed.isValid ? ` (${ts.composed.rfpNo})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {eligibleExtraSoas.length === 0 ? (
                  <p className="text-[11px] text-slate-500">
                    No other available {group.isOnlineLiquidation ? 'Online Payment' : 'Without RFP'} SOAs match {group.developer} / {group.billerSummary}.
                  </p>
                ) : (
                  <div className="max-h-32 overflow-y-auto divide-y divide-emerald-100 rounded border border-emerald-200 bg-white">
                    {eligibleExtraSoas.slice(0, 25).map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                      >
                        <div>
                          <span className="font-mono font-bold text-slate-900">{item.label}</span>
                          <span className="ml-2 text-slate-500">{item.sublabel}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAddExtraSoa(item)}
                          className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-emerald-800"
                        >
                          <Plus className="h-3 w-3" /> Add
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Lines Table */}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Destination RFP</th>
                    <th className="px-3 py-2">Account / SOA</th>
                    <th className="px-3 py-2">Period &amp; Type</th>
                    <th className="px-3 py-2">Biller / Site</th>
                    <th className="px-3 py-2">Due Date</th>
                    <th className="px-3 py-2 text-right">RFP Amount (Editable)</th>
                    <th className="px-3 py-2 text-right">Edit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line) => {
                    const isUnassigned = line.destinationId === 'UNASSIGNED';
                    const isEdited = line.isOriginal && isLineModifiedFromOriginal(line);
                    const isEditOpen = Boolean(expandedEditUids[line.uid]);

                    return (
                      <React.Fragment key={line.uid}>
                        <tr
                          className={
                            isUnassigned
                              ? 'bg-amber-50/50 text-slate-500'
                              : 'hover:bg-slate-50/80'
                          }
                        >
                          <td className="px-3 py-2 whitespace-nowrap">
                            <select
                              value={line.destinationId}
                              onChange={(e) =>
                                updateLine(line.uid, { destinationId: e.target.value })
                              }
                              className={`rounded border px-2 py-1 text-[11px] font-semibold focus:outline-none ${
                                isUnassigned
                                  ? 'border-amber-300 bg-amber-100/70 text-amber-900'
                                  : 'border-blue-300 bg-blue-50/70 text-blue-900'
                              }`}
                            >
                              {targetStats.map((ts) => (
                                <option key={ts.target.id} value={ts.target.id}>
                                  RFP #{ts.index + 1}
                                  {ts.composed.isValid ? ` (${ts.composed.rfpNo})` : ''}
                                </option>
                              ))}
                              {line.isOriginal && (
                                <option value="UNASSIGNED">
                                  Return to Without RFP (Do Not Transfer)
                                </option>
                              )}
                            </select>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5 font-mono font-bold text-slate-900">
                              <span>{line.accountNo || '—'}</span>
                              {!line.isOriginal && (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.2 font-sans text-[9.5px] font-semibold text-emerald-800">
                                  Added
                                </span>
                              )}
                              {isEdited && (
                                <span className="rounded bg-indigo-100 px-1.5 py-0.2 font-sans text-[9.5px] font-semibold text-indigo-800">
                                  Edited
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500">
                              {line.soaId || 'Manual'}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-medium text-slate-800">
                              {line.month} {line.year}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {line.transactionType || 'Bills'}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-800">{line.biller || '—'}</div>
                            <div className="text-[10px] text-slate-500">
                              {line.site || '—'} · {line.developer || '—'}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-slate-700">
                            {line.dueDate ? formatDisplayDate(line.dueDate) : '—'}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <input
                              type="text"
                              inputMode="decimal"
                              disabled={isUnassigned}
                              value={line.amount}
                              onChange={(e) => updateLine(line.uid, { amount: e.target.value })}
                              className="w-28 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs font-bold text-slate-900 focus:border-blue-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
                            />
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {!isUnassigned && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedEditUids((prev) => ({
                                      ...prev,
                                      [line.uid]: !prev[line.uid],
                                    }))
                                  }
                                  className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] font-semibold ${
                                    isEditOpen
                                      ? 'border-blue-400 bg-blue-50 text-blue-800'
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  <Pencil className="h-3 w-3" />
                                  {isEditOpen ? (
                                    <ChevronUp className="h-3 w-3" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" />
                                  )}
                                </button>
                              )}
                              {!line.isOriginal && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveExtraLine(line.uid)}
                                  className="rounded p-1 text-red-600 hover:bg-red-50"
                                  title="Remove added SOA"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Expandable Inline Field Editor */}
                        {isEditOpen && !isUnassigned && (
                          <tr className="bg-blue-50/40">
                            <td colSpan={7} className="px-4 py-3">
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold text-blue-900">
                                    Edit Line Fields Before Transfer ({line.accountNo})
                                  </span>
                                  {line.isOriginal && isEdited && (
                                    <button
                                      type="button"
                                      onClick={() => resetOriginalLine(line.uid)}
                                      className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-blue-700 hover:underline"
                                    >
                                      <RotateCcw className="h-3 w-3" /> Reset to Original
                                    </button>
                                  )}
                                </div>
                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Biller / Payee
                                    </label>
                                    <input
                                      type="text"
                                      value={line.biller}
                                      onChange={(e) =>
                                        updateLine(line.uid, { biller: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Site
                                    </label>
                                    <input
                                      type="text"
                                      value={line.site}
                                      onChange={(e) =>
                                        updateLine(line.uid, { site: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Month
                                    </label>
                                    <select
                                      value={line.month}
                                      onChange={(e) =>
                                        updateLine(line.uid, { month: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    >
                                      {SOA_MONTH_OPTIONS.map((m) => (
                                        <option key={m} value={m}>
                                          {m}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Year
                                    </label>
                                    <input
                                      type="text"
                                      value={line.year}
                                      onChange={(e) =>
                                        updateLine(line.uid, {
                                          year: e.target.value.replace(/\D/g, '').slice(0, 4),
                                        })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Transaction Type
                                    </label>
                                    <select
                                      value={line.transactionType}
                                      onChange={(e) =>
                                        updateLine(line.uid, { transactionType: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    >
                                      {transactionTypeOptions.map((t) => (
                                        <option key={t} value={t}>
                                          {t}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Cycle From
                                    </label>
                                    <NumericDateInput
                                      value={line.dateFrom}
                                      onChange={(val) => updateLine(line.uid, { dateFrom: val })}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Cycle To
                                    </label>
                                    <NumericDateInput
                                      value={line.dateTo}
                                      onChange={(val) => updateLine(line.uid, { dateTo: val })}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Due Date
                                    </label>
                                    <NumericDateInput
                                      value={line.dueDate}
                                      onChange={(val) => updateLine(line.uid, { dueDate: val })}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Consumption
                                    </label>
                                    <input
                                      type="text"
                                      value={line.consumption}
                                      onChange={(e) =>
                                        updateLine(line.uid, { consumption: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                                      Developer
                                    </label>
                                    <input
                                      type="text"
                                      value={line.developer}
                                      onChange={(e) =>
                                        updateLine(line.uid, { developer: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                    />
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* SECTION 3: What Will Change (Honoring Old Cancel Rules + Post-Transfer Print Redirect) */}
          <div className="rounded-lg border border-amber-200 bg-amber-50/75 p-3.5 text-[11px] text-amber-950 space-y-1.5">
            <div className="font-bold text-amber-900">What will change (Follows All RFP Cancellation Rules)</div>
            <div className="flex items-start gap-2">
              <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
              <span>
                Original RFP <strong className="font-mono">{group.rfpNo}</strong> will be marked{' '}
                <strong>Cancelled</strong> and permanently archived in <strong>4. Cancelled RFPs</strong> with a direct link to the replacement RFP(s).
              </span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
              <span>
                <strong>{activeReadyTargets.length}</strong> new RFP
                {activeReadyTargets.length === 1 ? '' : 's'} ({transferredLineCount} line
                {transferredLineCount === 1 ? '' : 's'}) will be created atomically, each automatically displaying{' '}
                <strong className="font-mono">&quot;Cancelled RFP: {group.rfpNo}&quot;</strong> at the top of the printed RFP form.
              </span>
            </div>
            {unassignedOriginalLines.length > 0 && (
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                <span>
                  <strong>{unassignedOriginalLines.length}</strong> untransferred SOA
                  {unassignedOriginalLines.length === 1 ? '' : 's'} will return to{' '}
                  <strong>Without RFP</strong>
                  {untransferredOnlineRestores.length > 0
                    ? ` (and ${untransferredOnlineRestores.length} Online_Payment row(s) restored to their prior status)`
                    : ''}
                  .
                </span>
              </div>
            )}
            <div className="flex items-start gap-2 pt-1 border-t border-amber-200/80 text-amber-900">
              <Printer className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-700" />
              <span>
                {activeReadyTargets.length > 1 ? (
                  <>
                    <strong>Multiple RFPs created ({activeReadyTargets.length}):</strong> After transfer, you will be directed to the{' '}
                    <strong>RFP List (2. RFP &amp; CV Releasing)</strong> with quick-print buttons for every new RFP.
                  </>
                ) : (
                  <>
                    <strong>Single RFP created:</strong> After transfer, the{' '}
                    <strong>Print Window</strong> will open automatically for the new RFP.
                  </>
                )}
              </span>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div className="text-[11px] text-slate-600">
            {validationError ? (
              <span className="font-medium text-amber-700">{validationError}</span>
            ) : (
              <span className="font-semibold text-emerald-700">
                Ready to cancel {group.rfpNo} and create {activeReadyTargets.length} replacement RFP
                {activeReadyTargets.length === 1 ? '' : 's'}.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || Boolean(validationError)}
              onClick={handleRequestTransferConfirm}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              {busy
                ? 'Transferring…'
                : `Cancel & Transfer to ${activeReadyTargets.length || 1} New RFP${
                    activeReadyTargets.length > 1 ? 's' : ''
                  }`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
