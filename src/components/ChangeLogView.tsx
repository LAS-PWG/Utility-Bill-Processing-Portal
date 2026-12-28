import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  History,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  AuditLogEntry,
  AuditRevertResult,
  DEFAULT_AUDIT_LOG_SPREADSHEET_ID,
} from '../types/audit';
import { AccessLevel, ConfirmDialogState, PortalUser } from '../types/portal';
import {
  computeAuditRowDiff,
  exportAuditLogsToCsv,
  fetchChangeLogs,
  pruneChangeLogsNow,
  revertChangeLogEntry,
} from '../services/auditLogService';
import {
  expandQueryWithEquivalentAccounts,
  getCachedBillingSnapshot,
  invalidateBillingSnapshotCache,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { ToastBanner } from './ToastBanner';
import { NumericDateInput } from './NumericDateInput';

interface ChangeLogViewProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  canRevertOverride?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onDataReverted?: () => void;
}

type WindowDays = 1 | 3 | 7 | 14;

function formatTimestamp(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-PH', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getActionTone(action: string): string {
  const up = (action || '').toUpperCase();
  if (up === 'CREATE' || up === 'BATCH_CREATE') return 'text-emerald-700 font-semibold';
  if (up === 'CANCEL' || up === 'DELETE') return 'text-red-700 font-semibold';
  if (up === 'REVERT') return 'text-blue-700 font-semibold';
  return 'text-amber-700 font-semibold';
}

export const ChangeLogView: React.FC<ChangeLogViewProps> = ({
  currentUser,
  dbConfig,
  canRevertOverride,
  onRequestConfirm,
  onDataReverted,
}) => {
  const [windowDays, setWindowDays] = useState<WindowDays>(7);
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [actorFilter, setActorFilter] = useState('ALL');
  const [sheetFilter, setSheetFilter] = useState('ALL');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Inspect & Revert state
  const [inspectedEntry, setInspectedEntry] = useState<AuditLogEntry | null>(null);
  const [revertReason, setRevertReason] = useState('');
  const [reverting, setReverting] = useState(false);
  const [pruneModalOpen, setPruneModalOpen] = useState(false);
  const [pruneStep, setPruneStep] = useState<1 | 2>(1);
  const [pruneMode, setPruneMode] = useState<'retention' | 'date_range' | 'all'>('date_range');
  const [pruneFromDate, setPruneFromDate] = useState('');
  const [pruneToDate, setPruneToDate] = useState('');
  const [prunePhrase, setPrunePhrase] = useState('');
  const [pruning, setPruning] = useState(false);
  const [pruneLocalError, setPruneLocalError] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<AuditRevertResult | null>(null);

  const canRevert =
    typeof canRevertOverride === 'boolean'
      ? canRevertOverride
      : currentUser.accessLevel === AccessLevel.Administrator ||
        currentUser.accessLevel === AccessLevel.SubAdministrator;
  const canPrune = currentUser.accessLevel === AccessLevel.Administrator;

  const loadLogs = useCallback(
    async (daysToLoad: WindowDays) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchChangeLogs(dbConfig, { days: daysToLoad, limit: 1000 });
        setEntries(res.entries || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Audit_Change_Log.');
      } finally {
        setLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadLogs(windowDays);
  }, [loadLogs, windowDays]);

  const distinctActors = useMemo(
    () =>
      Array.from(new Set(entries.map((e) => e.actorUsername).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [entries]
  );

  const distinctSheets = useMemo(
    () =>
      Array.from(new Set(entries.map((e) => e.sheetName).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [entries]
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const expandedTerms = q
      ? expandQueryWithEquivalentAccounts(q, getCachedBillingSnapshot(dbConfig))
      : [];
    return entries.filter((e) => {
      if (actorFilter !== 'ALL' && e.actorUsername !== actorFilter) return false;
      if (sheetFilter !== 'ALL' && e.sheetName !== sheetFilter) return false;
      if (actionFilter !== 'ALL' && e.actionType.toUpperCase() !== actionFilter) return false;
      if (statusFilter !== 'ALL' && (e.revertStatus || 'active').toLowerCase() !== statusFilter) {
        return false;
      }
      if (!q) return true;
      const hay = [
        e.logId,
        e.actorUsername,
        e.sheetName,
        e.moduleSource,
        e.recordKey,
        e.summary,
        e.batchId,
      ]
        .join(' ')
        .toLowerCase();
      return expandedTerms.some((term) => hay.includes(term));
    });
  }, [entries, dbConfig, searchQuery, actorFilter, sheetFilter, actionFilter, statusFilter]);

  const metrics = useMemo(() => {
    let activeCount = 0;
    let revertedCount = 0;
    const batches = new Set<string>();
    for (const e of filteredEntries) {
      const st = (e.revertStatus || 'active').toLowerCase();
      if (st === 'reverted') revertedCount += 1;
      else if (st === 'active') activeCount += 1;
      if (e.batchId) batches.add(e.batchId);
    }
    return {
      total: filteredEntries.length,
      activeCount,
      revertedCount,
      batchCount: batches.size,
    };
  }, [filteredEntries]);

  const inspectedDiffs = useMemo(() => {
    if (!inspectedEntry) return [];
    return computeAuditRowDiff(inspectedEntry.beforeJson, inspectedEntry.afterJson);
  }, [inspectedEntry]);

  const batchSiblings = useMemo(() => {
    if (!inspectedEntry?.batchId) return [];
    return entries.filter(
      (e) => e.batchId === inspectedEntry.batchId && e.logId !== inspectedEntry.logId
    );
  }, [entries, inspectedEntry]);

  const handleExportCsv = () => {
    if (filteredEntries.length === 0) return;
    const csv = exportAuditLogsToCsv(filteredEntries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `change-log-${windowDays}d-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusNotice(`Exported ${filteredEntries.length} change log row(s) to CSV.`);
  };

  const executeRevert = async (forceConflict: boolean) => {
    if (!inspectedEntry) return;
    setReverting(true);
    setError(null);
    try {
      const res = await revertChangeLogEntry(dbConfig, {
        logId: inspectedEntry.logId,
        actorUsername: currentUser.username,
        actorRole: currentUser.accessLevel,
        reason: revertReason.trim(),
        forceConflict,
      });

      if (res.conflict && !res.reverted) {
        setConflictState(res);
        return;
      }

      invalidateBillingSnapshotCache();
      onDataReverted?.();
      setConflictState(null);
      setInspectedEntry(null);
      setRevertReason('');
      setStatusNotice(
        `Reverted ${inspectedEntry.logId} — ${res.detail || 'target row restored'}.`
      );
      await loadLogs(windowDays);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revert failed.');
      throw err;
    } finally {
      setReverting(false);
    }
  };

  const requestRevertConfirm = () => {
    if (!inspectedEntry) return;
    const isCreate =
      inspectedEntry.actionType === 'CREATE' || inspectedEntry.actionType === 'BATCH_CREATE';
    onRequestConfirm({
      title: isCreate ? 'Confirm Remove Created Row' : 'Confirm Safe Change Revert',
      description: `Revert ${inspectedEntry.actionType} on ${inspectedEntry.sheetName} Row #${inspectedEntry.targetRowIndex} (${inspectedEntry.recordKey})? This checks for newer edits first and logs a new REVERT entry under ${currentUser.username}.`,
      details: [
        `Log ID: ${inspectedEntry.logId}`,
        `Target: ${inspectedEntry.sheetName} (Row #${inspectedEntry.targetRowIndex})`,
        `Record: ${inspectedEntry.recordKey || '—'} · Original Actor: ${inspectedEntry.actorUsername}`,
        ...(revertReason.trim() ? [`Reason: ${revertReason.trim()}`] : []),
      ],
      confirmLabel: isCreate ? 'Remove Created Row' : 'Confirm Revert',
      tone: 'danger',
      onConfirm: async () => {
        await executeRevert(false);
      },
    });
  };

  const openPruneModal = () => {
    if (!canPrune) return;
    setPruneMode('date_range');
    setPruneStep(1);
    setPruneFromDate('');
    setPruneToDate('');
    setPrunePhrase('');
    setPruneLocalError(null);
    setPruneModalOpen(true);
  };

  const requiredPrunePhrase =
    pruneMode === 'all' ? 'PRUNE ALL' : pruneMode === 'date_range' ? 'PRUNE RANGE' : 'PRUNE EXPIRED';

  const handlePruneStep1Next = () => {
    setPruneLocalError(null);
    if (pruneMode === 'date_range') {
      if (!pruneFromDate && !pruneToDate) {
        setPruneLocalError('Please enter at least a From Date or To Date (MM-DD-YYYY).');
        return;
      }
      if (pruneFromDate && pruneToDate && pruneFromDate > pruneToDate) {
        setPruneLocalError('From Date cannot be later than To Date.');
        return;
      }
    }
    setPrunePhrase('');
    setPruneStep(2);
  };

  const handleExecutePruneFinal = async () => {
    if (!canPrune) return;
    if (prunePhrase.trim().toUpperCase() !== requiredPrunePhrase) {
      setPruneLocalError(`Type "${requiredPrunePhrase}" exactly to confirm.`);
      return;
    }
    setPruning(true);
    setPruneLocalError(null);
    setError(null);
    try {
      const res = await pruneChangeLogsNow(dbConfig, {
        mode: pruneMode,
        retentionDays: 14,
        fromDate: pruneFromDate,
        toDate: pruneToDate,
        confirmPhrase: requiredPrunePhrase,
        actorRole: currentUser.accessLevel,
      });
      const modeDesc =
        pruneMode === 'all'
          ? 'all activity log rows'
          : pruneMode === 'date_range'
          ? `logs in range ${pruneFromDate || 'start'} to ${pruneToDate || 'latest'}`
          : `expired log rows older than ${res.retentionDays} days`;
      setStatusNotice(
        `Pruned ${res.prunedCount} row(s) (${modeDesc}). ${res.remainingCount} log row(s) remaining.`
      );
      setPruneModalOpen(false);
      await loadLogs(windowDays);
    } catch (err) {
      setPruneLocalError(err instanceof Error ? err.message : 'Failed to prune activity logs.');
    } finally {
      setPruning(false);
    }
  };

  const canRevertInspected =
    canRevert &&
    inspectedEntry &&
    (inspectedEntry.revertStatus || 'active').toLowerCase() === 'active' &&
    inspectedEntry.actionType.toUpperCase() !== 'REVERT';

  return (
    <div className="max-w-[1600px] mx-auto px-4 sm:px-6 py-5 space-y-4">
      <ToastBanner message={statusNotice} onDismiss={() => setStatusNotice(null)} />

      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-blue-700" />
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Site-Wide Change Log
            </h1>
          </div>
          <p className="text-xs text-slate-600 mt-0.5">
            Dedicated 7–14 day rolling audit trail (<span className="font-mono">Audit_Change_Log</span> ·{' '}
            <span className="font-mono">{DEFAULT_AUDIT_LOG_SPREADSHEET_ID.slice(0, 10)}…</span>). Inspect diffs or safely revert erroneous changes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Date window buttons */}
          <div className="inline-flex items-center rounded-md border border-slate-200 bg-white p-0.5">
            {([1, 3, 7, 14] as WindowDays[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setWindowDays(d)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  windowDays === d
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {d === 1 ? 'Today' : `${d} Days`}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredEntries.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>

          {canPrune && (
            <button
              type="button"
              onClick={openPruneModal}
              title="Administrator only: Prune expired (>14d), date range, or all activity logs"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-300 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Prune Logs
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadLogs(windowDays)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Compact Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
            Logged Events ({windowDays === 1 ? '24h' : `${windowDays}d`})
          </div>
          <div className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {metrics.total.toLocaleString()}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
            Active (Revertible)
          </div>
          <div className="text-xl font-bold text-emerald-700 tabular-nums mt-0.5">
            {metrics.activeCount.toLocaleString()}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
            Reverted
          </div>
          <div className="text-xl font-bold text-amber-700 tabular-nums mt-0.5">
            {metrics.revertedCount.toLocaleString()}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
            Multi-Row Batches
          </div>
          <div className="text-xl font-bold text-blue-700 tabular-nums mt-0.5">
            {metrics.batchCount.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-lg border border-slate-200 bg-white p-3 flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search Log ID, user, RFP/SOA/account key, summary, batch..."
            className="w-full pl-8 pr-7 py-1.5 text-xs rounded-md border border-slate-300 focus:outline-none focus:border-blue-600"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear activity log search"
              title="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <select
          value={actorFilter}
          onChange={(e) => setActorFilter(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-700"
        >
          <option value="ALL">All Users</option>
          {distinctActors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>

        <select
          value={sheetFilter}
          onChange={(e) => setSheetFilter(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-700"
        >
          <option value="ALL">All Sheets</option>
          {distinctSheets.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-700"
        >
          <option value="ALL">All Actions</option>
          <option value="CREATE">CREATE</option>
          <option value="BATCH_CREATE">BATCH_CREATE</option>
          <option value="UPDATE">UPDATE</option>
          <option value="CANCEL">CANCEL</option>
          <option value="DELETE">DELETE</option>
          <option value="REVERT">REVERT</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-700"
        >
          <option value="ALL">All Statuses</option>
          <option value="active">Active</option>
          <option value="reverted">Reverted</option>
          <option value="n/a">System / Revert Log</option>
        </select>
      </div>

      {/* Log Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto max-h-[65vh]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
              <tr>
                <th className="sticky left-0 z-30 bg-slate-50 px-3 py-2.5 shadow-[1px_0_0_0_rgba(226,232,240,1)] whitespace-nowrap">Timestamp</th>
                <th className="px-3 py-2.5 whitespace-nowrap">User</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Sheet / Module</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Action</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Record / Row</th>
                <th className="px-3 py-2.5">Summary</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Status</th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && entries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    Loading Audit_Change_Log entries…
                  </td>
                </tr>
              ) : filteredEntries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    No change log entries found for the selected window and filters.
                  </td>
                </tr>
              ) : (
                filteredEntries.map((entry) => {
                  const isReverted = (entry.revertStatus || '').toLowerCase() === 'reverted';
                  return (
                    <tr
                      key={entry.logId}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isReverted ? 'opacity-70' : ''
                      }`}
                    >
                      <td className="sticky left-0 z-10 bg-white px-3 py-2 shadow-[1px_0_0_0_rgba(241,245,249,1)] whitespace-nowrap font-mono text-[11px] text-slate-700 tabular-nums">
                        {formatTimestamp(entry.timestamp)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{entry.actorUsername}</div>
                        {entry.actorRole && (
                          <div className="text-[10px] text-slate-500">{entry.actorRole}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="font-mono font-medium text-slate-800">{entry.sheetName}</div>
                        <div className="text-[10px] text-slate-500">
                          {entry.moduleSource || entry.dbScope}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className={getActionTone(entry.actionType)}>{entry.actionType}</span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
                        <div className="text-slate-900 font-medium">{entry.recordKey || '—'}</div>
                        <div className="text-[10px] text-slate-500">
                          Row #{entry.targetRowIndex || '—'}
                          {entry.batchId ? ` · ${entry.batchId.slice(-5)}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-slate-700 max-w-md">
                        <div className="line-clamp-2">{entry.summary || '—'}</div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {isReverted ? (
                          <span className="text-amber-700 font-medium">Reverted</span>
                        ) : entry.actionType.toUpperCase() === 'REVERT' ? (
                          <span className="text-blue-700 font-medium">Rollback Log</span>
                        ) : (
                          <span className="text-emerald-700 font-medium">Active</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setInspectedEntry(entry);
                            setRevertReason('');
                            setConflictState(null);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Diff
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Diff Inspection & Revert Modal */}
      {inspectedEntry && (
        <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className={`text-xs ${getActionTone(inspectedEntry.actionType)}`}>
                    {inspectedEntry.actionType}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono text-xs font-semibold text-slate-900">
                    {inspectedEntry.logId}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5">{inspectedEntry.summary}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setInspectedEntry(null);
                  setConflictState(null);
                }}
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {/* Metadata line */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg bg-slate-50 border border-slate-200 p-3">
                <div>
                  <div className="text-[10px] uppercase text-slate-500 font-semibold">Actor</div>
                  <div className="font-semibold text-slate-900 mt-0.5">
                    {inspectedEntry.actorUsername}
                  </div>
                  <div className="text-[10px] text-slate-500">{inspectedEntry.actorRole || '—'}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-500 font-semibold">Timestamp</div>
                  <div className="font-mono text-slate-800 mt-0.5">
                    {formatTimestamp(inspectedEntry.timestamp)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-500 font-semibold">Target</div>
                  <div className="font-mono font-semibold text-slate-900 mt-0.5">
                    {inspectedEntry.sheetName} · Row #{inspectedEntry.targetRowIndex}
                  </div>
                  <div className="text-[10px] text-slate-500">{inspectedEntry.dbScope}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-500 font-semibold">Status</div>
                  <div className="font-semibold text-slate-900 mt-0.5 capitalize">
                    {inspectedEntry.revertStatus || 'active'}
                  </div>
                  {inspectedEntry.batchId && (
                    <div className="text-[10px] font-mono text-slate-500 truncate">
                      {inspectedEntry.batchId}
                    </div>
                  )}
                </div>
              </div>

              {/* Conflict Banner if live row changed */}
              {conflictState && conflictState.conflict && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 space-y-2">
                  <div className="flex items-start gap-2 text-amber-900 font-semibold">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Conflict Detected — Row Modified Since This Log Entry</span>
                  </div>
                  <p className="text-amber-900">{conflictState.message}</p>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setConflictState(null)}
                      className="px-3 py-1.5 rounded border border-amber-300 bg-white text-amber-900 font-semibold hover:bg-amber-100"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={reverting}
                      onClick={() => void executeRevert(true)}
                      className="px-3 py-1.5 rounded bg-red-700 text-white font-semibold hover:bg-red-800 disabled:opacity-50"
                    >
                      {reverting ? 'Forcing Revert…' : 'Force Revert Anyway'}
                    </button>
                  </div>
                </div>
              )}

              {/* Before vs After Diff Table */}
              <div className="rounded-lg border border-slate-200 overflow-hidden">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
                  Field-Level Before vs. After Snapshot
                </div>
                {inspectedDiffs.length === 0 ? (
                  <div className="px-4 py-6 text-center text-slate-500">
                    No structured field snapshot recorded for this event.
                  </div>
                ) : (
                  <div className="max-h-72 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Field</th>
                          <th className="px-3 py-2">Before</th>
                          <th className="px-3 py-2">After</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspectedDiffs.map((d) => (
                          <tr
                            key={d.field}
                            className={d.changed ? 'bg-amber-50/40' : ''}
                          >
                            <td className="px-3 py-1.5 font-mono font-semibold text-slate-800 whitespace-nowrap">
                              {d.field}
                              {d.changed && (
                                <span className="ml-1.5 text-[10px] text-amber-700 font-sans">
                                  (changed)
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-600 break-all">
                              {d.beforeValue || <span className="text-slate-400">—</span>}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-900 break-all">
                              {d.afterValue || <span className="text-slate-400">—</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Batch siblings if part of a batch */}
              {batchSiblings.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                  <div className="font-semibold text-slate-700 mb-1.5">
                    Other Entries in Batch {inspectedEntry.batchId} ({batchSiblings.length})
                  </div>
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {batchSiblings.map((sib) => (
                      <div
                        key={sib.logId}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="font-mono text-slate-700">
                          {sib.recordKey} (Row #{sib.targetRowIndex})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setInspectedEntry(sib);
                            setConflictState(null);
                          }}
                          className="text-blue-700 hover:underline font-medium"
                        >
                          Inspect
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Revert Controls */}
              {canRevertInspected ? (
                <div className="rounded-lg border border-slate-200 p-3.5 space-y-2.5 bg-white">
                  <label className="block text-xs font-semibold text-slate-800">
                    Revert / Removal Reason (recorded in Audit_Change_Log)
                  </label>
                  <input
                    type="text"
                    value={revertReason}
                    onChange={(e) => setRevertReason(e.target.value)}
                    placeholder="e.g., Duplicate encoding, wrong amount, accidental status change..."
                    className="w-full px-3 py-1.5 text-xs rounded-md border border-slate-300 focus:outline-none focus:border-blue-600"
                  />
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="text-[11px] text-slate-500">
                      {inspectedEntry.actionType === 'CREATE' ||
                      inspectedEntry.actionType === 'BATCH_CREATE'
                        ? 'Will safely remove/clear this created row and log a REVERT entry.'
                        : 'Will restore the Before values onto the target row and log a REVERT entry.'}
                    </span>
                    <button
                      type="button"
                      disabled={reverting}
                      onClick={requestRevertConfirm}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-red-700 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {inspectedEntry.actionType === 'CREATE' ||
                      inspectedEntry.actionType === 'BATCH_CREATE'
                        ? 'Remove Created Row'
                        : 'Revert Change'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-slate-600 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    {inspectedEntry.revertStatus === 'reverted'
                      ? 'This change has already been reverted.'
                      : inspectedEntry.actionType.toUpperCase() === 'REVERT'
                      ? 'This entry is itself a rollback record.'
                      : 'Revert / Remove actions are restricted to Administrator and Sub-Administrator accounts.'}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Admin-Only 2-Step Prune Activity Logs Modal */}
      {pruneModalOpen && canPrune && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Prune Activity Logs"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Trash2 className="h-4 w-4 text-red-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  {pruneStep === 1
                    ? 'Prune Activity Logs (Step 1 of 2 · Admin Only)'
                    : 'Final Confirmation — Permanent Prune (Step 2 of 2)'}
                </h2>
              </div>
              <button
                type="button"
                disabled={pruning}
                onClick={() => setPruneModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                aria-label="Close prune modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {pruneStep === 1 ? (
                <>
                  <p className="text-slate-600">
                    Permanently delete rows from <span className="font-mono font-semibold">Audit_Change_Log</span>{' '}
                    (Row 1 headers are preserved; operational billing tables are never affected).
                  </p>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        ['date_range', 'Prune Date Range', 'Delete logs within From–To dates'],
                        ['all', 'Prune All Logs', 'Clear entire test activity history'],
                        ['retention', 'Expired (>14d)', 'Keep newest 14 days only'],
                      ] as const
                    ).map(([key, title, desc]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setPruneMode(key);
                          setPruneLocalError(null);
                        }}
                        className={`rounded-lg border p-2.5 text-left transition-colors ${
                          pruneMode === key
                            ? 'border-red-600 bg-red-50/70 text-red-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="font-semibold">{title}</div>
                        <div className="mt-0.5 text-[11px] opacity-80">{desc}</div>
                      </button>
                    ))}
                  </div>

                  {pruneMode === 'date_range' && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                      <div className="font-semibold text-slate-700">
                        Select Inclusive Date Range (MM-DD-YYYY)
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            From Date
                          </label>
                          <NumericDateInput
                            value={pruneFromDate}
                            onChange={setPruneFromDate}
                            placeholder="MM-DD-YYYY"
                            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            To Date
                          </label>
                          <NumericDateInput
                            value={pruneToDate}
                            onChange={setPruneToDate}
                            placeholder="MM-DD-YYYY"
                            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {pruneMode === 'all' && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-red-800 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <div>
                        <strong>Warning:</strong> This will delete <strong>every row</strong> in{' '}
                        <span className="font-mono">Audit_Change_Log</span>. Deleted audit logs cannot be recovered.
                      </div>
                    </div>
                  )}

                  {pruneLocalError && (
                    <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                      {pruneLocalError}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => setPruneModalOpen(false)}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handlePruneStep1Next}
                      className="rounded-md bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
                    >
                      Continue to Final Confirmation →
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="rounded-lg border border-red-300 bg-red-50 p-3.5 text-red-900 space-y-1.5">
                    <div className="flex items-center gap-2 font-bold">
                      <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
                      Are you sure you want to permanently prune these logs?
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      Target: <span className="font-mono font-semibold">Audit_Change_Log</span> · Action:{' '}
                      <strong>
                        {pruneMode === 'all'
                          ? 'DELETE ALL ACTIVITY LOGS'
                          : pruneMode === 'date_range'
                          ? `DELETE LOGS FROM ${pruneFromDate || 'START'} TO ${pruneToDate || 'LATEST'}`
                          : 'DELETE EXPIRED LOGS (> 14 DAYS)'}
                      </strong>
                      . This action cannot be undone.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Type <span className="font-mono font-bold text-red-700">{requiredPrunePhrase}</span> to proceed:
                    </label>
                    <input
                      type="text"
                      value={prunePhrase}
                      onChange={(e) => setPrunePhrase(e.target.value)}
                      placeholder={requiredPrunePhrase}
                      autoFocus
                      className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                    />
                  </div>

                  {pruneLocalError && (
                    <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                      {pruneLocalError}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      disabled={pruning}
                      onClick={() => {
                        setPruneStep(1);
                        setPruneLocalError(null);
                      }}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      ← Back
                    </button>
                    <button
                      type="button"
                      disabled={pruning || prunePhrase.trim().toUpperCase() !== requiredPrunePhrase}
                      onClick={() => void handleExecutePruneFinal()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {pruning ? 'Pruning…' : 'Confirm Permanent Prune'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
