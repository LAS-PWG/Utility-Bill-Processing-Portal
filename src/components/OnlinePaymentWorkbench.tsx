import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  OnlinePaymentOverride,
  OnlinePaymentRecord,
  PrfInboundBridgeSnapshot,
  SOA_MONTH_OPTIONS,
  SoaRecord,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  PrfOutboundSyncStatus,
  appendOnlinePaymentRecords,
  autoSyncPrfOutboundFeedSilent,
  buildDuplicateKey,
  computeBeforeAfterDueInfo,
  fetchBillingWorkspaceSnapshot,
  isMigratedSoaId,
  fetchPrfInboundBridge,
  formatPesoDisplay,
  getCachedBillingSnapshot,
  getLastPrfOutboundSyncStatus,
  getPrfOutboundExcludeMigratedPref,
  isMovedToChequeStatus,
  isOnlinePayMethod,
  matchesAccountAwareQuery,
  moveOnlinePaymentToCheque,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parseMoneyString,
  parseSheetDateToIso,
  patchSnapshotAfterAppendOnlinePayments,
  patchSnapshotAfterUpdateOnlinePayment,
  setPrfOutboundExcludeMigratedPref,
  setSoaContestedStatus,
  setSoaDeferredStatus,
  subscribePrfOutboundExcludeMigratedPref,
  subscribePrfOutboundSyncStatus,
  syncPrfOutboundFeed,
  updateOnlinePaymentRecord,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { normalizeSmartSearchPaste, SMART_SEARCH_TOOLTIP } from '../utils/smartSearch';
import {
  exportRowsToCsv,
  formatDisplayDate,
  getDueDateUrgency,
  isUrgentDueDate,
} from '../utils/billingUi';
import { computeConsolidatedSoaTotal } from '../utils/onlineMultiMonth';
import { NumericDateInput } from './NumericDateInput';
import { ContestedSoaDialog, ContestedSoasTabPanel } from './ContestedSoaPanel';
import { DeferredSoaDialog, DeferredSoaPanel } from './DeferredSoaPanel';
import {
  EligibleNonBillSoaItem,
  LossSoaDisplayItem,
  OnlineLossesPanel,
} from './OnlineLossesPanel';
import {
  AccountLedgerPopupModal,
  AccountLedgerPopupTarget,
} from './AccountLedgerPopupModal';
import { ScannedBillViewer } from './ScannedBillViewer';
import { ToastBanner } from './ToastBanner';
import { OnlinePaymentRfpBackfillModal } from './OnlinePaymentRfpBackfillModal';

interface OnlinePaymentWorkbenchProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  canQueue?: boolean;
  canSyncPrf?: boolean;
  canContest?: boolean;
  canDeferOverride?: boolean;
  canViewLosses?: boolean;
  canManageLosses?: boolean;
  initialSearch?: string;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  experimentalMode?: boolean;
}

const FILTER_ONLINE = '__ONLINE__';
const FILTER_ALL = '__ALL__';
const FILTER_UNASSIGNED = '__UNASSIGNED__';
const SORT_DATE_ADDED = '__DATE_ADDED__';

function compareTextAsc(a: string, b: string): number {
  const normA = (a || '').trim();
  const normB = (b || '').trim();
  if (!normA && !normB) return 0;
  if (!normA) return 1;
  if (!normB) return -1;
  return normA.localeCompare(normB, undefined, { numeric: true, sensitivity: 'base' });
}

function payTypeSortRank(payType: string): number {
  const trimmed = (payType || '').trim();
  if (!trimmed) return 3;
  if (isOnlinePayMethod(trimmed)) return 0;
  return 1;
}

function isMoneyColumnHeader(header: string): boolean {
  if (/date/i.test(header)) return false;
  return /(amount|total|due|arrear|payable|before due)/i.test(header);
}

function isLinkColumnHeader(header: string): boolean {
  return /(link|url|drive|scan)/i.test(header);
}

function isMonoColumnHeader(header: string): boolean {
  return /(id|account|year|date|due|amount|total|arrear|payable|consumption)/i.test(header);
}

function isDateColumnHeader(header: string): boolean {
  return /(date|due)/i.test(header);
}

function isDateAddedColumnHeader(header: string): boolean {
  return /^(date[\s_]*added|added[\s_]*date|created[\s_]*at|date[\s_]*created)$/i.test(
    header.trim()
  );
}

function isAccountColumnHeader(header: string): boolean {
  return /^account[\s_]*(no|number)$/i.test(header.trim());
}

function isSoaIdColumnHeader(header: string): boolean {
  return /^soa[\s_]*id$/i.test(header.trim());
}

interface OnlineEditFormValues {
  totalDue: string;
  dueDate: string;
  amountBeforeDue: string;
  payType: string;
  status: string;
}

const ONLINE_PAYMENT_STATUS_OPTIONS = [
  'Pending',
  'Processing',
  'Paid',
  'RFP Created',
  'Paid & Liquidated',
  'Moved to Cheque',
  'Hold',
  'Cancelled',
];
const ONLINE_PAYMENT_PAY_TYPE_OPTIONS = [
  'Online',
  'Online - GCash to Site',
  'Cheque',
  'Cheque-URGENT',
];

function moneyDiffers(a: string | undefined, b: string | undefined): boolean {
  const numA = parseMoneyNumber(a);
  const numB = parseMoneyNumber(b);
  if (numA === null && numB === null) {
    return (a || '').trim() !== (b || '').trim();
  }
  if (numA === null || numB === null) return true;
  return Math.abs(numA - numB) > 0.005;
}

function dateDiffers(a: string | undefined, b: string | undefined): boolean {
  const normA = parseSheetDateToIso(a) || (a || '').trim();
  const normB = parseSheetDateToIso(b) || (b || '').trim();
  return normA !== normB;
}

export function OnlinePaymentWorkbench({
  currentUser,
  dbConfig,
  canQueue = true,
  canSyncPrf = true,
  canContest = false,
  canDeferOverride = false,
  canViewLosses = false,
  canManageLosses = false,
  initialSearch,
  onRequestConfirm,
  experimentalMode = false,
}: OnlinePaymentWorkbenchProps) {
  const [expPage, setExpPage] = useState(1);
  const [expPageSize, setExpPageSize] = useState(25);
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [isLoading, setIsLoading] = useState(() =>
    !getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Left pane filters & multi-selection (auto-filtered to Online by default)
  const [leftSearch, setLeftSearch] = useState(initialSearch || '');
  const [payTypeFilter, setPayTypeFilter] = useState<string>(FILTER_ONLINE);
  const [leftSortMode, setLeftSortMode] = useState<
    'default' | 'date_added_desc' | 'date_added_asc' | 'due_date_asc'
  >('default');
  const [originFilter, setOriginFilter] = useState<'all' | 'fresh' | 'migrated'>('all');
  const [showAlreadyAdded, setShowAlreadyAdded] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(() => new Set());

  // Inspect detail popup modal before posting (supports pre-posting overrides, latest attachment & multi-month coverage)
  const [inspectedSoa, setInspectedSoa] = useState<SoaRecord | null>(null);
  const [inspectOverrides, setInspectOverrides] = useState<OnlineEditFormValues>({
    totalDue: '',
    dueDate: '',
    amountBeforeDue: '',
    payType: 'Online',
    status: 'Pending',
  });
  const [inspectTargetMonth, setInspectTargetMonth] = useState('');
  const [inspectTargetYear, setInspectTargetYear] = useState('');
  const [inspectCoveredPeriods, setInspectCoveredPeriods] = useState('');
  const [inspectSelectedAttachmentIdx, setInspectSelectedAttachmentIdx] = useState(0);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [copiedHeaders, setCopiedHeaders] = useState(false);

  // Bidirectional PRF Compatibility Adapter state (Outbound Feed + Read-Only Inbound Bridge)
  const [prfInbound, setPrfInbound] = useState<PrfInboundBridgeSnapshot | null>(null);
  const [isLoadingPrfInbound, setIsLoadingPrfInbound] = useState(false);
  const [isSyncingPrfOutbound, setIsSyncingPrfOutbound] = useState(false);
  const [excludeMigratedOutbound, setExcludeMigratedOutbound] = useState<boolean>(() =>
    getPrfOutboundExcludeMigratedPref()
  );
  const [outboundSyncStatus, setOutboundSyncStatus] = useState<PrfOutboundSyncStatus>(() =>
    getLastPrfOutboundSyncStatus()
  );

  useEffect(() => {
    const unsubPref = subscribePrfOutboundExcludeMigratedPref(setExcludeMigratedOutbound);
    const unsubStatus = subscribePrfOutboundSyncStatus(setOutboundSyncStatus);
    return () => {
      unsubPref();
      unsubStatus();
    };
  }, []);

  // Post-posting edit modal for existing Online_Payment rows
  const [editingOnlineRow, setEditingOnlineRow] = useState<OnlinePaymentRecord | null>(null);
  const [editOnlineForm, setEditOnlineForm] = useState<OnlineEditFormValues>({
    totalDue: '',
    dueDate: '',
    amountBeforeDue: '',
    payType: 'Online',
    status: 'Pending',
  });
  const [editOnlineError, setEditOnlineError] = useState<string | null>(null);
  const [showStackedBackfill, setShowStackedBackfill] = useState(false);

  // Right pane search, quick filter, temporary sorter & collapsible left pane
  const [rightSearch, setRightSearch] = useState('');
  const [rightQuickFilter, setRightQuickFilter] = useState<'all' | 'urgent' | 'overridden'>('all');
  const [showInactiveOnlineRows, setShowInactiveOnlineRows] = useState(false);
  const [isLeftPaneCollapsed, setIsLeftPaneCollapsed] = useState(false);
  const [tempSortKey, setTempSortKey] = useState<string>('');
  const [tempSortDir, setTempSortDir] = useState<'asc' | 'desc'>('asc');

  const openInspectModal = (record: SoaRecord) => {
    const ba = computeBeforeAfterDueInfo({
      amountBeforeDue: record.amountBeforeDue,
      totalDue: record.totalDue,
      dueDate: record.dueDate,
    });
    const autoTotalDue =
      ba.hasPositiveDiff && !ba.isPastDue && ba.recommendedAmountStr
        ? ba.recommendedAmountStr
        : record.totalDue;
    setInspectedSoa(record);
    setInspectOverrides({
      totalDue: autoTotalDue,
      dueDate: parseSheetDateToIso(record.dueDate) || record.dueDate,
      amountBeforeDue: record.amountBeforeDue,
      payType: isOnlinePayMethod(record.recommendedPayType)
        ? record.recommendedPayType.trim()
        : 'Online',
      status: 'Pending',
    });
    setInspectTargetMonth(record.month || '');
    setInspectTargetYear(record.year || '');
    setInspectCoveredPeriods([record.month, record.year].filter(Boolean).join(' '));
    setInspectSelectedAttachmentIdx(0); // Index 0 = Latest actual attachment across all filed requests
    setInspectError(null);
  };

  // Collect all filed attachments & un-RFP'd SOAs for the inspected account (AccntID-aware, newest first)
  const inspectedAccountContext = useMemo(() => {
    if (!inspectedSoa || !snapshot) {
      return { attachments: [] as Array<{ id: string; label: string; link: string; dateSubmitted: string; isLatest: boolean }>, siblingUnpaidSoas: [] as SoaRecord[] };
    }
    const normAcc = normalizeAccountKey(inspectedSoa.accountNo);
    const linkedNorms =
      (normAcc && snapshot.accountEquivalenceMap?.get(normAcc)) ||
      (normAcc ? new Set<string>([normAcc]) : new Set<string>());

    const siblingUnpaidSoas = snapshot.soaWithoutRfp.filter(
      (s) => !s.isCancelled && linkedNorms.has(normalizeAccountKey(s.accountNo))
    );

    const monthIdx = (m: string) => {
      const idx = SOA_MONTH_OPTIONS.findIndex((opt) => opt.toLowerCase() === (m || '').trim().toLowerCase());
      return idx >= 0 ? idx + 1 : 0;
    };

    const rawAttachments: Array<{
      id: string;
      label: string;
      link: string;
      dateSubmitted: string;
      dueDate: string;
      periodSort: number;
    }> = [];
    const seenLinks = new Set<string>();

    for (const s of snapshot.soaAll) {
      if (s.isCancelled || !s.link?.trim()) continue;
      if (!linkedNorms.has(normalizeAccountKey(s.accountNo))) continue;
      const cleanLink = s.link.trim();
      if (seenLinks.has(cleanLink)) continue;
      seenLinks.add(cleanLink);
      rawAttachments.push({
        id: `soa-${s.rowIndex}`,
        label: [s.month, s.year].filter(Boolean).join(' ') || s.soaId,
        link: cleanLink,
        dateSubmitted: parseSheetDateToIso(s.dateSubmitted || '') || '',
        dueDate: parseSheetDateToIso(s.dueDate || '') || '',
        periodSort: (Number(s.year) || 0) * 100 + monthIdx(s.month),
      });
    }
    for (const fp of snapshot.forProcessAll) {
      if (!fp.driveLink?.trim()) continue;
      if (!linkedNorms.has(normalizeAccountKey(fp.accountNo))) continue;
      const cleanLink = fp.driveLink.trim();
      if (seenLinks.has(cleanLink)) continue;
      seenLinks.add(cleanLink);
      rawAttachments.push({
        id: `fp-${fp.rowIndex}`,
        label: `${[fp.inferredMonth, fp.inferredYear].filter(Boolean).join(' ') || fp.requestId} (Filed)`,
        link: cleanLink,
        dateSubmitted: parseSheetDateToIso(fp.dateSubmitted || '') || '',
        dueDate: parseSheetDateToIso(fp.prefillDueDate || '') || '',
        periodSort: (Number(fp.inferredYear) || 0) * 100 + monthIdx(fp.inferredMonth),
      });
    }

    rawAttachments.sort((a, b) => {
      const subCmp = b.dateSubmitted.localeCompare(a.dateSubmitted);
      if (subCmp !== 0) return subCmp;
      const dueCmp = b.dueDate.localeCompare(a.dueDate);
      if (dueCmp !== 0) return dueCmp;
      return b.periodSort - a.periodSort;
    });

    const attachments = rawAttachments.map((item, idx) => ({
      id: item.id,
      label: item.label,
      link: item.link,
      dateSubmitted: item.dateSubmitted,
      isLatest: idx === 0,
    }));

    return { attachments, siblingUnpaidSoas };
  }, [inspectedSoa, snapshot]);

  const handleConsolidateMultiMonth = () => {
    const siblings = inspectedAccountContext.siblingUnpaidSoas;
    if (siblings.length < 2) return;
    const result = computeConsolidatedSoaTotal(siblings);
    const sortedByPeriod = result.sorted;
    const latest = sortedByPeriod[result.latestIndex];
    const latestDue = siblings
      .map((s) => parseSheetDateToIso(s.dueDate || '') || '')
      .filter(Boolean)
      .sort()
      .pop() || '';

    setInspectTargetMonth(latest.month || '');
    setInspectTargetYear(latest.year || '');
    setInspectCoveredPeriods(
      sortedByPeriod.map((s) => [s.month, s.year].filter(Boolean).join(' ')).join(', ')
    );
    setInspectOverrides((prev) => ({
      ...prev,
      totalDue: result.consolidatedTotal.toFixed(2),
      dueDate: latestDue || prev.dueDate,
    }));
  };

  const handleSyncOutboundFeed = async (overrideExcludeMigrated?: boolean) => {
    const effectiveExclude =
      overrideExcludeMigrated !== undefined ? overrideExcludeMigrated : excludeMigratedOutbound;
    if (overrideExcludeMigrated !== undefined) {
      setExcludeMigratedOutbound(overrideExcludeMigrated);
      setPrfOutboundExcludeMigratedPref(overrideExcludeMigrated);
    }
    setIsSyncingPrfOutbound(true);
    setLoadError(null);
    try {
      const fresh = await fetchBillingWorkspaceSnapshot(
        dbConfig,
        DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        { forceRefresh: true }
      );
      setSnapshot(fresh);
      const res = await syncPrfOutboundFeed(
        dbConfig,
        fresh,
        {
          username: currentUser.username,
          role: currentUser.accessLevel,
        },
        { excludeMigratedToLive: effectiveExclude, trigger: 'manual' }
      );
      if (res.rowCount === 0 && res.excludedMigratedCount > 0) {
        setStatusNotice(
          `Synced 0 rows to ${res.sheetName} because all ${res.excludedMigratedCount} active row(s) are promoted 2026 bills excluded by "Fresh 2027 Only". Uncheck "Fresh 2027 Only" if you want them written.`
        );
      } else {
        const excludedNote =
          res.excludedMigratedCount > 0
            ? ` (${res.excludedMigratedCount} promoted 2026 row(s) excluded to prevent PRF Schedule overlap)`
            : '';
        setStatusNotice(
          `Synced ${res.rowCount} row(s) to ${res.sheetName}${excludedNote} — PRF Schedule can now self-update via IMPORTRANGE.`
        );
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to sync PRF_Outbound_Feed.');
    } finally {
      setIsSyncingPrfOutbound(false);
    }
  };

  const handleFetchPrfInbound = async () => {
    setIsLoadingPrfInbound(true);
    try {
      const res = await fetchPrfInboundBridge(dbConfig);
      setPrfInbound(res);
      setStatusNotice(
        `Read-only PRF Schedule sync complete: ${res.counts.paidOnlineCount} paid online rows & ${res.counts.replenishedCount} replenished RFPs.`
      );
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to read PRF Schedule (requires Code.gs v2.9.0+).');
    } finally {
      setIsLoadingPrfInbound(false);
    }
  };

  const openEditOnlineModal = (row: OnlinePaymentRecord) => {
    setEditingOnlineRow(row);
    setEditOnlineForm({
      totalDue: row.totalDue,
      dueDate: parseSheetDateToIso(row.dueDate) || row.dueDate,
      amountBeforeDue: row.amountBeforeDue,
      payType: row.payType || 'Online',
      status: row.status || 'Pending',
    });
    setEditOnlineError(null);
  };

  const handleCopyDefaultHeaders = () => {
    const tsv = DEFAULT_ONLINE_PAYMENT_HEADERS.join('\t');
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv).then(() => {
        setCopiedHeaders(true);
        window.setTimeout(() => setCopiedHeaders(false), 2500);
      });
    }
  };

  const loadWorkspace = useCallback(
    async (forceRefresh = false): Promise<BillingWorkspaceSnapshot | null> => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const next = await fetchBillingWorkspaceSnapshot(
          dbConfig,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          { forceRefresh }
        );
        setSnapshot(next);
        setSelectedRowKeys(new Set());
        setInspectedSoa((prev) =>
          prev ? next.soaAll.find((r) => r.rowIndex === prev.rowIndex) || null : null
        );
        setEditingOnlineRow((prev) =>
          prev ? next.onlinePaymentRows.find((r) => r.rowIndex === prev.rowIndex) || null : null
        );
        return next;
      } catch (err) {
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load Online_Payment and SOA tabs from Utility Bill V2027.'
        );
        return null;
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadWorkspace(false);
  }, [loadWorkspace]);

  // Escape closes the Inspect or Edit modal (unless ConfirmModal is open above)
  useEffect(() => {
    if (!inspectedSoa && !editingOnlineRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-confirm-modal="true"]')) return;
        setInspectedSoa(null);
        setInspectError(null);
        setEditingOnlineRow(null);
        setEditOnlineError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedSoa, editingOnlineRow]);

  // Lookup original SOA records so Online_Payment rows can show original SOA values & detect overrides
  const { soaByIdMap, soaByComboMap } = useMemo(() => {
    const byId = new Map<string, SoaRecord>();
    const byCombo = new Map<string, SoaRecord>();
    for (const r of snapshot?.soaAll || []) {
      if (r.soaId && !byId.has(r.soaId.trim().toLowerCase())) {
        byId.set(r.soaId.trim().toLowerCase(), r);
      }
      const combo = buildDuplicateKey(r.accountNo, r.year, r.month, r.type || 'Bills');
      if (combo && !byCombo.has(combo)) {
        byCombo.set(combo, r);
      }
    }
    return { soaByIdMap: byId, soaByComboMap: byCombo };
  }, [snapshot]);

  const findOriginalSoaForOnlineRow = useCallback(
    (row: OnlinePaymentRecord): SoaRecord | null => {
      if (row.soaId) {
        const byId = soaByIdMap.get(row.soaId.trim().toLowerCase());
        if (byId) return byId;
      }
      const combo = buildDuplicateKey(row.accountNo, row.year, row.month, row.type || 'Bills');
      if (combo) {
        const byCombo = soaByComboMap.get(combo);
        if (byCombo) return byCombo;
      }
      return null;
    },
    [soaByIdMap, soaByComboMap]
  );

  const matchedOriginalSoaForEdit = useMemo(
    () => (editingOnlineRow ? findOriginalSoaForOnlineRow(editingOnlineRow) : null),
    [editingOnlineRow, findOriginalSoaForOnlineRow]
  );

  const [activeViewTab, setActiveViewTab] = useState<'queue' | 'deferred' | 'contested' | 'losses'>('queue');
  const [lossesInitialSearch, setLossesInitialSearch] = useState('');

  const lossDisplayItems = useMemo<LossSoaDisplayItem[]>(() => {
    if (!snapshot) return [];
    const opBySoaId = new Map(
      (snapshot.onlinePaymentRows || [])
        .filter((op) => op.soaId)
        .map((op) => [op.soaId.trim().toLowerCase(), op])
    );
    return (snapshot.soaAll || [])
      .filter((s) => !s.isCancelled && Boolean(s.isLoss))
      .map((s) => {
        const op = s.soaId ? opBySoaId.get(s.soaId.trim().toLowerCase()) : undefined;
        const amt = parseMoneyNumber(s.totalDue) ?? parseMoneyNumber(s.currentDue) ?? 0;
        return {
          soaId: s.soaId,
          rowIndex: s.rowIndex,
          type: s.type || 'Non-Bill',
          accountNo: s.accountNo,
          payee: s.payee,
          developer: s.developer,
          year: s.year,
          month: s.month,
          amount: amt,
          lossDate: s.lossDate || s.dueDate || '',
          lossReason: s.lossReason || '',
          lossSourceFund: s.lossSourceFund || op?.sourceFund || '',
          lossBy: s.lossBy || '',
          isManual: /^soa-loss-/i.test(s.soaId || ''),
          onlinePaymentRowIndex: op?.rowIndex,
          restoreOnlineStatus:
            op && ((op.paymentDate || '').trim() || (op.actualAmountPaid || '').trim())
              ? 'Paid Online'
              : 'Queued',
        };
      })
      .sort((a, b) => (b.lossDate || '').localeCompare(a.lossDate || ''));
  }, [snapshot]);

  const eligibleLossNonBillSoas = useMemo<EligibleNonBillSoaItem[]>(() => {
    if (!snapshot) return [];
    const opBySoaId = new Map(
      (snapshot.onlinePaymentRows || [])
        .filter((op) => op.soaId)
        .map((op) => [op.soaId.trim().toLowerCase(), op])
    );
    return (snapshot.soaWithoutRfp || [])
      .filter(
        (s) =>
          !s.isCancelled &&
          !s.isLoss &&
          (s.type || '').trim().toLowerCase() !== 'bills'
      )
      .map((s) => {
        const op = s.soaId ? opBySoaId.get(s.soaId.trim().toLowerCase()) : undefined;
        return {
          soaId: s.soaId,
          rowIndex: s.rowIndex,
          type: s.type || 'Non-Bill',
          accountNo: s.accountNo,
          payee: s.payee,
          developer: s.developer,
          year: s.year,
          month: s.month,
          amount: parseMoneyNumber(s.totalDue) ?? parseMoneyNumber(s.currentDue) ?? 0,
          dueDate: s.dueDate || '',
          onlinePaymentRowIndex: op?.rowIndex,
          sourceFund: op?.sourceFund || '',
        };
      });
  }, [snapshot]);
  const [contestTargetSoa, setContestTargetSoa] = useState<SoaRecord | null>(null);
  const [contestBusyKey, setContestBusyKey] = useState<string | null>(null);
  const [deferTargetSoa, setDeferTargetSoa] = useState<SoaRecord | null>(null);
  const [deferBusyKey, setDeferBusyKey] = useState<string | null>(null);
  const [ledgerTarget, setLedgerTarget] = useState<AccountLedgerPopupTarget | null>(null);

  const contestedSoas = useMemo(() => {
    return (snapshot?.soaWithoutRfp || []).filter((r) => !r.isCancelled && Boolean(r.isContested));
  }, [snapshot]);

  const deferredSoas = useMemo(() => {
    return (snapshot?.soaWithoutRfp || []).filter(
      (r) => !r.isCancelled && !r.isContested && Boolean(r.isDeferred)
    );
  }, [snapshot]);

  const handleConfirmDeferSoa = async (
    soa: SoaRecord,
    deferUntilDate: string,
    reason: string
  ) => {
    setDeferBusyKey(soa.soaId || `row-${soa.rowIndex}`);
    try {
      await setSoaDeferredStatus(
        dbConfig,
        snapshot,
        soa,
        true,
        { deferUntilDate, reason },
        {
          username: currentUser.username,
          role: currentUser.accessLevel,
          moduleSource: 'Online Pay · Deferred (Next Cycle)',
        }
      );
      setDeferTargetSoa(null);
      setStatusNotice(
        `Deferred ${soa.accountNo} (${soa.month} ${soa.year}) until ${formatDisplayDate(deferUntilDate) || deferUntilDate} (or next bill filed).`
      );
      await loadWorkspace(true);
      const freshAfterDefer = getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID);
      if (freshAfterDefer) {
        void autoSyncPrfOutboundFeedSilent(dbConfig, freshAfterDefer, {
          username: currentUser.username,
          role: currentUser.accessLevel,
        });
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to defer Online SOA.');
    } finally {
      setDeferBusyKey(null);
    }
  };

  const handleReleaseDeferSoa = (soa: SoaRecord) => {
    const isMatured = Boolean(soa.isDeferredMatured);
    if (!isMatured && !canDeferOverride) {
      setLoadError('Early release before maturity requires Admin Override (online_defer_override).');
      return;
    }
    onRequestConfirm({
      title: isMatured
        ? `Clear Matured Hold on ${soa.accountNo}`
        : `Admin Override: Release Deferred SOA Early`,
      description: isMatured
        ? `Clears the matured Deferred (Next Cycle) flag on ${soa.accountNo} (${soa.month} ${soa.year}) in SOA & Online_Payment.`
        : `Moves ${soa.accountNo} (${soa.month} ${soa.year}) back into Online Pay before its maturity date (${soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'Next Cycle'}). Logged to Audit_Change_Log.`,
      details: [
        `Account: ${soa.accountNo} · ${soa.month} ${soa.year} · ${formatPesoDisplay(soa.totalDue)}`,
        `Payee: ${soa.payee || '—'} · Developer: ${soa.developer || '—'}`,
        ...(soa.deferReason ? [`Original Hold Reason: ${soa.deferReason}`] : []),
      ],
      confirmLabel: isMatured ? 'Clear Hold Flag' : 'Override & Release Now',
      tone: 'primary',
      onConfirm: async () => {
        setDeferBusyKey(soa.soaId || `row-${soa.rowIndex}`);
        try {
          await setSoaDeferredStatus(
            dbConfig,
            snapshot,
            soa,
            false,
            {
              releaseNote: isMatured
                ? 'Cleared after maturity date'
                : `Admin Override early release by ${currentUser.username}`,
            },
            {
              username: currentUser.username,
              role: currentUser.accessLevel,
              moduleSource: isMatured
                ? 'Online Pay · Matured Hold Cleared'
                : 'Online Pay · Admin Override Release',
            }
          );
          setStatusNotice(
            `Released ${soa.accountNo} (${soa.month} ${soa.year}) back into Online Pay.`
          );
          await loadWorkspace(true);
          const freshAfterRelease = getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID);
          if (freshAfterRelease) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, freshAfterRelease, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
        } catch (err) {
          setLoadError(err instanceof Error ? err.message : 'Failed to release deferred SOA.');
        } finally {
          setDeferBusyKey(null);
        }
      },
    });
  };

  const handleConfirmContestSoa = async (soa: SoaRecord, reason: string) => {
    setContestBusyKey(soa.soaId || String(soa.rowIndex));
    try {
      await setSoaContestedStatus(dbConfig, snapshot, soa, true, reason, {
        username: currentUser.username,
        role: currentUser.accessLevel,
        moduleSource: 'Online Creation · Contested SOA',
      });
      setContestTargetSoa(null);
      setStatusNotice(`Marked ${soa.accountNo} (${soa.month} ${soa.year}) as Contested.`);
      await loadWorkspace(true);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to mark SOA as contested.');
    } finally {
      setContestBusyKey(null);
    }
  };

  const handleResolveContestSoa = async (soa: SoaRecord) => {
    setContestBusyKey(soa.soaId || String(soa.rowIndex));
    try {
      await setSoaContestedStatus(dbConfig, snapshot, soa, false, '', {
        username: currentUser.username,
        role: currentUser.accessLevel,
        moduleSource: 'Online Creation · Contested SOA',
      });
      setStatusNotice(
        `Resolved contest on ${soa.accountNo} (${soa.month} ${soa.year}) — returned to queue.`
      );
      await loadWorkspace(true);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to resolve contested SOA.');
    } finally {
      setContestBusyKey(null);
    }
  };

  // All active (non-cancelled, non-contested, non-actively-deferred, payable) SOAs without an RFP tag
  // Matured deferred SOAs (Today >= Defer Until Date) automatically return here!
  const unRfpActiveSoas = useMemo(() => {
    const active = (snapshot?.soaWithoutRfp || []).filter(
      (r) => !r.isCancelled && !r.isContested && !r.isDeferredActive && !r.isLoss && r.requiresDisbursement
    );
    return [...active].sort((a, b) => {
      const rankDiff =
        payTypeSortRank(a.recommendedPayType) - payTypeSortRank(b.recommendedPayType);
      if (rankDiff !== 0) return rankDiff;
      return (
        compareTextAsc(a.recommendedPayType, b.recommendedPayType) ||
        compareTextAsc(a.payee, b.payee) ||
        compareTextAsc(a.developer, b.developer) ||
        compareTextAsc(a.accountNo, b.accountNo)
      );
    });
  }, [snapshot]);

  // Available distinct non-Online pay types for the filter bar
  const payTypeCounts = useMemo(() => {
    const base = showAlreadyAdded
      ? unRfpActiveSoas
      : unRfpActiveSoas.filter((r) => !r.isInOnlinePayment);

    let onlineCount = 0;
    let unassignedCount = 0;
    const otherTypes = new Map<string, number>();

    for (const r of base) {
      const pt = (r.recommendedPayType || '').trim();
      if (!pt) {
        unassignedCount += 1;
      } else if (isOnlinePayMethod(pt)) {
        onlineCount += 1;
      } else {
        otherTypes.set(pt, (otherTypes.get(pt) || 0) + 1);
      }
    }

    return {
      total: base.length,
      onlineCount,
      unassignedCount,
      otherTypes: Array.from(otherTypes.entries()).sort((a, b) =>
        compareTextAsc(a[0], b[0])
      ),
    };
  }, [unRfpActiveSoas, showAlreadyAdded]);

  // Filtered left list
  const leftQuery = leftSearch.trim().toLowerCase();

  const visibleLeftSoas = useMemo(() => {
    const filtered = unRfpActiveSoas.filter((r) => {
      if (!showAlreadyAdded && r.isInOnlinePayment) return false;

      const pt = (r.recommendedPayType || '').trim();
      if (payTypeFilter === FILTER_ONLINE) {
        if (!isOnlinePayMethod(pt)) return false;
      } else if (payTypeFilter === FILTER_UNASSIGNED) {
        if (pt !== '') return false;
      } else if (payTypeFilter !== FILTER_ALL) {
        if (pt.toLowerCase() !== payTypeFilter.toLowerCase()) return false;
      }

      if (!leftQuery) return true;
      return matchesAccountAwareQuery(
        [
          r.accountNo,
          r.payee,
          r.developer,
          r.site,
          r.month,
          r.year,
          r.type,
          r.soaId,
          pt,
        ].join(' '),
        r.accountNo,
        leftQuery,
        snapshot,
        {
          fields: {
            acc: r.accountNo,
            soa: r.soaId,
            biller: r.payee,
            dev: r.developer,
            site: r.site,
            month: r.month,
            year: r.year,
            type: r.type,
            status: r.lifecycleStatus,
          },
          flags: {
            link: Boolean((r.link || '').trim()),
            arrear: (parseMoneyNumber(r.arrear) ?? 0) > 0,
            online: Boolean(r.isInOnlinePayment),
            deferred: Boolean(r.isDeferredActive),
            contested: Boolean(r.isContested),
          },
          amount: parseMoneyNumber(r.totalDue),
          dueDateIso: parseSheetDateToIso(r.dueDate),
        }
      );
    });

    if (leftSortMode === 'default') return filtered;

    return [...filtered].sort((a, b) => {
      if (leftSortMode === 'date_added_desc' || leftSortMode === 'date_added_asc') {
        const dir = leftSortMode === 'date_added_desc' ? -1 : 1;
        const isoA = parseSheetDateToIso(a.dateCreated || a.dateSubmitted) || '';
        const isoB = parseSheetDateToIso(b.dateCreated || b.dateSubmitted) || '';
        if (isoA && !isoB) return -1;
        if (!isoA && isoB) return 1;
        if (isoA !== isoB) return isoA.localeCompare(isoB) * dir;
        if (a.rowIndex !== b.rowIndex) return (a.rowIndex - b.rowIndex) * dir;
        return compareTextAsc(a.accountNo, b.accountNo);
      }
      // due_date_asc
      const dueA = parseSheetDateToIso(a.dueDate) || '';
      const dueB = parseSheetDateToIso(b.dueDate) || '';
      if (dueA && !dueB) return -1;
      if (!dueA && dueB) return 1;
      if (dueA !== dueB) return dueA.localeCompare(dueB);
      return compareTextAsc(a.payee, b.payee) || compareTextAsc(a.accountNo, b.accountNo);
    });
  }, [unRfpActiveSoas, snapshot, showAlreadyAdded, payTypeFilter, leftQuery, leftSortMode]);

  const rowKeyFor = (record: SoaRecord) => `${record.rowIndex}:${record.soaId}`;

  const selectableVisibleSoas = useMemo(
    () => visibleLeftSoas.filter((r) => !r.isInOnlinePayment),
    [visibleLeftSoas]
  );

  const selectedVisibleRecords = useMemo(
    () => selectableVisibleSoas.filter((r) => selectedRowKeys.has(rowKeyFor(r))),
    [selectableVisibleSoas, selectedRowKeys]
  );

  const allVisibleSelected =
    selectableVisibleSoas.length > 0 &&
    selectedVisibleRecords.length === selectableVisibleSoas.length;

  const toggleRowSelection = (record: SoaRecord) => {
    if (record.isInOnlinePayment) return;
    const key = rowKeyFor(record);
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const r of selectableVisibleSoas) {
          next.delete(rowKeyFor(r));
        }
      } else {
        for (const r of selectableVisibleSoas) {
          next.add(rowKeyFor(r));
        }
      }
      return next;
    });
  };

  const requestAddRecordsToOnlinePayment = (
    recordsToAdd: SoaRecord[],
    overridesByRowIndex?: Record<number, OnlinePaymentOverride>
  ) => {
    if (!canQueue || recordsToAdd.length === 0) return;

    // Auto-resolve Before Due vs. After Due for records without explicit overrides
    const effectiveOverridesByRowIndex: Record<number, OnlinePaymentOverride> = {
      ...(overridesByRowIndex || {}),
    };
    const autoBeforeDueRowSet = new Set<number>();
    const autoBeforeDueDiffByRow = new Map<number, number>();
    for (const r of recordsToAdd) {
      if (!effectiveOverridesByRowIndex[r.rowIndex]) {
        const ba = computeBeforeAfterDueInfo({
          amountBeforeDue: r.amountBeforeDue,
          totalDue: r.totalDue,
          dueDate: r.dueDate,
        });
        if (ba.hasPositiveDiff && !ba.isPastDue && ba.recommendedAmountStr) {
          effectiveOverridesByRowIndex[r.rowIndex] = {
            totalDue: ba.recommendedAmountStr,
          };
          autoBeforeDueRowSet.add(r.rowIndex);
          autoBeforeDueDiffByRow.set(r.rowIndex, ba.difference);
        }
      }
    }
    const finalOverridesParam =
      Object.keys(effectiveOverridesByRowIndex).length > 0
        ? effectiveOverridesByRowIndex
        : undefined;

    const getEffective = (r: SoaRecord) => {
      const ov = effectiveOverridesByRowIndex[r.rowIndex];
      const ba = computeBeforeAfterDueInfo({
        amountBeforeDue: ov?.amountBeforeDue ?? r.amountBeforeDue,
        totalDue: r.totalDue,
        dueDate: ov?.dueDate ?? r.dueDate,
      });
      const defaultOnlinePayType = isOnlinePayMethod(r.recommendedPayType)
        ? r.recommendedPayType.trim()
        : 'Online';
      return {
        totalDue: ov?.totalDue !== undefined ? ov.totalDue : r.totalDue,
        dueDate: ov?.dueDate !== undefined ? ov.dueDate : r.dueDate,
        payType:
          ov?.payType !== undefined && ov.payType.trim()
            ? ov.payType.trim()
            : defaultOnlinePayType,
        ba,
        isAutoBeforeDue: autoBeforeDueRowSet.has(r.rowIndex),
        autoSavings: autoBeforeDueDiffByRow.get(r.rowIndex) ?? 0,
        hasOverride: Boolean(
          ov &&
            (moneyDiffers(ov.totalDue, r.totalDue) ||
              dateDiffers(ov.dueDate, r.dueDate) ||
              moneyDiffers(ov.amountBeforeDue, r.amountBeforeDue) ||
              (ov.payType && ov.payType.trim() !== defaultOnlinePayType))
        ),
      };
    };

    const totalSum = recordsToAdd.reduce(
      (sum, r) => sum + (parseMoneyNumber(getEffective(r).totalDue) ?? 0),
      0
    );

    const hasAnyOverride = recordsToAdd.some((r) => getEffective(r).hasOverride);
    const autoBeforeDueCount = autoBeforeDueRowSet.size;
    const totalAutoSavings = Array.from(autoBeforeDueDiffByRow.values()).reduce(
      (s, v) => s + v,
      0
    );

    const previewLines = recordsToAdd.slice(0, 5).map((r) => {
      const eff = getEffective(r);
      const tag = eff.isAutoBeforeDue
        ? ` [Auto Before Due · saves ${formatPesoDisplay(eff.autoSavings)}]`
        : eff.hasOverride
        ? ' [Overridden · Original SOA unchanged]'
        : eff.ba.hasPositiveDiff && eff.ba.isPastDue
        ? ` [After Due · +${formatPesoDisplay(eff.ba.difference)} diff]`
        : '';
      return `${r.accountNo} (${r.month} ${r.year}) · ${r.payee || '—'} · ${
        eff.payType
      } · Due ${eff.dueDate || '—'} · ${formatPesoDisplay(eff.totalDue)}${tag}`;
    });
    if (recordsToAdd.length > 5) {
      previewLines.push(`…and ${recordsToAdd.length - 5} more SOA record(s)`);
    }

    // Warn if any selected account has an OLDER unpaid SOA still sitting in Without RFP (not yet queued)
    const addingRowSet = new Set(recordsToAdd.map((r) => r.rowIndex));
    const toYmNum = (y: string, m: string): number => {
      const yr = Number(String(y || '').replace(/\D/g, ''));
      const mIdx = [
        'january', 'february', 'march', 'april', 'may', 'june',
        'july', 'august', 'september', 'october', 'november', 'december',
      ].indexOf(String(m || '').trim().toLowerCase());
      return yr > 0 && mIdx >= 0 ? yr * 12 + mIdx : 0;
    };
    const unselectedOlderUnpaid: SoaRecord[] = [];
    const seenOlderRow = new Set<number>();
    for (const r of recordsToAdd) {
      const rAcct = normalizeAccountKey(r.accountNo);
      const rYm = toYmNum(r.year, r.month);
      if (!rAcct || !rYm) continue;
      for (const cand of snapshot?.soaWithoutRfp || []) {
        if (addingRowSet.has(cand.rowIndex) || seenOlderRow.has(cand.rowIndex)) continue;
        if (
          cand.isCancelled ||
          !cand.requiresDisbursement ||
          cand.isInOnlinePayment ||
          cand.isContested ||
          cand.isDeferredActive ||
          cand.isLoss
        ) {
          continue;
        }
        if (normalizeAccountKey(cand.accountNo) !== rAcct) continue;
        const cYm = toYmNum(cand.year, cand.month);
        if (cYm > 0 && cYm < rYm) {
          seenOlderRow.add(cand.rowIndex);
          unselectedOlderUnpaid.push(cand);
        }
      }
    }

    onRequestConfirm({
      title:
        recordsToAdd.length === 1
          ? `Add ${recordsToAdd[0].accountNo} to Online Payment`
          : `Add ${recordsToAdd.length} SOAs to Online Payment`,
      description:
        autoBeforeDueCount > 0 && !overridesByRowIndex
          ? `Appends the selected SOA(s) into Online_Payment and automatically applies Amount Before Due for ${autoBeforeDueCount} on-time bill${autoBeforeDueCount === 1 ? '' : 's'} (saving ${formatPesoDisplay(totalAutoSavings)}). Original SOA rows remain unchanged.`
          : hasAnyOverride
          ? 'Appends the selected SOA(s) into Online_Payment using your overridden values. The original SOA sheet row will NOT be modified.'
          : 'Appends the selected un-RFP’d SOA record(s) into the Online_Payment worksheet of Utility Bill V2027.',
      details: [
        `Target: Utility Bill V2027 / Online_Payment`,
        `Records: ${recordsToAdd.length} · Combined Total Due: ${formatPesoDisplay(
          totalSum.toFixed(2)
        )}`,
        ...(autoBeforeDueCount > 0
          ? [
              `Before-Due Auto-Applied: ${autoBeforeDueCount} bill${autoBeforeDueCount === 1 ? '' : 's'} (total discount/savings: ${formatPesoDisplay(totalAutoSavings)})`,
            ]
          : []),
        ...(unselectedOlderUnpaid.length > 0
          ? [
              `⚠ Older Unpaid Month(s) Not Included (${unselectedOlderUnpaid.length}): ${unselectedOlderUnpaid
                .slice(0, 3)
                .map((u) => `${u.accountNo} (${u.month} ${u.year} · ${formatPesoDisplay(u.totalDue)})`)
                .join(', ')}${unselectedOlderUnpaid.length > 3 ? '…' : ''} — queue them too so Online Desk consolidates the full amount!`,
            ]
          : []),
        ...previewLines,
      ],
      confirmLabel:
        recordsToAdd.length === 1 ? 'Add to Online List' : `Add ${recordsToAdd.length} Selected`,
      tone: 'primary',
      onConfirm: async () => {
        const res = await appendOnlinePaymentRecords(
          dbConfig,
          recordsToAdd,
          snapshot?.onlinePaymentHeaders || [],
          currentUser.username,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          {
            needsHeaderRow: Boolean(snapshot?.onlinePaymentHeadersEmpty),
            overridesByRowIndex: finalOverridesParam,
          }
        );
        setStatusNotice(
          `Added ${res.createdCount} SOA record${res.createdCount === 1 ? '' : 's'} to Online_Payment${
            autoBeforeDueCount > 0
              ? ` (auto-applied Before Due on ${autoBeforeDueCount} bill${autoBeforeDueCount === 1 ? '' : 's'}; original SOA unchanged)`
              : hasAnyOverride
              ? ' (with non-destructive override; original SOA unchanged)'
              : ''
          }.`
        );
        if (snapshot) {
          const next = patchSnapshotAfterAppendOnlinePayments(
            dbConfig,
            snapshot,
            recordsToAdd,
            currentUser.username,
            res.startRowIndex,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID,
            finalOverridesParam
          );
          setSnapshot(next);
          autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setSelectedRowKeys((prev) => {
            const next = new Set(prev);
            for (const r of recordsToAdd) {
              next.delete(rowKeyFor(r));
            }
            return next;
          });
          setInspectedSoa((prev) => {
            if (!prev) return null;
            const wasAdded = recordsToAdd.some((r) => r.rowIndex === prev.rowIndex);
            return wasAdded ? null : prev;
          });
        } else {
          const fresh = await loadWorkspace(true);
          if (fresh) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
        }
      },
    });
  };

  const handleConfirmAddFromInspect = () => {
    if (!inspectedSoa) return;
    if (parseMoneyNumber(inspectOverrides.totalDue) === null) {
      setInspectError('Enter a valid Total Amount / Total Due.');
      return;
    }
    if (
      inspectOverrides.amountBeforeDue.trim() &&
      parseMoneyNumber(inspectOverrides.amountBeforeDue) === null
    ) {
      setInspectError('Enter a valid Amount Before Due or leave it blank.');
      return;
    }

    const override: OnlinePaymentOverride = {
      totalDue: parseMoneyString(inspectOverrides.totalDue),
      dueDate: inspectOverrides.dueDate.trim(),
      amountBeforeDue: inspectOverrides.amountBeforeDue.trim()
        ? parseMoneyString(inspectOverrides.amountBeforeDue)
        : '',
      payType:
        inspectOverrides.payType.trim() ||
        (isOnlinePayMethod(inspectedSoa.recommendedPayType)
          ? inspectedSoa.recommendedPayType.trim()
          : 'Online'),
      targetMonth: inspectTargetMonth.trim() || inspectedSoa.month,
      targetYear: inspectTargetYear.trim() || inspectedSoa.year,
      coveredPeriods: inspectCoveredPeriods
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };

    requestAddRecordsToOnlinePayment([inspectedSoa], {
      [inspectedSoa.rowIndex]: override,
    });
  };

  const handleSaveOnlineRowOverwrite = () => {
    if (!editingOnlineRow) return;
    if (parseMoneyNumber(editOnlineForm.totalDue) === null) {
      setEditOnlineError('Enter a valid Total Amount / Total Due.');
      return;
    }
    if (
      editOnlineForm.amountBeforeDue.trim() &&
      parseMoneyNumber(editOnlineForm.amountBeforeDue) === null
    ) {
      setEditOnlineError('Enter a valid Amount Before Due or leave it blank.');
      return;
    }

    const targetRow = editingOnlineRow;
    const updates: OnlinePaymentOverride = {
      totalDue: parseMoneyString(editOnlineForm.totalDue),
      dueDate: editOnlineForm.dueDate.trim(),
      amountBeforeDue: editOnlineForm.amountBeforeDue.trim()
        ? parseMoneyString(editOnlineForm.amountBeforeDue)
        : '',
      payType: editOnlineForm.payType.trim() || targetRow.payType || 'Online',
      status: editOnlineForm.status.trim() || targetRow.status || 'Pending',
    };

    onRequestConfirm({
      title: `Overwrite Online Payment (${targetRow.accountNo})`,
      description: `Updates ONLY row #${targetRow.rowIndex} in Online_Payment. The original SOA worksheet record will NOT be modified.`,
      details: [
        `Target: Utility Bill V2027 / Online_Payment (Row #${targetRow.rowIndex})`,
        `SOA ID: ${targetRow.soaId} · ${targetRow.payee || targetRow.accountNo}`,
        `Total Due: ${formatPesoDisplay(targetRow.totalDue)} → ${formatPesoDisplay(updates.totalDue)}`,
        `Due Date: ${targetRow.dueDate || '—'} → ${updates.dueDate || '—'}`,
        `Pay Type: ${updates.payType} · Status: ${updates.status}`,
      ],
      confirmLabel: 'Save Overwrite',
      tone: 'primary',
      onConfirm: async () => {
        await updateOnlinePaymentRecord(
          dbConfig,
          targetRow,
          updates,
          snapshot?.onlinePaymentHeaders || [],
          DEFAULT_OPERATIONAL_SPREADSHEET_ID
        );
        setStatusNotice(
          `Updated Online_Payment row #${targetRow.rowIndex} (${targetRow.accountNo}). Original SOA unchanged.`
        );
        if (snapshot) {
          const next = patchSnapshotAfterUpdateOnlinePayment(
            dbConfig,
            snapshot,
            targetRow.rowIndex,
            updates,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          setSnapshot(next);
          autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setEditingOnlineRow(null);
          setEditOnlineError(null);
        } else {
          setEditingOnlineRow(null);
          const fresh = await loadWorkspace(true);
          if (fresh) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
        }
      },
    });
  };

  const requestMoveOnlineRowToCheque = (row: OnlinePaymentRecord) => {
    onRequestConfirm({
      title: `Move ${row.accountNo} to Regular Cheque`,
      description:
        'Tags this Online_Payment row as "Moved to Cheque" (Pay Type: Cheque) so the underlying SOA immediately becomes eligible for Regular Cheque RFP processing.',
      details: [
        `Target: Utility Bill V2027 / Online_Payment (Row #${row.rowIndex})`,
        `SOA ID: ${row.soaId || '—'} · ${row.payee || row.accountNo} (${row.month} ${row.year})`,
        `Amount: ${formatPesoDisplay(row.totalDue)} · Status: ${row.status || 'Pending'} → Moved to Cheque`,
      ],
      confirmLabel: 'Move to Cheque',
      tone: 'primary',
      onConfirm: async () => {
        await moveOnlinePaymentToCheque(
          dbConfig,
          row,
          snapshot?.onlinePaymentHeaders || [],
          currentUser.username,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID
        );
        setStatusNotice(
          `Moved ${row.soaId || row.accountNo} to Regular Cheque — it is now available under Regular SOA RFP.`
        );
        if (snapshot) {
          const next = patchSnapshotAfterUpdateOnlinePayment(
            dbConfig,
            snapshot,
            row.rowIndex,
            { payType: 'Cheque', status: 'Moved to Cheque' },
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          setSnapshot(next);
          autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
        } else {
          const fresh = await loadWorkspace(true);
          if (fresh) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
        }
      },
    });
  };

  // Right pane: Online_Payment live rows & search
  const rightQuery = rightSearch.trim().toLowerCase();

  const rowHasOverride = useCallback(
    (row: OnlinePaymentRecord): boolean => {
      const origSoa = findOriginalSoaForOnlineRow(row);
      if (!origSoa) return false;
      return (
        moneyDiffers(row.totalDue, origSoa.totalDue) ||
        dateDiffers(row.dueDate, origSoa.dueDate)
      );
    },
    [findOriginalSoaForOnlineRow]
  );

  const rowIsUrgent = useCallback((row: OnlinePaymentRecord): boolean => {
    const st = (row.status || '').trim().toLowerCase();
    if (
      st === 'paid' ||
      st === 'paid & liquidated' ||
      st === 'moved to cheque' ||
      st === 'cancel' ||
      st === 'cancelled'
    ) {
      return false;
    }
    return isUrgentDueDate(row.dueDate);
  }, []);

  const isInactiveOnlineRow = useCallback((row: OnlinePaymentRecord): boolean => {
    if (isMovedToChequeStatus(row.status)) return true;
    return /\bcancel/i.test(row.status || '');
  }, []);

  const rightFilterCounts = useMemo(() => {
    const rows = snapshot?.onlinePaymentRows || [];
    let total = 0;
    let inactive = 0;
    let urgent = 0;
    let overridden = 0;
    for (const r of rows) {
      if (isInactiveOnlineRow(r)) {
        inactive += 1;
        if (!showInactiveOnlineRows) continue;
      }
      total += 1;
      if (rowIsUrgent(r)) urgent += 1;
      if (rowHasOverride(r)) overridden += 1;
    }
    return { total, inactive, urgent, overridden };
  }, [snapshot, isInactiveOnlineRow, showInactiveOnlineRows, rowIsUrgent, rowHasOverride]);

  const filteredOnlineRows = useMemo(() => {
    const rows = snapshot?.onlinePaymentRows || [];
    return rows.filter((row) => {
      if (!showInactiveOnlineRows && isInactiveOnlineRow(row)) return false;
      if (originFilter === 'migrated' && !isMigratedSoaId(row.soaId)) return false;
      if (originFilter === 'fresh' && isMigratedSoaId(row.soaId)) return false;
      if (rightQuickFilter === 'urgent' && !rowIsUrgent(row)) return false;
      if (rightQuickFilter === 'overridden' && !rowHasOverride(row)) return false;
      if (!rightQuery) return true;
      const stLow = (row.status || '').toLowerCase();
      const isPaid = stLow.includes('paid') || Boolean((row.paymentDate || '').trim());
      return matchesAccountAwareQuery(
        Object.values(row.cells)
          .filter(Boolean)
          .join(' '),
        row.accountNo,
        rightQuery,
        snapshot,
        {
          fields: {
            acc: row.accountNo,
            soa: row.soaId,
            biller: row.payee,
            dev: row.developer,
            month: row.month,
            year: row.year,
            status: row.status,
            fund: row.sourceFund,
            ref: row.paymentRef,
          },
          flags: {
            rfp: /rfp created|liquidat/i.test(row.status || ''),
            online: true,
            paid: isPaid,
            fee:
              (parseMoneyNumber(row.transactionFee) ?? 0) +
                (parseMoneyNumber(row.transferFee) ?? 0) >
              0,
            link: Boolean((row.link || '').trim()),
          },
          amount: parseMoneyNumber(row.actualAmountPaid || row.totalDue),
          dueDateIso: parseSheetDateToIso(row.dueDate),
          isSettledOrClosed: isPaid,
        }
      );
    });
  }, [snapshot, showInactiveOnlineRows, isInactiveOnlineRow, originFilter, rightQuickFilter, rightQuery, rowIsUrgent, rowHasOverride]);

  const onlineListTotalAmount = useMemo(() => {
    return filteredOnlineRows.reduce((sum, row) => {
      const stLow = (row.status || '').toLowerCase();
      if (isMovedToChequeStatus(row.status) || stLow.includes('consolidated into') || stLow.includes('cancel')) {
        return sum;
      }
      const amount = parseMoneyNumber(row.totalDue);
      return sum + (amount ?? 0);
    }, 0);
  }, [filteredOnlineRows]);

  const visibleRightHeaders = useMemo(() => {
    const headers = snapshot?.onlinePaymentHeaders || [];
    const cleaned = headers.filter(
      (h) => h && !/^column_[a-z]+$/i.test(h) && !isSoaIdColumnHeader(h)
    );
    const accIdx = cleaned.findIndex((h) => isAccountColumnHeader(h));
    if (accIdx > 0) {
      const accHeader = cleaned[accIdx];
      return [accHeader, ...cleaned.slice(0, accIdx), ...cleaned.slice(accIdx + 1)];
    }
    return cleaned;
  }, [snapshot]);

  const dateAddedRightHeader = useMemo(
    () => visibleRightHeaders.find((h) => isDateAddedColumnHeader(h)) || null,
    [visibleRightHeaders]
  );

  const isSortingByDateAdded =
    tempSortKey === SORT_DATE_ADDED ||
    (Boolean(tempSortKey) && isDateAddedColumnHeader(tempSortKey));

  const deskFeeSoasByPeriodAcct = useMemo(() => {
    const map = new Map<string, Array<{ soaId: string; type: string; amount: number }>>();
    for (const s of snapshot?.soaAll || []) {
      if (s.isCancelled || s.isLoss) continue;
      if (!/^soa-fee-/i.test((s.soaId || '').trim())) continue;
      const pk = `${normalizeAccountKey(s.accountNo)}|${normalizeYearValue(s.year)}|${normalizeMonthName(s.month).toLowerCase()}`;
      if (!pk) continue;
      const amt = parseMoneyNumber(s.totalDue) ?? parseMoneyNumber(s.currentDue) ?? 0;
      if (amt <= 0) continue;
      const list = map.get(pk) || [];
      list.push({ soaId: s.soaId, type: s.type || 'Fee', amount: amt });
      map.set(pk, list);
    }
    return map;
  }, [snapshot?.soaAll]);

  const sortedOnlineRows = useMemo(() => {
    if (!tempSortKey) return filteredOnlineRows;
    const isDateAddedSort =
      tempSortKey === SORT_DATE_ADDED || isDateAddedColumnHeader(tempSortKey);
    const isDate = isDateAddedSort || isDateColumnHeader(tempSortKey);
    const isMoney = !isDate && isMoneyColumnHeader(tempSortKey);
    const dirMultiplier = tempSortDir === 'asc' ? 1 : -1;

    return [...filteredOnlineRows].sort((a, b) => {
      const rawA = (
        isDateAddedSort
          ? a.dateAdded || (dateAddedRightHeader ? a.cells[dateAddedRightHeader] : '') || ''
          : a.cells[tempSortKey] || ''
      ).trim();
      const rawB = (
        isDateAddedSort
          ? b.dateAdded || (dateAddedRightHeader ? b.cells[dateAddedRightHeader] : '') || ''
          : b.cells[tempSortKey] || ''
      ).trim();
      if (!rawA && !rawB) {
        return isDateAddedSort ? (a.rowIndex - b.rowIndex) * dirMultiplier : 0;
      }
      if (!rawA) return 1;
      if (!rawB) return -1;

      if (isDate) {
        const isoA = parseSheetDateToIso(rawA) || rawA;
        const isoB = parseSheetDateToIso(rawB) || rawB;
        const cmp = isoA.localeCompare(isoB);
        if (cmp !== 0) return cmp * dirMultiplier;
        return (a.rowIndex - b.rowIndex) * dirMultiplier;
      }

      if (isMoney) {
        const numA = parseMoneyNumber(rawA);
        const numB = parseMoneyNumber(rawB);
        if (numA === null && numB === null) return compareTextAsc(rawA, rawB) * dirMultiplier;
        if (numA === null) return 1;
        if (numB === null) return -1;
        if (numA !== numB) return (numA - numB) * dirMultiplier;
        return 0;
      }

      return compareTextAsc(rawA, rawB) * dirMultiplier;
    });
  }, [filteredOnlineRows, tempSortKey, tempSortDir, dateAddedRightHeader]);

  const handleToggleDateAddedSort = () => {
    const targetKey = dateAddedRightHeader || SORT_DATE_ADDED;
    if (!isSortingByDateAdded) {
      setTempSortKey(targetKey);
      setTempSortDir('desc');
    } else if (tempSortDir === 'desc') {
      setTempSortDir('asc');
    } else {
      setTempSortKey('');
      setTempSortDir('asc');
    }
  };

  const handleCycleHeaderSort = (header: string) => {
    if (isDateAddedColumnHeader(header)) {
      handleToggleDateAddedSort();
      return;
    }
    if (tempSortKey !== header) {
      setTempSortKey(header);
      setTempSortDir('asc');
    } else if (tempSortDir === 'asc') {
      setTempSortDir('desc');
    } else {
      setTempSortKey('');
      setTempSortDir('asc');
    }
  };

  const pendingOnlineCount = useMemo(
    () =>
      unRfpActiveSoas.filter(
        (r) => !r.isInOnlinePayment && isOnlinePayMethod(r.recommendedPayType)
      ).length,
    [unRfpActiveSoas]
  );

  const inspectedSoaIndex = useMemo(() => {
    if (!inspectedSoa) return -1;
    return visibleLeftSoas.findIndex((r) => r.rowIndex === inspectedSoa.rowIndex);
  }, [visibleLeftSoas, inspectedSoa]);

  const editingOnlineRowIndex = useMemo(() => {
    if (!editingOnlineRow) return -1;
    return sortedOnlineRows.findIndex((r) => r.rowIndex === editingOnlineRow.rowIndex);
  }, [sortedOnlineRows, editingOnlineRow]);

  const handleExportOnlineCsv = () => {
    const rows = sortedOnlineRows.map((row) =>
      visibleRightHeaders.map((header) => (row.cells[header] || '').trim())
    );
    exportRowsToCsv('online-payment-list.csv', visibleRightHeaders, rows);
  };

  return (
    <main className="mx-auto flex max-w-[1680px] flex-col px-4 py-4 lg:h-[calc(100vh-4rem)] lg:px-6">
      {/* Compact Header Toolbar */}
      <header
        className={
          experimentalMode
            ? 'exp-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 shrink-0'
            : 'flex flex-col justify-between gap-3 border-b border-slate-200 pb-3.5 md:flex-row md:items-center shrink-0'
        }
      >
        <div className="min-w-0">
          {experimentalMode ? (
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-200/80 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-400">
                <CreditCard className="h-4 w-4" />
              </div>
              <h1 className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                Online Pay
              </h1>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="font-display text-lg font-semibold tracking-tight text-slate-900">
                Online Payment
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                <span>{snapshot ? unRfpActiveSoas.length : '—'} Un-RFP&apos;d SOAs</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-emerald-700">
                  {snapshot ? pendingOnlineCount : '—'} Ready Online
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {snapshot ? snapshot.onlinePaymentRows.length : '—'} In Online_Payment
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveViewTab('queue')}
              className={`rounded px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                activeViewTab === 'queue'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Online Queue
            </button>
            <button
              type="button"
              onClick={() => setActiveViewTab('deferred')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                activeViewTab === 'deferred'
                  ? 'bg-amber-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarClock className="h-3 w-3" />
              Deferred ({deferredSoas.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveViewTab('contested')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                activeViewTab === 'contested'
                  ? 'bg-rose-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldAlert className="h-3 w-3" />
              Contested ({contestedSoas.length})
            </button>
            {canViewLosses && (
              <button
                type="button"
                onClick={() => setActiveViewTab('losses')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                  activeViewTab === 'losses'
                    ? 'bg-rose-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Losses ({lossDisplayItems.length})
              </button>
            )}
          </div>
          {experimentalMode && canSyncPrf && (
            <>
              <button
                type="button"
                onClick={() => void handleFetchPrfInbound()}
                disabled={isLoadingPrfInbound}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoadingPrfInbound ? 'animate-spin' : ''}`} />
                {prfInbound ? `PRF Sync (${prfInbound.counts.paidOnlineCount})` : 'Sync PRF'}
              </button>
              <button
                type="button"
                onClick={() => void handleSyncOutboundFeed()}
                disabled={isSyncingPrfOutbound}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <ArrowRightLeft className={`h-3.5 w-3.5 ${isSyncingPrfOutbound || outboundSyncStatus.state === 'syncing' ? 'animate-spin' : ''}`} />
                Sync Outbound
              </button>
            </>
          )}
          {experimentalMode && (
            <button
              type="button"
              onClick={handleExportOnlineCsv}
              disabled={sortedOnlineRows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          )}
          {canQueue && snapshot && (
            <button
              type="button"
              onClick={() => setShowStackedBackfill(true)}
              title="Backfill older stacked/consolidated Online_Payment rows or missing RFP payment details"
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100 whitespace-nowrap shrink-0"
            >
              <Layers className="h-3.5 w-3.5" />
              Backfill Stacked
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadWorkspace(true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Sync
          </button>
        </div>
      </header>

      {/* Inline Error Banner (success notices use non-blocking ToastBanner) */}
      {loadError && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800 shrink-0"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadWorkspace(true)}
            className="font-medium underline underline-offset-2 whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* Outbound Auto/Manual Sync Warning or Error Alert (never silently hidden) */}
      {canSyncPrf &&
        (outboundSyncStatus.state === 'error' || outboundSyncStatus.state === 'warning') && (
          <div
            role="status"
            className={`mt-2.5 flex flex-wrap items-center justify-between gap-3 rounded-md border px-3.5 py-2 text-xs shrink-0 ${
              outboundSyncStatus.state === 'error'
                ? 'border-red-200 bg-red-50 text-red-800'
                : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                <strong>PRF_Outbound_Feed:</strong> {outboundSyncStatus.message}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {outboundSyncStatus.state === 'warning' &&
                outboundSyncStatus.excludedMigratedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleSyncOutboundFeed(false)}
                    disabled={isSyncingPrfOutbound}
                    className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    Include Promoted &amp; Sync Now
                  </button>
                )}
              <button
                type="button"
                onClick={() => void handleSyncOutboundFeed()}
                disabled={isSyncingPrfOutbound}
                className="rounded border border-current/25 bg-white px-2.5 py-1 text-[11px] font-semibold hover:bg-white/80 disabled:opacity-50"
              >
                Retry Outbound Sync
              </button>
            </div>
          </div>
        )}

      {(snapshot?.onlinePaymentTabMissing || snapshot?.onlinePaymentHeadersEmpty) && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950 shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
            <span>
              {snapshot.onlinePaymentTabMissing ? (
                <>
                  The <span className="font-mono font-semibold">Online_Payment</span> tab is not
                  created yet — posting will auto-create it with Row 1 headers (with{' '}
                  <span className="font-mono">Code.gs v2.2.1</span>), or create the tab and paste
                  headers into <span className="font-mono">A1</span>.
                </>
              ) : (
                <>
                  <span className="font-mono font-semibold">Online_Payment</span> has no header row
                  yet — posting will auto-write Row 1 headers (with{' '}
                  <span className="font-mono">Code.gs v2.2.1</span>), or paste them into{' '}
                  <span className="font-mono">A1</span> now.
                </>
              )}
            </span>
          </div>

          <button
            type="button"
            onClick={handleCopyDefaultHeaders}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-100/60 whitespace-nowrap shrink-0"
          >
            {copiedHeaders ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-700" />
                Copied for A1
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Row 1 Headers
              </>
            )}
          </button>
        </div>
      )}

      {/* DEFERRED / CONTESTED SOAS TAB OR 2-PANE WORKBENCH GRID */}
      {activeViewTab === 'deferred' ? (
        <div className="mt-4 flex-1 overflow-y-auto">
          <DeferredSoaPanel
            deferredSoas={deferredSoas}
            snapshot={snapshot}
            canDeferManage={canQueue}
            canDeferOverride={canDeferOverride}
            busySoaKey={deferBusyKey}
            onEditDefer={(soa) => setDeferTargetSoa(soa)}
            onReleaseDefer={handleReleaseDeferSoa}
          />
        </div>
      ) : activeViewTab === 'losses' && canViewLosses ? (
        <div className="mt-4 flex-1 overflow-y-auto">
          <OnlineLossesPanel
            key={lossesInitialSearch ? `losses-${lossesInitialSearch}` : 'losses-default'}
            mode="portal"
            appsScriptUrl={dbConfig.appsScriptUrl || ''}
            dbConfig={dbConfig}
            snapshot={snapshot}
            actorUsername={currentUser.username}
            actorRole={currentUser.accessLevel}
            canManage={canManageLosses}
            losses={lossDisplayItems}
            eligibleNonBillSoas={eligibleLossNonBillSoas}
            initialEligibleSearch={lossesInitialSearch}
            syncing={isLoading}
            onChanged={async () => {
              await loadWorkspace(true);
            }}
            onNotice={(text, tone) => {
              if (tone === 'error') setLoadError(text);
              else setStatusNotice(text);
            }}
          />
        </div>
      ) : activeViewTab === 'contested' ? (
        <div className="mt-4 flex-1 overflow-y-auto">
          <ContestedSoasTabPanel
            contestedSoas={contestedSoas}
            snapshot={snapshot}
            contextLabel="Online Creation"
            canContest={canContest}
            busySoaId={contestBusyKey}
            onResolve={handleResolveContestSoa}
            onEditReason={(soa) => setContestTargetSoa(soa)}
          />
        </div>
      ) : (
      /* 2-PANE WORKBENCH GRID */
      <div
        className={`mt-3.5 grid min-h-0 flex-1 grid-cols-1 gap-4 ${
          isLeftPaneCollapsed
            ? ''
            : 'lg:grid-cols-[440px_minmax(0,1fr)] xl:grid-cols-[480px_minmax(0,1fr)]'
        }`}
      >
        {/* LEFT PANE: UN-RFP'D SOAS WITH SUGGESTED PAY TYPE & MULTI-SELECT ADD */}
        {!isLeftPaneCollapsed && (
          <section
            aria-label="Un-RFP'd SOAs eligible for Online Payment"
            className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
          >
            {/* Left Pane Header */}
            <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-xs font-semibold text-slate-900 truncate">
                    Un-RFP&apos;d SOAs
                  </h2>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    {visibleLeftSoas.length}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600 select-none whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={showAlreadyAdded}
                      onChange={(e) => setShowAlreadyAdded(e.target.checked)}
                      className="h-3 w-3 rounded border-slate-300 accent-blue-700"
                    />
                    Show added
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsLeftPaneCollapsed(true)}
                    title="Collapse Un-RFP'd SOAs panel"
                    aria-label="Collapse Un-RFP'd SOAs panel"
                    className="rounded p-1 text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900"
                  >
                    <PanelLeftClose className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

            {/* Compact Search with Clear Button */}
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={leftSearch}
                onChange={(e) => setLeftSearch(e.target.value)}
                onPaste={(e) => {
                  const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                  if (normalized) {
                    e.preventDefault();
                    setLeftSearch(normalized);
                  }
                }}
                title={SMART_SEARCH_TOOLTIP}
                placeholder="Search payee, developer, account, or smart query (<100, overdue, a, b)..."
                aria-label="Search un-RFP'd SOAs"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
              {leftSearch && (
                <button
                  type="button"
                  onClick={() => setLeftSearch('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Interactive Suggested Pay Type Filter Bar (Auto-filtered to Online) */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPayTypeFilter(FILTER_ONLINE)}
                className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                  payTypeFilter === FILTER_ONLINE
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                Online ({payTypeCounts.onlineCount})
              </button>

              <button
                type="button"
                onClick={() => setPayTypeFilter(FILTER_ALL)}
                className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                  payTypeFilter === FILTER_ALL
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                All ({payTypeCounts.total})
              </button>

              {payTypeCounts.otherTypes.map(([typeName, count]) => (
                <button
                  key={typeName}
                  type="button"
                  onClick={() => setPayTypeFilter(typeName)}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    payTypeFilter.toLowerCase() === typeName.toLowerCase()
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {typeName} ({count})
                </button>
              ))}

              {payTypeCounts.unassignedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setPayTypeFilter(FILTER_UNASSIGNED)}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    payTypeFilter === FILTER_UNASSIGNED
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Unassigned ({payTypeCounts.unassignedCount})
                </button>
              )}
            </div>

            <div className="mt-1.5 flex items-center justify-between gap-2">
              {!experimentalMode ? (
                <p className="truncate text-[11px] text-slate-400">
                  {leftSortMode === 'default'
                    ? 'Sorted by Pay Type · Payee · Developer'
                    : leftSortMode === 'date_added_desc'
                    ? 'Sorted by Date Added (Newest first)'
                    : leftSortMode === 'date_added_asc'
                    ? 'Sorted by Date Added (Oldest first)'
                    : 'Sorted by Due Date (Earliest first)'}
                </p>
              ) : (
                <span />
              )}
              <select
                aria-label="Sort un-RFP'd SOAs"
                value={leftSortMode}
                onChange={(e) =>
                  setLeftSortMode(
                    e.target.value as
                      | 'default'
                      | 'date_added_desc'
                      | 'date_added_asc'
                      | 'due_date_asc'
                  )
                }
                className="shrink-0 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
              >
                <option value="default">Sort: Pay Type</option>
                <option value="date_added_desc">Date Added (Newest)</option>
                <option value="date_added_asc">Date Added (Oldest)</option>
                <option value="due_date_asc">Due Date (Earliest)</option>
              </select>
            </div>
          </div>

          {/* Batch Selection Bar */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2 shrink-0">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 select-none">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                disabled={!canQueue || selectableVisibleSoas.length === 0}
                onChange={toggleSelectAllVisible}
                className="h-3.5 w-3.5 rounded border-slate-300 accent-blue-700 disabled:opacity-40"
              />
              <span className="tabular-nums">
                Select all ({selectableVisibleSoas.length})
              </span>
            </label>

            <button
              type="button"
              disabled={!canQueue || selectedVisibleRecords.length === 0}
              onClick={() => requestAddRecordsToOnlinePayment(selectedVisibleRecords)}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0 tabular-nums"
            >
              <Plus className="h-3.5 w-3.5" />
              Send to Online Pay ({selectedVisibleRecords.length})
            </button>
          </div>

          {/* Left Pane Scrollable List */}
          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {isLoading && !snapshot ? (
              <div className="space-y-2.5 p-4">
                <div className="h-16 animate-pulse rounded bg-slate-100" />
                <div className="h-16 animate-pulse rounded bg-slate-100" />
                <div className="h-16 animate-pulse rounded bg-slate-100" />
              </div>
            ) : visibleLeftSoas.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-slate-500">
                {leftQuery ? (
                  <p>No un-RFP&apos;d SOAs match your search.</p>
                ) : payTypeFilter === FILTER_ONLINE ? (
                  <div className="space-y-2">
                    <p>
                      No pending un-RFP&apos;d SOAs have a suggested pay type of{' '}
                      <span className="font-semibold text-slate-700">Online</span>.
                    </p>
                    {payTypeCounts.total > 0 && (
                      <button
                        type="button"
                        onClick={() => setPayTypeFilter(FILTER_ALL)}
                        className="font-medium text-blue-700 underline underline-offset-2"
                      >
                        Show all {payTypeCounts.total} un-RFP&apos;d SOAs
                      </button>
                    )}
                  </div>
                ) : (
                  <p>No un-RFP&apos;d SOAs match the selected filter.</p>
                )}
              </div>
            ) : (
              visibleLeftSoas.map((record) => {
                const key = rowKeyFor(record);
                const isChecked = selectedRowKeys.has(key);
                const suggestedPayType = record.recommendedPayType || 'Unassigned';
                const isOnline = isOnlinePayMethod(record.recommendedPayType);

                return (
                  <div
                    key={key}
                    className={`flex items-start gap-3 px-4 py-2.5 transition-colors ${
                      record.isInOnlinePayment
                        ? 'bg-slate-50/70 opacity-75'
                        : isChecked
                        ? 'bg-blue-50/60'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={!canQueue || record.isInOnlinePayment}
                      onChange={() => toggleRowSelection(record)}
                      aria-label={`Select ${record.accountNo} ${record.month} ${record.year}`}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-blue-700 disabled:opacity-40"
                    />

                    <div
                      className={`min-w-0 flex-1 ${canQueue ? 'cursor-pointer' : ''}`}
                      onClick={() => {
                        if (canQueue) toggleRowSelection(record);
                      }}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex items-baseline gap-1.5 min-w-0">
                          <span className="truncate font-mono text-xs font-semibold text-slate-900">
                            {record.accountNo}
                          </span>
                          <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                            · {record.month} {record.year}
                          </span>
                        </div>
                        <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap shrink-0">
                          {formatPesoDisplay(record.totalDue)}
                        </span>
                      </div>

                      <div className="mt-0.5 flex items-baseline justify-between gap-2 text-xs">
                        <span className="truncate text-slate-700">
                          {record.payee || record.type}
                        </span>
                        <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {record.developer}
                        </span>
                      </div>

                      <div className="mt-1 space-y-1.5 text-[11px]">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                          <span
                            className={
                              isOnline
                                ? 'font-semibold text-emerald-700'
                                : record.recommendedPayType
                                ? 'font-medium text-slate-700'
                                : 'text-slate-400'
                            }
                          >
                            {suggestedPayType}
                          </span>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="truncate text-slate-500">{record.type}</span>
                          {record.billingTreatment === 'partial_advance' && (
                            <>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="font-medium text-blue-700 whitespace-nowrap">
                                Partial Adv. (-{formatPesoDisplay(record.advanceApplied)})
                              </span>
                            </>
                          )}
                          {record.billingTreatment === 'advance_deposit' && (
                            <>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="font-medium text-emerald-700 whitespace-nowrap">
                                Advance Deposit
                              </span>
                            </>
                          )}
                          {record.isDeferredMatured && (
                            <span
                              className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 whitespace-nowrap"
                              title={`Matured from Deferred Hold (${record.deferUntilDate || ''})`}
                            >
                              <CalendarClock className="h-3 w-3" />
                              Matured from Hold
                            </span>
                          )}
                          {record.dueDate && (() => {
                            const urgency = getDueDateUrgency(record.dueDate);
                            return (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-mono text-slate-500 tabular-nums whitespace-nowrap">
                                  Due {formatDisplayDate(record.dueDate)}
                                </span>
                                {urgency && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                                      urgency.kind === 'overdue'
                                        ? 'border border-red-200 bg-red-50 text-red-700'
                                        : 'border border-amber-300 bg-amber-50 text-amber-800'
                                    }`}
                                  >
                                    {urgency.label}
                                  </span>
                                )}
                              </>
                            );
                          })()}
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLedgerTarget({
                                accountNo: record.accountNo,
                                developer: record.developer,
                                biller: record.payee,
                                year: record.year || undefined,
                                highlightMonth: record.month || undefined,
                              });
                            }}
                            title="Open Account Ledger (Printable View)"
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-100 whitespace-nowrap shrink-0"
                          >
                            <BookOpen className="h-3 w-3" />
                            Ledger
                          </button>

                          {canQueue &&
                            (isOnlinePayMethod(record.recommendedPayType) ||
                              record.isInOnlinePayment) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeferTargetSoa(record);
                                }}
                                title="Defer Online SOA to Next Cycle (hold for consolidation)"
                                className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-50 whitespace-nowrap shrink-0"
                              >
                                <CalendarClock className="h-3 w-3" />
                                Defer
                              </button>
                            )}

                          {canContest && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setContestTargetSoa(record);
                              }}
                              title="Mark SOA as Contested"
                              className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 transition-colors hover:bg-rose-50 whitespace-nowrap shrink-0"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              Contest
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openInspectModal(record);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 transition-colors hover:border-slate-500 hover:text-slate-900 whitespace-nowrap shrink-0"
                          >
                            <Eye className="h-3 w-3" />
                            Review &amp; Edit
                          </button>

                          {record.isInOnlinePayment ? (
                            <span className="font-medium text-emerald-700 whitespace-nowrap shrink-0">
                              In Online List
                            </span>
                          ) : canQueue ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                requestAddRecordsToOnlinePayment([record]);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-800 transition-colors hover:border-blue-700 hover:text-blue-700 whitespace-nowrap shrink-0"
                            >
                              <Plus className="h-3 w-3" />
                              Add
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
        )}

        {/* RIGHT PANE: LIVE ONLINE_PAYMENT WORKSHEET LIST */}
        <section
          aria-label="Online_Payment sheet records"
          className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
        >
          <div className="flex flex-col gap-2.5 border-b border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
            {/* Row 1: Title & Primary Sync/Export Actions (simplified in Experimental Mode) */}
            {!experimentalMode ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex items-start gap-2.5 min-w-[200px]">
                {isLeftPaneCollapsed && (
                  <button
                    type="button"
                    onClick={() => setIsLeftPaneCollapsed(false)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    <PanelLeftOpen className="h-3.5 w-3.5 text-blue-700" />
                    Show Un-RFP&apos;d SOAs ({visibleLeftSoas.length})
                  </button>
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <h2 className="text-sm font-semibold text-slate-900 whitespace-nowrap">
                      Online Payment List
                    </h2>
                    <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {sortedOnlineRows.length} row{sortedOnlineRows.length === 1 ? '' : 's'}
                    </span>
                    {onlineListTotalAmount > 0 && (
                      <>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          Total {formatPesoDisplay(onlineListTotalAmount.toFixed(2))}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Live records from <span className="font-mono text-slate-700">Online_Payment</span>{' '}
                    in Utility Bill V2027
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canSyncPrf && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleFetchPrfInbound()}
                      disabled={isLoadingPrfInbound}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                      title="Read-only check against PRF Schedule (1M321Iz...bI) for Paid Online status, Channel, Source Fund & Fees"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isLoadingPrfInbound ? 'animate-spin' : ''}`} />
                      {prfInbound ? `PRF Sync (${prfInbound.counts.paidOnlineCount} Paid)` : 'Sync PRF (Read-Only)'}
                    </button>

                    <label
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-medium text-slate-700 cursor-pointer select-none whitespace-nowrap shrink-0"
                      title="Keep checked during parallel cutover so promoted 2026 rows stay solely in POWER WATER BILLS and never duplicate in PRF Schedule VSTACK. Uncheck to also write promoted 2026 rows into PRF_Outbound_Feed (applies to both manual & auto sync)."
                    >
                      <input
                        type="checkbox"
                        checked={excludeMigratedOutbound}
                        onChange={(e) => {
                          const nextVal = e.target.checked;
                          setExcludeMigratedOutbound(nextVal);
                          setPrfOutboundExcludeMigratedPref(nextVal);
                        }}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      Fresh 2027 Only
                    </label>

                    <button
                      type="button"
                      onClick={() => void handleSyncOutboundFeed()}
                      disabled={isSyncingPrfOutbound}
                      className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                      title="Refreshes live data and writes PRF_Outbound_Feed (26-col IR_RFPReq schema) in Utility Bill V2027 so PRF Schedule updates itself via IMPORTRANGE"
                    >
                      <ArrowRightLeft className={`h-3.5 w-3.5 ${isSyncingPrfOutbound || outboundSyncStatus.state === 'syncing' ? 'animate-spin' : ''}`} />
                      {isSyncingPrfOutbound || outboundSyncStatus.state === 'syncing'
                        ? 'Syncing Outbound…'
                        : 'Sync Outbound Feed'}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={handleExportOnlineCsv}
                  disabled={sortedOnlineRows.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </button>
              </div>
            </div>
            ) : isLeftPaneCollapsed ? (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setIsLeftPaneCollapsed(false)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  <PanelLeftOpen className="h-3.5 w-3.5 text-blue-700" />
                  Show Un-RFP&apos;d SOAs ({visibleLeftSoas.length})
                </button>
              </div>
            ) : null}

            {/* Row 2: Quick Filters (Left) + Temp Sort & Search (Right) */}
            <div className={`flex flex-wrap items-center justify-between gap-2.5 ${!experimentalMode ? 'border-t border-slate-200/70 pt-2' : ''}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRightQuickFilter('all')}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    rightQuickFilter === 'all'
                      ? 'border-blue-700 bg-blue-700 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  All ({rightFilterCounts.total})
                </button>
                <button
                  type="button"
                  onClick={() => setRightQuickFilter('urgent')}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    rightQuickFilter === 'urgent'
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Due ≤ 3d / Overdue ({rightFilterCounts.urgent})
                </button>
                <button
                  type="button"
                  onClick={() => setRightQuickFilter('overridden')}
                  className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                    rightQuickFilter === 'overridden'
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Overridden ({rightFilterCounts.overridden})
                </button>
                {rightFilterCounts.inactive > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowInactiveOnlineRows((v) => !v)}
                    title="Show or hide rows already Moved to Cheque or Cancelled"
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors tabular-nums whitespace-nowrap ${
                      showInactiveOnlineRows
                        ? 'border-amber-600 bg-amber-50 text-amber-800'
                        : 'border-slate-300 bg-white text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    {showInactiveOnlineRows ? 'Hide' : 'Show'} Moved/Cancelled ({rightFilterCounts.inactive})
                  </button>
                )}
                <span className="mx-0.5 h-3.5 w-px bg-slate-300" aria-hidden="true" />
                {(
                  [
                    ['all', 'All Origins'],
                    ['fresh', 'Fresh 2027'],
                    ['migrated', 'Migrated'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setOriginFilter(k)}
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      originFilter === k
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Quick Sort by Date Added (Newest / Oldest) */}
                <button
                  type="button"
                  onClick={handleToggleDateAddedSort}
                  title="Sort added SOAs by Date Added (click to cycle Newest → Oldest → Default)"
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    isSortingByDateAdded
                      ? 'border-blue-700 bg-blue-50 text-blue-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {isSortingByDateAdded ? (
                    tempSortDir === 'desc' ? (
                      <ArrowDown className="h-3.5 w-3.5 text-blue-700" />
                    ) : (
                      <ArrowUp className="h-3.5 w-3.5 text-blue-700" />
                    )
                  ) : (
                    <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                  )}
                  Date Added
                  {isSortingByDateAdded && (
                    <span className="text-[10px] font-semibold">
                      ({tempSortDir === 'desc' ? 'Newest' : 'Oldest'})
                    </span>
                  )}
                </button>

                {/* Temporary In-Memory Sorter */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
                    Temp Sort:
                  </span>
                  <select
                    aria-label="Temporary sort column"
                    value={tempSortKey}
                    onChange={(e) => {
                      const nextKey = e.target.value;
                      setTempSortKey(nextKey);
                      setTempSortDir(
                        nextKey === SORT_DATE_ADDED || isDateAddedColumnHeader(nextKey)
                          ? 'desc'
                          : 'asc'
                      );
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="">Sheet Order (Default)</option>
                    {!dateAddedRightHeader && (
                      <option value={SORT_DATE_ADDED}>Date Added</option>
                    )}
                    {visibleRightHeaders.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                  {tempSortKey && (
                    <>
                      <button
                        type="button"
                        onClick={() => setTempSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                        title="Toggle temporary sort direction"
                        aria-label="Toggle temporary sort direction"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                      >
                        {tempSortDir === 'asc' ? (
                          <ArrowUp className="h-3.5 w-3.5 text-blue-700" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5 text-blue-700" />
                        )}
                        {isSortingByDateAdded
                          ? tempSortDir === 'desc'
                            ? 'Newest'
                            : 'Oldest'
                          : tempSortDir === 'asc'
                          ? 'Asc'
                          : 'Desc'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTempSortKey('');
                          setTempSortDir('asc');
                        }}
                        title="Reset temporary sort"
                        aria-label="Reset temporary sort"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 whitespace-nowrap"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    </>
                  )}
                </div>

                <div className="relative w-full sm:w-56">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={rightSearch}
                    onChange={(e) => setRightSearch(e.target.value)}
                    onPaste={(e) => {
                      const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                      if (normalized) {
                        e.preventDefault();
                        setRightSearch(normalized);
                      }
                    }}
                    title={SMART_SEARCH_TOOLTIP}
                    placeholder="Filter Online_Payment rows (smart search)..."
                    aria-label="Filter Online_Payment rows"
                    className="w-full rounded-md border border-slate-300 bg-white py-1 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                  />
                  {rightSearch && (
                    <button
                      type="button"
                      onClick={() => setRightSearch('')}
                      aria-label="Clear Online_Payment search"
                      className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {isLoading && !snapshot ? (
              <div className="space-y-2.5 p-5">
                <div className="h-9 animate-pulse rounded bg-slate-100" />
                <div className="h-9 animate-pulse rounded bg-slate-100" />
                <div className="h-9 animate-pulse rounded bg-slate-100" />
              </div>
            ) : sortedOnlineRows.length === 0 ? (
              <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-8 text-center">
                <p className="font-display text-sm font-semibold text-slate-900">
                  {rightQuery ? 'No matching Online Payment rows' : 'Online Payment list is empty'}
                </p>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                  {rightQuery
                    ? 'Clear the filter to view all queued Online_Payment records.'
                    : 'Select one or more un-RFP’d SOAs on the left pane and click Add or Add Selected to populate Online_Payment.'}
                </p>
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-20 border-b border-slate-200 bg-slate-50">
                  <tr>
                    {visibleRightHeaders.map((header, colIdx) => {
                      const isSorted = tempSortKey === header;
                      const isMoney = isMoneyColumnHeader(header);
                      const isFirstCol = colIdx === 0;
                      return (
                        <th
                          key={header}
                          className={`px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap ${
                            isMoney ? 'text-right' : 'text-left'
                          } ${
                            isFirstCol
                              ? 'sticky left-0 z-20 bg-slate-50 shadow-[1px_0_0_0_rgba(226,232,240,1)]'
                              : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleCycleHeaderSort(header)}
                            title={`Temporarily sort by ${header}`}
                            className={`inline-flex items-center gap-1 hover:text-slate-950 ${
                              isMoney ? 'flex-row-reverse' : ''
                            } ${isSorted ? 'text-blue-700' : ''}`}
                          >
                            <span>{header}</span>
                            {isSorted ? (
                              tempSortDir === 'asc' ? (
                                <ArrowUp className="h-3 w-3 shrink-0" />
                              ) : (
                                <ArrowDown className="h-3 w-3 shrink-0" />
                              )
                            ) : (
                              <ArrowUpDown className="h-3 w-3 shrink-0 opacity-40" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                    <th className="sticky right-0 z-20 bg-slate-50 px-3.5 py-2.5 text-right text-[11px] font-semibold text-slate-600 shadow-[-1px_0_0_0_rgba(226,232,240,1)] whitespace-nowrap">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {(experimentalMode
                    ? sortedOnlineRows.slice(
                        (Math.min(expPage, Math.max(1, Math.ceil(sortedOnlineRows.length / expPageSize))) - 1) *
                          expPageSize,
                        Math.min(expPage, Math.max(1, Math.ceil(sortedOnlineRows.length / expPageSize))) *
                          expPageSize
                      )
                    : sortedOnlineRows
                  ).map((row, idx) => {
                    const origSoa = findOriginalSoaForOnlineRow(row);
                    const isTotalOverridden = Boolean(
                      origSoa && moneyDiffers(row.totalDue, origSoa.totalDue)
                    );
                    const isDueDateOverridden = Boolean(
                      origSoa && dateDiffers(row.dueDate, origSoa.dueDate)
                    );
                    const hasAnyOverride = isTotalOverridden || isDueDateOverridden;
                    const urgency = rowIsUrgent(row) ? getDueDateUrgency(row.dueDate) : null;
                    const rowBaInfo = computeBeforeAfterDueInfo({
                      amountBeforeDue: row.amountBeforeDue || origSoa?.amountBeforeDue,
                      totalDue: origSoa?.totalDue || row.totalDue,
                      dueDate: row.dueDate || origSoa?.dueDate,
                    });
                    const rowIsUnpaidOnline = !/paid|liquidated|rfp|cancel|moved/i.test(
                      row.status || ''
                    );
                    const rowNum = parseMoneyNumber(row.totalDue);
                    const isQueuedAtBeforeDue = Boolean(
                      rowBaInfo.hasPositiveDiff &&
                        rowNum !== null &&
                        rowBaInfo.amountBeforeDue !== null &&
                        Math.abs(rowNum - rowBaInfo.amountBeforeDue) <= 0.05
                    );
                    const isPastDueAtBeforeDue =
                      rowIsUnpaidOnline && isQueuedAtBeforeDue && rowBaInfo.isPastDue;
                    const rowFeePk = `${normalizeAccountKey(row.accountNo)}|${normalizeYearValue(row.year)}|${normalizeMonthName(row.month).toLowerCase()}`;
                    const matchedDeskFees = deskFeeSoasByPeriodAcct.get(rowFeePk) || [];

                    return (
                      <tr key={`op-${row.rowIndex}-${idx}`} className="group hover:bg-slate-50">
                        {visibleRightHeaders.map((header, colIdx) => {
                          const rawVal = (row.cells[header] || '').trim();
                          const isLinkCol = isLinkColumnHeader(header);
                          const isMoneyCol = isMoneyColumnHeader(header);
                          const isMonoCol = isMonoColumnHeader(header);
                          const isFirstAccountCol = colIdx === 0;

                          if (isLinkCol && /^https?:\/\//i.test(rawVal)) {
                            return (
                              <td key={header} className="px-3.5 py-2.5 whitespace-nowrap">
                                <a
                                  href={rawVal}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                                >
                                  View
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              </td>
                            );
                          }

                          if (isMoneyCol && rawVal) {
                            const formatted = formatPesoDisplay(rawVal);
                            const isOverriddenTotalCell =
                              isTotalOverridden && /total/i.test(header);
                            return (
                              <td
                                key={header}
                                title={
                                  isPastDueAtBeforeDue && /total/i.test(header)
                                    ? `Past Due! Queued at Before Due (${formatPesoDisplay(row.totalDue)}), After Due is ${formatPesoDisplay(rowBaInfo.amountAfterDue ?? 0)} (+${formatPesoDisplay(rowBaInfo.difference)})`
                                    : isOverriddenTotalCell
                                    ? `Original SOA Total Due: ${formatPesoDisplay(origSoa?.totalDue)}`
                                    : undefined
                                }
                                className={`px-3.5 py-2.5 text-right font-mono font-medium tabular-nums whitespace-nowrap ${
                                  isPastDueAtBeforeDue && /total/i.test(header)
                                    ? 'text-red-700 font-semibold'
                                    : isOverriddenTotalCell
                                    ? 'text-amber-800'
                                    : 'text-slate-900'
                                }`}
                              >
                                {formatted !== '—' ? formatted : rawVal}
                              </td>
                            );
                          }

                          const isDueCol = /due\s*date/i.test(header);
                          const isDateCol = isDueCol || /date\s*added|added\s*date|submitted/i.test(header);
                          const displayCellVal = isDateCol ? formatDisplayDate(rawVal) || rawVal : rawVal;
                          const isOverriddenDueCell = isDueDateOverridden && isDueCol;

                          return (
                            <td
                              key={header}
                              title={
                                isOverriddenDueCell
                                  ? `Original SOA Due Date: ${formatDisplayDate(origSoa?.dueDate) || '—'}`
                                  : undefined
                              }
                              className={`px-3.5 py-2.5 whitespace-nowrap ${
                                isFirstAccountCol
                                  ? 'sticky left-0 z-10 bg-white font-mono font-semibold text-slate-900 shadow-[1px_0_0_0_rgba(241,245,249,1)] group-hover:bg-slate-50 tabular-nums'
                                  : isOverriddenDueCell
                                  ? 'font-mono font-medium text-amber-800 tabular-nums'
                                  : isMonoCol
                                  ? 'font-mono text-slate-800 tabular-nums'
                                  : 'text-slate-700'
                              }`}
                            >
                              {isFirstAccountCol ? (
                                <div className="space-y-1">
                                <div className="flex items-center gap-1.5">
                                  <span>{rawVal || '—'}</span>
                                  {isMigratedSoaId(row.soaId) && (
                                    <span
                                      title="Promoted from Migrated_Bills_2026 (rollback available in 2026 Cutover)"
                                      className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-700"
                                    >
                                      Migrated
                                    </span>
                                  )}
                                  {isPastDueAtBeforeDue ? (
                                    <span
                                      title={`Queued at Before Due (${formatPesoDisplay(row.totalDue)}) but now Past Due — After Due is ${formatPesoDisplay(rowBaInfo.amountAfterDue ?? 0)} (+${formatPesoDisplay(rowBaInfo.difference)}). Click Edit to switch to After Due.`}
                                      className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-red-700"
                                    >
                                      Past Due (+{formatPesoDisplay(rowBaInfo.difference)})
                                    </span>
                                  ) : isQueuedAtBeforeDue && rowIsUnpaidOnline ? (
                                    <span
                                      title={`Queued at Before Due — saving ${formatPesoDisplay(rowBaInfo.difference)} vs After Due (${formatPesoDisplay(rowBaInfo.amountAfterDue ?? 0)})`}
                                      className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-700"
                                    >
                                      Before Due (-{formatPesoDisplay(rowBaInfo.difference)})
                                    </span>
                                  ) : hasAnyOverride ? (
                                    <span
                                      title={`Overridden from SOA (Due: ${formatDisplayDate(origSoa?.dueDate) || '—'}, Total: ${formatPesoDisplay(origSoa?.totalDue)})`}
                                      className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-800"
                                    >
                                      Overridden
                                    </span>
                                  ) : null}
                                </div>
                                {matchedDeskFees.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {matchedDeskFees.map((f) => (
                                      <button
                                        key={f.soaId}
                                        type="button"
                                        onClick={() => {
                                          if (canViewLosses) {
                                            setLossesInitialSearch(row.accountNo || f.soaId);
                                            setActiveViewTab('losses');
                                          }
                                        }}
                                        title={`Paid Online Add-On Charge (${f.soaId})${canViewLosses ? ' — click to open in Losses tab' : ''}`}
                                        className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-sans text-[9.5px] font-semibold text-sky-800 hover:bg-sky-100"
                                      >
                                        +{f.type}: {formatPesoDisplay(f.amount)}
                                      </button>
                                    ))}
                                  </div>
                                )}
                                </div>
                              ) : isDueCol && urgency ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <span>{displayCellVal || '—'}</span>
                                  <span
                                    className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-medium ${
                                      urgency.kind === 'overdue'
                                        ? 'border border-red-200 bg-red-50 text-red-700'
                                        : 'border border-amber-300 bg-amber-50 text-amber-800'
                                    }`}
                                  >
                                    {urgency.label}
                                  </span>
                                </div>
                              ) : (
                                displayCellVal || '—'
                              )}
                            </td>
                          );
                        })}
                        <td className="sticky right-0 z-10 bg-white px-3.5 py-2.5 text-right shadow-[-1px_0_0_0_rgba(241,245,249,1)] group-hover:bg-slate-50 whitespace-nowrap">
                          {canQueue ? (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {!isMovedToChequeStatus(row.status) &&
                                !/liquidated|cancel/i.test(row.status || '') && (
                                  <button
                                    type="button"
                                    onClick={() => requestMoveOnlineRowToCheque(row)}
                                    title="Move this online payment back to Regular Cheque processing"
                                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-amber-500 hover:text-amber-800"
                                  >
                                    <ArrowRightLeft className="h-3 w-3" />
                                    Switch to Cheque
                                  </button>
                                )}
                              <button
                                type="button"
                                onClick={() =>
                                  setLedgerTarget({
                                    accountNo: row.accountNo,
                                    developer: row.developer,
                                    biller: row.payee,
                                    year: row.year || undefined,
                                    highlightMonth: row.month || undefined,
                                  })
                                }
                                title="Open Account Ledger (Printable View)"
                                className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-100"
                              >
                                <BookOpen className="h-3 w-3" />
                                Ledger
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditOnlineModal(row)}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-800 transition-colors hover:border-blue-700 hover:text-blue-700"
                              >
                                <Pencil className="h-3 w-3" />
                                Edit
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">View only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          {experimentalMode && sortedOnlineRows.length > 0 && (() => {
            const totalPages = Math.max(1, Math.ceil(sortedOnlineRows.length / expPageSize));
            const safePage = Math.min(expPage, totalPages);
            const startIdx = (safePage - 1) * expPageSize + 1;
            const endIdx = Math.min(sortedOnlineRows.length, safePage * expPageSize);
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600 shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <div className="tabular-nums">
                  Showing <span className="font-semibold text-slate-900 dark:text-slate-100">{startIdx}–{endIdx}</span> of{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{sortedOnlineRows.length}</span> rows
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px]">
                    <span>Rows</span>
                    <select
                      value={expPageSize}
                      onChange={(e) => {
                        setExpPageSize(Number(e.target.value));
                        setExpPage(1);
                      }}
                      className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </label>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setExpPage(safePage - 1)}
                      className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </button>
                    <span className="px-2 font-mono text-[11px] font-semibold tabular-nums">
                      {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setExpPage(safePage + 1)}
                      className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
        </section>
      </div>
      )}

      {/* INSPECT DETAIL & SCANNED BILL POPUP MODAL (z-40 so ConfirmModal z-50 stacks cleanly above) */}
      {inspectedSoa && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspect-soa-modal-title"
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-3 sm:p-5"
          onClick={() => {
            setInspectedSoa(null);
            setInspectError(null);
          }}
        >
          <div
            className="flex h-[88vh] max-h-[840px] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 py-3.5 shrink-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <h2
                    id="inspect-soa-modal-title"
                    className="font-display text-base font-semibold tracking-tight text-slate-900"
                  >
                    Inspect SOA Before Posting
                  </h2>
                  <span className="font-mono text-xs font-medium text-slate-500">
                    {inspectedSoa.soaId}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    SOA Row #{inspectedSoa.rowIndex}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  {inspectedSoa.payee || 'Unassigned Payee'} ·{' '}
                  <span className="font-mono text-slate-700">{inspectedSoa.accountNo}</span> ·{' '}
                  {inspectedSoa.month} {inspectedSoa.year} ({inspectedSoa.type})
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {inspectedSoaIndex !== -1 && visibleLeftSoas.length > 1 && (
                  <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs">
                    <button
                      type="button"
                      disabled={inspectedSoaIndex <= 0}
                      onClick={() => openInspectModal(visibleLeftSoas[inspectedSoaIndex - 1])}
                      aria-label="Previous SOA"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </button>
                    <span className="px-1 font-mono text-[11px] text-slate-500 tabular-nums">
                      {inspectedSoaIndex + 1}/{visibleLeftSoas.length}
                    </span>
                    <button
                      type="button"
                      disabled={inspectedSoaIndex >= visibleLeftSoas.length - 1}
                      onClick={() => openInspectModal(visibleLeftSoas[inspectedSoaIndex + 1])}
                      aria-label="Next SOA"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setInspectedSoa(null);
                    setInspectError(null);
                  }}
                  aria-label="Close inspection popup"
                  className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Modal Split Body: Left = Structured Details, Right = Linked Scanned Bill */}
            <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[430px_minmax(0,1fr)]">
              {/* Left Detail Column */}
              <div className="overflow-y-auto border-b border-slate-200 bg-white lg:border-r lg:border-b-0">
                {/* Financial Summary Strip */}
                {(() => {
                  const effectiveTotal = inspectedSoa.isInOnlinePayment
                    ? inspectedSoa.totalDue
                    : inspectOverrides.totalDue;
                  const effectiveDue = inspectedSoa.isInOnlinePayment
                    ? inspectedSoa.dueDate
                    : inspectOverrides.dueDate;
                  const totalModified =
                    !inspectedSoa.isInOnlinePayment &&
                    moneyDiffers(inspectOverrides.totalDue, inspectedSoa.totalDue);
                  const dueModified =
                    !inspectedSoa.isInOnlinePayment &&
                    dateDiffers(inspectOverrides.dueDate, inspectedSoa.dueDate);

                  return (
                    <div className="grid grid-cols-2 gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-3.5">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="text-[11px] font-medium text-slate-500">Total Due</p>
                          {totalModified && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                              Overridden
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                          {formatPesoDisplay(effectiveTotal)}
                        </p>
                        {totalModified && (
                          <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                            Orig: {formatPesoDisplay(inspectedSoa.totalDue)}
                          </p>
                        )}
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="text-[11px] font-medium text-slate-500">Due Date</p>
                          {dueModified && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                              Overridden
                            </span>
                          )}
                        </div>
                        <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                          {effectiveDue || '—'}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Pay Type:{' '}
                          <span
                            className={
                              isOnlinePayMethod(
                                inspectedSoa.isInOnlinePayment
                                  ? inspectedSoa.recommendedPayType
                                  : inspectOverrides.payType
                              )
                                ? 'font-medium text-emerald-700'
                                : 'font-medium text-slate-700'
                            }
                          >
                            {(inspectedSoa.isInOnlinePayment
                              ? inspectedSoa.recommendedPayType
                              : inspectOverrides.payType) || 'Unassigned'}
                          </span>
                        </p>
                      </div>
                    </div>
                  );
                })()}

                {/* Non-Destructive Online Payment Override Card */}
                {!inspectedSoa.isInOnlinePayment && (
                  <div className="border-b border-slate-200 bg-amber-50/40 px-5 py-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-800">
                        Online Payment Overrides
                      </h3>
                      {(moneyDiffers(inspectOverrides.totalDue, inspectedSoa.totalDue) ||
                        dateDiffers(inspectOverrides.dueDate, inspectedSoa.dueDate) ||
                        moneyDiffers(
                          inspectOverrides.amountBeforeDue,
                          inspectedSoa.amountBeforeDue
                        ) ||
                        inspectOverrides.payType.trim() !==
                          (inspectedSoa.recommendedPayType || 'Online')) && (
                        <button
                          type="button"
                          onClick={() => {
                            setInspectOverrides({
                              totalDue: inspectedSoa.totalDue,
                              dueDate:
                                parseSheetDateToIso(inspectedSoa.dueDate) || inspectedSoa.dueDate,
                              amountBeforeDue: inspectedSoa.amountBeforeDue,
                              payType: inspectedSoa.recommendedPayType || 'Online',
                              status: 'Pending',
                            });
                            setInspectError(null);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reset to Original
                        </button>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-600">
                      Customize <span className="font-medium text-slate-800">Total Amount</span> or{' '}
                      <span className="font-medium text-slate-800">Due Date</span> for{' '}
                      <span className="font-mono">Online_Payment</span> only. Original SOA record
                      will not be changed.
                    </p>

                    {inspectError && (
                      <div
                        role="alert"
                        className="mt-2 rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-medium text-red-800"
                      >
                        {inspectError}
                      </div>
                    )}

                    {(() => {
                      const inspectBa = computeBeforeAfterDueInfo({
                        amountBeforeDue:
                          inspectOverrides.amountBeforeDue || inspectedSoa.amountBeforeDue,
                        totalDue: inspectedSoa.totalDue,
                        dueDate: inspectOverrides.dueDate || inspectedSoa.dueDate,
                      });
                      if (!inspectBa.hasPositiveDiff) return null;
                      const currentVal = parseMoneyNumber(inspectOverrides.totalDue);
                      const isUsingBefore =
                        currentVal !== null &&
                        inspectBa.amountBeforeDue !== null &&
                        Math.abs(currentVal - inspectBa.amountBeforeDue) <= 0.05;
                      const isUsingAfter =
                        currentVal !== null &&
                        inspectBa.amountAfterDue !== null &&
                        Math.abs(currentVal - inspectBa.amountAfterDue) <= 0.05;
                      return (
                        <div
                          className={`mt-2.5 rounded-md border px-2.5 py-2 text-[11px] ${
                            inspectBa.isPastDue
                              ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                              : 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold">
                              Before/After Due Diff: +{formatPesoDisplay(inspectBa.difference)}
                              {inspectBa.percentDiff !== null && (
                                <span className="ml-1 font-mono text-[10px] opacity-80">
                                  (+{inspectBa.percentDiff.toFixed(1)}%)
                                </span>
                              )}
                            </span>
                            <span className="font-mono text-[10px] font-semibold">
                              {inspectBa.isPastDue ? 'Past Due · Auto: After Due' : 'On Time · Auto: Before Due'}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (inspectBa.amountBeforeDue !== null) {
                                  setInspectOverrides((prev) => ({
                                    ...prev,
                                    totalDue: inspectBa.amountBeforeDue!.toFixed(2),
                                  }));
                                  setInspectError(null);
                                }
                              }}
                              className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                                isUsingBefore
                                  ? 'border-emerald-700 bg-emerald-700 text-white'
                                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Before Due ({formatPesoDisplay(inspectBa.amountBeforeDue ?? 0)})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (inspectBa.amountAfterDue !== null) {
                                  setInspectOverrides((prev) => ({
                                    ...prev,
                                    totalDue: inspectBa.amountAfterDue!.toFixed(2),
                                  }));
                                  setInspectError(null);
                                }
                              }}
                              className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                                isUsingAfter
                                  ? 'border-amber-700 bg-amber-700 text-white'
                                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              After Due ({formatPesoDisplay(inspectBa.amountAfterDue ?? 0)})
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div>
                        <div className="flex items-center justify-between gap-1">
                          <label
                            htmlFor="inspect-override-total"
                            className="block text-[11px] font-medium text-slate-700"
                          >
                            Total Amount (₱)
                          </label>
                          {inspectedSoa.amountBeforeDue && (
                            <button
                              type="button"
                              onClick={() => {
                                setInspectOverrides((prev) => ({
                                  ...prev,
                                  totalDue: inspectedSoa.amountBeforeDue,
                                }));
                                setInspectError(null);
                              }}
                              className="text-[10px] font-medium text-blue-700 hover:underline"
                            >
                              Use Before Due
                            </button>
                          )}
                        </div>
                        <input
                          id="inspect-override-total"
                          type="text"
                          inputMode="decimal"
                          value={inspectOverrides.totalDue}
                          onChange={(e) => {
                            setInspectOverrides((prev) => ({ ...prev, totalDue: e.target.value }));
                            setInspectError(null);
                          }}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          Original SOA: {formatPesoDisplay(inspectedSoa.totalDue)}
                        </p>
                      </div>

                      <div>
                        <label
                          htmlFor="inspect-override-due"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          Due Date
                        </label>
                        <NumericDateInput
                          id="inspect-override-due"
                          value={
                            parseSheetDateToIso(inspectOverrides.dueDate) ||
                            inspectOverrides.dueDate
                          }
                          onChange={(val) => {
                            setInspectOverrides((prev) => ({ ...prev, dueDate: val }));
                            setInspectError(null);
                          }}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          Original SOA: {formatDisplayDate(inspectedSoa.dueDate) || '—'}
                        </p>
                      </div>

                      <div>
                        <label
                          htmlFor="inspect-override-before-due"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          Amount Before Due (₱)
                        </label>
                        <input
                          id="inspect-override-before-due"
                          type="text"
                          inputMode="decimal"
                          value={inspectOverrides.amountBeforeDue}
                          onChange={(e) => {
                            setInspectOverrides((prev) => ({
                              ...prev,
                              amountBeforeDue: e.target.value,
                            }));
                            setInspectError(null);
                          }}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="inspect-override-paytype"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          Pay Type
                        </label>
                        <input
                          id="inspect-override-paytype"
                          type="text"
                          list="ubpp-online-paytype-list"
                          value={inspectOverrides.payType}
                          onChange={(e) => {
                            setInspectOverrides((prev) => ({ ...prev, payType: e.target.value }));
                            setInspectError(null);
                          }}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {/* Multi-Month Coverage & Target Billing Month/Year Override (handles misfiled earlier-month scans & 3+ month spans) */}
                      <div className="sm:col-span-2 rounded-lg border border-blue-200/80 bg-blue-50/60 p-2.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-blue-900">
                            Target Period &amp; Multi-Month Coverage (PRF Helper)
                          </span>
                          {inspectedAccountContext.siblingUnpaidSoas.length >= 2 && (
                            <button
                              type="button"
                              onClick={handleConsolidateMultiMonth}
                              className="rounded border border-blue-600 bg-blue-700 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-blue-800"
                            >
                              Consolidate {inspectedAccountContext.siblingUnpaidSoas.length} Unpaid Months (Latest Due)
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            value={inspectTargetMonth}
                            onChange={(e) => setInspectTargetMonth(e.target.value)}
                            aria-label="Target Billing Month"
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                          >
                            {SOA_MONTH_OPTIONS.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={inspectTargetYear}
                            onChange={(e) => setInspectTargetYear(e.target.value)}
                            placeholder="Year (e.g., 2026)"
                            aria-label="Target Billing Year"
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900"
                          />
                        </div>
                        <input
                          type="text"
                          value={inspectCoveredPeriods}
                          onChange={(e) => setInspectCoveredPeriods(e.target.value)}
                          placeholder="Covered months (e.g., September 2026, October 2026, November 2026)"
                          className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-800"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Account & Payee Metadata */}
                <div className="divide-y divide-slate-100 px-5 py-2">
                  <div className="py-3">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Account &amp; Payee
                    </h3>
                    <dl className="mt-2.5 space-y-2 text-xs">
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Payee / Biller</dt>
                        <dd className="text-right font-medium text-slate-900">
                          {inspectedSoa.payee || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Account No</dt>
                        <dd className="text-right font-mono font-semibold text-slate-900">
                          {inspectedSoa.accountNo || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Developer</dt>
                        <dd className="text-right font-medium text-slate-800">
                          {inspectedSoa.developer || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Billing Period</dt>
                        <dd className="text-right font-medium text-slate-900 tabular-nums">
                          {[inspectedSoa.month, inspectedSoa.year].filter(Boolean).join(' ') || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Transaction Type</dt>
                        <dd className="text-right font-medium text-slate-800">
                          {inspectedSoa.type || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">SOA ID</dt>
                        <dd className="text-right font-mono text-slate-700">
                          {inspectedSoa.soaId || '—'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Billing Cycle & Dates */}
                  <div className="py-3">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Billing Dates &amp; Usage
                    </h3>
                    <dl className="mt-2.5 space-y-2 text-xs">
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Cycle From</dt>
                        <dd className="text-right font-mono text-slate-800 tabular-nums">
                          {inspectedSoa.from || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Cycle To</dt>
                        <dd className="text-right font-mono text-slate-800 tabular-nums">
                          {inspectedSoa.to || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Due Date</dt>
                        <dd className="text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {inspectedSoa.dueDate || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Grace Period</dt>
                        <dd className="text-right font-mono text-slate-700 tabular-nums">
                          {formatDisplayDate(inspectedSoa.gracePeriod) || '—'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Consumption</dt>
                        <dd className="text-right font-mono text-slate-800 tabular-nums">
                          {inspectedSoa.consumption || '—'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Amounts Breakdown */}
                  <div className="py-3">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Amount Breakdown
                    </h3>
                    <dl className="mt-2.5 space-y-2 text-xs">
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Arrear</dt>
                        <dd className="text-right font-mono text-slate-800 tabular-nums">
                          {formatPesoDisplay(inspectedSoa.arrear)}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Current Due</dt>
                        <dd className="text-right font-mono text-slate-800 tabular-nums">
                          {formatPesoDisplay(inspectedSoa.currentDue)}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Amount Before Due</dt>
                        <dd className="text-right font-mono text-slate-800 tabular-nums">
                          {formatPesoDisplay(inspectedSoa.amountBeforeDue)}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4 border-t border-slate-100 pt-2">
                        <dt className="font-semibold text-slate-900 shrink-0">Total Due</dt>
                        <dd className="text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {formatPesoDisplay(inspectedSoa.totalDue)}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Posting Eligibility */}
                  <div className="py-3">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Posting Status
                    </h3>
                    <dl className="mt-2.5 space-y-2 text-xs">
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">RFP Tag</dt>
                        <dd className="text-right font-medium text-slate-800">
                          {inspectedSoa.hasRfp ? inspectedSoa.matchedRfpRef || 'Tagged' : 'None (Eligible)'}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-4">
                        <dt className="text-slate-500 shrink-0">Online_Payment</dt>
                        <dd
                          className={`text-right font-medium ${
                            inspectedSoa.isInOnlinePayment ? 'text-emerald-700' : 'text-slate-700'
                          }`}
                        >
                          {inspectedSoa.isInOnlinePayment ? 'Already Posted' : 'Not Yet Posted'}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </div>

              {/* Right Column: Latest Actual Attachment Viewer + Filed Scans Switcher */}
              <div className="min-h-[340px] min-w-0 bg-slate-50 flex flex-col">
                {inspectedAccountContext.attachments.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white px-3 py-2 text-[11px]">
                    <span className="font-semibold text-slate-600 mr-1">
                      Filed Scans ({inspectedAccountContext.attachments.length}):
                    </span>
                    {inspectedAccountContext.attachments.map((att, idx) => (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => setInspectSelectedAttachmentIdx(idx)}
                        className={`rounded-full border px-2 py-0.5 font-medium transition-colors ${
                          inspectSelectedAttachmentIdx === idx
                            ? 'border-blue-700 bg-blue-700 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {att.label}
                        {att.isLatest ? ' (Latest)' : ''}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex-1 min-h-[300px]">
                  <ScannedBillViewer
                    link={
                      inspectedAccountContext.attachments[inspectSelectedAttachmentIdx]?.link ||
                      inspectedSoa.link
                    }
                    title={`${inspectedSoa.accountNo} — ${inspectedSoa.payee || inspectedSoa.type}`}
                    subtitle={
                      inspectedAccountContext.attachments[inspectSelectedAttachmentIdx]
                        ? `${inspectedAccountContext.attachments[inspectSelectedAttachmentIdx].label}${
                            inspectedAccountContext.attachments[inspectSelectedAttachmentIdx].isLatest
                              ? ' · Latest Filed Attachment'
                              : ''
                          }`
                        : `${inspectedSoa.month} ${inspectedSoa.year} · ${inspectedSoa.soaId}`
                    }
                  />
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
              <p className="text-xs text-slate-500">
                Verify billing dates, payee, and scanned amount before posting to{' '}
                <span className="font-mono text-slate-700">Online_Payment</span>.
              </p>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setInspectedSoa(null);
                    setInspectError(null);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap"
                >
                  Close
                </button>

                {inspectedSoa.isInOnlinePayment ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-xs font-medium text-emerald-800 whitespace-nowrap">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Already in Online_Payment
                  </span>
                ) : canQueue ? (
                  <button
                    type="button"
                    onClick={handleConfirmAddFromInspect}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add to Online Payment
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* POST-POSTING ONLINE PAYMENT OVERWRITE MODAL (z-40 so ConfirmModal z-50 stacks above) */}
      {editingOnlineRow && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-online-payment-title"
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-3 sm:p-5"
          onClick={() => {
            setEditingOnlineRow(null);
            setEditOnlineError(null);
          }}
        >
          <div
            className="flex h-[88vh] max-h-[840px] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 py-3.5 shrink-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <h2
                    id="edit-online-payment-title"
                    className="font-display text-base font-semibold tracking-tight text-slate-900"
                  >
                    Overwrite Online Payment Details
                  </h2>
                  <span className="font-mono text-xs font-medium text-slate-500">
                    {editingOnlineRow.soaId}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    Online_Payment Row #{editingOnlineRow.rowIndex}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  {editingOnlineRow.payee || 'Unassigned Payee'} ·{' '}
                  <span className="font-mono text-slate-700">{editingOnlineRow.accountNo}</span> ·{' '}
                  {editingOnlineRow.month} {editingOnlineRow.year}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {editingOnlineRowIndex !== -1 && sortedOnlineRows.length > 1 && (
                  <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs">
                    <button
                      type="button"
                      disabled={editingOnlineRowIndex <= 0}
                      onClick={() => openEditOnlineModal(sortedOnlineRows[editingOnlineRowIndex - 1])}
                      aria-label="Previous Online Payment row"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </button>
                    <span className="px-1 font-mono text-[11px] text-slate-500 tabular-nums">
                      {editingOnlineRowIndex + 1}/{sortedOnlineRows.length}
                    </span>
                    <button
                      type="button"
                      disabled={editingOnlineRowIndex >= sortedOnlineRows.length - 1}
                      onClick={() => openEditOnlineModal(sortedOnlineRows[editingOnlineRowIndex + 1])}
                      aria-label="Next Online Payment row"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setEditingOnlineRow(null);
                    setEditOnlineError(null);
                  }}
                  aria-label="Close overwrite modal"
                  className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Modal Split Body */}
            <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[430px_minmax(0,1fr)]">
              <div className="overflow-y-auto border-b border-slate-200 bg-white p-5 lg:border-r lg:border-b-0">
                <div className="rounded-md border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-950">
                  Edits update <span className="font-semibold">ONLY</span> row #
                  {editingOnlineRow.rowIndex} of{' '}
                  <span className="font-mono font-semibold">Online_Payment</span>. The original{' '}
                  <span className="font-mono font-semibold">SOA</span> record remains unchanged.
                </div>

                {editOnlineError && (
                  <div
                    role="alert"
                    className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
                  >
                    {editOnlineError}
                  </div>
                )}

                <div className="mt-4 space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Editable Payment Fields
                    </h3>
                    {matchedOriginalSoaForEdit && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditOnlineForm((prev) => ({
                            ...prev,
                            totalDue: matchedOriginalSoaForEdit.totalDue,
                            dueDate:
                              parseSheetDateToIso(matchedOriginalSoaForEdit.dueDate) ||
                              matchedOriginalSoaForEdit.dueDate,
                            amountBeforeDue: matchedOriginalSoaForEdit.amountBeforeDue,
                            payType:
                              matchedOriginalSoaForEdit.recommendedPayType || prev.payType,
                          }));
                          setEditOnlineError(null);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset to Original SOA
                      </button>
                    )}
                  </div>

                  {/* Total Amount / Total Due */}
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="edit-online-total"
                        className="block text-xs font-medium text-slate-700"
                      >
                        Total Amount / Total Due (₱) <span className="text-red-600">*</span>
                      </label>
                      {(editingOnlineRow.amountBeforeDue ||
                        matchedOriginalSoaForEdit?.amountBeforeDue) && (
                        <button
                          type="button"
                          onClick={() => {
                            const val =
                              editOnlineForm.amountBeforeDue ||
                              editingOnlineRow.amountBeforeDue ||
                              matchedOriginalSoaForEdit?.amountBeforeDue ||
                              '';
                            if (val) {
                              setEditOnlineForm((prev) => ({ ...prev, totalDue: val }));
                              setEditOnlineError(null);
                            }
                          }}
                          className="text-[11px] font-medium text-blue-700 hover:underline"
                        >
                          Use Before Due
                        </button>
                      )}
                    </div>
                    <input
                      id="edit-online-total"
                      type="text"
                      inputMode="decimal"
                      value={editOnlineForm.totalDue}
                      onChange={(e) => {
                        setEditOnlineForm((prev) => ({ ...prev, totalDue: e.target.value }));
                        setEditOnlineError(null);
                      }}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm font-semibold text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                    />
                    {matchedOriginalSoaForEdit && (
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Original SOA Total Due:{' '}
                        <span className="font-mono font-medium text-slate-700">
                          {formatPesoDisplay(matchedOriginalSoaForEdit.totalDue)}
                        </span>
                      </p>
                    )}
                    {(() => {
                      const editBa = computeBeforeAfterDueInfo({
                        amountBeforeDue:
                          editOnlineForm.amountBeforeDue ||
                          editingOnlineRow.amountBeforeDue ||
                          matchedOriginalSoaForEdit?.amountBeforeDue,
                        totalDue:
                          matchedOriginalSoaForEdit?.totalDue || editingOnlineRow.totalDue,
                        dueDate:
                          editOnlineForm.dueDate ||
                          editingOnlineRow.dueDate ||
                          matchedOriginalSoaForEdit?.dueDate,
                      });
                      if (!editBa.hasPositiveDiff) return null;
                      const currentVal = parseMoneyNumber(editOnlineForm.totalDue);
                      const isUsingBefore =
                        currentVal !== null &&
                        editBa.amountBeforeDue !== null &&
                        Math.abs(currentVal - editBa.amountBeforeDue) <= 0.05;
                      const isUsingAfter =
                        currentVal !== null &&
                        editBa.amountAfterDue !== null &&
                        Math.abs(currentVal - editBa.amountAfterDue) <= 0.05;
                      return (
                        <div
                          className={`mt-2 rounded-md border px-2.5 py-2 text-[11px] ${
                            editBa.isPastDue
                              ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                              : 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold">
                              After-Due Diff: +{formatPesoDisplay(editBa.difference)}
                              {editBa.percentDiff !== null && (
                                <span className="ml-1 font-mono text-[10px] opacity-80">
                                  (+{editBa.percentDiff.toFixed(1)}%)
                                </span>
                              )}
                            </span>
                            <span className="font-mono text-[10px] font-semibold">
                              {editBa.isPastDue ? 'Past Due' : 'On/Before Due'}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (editBa.amountBeforeDue !== null) {
                                  setEditOnlineForm((prev) => ({
                                    ...prev,
                                    totalDue: editBa.amountBeforeDue!.toFixed(2),
                                  }));
                                  setEditOnlineError(null);
                                }
                              }}
                              className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                                isUsingBefore
                                  ? 'border-emerald-700 bg-emerald-700 text-white'
                                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Use Before Due ({formatPesoDisplay(editBa.amountBeforeDue ?? 0)})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (editBa.amountAfterDue !== null) {
                                  setEditOnlineForm((prev) => ({
                                    ...prev,
                                    totalDue: editBa.amountAfterDue!.toFixed(2),
                                  }));
                                  setEditOnlineError(null);
                                }
                              }}
                              className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                                isUsingAfter
                                  ? 'border-amber-700 bg-amber-700 text-white'
                                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Use After Due ({formatPesoDisplay(editBa.amountAfterDue ?? 0)})
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Due Date */}
                  <div>
                    <label
                      htmlFor="edit-online-due"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Due Date
                    </label>
                    <NumericDateInput
                      id="edit-online-due"
                      value={
                        parseSheetDateToIso(editOnlineForm.dueDate) || editOnlineForm.dueDate
                      }
                      onChange={(val) => {
                        setEditOnlineForm((prev) => ({ ...prev, dueDate: val }));
                        setEditOnlineError(null);
                      }}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                    />
                    {matchedOriginalSoaForEdit && (
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Original SOA Due Date:{' '}
                        <span className="font-mono font-medium text-slate-700">
                          {formatDisplayDate(matchedOriginalSoaForEdit.dueDate) || '—'}
                        </span>
                      </p>
                    )}
                  </div>

                  {/* Amount Before Due */}
                  <div>
                    <label
                      htmlFor="edit-online-before-due"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Amount Before Due (₱)
                    </label>
                    <input
                      id="edit-online-before-due"
                      type="text"
                      inputMode="decimal"
                      value={editOnlineForm.amountBeforeDue}
                      onChange={(e) => {
                        setEditOnlineForm((prev) => ({
                          ...prev,
                          amountBeforeDue: e.target.value,
                        }));
                        setEditOnlineError(null);
                      }}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="edit-online-paytype"
                        className="block text-xs font-medium text-slate-700"
                      >
                        Pay Type
                      </label>
                      <input
                        id="edit-online-paytype"
                        type="text"
                        list="ubpp-online-paytype-list"
                        value={editOnlineForm.payType}
                        onChange={(e) =>
                          setEditOnlineForm((prev) => ({ ...prev, payType: e.target.value }))
                        }
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="edit-online-status"
                        className="block text-xs font-medium text-slate-700"
                      >
                        Status
                      </label>
                      <input
                        id="edit-online-status"
                        type="text"
                        list="ubpp-online-status-list"
                        value={editOnlineForm.status}
                        onChange={(e) =>
                          setEditOnlineForm((prev) => ({ ...prev, status: e.target.value }))
                        }
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                      />
                    </div>
                  </div>
                </div>

                {/* Read-only Linked SOA Reference */}
                <div className="mt-5 border-t border-slate-100 pt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Linked Reference (Read-Only)
                  </h3>
                  <dl className="mt-2 space-y-1.5 text-xs">
                    <div className="flex justify-between gap-4">
                      <dt className="text-slate-500">SOA ID</dt>
                      <dd className="font-mono text-slate-800">{editingOnlineRow.soaId || '—'}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-slate-500">Account No</dt>
                      <dd className="font-mono font-medium text-slate-900">
                        {editingOnlineRow.accountNo || '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-slate-500">Payee</dt>
                      <dd className="text-right font-medium text-slate-800">
                        {editingOnlineRow.payee || '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-slate-500">Developer</dt>
                      <dd className="text-slate-800">{editingOnlineRow.developer || '—'}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-slate-500">Period</dt>
                      <dd className="text-slate-800">
                        {[editingOnlineRow.month, editingOnlineRow.year]
                          .filter(Boolean)
                          .join(' ') || '—'}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>

              {/* Right Column: Scanned Bill Viewer */}
              <div className="min-h-[340px] min-w-0 bg-slate-50">
                <ScannedBillViewer
                  link={editingOnlineRow.link || matchedOriginalSoaForEdit?.link || ''}
                  title={`${editingOnlineRow.accountNo} — ${
                    editingOnlineRow.payee || editingOnlineRow.type
                  }`}
                  subtitle={`${editingOnlineRow.month} ${editingOnlineRow.year} · ${editingOnlineRow.soaId}`}
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
              <p className="text-xs text-slate-500">
                Overwrites row #{editingOnlineRow.rowIndex} in{' '}
                <span className="font-mono text-slate-700">Online_Payment</span> only.
              </p>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditingOnlineRow(null);
                    setEditOnlineError(null);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveOnlineRowOverwrite}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Changes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <datalist id="ubpp-online-paytype-list">
        {ONLINE_PAYMENT_PAY_TYPE_OPTIONS.map((opt) => (
          <option key={opt} value={opt} />
        ))}
      </datalist>
      <datalist id="ubpp-online-status-list">
        {ONLINE_PAYMENT_STATUS_OPTIONS.map((opt) => (
          <option key={opt} value={opt} />
        ))}
      </datalist>

      <AccountLedgerPopupModal
        key={ledgerTarget ? `ledger-${ledgerTarget.accountNo}-${ledgerTarget.year || ''}` : 'ledger-none'}
        target={ledgerTarget}
        snapshot={snapshot}
        onClose={() => setLedgerTarget(null)}
      />

      <ContestedSoaDialog
        key={contestTargetSoa ? `contest-${contestTargetSoa.soaId}-${contestTargetSoa.rowIndex}` : 'contest-none'}
        soa={contestTargetSoa}
        saving={Boolean(contestBusyKey)}
        onClose={() => setContestTargetSoa(null)}
        onConfirm={handleConfirmContestSoa}
      />

      <DeferredSoaDialog
        key={deferTargetSoa ? `defer-${deferTargetSoa.soaId}-${deferTargetSoa.rowIndex}` : 'defer-none'}
        soa={deferTargetSoa}
        saving={Boolean(deferBusyKey)}
        onClose={() => setDeferTargetSoa(null)}
        onConfirm={handleConfirmDeferSoa}
      />

      {showStackedBackfill && snapshot && (
        <OnlinePaymentRfpBackfillModal
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canApply={canQueue}
          initialTab="stacked_online"
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={async () => {
            await loadWorkspace(true);
          }}
          onAppliedNotice={(msg) => setStatusNotice(msg)}
          onClose={() => setShowStackedBackfill(false)}
        />
      )}

      <ToastBanner message={statusNotice} onDismiss={() => setStatusNotice(null)} />
    </main>
  );
}
