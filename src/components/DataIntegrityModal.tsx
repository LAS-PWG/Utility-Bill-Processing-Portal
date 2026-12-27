import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Download,
  Lock,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  CrossSheetMismatchItem,
  DataIntegrityReport,
  ExternalOutboundIntegrityReport,
  IntegrityCategory,
  RfpBatchDisparityItem,
  SoaArrearAdvanceBackfillItem,
  backfillSoaArrearsAndAdvances,
  repairCrossSheetMismatch,
  repairRfpBatchDisparity,
  runDataIntegrityScan,
  runExternalOutboundIntegrityScan,
} from '../services/dataIntegrityService';
import { formatPesoDisplay, syncExternalOutboundFeed } from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { exportRowsToCsv } from '../utils/billingUi';

interface DataIntegrityModalProps {
  snapshot: BillingWorkspaceSnapshot;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canRepair?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onRefreshSnapshot: () => Promise<void>;
  onClose: () => void;
}

export function DataIntegrityModal({
  snapshot,
  dbConfig,
  currentUser,
  canRepair = true,
  onRequestConfirm,
  onRefreshSnapshot,
  onClose,
}: DataIntegrityModalProps) {
  const report = useMemo<DataIntegrityReport>(() => runDataIntegrityScan(snapshot), [snapshot]);

  const defaultTab: IntegrityCategory =
    report.soaArrearAdvanceBackfills.length > 0
      ? 'soa_arrear_advance'
      : report.rfpBatchDisparities.length > 0
      ? 'rfp_batch_disparity'
      : report.soaRfpMismatches.length > 0
      ? 'soa_rfp_mismatch'
      : report.soaOnlineMismatches.length > 0
      ? 'soa_online_mismatch'
      : report.orphanedRecords.length > 0
      ? 'orphaned_record'
      : report.duplicateActiveRecords.length > 0
      ? 'duplicate_active'
      : 'unregistered_oneoff';

  const [activeTab, setActiveTab] = useState<IntegrityCategory>(defaultTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [chosenCanonicalById, setChosenCanonicalById] = useState<Record<string, string>>({});
  const [selectedArrearIds, setSelectedArrearIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // On-demand External Outbound (`Request_Status_Feed`) checker state (0 API calls until user clicks Scan)
  const [outboundReport, setOutboundReport] = useState<ExternalOutboundIntegrityReport | null>(null);
  const [isScanningOutbound, setIsScanningOutbound] = useState(false);
  const [isRepairingOutbound, setIsRepairingOutbound] = useState(false);
  const [outboundError, setOutboundError] = useState<string | null>(null);
  const [outboundFilter, setOutboundFilter] = useState<'all' | 'high' | 'missing' | 'drift'>('all');

  const handleScanOutbound = async () => {
    setIsScanningOutbound(true);
    setOutboundError(null);
    try {
      const res = await runExternalOutboundIntegrityScan(dbConfig, snapshot);
      setOutboundReport(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to scan External Outbound feed.';
      setOutboundError(
        msg.includes('Unsupported operational action')
          ? 'Code.gs v2.17.5 is not yet deployed. Republish scripts/google-apps-script/Code.gs as a New Version to enable the Outbound Status Checker.'
          : msg
      );
    } finally {
      setIsScanningOutbound(false);
    }
  };

  const handleRepairOutbound = () => {
    if (!canRepair || !outboundReport) return;
    const isFrozen = outboundReport.isUpdateOnlyFrozen;
    onRequestConfirm({
      title: isFrozen
        ? 'Sync Updates Only & Repair Frozen Outbound Feed'
        : 'Sync & Repair External Outbound Feed',
      description: isFrozen
        ? `Update-Only Lock is active: updates ONLY existing rows already in Request_Status_Feed (resolving ${outboundReport.issues.length} discrepancy(ies)) without appending any new SOAs.`
        : `Re-syncs Request_Status_Feed (${outboundReport.expectedTotalRows.toLocaleString()} live records) so the Bill Submission System sees accurate Months, Statuses, RFPs, CVs, and Pay Dates — resolving ${outboundReport.issues.length} discrepancy(ies).`,
      details: [
        `Target: Request_Status_Feed (External Outbound Status DB)`,
        `High-Risk (Wrong Month / False Paid / Ghost): ${outboundReport.highRiskCount}`,
        isFrozen
          ? `Update-Only Lock Active · New SOAs Skipped: ${outboundReport.skippedNewCount} · Field Drift: ${outboundReport.driftCount}`
          : `Missing from Outbound: ${outboundReport.missingCount} · Field Drift: ${outboundReport.driftCount}`,
        'Automatically re-scans immediately after sync to confirm 0 discrepancies.',
      ],
      confirmLabel: isFrozen ? 'Sync Updates Only' : 'Sync & Repair Outbound',
      tone: 'primary',
      onConfirm: async () => {
        setIsRepairingOutbound(true);
        setOutboundError(null);
        setNotice(null);
        try {
          const syncRes = await syncExternalOutboundFeed(
            dbConfig,
            snapshot,
            { username: currentUser.username, role: currentUser.accessLevel },
            { trigger: 'manual' }
          );
          const freshReport = await runExternalOutboundIntegrityScan(dbConfig, snapshot);
          setOutboundReport(freshReport);
          setNotice({
            tone: 'success',
            text: `Synced Request_Status_Feed (${syncRes.updatedCount} updated, ${syncRes.appendedCount} appended${
              syncRes.skippedNewCount ? `, ${syncRes.skippedNewCount} new SOA(s) skipped (frozen)` : ''
            }${syncRes.retiredCount ? `, ${syncRes.retiredCount} retired` : ''}). Verified: ${freshReport.issues.length} remaining discrepancy(ies).`,
          });
        } catch (err) {
          setOutboundError(err instanceof Error ? err.message : 'Outbound repair sync failed.');
        } finally {
          setIsRepairingOutbound(false);
        }
      },
    });
  };

  const q = searchQuery.trim().toLowerCase();

  const filteredOutboundIssues = useMemo(() => {
    if (!outboundReport) return [];
    return outboundReport.issues.filter((it) => {
      if (outboundFilter === 'high' && it.severity !== 'high') return false;
      if (outboundFilter === 'missing' && it.kind !== 'missing_from_outbound') return false;
      if (outboundFilter === 'drift' && (it.severity === 'high' || it.kind === 'missing_from_outbound')) {
        return false;
      }
      if (!q) return true;
      return (
        it.requestId.toLowerCase().includes(q) ||
        it.accountNo.toLowerCase().includes(q) ||
        it.outboundSummary.toLowerCase().includes(q) ||
        it.expectedSummary.toLowerCase().includes(q) ||
        it.reason.toLowerCase().includes(q)
      );
    });
  }, [outboundReport, outboundFilter, q]);

  useEffect(() => {
    const next = new Set<string>();
    for (const item of report.soaArrearAdvanceBackfills) {
      if (item.safeByDefault) next.add(item.id);
    }
    setSelectedArrearIds(next);
  }, [report.soaArrearAdvanceBackfills]);

  const filteredArrearBackfills = useMemo(
    () =>
      report.soaArrearAdvanceBackfills.filter((it) => {
        if (!q) return true;
        return (
          it.soaId.toLowerCase().includes(q) ||
          it.accountNo.toLowerCase().includes(q) ||
          it.payee.toLowerCase().includes(q) ||
          it.developer.toLowerCase().includes(q) ||
          it.period.toLowerCase().includes(q) ||
          it.disbursementNote.toLowerCase().includes(q)
        );
      }),
    [report.soaArrearAdvanceBackfills, q]
  );

  const selectedArrearItems = useMemo<SoaArrearAdvanceBackfillItem[]>(
    () => report.soaArrearAdvanceBackfills.filter((it) => selectedArrearIds.has(it.id)),
    [report.soaArrearAdvanceBackfills, selectedArrearIds]
  );

  const filteredRfpDisp = useMemo(
    () =>
      report.rfpBatchDisparities.filter((it) => {
        if (!q) return true;
        return (
          it.rfpNo.toLowerCase().includes(q) ||
          it.fieldLabel.toLowerCase().includes(q) ||
          it.affectedAccounts.some((a) => a.toLowerCase().includes(q)) ||
          it.distinctValues.some((v) => v.value.toLowerCase().includes(q))
        );
      }),
    [report.rfpBatchDisparities, q]
  );

  const filteredSoaOnline = useMemo(
    () =>
      report.soaOnlineMismatches.filter((it) => {
        if (!q) return true;
        return (
          it.soaId.toLowerCase().includes(q) ||
          it.accountNo.toLowerCase().includes(q) ||
          it.period.toLowerCase().includes(q) ||
          it.diffs.some((d) => d.fieldLabel.toLowerCase().includes(q))
        );
      }),
    [report.soaOnlineMismatches, q]
  );

  const filteredSoaRfp = useMemo(
    () =>
      report.soaRfpMismatches.filter((it) => {
        if (!q) return true;
        return (
          it.soaId.toLowerCase().includes(q) ||
          (it.rfpNo || '').toLowerCase().includes(q) ||
          it.accountNo.toLowerCase().includes(q) ||
          it.period.toLowerCase().includes(q) ||
          it.diffs.some((d) => d.fieldLabel.toLowerCase().includes(q))
        );
      }),
    [report.soaRfpMismatches, q]
  );

  const filteredOrphans = useMemo(
    () =>
      report.orphanedRecords.filter((it) => {
        if (!q) return true;
        return (
          it.sheetName.toLowerCase().includes(q) ||
          it.referenceId.toLowerCase().includes(q) ||
          it.accountNo.toLowerCase().includes(q) ||
          it.reason.toLowerCase().includes(q)
        );
      }),
    [report.orphanedRecords, q]
  );

  const filteredDups = useMemo(
    () =>
      report.duplicateActiveRecords.filter((it) => {
        if (!q) return true;
        return (
          it.sheetName.toLowerCase().includes(q) ||
          it.accountNo.toLowerCase().includes(q) ||
          it.period.toLowerCase().includes(q) ||
          it.references.some((r) => r.toLowerCase().includes(q))
        );
      }),
    [report.duplicateActiveRecords, q]
  );

  const filteredOneOffs = useMemo(
    () =>
      report.unregisteredOneOffAccounts.filter((it) => {
        if (!q) return true;
        return (
          it.accountNo.toLowerCase().includes(q) ||
          it.biller.toLowerCase().includes(q) ||
          it.site.toLowerCase().includes(q) ||
          it.developer.toLowerCase().includes(q)
        );
      }),
    [report.unregisteredOneOffAccounts, q]
  );

  const handleUnifyRfpDisparity = (item: RfpBatchDisparityItem) => {
    const chosen = chosenCanonicalById[item.id] || item.suggestedCanonicalValue;
    onRequestConfirm({
      title: `Unify ${item.fieldLabel} on RFP ${item.rfpNo}`,
      description: `Set ${item.fieldLabel} to "${chosen}" across all ${item.allRowIndices.length} active row(s) of RFP ${item.rfpNo} in RFP_Request (logged to Audit_Change_Log).`,
      details: [
        `RFP No: ${item.rfpNo}`,
        `Field: ${item.fieldLabel}`,
        `Unified Value: ${chosen}`,
        `Rows Updated: ${item.allRowIndices.map((r) => `#${r}`).join(', ')}`,
      ],
      confirmLabel: 'Unify RFP Batch',
      tone: 'primary',
      onConfirm: async () => {
        setBusyId(item.id);
        setNotice(null);
        try {
          await repairRfpBatchDisparity(dbConfig, snapshot, item, chosen, currentUser.username);
          await onRefreshSnapshot();
          setNotice({
            tone: 'success',
            text: `Unified ${item.fieldLabel} to "${chosen}" across RFP ${item.rfpNo}.`,
          });
        } catch (err) {
          setNotice({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Failed to unify RFP batch.',
          });
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleRepairCrossMismatch = (item: CrossSheetMismatchItem) => {
    onRequestConfirm({
      title: `Sync ${item.targetSheet} Row #${item.targetRowIndex} from SOA ${item.soaId}`,
      description: `Overwrite stale copied fields on ${item.targetSheet} Row #${item.targetRowIndex} using the authoritative values from SOA ${item.soaId}.`,
      details: item.diffs.map((d) => `${d.fieldLabel}: "${d.targetValue}" → "${d.soaValue}"`),
      confirmLabel: 'Sync from SOA',
      tone: 'primary',
      onConfirm: async () => {
        setBusyId(item.id);
        setNotice(null);
        try {
          await repairCrossSheetMismatch(dbConfig, snapshot, item, currentUser.username);
          await onRefreshSnapshot();
          setNotice({
            tone: 'success',
            text: `Synced ${item.targetSheet} Row #${item.targetRowIndex} from SOA ${item.soaId}.`,
          });
        } catch (err) {
          setNotice({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Failed to sync row from SOA.',
          });
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleBackfillArrearAdvance = (itemsToApply: SoaArrearAdvanceBackfillItem[]) => {
    if (itemsToApply.length === 0) return;
    const posCount = itemsToApply.filter((i) => i.kind === 'positive_arrear_in_total').length;
    const leftoverCount = itemsToApply.filter(
      (i) => i.kind === 'leftover_positive_arrear' || i.kind === 'legacy_combined_rfp'
    ).length;
    const negCount = itemsToApply.filter((i) => i.kind === 'missing_negative_arrear').length;
    const linkedPosCount = itemsToApply.filter(
      (i) => i.kind === 'positive_arrear_in_total' && i.isLinkedToDisbursement && !i.safeByDefault
    ).length;

    onRequestConfirm({
      title: `Backfill ${itemsToApply.length} SOA Row${itemsToApply.length === 1 ? '' : 's'} (Arrears & Advances)`,
      description:
        'Updates the selected SOA rows in Utility Bill V2027 to match the new Arrears & Advances rules (logged to Audit_Change_Log).',
      details: [
        `Selected SOA Rows: ${itemsToApply.length}`,
        ...(posCount > 0
          ? [`Positive Arrear Total Due Fixes (Total Due → Current Due & Clear Arrear): ${posCount}`]
          : []),
        ...(leftoverCount > 0
          ? [`Clear Leftover Positive Arrear Only (Total Due unchanged): ${leftoverCount}`]
          : []),
        ...(negCount > 0
          ? [`Missing Negative Advance Credit Arrear Backfills (Additive): ${negCount}`]
          : []),
        ...(linkedPosCount > 0
          ? [
              `WARNING: ${linkedPosCount} selected Total Due fix(es) have a linked RFP or Online Payment whose amount differs — confirm actual paid amount matches before proceeding.`,
            ]
          : []),
      ],
      confirmLabel: `Backfill ${itemsToApply.length} SOA Row${itemsToApply.length === 1 ? '' : 's'}`,
      tone: linkedPosCount > 0 ? 'danger' : 'primary',
      onConfirm: async () => {
        setBusyId('soa-arrear-backfill');
        setNotice(null);
        try {
          const res = await backfillSoaArrearsAndAdvances(
            dbConfig,
            snapshot,
            itemsToApply,
            currentUser.username
          );
          await onRefreshSnapshot();
          setNotice({
            tone: 'success',
            text: `Backfilled ${res.updatedCount} SOA row(s) for Arrears & Advances parity.`,
          });
        } catch (err) {
          setNotice({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Failed to backfill SOA rows.',
          });
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleExportCsv = () => {
    const rows: Array<Array<string | number>> = [];
    for (const it of report.soaArrearAdvanceBackfills) {
      const kindLabel =
        it.kind === 'positive_arrear_in_total'
          ? 'SOA Positive Arrear in Total Due'
          : it.kind === 'legacy_combined_rfp'
          ? 'SOA Legacy Combined RFP (Info)'
          : it.kind === 'leftover_positive_arrear'
          ? 'SOA Leftover Positive Arrear'
          : 'SOA Missing Negative Advance Arrear';
      const proposedSummary = it.proposedUpdates
        .map((u) => `${u.field}: ${u.fromDisplay} -> ${u.toDisplay}`)
        .join('; ');
      rows.push([
        kindLabel,
        'SOA',
        it.rowIndex,
        it.soaId,
        it.accountNo,
        `${proposedSummary} (${it.disbursementNote}${it.priorMonthNote ? ` · ${it.priorMonthNote}` : ''})`,
      ]);
    }
    for (const it of report.rfpBatchDisparities) {
      rows.push([
        'RFP Batch Disparity',
        'RFP_Request',
        it.allRowIndices.join('; '),
        it.rfpNo,
        it.affectedAccounts.join('; '),
        `${it.fieldLabel} conflict: ${it.distinctValues.map((v) => `${v.value} (${v.count})`).join(' vs ')}`,
      ]);
    }
    for (const it of [...report.soaOnlineMismatches, ...report.soaRfpMismatches]) {
      rows.push([
        `SOA <-> ${it.targetSheet} Mismatch`,
        it.targetSheet,
        it.targetRowIndex,
        it.rfpNo || it.soaId,
        it.accountNo,
        it.diffs.map((d) => `${d.fieldLabel}: ${d.targetValue} != ${d.soaValue}`).join(' | '),
      ]);
    }
    for (const it of report.orphanedRecords) {
      rows.push(['Orphaned Record', it.sheetName, it.rowIndex, it.referenceId, it.accountNo, it.reason]);
    }
    for (const it of report.duplicateActiveRecords) {
      rows.push([
        'Duplicate Active',
        it.sheetName,
        it.rowIndices.join('; '),
        it.references.join('; '),
        it.accountNo,
        `${it.period} · ${it.txType}`,
      ]);
    }
    for (const it of report.unregisteredOneOffAccounts) {
      rows.push([
        'One-Off / Unregistered Account (Info)',
        'SOA / RFP_Request',
        '',
        `${it.soaCount} SOA / ${it.rfpCount} RFP`,
        it.accountNo,
        `${it.developer} · ${it.site} · ${it.biller}`,
      ]);
    }
    if (outboundReport) {
      for (const it of outboundReport.issues) {
        rows.push([
          `External Outbound (${it.severity === 'high' ? 'HIGH RISK' : 'Drift'})`,
          outboundReport.sheetName,
          it.outboundRowIndex ? String(it.outboundRowIndex) : '',
          it.requestId,
          it.accountNo,
          `Outbound: ${it.outboundSummary} | Expected: ${it.expectedSummary} — ${it.reason}`,
        ]);
      }
    }
    exportRowsToCsv(
      `Data_Integrity_Audit_${new Date().toISOString().slice(0, 10)}.csv`,
      ['Category', 'Sheet', 'Row(s)', 'Reference', 'Account No', 'Detail'],
      rows
    );
  };

  const tabs: Array<{ key: IntegrityCategory; label: string; count: number | string; tone: string }> = [
    {
      key: 'soa_arrear_advance',
      label: 'Arrears & Advances',
      count: report.soaArrearAdvanceBackfills.length,
      tone: report.soaArrearAdvanceBackfills.length > 0 ? 'text-amber-700' : 'text-slate-600',
    },
    {
      key: 'rfp_batch_disparity',
      label: 'RFP Batch Disparities',
      count: report.rfpBatchDisparities.length,
      tone: report.rfpBatchDisparities.length > 0 ? 'text-red-700' : 'text-slate-600',
    },
    {
      key: 'soa_rfp_mismatch',
      label: 'SOA ↔ RFP',
      count: report.soaRfpMismatches.length,
      tone: report.soaRfpMismatches.length > 0 ? 'text-amber-700' : 'text-slate-600',
    },
    {
      key: 'soa_online_mismatch',
      label: 'SOA ↔ Online Pay',
      count: report.soaOnlineMismatches.length,
      tone: report.soaOnlineMismatches.length > 0 ? 'text-amber-700' : 'text-slate-600',
    },
    {
      key: 'orphaned_record',
      label: 'Orphaned',
      count: report.orphanedRecords.length,
      tone: report.orphanedRecords.length > 0 ? 'text-red-700' : 'text-slate-600',
    },
    {
      key: 'duplicate_active',
      label: 'Duplicates',
      count: report.duplicateActiveRecords.length,
      tone: report.duplicateActiveRecords.length > 0 ? 'text-red-700' : 'text-slate-600',
    },
    {
      key: 'unregistered_oneoff',
      label: 'One-Off / Unregistered',
      count: report.unregisteredOneOffAccounts.length,
      tone: 'text-blue-700',
    },
    {
      key: 'outbound_feed',
      label: 'Outbound Feed',
      count: outboundReport ? outboundReport.issues.length : '—',
      tone:
        outboundReport && outboundReport.highRiskCount > 0
          ? 'text-red-700'
          : outboundReport && outboundReport.issues.length > 0
          ? 'text-amber-700'
          : 'text-emerald-700',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Data Integrity and Mismatch Checker"
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShieldCheck
              className={`h-5 w-5 ${
                report.totalActionableIssues === 0 ? 'text-emerald-600' : 'text-amber-600'
              }`}
            />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Data Integrity &amp; Mismatch Checker
              </h3>
              <p className="text-xs text-slate-500">
                Instant scan across SOA, Online_Payment, RFP_Request, CV_OR &amp; LUT_Accnts ·{' '}
                {report.totalActionableIssues === 0 ? (
                  <span className="font-semibold text-emerald-700">0 actionable discrepancies</span>
                ) : (
                  <span className="font-semibold text-amber-700">
                    {report.totalActionableIssues} actionable issue(s) found
                  </span>
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onRefreshSnapshot()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-scan
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Category Tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === t.key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : `${t.tone} hover:bg-white/70`
                }`}
              >
                {t.label}{' '}
                <span className="ml-0.5 font-mono text-[11px] tabular-nums">({t.count})</span>
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter RFP, SOA, account..."
              className="w-52 rounded-md border border-slate-300 bg-white pl-8 pr-7 py-1 text-xs text-slate-900"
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
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {notice && (
            <div
              className={`rounded-md border px-3 py-2 text-xs font-medium ${
                notice.tone === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* TAB 0: SOA ARREARS & ADVANCES BACKFILL */}
          {activeTab === 'soa_arrear_advance' && (
            filteredArrearBackfills.length === 0 ? (
              <EmptyHealthy label="All active SOA rows follow unified Arrears & Advances parity (no positive arrears included in Total Due and no missing negative advance credits)." />
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/50 px-3.5 py-2.5 text-xs">
                  <div className="text-amber-950">
                    <span className="font-semibold">
                      {report.soaArrearAdvanceBackfills.filter((i) => i.kind === 'positive_arrear_in_total').length}
                    </span>{' '}
                    +Arrear Total Due fix(es) ·{' '}
                    <span className="font-semibold">
                      {report.soaArrearAdvanceBackfills.filter((i) => i.kind === 'leftover_positive_arrear').length}
                    </span>{' '}
                    leftover positive Arrear(s) ·{' '}
                    <span className="font-semibold">
                      {report.soaArrearAdvanceBackfills.filter((i) => i.kind === 'missing_negative_arrear').length}
                    </span>{' '}
                    missing negative credit(s)
                    {report.soaArrearAdvanceBackfills.some((i) => i.kind === 'legacy_combined_rfp') && (
                      <>
                        {' '}
                        ·{' '}
                        <span className="font-semibold">
                          {report.soaArrearAdvanceBackfills.filter((i) => i.kind === 'legacy_combined_rfp').length}
                        </span>{' '}
                        legacy combined RFP (info)
                      </>
                    )}
                    . Safe rows are pre-selected.
                  </div>
                  {canRepair && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const next = new Set<string>();
                          for (const it of filteredArrearBackfills) {
                            if (it.safeByDefault) next.add(it.id);
                          }
                          setSelectedArrearIds(next);
                        }}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Select Safe
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedArrearIds(new Set(filteredArrearBackfills.map((i) => i.id)))
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Select All ({filteredArrearBackfills.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedArrearIds(new Set())}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        disabled={selectedArrearItems.length === 0 || busyId === 'soa-arrear-backfill'}
                        onClick={() => handleBackfillArrearAdvance(selectedArrearItems)}
                        className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Wrench className="h-3.5 w-3.5" />
                        Backfill Selected ({selectedArrearItems.length})
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  {filteredArrearBackfills.map((it) => {
                    const checked = selectedArrearIds.has(it.id);
                    const isPos = it.kind === 'positive_arrear_in_total';
                    const isLegacy = it.kind === 'legacy_combined_rfp';
                    const isLeftover = it.kind === 'leftover_positive_arrear';
                    const badgeClass = isPos
                      ? 'bg-red-100 text-red-800'
                      : isLegacy
                      ? 'bg-slate-200 text-slate-700'
                      : isLeftover
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-blue-100 text-blue-800';
                    const badgeLabel = isPos
                      ? '+Arrear in Total Due'
                      : isLegacy
                      ? 'Legacy Combined RFP (Info)'
                      : isLeftover
                      ? 'Leftover Positive Arrear'
                      : 'Missing Advance Credit Arrear';
                    return (
                      <div
                        key={it.id}
                        className={`flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3 text-xs ${
                          checked
                            ? 'border-blue-200 bg-blue-50/30'
                            : isLegacy
                            ? 'border-slate-200 bg-slate-50/60'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          {canRepair && (
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedArrearIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(it.id)) next.delete(it.id);
                                  else next.add(it.id);
                                  return next;
                                })
                              }
                              className="mt-0.5 text-slate-600 hover:text-blue-700 shrink-0"
                              aria-label={`Select ${it.soaId}`}
                            >
                              {checked ? (
                                <CheckSquare className="h-4 w-4 text-blue-700" />
                              ) : (
                                <Square className="h-4 w-4 text-slate-400" />
                              )}
                            </button>
                          )}
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-slate-900">{it.soaId}</span>
                              <span className="font-mono text-slate-700">{it.accountNo}</span>
                              <span className="text-slate-500">
                                {it.payee} · {it.period}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                                Row #{it.rowIndex}
                              </span>
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}>
                                {badgeLabel}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  isPos && it.isLinkedToDisbursement && !it.safeByDefault
                                    ? 'bg-amber-100 text-amber-900'
                                    : isLegacy
                                    ? 'bg-slate-200 text-slate-800'
                                    : 'bg-emerald-50 text-emerald-800'
                                }`}
                              >
                                {it.disbursementNote}
                              </span>
                              {it.priorMonthNote && (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    it.priorMonthState === 'paid_or_inflight'
                                      ? 'bg-emerald-50 text-emerald-800'
                                      : it.priorMonthState === 'unpaid_soa'
                                      ? 'bg-blue-50 text-blue-800'
                                      : 'bg-amber-50 text-amber-900'
                                  }`}
                                >
                                  {it.priorMonthNote}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono tabular-nums">
                                Arrear: {formatPesoDisplay(it.currentArrear)} · Current:{' '}
                                {formatPesoDisplay(it.currentDue)} · Total:{' '}
                                {formatPesoDisplay(it.currentTotalDue)}
                              </span>
                              {it.proposedUpdates.map((u) => (
                                <span
                                  key={`${it.id}-${u.field}`}
                                  className="rounded border border-emerald-200 bg-emerald-50/70 px-2 py-0.5 font-mono font-semibold text-emerald-900 tabular-nums"
                                >
                                  {u.value === '' ? `Clear ${u.field}: ` : `Fix ${u.field}: `}
                                  <span className="text-red-700 line-through">
                                    {formatPesoDisplay(u.fromDisplay)}
                                  </span>{' '}
                                  → {u.value === '' ? 'blank' : formatPesoDisplay(u.toDisplay)}
                                </span>
                              ))}
                            </div>
                            <p className="text-[11px] text-slate-600">{it.reason}</p>
                          </div>
                        </div>

                        {canRepair && (
                          <button
                            type="button"
                            disabled={busyId === 'soa-arrear-backfill'}
                            onClick={() => handleBackfillArrearAdvance([it])}
                            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            <Wrench className="h-3 w-3" />
                            {isLegacy || isLeftover ? 'Clear Arrear' : 'Fix Row'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          )}

          {/* TAB 1: RFP BATCH DISPARITIES (e.g., 1 RFP No with 2 RFP Dates) */}
          {activeTab === 'rfp_batch_disparity' && (
            filteredRfpDisp.length === 0 ? (
              <EmptyHealthy label="All active multi-row RFPs have consistent RFP Dates, Pay Types, Developers, and CV numbers." />
            ) : (
              <div className="space-y-2.5">
                {filteredRfpDisp.map((it) => {
                  const selected = chosenCanonicalById[it.id] || it.suggestedCanonicalValue;
                  return (
                    <div
                      key={it.id}
                      className="rounded-lg border border-red-200 bg-red-50/30 p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-bold text-slate-900">{it.rfpNo}</span>
                            <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-800">
                              Conflicting {it.fieldLabel}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {it.allRowIndices.length} rows · Accounts: {it.affectedAccounts.slice(0, 4).join(', ')}
                              {it.affectedAccounts.length > 4 ? ` +${it.affectedAccounts.length - 4}` : ''}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-700">
                            {it.distinctValues.map((v) => (
                              <span
                                key={v.value}
                                className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono"
                              >
                                <strong>{v.value}</strong> ({v.count} row{v.count > 1 ? 's' : ''}: #
                                {v.rowIndices.join(', #')})
                              </span>
                            ))}
                          </div>
                        </div>
                        {canRepair && (
                          <div className="flex items-center gap-2">
                            <select
                              value={selected}
                              onChange={(e) =>
                                setChosenCanonicalById((prev) => ({ ...prev, [it.id]: e.target.value }))
                              }
                              className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900"
                            >
                              {it.distinctValues
                                .filter((v) => v.value !== '(Blank)')
                                .map((v) => (
                                  <option key={v.value} value={v.value}>
                                    Use: {v.value}
                                  </option>
                                ))}
                            </select>
                            <button
                              type="button"
                              disabled={busyId === it.id}
                              onClick={() => handleUnifyRfpDisparity(it)}
                              className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Wrench className="h-3.5 w-3.5" />
                              Unify Batch
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}

          {/* TAB 2 & 3: SOA <-> RFP / SOA <-> ONLINE PAY MISMATCHES */}
          {(activeTab === 'soa_rfp_mismatch' || activeTab === 'soa_online_mismatch') && (() => {
            const list = activeTab === 'soa_rfp_mismatch' ? filteredSoaRfp : filteredSoaOnline;
            const sheetLabel = activeTab === 'soa_rfp_mismatch' ? 'RFP_Request' : 'Online_Payment';
            if (list.length === 0) {
              return (
                <EmptyHealthy
                  label={`Zero stale copy mismatches between SOA and ${sheetLabel}.`}
                />
              );
            }
            return (
              <div className="space-y-2.5">
                {list.map((it) => (
                  <div
                    key={it.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/30 p-3.5 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-slate-900">{it.accountNo}</span>
                        <span className="text-slate-600">{it.period}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                          {it.targetSheet} Row #{it.targetRowIndex}
                        </span>
                        {it.rfpNo && (
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                            {it.rfpNo}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {it.diffs.map((d) => (
                          <span
                            key={d.fieldLabel}
                            className="rounded border border-amber-200 bg-white px-2 py-0.5"
                          >
                            <strong>{d.fieldLabel}:</strong>{' '}
                            <span className="text-red-700 line-through">{d.targetValue}</span> →{' '}
                            <span className="font-semibold text-emerald-700">{d.soaValue}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                    {canRepair && (
                      <button
                        type="button"
                        disabled={busyId === it.id}
                        onClick={() => handleRepairCrossMismatch(it)}
                        className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Wrench className="h-3.5 w-3.5" />
                        Sync from SOA
                      </button>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}

          {/* TAB 4: ORPHANED RECORDS */}
          {activeTab === 'orphaned_record' && (
            filteredOrphans.length === 0 ? (
              <EmptyHealthy label="No orphaned Online_Payment, RFP_Request, or CV_OR records detected." />
            ) : (
              <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                {filteredOrphans.map((it) => (
                  <div key={it.id} className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-700">
                          {it.sheetName} Row #{it.rowIndex}
                        </span>
                        <span className="font-mono font-semibold text-slate-900">{it.referenceId}</span>
                        <span className="text-slate-500">{it.accountNo} · {it.period}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-700">{it.reason}</p>
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* TAB 5: DUPLICATES */}
          {activeTab === 'duplicate_active' && (
            filteredDups.length === 0 ? (
              <EmptyHealthy label="No duplicate active (Account No + Period + Type) records found." />
            ) : (
              <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                {filteredDups.map((it) => (
                  <div key={it.id} className="px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
                      <span className="rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-700">
                        {it.sheetName}
                      </span>
                      <span className="font-mono font-bold text-slate-900">{it.accountNo}</span>
                      <span className="text-slate-600">{it.period} · {it.txType}</span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-600">
                      Rows: #{it.rowIndices.join(', #')} · Refs: {it.references.join(' | ')}
                    </p>
                  </div>
                ))}
              </div>
            )
          )}

          {/* TAB 6: ONE-OFF / UNREGISTERED ACCOUNTS (INFO MONITORING) */}
          {activeTab === 'unregistered_oneoff' && (
            <div className="space-y-2.5">
              <div className="rounded-md border border-blue-200 bg-blue-50/60 px-3 py-2 text-xs text-blue-900">
                <strong>Monitoring Only (Not an Error):</strong> One-time / unregistered accounts processed without adding them to{' '}
                <code className="font-mono">LUT_Accnts</code> are listed here so you can monitor one-off payments cleanly.
              </div>
              {filteredOneOffs.length === 0 ? (
                <EmptyHealthy label="All active SOA / RFP accounts are registered in LUT_Accnts." />
              ) : (
                <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                  {filteredOneOffs.map((it) => (
                    <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{it.accountNo}</span>
                        <span className="ml-2 text-slate-600">
                          {it.developer} · {it.site} · {it.biller}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-600">
                        {it.soaCount} SOA · {it.rfpCount} RFP · Latest: {it.latestPeriod}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 7: EXTERNAL OUTBOUND STATUS CHECKER (ON-DEMAND) */}
          {activeTab === 'outbound_feed' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/60 px-3.5 py-2.5 text-xs text-blue-900">
                <div>
                  <strong>Submission System Outbound Checker (<code className="font-mono">Request_Status_Feed</code>):</strong>{' '}
                  On-demand check (zero cost when idle; 1 bulk read when clicked) verifying what the Bill Submission System sees so it never gets a false &ldquo;Paid&rdquo; or wrong-month status.
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isScanningOutbound || isRepairingOutbound}
                    onClick={() => void handleScanOutbound()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isScanningOutbound ? 'animate-spin' : ''}`} />
                    {isScanningOutbound
                      ? 'Scanning…'
                      : outboundReport
                      ? 'Re-scan Outbound'
                      : 'Scan Outbound Feed'}
                  </button>
                  {canRepair && outboundReport && outboundReport.issues.length > 0 && (
                    <button
                      type="button"
                      disabled={isRepairingOutbound || isScanningOutbound}
                      onClick={handleRepairOutbound}
                      className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {isRepairingOutbound
                        ? 'Syncing…'
                        : `Sync & Repair (${outboundReport.issues.length})`}
                    </button>
                  )}
                </div>
              </div>

              {outboundError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                  {outboundError}
                </div>
              )}

              {!outboundReport && !isScanningOutbound && !outboundError && (
                <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center">
                  <Send className="h-7 w-7 text-slate-400" />
                  <p className="mt-2 text-xs font-semibold text-slate-800">
                    Click &ldquo;Scan Outbound Feed&rdquo; to audit Request_Status_Feed
                  </p>
                  <p className="mt-1 max-w-md text-[11px] text-slate-500">
                    Compares every row in the External Outbound workbook against your live SOA, Online Payment, and RFP records to flag stale months, false &ldquo;Paid&rdquo; flags, ghost rows, and missing entries.
                  </p>
                </div>
              )}

              {outboundReport && (
                <>
                  {outboundReport.isUpdateOnlyFrozen && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-950">
                      <div className="flex items-center gap-2">
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span>
                          <strong>Update-Only Lock Active (No New SOAs):</strong> Locked
                          {outboundReport.freezeState?.frozenBy
                            ? ` by ${outboundReport.freezeState.frozenBy}`
                            : ''}
                          {outboundReport.freezeState?.frozenAt
                            ? ` on ${new Date(outboundReport.freezeState.frozenAt).toLocaleString()}`
                            : ''}
                          . Only existing rows in the final sync are audited &amp; updated;{' '}
                          <strong>{outboundReport.skippedNewCount.toLocaleString()}</strong> newer SOA(s) are intentionally skipped.
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <button
                      type="button"
                      onClick={() => setOutboundFilter(outboundFilter === 'high' ? 'all' : 'high')}
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                        outboundFilter === 'high'
                          ? 'border-red-400 bg-red-50'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        High Risk (Month / False Paid / Ghost)
                      </div>
                      <div
                        className={`mt-0.5 font-mono text-lg font-bold tabular-nums ${
                          outboundReport.highRiskCount > 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {outboundReport.highRiskCount}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        outboundReport.isUpdateOnlyFrozen
                          ? setOutboundFilter('all')
                          : setOutboundFilter(outboundFilter === 'missing' ? 'all' : 'missing')
                      }
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                        !outboundReport.isUpdateOnlyFrozen && outboundFilter === 'missing'
                          ? 'border-amber-400 bg-amber-50'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        {outboundReport.isUpdateOnlyFrozen
                          ? 'New SOAs Skipped (Locked)'
                          : 'Missing from Outbound'}
                      </div>
                      <div
                        className={`mt-0.5 font-mono text-lg font-bold tabular-nums ${
                          outboundReport.isUpdateOnlyFrozen
                            ? 'text-amber-700'
                            : outboundReport.missingCount > 0
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {outboundReport.isUpdateOnlyFrozen
                          ? outboundReport.skippedNewCount
                          : outboundReport.missingCount}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOutboundFilter(outboundFilter === 'drift' ? 'all' : 'drift')}
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                        outboundFilter === 'drift'
                          ? 'border-blue-400 bg-blue-50'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Status / RFP / CV Drift
                      </div>
                      <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-slate-800">
                        {outboundReport.driftCount}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOutboundFilter('all')}
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                        outboundFilter === 'all'
                          ? 'border-emerald-400 bg-emerald-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        In Sync ({outboundReport.outboundTotalRows} Sheet Rows)
                      </div>
                      <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-emerald-700">
                        {outboundReport.inSyncCount}
                      </div>
                    </button>
                  </div>

                  {filteredOutboundIssues.length === 0 ? (
                    <EmptyHealthy
                      label={
                        outboundReport.issues.length === 0
                          ? outboundReport.isUpdateOnlyFrozen
                            ? `All ${outboundReport.inSyncCount} frozen outbound row(s) are 100% in sync (${outboundReport.skippedNewCount} post-freeze SOA(s) intentionally skipped).`
                            : `Request_Status_Feed is 100% in sync (${outboundReport.inSyncCount} verified records).`
                          : 'No outbound discrepancies match the current filter.'
                      }
                    />
                  ) : (
                    <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                      {filteredOutboundIssues.map((it) => (
                        <div key={it.id} className="px-3.5 py-2.5 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                it.severity === 'high'
                                  ? 'bg-red-100 text-red-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {it.kind === 'period_or_account_mismatch'
                                ? 'Wrong Month / Account'
                                : it.kind === 'false_paid_or_stale_status'
                                ? 'False / Stale Status'
                                : it.kind === 'ghost_active_row'
                                ? 'Ghost Active Row'
                                : it.kind === 'duplicate_active_helper'
                                ? 'Duplicate Helper'
                                : it.kind === 'missing_from_outbound'
                                ? 'Missing Row'
                                : 'Field Drift'}
                            </span>
                            <span className="font-mono font-bold text-slate-900">{it.requestId}</span>
                            {it.accountNo && (
                              <span className="font-mono text-slate-600">{it.accountNo}</span>
                            )}
                            {it.outboundRowIndex && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                                Sheet Row #{it.outboundRowIndex}
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            <div className="rounded border border-red-200/80 bg-red-50/50 px-2.5 py-1.5">
                              <span className="text-[10px] font-semibold uppercase text-red-700">
                                Submission System Sees:
                              </span>{' '}
                              <span className="font-mono text-[11px] text-slate-800">
                                {it.outboundSummary}
                              </span>
                            </div>
                            <div className="rounded border border-emerald-200/80 bg-emerald-50/50 px-2.5 py-1.5">
                              <span className="text-[10px] font-semibold uppercase text-emerald-700">
                                Live Portal Expected:
                              </span>{' '}
                              <span className="font-mono text-[11px] text-slate-800">
                                {it.expectedSummary}
                              </span>
                            </div>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-600">{it.reason}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyHealthy({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-emerald-200 bg-emerald-50/30 px-6 py-10 text-center">
      <CheckCircle2 className="h-7 w-7 text-emerald-600" />
      <p className="mt-2 text-xs font-medium text-emerald-900">{label}</p>
    </div>
  );
}
