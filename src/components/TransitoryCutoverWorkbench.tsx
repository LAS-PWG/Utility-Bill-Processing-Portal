import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FlaskConical,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import {
  autoSyncPrfOutboundFeedSilent,
  buildOldDbCloseoutRows,
  buildTransitoryCutoverPayloads,
  classifyMigratedForCutover,
  clearTransitorySandbox,
  fetchBillingWorkspaceSnapshot,
  fetchTransitorySandbox,
  matchesAccountAwareQuery,
  OldDbCloseoutItem,
  parseSheetDateToIso,
  promoteTransitoryToLive,
  rollbackPromotedMigrated,
  setMigratedCloseoutStatus,
  stageTransitorySandbox,
} from '../services/billingService';
import {
  ArchiveCloseoutSyncItem,
  syncCloseoutDeltaToArchive2026,
} from '../services/archiveService';
import { NumericDateInput } from './NumericDateInput';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import {
  BillingWorkspaceSnapshot,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  DEFAULT_RFP_HEADERS,
  SOA_SHEET_HEADERS,
  TransitoryCutoverItem,
  TransitorySandboxRow,
  TransitorySandboxSnapshot,
} from '../types/billing';
import { AccessLevel, ConfirmDialogState, PortalUser } from '../types/portal';

interface TransitoryCutoverWorkbenchProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

type CutoverViewTab = 'no_rfp' | 'prf_no_rfp' | 'rfp_no_cv_or' | 'sandbox' | 'promoted';
type RfpMissingSubFilter = 'all' | 'both' | 'missing_or_only' | 'missing_cv_only';
type SandboxSubTab = 'soa' | 'online' | 'rfp';

const PAGE_SIZE = 50;

function parseAmountNum(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function formatPeso(value: number): string {
  const num = Number.isFinite(value) ? value : 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}₱${Math.abs(num).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function escapeCsvCell(val: string | number | undefined): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function TransitoryCutoverWorkbench({
  currentUser,
  dbConfig,
  onRequestConfirm,
}: TransitoryCutoverWorkbenchProps) {
  const canMutate = currentUser.accessLevel !== AccessLevel.Viewer;

  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(null);
  const [sandbox, setSandbox] = useState<TransitorySandboxSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [working, setWorking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sandboxWarning, setSandboxWarning] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'info';
    title: string;
    detail: string;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<CutoverViewTab>('no_rfp');
  const [sandboxSubTab, setSandboxSubTab] = useState<SandboxSubTab>('soa');
  const [rfpMissingFilter, setRfpMissingFilter] = useState<RfpMissingSubFilter>('all');
  const [groupRfpMode, setGroupRfpMode] = useState(true);
  const [prfOnlineStatus, setPrfOnlineStatus] = useState<'Auto' | 'Paid' | 'Pending'>('Auto');
  const [closeoutFilter, setCloseoutFilter] = useState<
    'pending' | 'changed' | 'cancelled' | 'completed' | 'closed' | 'all'
  >('pending');
  const [closeoutSearch, setCloseoutSearch] = useState('');
  const [selectedCloseoutRows, setSelectedCloseoutRows] = useState<Set<number>>(() => new Set());
  const [updatingCloseoutRow, setUpdatingCloseoutRow] = useState<number | null>(null);

  // Shared table filters
  const [searchQuery, setSearchQuery] = useState('');
  const [developerFilter, setDeveloperFilter] = useState('all');
  const [billerFilter, setBillerFilter] = useState('all');
  const [monthFilter, setMonthFilter] = useState('all');
  const [excludeStagedInSandbox, setExcludeStagedInSandbox] = useState(false);
  const [dateFilterField, setDateFilterField] = useState<'dueDate' | 'rfpDate' | 'dateSubmitted'>('dueDate');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  // Selected migrated rowIndex values (1-based row in Migrated_Bills_2026)
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());

  const closeoutRows = useMemo<OldDbCloseoutItem[]>(() => {
    if (!snapshot) return [];
    return buildOldDbCloseoutRows(snapshot);
  }, [snapshot]);

  const closeoutCounts = useMemo(() => {
    let pending = 0;
    let changed = 0;
    let cancelled = 0;
    let completed = 0;
    let closed = 0;
    for (const item of closeoutRows) {
      if (item.isClosedInOldDb) closed++;
      else pending++;
      if (item.hasNewChanges && !item.isClosedInOldDb) changed++;
      if (item.hasCancelledRfp && !item.isClosedInOldDb) cancelled++;
      if (item.isCompletedTransaction && !item.isClosedInOldDb) completed++;
    }
    return { total: closeoutRows.length, pending, changed, cancelled, completed, closed };
  }, [closeoutRows]);

  const filteredCloseoutRows = useMemo(() => {
    const q = closeoutSearch.trim().toLowerCase();
    return closeoutRows
      .filter((item) => {
        if (closeoutFilter === 'pending' && item.isClosedInOldDb) return false;
        if (closeoutFilter === 'changed' && (!item.hasNewChanges || item.isClosedInOldDb)) return false;
        if (closeoutFilter === 'cancelled' && (!item.hasCancelledRfp || item.isClosedInOldDb)) return false;
        if (closeoutFilter === 'completed' && (!item.isCompletedTransaction || item.isClosedInOldDb)) return false;
        if (closeoutFilter === 'closed' && !item.isClosedInOldDb) return false;
        if (!q) return true;
        const m = item.migrated;
        const hay = [
          String(m.legacyRow || ''),
          String(m.rowIndex),
          m.accountNo,
          m.biller,
          m.site,
          m.developer,
          m.month,
          m.year,
          m.rfpNo,
          m.cvNo,
          item.liveRfp?.rfpNo || '',
          item.liveRfp?.cvNumber || '',
          item.liveStage,
          ...item.cancelledRfpNos,
          item.cancelStamp,
          ...item.changedFields,
        ].join(' ');
        return matchesAccountAwareQuery(hay, m.accountNo, q, snapshot);
      })
      .sort((a, b) => {
        const ra = Number(a.migrated.legacyRow) || a.migrated.rowIndex;
        const rb = Number(b.migrated.legacyRow) || b.migrated.rowIndex;
        return ra - rb;
      });
  }, [closeoutRows, snapshot, closeoutFilter, closeoutSearch]);

  const [isSyncingArchiveDelta, setIsSyncingArchiveDelta] = useState(false);

  const handleSyncCloseoutToArchive2026 = async () => {
    const targets =
      selectedCloseoutRows.size > 0
        ? closeoutRows.filter((r) => selectedCloseoutRows.has(r.migrated.rowIndex))
        : closeoutRows.filter((r) => r.hasNewChanges || r.isClosedInOldDb);
    if (targets.length === 0) return;

    const payloadItems: ArchiveCloseoutSyncItem[] = targets.map((t) => {
      const orSummary =
        t.liveCvOrs.length > 0
          ? t.liveCvOrs
              .map((o) => [o.receiptType, o.receiptNo, o.receiptDate].filter(Boolean).join(' '))
              .join(' | ')
          : undefined;
      const rfpCancelVal = t.hasCancelledRfp
        ? t.liveRfp && !t.liveRfp.isCancelled
          ? `Old RFP Cancelled (${t.cancelledRfpNos.join(', ') || t.migrated.rfpNo || 'Prev'}) → ${t.liveRfp.rfpNo}`
          : t.cancelStamp || 'Cancelled'
        : undefined;
      return {
        legacyRow: String(t.migrated.legacyRow || ''),
        accountNo: t.migrated.accountNo,
        year: t.migrated.year || '2026',
        month: t.migrated.month,
        migrationStatus: t.isClosedInOldDb ? 'Closed_In_Old_DB' : 'Migrated_To_Live',
        payType: t.liveRfp?.payType || t.liveOnline?.payType || undefined,
        rfpNo: t.liveRfp?.rfpNo || undefined,
        rfpDate: t.liveRfp?.rfpDate || undefined,
        rfpAmount: t.liveRfp?.rfpAmount || undefined,
        rfpStatus: t.liveRfp?.rfpStatus || t.liveStage || undefined,
        rfpCancel: rfpCancelVal,
        cvNumber: t.liveRfp?.cvNumber || t.liveCvOrs[0]?.cvNo || undefined,
        cvDate: t.liveRfp?.cvDate || t.liveCvOrs[0]?.cvDate || undefined,
        paymentDate: t.liveRfp?.paymentDate || t.liveCvOrs[0]?.receiptDate || undefined,
        orSummary,
      };
    });

    setIsSyncingArchiveDelta(true);
    setErrorMsg(null);
    try {
      const res = await syncCloseoutDeltaToArchive2026(dbConfig, payloadItems, {
        actorUsername: currentUser.username,
        actorRole: currentUser.accessLevel,
      });
      setStatusBanner({
        tone: 'success',
        title: `Synced ${res.updatedCount} changed row(s) to Archive_2026`,
        detail:
          res.skippedCount > 0
            ? `${res.skippedCount} row(s) were not yet found in Archive_2026 (commit Archive_2026 once in Historical Archive Migration if needed).`
            : 'Archive_2026 is now up to date with your 2027 Portal changes (~2s targeted upsert).',
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to sync Old DB Closeout changes to Archive_2026 (requires Code.gs v2.12.1).'
      );
    } finally {
      setIsSyncingArchiveDelta(false);
    }
  };

  const handleBatchMarkClosedInOldDb = async () => {
    const rowIds = Array.from(selectedCloseoutRows);
    if (rowIds.length === 0) return;
    setUpdatingCloseoutRow(-1);
    setErrorMsg(null);
    try {
      const res = await setMigratedCloseoutStatus(
        dbConfig,
        rowIds,
        'Closed_In_Old_DB',
        { username: currentUser.username, role: currentUser.accessLevel },
        'Batch Old DB Closeout'
      );
      setSelectedCloseoutRows(new Set());
      setStatusBanner({
        tone: 'success',
        title: `Marked ${res.updatedCount} row(s) as Closed in Old DB`,
        detail: 'Updated Migration Status to Closed_In_Old_DB in Migrated_Bills_2026.',
      });
      await loadWorkspaceAndSandbox(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to batch-close rows in Old DB.');
    } finally {
      setUpdatingCloseoutRow(null);
    }
  };

  const handleToggleCloseoutStatus = async (item: OldDbCloseoutItem) => {
    const nextStatus = item.isClosedInOldDb ? 'Migrated_To_Live' : 'Closed_In_Old_DB';
    setUpdatingCloseoutRow(item.migrated.rowIndex);
    setErrorMsg(null);
    try {
      await setMigratedCloseoutStatus(
        dbConfig,
        [item.migrated.rowIndex],
        nextStatus,
        { username: currentUser.username, role: currentUser.accessLevel },
        item.liveStage
      );
      setStatusBanner({
        tone: 'success',
        title:
          nextStatus === 'Closed_In_Old_DB'
            ? `Marked Old DB Row #${item.migrated.legacyRow || item.migrated.rowIndex} as Closed in Old DB`
            : `Reopened Old DB Row #${item.migrated.legacyRow || item.migrated.rowIndex} for Closeout`,
        detail: `${item.migrated.accountNo} (${item.migrated.month} ${item.migrated.year}) updated in Migrated_Bills_2026.`,
      });
      await loadWorkspaceAndSandbox(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update Old DB Closeout status.');
    } finally {
      setUpdatingCloseoutRow(null);
    }
  };

  const handleRequestRollbackPromoted = (item: OldDbCloseoutItem) => {
    const m = item.migrated;
    const soaMatch = (m.migrationNotes || '').match(/SOA\s+([A-Z0-9_-]+)/i);
    const resolvedSoaId = item.liveSoa?.soaId || (soaMatch && soaMatch[1]) || `MIG-2026-R${m.rowIndex}`;
    const hasCompletedWarning = item.isCompletedTransaction;

    onRequestConfirm({
      title: hasCompletedWarning
        ? `Rollback Completed Row #${m.legacyRow || m.rowIndex}?`
        : `Rollback Promoted Row #${m.legacyRow || m.rowIndex} to Cutover`,
      description: hasCompletedWarning
        ? `WARNING: This migrated row already has completed disbursement data (${item.liveStage}). Rolling back will remove ${resolvedSoaId} from live SOA / Online_Payment, formula-safely clear its RFP_Request row (and orphaned CV_OR rows), and reset Migrated_Bills_2026 back to "Migrated".`
        : `Reverses promotion of ${resolvedSoaId} (${m.accountNo} · ${m.month} ${m.year}): removes it from live SOA / Online_Payment, formula-safely clears any RFP_Request row, and returns it to 2026 Cutover ("Migrated") for clean re-processing.`,
      tone: 'danger',
      confirmLabel: 'Rollback to Cutover',
      details: [
        `Old DB Row: #${m.legacyRow || '—'} · Migrated_Bills_2026 Row #${m.rowIndex}`,
        `Live SOA ID: ${resolvedSoaId} · Current Stage: ${item.liveStage}`,
        'RFP_Request Formulas: 100% preserved (non-formula cells cleared only)',
      ],
      onConfirm: async () => {
        setUpdatingCloseoutRow(m.rowIndex);
        setErrorMsg(null);
        try {
          const res = await rollbackPromotedMigrated(
            dbConfig,
            [{ migratedRowIndex: m.rowIndex, soaId: resolvedSoaId }],
            { username: currentUser.username, role: currentUser.accessLevel },
            `User rollback from ${item.liveStage}`
          );
          setStatusBanner({
            tone: 'info',
            title: `Rolled back Old DB Row #${m.legacyRow || m.rowIndex} to 2026 Cutover`,
            detail: `Removed SOA: ${res.counts.soa}, Online_Payment: ${res.counts.onlinePayment}, RFP_Request: ${res.counts.rfp} (formula-safe), CV_OR: ${res.counts.cvOr}. Row is back in open Cutover buckets.`,
          });
          const freshSnap = await loadWorkspaceAndSandbox(true);
          if (freshSnap) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, freshSnap, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to roll back promoted row.');
        } finally {
          setUpdatingCloseoutRow(null);
        }
      },
    });
  };

  const handleExportCloseoutCsv = () => {
    const headers = [
      'Old DB Row #',
      'Migrated_Bills_2026 Row #',
      'Account No',
      'Period',
      'Biller',
      'Site',
      'Developer',
      'Legacy Amount',
      'Legacy RFP No',
      'Legacy CV No',
      '2027 Live Stage',
      'What Changed in 2027 Portal',
      'Cancelled RFP(s)',
      'Cancellation Details',
      'New RFP No',
      'New RFP Date',
      'New RFP Amount',
      'New Pay Type',
      'New CV No',
      'New CV Date',
      'New OR Count',
      'Replenished Date',
      'Old DB Closeout Status',
    ];
    const csvRows = [
      headers.map(escapeCsvCell).join(','),
      ...filteredCloseoutRows.map((item) => {
        const m = item.migrated;
        return [
          m.legacyRow || '',
          m.rowIndex,
          m.accountNo,
          `${m.month} ${m.year}`.trim(),
          m.biller,
          m.site,
          m.developer,
          m.amount,
          m.rfpNo,
          m.cvNo,
          item.liveStage,
          item.changedFields.join(' ; ') || 'No new changes yet',
          item.cancelledRfpNos.join(', '),
          item.cancelStamp,
          item.liveRfp?.rfpNo || '',
          item.liveRfp?.rfpDate || '',
          item.liveRfp?.rfpAmount || '',
          item.liveRfp?.payType || item.liveOnline?.payType || '',
          item.liveRfp?.cvNumber || '',
          item.liveRfp?.cvDate || '',
          item.liveCvOrs.length,
          item.liveReplenishment?.dateReplenished || '',
          item.isClosedInOldDb ? 'Closed in Old DB' : 'Pending Old DB Update',
        ]
          .map(escapeCsvCell)
          .join(',');
      }),
    ];
    const blob = new Blob([csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `old-db-closeout-checklist-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const operationalUrl = `https://docs.google.com/spreadsheets/d/${DEFAULT_OPERATIONAL_SPREADSHEET_ID}/edit`;

  const loadWorkspaceAndSandbox = useCallback(
    async (forceRefresh: boolean) => {
      if (forceRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMsg(null);
      setSandboxWarning(null);
      try {
        const snap = await fetchBillingWorkspaceSnapshot(
          dbConfig,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          { forceRefresh, refreshScope: 'full' }
        );
        setSnapshot(snap);

        if (dbConfig.appsScriptUrl) {
          try {
            const sb = await fetchTransitorySandbox(dbConfig);
            setSandbox(sb);
          } catch (sbErr) {
            const msg = sbErr instanceof Error ? sbErr.message : String(sbErr);
            setSandbox(null);
            if (/unsupported operational action/i.test(msg)) {
              setSandboxWarning(
                'Republish Code.gs v2.7.0 (Manage deployments -> New version) to enable Separate Sandbox Staging, Permanent Live Promotion, and Formula-Safe Test Wipe.'
              );
            } else {
              setSandboxWarning(`Sandbox read warning: ${msg}`);
            }
          }
        }
        return snap;
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to load migrated bills for cutover.'
        );
        return null;
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadWorkspaceAndSandbox(false);
  }, [loadWorkspaceAndSandbox]);

  // Reset pagination when filters/tabs change
  useEffect(() => {
    setPage(1);
  }, [
    activeTab,
    searchQuery,
    developerFilter,
    billerFilter,
    monthFilter,
    excludeStagedInSandbox,
    dateFilterField,
    dateFrom,
    dateTo,
    rfpMissingFilter,
    groupRfpMode,
  ]);

  const classifiedAll = useMemo(
    () => classifyMigratedForCutover(snapshot?.migratedAll || []),
    [snapshot]
  );

  const itemByMigRow = useMemo(() => {
    const map = new Map<number, TransitoryCutoverItem>();
    for (const item of classifiedAll) {
      map.set(item.record.rowIndex, item);
    }
    return map;
  }, [classifiedAll]);

  const stagedMigRowSet = useMemo(
    () => new Set<number>(sandbox?.stagedMigratedRows || []),
    [sandbox]
  );

  const buckets = useMemo(() => {
    const noRfp: TransitoryCutoverItem[] = [];
    const prfNoRfp: TransitoryCutoverItem[] = [];
    const rfpNoCvOr: TransitoryCutoverItem[] = [];
    const promoted: TransitoryCutoverItem[] = [];

    for (const item of classifiedAll) {
      if (item.bucket === 'no_rfp') noRfp.push(item);
      else if (item.bucket === 'prf_no_rfp') prfNoRfp.push(item);
      else if (item.bucket === 'rfp_no_cv_or') rfpNoCvOr.push(item);
      else if (item.bucket === 'promoted') promoted.push(item);
    }

    const sumAmt = (arr: TransitoryCutoverItem[]) =>
      arr.reduce((acc, it) => acc + parseAmountNum(it.record.rfpAmount || it.record.amount), 0);

    const distinctOpenRfps = new Set(
      rfpNoCvOr.map((it) => `${it.record.developer}|${it.record.rfpNo}`.toLowerCase())
    ).size;

    return {
      noRfp,
      prfNoRfp,
      rfpNoCvOr,
      promoted,
      totals: {
        noRfpAmt: sumAmt(noRfp),
        prfNoRfpAmt: sumAmt(prfNoRfp),
        rfpNoCvOrAmt: sumAmt(rfpNoCvOr),
        promotedAmt: sumAmt(promoted),
        distinctOpenRfps,
      },
    };
  }, [classifiedAll]);

  const currentBucketItems = useMemo(() => {
    if (activeTab === 'no_rfp') return buckets.noRfp;
    if (activeTab === 'prf_no_rfp') return buckets.prfNoRfp;
    if (activeTab === 'rfp_no_cv_or') return buckets.rfpNoCvOr;
    if (activeTab === 'promoted') return buckets.promoted;
    return [];
  }, [activeTab, buckets]);

  // Filter dropdown options derived from current bucket
  const filterOptions = useMemo(() => {
    const devs = new Set<string>();
    const billers = new Set<string>();
    const months = new Set<string>();
    for (const it of currentBucketItems) {
      if (it.record.developer) devs.add(it.record.developer);
      if (it.record.biller) billers.add(it.record.biller);
      if (it.record.month) months.add(it.record.month);
    }
    return {
      developers: Array.from(devs).sort(),
      billers: Array.from(billers).sort(),
      months: Array.from(months),
    };
  }, [currentBucketItems]);

  const stagedInCurrentBucketCount = useMemo(
    () => currentBucketItems.filter((it) => stagedMigRowSet.has(it.record.rowIndex)).length,
    [currentBucketItems, stagedMigRowSet]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return currentBucketItems.filter((it) => {
      const r = it.record;
      if (excludeStagedInSandbox && stagedMigRowSet.has(r.rowIndex)) return false;
      if (developerFilter !== 'all' && r.developer !== developerFilter) return false;
      if (billerFilter !== 'all' && r.biller !== billerFilter) return false;
      if (monthFilter !== 'all' && r.month !== monthFilter) return false;
      if (dateFrom || dateTo) {
        const rawDate =
          dateFilterField === 'rfpDate'
            ? r.rfpDate
            : dateFilterField === 'dateSubmitted'
              ? r.dateSubmitted
              : r.dueDate;
        const isoDate = parseSheetDateToIso(rawDate || '');
        if (!isoDate) return false;
        if (dateFrom && isoDate < dateFrom) return false;
        if (dateTo && isoDate > dateTo) return false;
      }
      if (activeTab === 'rfp_no_cv_or') {
        if (rfpMissingFilter === 'both' && !(it.missingCv && it.missingOr)) return false;
        if (rfpMissingFilter === 'missing_or_only' && !(it.hasCv && it.missingOr)) return false;
        if (rfpMissingFilter === 'missing_cv_only' && !(it.missingCv && it.hasOr)) return false;
      }
      if (q) {
        const hay = [
          r.accountNo,
          r.biller,
          r.developer,
          r.site,
          r.rfpNo,
          r.cvNo,
          r.referenceId,
          r.payType,
          r.status,
          r.migrationNotes,
          r.month,
          r.year,
        ]
          .filter(Boolean)
          .join(' ');
        if (!matchesAccountAwareQuery(hay, r.accountNo, q, snapshot)) return false;
      }
      return true;
    });
  }, [
    currentBucketItems,
    snapshot,
    excludeStagedInSandbox,
    stagedMigRowSet,
    developerFilter,
    billerFilter,
    monthFilter,
    dateFilterField,
    dateFrom,
    dateTo,
    activeTab,
    rfpMissingFilter,
    searchQuery,
  ]);

  // Grouped view for Bucket C (RFP without CV/OR) so entire RFPs can be migrated intact
  const groupedRfps = useMemo(() => {
    if (activeTab !== 'rfp_no_cv_or') return [];
    const map = new Map<
      string,
      {
        groupKey: string;
        rfpNo: string;
        developer: string;
        rfpDate: string;
        payType: string;
        cvNo: string;
        orSummary: string;
        missingCv: boolean;
        missingOr: boolean;
        billerSummary: string;
        totalAmount: number;
        items: TransitoryCutoverItem[];
      }
    >();
    for (const it of filteredItems) {
      const r = it.record;
      const gKey = `${(r.developer || '').toLowerCase()}|${(r.rfpNo || '').toLowerCase()}`;
      const existing = map.get(gKey);
      const amt = parseAmountNum(r.rfpAmount || r.amount);
      if (!existing) {
        map.set(gKey, {
          groupKey: gKey,
          rfpNo: r.rfpNo || '—',
          developer: r.developer || '—',
          rfpDate: r.rfpDate || '',
          payType: r.payType || '',
          cvNo: it.hasCv ? r.cvNo : '',
          orSummary: it.hasOr ? r.orSummary || r.receiptTypes || 'Has OR' : '',
          missingCv: it.missingCv,
          missingOr: it.missingOr,
          billerSummary: r.biller || '—',
          totalAmount: amt,
          items: [it],
        });
      } else {
        existing.totalAmount += amt;
        existing.items.push(it);
        if (it.missingCv) existing.missingCv = true;
        if (it.missingOr) existing.missingOr = true;
        if (!existing.cvNo && it.hasCv) existing.cvNo = r.cvNo;
        if (!existing.orSummary && it.hasOr) {
          existing.orSummary = r.orSummary || r.receiptTypes || 'Has OR';
        }
        if (r.biller && !existing.billerSummary.includes(r.biller)) {
          existing.billerSummary = `${existing.billerSummary} +`;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.rfpNo.localeCompare(b.rfpNo));
  }, [activeTab, filteredItems]);

  const totalListLength =
    activeTab === 'rfp_no_cv_or' && groupRfpMode ? groupedRfps.length : filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(totalListLength / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);

  const pagedItems = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredItems.slice(start, start + PAGE_SIZE);
  }, [filteredItems, safePage]);

  const pagedRfpGroups = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return groupedRfps.slice(start, start + PAGE_SIZE);
  }, [groupedRfps, safePage]);

  // Selected items that are eligible for staging/promotion (open buckets only)
  const selectedEligibleItems = useMemo(() => {
    const list: TransitoryCutoverItem[] = [];
    selectedRows.forEach((rowIdx) => {
      const it = itemByMigRow.get(rowIdx);
      if (it && it.bucket !== 'promoted') {
        list.push(it);
      }
    });
    return list;
  }, [selectedRows, itemByMigRow]);

  const selectedTotalAmount = useMemo(
    () =>
      selectedEligibleItems.reduce(
        (sum, it) => sum + parseAmountNum(it.record.rfpAmount || it.record.amount),
        0
      ),
    [selectedEligibleItems]
  );

  // Selection helpers
  const toggleRowSelection = (rowIdx: number) => {
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (next.has(rowIdx)) next.delete(rowIdx);
      else next.add(rowIdx);
      return next;
    });
  };

  const toggleGroupSelection = (items: TransitoryCutoverItem[]) => {
    const allSelected = items.every((it) => selectedRows.has(it.record.rowIndex));
    setSelectedRows((prev) => {
      const next = new Set(prev);
      for (const it of items) {
        if (allSelected) next.delete(it.record.rowIndex);
        else next.add(it.record.rowIndex);
      }
      return next;
    });
  };

  const selectFirstN = (count: number) => {
    if (activeTab === 'promoted' || activeTab === 'sandbox') return;
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (activeTab === 'rfp_no_cv_or' && groupRfpMode) {
        const slice = groupedRfps.slice(0, count);
        for (const grp of slice) {
          for (const it of grp.items) next.add(it.record.rowIndex);
        }
      } else {
        for (const it of filteredItems.slice(0, count)) {
          next.add(it.record.rowIndex);
        }
      }
      return next;
    });
  };

  const selectCurrentPage = () => {
    if (activeTab === 'promoted' || activeTab === 'sandbox') return;
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (activeTab === 'rfp_no_cv_or' && groupRfpMode) {
        for (const grp of pagedRfpGroups) {
          for (const it of grp.items) next.add(it.record.rowIndex);
        }
      } else {
        for (const it of pagedItems) {
          next.add(it.record.rowIndex);
        }
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedRows(new Set());

  // STAGE TO SEPARATE SANDBOX (_Transitory_*)
  const handleStageSelectedToSandbox = () => {
    if (!snapshot || !canMutate || selectedEligibleItems.length === 0) return;

    const byBucket = {
      no_rfp: selectedEligibleItems.filter((i) => i.bucket === 'no_rfp').length,
      prf_no_rfp: selectedEligibleItems.filter((i) => i.bucket === 'prf_no_rfp').length,
      rfp_no_cv_or: selectedEligibleItems.filter((i) => i.bucket === 'rfp_no_cv_or').length,
    };

    onRequestConfirm({
      title: `Stage ${selectedEligibleItems.length} Record(s) to Separate Test Sandbox`,
      description:
        'Writes mapped records strictly into temporary isolated test tabs (_Transitory_SOA, _Transitory_Online_Payment, _Transitory_RFP_Request). Zero changes are made to live operational sheets or Migrated_Bills_2026.',
      details: [
        `Selected Records: ${selectedEligibleItems.length} (Total ${formatPeso(selectedTotalAmount)})`,
        `Breakdown: No RFP (${byBucket.no_rfp}) · PRF without RFP (${byBucket.prf_no_rfp}) · RFP without CV/OR (${byBucket.rfp_no_cv_or})`,
        `PRF Online Status Setting: ${prfOnlineStatus}`,
        'Live SOA / Online_Payment / RFP_Request / Migrated_Bills_2026: 100% Untouched',
      ],
      confirmLabel: 'Stage to Sandbox (Test Only)',
      tone: 'primary',
      onConfirm: async () => {
        setWorking(true);
        setErrorMsg(null);
        try {
          const writeItems = buildTransitoryCutoverPayloads(selectedEligibleItems, snapshot, {
            actorUsername: currentUser.username,
            prfOnlineStatus,
          });
          const res = await stageTransitorySandbox(dbConfig, {
            items: writeItems,
            soaHeaders:
              snapshot.soaHeaders.length > 0 ? snapshot.soaHeaders : Array.from(SOA_SHEET_HEADERS),
            onlinePaymentHeaders:
              snapshot.onlinePaymentHeaders.length > 0
                ? snapshot.onlinePaymentHeaders
                : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS),
            rfpHeaders:
              snapshot.rfpHeaders.length > 0 ? snapshot.rfpHeaders : Array.from(DEFAULT_RFP_HEADERS),
            actor: { username: currentUser.username, role: currentUser.accessLevel },
          });
          const updatedSb = await fetchTransitorySandbox(dbConfig);
          setSandbox(updatedSb);
          clearSelection();
          setStatusBanner({
            tone: 'info',
            title: `Staged ${res.stagedCount} record(s) into separate _Transitory_* test sheets`,
            detail: `Batch ${res.batchId} · _Transitory_SOA: +${res.countsByTab.soa}, _Transitory_Online_Payment: +${res.countsByTab.onlinePayment}, _Transitory_RFP_Request: +${res.countsByTab.rfp}${
              res.skippedAlreadyStagedCount > 0
                ? ` (${res.skippedAlreadyStagedCount} already staged skipped)`
                : ''
            }. Live tabs untouched.`,
          });
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to stage sandbox batch.');
          throw err;
        } finally {
          setWorking(false);
        }
      },
    });
  };

  // PERMANENT PROMOTION TO LIVE TABLES + TAGGING IN Migrated_Bills_2026
  const executePermanentPromotion = (itemsToPromote: TransitoryCutoverItem[], sourceLabel: string) => {
    if (!snapshot || !canMutate || itemsToPromote.length === 0) return;

    const totalAmt = itemsToPromote.reduce(
      (sum, it) => sum + parseAmountNum(it.record.rfpAmount || it.record.amount),
      0
    );
    const soaCount = itemsToPromote.length;
    const onlineCount = itemsToPromote.filter((i) => i.bucket === 'prf_no_rfp').length;
    const rfpCount = itemsToPromote.filter((i) => i.bucket === 'rfp_no_cv_or').length;

    onRequestConfirm({
      title: `Permanently Migrate ${itemsToPromote.length} Record(s) to Live Portal Tables`,
      description:
        'Appends mapped records into live SOA, Online_Payment, and/or RFP_Request (preserving all formulas) and permanently tags the source rows in Migrated_Bills_2026 as "Migrated_To_Live" so they will never double-count in ledgers or duplicate checks.',
      details: [
        `Source: ${sourceLabel} (${itemsToPromote.length} records · ${formatPeso(totalAmt)})`,
        `Live Targets: SOA (+${soaCount}) · Online_Payment (+${onlineCount}) · RFP_Request (+${rfpCount})`,
        'Migrated_Bills_2026 Tagging: Migration Status -> Migrated_To_Live (+ audit stamp in Migration Notes)',
        'Sandbox Cleanup: Promoted rows automatically removed from _Transitory_* test sheets',
      ],
      confirmLabel: 'Migrate Permanently to Live',
      tone: 'primary',
      onConfirm: async () => {
        setWorking(true);
        setErrorMsg(null);
        try {
          const writeItems = buildTransitoryCutoverPayloads(itemsToPromote, snapshot, {
            actorUsername: currentUser.username,
            prfOnlineStatus,
          });
          const res = await promoteTransitoryToLive(dbConfig, {
            items: writeItems,
            soaHeaders:
              snapshot.soaHeaders.length > 0 ? snapshot.soaHeaders : Array.from(SOA_SHEET_HEADERS),
            onlinePaymentHeaders:
              snapshot.onlinePaymentHeaders.length > 0
                ? snapshot.onlinePaymentHeaders
                : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS),
            rfpHeaders:
              snapshot.rfpHeaders.length > 0 ? snapshot.rfpHeaders : Array.from(DEFAULT_RFP_HEADERS),
            removeFromSandbox: true,
            actor: { username: currentUser.username, role: currentUser.accessLevel },
          });
          clearSelection();
          const freshSnap = await loadWorkspaceAndSandbox(true);
          if (freshSnap) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, freshSnap, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
          setStatusBanner({
            tone: 'success',
            title: `Permanently migrated ${res.promotedCount} record(s) to live tables`,
            detail: `Batch ${res.batchId} · Live SOA: +${res.countsByTab.soa}, Online_Payment: +${res.countsByTab.onlinePayment}, RFP_Request: +${res.countsByTab.rfp}. Source rows tagged Migrated_To_Live in Migrated_Bills_2026.`,
          });
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Permanent promotion failed.');
          throw err;
        } finally {
          setWorking(false);
        }
      },
    });
  };

  // Promote all currently staged Sandbox rows to Live
  const handlePromoteAllSandbox = () => {
    if (!sandbox || sandbox.stagedMigratedRows.length === 0) return;
    const matchedItems = sandbox.stagedMigratedRows
      .map((mr) => itemByMigRow.get(mr))
      .filter((it): it is TransitoryCutoverItem => Boolean(it && it.bucket !== 'promoted'));
    if (matchedItems.length === 0) {
      setErrorMsg('No open un-promoted migrated rows match the current sandbox queue.');
      return;
    }
    executePermanentPromotion(matchedItems, 'Verified Sandbox Queue (_Transitory_*)');
  };

  const handleRemoveSingleFromSandbox = (migRow: number) => {
    if (!canMutate || !migRow) return;
    onRequestConfirm({
      title: `Remove Migrated Row #${migRow} from Sandbox`,
      description:
        'Removes this test record from all _Transitory_* sandbox tabs. Live sheets and Migrated_Bills_2026 are not affected.',
      confirmLabel: 'Remove from Sandbox',
      tone: 'danger',
      onConfirm: async () => {
        setWorking(true);
        setErrorMsg(null);
        try {
          await clearTransitorySandbox(dbConfig, {
            migratedRows: [migRow],
            actor: { username: currentUser.username, role: currentUser.accessLevel },
          });
          const updated = await fetchTransitorySandbox(dbConfig);
          setSandbox(updated);
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to remove row from sandbox.');
          throw err;
        } finally {
          setWorking(false);
        }
      },
    });
  };

  const handleClearEntireSandbox = (deleteTabs: boolean) => {
    if (!canMutate) return;
    onRequestConfirm({
      title: deleteTabs
        ? 'Delete Temporary _Transitory_* Sandbox Tabs'
        : 'Clear All Rows in Separate Sandbox Tabs',
      description: deleteTabs
        ? 'Deletes the temporary _Transitory_SOA, _Transitory_Online_Payment, and _Transitory_RFP_Request tabs from the spreadsheet. Live operational tabs and Migrated_Bills_2026 are strictly untouched.'
        : 'Empties all staged test rows from _Transitory_SOA, _Transitory_Online_Payment, and _Transitory_RFP_Request while keeping headers ready for new test batches.',
      confirmLabel: deleteTabs ? 'Delete Sandbox Tabs' : 'Clear Sandbox Data',
      tone: 'danger',
      onConfirm: async () => {
        setWorking(true);
        setErrorMsg(null);
        try {
          const res = await clearTransitorySandbox(dbConfig, {
            deleteTabs,
            actor: { username: currentUser.username, role: currentUser.accessLevel },
          });
          const updated = await fetchTransitorySandbox(dbConfig);
          setSandbox(updated);
          setStatusBanner({
            tone: 'info',
            title: deleteTabs
              ? `Deleted temporary sandbox tabs (${res.affectedTabs.join(', ') || 'none'})`
              : `Cleared ${res.removedRowsTotal} staged test row(s) from sandbox`,
            detail: 'Live operational tables and Migrated_Bills_2026 remain completely untouched.',
          });
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to clear sandbox.');
          throw err;
        } finally {
          setWorking(false);
        }
      },
    });
  };

  // CSV export for current open/promoted bucket
  const handleExportCsv = () => {
    if (filteredItems.length === 0) return;
    const headers = [
      'Migrated Row',
      'Bucket',
      'Suggested SOA ID',
      'Account No',
      'Developer',
      'Biller',
      'Site',
      'Year',
      'Month',
      'Type',
      'Pay Type',
      'Amount',
      'RFP No',
      'RFP Date',
      'CV Number',
      'OR Summary',
      'Status',
      'Target Tabs',
      'Migration Notes',
    ];
    const rows = filteredItems.map((it) => {
      const r = it.record;
      return [
        r.rowIndex,
        it.bucket,
        it.suggestedSoaId,
        r.accountNo,
        r.developer,
        r.biller,
        r.site,
        r.year,
        r.month,
        r.type,
        r.payType || '',
        r.rfpAmount || r.amount,
        r.rfpNo,
        r.rfpDate || '',
        r.cvNo,
        r.orSummary || '',
        r.status,
        it.targetLabel,
        r.migrationNotes || '',
      ]
        .map(escapeCsvCell)
        .join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `legacy-cutover-${activeTab}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeSandboxRows: TransitorySandboxRow[] =
    sandboxSubTab === 'soa'
      ? sandbox?.soaRows || []
      : sandboxSubTab === 'online'
      ? sandbox?.onlinePaymentRows || []
      : sandbox?.rfpRows || [];

  return (
    <main className="mx-auto max-w-[1440px] px-6 py-8 lg:px-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 lg:flex-row lg:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Temporary Transitory Cutover</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">Source: Migrated_Bills_2026</span>
            <span aria-hidden="true">·</span>
            <span>Separate Sandbox Testing + Permanent Live Tagging</span>
          </div>
          <h1 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
            Legacy Cutover Workbench
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">
            Review open legacy records without RFP, PRF entries without RFP, and open RFPs missing
            CV or OR. Stage batches into separate <span className="font-mono">_Transitory_*</span>{' '}
            test sheets first, then promote verified batches permanently into live tables (tagged{' '}
            <span className="font-mono">Migrated_To_Live</span> in{' '}
            <span className="font-mono">Migrated_Bills_2026</span>).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href={operationalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            Open Operational Sheet
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <button
            type="button"
            disabled={loading || refreshing || working}
            onClick={() => void loadWorkspaceAndSandbox(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh Cutover Data
          </button>
        </div>
      </div>

      {/* Banners */}
      {sandboxWarning && (
        <div className="mt-5 flex items-start gap-2.5 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">Apps Script v2.7.0 Update Needed for Sandbox &amp; Live Promotion</p>
            <p className="mt-0.5">{sandboxWarning}</p>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="mt-5 flex items-start gap-2.5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <div>
            <p className="font-semibold">Cutover Operation Error</p>
            <p className="mt-0.5">{errorMsg}</p>
          </div>
        </div>
      )}

      {statusBanner && (
        <div
          className={`mt-5 flex items-start justify-between gap-3 rounded-md border px-4 py-3 text-xs ${
            statusBanner.tone === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-blue-200 bg-blue-50 text-blue-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">{statusBanner.title}</p>
              <p className="mt-0.5 opacity-90">{statusBanner.detail}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-xs font-medium underline underline-offset-2 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 5-Column Summary Strip (clickable bucket switches) */}
      <section className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => setActiveTab('no_rfp')}
          className={`rounded-lg border px-4 py-3.5 text-left transition-colors ${
            activeTab === 'no_rfp'
              ? 'border-blue-700 bg-blue-50/40'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-xs font-medium text-slate-500">a. No RFP (Regular)</p>
          <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {buckets.noRfp.length.toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            {formatPeso(buckets.totals.noRfpAmt)} · Target: SOA
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('prf_no_rfp')}
          className={`rounded-lg border px-4 py-3.5 text-left transition-colors ${
            activeTab === 'prf_no_rfp'
              ? 'border-blue-700 bg-blue-50/40'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-xs font-medium text-slate-500">b. PRF without RFP</p>
          <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {buckets.prfNoRfp.length.toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            {formatPeso(buckets.totals.prfNoRfpAmt)} · SOA + Online
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rfp_no_cv_or')}
          className={`rounded-lg border px-4 py-3.5 text-left transition-colors ${
            activeTab === 'rfp_no_cv_or'
              ? 'border-blue-700 bg-blue-50/40'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-xs font-medium text-slate-500">c. RFP without CV / OR</p>
          <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {buckets.rfpNoCvOr.length.toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            {buckets.totals.distinctOpenRfps.toLocaleString()} RFPs · {formatPeso(buckets.totals.rfpNoCvOrAmt)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('sandbox')}
          className={`rounded-lg border px-4 py-3.5 text-left transition-colors ${
            activeTab === 'sandbox'
              ? 'border-blue-700 bg-blue-50/40'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-xs font-medium text-slate-500">Separate Test Sandbox</p>
          <p className="mt-1 font-mono text-xl font-bold text-blue-700 tabular-nums">
            {(sandbox?.counts.uniqueMigratedRows ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            SOA {sandbox?.counts.soa ?? 0} · Onl {sandbox?.counts.onlinePayment ?? 0} · RFP{' '}
            {sandbox?.counts.rfp ?? 0}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('promoted')}
          className={`rounded-lg border px-4 py-3.5 text-left transition-colors ${
            activeTab === 'promoted'
              ? 'border-blue-700 bg-blue-50/40'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <p className="text-xs font-medium text-slate-500">Old DB Closeout</p>
          <p className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
            {closeoutCounts.pending.toLocaleString()}
            <span className="ml-1.5 text-xs font-normal text-slate-500">
              / {closeoutCounts.total.toLocaleString()}
            </span>
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            {closeoutCounts.changed} changed · {closeoutCounts.closed} closed
          </p>
        </button>
      </section>

      {/* Main Workspace Surface */}
      <section className="mt-6 rounded-lg border border-slate-200 bg-white">
        {/* Segmented Bucket Tabs + Right Action Bar */}
        <div className="flex flex-col justify-between gap-3 border-b border-slate-200 px-5 py-4 lg:flex-row lg:items-center">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                ['no_rfp', `a. No RFP (${buckets.noRfp.length})`],
                ['prf_no_rfp', `b. PRF without RFP (${buckets.prfNoRfp.length})`],
                ['rfp_no_cv_or', `c. RFP without CV/OR (${buckets.rfpNoCvOr.length})`],
                ['sandbox', `Test Sandbox (${sandbox?.counts.uniqueMigratedRows ?? 0})`],
                ['promoted', `Old DB Closeout (${closeoutCounts.pending} open)`],
              ] as Array<[CutoverViewTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeTab !== 'sandbox' && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {activeTab === 'prf_no_rfp' && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                  <span>Online Status:</span>
                  <select
                    value={prfOnlineStatus}
                    onChange={(e) => setPrfOnlineStatus(e.target.value as 'Auto' | 'Paid' | 'Pending')}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                  >
                    <option value="Auto">Auto (Paid Online if Payment Date exists, else Pending)</option>
                    <option value="Pending">Pending (Awaiting Payment)</option>
                    <option value="Paid">Paid (For Liquidation RFP)</option>
                  </select>
                </label>
              )}

              <button
                type="button"
                disabled={filteredItems.length === 0}
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            </div>
          )}
        </div>

        {/* Loading State */}
        {loading ? (
          <div className="flex items-center justify-center gap-3 px-6 py-20 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-slate-600" />
            Loading Migrated_Bills_2026 records and transitory sandbox…
          </div>
        ) : activeTab === 'sandbox' ? (
          /* ===================== SANDBOX TEST DATA VIEW ===================== */
          <div className="p-5">
            <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 lg:flex-row lg:items-center">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Isolated Test Sandbox Tables (_Transitory_*)
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Verify mapped fields safely in separate spreadsheet tabs before promoting to live
                  operational tables. Promoting moves records into live{' '}
                  <span className="font-mono">SOA</span> /{' '}
                  <span className="font-mono">Online_Payment</span> /{' '}
                  <span className="font-mono">RFP_Request</span> and permanently tags{' '}
                  <span className="font-mono">Migrated_To_Live</span> in{' '}
                  <span className="font-mono">Migrated_Bills_2026</span>.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={!canMutate || working || (sandbox?.counts.uniqueMigratedRows ?? 0) === 0}
                  onClick={() => handleClearEntireSandbox(false)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Rows
                </button>
                <button
                  type="button"
                  disabled={!canMutate || working}
                  onClick={() => handleClearEntireSandbox(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                >
                  Delete _Transitory Tabs
                </button>
                <button
                  type="button"
                  disabled={!canMutate || working || (sandbox?.counts.uniqueMigratedRows ?? 0) === 0}
                  onClick={handlePromoteAllSandbox}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {working ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  Promote Verified Sandbox to Live ({sandbox?.counts.uniqueMigratedRows ?? 0})
                </button>
              </div>
            </div>

            {/* Sandbox Sub-Tabs */}
            <div className="mt-4 flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 w-fit">
              {(
                [
                  ['soa', `_Transitory_SOA (${sandbox?.counts.soa ?? 0})`],
                  ['online', `_Transitory_Online_Payment (${sandbox?.counts.onlinePayment ?? 0})`],
                  ['rfp', `_Transitory_RFP_Request (${sandbox?.counts.rfp ?? 0})`],
                ] as Array<[SandboxSubTab, string]>
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSandboxSubTab(k)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    sandboxSubTab === k
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {activeSandboxRows.length === 0 ? (
              <div className="mt-6 rounded-md border border-dashed border-slate-300 px-6 py-14 text-center">
                <FlaskConical className="mx-auto h-6 w-6 text-slate-400" />
                <p className="mt-2 text-sm font-medium text-slate-800">
                  No rows staged in this sandbox tab yet
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Select records from Bucket a, b, or c and click{' '}
                  <span className="font-medium text-slate-700">Stage to Separate Sandbox</span> to
                  test your cutover safely before touching live data.
                </p>
              </div>
            ) : (
              <div className="mt-4 overflow-x-auto rounded-md border border-slate-200">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="border-b border-slate-200 px-3 py-2.5">Mig Row</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Batch</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">SOA / Req ID</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Account No</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Payee / Biller</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Dev</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Period</th>
                      <th className="border-b border-slate-200 px-3 py-2.5 text-right">Amount</th>
                      {sandboxSubTab === 'online' && (
                        <>
                          <th className="border-b border-slate-200 px-3 py-2.5">Pay Type</th>
                          <th className="border-b border-slate-200 px-3 py-2.5">Status</th>
                        </>
                      )}
                      {sandboxSubTab === 'rfp' && (
                        <>
                          <th className="border-b border-slate-200 px-3 py-2.5">RFP No</th>
                          <th className="border-b border-slate-200 px-3 py-2.5">CV No</th>
                          <th className="border-b border-slate-200 px-3 py-2.5">RFP Status</th>
                        </>
                      )}
                      <th className="border-b border-slate-200 px-3 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeSandboxRows.map((row) => {
                      const rec = row.record;
                      const soaId = rec['SOA ID'] || rec['Request ID'] || '—';
                      const accNo = rec['Account No'] || rec['Account_No'] || '—';
                      const biller = rec['Payee'] || rec['Biller'] || '—';
                      const dev = rec['Developer'] || '—';
                      const period = `${rec['Month'] || ''} ${rec['Year'] || ''}`.trim() || '—';
                      const amt = parseAmountNum(rec['Total Due'] || rec['RFP Amount'] || rec['Amount']);
                      return (
                        <tr key={`${sandboxSubTab}-${row.rowIndex}`} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono text-slate-600 tabular-nums">
                            #{row.migratedRow || row.rowIndex}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                            {row.cutoverBatchId || '—'}
                          </td>
                          <td className="px-3 py-2 font-mono font-medium text-slate-900">{soaId}</td>
                          <td className="px-3 py-2 font-mono text-slate-800">{accNo}</td>
                          <td className="max-w-[200px] truncate px-3 py-2 text-slate-800">
                            {biller}
                          </td>
                          <td className="px-3 py-2 text-slate-700">{dev}</td>
                          <td className="px-3 py-2 text-slate-700 whitespace-nowrap">{period}</td>
                          <td className="px-3 py-2 text-right font-mono font-medium text-slate-900 tabular-nums">
                            {formatPeso(amt)}
                          </td>
                          {sandboxSubTab === 'online' && (
                            <>
                              <td className="px-3 py-2 text-slate-700">{rec['Pay Type'] || '—'}</td>
                              <td className="px-3 py-2 font-medium text-blue-700">
                                {rec['Status'] || '—'}
                              </td>
                            </>
                          )}
                          {sandboxSubTab === 'rfp' && (
                            <>
                              <td className="px-3 py-2 font-mono text-slate-900">
                                {rec['RFP No'] || '—'}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-700">
                                {rec['CV Number'] || '—'}
                              </td>
                              <td className="px-3 py-2 text-slate-700">
                                {rec['RFP Status'] || '—'}
                              </td>
                            </>
                          )}
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              disabled={!canMutate || working}
                              onClick={() => handleRemoveSingleFromSandbox(row.migratedRow)}
                              className="text-xs font-medium text-red-700 hover:underline disabled:opacity-50"
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : activeTab === 'promoted' ? (
          /* ===================== OLD DB CLOSEOUT CHECKLIST VIEW ===================== */
          <div className="p-5 space-y-4">
            <div className="flex flex-col justify-between gap-3 border-b border-slate-200 pb-4 lg:flex-row lg:items-center">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Old DB Closeout Tracker (`POWER WATER BILLS` Manual Update List)
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Lists every promoted 2026 bill from <span className="font-mono">Migrated_Bills_2026</span> alongside
                  every new RFP, CV, OR/Receipt, Cancellation, or Replenishment recorded in the 2027 Portal so you can
                  easily locate the exact row in the old database and mark it closed once updated.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {canMutate && selectedCloseoutRows.size > 0 && (
                  <button
                    type="button"
                    disabled={updatingCloseoutRow !== null}
                    onClick={() => void handleBatchMarkClosedInOldDb()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Mark Selected Closed ({selectedCloseoutRows.size})
                  </button>
                )}
                {canMutate && (closeoutCounts.changed > 0 || closeoutCounts.closed > 0 || selectedCloseoutRows.size > 0) && (
                  <button
                    type="button"
                    disabled={isSyncingArchiveDelta}
                    onClick={() => void handleSyncCloseoutToArchive2026()}
                    title="Fast ~2s targeted push of changed/closed 2027 Portal rows directly into Archive_2026"
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isSyncingArchiveDelta ? 'animate-spin' : ''}`} />
                    {isSyncingArchiveDelta
                      ? 'Syncing Archive_2026…'
                      : `Sync to Archive_2026 (${
                          selectedCloseoutRows.size > 0
                            ? selectedCloseoutRows.size
                            : closeoutRows.filter((r) => r.hasNewChanges || r.isClosedInOldDb).length
                        })`}
                  </button>
                )}
                <button
                  type="button"
                  disabled={filteredCloseoutRows.length === 0}
                  onClick={handleExportCloseoutCsv}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export Closeout CSV ({filteredCloseoutRows.length})
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['pending', `Pending Old DB Update (${closeoutCounts.pending})`],
                    ['completed', `Completed CV/OR (${closeoutCounts.completed})`],
                    ['changed', `Has New 2027 Changes (${closeoutCounts.changed})`],
                    ['cancelled', `Cancelled RFPs (${closeoutCounts.cancelled})`],
                    ['closed', `Closed in Old DB (${closeoutCounts.closed})`],
                    ['all', `All Promoted (${closeoutCounts.total})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCloseoutFilter(key)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      closeoutFilter === key
                        ? key === 'cancelled'
                          ? 'bg-red-700 text-white'
                          : 'bg-blue-700 text-white'
                        : key === 'cancelled' && closeoutCounts.cancelled > 0
                          ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="relative min-w-[240px] flex-1 max-w-sm">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={closeoutSearch}
                  onChange={(e) => setCloseoutSearch(e.target.value)}
                  placeholder="Filter by Old Row #, Account, Biller, RFP, CV…"
                  className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-7 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                />
                {closeoutSearch && (
                  <button
                    type="button"
                    onClick={() => setCloseoutSearch('')}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {filteredCloseoutRows.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-12 text-center text-xs text-slate-500">
                No promoted 2026 rows match this Old DB Closeout filter.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="w-9 px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          aria-label="Select all open closeout rows"
                          checked={
                            filteredCloseoutRows.some((r) => !r.isClosedInOldDb) &&
                            filteredCloseoutRows
                              .filter((r) => !r.isClosedInOldDb)
                              .every((r) => selectedCloseoutRows.has(r.migrated.rowIndex))
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedCloseoutRows(
                                new Set(
                                  filteredCloseoutRows
                                    .filter((r) => !r.isClosedInOldDb)
                                    .map((r) => r.migrated.rowIndex)
                                )
                              );
                            } else {
                              setSelectedCloseoutRows(new Set());
                            }
                          }}
                          className="h-3.5 w-3.5 rounded border-slate-300 accent-emerald-700"
                        />
                      </th>
                      <th className="px-3 py-2.5 text-left">Old DB Row ↑</th>
                      <th className="px-3 py-2.5 text-left">Account / Period</th>
                      <th className="px-3 py-2.5 text-left">Biller / Site / Dev</th>
                      <th className="px-3 py-2.5 text-left">Old DB Snapshot</th>
                      <th className="px-3 py-2.5 text-left">2027 Stage &amp; What Changed</th>
                      <th className="px-3 py-2.5 text-right">Old DB Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {filteredCloseoutRows.map((item) => {
                      const m = item.migrated;
                      const isSaving = updatingCloseoutRow === m.rowIndex || updatingCloseoutRow === -1;
                      return (
                        <tr
                          key={m.rowIndex}
                          className={item.isClosedInOldDb ? 'bg-slate-50/70 opacity-80' : 'hover:bg-slate-50/60'}
                        >
                          <td className="px-3 py-2.5 align-top text-center">
                            {!item.isClosedInOldDb && (
                              <input
                                type="checkbox"
                                aria-label={`Select Old DB Row ${m.legacyRow || m.rowIndex}`}
                                checked={selectedCloseoutRows.has(m.rowIndex)}
                                onChange={(e) => {
                                  setSelectedCloseoutRows((prev) => {
                                    const next = new Set(prev);
                                    if (e.target.checked) next.add(m.rowIndex);
                                    else next.delete(m.rowIndex);
                                    return next;
                                  });
                                }}
                                className="h-3.5 w-3.5 rounded border-slate-300 accent-emerald-700"
                              />
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top font-mono whitespace-nowrap">
                            <div className="font-semibold text-slate-900">
                              Old Row #{m.legacyRow || '—'}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Mig #{m.rowIndex}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top whitespace-nowrap">
                            <div className="font-mono font-semibold text-slate-900">{m.accountNo}</div>
                            <div className="text-[11px] text-slate-600">
                              {m.month} {m.year} · {m.type || 'Bills'}
                            </div>
                          </td>
                          <td className="max-w-[220px] px-3 py-2.5 align-top">
                            <div className="truncate font-medium text-slate-800">{m.biller || '—'}</div>
                            <div className="truncate text-[11px] text-slate-500">
                              {m.site || '—'} · <span className="font-semibold">{m.developer || '—'}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top whitespace-nowrap text-[11px] text-slate-600">
                            <div>Amt: <span className="font-mono">{formatPeso(parseAmountNum(m.amount))}</span></div>
                            <div>RFP: <span className="font-mono">{m.rfpNo || 'None'}</span></div>
                            <div>CV: <span className="font-mono">{m.cvNo || 'None'}</span> · {m.payType || '—'}</div>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                  item.liveStage === 'RFP Cancelled'
                                    ? 'bg-red-100 text-red-700'
                                    : item.isCompletedTransaction
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : item.hasNewChanges
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {item.liveStage}
                              </span>
                              {item.hasCancelledRfp && item.liveStage !== 'RFP Cancelled' && (
                                <span
                                  title="Mark the old RFP row as Cancelled in POWER WATER BILLS before recording the replacement RFP"
                                  className="inline-flex rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700"
                                >
                                  Old RFP Cancelled
                                </span>
                              )}
                              {item.isCompletedTransaction && (
                                <span
                                  title="CV / OR / Replenishment completed — clean indicator ready for Old DB Closeout"
                                  className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Completed (CV/OR)
                                </span>
                              )}
                            </div>
                            {item.changedFields.length > 0 ? (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {item.changedFields.map((chg, idx) => (
                                  <span
                                    key={idx}
                                    className={`inline-flex rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                                      /cancel/i.test(chg)
                                        ? 'border-red-200 bg-red-50 text-red-800 font-semibold'
                                        : 'border-blue-200 bg-blue-50 text-blue-900'
                                    }`}
                                  >
                                    {chg}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <div className="mt-1 text-[11px] text-slate-400">
                                Promoted only — no new RFP/CV/OR changes yet
                              </div>
                            )}
                            {item.hasCancelledRfp && item.cancelStamp && (
                              <div className="mt-1 text-[10.5px] text-red-700">
                                {item.cancelStamp}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                            {item.isClosedInOldDb ? (
                              <div className="inline-flex flex-col items-end gap-1">
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Closed in Old DB
                                </span>
                                {canMutate && (
                                  <button
                                    type="button"
                                    disabled={isSaving}
                                    onClick={() => void handleToggleCloseoutStatus(item)}
                                    className="text-[11px] font-medium text-slate-500 underline hover:text-slate-800 disabled:opacity-50"
                                  >
                                    {isSaving ? 'Saving…' : 'Reopen'}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="inline-flex flex-col items-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={!canMutate || isSaving}
                                  onClick={() => void handleToggleCloseoutStatus(item)}
                                  className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {isSaving ? 'Saving…' : 'Mark Closed in Old DB'}
                                </button>
                                {canMutate && (
                                  <button
                                    type="button"
                                    disabled={isSaving}
                                    onClick={() => handleRequestRollbackPromoted(item)}
                                    title="Fallback: remove this MIG-* row from live tables (formula-safe) and return it to 2026 Cutover"
                                    className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Rollback to Cutover
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          /* ===================== OPEN BUCKETS & PROMOTED LIST VIEW ===================== */
          <div>
            {/* Filter & Slow-Rollout Selection Bar */}
            <div className="space-y-3 border-b border-slate-200 bg-slate-50/60 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative min-w-[240px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search account no, biller, developer, RFP no, CV no, notes…"
                    className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-7 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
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

                <select
                  value={developerFilter}
                  onChange={(e) => setDeveloperFilter(e.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                >
                  <option value="all">All Developers</option>
                  {filterOptions.developers.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>

                <select
                  value={billerFilter}
                  onChange={(e) => setBillerFilter(e.target.value)}
                  className="max-w-[220px] rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                >
                  <option value="all">All Billers</option>
                  {filterOptions.billers.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>

                <select
                  value={monthFilter}
                  onChange={(e) => setMonthFilter(e.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                >
                  <option value="all">All Months</option>
                  {filterOptions.months.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>

                {activeTab === 'rfp_no_cv_or' && (
                  <>
                    <select
                      value={rfpMissingFilter}
                      onChange={(e) =>
                        setRfpMissingFilter(e.target.value as RfpMissingSubFilter)
                      }
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                    >
                      <option value="all">Missing CV or OR (All)</option>
                      <option value="both">Missing Both CV &amp; OR</option>
                      <option value="missing_or_only">Has CV · Missing OR Only</option>
                      <option value="missing_cv_only">Has OR · Missing CV Only</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => setGroupRfpMode((prev) => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        groupRfpMode
                          ? 'border-blue-700 bg-blue-50 text-blue-800'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Layers className="h-3.5 w-3.5" />
                      {groupRfpMode ? 'Grouped by RFP' : 'Flat Line Items'}
                    </button>
                  </>
                )}
              </div>

              {/* Date Range & Exclude-Staged Filter Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/70 pt-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-slate-600 whitespace-nowrap">Date Filter:</span>
                  <select
                    aria-label="Date filter field"
                    value={dateFilterField}
                    onChange={(e) =>
                      setDateFilterField(e.target.value as 'dueDate' | 'rfpDate' | 'dateSubmitted')
                    }
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                  >
                    <option value="dueDate">Due Date</option>
                    <option value="rfpDate">RFP Date</option>
                    <option value="dateSubmitted">Date Submitted</option>
                  </select>
                  <div className="w-36">
                    <NumericDateInput
                      value={dateFrom}
                      onChange={setDateFrom}
                      placeholder="MM-DD-YYYY"
                      aria-label="Filter date from"
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <span className="text-slate-400">to</span>
                  <div className="w-36">
                    <NumericDateInput
                      value={dateTo}
                      onChange={setDateTo}
                      placeholder="MM-DD-YYYY"
                      aria-label="Filter date to"
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  {(dateFrom || dateTo) && (
                    <button
                      type="button"
                      onClick={() => {
                        setDateFrom('');
                        setDateTo('');
                      }}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                    >
                      Clear Dates
                    </button>
                  )}
                </div>

                <label className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 cursor-pointer select-none hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={excludeStagedInSandbox}
                    onChange={(e) => setExcludeStagedInSandbox(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span>
                    Exclude Sent to Sandbox
                    {stagedInCurrentBucketCount > 0 && (
                      <span className="ml-1 font-mono text-[11px] text-blue-700">
                        ({stagedInCurrentBucketCount})
                      </span>
                    )}
                  </span>
                </label>
              </div>

              {/* Batch Action Strip (for slow controlled integration) */}
              <div className="flex flex-col justify-between gap-3 border-t border-slate-200/80 pt-3 lg:flex-row lg:items-center">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium text-slate-700 tabular-nums">
                      Selected: {selectedEligibleItems.length.toLocaleString()} row(s) ·{' '}
                      <span className="font-mono">{formatPeso(selectedTotalAmount)}</span>
                    </span>
                    <span className="text-slate-300" aria-hidden="true">
                      |
                    </span>
                    <button
                      type="button"
                      onClick={() => selectFirstN(10)}
                      className="text-blue-700 hover:underline whitespace-nowrap"
                    >
                      Select First 10
                    </button>
                    <button
                      type="button"
                      onClick={() => selectFirstN(25)}
                      className="text-blue-700 hover:underline whitespace-nowrap"
                    >
                      Select First 25
                    </button>
                    <button
                      type="button"
                      onClick={selectCurrentPage}
                      className="text-blue-700 hover:underline whitespace-nowrap"
                    >
                      Select Page
                    </button>
                    {selectedRows.size > 0 && (
                      <button
                        type="button"
                        onClick={clearSelection}
                        className="text-slate-600 hover:underline whitespace-nowrap"
                      >
                        Clear Selection
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={!canMutate || working || selectedEligibleItems.length === 0}
                      onClick={handleStageSelectedToSandbox}
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                    >
                      {working ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FlaskConical className="h-3.5 w-3.5" />
                      )}
                      Stage to Separate Sandbox ({selectedEligibleItems.length})
                    </button>

                    <button
                      type="button"
                      disabled={!canMutate || working || selectedEligibleItems.length === 0}
                      onClick={() =>
                        executePermanentPromotion(
                          selectedEligibleItems,
                          `Direct Selection (${activeTab})`
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-700 bg-white px-3.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" />
                      Promote Directly to Live ({selectedEligibleItems.length})
                    </button>
                  </div>
                </div>
            </div>

            {/* Table Content */}
            {totalListLength === 0 ? (
              <div className="px-6 py-16 text-center">
                <p className="text-sm font-medium text-slate-800">
                  No matching migrated records in this view
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Try clearing search or filter dropdowns, or switch to another cutover bucket.
                </p>
              </div>
            ) : activeTab === 'rfp_no_cv_or' && groupRfpMode ? (
              /* GROUPED RFP TABLE (Bucket C) */
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="w-10 border-b border-slate-200 px-3 py-2.5 text-center">Sel</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">RFP No</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Developer</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Biller(s)</th>
                      <th className="border-b border-slate-200 px-3 py-2.5 text-right">Accts</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">RFP Date</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Pay Type</th>
                      <th className="border-b border-slate-200 px-3 py-2.5 text-right">
                        Total Amount
                      </th>
                      <th className="border-b border-slate-200 px-3 py-2.5">CV No</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">OR / Missing</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Sandbox</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedRfpGroups.map((grp) => {
                      const allSel = grp.items.every((i) => selectedRows.has(i.record.rowIndex));
                      const someSel =
                        !allSel && grp.items.some((i) => selectedRows.has(i.record.rowIndex));
                      const stagedCount = grp.items.filter((i) =>
                        stagedMigRowSet.has(i.record.rowIndex)
                      ).length;
                      const missingLabel =
                        grp.missingCv && grp.missingOr
                          ? 'Missing CV & OR'
                          : grp.missingCv
                          ? 'Missing CV'
                          : 'Missing OR';

                      return (
                        <tr
                          key={grp.groupKey}
                          className={`hover:bg-slate-50 ${allSel ? 'bg-blue-50/40' : ''}`}
                        >
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={allSel}
                              ref={(el) => {
                                if (el) el.indeterminate = someSel;
                              }}
                              onChange={() => toggleGroupSelection(grp.items)}
                              aria-label={`Select RFP ${grp.rfpNo}`}
                              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                            />
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {grp.rfpNo}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                            {grp.developer}
                          </td>
                          <td className="max-w-[220px] truncate px-3 py-2.5 text-slate-800">
                            {grp.billerSummary}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                            {grp.items.length}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                            {grp.rfpDate || '—'}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                            {grp.payType || '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums whitespace-nowrap">
                            {formatPeso(grp.totalAmount)}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                            {grp.cvNo || <span className="text-amber-700">Missing</span>}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="font-medium text-amber-800">{missingLabel}</span>
                            {grp.orSummary && (
                              <span className="ml-1.5 text-slate-500">· {grp.orSummary}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {stagedCount > 0 ? (
                              <span className="font-medium text-blue-700 tabular-nums">
                                Staged ({stagedCount}/{grp.items.length})
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              /* LINE-ITEM TABLE (Buckets A, B, Flat C, Promoted) */
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="w-10 border-b border-slate-200 px-3 py-2.5 text-center">
                        Sel
                      </th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Row</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Account No</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Biller / Site</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Dev</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Period / Type</th>
                      <th className="border-b border-slate-200 px-3 py-2.5 text-right">Amount</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Pay Type</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">RFP / CV / OR</th>
                      <th className="border-b border-slate-200 px-3 py-2.5">Target &amp; Sandbox</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedItems.map((it) => {
                      const r = it.record;
                      const isChecked = selectedRows.has(r.rowIndex);
                      const isStaged = stagedMigRowSet.has(r.rowIndex);
                      const amt = parseAmountNum(r.rfpAmount || r.amount);

                      return (
                        <tr
                          key={r.rowIndex}
                          className={`hover:bg-slate-50 ${isChecked ? 'bg-blue-50/40' : ''}`}
                        >
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleRowSelection(r.rowIndex)}
                              aria-label={`Select migrated row ${r.rowIndex}`}
                              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                            />
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                            #{r.rowIndex}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-medium text-slate-900 whitespace-nowrap">
                            {r.accountNo}
                            <div className="text-[11px] font-normal text-slate-500">
                              {it.suggestedSoaId}
                            </div>
                          </td>
                          <td className="max-w-[220px] px-3 py-2.5">
                            <div className="truncate font-medium text-slate-800">
                              {r.biller || '—'}
                            </div>
                            <div className="truncate text-[11px] text-slate-500">
                              {r.site || '—'}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                            {r.developer || '—'}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="text-slate-800">
                              {r.month || '—'} {r.year || ''}
                            </div>
                            <div className="text-[11px] text-slate-500">{r.type || 'Bills'}</div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums whitespace-nowrap">
                            {formatPeso(amt)}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={
                                it.isPrf ? 'font-medium text-blue-700' : 'text-slate-700'
                              }
                            >
                              {r.payType || (it.isPrf ? 'PRF' : '—')}
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-mono text-slate-800">
                              RFP: {it.hasRfp ? r.rfpNo : 'None'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              CV: {it.hasCv ? r.cvNo : 'Missing'} · OR:{' '}
                              {it.hasOr ? r.orSummary || 'Yes' : 'Missing'}
                            </div>
                          </td>
                          <td className="max-w-[260px] px-3 py-2.5">
                            <div className="text-[11px]">
                              <span className="font-medium text-slate-700">
                                → {it.targetLabel}
                              </span>
                              {isStaged && (
                                <span className="ml-1.5 font-semibold text-blue-700">
                                  · In Sandbox
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination Footer */}
            {totalListLength > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-600">
                <span className="tabular-nums">
                  Showing {((safePage - 1) * PAGE_SIZE + 1).toLocaleString()}–
                  {Math.min(safePage * PAGE_SIZE, totalListLength).toLocaleString()} of{' '}
                  {totalListLength.toLocaleString()}{' '}
                  {activeTab === 'rfp_no_cv_or' && groupRfpMode ? 'RFPs' : 'records'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>
                  <span className="font-mono tabular-nums">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
