import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  CrossSheetMismatchItem,
  DataIntegrityReport,
  IntegrityCategory,
  RfpBatchDisparityItem,
  repairCrossSheetMismatch,
  repairRfpBatchDisparity,
  runDataIntegrityScan,
} from '../services/dataIntegrityService';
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
    report.rfpBatchDisparities.length > 0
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
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const q = searchQuery.trim().toLowerCase();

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

  const handleExportCsv = () => {
    const rows: Array<Array<string | number>> = [];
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
    exportRowsToCsv(
      `Data_Integrity_Audit_${new Date().toISOString().slice(0, 10)}.csv`,
      ['Category', 'Sheet', 'Row(s)', 'Reference', 'Account No', 'Detail'],
      rows
    );
  };

  const tabs: Array<{ key: IntegrityCategory; label: string; count: number; tone: string }> = [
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
