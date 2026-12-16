/**
 * TEMPORARY / SAFE-TO-REMOVE CODE (Monitored Registry Item #4)
 *
 * Temporary Previous Advances Audit Modal (`TempAdvanceAuditModal`).
 * Lets authorized operators inspect all previous advance-settled SOAs, verify
 * existing `-ADV` RFP / CV / `CV_OR` (`ADVANCE`) tags, review advance deposits
 * and legacy 2026 advance rows, and selectively backfill un-RFP'd advance SOAs.
 *
 * Safe removal once advance audit/backfill is complete:
 *   1. Delete `src/components/TempAdvanceAuditModal.tsx`.
 *   2. Remove the temporary `Check Previous Advances` button & modal import in
 *      `src/components/SoaDirectoryView.tsx`.
 */

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  X,
  Zap,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  CvOrRecord,
  MigratedBillRecord,
  RfpRecord,
  SoaRecord,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  autoProcessAdvanceSoas,
  autoSyncPrfOutboundFeedSilent,
  classifySoaBillingTreatment,
  formatPesoDisplay,
  generateNextAdvanceRfpAndCvNumbers,
  isAutoAdvanceBillingTreatment,
  parseSheetDateToIso,
  patchSnapshotAfterAutoAdvance,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { exportRowsToCsv, formatDisplayDate } from '../utils/billingUi';

type AuditTab = 'pending' | 'processed' | 'deposits_partial' | 'legacy_2026';

interface TempAdvanceAuditModalProps {
  snapshot: BillingWorkspaceSnapshot;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canEdit: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onSnapshotUpdated: (next: BillingWorkspaceSnapshot, notice: string) => void;
  onRefresh: () => Promise<void>;
  onClose: () => void;
}

interface ProcessedAuditRow {
  key: string;
  soa: SoaRecord | null;
  rfp: RfpRecord | null;
  cvOrs: CvOrRecord[];
  accountNo: string;
  period: string;
  payee: string;
  developer: string;
  dueDate: string;
  totalDue: string;
  treatmentLabel: string;
  hasPayType: boolean;
  hasRfpNo: boolean;
  hasAdvSuffixRfp: boolean;
  hasCvNo: boolean;
  hasAdvSuffixCv: boolean;
  hasAdvanceOr: boolean;
  datesMatchDue: boolean;
  missingTags: string[];
}

export function TempAdvanceAuditModal({
  snapshot,
  dbConfig,
  currentUser,
  canEdit,
  onRequestConfirm,
  onSnapshotUpdated,
  onRefresh,
  onClose,
}: TempAdvanceAuditModalProps) {
  const [activeTab, setActiveTab] = useState<AuditTab>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // 1. Pending un-RFP'd advance-settled SOAs (full_advance / overpayment_credit)
  const pendingRows = useMemo(() => {
    const reservedRfp = new Set<string>();
    const reservedCv = new Set<string>();
    return (snapshot.soaAll || [])
      .filter((s) => !s.isCancelled && !s.hasRfp && isAutoAdvanceBillingTreatment(s.billingTreatment))
      .map((soa) => {
        const effectiveDue = parseSheetDateToIso(soa.dueDate) || soa.dueDate || soa.to || '';
        const preview = generateNextAdvanceRfpAndCvNumbers(
          snapshot,
          effectiveDue,
          reservedRfp,
          reservedCv
        );
        return {
          soa,
          effectiveDue,
          previewRfpNo: preview.rfpNo,
          previewCvNo: preview.cvNumber,
        };
      });
  }, [snapshot]);

  const [selectedRowIndices, setSelectedRowIndices] = useState<Set<number>>(
    () => new Set(pendingRows.map((p) => p.soa.rowIndex))
  );

  // Keep selection synced when pendingRows shrinks/changes
  useEffect(() => {
    setSelectedRowIndices((prev) => {
      const valid = new Set(pendingRows.map((p) => p.soa.rowIndex));
      const next = new Set<number>();
      prev.forEach((idx) => {
        if (valid.has(idx)) next.add(idx);
      });
      if (next.size === 0 && pendingRows.length > 0 && prev.size === 0) {
        pendingRows.forEach((p) => next.add(p.soa.rowIndex));
      }
      return next;
    });
  }, [pendingRows]);

  // 2. Already processed advances (linked RFPs on full_advance / overpayment_credit SOAs, or -ADV / ADVANCE RFPs)
  const processedRows = useMemo<ProcessedAuditRow[]>(() => {
    const rfpBySoaId = new Map<string, RfpRecord>();
    const rfpByRfpNo = new Map<string, RfpRecord>();
    const cvOrByRfpNo = new Map<string, CvOrRecord[]>();

    for (const o of snapshot.cvOrAll || []) {
      const k = (o.rfpNo || '').trim().toLowerCase();
      if (!k) continue;
      const list = cvOrByRfpNo.get(k) || [];
      list.push(o);
      cvOrByRfpNo.set(k, list);
    }

    for (const r of snapshot.rfpAll || []) {
      if (r.isCancelled) continue;
      if (r.requestId) rfpBySoaId.set(r.requestId.trim().toLowerCase(), r);
      if (r.rfpNo) rfpByRfpNo.set(r.rfpNo.trim().toLowerCase(), r);
    }

    const seenRfpRowIdx = new Set<number>();
    const rows: ProcessedAuditRow[] = [];

    const buildAudit = (soa: SoaRecord | null, rfp: RfpRecord | null): ProcessedAuditRow => {
      const rfpNo = (rfp?.rfpNo || soa?.matchedRfpRef || '').trim();
      const cvNo = (rfp?.cvNumber || soa?.matchedCvNo || '').trim();
      const cvOrs = rfpNo ? cvOrByRfpNo.get(rfpNo.toLowerCase()) || [] : [];
      const dueDate = parseSheetDateToIso(rfp?.dueDate || soa?.dueDate || '') || rfp?.dueDate || soa?.dueDate || '';
      const rfpDate = parseSheetDateToIso(rfp?.rfpDate || '') || rfp?.rfpDate || '';
      const cvDate = parseSheetDateToIso(rfp?.cvDate || '') || rfp?.cvDate || '';
      const payDate = parseSheetDateToIso(rfp?.paymentDate || '') || rfp?.paymentDate || '';

      const hasPayType = Boolean((rfp?.payType || '').trim());
      const hasRfpNo = Boolean(rfpNo);
      const hasAdvSuffixRfp = rfpNo.toUpperCase().endsWith('-ADV');
      const hasCvNo = Boolean(cvNo);
      const hasAdvSuffixCv = cvNo.toUpperCase().endsWith('-ADV');
      const hasAdvanceOr = cvOrs.some((o) => (o.receiptType || '').trim().toUpperCase().includes('ADVANCE'));
      const datesMatchDue = Boolean(
        dueDate &&
          rfpDate === dueDate &&
          cvDate === dueDate &&
          payDate === dueDate &&
          (cvOrs.length === 0 || cvOrs.some((o) => (parseSheetDateToIso(o.receiptDate) || o.receiptDate) === dueDate))
      );

      const missingTags: string[] = [];
      if (!hasPayType) missingTags.push('Pay Type');
      if (!hasRfpNo) missingTags.push('RFP No');
      if (!hasCvNo) missingTags.push('CV No');
      if (!hasAdvanceOr) missingTags.push('CV_OR (ADVANCE)');
      if (!payDate) missingTags.push('Payment Date');

      const treatmentLabel =
        soa?.billingTreatment === 'overpayment_credit'
          ? 'Credit Carryover'
          : soa?.billingTreatment === 'full_advance'
          ? 'Full Advance'
          : 'Auto-Advance RFP';

      return {
        key: `${soa?.rowIndex ?? 'nosoa'}-${rfp?.rowIndex ?? 'norfp'}`,
        soa,
        rfp,
        cvOrs,
        accountNo: soa?.accountNo || rfp?.accountNo || '',
        period: `${soa?.month || rfp?.month || ''} ${soa?.year || rfp?.year || ''}`.trim(),
        payee: soa?.payee || rfp?.biller || '',
        developer: soa?.developer || rfp?.developer || '',
        dueDate,
        totalDue: soa?.totalDue || rfp?.rfpAmount || '0.00',
        treatmentLabel,
        hasPayType,
        hasRfpNo,
        hasAdvSuffixRfp,
        hasCvNo,
        hasAdvSuffixCv,
        hasAdvanceOr,
        datesMatchDue,
        missingTags,
      };
    };

    for (const s of snapshot.soaAll || []) {
      if (s.isCancelled || !s.hasRfp) continue;
      if (!isAutoAdvanceBillingTreatment(s.billingTreatment)) continue;
      const rfp =
        (s.soaId ? rfpBySoaId.get(s.soaId.trim().toLowerCase()) : undefined) ||
        (s.matchedRfpRef ? rfpByRfpNo.get(s.matchedRfpRef.trim().toLowerCase()) : undefined) ||
        null;
      if (rfp) seenRfpRowIdx.add(rfp.rowIndex);
      rows.push(buildAudit(s, rfp));
    }

    for (const r of snapshot.rfpAll || []) {
      if (r.isCancelled || seenRfpRowIdx.has(r.rowIndex)) continue;
      const isAdv =
        (r.rfpNo || '').trim().toUpperCase().endsWith('-ADV') ||
        (r.cvNumber || '').trim().toUpperCase().endsWith('-ADV') ||
        (r.payType || '').trim().toUpperCase() === 'ADVANCE';
      if (!isAdv) continue;
      const soa =
        (r.requestId
          ? snapshot.soaAll.find(
              (s) => !s.isCancelled && s.soaId.trim().toLowerCase() === r.requestId.trim().toLowerCase()
            )
          : undefined) || null;
      rows.push(buildAudit(soa, r));
    }

    return rows;
  }, [snapshot]);

  // 3. Advance deposits & partial advances
  const depositAndPartialRows = useMemo(
    () =>
      (snapshot.soaAll || []).filter(
        (s) =>
          !s.isCancelled &&
          (s.billingTreatment === 'advance_deposit' || s.billingTreatment === 'partial_advance')
      ),
    [snapshot]
  );

  // 4. Legacy 2026 Migrated advances
  const legacy2026AdvanceRows = useMemo(() => {
    const out: Array<{
      rec: MigratedBillRecord;
      treatmentLabel: string;
    }> = [];
    for (const m of snapshot.migratedAll || []) {
      const tr = classifySoaBillingTreatment({
        type: m.type,
        currentDue: m.rfpAmount || m.amount,
        totalDue: m.rfpAmount || m.amount,
        isCancelled: false,
      });
      const rfpUpper = (m.rfpNo || '').trim().toUpperCase();
      const cvUpper = (m.cvNo || '').trim().toUpperCase();
      const recUpper = (m.receiptTypes || '').trim().toUpperCase();
      const isAdvTagged =
        rfpUpper.includes('ADV') ||
        cvUpper.includes('ADV') ||
        recUpper.includes('ADVANCE') ||
        (m.payType || '').trim().toUpperCase().includes('ADV');

      if (
        tr.treatment === 'advance_deposit' ||
        tr.treatment === 'full_advance' ||
        tr.treatment === 'overpayment_credit' ||
        isAdvTagged
      ) {
        out.push({
          rec: m,
          treatmentLabel: isAdvTagged
            ? 'Tagged Advance (2026)'
            : tr.shortLabel || tr.treatment,
        });
      }
    }
    return out;
  }, [snapshot]);

  // Auto-select tab with items if pending is empty on first open
  useEffect(() => {
    if (pendingRows.length === 0 && processedRows.length > 0 && activeTab === 'pending') {
      setActiveTab('processed');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const q = searchQuery.trim().toLowerCase();
  const matchesQuery = (...parts: Array<string | undefined | null>) => {
    if (!q) return true;
    return parts.some((p) => (p || '').toLowerCase().includes(q));
  };

  const filteredPending = useMemo(
    () =>
      pendingRows.filter((p) =>
        matchesQuery(
          p.soa.soaId,
          p.soa.accountNo,
          p.soa.payee,
          p.soa.developer,
          p.soa.month,
          p.soa.year,
          p.previewRfpNo,
          p.previewCvNo
        )
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingRows, q]
  );

  const filteredProcessed = useMemo(
    () =>
      processedRows.filter((r) =>
        matchesQuery(
          r.accountNo,
          r.period,
          r.payee,
          r.developer,
          r.rfp?.rfpNo,
          r.rfp?.cvNumber,
          r.rfp?.payType,
          r.missingTags.join(' ')
        )
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [processedRows, q]
  );

  const filteredDepositsPartial = useMemo(
    () =>
      depositAndPartialRows.filter((s) =>
        matchesQuery(
          s.soaId,
          s.accountNo,
          s.payee,
          s.developer,
          s.month,
          s.year,
          s.matchedRfpRef,
          s.matchedCvNo
        )
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [depositAndPartialRows, q]
  );

  const filteredLegacy = useMemo(
    () =>
      legacy2026AdvanceRows.filter((x) =>
        matchesQuery(
          x.rec.accountNo,
          x.rec.biller,
          x.rec.developer,
          x.rec.month,
          x.rec.year,
          x.rec.rfpNo,
          x.rec.cvNo,
          x.rec.receiptTypes,
          x.treatmentLabel
        )
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [legacy2026AdvanceRows, q]
  );

  const selectedPendingSoas = useMemo(
    () => filteredPending.filter((p) => selectedRowIndices.has(p.soa.rowIndex)).map((p) => p.soa),
    [filteredPending, selectedRowIndices]
  );

  const incompleteProcessedCount = useMemo(
    () => processedRows.filter((r) => r.missingTags.length > 0).length,
    [processedRows]
  );

  const toggleAllVisiblePending = () => {
    const allSelected =
      filteredPending.length > 0 &&
      filteredPending.every((p) => selectedRowIndices.has(p.soa.rowIndex));
    if (allSelected) {
      setSelectedRowIndices((prev) => {
        const next = new Set(prev);
        filteredPending.forEach((p) => next.delete(p.soa.rowIndex));
        return next;
      });
    } else {
      setSelectedRowIndices((prev) => {
        const next = new Set(prev);
        filteredPending.forEach((p) => next.add(p.soa.rowIndex));
        return next;
      });
    }
  };

  const handleAutoProcessSelected = () => {
    if (!canEdit || selectedPendingSoas.length === 0) return;
    const targets = selectedPendingSoas;
    const firstPreview = pendingRows.find((p) => p.soa.rowIndex === targets[0].rowIndex);

    onRequestConfirm({
      title: `Auto-Process ${targets.length} Previous Advance SOA${targets.length === 1 ? '' : 's'}`,
      description: `Generates unique -ADV RFP & CV numbers and ADVANCE OR records in CV_OR using each bill's Due Date, then syncs PRF_Outbound_Feed.`,
      details: [
        'Target: Utility Bill V2027 / RFP_Request + CV_OR + PRF_Outbound_Feed',
        `Selected SOAs: ${targets.length} (${targets
          .slice(0, 4)
          .map((s) => `${s.accountNo} · ${s.month} ${s.year}`)
          .join('; ')}${targets.length > 4 ? ` +${targets.length - 4} more` : ''})`,
        `Sample Generated Tags: ${firstPreview?.previewRfpNo || 'YYYY-MM-NNNNNNN-ADV'} · ${firstPreview?.previewCvNo || 'CV-YYYY-MM-NNNNNNN-ADV'} · Pay Type: ADVANCE · OR Type: ADVANCE`,
      ],
      confirmLabel: `Auto-Process ${targets.length} Selected`,
      tone: 'primary',
      onConfirm: async () => {
        const res = await autoProcessAdvanceSoas(
          dbConfig,
          targets,
          snapshot,
          currentUser.username,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID
        );
        if (res.items.length > 0) {
          const next = patchSnapshotAfterAutoAdvance(
            dbConfig,
            snapshot,
            res.items,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          onSnapshotUpdated(
            next,
            `Auto-processed ${res.processedCount} previous advance SOA(s) with unique -ADV RFP/CV numbers and ADVANCE ORs.`
          );
        }
      },
    });
  };

  const handleExportAuditCsv = () => {
    if (activeTab === 'pending') {
      exportRowsToCsv(
        'previous-advances-pending-audit.csv',
        [
          'SOA ID',
          'Account No',
          'Period',
          'Payee',
          'Developer',
          'Treatment',
          'Current Due',
          'Arrear',
          'Total Due',
          'Due Date',
          'Preview RFP No',
          'Preview CV No',
        ],
        filteredPending.map((p) => [
          p.soa.soaId,
          p.soa.accountNo,
          `${p.soa.month} ${p.soa.year}`,
          p.soa.payee,
          p.soa.developer,
          p.soa.billingTreatment,
          p.soa.currentDue,
          p.soa.arrear,
          p.soa.totalDue,
          p.effectiveDue,
          p.previewRfpNo,
          p.previewCvNo,
        ])
      );
    } else if (activeTab === 'processed') {
      exportRowsToCsv(
        'previous-advances-processed-audit.csv',
        [
          'Account No',
          'Period',
          'Payee',
          'Developer',
          'Treatment',
          'Due Date',
          'Pay Type',
          'RFP No',
          'RFP Date',
          'CV No',
          'CV Date',
          'Payment Date',
          'CV_OR Receipt Types',
          'Missing Tags',
        ],
        filteredProcessed.map((r) => [
          r.accountNo,
          r.period,
          r.payee,
          r.developer,
          r.treatmentLabel,
          r.dueDate,
          r.rfp?.payType || '',
          r.rfp?.rfpNo || '',
          r.rfp?.rfpDate || '',
          r.rfp?.cvNumber || '',
          r.rfp?.cvDate || '',
          r.rfp?.paymentDate || '',
          r.cvOrs.map((o) => o.receiptType).join('; '),
          r.missingTags.join(', ') || 'Complete',
        ])
      );
    } else if (activeTab === 'deposits_partial') {
      exportRowsToCsv(
        'previous-advances-deposits-partial.csv',
        [
          'SOA ID',
          'Account No',
          'Period',
          'Payee',
          'Developer',
          'Treatment',
          'Current Due',
          'Arrear',
          'Total Due',
          'Lifecycle Status',
          'RFP Ref',
          'CV No',
        ],
        filteredDepositsPartial.map((s) => [
          s.soaId,
          s.accountNo,
          `${s.month} ${s.year}`,
          s.payee,
          s.developer,
          s.billingTreatment,
          s.currentDue,
          s.arrear,
          s.totalDue,
          s.lifecycleStatus,
          s.matchedRfpRef || '',
          s.matchedCvNo || '',
        ])
      );
    } else {
      exportRowsToCsv(
        'previous-advances-legacy-2026.csv',
        [
          'Account No',
          'Period',
          'Biller',
          'Developer',
          'Tag',
          'Pay Type',
          'RFP No',
          'RFP Amount',
          'CV No',
          'Receipt Types',
          'Migration Status',
        ],
        filteredLegacy.map((x) => [
          x.rec.accountNo || '',
          `${x.rec.month || ''} ${x.rec.year || ''}`.trim(),
          x.rec.biller || '',
          x.rec.developer || '',
          x.treatmentLabel || '',
          x.rec.payType || '',
          x.rec.rfpNo || '',
          x.rec.rfpAmount || x.rec.amount || '',
          x.rec.cvNo || '',
          x.rec.receiptTypes || '',
          x.rec.migrationStatus || '',
        ])
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="temp-adv-audit-title"
        className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-3.5 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id="temp-adv-audit-title"
                className="font-display text-base font-semibold tracking-tight text-slate-900"
              >
                Previous Advances Checker
              </h2>
              <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-amber-900">
                TEMP · Safe to Remove
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Inspect all previous advance-settled SOAs, verify `-ADV` RFP / CV / `ADVANCE` OR tags, and backfill any missing records in one click.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportAuditCsv}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              disabled={isRefreshing}
              onClick={async () => {
                setIsRefreshing(true);
                try {
                  await onRefresh();
                } finally {
                  setIsRefreshing(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              Re-scan
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Previous Advances Checker"
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary Strip + Tabs + Search */}
        <div className="border-b border-slate-200 bg-white px-5 py-3 shrink-0 space-y-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => setActiveTab('pending')}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                activeTab === 'pending'
                  ? 'border-indigo-400 bg-indigo-50/70 ring-1 ring-indigo-300'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Needs Auto-Process</div>
              <div className="mt-0.5 flex items-baseline justify-between">
                <span className="font-mono text-lg font-bold text-indigo-700 tabular-nums">
                  {pendingRows.length}
                </span>
                <span className="text-[10px] font-medium text-slate-500">No RFP yet</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('processed')}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                activeTab === 'processed'
                  ? 'border-emerald-400 bg-emerald-50/70 ring-1 ring-emerald-300'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Processed Advances</div>
              <div className="mt-0.5 flex items-baseline justify-between">
                <span className="font-mono text-lg font-bold text-emerald-700 tabular-nums">
                  {processedRows.length}
                </span>
                <span
                  className={`text-[10px] font-medium ${
                    incompleteProcessedCount > 0 ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {incompleteProcessedCount > 0
                    ? `${incompleteProcessedCount} missing tags`
                    : 'All tags OK'}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('deposits_partial')}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                activeTab === 'deposits_partial'
                  ? 'border-blue-400 bg-blue-50/70 ring-1 ring-blue-300'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Deposits &amp; Partial</div>
              <div className="mt-0.5 flex items-baseline justify-between">
                <span className="font-mono text-lg font-bold text-blue-700 tabular-nums">
                  {depositAndPartialRows.length}
                </span>
                <span className="text-[10px] font-medium text-slate-500">Normal pay flow</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('legacy_2026')}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                activeTab === 'legacy_2026'
                  ? 'border-slate-400 bg-slate-100/80 ring-1 ring-slate-300'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Legacy 2026 Advances</div>
              <div className="mt-0.5 flex items-baseline justify-between">
                <span className="font-mono text-lg font-bold text-slate-800 tabular-nums">
                  {legacy2026AdvanceRows.length}
                </span>
                <span className="text-[10px] font-medium text-slate-500">Migrated_Bills_2026</span>
              </div>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by account, payee, developer, period, RFP, CV..."
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {activeTab === 'pending' && canEdit && filteredPending.length > 0 && (
              <button
                type="button"
                disabled={selectedPendingSoas.length === 0}
                onClick={handleAutoProcessSelected}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-800 disabled:opacity-40 whitespace-nowrap"
              >
                <Zap className="h-3.5 w-3.5" />
                Auto-Process Selected ({selectedPendingSoas.length})
              </button>
            )}
          </div>
        </div>

        {/* Table Body */}
        <div className="min-h-0 flex-1 overflow-auto">
          {activeTab === 'pending' && (
            <>
              {filteredPending.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                  <CheckCircle2 className="h-8 w-8 text-emerald-600" />
                  <p className="mt-2 text-sm font-semibold text-slate-900">
                    {pendingRows.length === 0
                      ? 'All previous advance-settled SOAs are already processed!'
                      : 'No pending advances match your filter.'}
                  </p>
                  <p className="mt-1 max-w-md text-xs text-slate-500">
                    Every active full-advance and credit-carryover SOA already has a linked RFP. Switch to{' '}
                    <strong>Processed Advances</strong> to verify their `-ADV` RFP, CV, and `ADVANCE` OR tags.
                  </p>
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      {canEdit && (
                        <th className="w-9 px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={
                              filteredPending.length > 0 &&
                              filteredPending.every((p) => selectedRowIndices.has(p.soa.rowIndex))
                            }
                            onChange={toggleAllVisiblePending}
                            aria-label="Select all pending advances"
                            className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-700"
                          />
                        </th>
                      )}
                      <th className="px-3 py-2.5">Account / Period</th>
                      <th className="px-3 py-2.5">Payee / Dev</th>
                      <th className="px-3 py-2.5">Treatment</th>
                      <th className="px-3 py-2.5 text-right">Current / Arrear</th>
                      <th className="px-3 py-2.5 text-right">Total Due</th>
                      <th className="px-3 py-2.5">Due Date (Used)</th>
                      <th className="px-3 py-2.5">Auto-Generated RFP &amp; CV Preview</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPending.map((item) => {
                      const checked = selectedRowIndices.has(item.soa.rowIndex);
                      return (
                        <tr
                          key={item.soa.rowIndex}
                          className={checked ? 'bg-indigo-50/35 hover:bg-indigo-50/60' : 'hover:bg-slate-50'}
                        >
                          {canEdit && (
                            <td className="px-3 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setSelectedRowIndices((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(item.soa.rowIndex)) next.delete(item.soa.rowIndex);
                                    else next.add(item.soa.rowIndex);
                                    return next;
                                  });
                                }}
                                aria-label={`Select ${item.soa.accountNo}`}
                                className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-700"
                              />
                            </td>
                          )}
                          <td className="px-3 py-2.5">
                            <div className="font-mono font-semibold text-slate-900">
                              {item.soa.accountNo}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {item.soa.month} {item.soa.year} ·{' '}
                              <span className="font-mono">{item.soa.soaId}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-medium text-slate-800">{item.soa.payee || '—'}</div>
                            <div className="text-[11px] text-slate-500">
                              {item.soa.developer || '—'} {item.soa.site ? `· ${item.soa.site}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="inline-flex rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 whitespace-nowrap">
                              {item.soa.billingTreatment === 'overpayment_credit'
                                ? 'Credit Carryover'
                                : 'Full Advance'}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                            <div>Cur: {formatPesoDisplay(item.soa.currentDue)}</div>
                            <div className="text-[11px] text-slate-500">
                              Arr: {formatPesoDisplay(item.soa.arrear)}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                            {formatPesoDisplay(item.soa.totalDue)}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700 tabular-nums whitespace-nowrap">
                            {formatDisplayDate(item.effectiveDue) || 'Today (fallback)'}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px]">
                            <div className="font-semibold text-indigo-800">{item.previewRfpNo}</div>
                            <div className="text-slate-600">{item.previewCvNo}</div>
                            <div className="text-[10px] text-slate-500">
                              Pay: ADVANCE · OR: ADVANCE
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          )}

          {activeTab === 'processed' && (
            <>
              {filteredProcessed.length === 0 ? (
                <div className="px-6 py-14 text-center text-xs text-slate-500">
                  No processed advance RFPs found yet.
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Account / Period</th>
                      <th className="px-3 py-2.5">Payee / Dev</th>
                      <th className="px-3 py-2.5">Pay Type</th>
                      <th className="px-3 py-2.5">RFP No &amp; Date</th>
                      <th className="px-3 py-2.5">CV No &amp; Date</th>
                      <th className="px-3 py-2.5">CV_OR (Receipt Type)</th>
                      <th className="px-3 py-2.5">Tag Audit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProcessed.map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold text-slate-900">{row.accountNo}</div>
                          <div className="text-[11px] text-slate-500">
                            {row.period} · Due {formatDisplayDate(row.dueDate) || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-800">{row.payee || '—'}</div>
                          <div className="text-[11px] text-slate-500">{row.developer || '—'}</div>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] font-semibold text-slate-800">
                          {row.rfp?.payType || <span className="text-red-600">Missing</span>}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px]">
                          <div className="font-semibold text-slate-900">{row.rfp?.rfpNo || '—'}</div>
                          <div className="text-slate-500">
                            {formatDisplayDate(row.rfp?.rfpDate) || '—'} ·{' '}
                            {formatPesoDisplay(row.totalDue)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px]">
                          <div className="font-semibold text-slate-900">
                            {row.rfp?.cvNumber || <span className="text-amber-700">Missing</span>}
                          </div>
                          <div className="text-slate-500">
                            {formatDisplayDate(row.rfp?.cvDate) || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-[11px]">
                          {row.cvOrs.length > 0 ? (
                            row.cvOrs.map((o) => (
                              <div key={o.rowIndex} className="font-mono text-slate-800">
                                {o.receiptType || '—'}{' '}
                                <span className="text-slate-500">
                                  ({formatDisplayDate(o.receiptDate) || '—'})
                                </span>
                              </div>
                            ))
                          ) : (
                            <span className="font-medium text-amber-700">No CV_OR row</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {row.missingTags.length === 0 ? (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 whitespace-nowrap">
                              <CheckCircle2 className="h-3 w-3" />
                              Complete
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              Missing: {row.missingTags.join(', ')}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}

          {activeTab === 'deposits_partial' && (
            <>
              {filteredDepositsPartial.length === 0 ? (
                <div className="px-6 py-14 text-center text-xs text-slate-500">
                  No Advance Deposit or Partial Advance SOAs recorded yet.
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Account / Period</th>
                      <th className="px-3 py-2.5">Payee / Dev</th>
                      <th className="px-3 py-2.5">Treatment</th>
                      <th className="px-3 py-2.5 text-right">Current / Arrear</th>
                      <th className="px-3 py-2.5 text-right">Net Payable</th>
                      <th className="px-3 py-2.5">Lifecycle Status</th>
                      <th className="px-3 py-2.5">RFP / CV</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredDepositsPartial.map((s) => (
                      <tr key={s.rowIndex} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold text-slate-900">{s.accountNo}</div>
                          <div className="text-[11px] text-slate-500">
                            {s.month} {s.year} · {s.type}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-800">{s.payee || '—'}</div>
                          <div className="text-[11px] text-slate-500">{s.developer || '—'}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="inline-flex rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-800 whitespace-nowrap">
                            {s.billingTreatment === 'advance_deposit'
                              ? 'Advance Deposit'
                              : 'Partial Advance'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                          <div>Cur: {formatPesoDisplay(s.currentDue)}</div>
                          <div className="text-[11px] text-slate-500">
                            Arr: {formatPesoDisplay(s.arrear)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatPesoDisplay(s.totalDue)}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] font-medium text-slate-700">
                          {s.lifecycleStatus}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">
                          <div>{s.matchedRfpRef || '—'}</div>
                          <div className="text-slate-400">{s.matchedCvNo || ''}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}

          {activeTab === 'legacy_2026' && (
            <>
              {filteredLegacy.length === 0 ? (
                <div className="px-6 py-14 text-center text-xs text-slate-500">
                  No advance-tagged or negative/zero-credit entries found in Migrated_Bills_2026.
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Account / Period</th>
                      <th className="px-3 py-2.5">Biller / Dev</th>
                      <th className="px-3 py-2.5">Tag</th>
                      <th className="px-3 py-2.5">Pay Type</th>
                      <th className="px-3 py-2.5">RFP No</th>
                      <th className="px-3 py-2.5">CV No</th>
                      <th className="px-3 py-2.5">OR / Receipts</th>
                      <th className="px-3 py-2.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredLegacy.map((x) => (
                      <tr key={x.rec.rowIndex} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold text-slate-900">
                            {x.rec.accountNo}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {x.rec.month} {x.rec.year}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-800">{x.rec.biller || '—'}</div>
                          <div className="text-[11px] text-slate-500">{x.rec.developer || '—'}</div>
                        </td>
                        <td className="px-3 py-2.5 text-[11px] font-medium text-slate-700">
                          {x.treatmentLabel}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700">
                          {x.rec.payType || '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-slate-800">
                          {x.rec.rfpNo || '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700">
                          {x.rec.cvNo || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-600">
                          {x.rec.receiptTypes || x.rec.orSummary || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900">
                          {formatPesoDisplay(x.rec.rfpAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-2.5 text-[11px] text-slate-500 shrink-0">
          <span>
            Temporary audit utility (Monitored Code Registry #4) — safe to remove once previous advances are verified.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
