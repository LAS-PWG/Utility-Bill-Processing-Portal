import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  BookOpen,
  Calculator,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  FastForward,
  FilePlus2,
  FileText,
  Landmark,
  Lock,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  AttachedRfpFeeInput,
  BillingWorkspaceSnapshot,
  CreateRfpLineInput,
  CreateRfpPayload,
  EncodeOrEntryInput,
  OnlinePaymentRecord,
  RFP_ADDITIONAL_FEE_TYPES,
  RfpAdditionalFeeType,
  RfpBatchGroup,
  RfpFormatTemplate,
  RfpRecord,
  SOA_MONTH_OPTIONS,
  SoaFormValues,
  SoaRecord,
  isCancelledSoaType,
  isNonBillConnectedSoaType,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  PrfOutboundSyncStatus,
  appendSoaWithAutoAdvance,
  autoSyncPrfOutboundFeedSilent,
  buildAccountHistoricalLedger,
  cancelRfpBatch,
  classifySoaBillingTreatment,
  computeAccountAdvanceSummary,
  computeBeforeAfterDueInfo,
  classifyBeforeAfterDueMode,
  computeEffectiveSoaTotal,
  computeSoaMathCheck,
  createRfpBatch,
  encodeCvOrReceipts,
  fetchBillingWorkspaceSnapshot,
  findDuplicatesForForm,
  isAutoAdvanceBillingTreatment,
  isMigratedSoaId,
  isOnlinePayMethod,
  formatPesoDisplay,
  formatSoaTreatmentSummary,
  generateManualSoaId,
  generateNextAdvanceRfpAndCvNumbers,
  getCachedBillingSnapshot,
  getLastPrfOutboundSyncStatus,
  getRfpLineCombinedTotal,
  getRfpLineFeeTotal,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  isPaidOnlineStatus,
  lookupRecommendedPayMethod,
  matchesAccountAwareQuery,
  moveOnlinePaymentToCheque,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
  patchSnapshotAfterAppendSoa,
  patchSnapshotAfterAutoAdvance,
  patchSnapshotAfterCancelRfp,
  patchSnapshotAfterCreateRfp,
  patchSnapshotAfterCvRelease,
  patchSnapshotAfterEncodeOr,
  patchSnapshotAfterUpdateOnlinePayment,
  previewCancelRfpImpact,
  releaseCvAndCheque,
  releaseOnlineLiquidationCv,
  resolveEbankingLookup,
  setPrfOutboundExcludeMigratedPref,
  setSoaContestedStatus,
  setSoaDeferredStatus,
  subscribePrfOutboundSyncStatus,
  syncPrfOutboundFeed,
  todayIsoDate,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate, matchesIsoDateRange } from '../utils/billingUi';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';
import { normalizeSmartSearchPaste, SMART_SEARCH_TOOLTIP } from '../utils/smartSearch';
import {
  computeRfpGroupAging,
  RfpAgingBucketKey,
} from '../utils/rfpAging';
import { resolveRfpPrintAccountDisplay } from '../utils/specialRulesEngine';
import { NumericDateInput } from './NumericDateInput';
import { OnlineReplenishmentPanel } from './OnlineReplenishmentPanel';
import {
  RfpPrintableModal,
  buildRfpEntryFormatKey,
  renderRfpParticularsFromTemplate,
} from './RfpPrintableModal';
import { RfpEditModal } from './RfpEditModal';
import { RfpTransferCompletedResult, RfpTransferModal } from './RfpTransferModal';
import { DataIntegrityModal } from './DataIntegrityModal';
import { runDataIntegrityScan } from '../services/dataIntegrityService';
import { OnlinePaymentRfpBackfillModal } from './OnlinePaymentRfpBackfillModal';
import { scanOnlinePaymentRfpBackfillCandidates } from '../services/onlinePaymentBackfillService';
import { PendingAdvanceRfpModal } from './PendingAdvanceRfpModal';
import {
  ForceRfpAdvOrZeroModal,
  ForceRfpProcessMode,
} from './ForceRfpAdvOrZeroModal';
import { scanPendingAdvanceRfpCandidates } from '../services/advanceRfpMigrationService';
import { ContestedSoaDialog, ContestedSoasTabPanel } from './ContestedSoaPanel';
import { DeferredSoaDialog, DeferredSoaPanel } from './DeferredSoaPanel';
import {
  AccountLedgerPopupModal,
  AccountLedgerPopupTarget,
} from './AccountLedgerPopupModal';
import { ToastBanner } from './ToastBanner';
import { submitApprovalRequest } from '../services/approvalService';
import { ApprovalDiffItem } from '../types/approval';
import {
  OperationalDataVersions,
  SoftLockRecord,
  acquireSoftLocks,
  buildRfpSoaLockKey,
  fetchSoftLocks,
  fetchSoftLocksWithVersions,
  forceReleaseSoftLocks,
  formatConcurrencyConflictMessage,
  getForeignLock,
  hasDataVersionAdvanced,
  isConcurrencyConflictError,
  releaseSoftLocks,
} from '../services/concurrencyService';
import {
  PendingRfpLockRecord,
  buildRfpLinesSignature,
  clearPendingRfpLock,
  loadPendingRfpLock,
  savePendingRfpLock,
  subscribePendingRfpLock,
} from '../utils/pendingRfpLock';

interface RfpDisbursementWorkbenchProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  initialSnapshot?: BillingWorkspaceSnapshot | null;
  onSnapshotUpdated?: (snapshot: BillingWorkspaceSnapshot) => void;
  initialTab?: string;
  initialSearch?: string;
  autoResumeLockToken?: number;
  canViewCreate?: boolean;
  canCreateRfp?: boolean;
  canEditRfpData?: boolean;
  canAddRfpSoa?: boolean;
  canRemoveRfpSoa?: boolean;
  canViewCv?: boolean;
  canRecordCv?: boolean;
  canCancelRfp?: boolean;
  canForceAdvOrZero?: boolean;
  canBypassApproval?: boolean;
  canForceUnlock?: boolean;
  canOverrideSoaTotal?: boolean;
  canAccessOr?: boolean;
  canEncodeOr?: boolean;
  canViewReplenishment?: boolean;
  canTagReplenishment?: boolean;
  canViewCancelled?: boolean;
  canContest?: boolean;
  canDefer?: boolean;
  canDeferOverride?: boolean;
  experimentalMode?: 'create_rfp' | 'rfp_directory';
}

type WorkbenchTab = 'create' | 'releasing' | 'or_register' | 'replenishment' | 'cancelled_history' | 'deferred' | 'contested';
type CreateSource = 'soa_regular' | 'online_liquidation';
type StageFilter =
  | 'ALL'
  | 'Pending CV'
  | 'Cheque Released'
  | 'Paid'
  | 'Paid & Liquidated'
  | 'ONLINE'
  | 'REGULAR';

const RECEIPT_TYPES = [
  'Official Receipt',
  'Collection Receipt',
  'Acknowledgment Receipt',
  'Utility Validation Slip',
  'Bank Payment Slip',
  'Other Receipt',
] as const;

const RFP_FORMAT_STORAGE_KEY = 'ubpp_rfp_format_map_v1';
const RFP_ENTRY_FORMATS_STORAGE_KEY = 'ubpp_rfp_entry_formats_v2';

function loadSavedLegacyRfpFormatMap(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(RFP_FORMAT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function loadSavedRfpEntryFormatsMap(): Record<string, Record<string, string>> {
  try {
    const raw = window.localStorage.getItem(RFP_ENTRY_FORMATS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, Record<string, string>>)
      : {};
  } catch {
    return {};
  }
}

function persistRfpEntryFormatsMap(map: Record<string, Record<string, string>>): void {
  try {
    window.localStorage.setItem(RFP_ENTRY_FORMATS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function normGroupVal(v: string | undefined): string {
  return (v || '').trim().toLowerCase();
}

function compareTextBlanksLast(a: string, b: string): number {
  const ta = (a || '').trim();
  const tb = (b || '').trim();
  if (!ta && !tb) return 0;
  if (!ta) return 1;
  if (!tb) return -1;
  return ta.localeCompare(tb, undefined, { sensitivity: 'base', numeric: true });
}

function compareByDeveloperThenPayee(
  a: { developer: string; payee: string; accountNo: string },
  b: { developer: string; payee: string; accountNo: string }
): number {
  const devCmp = compareTextBlanksLast(a.developer, b.developer);
  if (devCmp !== 0) return devCmp;
  const payeeCmp = compareTextBlanksLast(a.payee, b.payee);
  if (payeeCmp !== 0) return payeeCmp;
  return compareTextBlanksLast(a.accountNo, b.accountNo);
}

function inferPreferredRfpFormatId(
  templates: RfpFormatTemplate[],
  biller: string,
  accountNo: string,
  snapshot: BillingWorkspaceSnapshot | null
): string {
  if (!templates.length) return '';
  const normAcct = normalizeAccountKey(accountNo);
  const lookup = (snapshot?.accountLookups || []).find(
    (entry) => normalizeAccountKey(entry.accountNo) === normAcct
  );
  const hay = `${lookup?.accountType || ''} ${lookup?.group || ''} ${lookup?.usedFor || ''} ${biller || ''}`.toLowerCase();
  let hint: RfpFormatTemplate['categoryHint'] = 'electricity';
  if (hay.includes('streetlight') || hay.includes('street light')) {
    hint = 'streetlights';
  } else if (
    hay.includes('water') ||
    hay.includes('maynilad') ||
    hay.includes('manila water') ||
    hay.includes('primewater') ||
    hay.includes('laguna water') ||
    hay.includes('wd')
  ) {
    hint = 'water';
  }
  const matched = templates.find((t) => t.categoryHint === hint);
  return matched?.id || templates[0].id;
}

function getStageTextTone(stage: string): string {
  switch (stage) {
    case 'Paid & Liquidated':
    case 'Paid':
      return 'text-emerald-700 font-semibold';
    case 'Cheque Released':
      return 'text-blue-700 font-semibold';
    case 'Cancelled':
      return 'text-red-700 font-semibold';
    default:
      return 'text-amber-700 font-semibold';
  }
}

export const RfpDisbursementWorkbench: React.FC<RfpDisbursementWorkbenchProps> = ({
  currentUser,
  dbConfig,
  onRequestConfirm,
  initialSnapshot,
  onSnapshotUpdated,
  initialTab,
  initialSearch,
  autoResumeLockToken = 0,
  canViewCreate = true,
  canCreateRfp = true,
  canEditRfpData = true,
  canAddRfpSoa = true,
  canRemoveRfpSoa = true,
  canViewCv = true,
  canRecordCv = true,
  canCancelRfp = true,
  canForceAdvOrZero = false,
  canBypassApproval = true,
  canForceUnlock = false,
  canOverrideSoaTotal = false,
  canAccessOr = true,
  canEncodeOr = true,
  canViewReplenishment = true,
  canTagReplenishment = true,
  canViewCancelled = true,
  canContest = false,
  canDefer = false,
  canDeferOverride = false,
  experimentalMode,
}) => {
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(
    () => initialSnapshot || getCachedBillingSnapshot(dbConfig)
  );
  // Keep workbench snapshot in sync when background Migrated_Bills_2026 hydration completes
  useEffect(() => {
    return subscribeBillingSnapshotUpdates((updated) => {
      setSnapshot((prev) => {
        if (!prev) return updated;
        if (
          (prev.migratedAll?.length || 0) > 0 &&
          (updated.migratedAll?.length || 0) === 0
        ) {
          return {
            ...updated,
            migratedAll: prev.migratedAll,
            migratedCancelledRfpGroups: prev.migratedCancelledRfpGroups,
          };
        }
        return updated;
      });
    });
  }, []);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [editingRfpGroup, setEditingRfpGroup] = useState<RfpBatchGroup | null>(null);
  const [transferModalGroup, setTransferModalGroup] = useState<RfpBatchGroup | null>(null);
  const [transferInitialReason, setTransferInitialReason] = useState<string>('');
  const [recentTransferredRfps, setRecentTransferredRfps] = useState<{
    sourceRfpNo: string;
    developer?: string;
    rfpNos: string[];
  } | null>(null);
  const [showDataIntegrity, setShowDataIntegrity] = useState(false);
  const [showOnlineBackfill, setShowOnlineBackfill] = useState(false);
  const [showAdvanceRfpTool, setShowAdvanceRfpTool] = useState(false);
  const [selectedReleasingGroupKeys, setSelectedReleasingGroupKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [forceAdvZeroModalMode, setForceAdvZeroModalMode] = useState<ForceRfpProcessMode | null>(
    null
  );

  const integrityIssueCount = useMemo(
    () => (snapshot ? runDataIntegrityScan(snapshot).totalActionableIssues : 0),
    [snapshot]
  );

  const onlineBackfillCount = useMemo(
    () => (snapshot ? scanOnlinePaymentRfpBackfillCandidates(snapshot).candidates.length : 0),
    [snapshot]
  );

  const pendingAdvanceRfpCount = useMemo(
    () => (snapshot ? scanPendingAdvanceRfpCandidates(snapshot).matchedRowCount : 0),
    [snapshot]
  );

  // SME Type lookup by normalized account number (from LUT_Accnts) for Create RFP SOA list
  const smeTypeByNormAcc = useMemo(() => {
    const map = new Map<string, string>();
    for (const acct of snapshot?.masterAccounts || []) {
      const sme = (acct.smeType || acct.group || '').trim();
      if (!sme) continue;
      for (const raw of [
        acct.currentAccountNo,
        acct.currentAccountNoAlt,
        ...(acct.linkedAccountNos || []),
      ]) {
        const k = normalizeAccountKey(raw || '');
        if (k && !map.has(k)) map.set(k, sme);
      }
    }
    return map;
  }, [snapshot?.masterAccounts]);

  const [activeTab, setActiveTab] = useState<WorkbenchTab>(() => {
    if (initialTab === 'replenishment' && canViewReplenishment) return 'replenishment';
    if (initialTab === 'releasing' && canViewCv) return 'releasing';
    if (initialTab === 'or_register' && canAccessOr) return 'or_register';
    if (initialTab === 'cancelled_history' && canViewCancelled) return 'cancelled_history';
    if (canViewCreate) return 'create';
    if (canViewCv) return 'releasing';
    if (canAccessOr) return 'or_register';
    if (canViewReplenishment) return 'replenishment';
    return 'cancelled_history';
  });

  // --- TAB 1: CREATE RFP STATE ---
  const [createSource, setCreateSource] = useState<CreateSource>('soa_regular');
  const [sourceSearch, setSourceSearch] = useState(initialSearch || '');
  const [sourceOriginFilter, setSourceOriginFilter] = useState<'all' | 'fresh' | 'migrated'>('all');
  const [onlinePaidOnly, setOnlinePaidOnly] = useState(false);
  const [selectedLines, setSelectedLines] = useState<CreateRfpLineInput[]>([]);
  // 3-part RFP Number: YYYY (current year) - MM (current 2-digit month) - NNNNNNN (7-digit sequence, starts blank)
  const [rfpYear, setRfpYear] = useState(() => String(new Date().getFullYear()));
  const [rfpMonth, setRfpMonth] = useState(() =>
    String(new Date().getMonth() + 1).padStart(2, '0')
  );
  const [rfpSeq, setRfpSeq] = useState('');
  // Online Payment Receipt & Additional Fees popup (asks for Receipt + Fee checkboxes when adding from From Online Payment)
  const [onlineReceiptModal, setOnlineReceiptModal] = useState<{
    mode: 'add' | 'edit';
    op?: OnlinePaymentRecord;
    editIndex?: number;
    billedAmount: string;
    dueDate?: string;
    amountBeforeDue?: string;
    amountAfterDue?: string;
    entry: EncodeOrEntryInput;
    confirmedPaid: boolean;
    feeChecks: Record<RfpAdditionalFeeType, { enabled: boolean; amount: string }>;
    connectedSoas: SoaRecord[];
    selectedConnectedSoaIds: Record<string, boolean>;
  } | null>(null);
  // Connected Non-Bill SOAs inclusion popup (when selecting a Regular bill that has linked non-bill SOAs in SOA List)
  const [connectedFeesModal, setConnectedFeesModal] = useState<{
    mode: 'add' | 'edit';
    billSoa?: SoaRecord;
    editIndex?: number;
    billLabel: string;
    billedAmount: string;
    connectedSoas: SoaRecord[];
    selectedIds: Record<string, boolean>;
    replacePendingLock?: boolean;
  } | null>(null);
  const [rfpDate, setRfpDate] = useState(() => todayIsoDate());

  const rfpYearClean = rfpYear.trim();
  const rfpMonthPadded = rfpMonth.trim() ? rfpMonth.trim().padStart(2, '0') : '';
  const rfpSeqDigits = rfpSeq.trim();
  const rfpSeqPadded = rfpSeqDigits ? rfpSeqDigits.padStart(7, '0') : '';
  const rfpNo =
    rfpYearClean && rfpMonthPadded && rfpSeqPadded
      ? `${rfpYearClean}-${rfpMonthPadded}-${rfpSeqPadded}`
      : '';
  const isRfpNoFormatValid =
    /^\d{4}$/.test(rfpYearClean) &&
    Number(rfpYearClean) >= 2000 &&
    Number(rfpYearClean) <= 2099 &&
    /^(0[1-9]|1[0-2])$/.test(rfpMonthPadded) &&
    /^\d{1,7}$/.test(rfpSeqDigits) &&
    Number(rfpSeqDigits) > 0 &&
    /^\d{4}-(0[1-9]|1[0-2])-\d{7}$/.test(rfpNo);
  const [rfpPayType, setRfpPayType] = useState('Cheque');
  const [expectedEbanking, setExpectedEbanking] = useState('');
  const [legacyRfpFormatMap] = useState<Record<string, string>>(() =>
    loadSavedLegacyRfpFormatMap()
  );
  const [rfpEntryFormatMap, setRfpEntryFormatMap] = useState<
    Record<string, Record<string, string>>
  >(() => loadSavedRfpEntryFormatsMap());

  // Manual SOA Modal state
  const [manualSoaOpen, setManualSoaOpen] = useState(false);
  const [manualSoaError, setManualSoaError] = useState<string | null>(null);
  const [manualSoaAdminOverride, setManualSoaAdminOverride] = useState(false);
  const [manualSoaForm, setManualSoaForm] = useState<SoaFormValues>({
    soaId: '',
    type: 'Bills',
    year: String(new Date().getFullYear()),
    month: SOA_MONTH_OPTIONS[new Date().getMonth()],
    accountNo: '',
    payee: '',
    site: '',
    dateSubmitted: todayIsoDate(),
    link: '',
    developer: '',
    from: '',
    to: '',
    dueDate: '',
    gracePeriod: '',
    consumption: '',
    arrear: '',
    currentDue: '',
    amountBeforeDue: '',
    totalDue: '',
    isOneOff: false,
  });

  // --- TAB 2: RFP & CV RELEASING STATE ---
  const [stageFilter, setStageFilter] = useState<StageFilter>('ALL');
  const [agingFilter, setAgingFilter] = useState<RfpAgingBucketKey>('all');
  const [sortOldestFirst, setSortOldestFirst] = useState(false);
  const [rfpSearch, setRfpSearch] = useState('');
  const [rfpDateFrom, setRfpDateFrom] = useState('');
  const [rfpDateTo, setRfpDateTo] = useState('');
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Record<string, boolean>>({});
  const [printableGroup, setPrintableGroup] = useState<RfpBatchGroup | null>(null);
  const [printableIsDraft, setPrintableIsDraft] = useState(false);
  const [softLocks, setSoftLocks] = useState<SoftLockRecord[]>([]);
  const [unlockingKey, setUnlockingKey] = useState<string | null>(null);

  const softLocksByKey = useMemo(() => {
    const map = new Map<string, SoftLockRecord>();
    for (const l of softLocks) {
      map.set(l.key, l);
    }
    return map;
  }, [softLocks]);

  const snapshotRef = useRef<BillingWorkspaceSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;
  const createSourceRef = useRef<CreateSource>(createSource);
  createSourceRef.current = createSource;
  const selectedLinesRef = useRef<CreateRfpLineInput[]>(selectedLines);
  selectedLinesRef.current = selectedLines;
  const lastSeenRevRef = useRef<OperationalDataVersions | null>(null);
  const bgRefreshInFlightRef = useRef(false);
  const lastOwnSaveAtRef = useRef(0);

  const syncVersionBaselineSilent = useCallback(() => {
    fetchSoftLocksWithVersions(dbConfig)
      .then((res) => {
        setSoftLocks(res.locks);
        if (res.dataVersions) {
          lastSeenRevRef.current = res.dataVersions;
        }
      })
      .catch(() => {});
  }, [dbConfig]);

  const silentRefreshWorkspace = useCallback(async () => {
    if (bgRefreshInFlightRef.current) return;
    bgRefreshInFlightRef.current = true;
    try {
      const prevSnap = snapshotRef.current;
      const prevSoaReadyCount = prevSnap?.soaWithoutRfp.length ?? 0;
      const prevOnlineCount = prevSnap?.onlinePaymentRows.length ?? 0;
      const prevRfpGroupCount = prevSnap?.rfpGroups.length ?? 0;

      const fresh = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, {
        forceRefresh: true,
      });
      setSnapshot(fresh);
      onSnapshotUpdated?.(fresh);

      const activeRfpSoaIds = new Set(
        (fresh.rfpGroups || [])
          .filter((g) => !g.isCancelled)
          .flatMap((g) => g.rows.map((r) => (r.requestId || '').trim().toLowerCase()))
          .filter(Boolean)
      );
      const closedOnlineRowIndices = new Set(
        (fresh.onlinePaymentRows || [])
          .filter(
            (op) =>
              /rfp\s*created/i.test(op.status || '') || isMovedToChequeStatus(op.status)
          )
          .map((op) => op.rowIndex)
      );

      const isLineConsumed = (line: CreateRfpLineInput): boolean => {
        const normSoaId = (line.soaId || '').trim().toLowerCase();
        const takenByRfp = Boolean(normSoaId && activeRfpSoaIds.has(normSoaId));
        const closedOnline = Boolean(
          createSourceRef.current === 'online_liquidation' &&
            line.onlinePaymentRowIndex &&
            closedOnlineRowIndices.has(line.onlinePaymentRowIndex)
        );
        return takenByRfp || closedOnline;
      };

      const removedLabels = selectedLinesRef.current
        .filter(isLineConsumed)
        .map((line) => line.accountNo || line.soaId || 'item');

      if (removedLabels.length > 0) {
        setSelectedLines((prev) => prev.filter((line) => !isLineConsumed(line)));
        const preview = removedLabels.slice(0, 3).join(', ');
        const more = removedLabels.length > 3 ? ` +${removedLabels.length - 3} more` : '';
        setStatusNotice(
          `Queue auto-refreshed — removed ${removedLabels.length} selected line(s) (${preview}${more}) already added to an RFP by another user.`
        );
      } else if (
        Date.now() - lastOwnSaveAtRef.current > 4000 &&
        (fresh.soaWithoutRfp.length !== prevSoaReadyCount ||
          fresh.onlinePaymentRows.length !== prevOnlineCount ||
          fresh.rfpGroups.length !== prevRfpGroupCount)
      ) {
        setStatusNotice(
          `RFP queue auto-refreshed with latest SOA / RFP updates (${fresh.soaWithoutRfp.length} SOA ready).`
        );
      }
    } catch {
      // Silent background refresh should never disrupt active work
    } finally {
      bgRefreshInFlightRef.current = false;
    }
  }, [dbConfig, onSnapshotUpdated]);

  // Poll active cross-user soft-locks + lightweight data versions every 30s and on tab return
  useEffect(() => {
    let active = true;
    const poll = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchSoftLocksWithVersions(dbConfig)
        .then((res) => {
          if (!active) return;
          setSoftLocks(res.locks);
          const snapLoadedMs = snapshotRef.current?.loadedAt
            ? Date.parse(snapshotRef.current.loadedAt)
            : undefined;
          const changed = hasDataVersionAdvanced(
            lastSeenRevRef.current,
            res.dataVersions,
            ['soa', 'onlinePayment', 'rfp'],
            Number.isFinite(snapLoadedMs) ? snapLoadedMs : undefined
          );
          if (res.dataVersions) {
            lastSeenRevRef.current = res.dataVersions;
          }
          if (changed && Date.now() - lastOwnSaveAtRef.current > 4000) {
            void silentRefreshWorkspace();
          }
        })
        .catch(() => {});
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        poll();
      }
    };
    poll();
    const timer = window.setInterval(poll, 30000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [dbConfig, silentRefreshWorkspace]);

  // Acquire & heartbeat soft-locks for currently selected Create RFP lines (mode='printing' when Print View is open)
  const selectedSoaLockSig = useMemo(
    () =>
      selectedLines
        .map((l) => (l.soaId || '').trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join('|'),
    [selectedLines]
  );
  const isDraftPrintingNow = Boolean(printableIsDraft && printableGroup);

  useEffect(() => {
    if (!canCreateRfp || !canViewCreate) return;
    if (!selectedSoaLockSig) {
      releaseSoftLocks(dbConfig, {
        ownerUsername: currentUser.username,
        scope: 'rfp_soa',
      })
        .then(setSoftLocks)
        .catch(() => {});
      return;
    }
    const items = selectedLines
      .filter((l) => Boolean(l.soaId && l.soaId.trim()))
      .map((l) => ({
        key: buildRfpSoaLockKey(l.soaId),
        scope: 'rfp_soa' as const,
        label: `${l.accountNo} (${l.month} ${l.year})`,
        mode: (isDraftPrintingNow ? 'printing' : 'selected') as 'printing' | 'selected',
      }));
    if (items.length === 0) return;

    let cancelled = false;
    const claim = () => {
      acquireSoftLocks(dbConfig, {
        items,
        ownerUsername: currentUser.username,
        ownerName: currentUser.fullName || currentUser.username,
      })
        .then((res) => {
          if (!cancelled && res.locks) setSoftLocks(res.locks);
        })
        .catch(() => {});
    };
    claim();
    const hb = window.setInterval(claim, 4 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(hb);
    };
  }, [
    selectedSoaLockSig,
    isDraftPrintingNow,
    canCreateRfp,
    canViewCreate,
    dbConfig,
    currentUser.username,
    currentUser.fullName,
  ]);

  // Release any rfp_soa soft-locks owned by this user on unmount
  useEffect(() => {
    if (!canViewCreate) return;
    return () => {
      releaseSoftLocks(dbConfig, {
        ownerUsername: currentUser.username,
        scope: 'rfp_soa',
      }).catch(() => {});
    };
  }, [dbConfig, currentUser.username, canViewCreate]);

  const handleForceUnlockSoa = async (e: React.MouseEvent, lock: SoftLockRecord) => {
    e.stopPropagation();
    setUnlockingKey(lock.key);
    try {
      const nextLocks = await forceReleaseSoftLocks(dbConfig, {
        keys: [lock.key],
        actorUsername: currentUser.username,
      });
      setSoftLocks(nextLocks);
      setStatusNotice(
        `Force-unlocked "${lock.label}" (was held by ${lock.ownerName || lock.ownerUsername}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to force unlock SOA.');
    } finally {
      setUnlockingKey(null);
    }
  };
  const [pendingAutoPrintJob, setPendingAutoPrintJob] = useState<'all' | 'rfp' | null>(null);
  const [pendingPrintedDraft, setPendingPrintedDraft] = useState<PendingRfpLockRecord | null>(() =>
    loadPendingRfpLock(currentUser.username)
  );
  const lastConsumedResumeTokenRef = React.useRef<number>(0);

  // Keep local state in sync with cross-component / cross-tab lock changes
  useEffect(() => {
    setPendingPrintedDraft(loadPendingRfpLock(currentUser.username));
    return subscribePendingRfpLock(() => {
      setPendingPrintedDraft(loadPendingRfpLock(currentUser.username));
    });
  }, [currentUser.username]);

  const [outboundSyncStatus, setOutboundSyncStatus] = useState<PrfOutboundSyncStatus>(() =>
    getLastPrfOutboundSyncStatus()
  );
  const [isRetryingOutbound, setIsRetryingOutbound] = useState(false);

  useEffect(() => {
    return subscribePrfOutboundSyncStatus(setOutboundSyncStatus);
  }, []);

  const handleRetryOutboundFromRfp = async (overrideExcludeMigrated?: boolean) => {
    setIsRetryingOutbound(true);
    try {
      if (overrideExcludeMigrated !== undefined) {
        setPrfOutboundExcludeMigratedPref(overrideExcludeMigrated);
      }
      const fresh = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, {
        forceRefresh: true,
      });
      setSnapshot(fresh);
      onSnapshotUpdated?.(fresh);
      const res = await syncPrfOutboundFeed(
        dbConfig,
        fresh,
        { username: currentUser.username, role: currentUser.accessLevel },
        { excludeMigratedToLive: overrideExcludeMigrated, trigger: 'manual' }
      );
      setStatusNotice(
        `Synced ${res.rowCount} row(s) to ${res.sheetName}${
          res.excludedMigratedCount > 0
            ? ` (${res.excludedMigratedCount} promoted 2026 row(s) excluded)`
            : ''
        }.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync PRF_Outbound_Feed.');
    } finally {
      setIsRetryingOutbound(false);
    }
  };

  // Auto-clear pending lock if all of its SOAs are already saved in active RFP_Request
  useEffect(() => {
    if (!pendingPrintedDraft || !snapshot) return;
    const activeSoaIds = new Set(
      (snapshot.rfpGroups || [])
        .filter((g) => !g.isCancelled)
        .flatMap((g) => g.rows.map((r) => (r.requestId || '').trim().toLowerCase()))
        .filter(Boolean)
    );
    const allAlreadySaved =
      pendingPrintedDraft.lines.length > 0 &&
      pendingPrintedDraft.lines.every(
        (l) => l.soaId && activeSoaIds.has(l.soaId.trim().toLowerCase())
      );
    if (allAlreadySaved) {
      setPendingPrintedDraft(null);
      clearPendingRfpLock(currentUser.username);
    }
  }, [pendingPrintedDraft, snapshot, currentUser.username]);

  // CV Receiving Modal (handles both Regular CV & Cheque and Online Liquidation CV Only)
  const [cvModalGroup, setCvModalGroup] = useState<RfpBatchGroup | null>(null);
  const [cvNumber, setCvNumber] = useState('');
  const [cvDate, setCvDate] = useState(() => todayIsoDate());
  const [cvDateReceived, setCvDateReceived] = useState(() => todayIsoDate());
  const [chequeNoInput, setChequeNoInput] = useState('');
  const [chequeDateInput, setChequeDateInput] = useState('');
  const cvNumberInputRef = useRef<HTMLInputElement | null>(null);
  const cvDateInputRef = useRef<HTMLInputElement | null>(null);
  const cvDateReceivedInputRef = useRef<HTMLInputElement | null>(null);
  const cvRecordButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!cvModalGroup) return;
    const raf = window.requestAnimationFrame(() => {
      cvNumberInputRef.current?.focus();
      cvNumberInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [cvModalGroup]);

  // Encode OR / Receipts Modal
  const [orModalGroup, setOrModalGroup] = useState<RfpBatchGroup | null>(null);
  const [orEntries, setOrEntries] = useState<EncodeOrEntryInput[]>([]);

  // --- TAB 3: OR REGISTER STATE ---
  const [orSearch, setOrSearch] = useState('');

  // --- TAB 4: CANCELLED RFPs HISTORICAL REGISTER & POPUP MODAL STATE ---
  const [cancelledSearch, setCancelledSearch] = useState('');
  const [cancelledSourceFilter, setCancelledSourceFilter] = useState<'all' | 'live' | 'migrated'>('all');
  const [cancelledDateFrom, setCancelledDateFrom] = useState('');
  const [cancelledDateTo, setCancelledDateTo] = useState('');
  const [cancelledDetailGroup, setCancelledDetailGroup] = useState<RfpBatchGroup | null>(null);
  const [cancelModalGroup, setCancelModalGroup] = useState<RfpBatchGroup | null>(null);
  const [cancelReasonInput, setCancelReasonInput] = useState('');

  const syncWorkspace = useCallback(
    async (forceRefresh = false): Promise<BillingWorkspaceSnapshot | null> => {
      setLoading(true);
      setError(null);
      try {
        const fresh = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, { forceRefresh });
        setSnapshot(fresh);
        onSnapshotUpdated?.(fresh);
        if (forceRefresh) {
          lastOwnSaveAtRef.current = Date.now();
          syncVersionBaselineSilent();
        }
        return fresh;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load operational billing data.');
        return null;
      } finally {
        setLoading(false);
      }
    },
    [dbConfig, onSnapshotUpdated, syncVersionBaselineSilent]
  );

  useEffect(() => {
    if (!snapshot) {
      void syncWorkspace(false);
    }
  }, [snapshot, syncWorkspace]);

  const saveEntryFormatsForRfp = useCallback(
    (rfpNumber: string, entryMap: Record<string, string>) => {
      const key = rfpNumber.trim().toLowerCase();
      if (!key || Object.keys(entryMap).length === 0) return;
      setRfpEntryFormatMap((prev) => {
        const next = {
          ...prev,
          [key]: { ...(prev[key] || {}), ...entryMap },
        };
        persistRfpEntryFormatsMap(next);
        return next;
      });
    },
    []
  );

  // Switch source cleanly (blocked while an unsaved pending RFP lock is active unless explicitly confirmed)
  const applySwitchCreateSource = (next: CreateSource) => {
    setCreateSource(next);
    setSelectedLines([]);
    const nextPayType = next === 'online_liquidation' ? 'E-Banking' : 'Cheque';
    setRfpPayType(nextPayType);
    if (nextPayType === 'E-Banking') {
      setExpectedEbanking(
        (prev) => prev || snapshot?.ebankingLookups?.[0]?.accountName || ''
      );
    }
  };

  const handleSwitchCreateSource = (next: CreateSource) => {
    if (next === createSource) return;
    if (pendingPrintedDraft) {
      onRequestConfirm({
        title: 'Pending Official RFP Number — Start a New RFP?',
        description: `You already opened Print View${pendingPrintedDraft.wasPrinted ? ' and printed attachments' : ''} for ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'} (${pendingPrintedDraft.lines.length} bill${pendingPrintedDraft.lines.length === 1 ? '' : 's'}, ${formatPesoDisplay(String(pendingPrintedDraft.totalAmount))}) without saving an official RFP Number. Switching source will discard that pending draft. Only proceed if NO RFP was created in your external RFP system.`,
        details: [
          `Pending Batch: ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || '—'}`,
          'If an RFP was already created in the other system, click Cancel and enter its RFP Number first.',
        ],
        confirmLabel: 'No RFP Created — Discard & Switch',
        tone: 'danger',
        onConfirm: async () => {
          setPendingPrintedDraft(null);
          clearPendingRfpLock(currentUser.username);
          applySwitchCreateSource(next);
          setStatusNotice('Discarded pending draft lock and switched RFP source.');
        },
      });
      return;
    }
    applySwitchCreateSource(next);
  };

  const handleSwitchWorkbenchTab = (tab: WorkbenchTab) => {
    if (tab !== 'create' && pendingPrintedDraft) {
      setError(
        `Tab switching is locked while ${pendingPrintedDraft.developer || 'an unsaved RFP'} · ${pendingPrintedDraft.payee || 'Utility'} is pending its official RFP Number. Click "Resume & Enter RFP #" above to save it (or confirm no RFP was created).`
      );
      return;
    }
    setError(null);
    setActiveTab(tab);
  };

  const [contestTargetSoa, setContestTargetSoa] = useState<SoaRecord | null>(null);
  const [contestBusyKey, setContestBusyKey] = useState<string | null>(null);
  const [ledgerTarget, setLedgerTarget] = useState<AccountLedgerPopupTarget | null>(null);

  const contestedSoas = useMemo(() => {
    if (!snapshot) return [];
    return (snapshot.soaWithoutRfp || []).filter((soa) => !soa.isCancelled && Boolean(soa.isContested));
  }, [snapshot]);

  const [deferTargetSoa, setDeferTargetSoa] = useState<SoaRecord | null>(null);
  const [deferBusyKey, setDeferBusyKey] = useState<string | null>(null);

  const deferredSoas = useMemo(() => {
    if (!snapshot) return [];
    return (snapshot.soaWithoutRfp || []).filter(
      (soa) => !soa.isCancelled && !soa.isContested && Boolean(soa.isDeferred)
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
          moduleSource: 'RFP Creation · Deferred (Next Cycle)',
        }
      );
      setDeferTargetSoa(null);
      setStatusNotice(
        `Deferred ${soa.accountNo} (${soa.month} ${soa.year}) until ${formatDisplayDate(deferUntilDate) || deferUntilDate}.`
      );
      await syncWorkspace(true);
      const freshAfterDefer = getCachedBillingSnapshot(dbConfig);
      if (freshAfterDefer) {
        void autoSyncPrfOutboundFeedSilent(dbConfig, freshAfterDefer, {
          username: currentUser.username,
          role: currentUser.accessLevel,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to defer SOA.');
    } finally {
      setDeferBusyKey(null);
    }
  };

  const handleReleaseDeferSoa = (soa: SoaRecord) => {
    const isMatured = Boolean(soa.isDeferredMatured);
    if (!isMatured && !canDeferOverride) {
      setError('Early release before maturity requires Admin Override (online_defer_override).');
      return;
    }
    onRequestConfirm({
      title: isMatured
        ? `Clear Matured Hold on ${soa.accountNo}`
        : `Admin Override: Release Deferred SOA Early`,
      description: isMatured
        ? `Clears the matured Deferred (Next Cycle) flag on ${soa.accountNo} (${soa.month} ${soa.year}).`
        : `Moves ${soa.accountNo} (${soa.month} ${soa.year}) back into processing before maturity (${soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'Next Cycle'}). Logged to Audit_Change_Log.`,
      details: [
        `Account: ${soa.accountNo} · ${soa.month} ${soa.year} · ${formatPesoDisplay(soa.totalDue)}`,
        `Payee: ${soa.payee || '—'} · Developer: ${soa.developer || '—'}`,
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
              moduleSource: 'RFP Creation · Release Deferred',
            }
          );
          setStatusNotice(`Released ${soa.accountNo} (${soa.month} ${soa.year}) back to processing.`);
          await syncWorkspace(true);
          const freshAfterRelease = getCachedBillingSnapshot(dbConfig);
          if (freshAfterRelease) {
            void autoSyncPrfOutboundFeedSilent(dbConfig, freshAfterRelease, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to release deferred SOA.');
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
        moduleSource: 'RFP Creation · Contested SOA',
      });
      setContestTargetSoa(null);
      setStatusNotice(`Marked ${soa.accountNo} (${soa.month} ${soa.year}) as Contested.`);
      await syncWorkspace(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to mark SOA as contested.');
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
        moduleSource: 'RFP Creation · Contested SOA',
      });
      setStatusNotice(
        `Resolved contest on ${soa.accountNo} (${soa.month} ${soa.year}) — returned to queue.`
      );
      await syncWorkspace(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve contested SOA.');
    } finally {
      setContestBusyKey(null);
    }
  };

  // Eligible Regular SOAs (not cancelled, not contested, payable, no active RFP, not currently active in Online_Payment)
  // Sorted strictly by Developer -> Payee -> Account No
  const eligibleRegularSoas = useMemo(() => {
    if (!snapshot) return [];
    const q = sourceSearch.trim().toLowerCase();
    return snapshot.soaWithoutRfp
      .filter((soa) => {
        if (
          soa.isCancelled ||
          soa.isContested ||
          soa.isDeferredActive ||
          soa.isLoss ||
          soa.hasRfp ||
          soa.isInOnlinePayment ||
          !soa.requiresDisbursement
        ) {
          return false;
        }
        if (sourceOriginFilter === 'migrated' && !isMigratedSoaId(soa.soaId)) return false;
        if (sourceOriginFilter === 'fresh' && isMigratedSoaId(soa.soaId)) return false;
        if (!q) return true;
        return matchesAccountAwareQuery(
          [soa.soaId, soa.accountNo, soa.payee, soa.developer, soa.site, soa.month, soa.year].join(' '),
          soa.accountNo,
          q,
          snapshot,
          {
            fields: {
              soa: soa.soaId,
              acc: soa.accountNo,
              biller: soa.payee,
              dev: soa.developer,
              site: soa.site,
              month: soa.month,
              year: soa.year,
              type: soa.type,
            },
            flags: {
              link: Boolean((soa.link || '').trim()),
              arrear: (parseMoneyNumber(soa.arrear) ?? 0) > 0,
            },
            amount: parseMoneyNumber(soa.totalDue),
            dueDateIso: parseSheetDateToIso(soa.dueDate),
          }
        );
      })
      .sort((a, b) =>
        compareByDeveloperThenPayee(
          { developer: a.developer, payee: a.payee, accountNo: a.accountNo },
          { developer: b.developer, payee: b.payee, accountNo: b.accountNo }
        )
      );
  }, [snapshot, sourceSearch, sourceOriginFilter]);

  // Lookup map of active RFP SOA IDs so we don't offer already-RFP'd Online Payments
  const activeRfpSoaIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of snapshot?.rfpAll || []) {
      if (!r.isCancelled && r.requestId) {
        set.add(r.requestId.trim().toLowerCase());
      }
    }
    return set;
  }, [snapshot]);

  const soaByIdMap = useMemo(() => {
    const map = new Map<string, SoaRecord>();
    for (const s of snapshot?.soaAll || []) {
      if (s.soaId) map.set(s.soaId.trim().toLowerCase(), s);
    }
    return map;
  }, [snapshot]);

  // Eligible Online Payment records for Liquidation RFP
  // Sorted strictly by Developer -> Payee -> Account No
  const eligibleOnlinePayments = useMemo(() => {
    if (!snapshot) return [];
    const q = sourceSearch.trim().toLowerCase();
    return snapshot.onlinePaymentRows
      .filter((op) => {
        if (isMovedToChequeStatus(op.status)) return false;
        const stLow = (op.status || '').toLowerCase();
        if (
          stLow.includes('liquidat') ||
          stLow.includes('rfp created') ||
          stLow.includes('consolidated into') ||
          stLow.includes('cancel')
        ) {
          return false;
        }
        if (op.soaId && activeRfpSoaIds.has(op.soaId.trim().toLowerCase())) return false;
        if (onlinePaidOnly && !isOnlinePaymentRecordPaid(op)) return false;
        if (sourceOriginFilter === 'migrated' && !isMigratedSoaId(op.soaId)) return false;
        if (sourceOriginFilter === 'fresh' && isMigratedSoaId(op.soaId)) return false;
        if (!q) return true;
        const isPaidOp = isOnlinePaymentRecordPaid(op);
        return matchesAccountAwareQuery(
          [op.soaId, op.accountNo, op.payee, op.developer, op.month, op.year, op.status, op.sourceFund || '', op.paymentRef || ''].join(' '),
          op.accountNo,
          q,
          snapshot,
          {
            fields: {
              soa: op.soaId,
              acc: op.accountNo,
              biller: op.payee,
              dev: op.developer,
              month: op.month,
              year: op.year,
              status: op.status,
              fund: op.sourceFund,
              ref: op.paymentRef,
            },
            flags: {
              online: true,
              paid: isPaidOp,
              fee:
                (parseMoneyNumber(op.transactionFee) ?? 0) +
                  (parseMoneyNumber(op.transferFee) ?? 0) >
                0,
              link: Boolean((op.link || '').trim()),
            },
            amount: parseMoneyNumber(op.actualAmountPaid || op.totalDue),
            dueDateIso: parseSheetDateToIso(op.dueDate),
            isSettledOrClosed: isPaidOp,
          }
        );
      })
      .sort((a, b) => {
        const soaA = a.soaId ? soaByIdMap.get(a.soaId.trim().toLowerCase()) : undefined;
        const soaB = b.soaId ? soaByIdMap.get(b.soaId.trim().toLowerCase()) : undefined;
        return compareByDeveloperThenPayee(
          {
            developer: a.developer || soaA?.developer || '',
            payee: a.payee || soaA?.payee || '',
            accountNo: a.accountNo,
          },
          {
            developer: b.developer || soaB?.developer || '',
            payee: b.payee || soaB?.payee || '',
            accountNo: b.accountNo,
          }
        );
      });
  }, [snapshot, sourceSearch, sourceOriginFilter, activeRfpSoaIds, onlinePaidOnly, soaByIdMap]);

  const selectedKeySet = useMemo(
    () =>
      new Set(
        selectedLines.map((l) => `${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}`)
      ),
    [selectedLines]
  );

  // Set of existing non-bill SOA keys already attached as connected fees to a selected parent bill
  const attachedExistingFeeSoaKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const l of selectedLines) {
      const acctNorm = normalizeAccountKey(l.accountNo);
      for (const fee of l.attachedFees || []) {
        if (fee.existingSoaId) {
          set.add(`${fee.existingSoaId.trim().toLowerCase()}|${acctNorm}`);
        }
      }
    }
    return set;
  }, [selectedLines]);

  const buildEmptyFeeChecks = useCallback(
    (): Record<RfpAdditionalFeeType, { enabled: boolean; amount: string }> => ({
      'Transfer Fee': { enabled: false, amount: '' },
      'Transaction Fee': { enabled: false, amount: '' },
      'Recon Fee': { enabled: false, amount: '' },
      'Membership Fee': { enabled: false, amount: '' },
      Surcharge: { enabled: false, amount: '' },
      Penalties: { enabled: false, amount: '' },
    }),
    []
  );

  // Find all un-RFP'd, non-cancelled non-bill SOAs connected to a given Account No (+ equivalent accounts) & Period
  const findConnectedNonBillSoas = useCallback(
    (accountNo: string, year: string, month: string, excludeSoaId?: string): SoaRecord[] => {
      if (!snapshot) return [];
      const normAcct = normalizeAccountKey(accountNo);
      if (!normAcct) return [];
      const equivSet =
        snapshot.accountEquivalenceMap?.get(normAcct) || new Set<string>([normAcct]);
      const yr = (year || '').trim();
      const mo = (month || '').trim().toLowerCase();
      const excl = (excludeSoaId || '').trim().toLowerCase();

      return snapshot.soaWithoutRfp.filter((s) => {
        if (s.isCancelled || s.hasRfp || !s.requiresDisbursement) return false;
        if (!isNonBillConnectedSoaType(s.type)) return false;
        if (excl && s.soaId.trim().toLowerCase() === excl) return false;
        const sNorm = normalizeAccountKey(s.accountNo);
        if (!sNorm || !equivSet.has(sNorm)) return false;
        if (yr && s.year.trim() && s.year.trim() !== yr) return false;
        if (mo && s.month.trim() && s.month.trim().toLowerCase() !== mo) return false;
        return true;
      });
    },
    [snapshot]
  );

  // Strict Same-Developer, Same-Payee & Same-SME-Type lock derived from the first selected account
  const lockedDeveloper = selectedLines.length > 0 ? selectedLines[0].developer.trim() : '';
  const lockedPayee = selectedLines.length > 0 ? selectedLines[0].biller.trim() : '';
  const lockedSmeType =
    selectedLines.length > 0
      ? (smeTypeByNormAcc.get(normalizeAccountKey(selectedLines[0].accountNo)) || '').trim()
      : '';

  const matchesLockedGroup = useCallback(
    (developer: string, payee: string, accountNo?: string): boolean => {
      if (selectedLines.length === 0) return true;
      const devMatch = normGroupVal(developer) === normGroupVal(lockedDeveloper);
      const payeeMatch = normGroupVal(payee) === normGroupVal(lockedPayee);
      if (!devMatch || !payeeMatch) return false;
      if (accountNo !== undefined && lockedSmeType) {
        const candidateSme = (smeTypeByNormAcc.get(normalizeAccountKey(accountNo)) || '').trim();
        if (normGroupVal(candidateSme) !== normGroupVal(lockedSmeType)) return false;
      }
      return true;
    },
    [selectedLines.length, lockedDeveloper, lockedPayee, lockedSmeType, smeTypeByNormAcc]
  );

  const syncPendingLockWithLines = useCallback(
    (nextLines: CreateRfpLineInput[]) => {
      if (!pendingPrintedDraft) return;
      if (nextLines.length === 0) {
        setPendingPrintedDraft(null);
        clearPendingRfpLock(currentUser.username);
        return;
      }
      const nextTotal = nextLines.reduce((sum, l) => sum + getRfpLineCombinedTotal(l), 0);
      const updated: PendingRfpLockRecord = {
        ...pendingPrintedDraft,
        totalAmount: Number(nextTotal.toFixed(2)),
        lines: nextLines.map((l) => ({
          ...l,
          attachedFees: l.attachedFees ? l.attachedFees.map((f) => ({ ...f })) : undefined,
        })),
      };
      setPendingPrintedDraft(updated);
      savePendingRfpLock(updated);
    },
    [pendingPrintedDraft, currentUser.username]
  );

  const buildSoaLineInput = useCallback(
    (soa: SoaRecord, attachedFees?: AttachedRfpFeeInput[]): CreateRfpLineInput => {
      const inferredFormatId = inferPreferredRfpFormatId(
        snapshot?.rfpFormatTemplates || [],
        soa.payee,
        soa.accountNo,
        snapshot
      );
      const ba = computeBeforeAfterDueInfo({
        amountBeforeDue: soa.amountBeforeDue,
        totalDue: soa.totalDue || soa.currentDue,
        dueDate: soa.dueDate,
        referenceDate: rfpDate || todayIsoDate(),
      });
      const resolvedAmount =
        ba.hasPositiveDiff && ba.recommendedAmountStr
          ? ba.recommendedAmountStr
          : soa.totalDue || soa.currentDue || '';
      return {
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
        amount: resolvedAmount,
        rfpFormatId: inferredFormatId,
        ...(attachedFees && attachedFees.length > 0 ? { attachedFees } : {}),
      };
    },
    [snapshot, rfpDate]
  );

  const openConnectedFeesModalForBill = useCallback(
    (
      billSoa: SoaRecord,
      connectedSoas: SoaRecord[],
      opts?: { replacePendingLock?: boolean }
    ) => {
      const selectedIds: Record<string, boolean> = {};
      for (const cs of connectedSoas) {
        selectedIds[cs.soaId] = true;
      }
      setConnectedFeesModal({
        mode: 'add',
        billSoa,
        billLabel: `${billSoa.accountNo} · ${billSoa.month} ${billSoa.year} (${billSoa.payee || 'Utility'})`,
        billedAmount: billSoa.totalDue || billSoa.currentDue || '',
        connectedSoas,
        selectedIds,
        replacePendingLock: opts?.replacePendingLock,
      });
    },
    []
  );

  const openEditConnectedFeesModal = useCallback(
    (lineIdx: number) => {
      const line = selectedLines[lineIdx];
      if (!line) return;
      const connectedSoas = findConnectedNonBillSoas(
        line.accountNo,
        line.year,
        line.month,
        line.soaId
      );
      const alreadyAttached = new Set(
        (line.attachedFees || [])
          .map((f) => (f.existingSoaId || '').trim().toLowerCase())
          .filter(Boolean)
      );
      const selectedIds: Record<string, boolean> = {};
      for (const cs of connectedSoas) {
        selectedIds[cs.soaId] = alreadyAttached.has(cs.soaId.trim().toLowerCase());
      }
      setConnectedFeesModal({
        mode: 'edit',
        editIndex: lineIdx,
        billLabel: `${line.accountNo} · ${line.month} ${line.year} (${line.biller || 'Utility'})`,
        billedAmount: line.amount,
        connectedSoas,
        selectedIds,
      });
    },
    [selectedLines, findConnectedNonBillSoas]
  );

  const handleSaveConnectedFeesModal = (includeSelected: boolean) => {
    if (!connectedFeesModal) return;
    const chosenSoas = includeSelected
      ? connectedFeesModal.connectedSoas.filter((s) => connectedFeesModal.selectedIds[s.soaId])
      : [];
    const attachedFees: AttachedRfpFeeInput[] = chosenSoas.map((s) => ({
      id: `existing:${s.soaId}`,
      type: s.type || 'Fee',
      amount: s.totalDue || s.currentDue || '0',
      existingSoaId: s.soaId,
      existingSoaRowIndex: s.rowIndex,
      createNewSoa: false,
      link: s.link,
      submitted: s.dateSubmitted,
      dueDate: s.dueDate,
      dateFrom: s.from,
      dateTo: s.to,
    }));
    const chosenKeySet = new Set(
      chosenSoas.map((s) => `${s.soaId.toLowerCase()}|${normalizeAccountKey(s.accountNo)}`)
    );

    if (connectedFeesModal.mode === 'add' && connectedFeesModal.billSoa) {
      const billSoa = connectedFeesModal.billSoa;
      if (connectedFeesModal.replacePendingLock) {
        setPendingPrintedDraft(null);
        clearPendingRfpLock(currentUser.username);
        setError(null);
        setSelectedLines([buildSoaLineInput(billSoa, attachedFees)]);
        setStatusNotice(
          `Discarded pending draft lock and started a new RFP draft with ${billSoa.accountNo}${
            attachedFees.length > 0 ? ` (+${attachedFees.length} connected fee SOA${attachedFees.length > 1 ? 's' : ''})` : ''
          }.`
        );
      } else {
        setError(null);
        // Remove any of the newly attached connected SOAs if they were previously selected standalone
        const baseLines = selectedLines.filter(
          (l) => !chosenKeySet.has(`${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}`)
        );
        const nextLines = [...baseLines, buildSoaLineInput(billSoa, attachedFees)];
        setSelectedLines(nextLines);
        if (pendingPrintedDraft) {
          syncPendingLockWithLines(nextLines);
        }
      }
    } else if (
      connectedFeesModal.mode === 'edit' &&
      connectedFeesModal.editIndex !== undefined
    ) {
      const editIdx = connectedFeesModal.editIndex;
      const nextLines = selectedLines
        .filter(
          (l, idx) =>
            idx === editIdx ||
            !chosenKeySet.has(`${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}`)
        )
        .map((l) => {
          const targetLine = selectedLines[editIdx];
          if (
            targetLine &&
            l.soaId === targetLine.soaId &&
            normalizeAccountKey(l.accountNo) === normalizeAccountKey(targetLine.accountNo)
          ) {
            // Preserve any new-SOA fees (if applicable) and replace existing-SOA fees with updated selection
            const preservedNewFees = (l.attachedFees || []).filter((f) => f.createNewSoa);
            const merged = [...attachedFees, ...preservedNewFees];
            return {
              ...l,
              attachedFees: merged.length > 0 ? merged : undefined,
            };
          }
          return l;
        });
      setSelectedLines(nextLines);
      if (pendingPrintedDraft) {
        syncPendingLockWithLines(nextLines);
      }
    }
    setConnectedFeesModal(null);
  };

  const toggleSelectSoa = (soa: SoaRecord) => {
    const key = `${soa.soaId.toLowerCase()}|${normalizeAccountKey(soa.accountNo)}`;
    const foreignLock = soa.soaId
      ? getForeignLock(softLocksByKey, buildRfpSoaLockKey(soa.soaId), currentUser.username)
      : null;
    if (foreignLock && !selectedKeySet.has(key)) {
      setError(
        `Account ${soa.accountNo} (${soa.month} ${soa.year}) is currently ${
          foreignLock.mode === 'printing' ? 'being printed for RFP' : 'selected in Create RFP'
        } by ${foreignLock.ownerName || foreignLock.ownerUsername}.`
      );
      return;
    }

    // If this non-bill SOA is already attached inside a selected parent bill, open its connected-fee editor
    if (attachedExistingFeeSoaKeySet.has(key)) {
      const parentIdx = selectedLines.findIndex((l) =>
        (l.attachedFees || []).some(
          (f) =>
            f.existingSoaId &&
            `${f.existingSoaId.trim().toLowerCase()}|${normalizeAccountKey(l.accountNo)}` === key
        )
      );
      if (parentIdx !== -1) {
        openEditConnectedFeesModal(parentIdx);
      }
      return;
    }

    if (selectedKeySet.has(key)) {
      if (pendingPrintedDraft) {
        if (selectedLines.length <= 1) {
          requestDiscardPendingPrintedDraftConfirm();
          return;
        }
        onRequestConfirm({
          title: 'Remove SOA From Locked Pending RFP?',
          description: `You already opened Print View for this RFP without saving its official RFP Number. Remove Account ${soa.accountNo} (${soa.month} ${soa.year}) from the pending RFP draft? Only modify if you have NOT saved the RFP in your external RFP system yet.`,
          confirmLabel: 'Remove From Pending Draft',
          tone: 'danger',
          onConfirm: async () => {
            const nextLines = selectedLines.filter(
              (l) => `${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}` !== key
            );
            setSelectedLines(nextLines);
            syncPendingLockWithLines(nextLines);
          },
        });
        return;
      }
      setSelectedLines((prev) =>
        prev.filter(
          (l) => `${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}` !== key
        )
      );
      return;
    }

    const connectedNonBills = !isNonBillConnectedSoaType(soa.type)
      ? findConnectedNonBillSoas(soa.accountNo, soa.year, soa.month, soa.soaId)
      : [];

    if (pendingPrintedDraft) {
      const sameGroup = matchesLockedGroup(soa.developer, soa.payee, soa.accountNo);
      if (!sameGroup) {
        onRequestConfirm({
          title: 'Confirm Creating a New RFP? Official RFP # Still Pending',
          description: `You already opened Print View${pendingPrintedDraft.wasPrinted ? ' and printed attachments' : ''} for ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'} (${pendingPrintedDraft.lines.length} bill${pendingPrintedDraft.lines.length === 1 ? '' : 's'}, ${formatPesoDisplay(String(pendingPrintedDraft.totalAmount))}) without saving its RFP Number. If you created that RFP in the other system, click Cancel and enter its RFP Number first. Only start a new RFP for ${soa.developer || '—'} · ${soa.payee || '—'} if NO RFP was created.`,
          details: [
            `Pending Locked Draft: ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || '—'} (${pendingPrintedDraft.lines.length} bills)`,
            `New SOA Requested: ${soa.accountNo} · ${soa.developer || '—'} · ${soa.payee || '—'} (${soa.month} ${soa.year})`,
          ],
          confirmLabel: 'No RFP Created — Discard & Start New RFP',
          tone: 'danger',
          onConfirm: async () => {
            if (connectedNonBills.length > 0) {
              openConnectedFeesModalForBill(soa, connectedNonBills, { replacePendingLock: true });
              return;
            }
            setPendingPrintedDraft(null);
            clearPendingRfpLock(currentUser.username);
            setError(null);
            setSelectedLines([buildSoaLineInput(soa)]);
            setStatusNotice(
              `Discarded pending draft lock and started a new RFP draft with ${soa.accountNo}.`
            );
          },
        });
        return;
      }

      onRequestConfirm({
        title: 'Add New SOA While Official RFP Number Is Pending?',
        description: `Print View was already opened${pendingPrintedDraft.wasPrinted ? ' and printed' : ''} for ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'} without saving an RFP Number. If you already saved that RFP in your external RFP system, click Cancel and record its RFP Number first before creating a new RFP. Only add Account ${soa.accountNo} (${soa.month} ${soa.year}) if this RFP is still unfinalized.`,
        details: [
          `Existing Pending Bills: ${pendingPrintedDraft.lines.length} · Current Total: ${formatPesoDisplay(String(pendingPrintedDraft.totalAmount))}`,
          `SOA to Add: ${soa.accountNo} · ${soa.month} ${soa.year} · ${formatPesoDisplay(soa.totalDue || soa.currentDue)}`,
        ],
        confirmLabel: 'Yes, Add SOA to Pending Draft',
        tone: 'primary',
        onConfirm: async () => {
          if (connectedNonBills.length > 0) {
            openConnectedFeesModalForBill(soa, connectedNonBills);
            return;
          }
          setError(null);
          const nextLines = [...selectedLines, buildSoaLineInput(soa)];
          setSelectedLines(nextLines);
          syncPendingLockWithLines(nextLines);
        },
      });
      return;
    }

    if (!matchesLockedGroup(soa.developer, soa.payee, soa.accountNo)) {
      setError(
        `Each RFP must belong to the same Developer (${lockedDeveloper || '—'}), Payee (${lockedPayee || '—'})${lockedSmeType ? `, and SME Type (${lockedSmeType})` : ''}. Clear selection to switch.`
      );
      return;
    }

    if (connectedNonBills.length > 0) {
      openConnectedFeesModalForBill(soa, connectedNonBills);
      return;
    }

    setError(null);
    setSelectedLines((prev) => [...prev, buildSoaLineInput(soa)]);
  };

  const commitSelectOnlineLine = (
    op: OnlinePaymentRecord,
    billedAmount: string,
    onlineReceipt: EncodeOrEntryInput,
    attachedFees: AttachedRfpFeeInput[]
  ) => {
    const matchedSoa = op.soaId ? soaByIdMap.get(op.soaId.trim().toLowerCase()) : undefined;
    const resolvedDev = op.developer || matchedSoa?.developer || '';
    const resolvedPayee = op.payee || matchedSoa?.payee || '';

    setError(null);
    const inferredFormatId = inferPreferredRfpFormatId(
      snapshot?.rfpFormatTemplates || [],
      resolvedPayee,
      op.accountNo,
      snapshot
    );

    const line: CreateRfpLineInput = {
      soaId: op.soaId,
      accountNo: op.accountNo,
      year: op.year,
      month: op.month,
      transactionType: op.type || matchedSoa?.type || 'Bills',
      biller: resolvedPayee,
      site: matchedSoa?.site || '',
      developer: resolvedDev,
      submitted: matchedSoa?.dateSubmitted || op.dateAdded || '',
      link: op.link || matchedSoa?.link || '',
      dateFrom: matchedSoa?.from || '',
      dateTo: matchedSoa?.to || '',
      dueDate: op.dueDate || matchedSoa?.dueDate || '',
      consumption: matchedSoa?.consumption || '',
      amount: billedAmount || op.totalDue || op.amountBeforeDue || matchedSoa?.totalDue || '',
      rfpFormatId: inferredFormatId,
      onlinePaymentRowIndex: op.rowIndex,
      priorOnlineStatus: (op.status || '').trim() || 'Pending',
      onlineReceipt,
      ...(attachedFees.length > 0 ? { attachedFees } : {}),
    };
    const nextLines = [...selectedLines, line];
    setSelectedLines(nextLines);
    if (pendingPrintedDraft) {
      syncPendingLockWithLines(nextLines);
    }
  };

  const toggleSelectOnline = (op: OnlinePaymentRecord) => {
    const key = `${op.soaId.toLowerCase()}|${normalizeAccountKey(op.accountNo)}`;
    const foreignLock = op.soaId
      ? getForeignLock(softLocksByKey, buildRfpSoaLockKey(op.soaId), currentUser.username)
      : null;
    if (foreignLock && !selectedKeySet.has(key)) {
      setError(
        `Online payment ${op.accountNo} (${op.month} ${op.year}) is currently ${
          foreignLock.mode === 'printing' ? 'being printed for RFP' : 'selected in Create RFP'
        } by ${foreignLock.ownerName || foreignLock.ownerUsername}.`
      );
      return;
    }
    if (selectedKeySet.has(key)) {
      if (pendingPrintedDraft) {
        if (selectedLines.length <= 1) {
          requestDiscardPendingPrintedDraftConfirm();
          return;
        }
        onRequestConfirm({
          title: 'Remove Online Payment From Locked Pending RFP?',
          description: `Print View was already opened for this RFP without saving an official RFP Number. Remove Account ${op.accountNo} (${op.month} ${op.year}) from the pending RFP draft?`,
          confirmLabel: 'Remove From Pending Draft',
          tone: 'danger',
          onConfirm: async () => {
            const nextLines = selectedLines.filter(
              (l) => `${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}` !== key
            );
            setSelectedLines(nextLines);
            syncPendingLockWithLines(nextLines);
          },
        });
        return;
      }
      setSelectedLines((prev) =>
        prev.filter(
          (l) => `${l.soaId.toLowerCase()}|${normalizeAccountKey(l.accountNo)}` !== key
        )
      );
      return;
    }

    const matchedSoa = op.soaId ? soaByIdMap.get(op.soaId.trim().toLowerCase()) : undefined;
    const resolvedDev = op.developer || matchedSoa?.developer || '';
    const resolvedPayee = op.payee || matchedSoa?.payee || '';

    const openReceiptPopup = () => {
      const dueDateRef = op.dueDate || matchedSoa?.dueDate || '';
      const beforeDueRef = op.amountBeforeDue || matchedSoa?.amountBeforeDue || '';
      const afterDueRef = matchedSoa?.totalDue || op.totalDue || '';
      const receiptDateInit = (op.paymentDate && op.paymentDate.trim()) || todayIsoDate();
      const ba = computeBeforeAfterDueInfo({
        amountBeforeDue: beforeDueRef,
        totalDue: afterDueRef,
        dueDate: dueDateRef,
        referenceDate: receiptDateInit,
      });
      const nativeActualPaid = (op.actualAmountPaid || '').trim();
      const baseBilled =
        nativeActualPaid ||
        (ba.hasPositiveDiff && ba.recommendedAmountStr
          ? ba.recommendedAmountStr
          : op.totalDue || op.amountBeforeDue || matchedSoa?.totalDue || '');
      const connectedSoas = findConnectedNonBillSoas(op.accountNo, op.year, op.month, op.soaId);
      const selectedConnectedSoaIds: Record<string, boolean> = {};
      for (const cs of connectedSoas) {
        selectedConnectedSoaIds[cs.soaId] = true;
      }
      const initialFeeChecks = buildEmptyFeeChecks();
      const existingConnectedFeeTypes = new Set(
        connectedSoas.map((cs) => (cs.type || '').trim().toLowerCase())
      );
      const nativeTxNum = parseMoneyNumber(op.transactionFee || '') ?? 0;
      const nativeTrNum = parseMoneyNumber(op.transferFee || '') ?? 0;
      if (nativeTxNum > 0 && !existingConnectedFeeTypes.has('transaction fee')) {
        initialFeeChecks['Transaction Fee'] = { enabled: true, amount: String(nativeTxNum) };
      }
      if (nativeTrNum > 0 && !existingConnectedFeeTypes.has('transfer fee')) {
        initialFeeChecks['Transfer Fee'] = { enabled: true, amount: String(nativeTrNum) };
      }
      setOnlineReceiptModal({
        mode: 'add',
        op,
        billedAmount: baseBilled,
        dueDate: dueDateRef,
        amountBeforeDue: beforeDueRef,
        amountAfterDue: afterDueRef,
        entry: {
          accountNo: op.accountNo || '',
          receiptType: 'E-Payment Confirmation',
          receiptNo: (op.paymentRef || '').trim(),
          receiptDate: receiptDateInit,
          amount: baseBilled,
        },
        confirmedPaid: true,
        feeChecks: initialFeeChecks,
        connectedSoas,
        selectedConnectedSoaIds,
      });
    };

    if (pendingPrintedDraft) {
      const sameGroup = matchesLockedGroup(resolvedDev, resolvedPayee, op.accountNo);
      if (!sameGroup) {
        onRequestConfirm({
          title: 'Confirm Creating a New RFP? Official RFP # Still Pending',
          description: `You already opened Print View${pendingPrintedDraft.wasPrinted ? ' and printed attachments' : ''} for ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'} without saving its RFP Number. If you already created that RFP in the other system, click Cancel and enter its RFP Number first. Only start a new RFP for ${resolvedDev || '—'} · ${resolvedPayee || '—'} if NO RFP was created.`,
          confirmLabel: 'No RFP Created — Discard & Start New RFP',
          tone: 'danger',
          onConfirm: async () => {
            setPendingPrintedDraft(null);
            clearPendingRfpLock(currentUser.username);
            setSelectedLines([]);
            openReceiptPopup();
          },
        });
        return;
      }

      onRequestConfirm({
        title: 'Add Online Payment While Official RFP Number Is Pending?',
        description: `Print View was already opened for ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'} without saving an RFP Number. Confirm you have NOT finalized that RFP in your external system yet and want to add Account ${op.accountNo} (${op.month} ${op.year}).`,
        confirmLabel: 'Yes, Add to Pending Draft',
        tone: 'primary',
        onConfirm: async () => {
          openReceiptPopup();
        },
      });
      return;
    }

    if (!matchesLockedGroup(resolvedDev, resolvedPayee, op.accountNo)) {
      setError(
        `Each RFP must belong to the same Developer (${lockedDeveloper || '—'}), Payee (${lockedPayee || '—'})${lockedSmeType ? `, and SME Type (${lockedSmeType})` : ''}. Clear selection to switch.`
      );
      return;
    }

    openReceiptPopup();
  };

  const openEditOnlineReceiptModal = (lineIdx: number) => {
    const line = selectedLines[lineIdx];
    if (!line || !line.onlineReceipt) return;
    const connectedSoas = findConnectedNonBillSoas(
      line.accountNo,
      line.year,
      line.month,
      line.soaId
    );
    const feeChecks = buildEmptyFeeChecks();
    const selectedConnectedSoaIds: Record<string, boolean> = {};
    const existingSelectedSet = new Set<string>();

    for (const f of line.attachedFees || []) {
      if (f.createNewSoa) {
        const matchedFeeType = RFP_ADDITIONAL_FEE_TYPES.find(
          (ft) => ft.toLowerCase() === f.type.trim().toLowerCase()
        );
        if (matchedFeeType) {
          feeChecks[matchedFeeType] = { enabled: true, amount: f.amount };
        }
      } else if (f.existingSoaId) {
        existingSelectedSet.add(f.existingSoaId.trim().toLowerCase());
      }
    }
    for (const cs of connectedSoas) {
      selectedConnectedSoaIds[cs.soaId] = existingSelectedSet.has(cs.soaId.trim().toLowerCase());
    }

    const matchedLineSoa = line.soaId ? soaByIdMap.get(line.soaId.trim().toLowerCase()) : undefined;
    setOnlineReceiptModal({
      mode: 'edit',
      editIndex: lineIdx,
      billedAmount: line.amount,
      dueDate: line.dueDate || matchedLineSoa?.dueDate || '',
      amountBeforeDue: matchedLineSoa?.amountBeforeDue || '',
      amountAfterDue: matchedLineSoa?.totalDue || line.amount,
      entry: { ...line.onlineReceipt },
      confirmedPaid: true,
      feeChecks,
      connectedSoas,
      selectedConnectedSoaIds,
    });
  };

  const handleSaveOnlineReceiptModal = () => {
    if (!onlineReceiptModal) return;
    const {
      entry,
      billedAmount,
      confirmedPaid,
      mode,
      op,
      editIndex,
      feeChecks,
      connectedSoas,
      selectedConnectedSoaIds,
    } = onlineReceiptModal;
    if (!confirmedPaid || !entry.receiptType.trim() || !entry.receiptNo.trim() || !entry.receiptDate.trim()) {
      return;
    }

    const attachedFees: AttachedRfpFeeInput[] = [];
    // 1. Existing connected non-bill SOAs checked by the user
    for (const cs of connectedSoas) {
      if (selectedConnectedSoaIds[cs.soaId]) {
        attachedFees.push({
          id: `existing:${cs.soaId}`,
          type: cs.type || 'Fee',
          amount: cs.totalDue || cs.currentDue || '0',
          existingSoaId: cs.soaId,
          existingSoaRowIndex: cs.rowIndex,
          createNewSoa: false,
          link: cs.link,
          submitted: cs.dateSubmitted,
          dueDate: cs.dueDate,
          dateFrom: cs.from,
          dateTo: cs.to,
        });
      }
    }
    // 2. New fee checkboxes (will auto-create SOA rows on RFP save)
    for (const feeType of RFP_ADDITIONAL_FEE_TYPES) {
      const cfg = feeChecks[feeType];
      if (!cfg?.enabled) continue;
      const num = parseMoneyNumber(cfg.amount) ?? 0;
      if (num <= 0) {
        return; // button disabled anyway, guard defensively
      }
      attachedFees.push({
        id: `new:${feeType}`,
        type: feeType,
        amount: num.toFixed(2),
        createNewSoa: true,
      });
    }

    const billedNum = parseMoneyNumber(billedAmount) ?? 0;
    const feeTotalNum = attachedFees.reduce(
      (sum, f) => sum + (parseMoneyNumber(f.amount) ?? 0),
      0
    );
    const combinedTotal = Number((billedNum + feeTotalNum).toFixed(2));
    const cleanBilledStr = billedAmount.trim() || entry.amount.trim();

    const cleanEntry: EncodeOrEntryInput = {
      accountNo: entry.accountNo.trim(),
      receiptType: entry.receiptType.trim(),
      receiptNo: entry.receiptNo.trim(),
      receiptDate: entry.receiptDate.trim(),
      amount: combinedTotal > 0 ? combinedTotal.toFixed(2) : cleanBilledStr,
    };

    if (mode === 'add' && op) {
      commitSelectOnlineLine(op, cleanBilledStr, cleanEntry, attachedFees);
    } else if (mode === 'edit' && editIndex !== undefined) {
      const nextLines = selectedLines.map((l, idx) =>
        idx === editIndex
          ? {
              ...l,
              amount: cleanBilledStr || l.amount,
              onlineReceipt: cleanEntry,
              attachedFees: attachedFees.length > 0 ? attachedFees : undefined,
            }
          : l
      );
      setSelectedLines(nextLines);
      if (pendingPrintedDraft) {
        syncPendingLockWithLines(nextLines);
      }
    }
    setOnlineReceiptModal(null);
  };

  const selectedDevelopers = useMemo(
    () => Array.from(new Set(selectedLines.map((l) => l.developer.trim()).filter(Boolean))),
    [selectedLines]
  );

  const selectedTotal = useMemo(
    () =>
      Number(
        selectedLines.reduce((sum, l) => sum + getRfpLineCombinedTotal(l), 0).toFixed(2)
      ),
    [selectedLines]
  );

  const selectedFeesTotal = useMemo(
    () =>
      Number(
        selectedLines.reduce((sum, l) => sum + getRfpLineFeeTotal(l), 0).toFixed(2)
      ),
    [selectedLines]
  );

  const selectedPayees = useMemo(
    () => Array.from(new Set(selectedLines.map((l) => l.biller.trim()).filter(Boolean))),
    [selectedLines]
  );

  const hasMixedDeveloperOrPayee = selectedDevelopers.length > 1 || selectedPayees.length > 1;

  const availableRfpTemplates = useMemo(
    () => snapshot?.rfpFormatTemplates || [],
    [snapshot?.rfpFormatTemplates]
  );

  // Per-entry format lookup map for currently selected draft lines
  const draftEntryFormatIds = useMemo(() => {
    const map: Record<string, string> = {};
    for (const l of selectedLines) {
      const fKey = buildRfpEntryFormatKey(l);
      if (l.rfpFormatId) {
        map[fKey] = l.rfpFormatId;
      } else if (availableRfpTemplates[0]) {
        map[fKey] = availableRfpTemplates[0].id;
      }
    }
    return map;
  }, [selectedLines, availableRfpTemplates]);

  const selectedEbankingEntry = useMemo(() => {
    if (rfpPayType !== 'E-Banking') return undefined;
    const raw = expectedEbanking || snapshot?.ebankingLookups?.[0]?.accountName || '';
    return resolveEbankingLookup(snapshot?.ebankingLookups, raw);
  }, [rfpPayType, expectedEbanking, snapshot?.ebankingLookups]);

  const buildDraftPrintGroup = useCallback(
    (
      lines: CreateRfpLineInput[],
      source: CreateSource,
      payTypeVal: string,
      rfpDateVal: string,
      ebankingVal: string,
      rfpNoVal: string
    ): RfpBatchGroup => {
      const payTypeResolved = payTypeVal === 'E-Banking' ? 'E-Banking' : 'Cheque';
      const resolvedEbEntry =
        payTypeResolved === 'E-Banking'
          ? resolveEbankingLookup(
              snapshot?.ebankingLookups,
              ebankingVal || snapshot?.ebankingLookups?.[0]?.accountName || ''
            )
          : undefined;
      const ebankingResolved =
        payTypeResolved === 'E-Banking'
          ? resolvedEbEntry?.accountName ||
            ebankingVal ||
            snapshot?.ebankingLookups?.[0]?.accountName ||
            ''
          : '';
      const isOnline = source === 'online_liquidation';
      const draftRfpNo = rfpNoVal.trim();
      const totalAmt = Number(
        lines.reduce((sum, l) => sum + getRfpLineCombinedTotal(l), 0).toFixed(2)
      );
      const devs = Array.from(new Set(lines.map((l) => l.developer.trim()).filter(Boolean)));
      const payees = Array.from(new Set(lines.map((l) => l.biller.trim()).filter(Boolean)));

      const draftRows: RfpRecord[] = [];
      let negIdx = 1;
      for (const l of lines) {
        draftRows.push({
          rowIndex: -(negIdx++),
          requestId: l.soaId,
          accountNo: l.accountNo,
          year: l.year,
          month: l.month,
          transactionType: l.transactionType || 'Bills',
          accountStatus: 'ACTIVE',
          biller: l.biller,
          site: l.site,
          developer: l.developer,
          rfpCategory: isOnline ? 'Online Liquidation' : 'Regular',
          submitted: l.submitted,
          link: l.link,
          dateFrom: l.dateFrom,
          dateTo: l.dateTo,
          dueDate: l.dueDate,
          consumption: l.consumption,
          payType: payTypeResolved,
          rfpNo: draftRfpNo,
          rfpDate: rfpDateVal,
          rfpAmount: l.amount,
          rfpCancel: '',
          rfpStatus: 'Pending CV',
          cvNumber: '',
          cvDate: '',
          cvReceivedDate: '',
          paymentDate: '',
          expectedEbanking: ebankingResolved,
          isCancelled: false,
          isOnlineLiquidation: isOnline,
        });
        for (const fee of l.attachedFees || []) {
          const feeNum = parseMoneyNumber(fee.amount) ?? 0;
          if (feeNum <= 0) continue;
          draftRows.push({
            rowIndex: -(negIdx++),
            requestId: fee.existingSoaId || `NEW-SOA-${fee.type}`,
            accountNo: l.accountNo,
            year: l.year,
            month: l.month,
            transactionType: fee.type,
            accountStatus: 'ACTIVE',
            biller: l.biller,
            site: l.site,
            developer: l.developer,
            rfpCategory: isOnline ? 'Online Liquidation' : 'Regular',
            submitted: fee.submitted || l.submitted,
            link: fee.link || l.link,
            dateFrom: fee.dateFrom || l.dateFrom,
            dateTo: fee.dateTo || l.dateTo,
            dueDate: fee.dueDate || l.dueDate,
            consumption: '',
            payType: payTypeResolved,
            rfpNo: draftRfpNo,
            rfpDate: rfpDateVal,
            rfpAmount: feeNum.toFixed(2),
            rfpCancel: '',
            rfpStatus: 'Pending CV',
            cvNumber: '',
            cvDate: '',
            cvReceivedDate: '',
            paymentDate: '',
            expectedEbanking: ebankingResolved,
            isCancelled: false,
            isOnlineLiquidation: isOnline,
          });
        }
      }

      return {
        groupKey: `draft::${draftRfpNo}`,
        rfpNo: draftRfpNo,
        rfpDate: rfpDateVal,
        developer: devs[0] || '',
        billerSummary: payees.join(', ') || 'Utility',
        payType: payTypeResolved,
        isOnlineLiquidation: isOnline,
        isCancelled: false,
        isMultiAccount: lines.length > 1,
        accountCount: lines.length,
        totalAmount: totalAmt,
        cvNumber: '',
        cvDate: '',
        cvReceivedDate: '',
        paymentDate: '',
        expectedEbanking: ebankingResolved,
        cancelReason: '',
        stage: 'Pending CV',
        rows: draftRows,
        orReceipts: [],
      };
    },
    [snapshot?.ebankingLookups]
  );

  const buildPendingLockRecord = useCallback(
    (
      lines: CreateRfpLineInput[],
      source: CreateSource,
      payTypeVal: string,
      rfpDateVal: string,
      ebankingVal: string,
      prev: PendingRfpLockRecord | null,
      printedJobLabel?: string
    ): PendingRfpLockRecord => {
      const payTypeResolved = payTypeVal === 'E-Banking' ? 'E-Banking' : 'Cheque';
      const ebankingResolved =
        payTypeResolved === 'E-Banking'
          ? resolveEbankingLookup(
              snapshot?.ebankingLookups,
              ebankingVal || snapshot?.ebankingLookups?.[0]?.accountName || ''
            )?.accountName ||
            ebankingVal ||
            snapshot?.ebankingLookups?.[0]?.accountName ||
            ''
          : '';
      const totalAmt = Number(
        lines.reduce((sum, l) => sum + getRfpLineCombinedTotal(l), 0).toFixed(2)
      );
      const devs = Array.from(new Set(lines.map((l) => l.developer.trim()).filter(Boolean)));
      const payees = Array.from(new Set(lines.map((l) => l.biller.trim()).filter(Boolean)));
      const mergedJobs = printedJobLabel
        ? Array.from(new Set([...(prev?.printedJobs || []), printedJobLabel]))
        : prev?.printedJobs || [];
      return {
        username: currentUser.username,
        createSource: source,
        rfpPayType: payTypeResolved,
        rfpDate: rfpDateVal,
        expectedEbanking: ebankingResolved,
        developer: devs[0] || '',
        payee: payees.join(', ') || 'Utility',
        totalAmount: totalAmt,
        openedAt: prev?.openedAt || new Date().toISOString(),
        printedAt: printedJobLabel ? prev?.printedAt || new Date().toISOString() : prev?.printedAt,
        printedJobs: mergedJobs,
        wasPrinted: Boolean(prev?.wasPrinted || printedJobLabel),
        lines: lines.map((l) => ({
          ...l,
          attachedFees: l.attachedFees ? l.attachedFees.map((f) => ({ ...f })) : undefined,
        })),
      };
    },
    [currentUser.username, snapshot?.ebankingLookups]
  );

  const handleOpenDraftPrintWindow = async () => {
    if (!snapshot || selectedLines.length === 0) return;
    if (hasMixedDeveloperOrPayee) {
      setError('Each RFP must belong to the same Developer and same Payee before printing.');
      return;
    }
    if (
      pendingPrintedDraft &&
      buildRfpLinesSignature(pendingPrintedDraft.lines) !== buildRfpLinesSignature(selectedLines)
    ) {
      setError(
        `You already opened Print View for ${pendingPrintedDraft.developer || 'a pending packet'} · ${pendingPrintedDraft.payee || 'Utility'} without saving an official RFP Number. Click "Resume & Enter RFP #" above to finish saving it (or confirm no RFP was created) before opening another RFP.`
      );
      return;
    }
    setError(null);

    // Verify & acquire cross-user 'printing' soft-locks before opening Print View
    const lockItems = selectedLines
      .filter((l) => Boolean(l.soaId && l.soaId.trim()))
      .map((l) => ({
        key: buildRfpSoaLockKey(l.soaId),
        scope: 'rfp_soa' as const,
        label: `${l.accountNo} (${l.month} ${l.year})`,
        mode: 'printing' as const,
      }));
    if (lockItems.length > 0) {
      const lockRes = await acquireSoftLocks(dbConfig, {
        items: lockItems,
        ownerUsername: currentUser.username,
        ownerName: currentUser.fullName || currentUser.username,
      });
      if (lockRes.locks) setSoftLocks(lockRes.locks);
      if (!lockRes.acquired && lockRes.conflicts.length > 0) {
        const c = lockRes.conflicts[0];
        setError(
          `Cannot open Print View: "${c.label}" is currently ${
            c.mode === 'printing' ? 'being printed' : 'held'
          } by ${c.ownerName || c.ownerUsername}. Please wait or ask an Approver/Supervisor to Force Unlock.`
        );
        return;
      }
    }

    // Immediately engage persistent lock the moment Print View opens (even before clicking Print)
    const nextLock = buildPendingLockRecord(
      selectedLines,
      createSource,
      rfpPayType,
      rfpDate,
      selectedEbankingEntry?.accountName || expectedEbanking,
      pendingPrintedDraft
    );
    setPendingPrintedDraft(nextLock);
    savePendingRfpLock(nextLock);

    const draftGroup = buildDraftPrintGroup(
      selectedLines,
      createSource,
      rfpPayType,
      rfpDate,
      selectedEbankingEntry?.accountName || expectedEbanking,
      rfpNo
    );
    setPrintableIsDraft(true);
    setPrintableGroup(draftGroup);
  };

  const handleDraftPrinted = useCallback(
    (jobLabel: string) => {
      if (selectedLines.length === 0) return;
      setPendingPrintedDraft((prev) => {
        const next = buildPendingLockRecord(
          selectedLines,
          createSource,
          rfpPayType,
          rfpDate,
          selectedEbankingEntry?.accountName || expectedEbanking,
          prev,
          jobLabel
        );
        savePendingRfpLock(next);
        return next;
      });
    },
    [
      selectedLines,
      buildPendingLockRecord,
      createSource,
      rfpPayType,
      rfpDate,
      selectedEbankingEntry?.accountName,
      expectedEbanking,
    ]
  );

  const handleResumePendingPrintedDraft = useCallback(() => {
    if (!pendingPrintedDraft || !snapshot) return;
    setError(null);
    setActiveTab('create');
    setCreateSource(pendingPrintedDraft.createSource);
    setRfpPayType(pendingPrintedDraft.rfpPayType);
    setRfpDate(pendingPrintedDraft.rfpDate || todayIsoDate());
    setExpectedEbanking(pendingPrintedDraft.expectedEbanking || '');
    setSelectedLines(pendingPrintedDraft.lines.map((l) => ({ ...l })));

    const resumedGroup = buildDraftPrintGroup(
      pendingPrintedDraft.lines,
      pendingPrintedDraft.createSource,
      pendingPrintedDraft.rfpPayType,
      pendingPrintedDraft.rfpDate || todayIsoDate(),
      pendingPrintedDraft.expectedEbanking || '',
      rfpNo
    );
    setPrintableIsDraft(true);
    setPrintableGroup(resumedGroup);
  }, [pendingPrintedDraft, snapshot, buildDraftPrintGroup, rfpNo]);

  // Auto-resume into Print View when triggered from App-wide Lockout Overlay after refresh/reopen
  useEffect(() => {
    if (
      autoResumeLockToken > 0 &&
      autoResumeLockToken !== lastConsumedResumeTokenRef.current &&
      snapshot &&
      pendingPrintedDraft
    ) {
      lastConsumedResumeTokenRef.current = autoResumeLockToken;
      handleResumePendingPrintedDraft();
    }
  }, [autoResumeLockToken, snapshot, pendingPrintedDraft, handleResumePendingPrintedDraft]);

  const requestDiscardPendingPrintedDraftConfirm = () => {
    const target = pendingPrintedDraft;
    onRequestConfirm({
      title: 'Confirm No RFP Was Created — Cancel Pending Draft?',
      description: target
        ? `You opened Print View${target.wasPrinted ? ` and printed ${target.printedJobs.join(', ') || 'attachments'}` : ''} for ${target.developer || '—'} · ${target.payee || 'Utility'} (${target.lines.length} bill${target.lines.length === 1 ? '' : 's'}, ${formatPesoDisplay(String(target.totalAmount))}) without saving an official RFP Number. Only discard & unlock if you confirm NO RFP was created or saved in your external RFP system.`
        : 'Discard this pending pre-RFP draft and unlock the portal? Only proceed if NO RFP was created in your external RFP system.',
      details: target
        ? [
            `Developer: ${target.developer || '—'} · Payee: ${target.payee || '—'}`,
            `Bills: ${target.lines.length} · Total: ${formatPesoDisplay(String(target.totalAmount))}`,
            ...(target.wasPrinted
              ? [`Printed Items: ${target.printedJobs.join(', ') || 'Supporting Attachments'}`]
              : ['Print View was opened without saving an official RFP Number.']),
            'Warning: No RFP row will be saved to RFP_Request. If an RFP was already generated in the other system, click Cancel and save its RFP Number instead.',
          ]
        : ['Warning: No RFP row will be saved to RFP_Request.'],
      confirmLabel: 'Confirm No RFP Created — Unlock',
      tone: 'danger',
      onConfirm: async () => {
        setPendingPrintedDraft(null);
        clearPendingRfpLock(currentUser.username);
        if (printableIsDraft) {
          setPrintableGroup(null);
          setPrintableIsDraft(false);
        }
        setStatusNotice(
          'Pending RFP draft cancelled and portal unlocked. No RFP was recorded in RFP_Request.'
        );
      },
    });
  };

  const activeRfpGroups = useMemo(
    () => (snapshot?.rfpGroups || []).filter((g) => !g.isCancelled),
    [snapshot]
  );

  const isDuplicateActiveRfpNo = useMemo(() => {
    if (!isRfpNoFormatValid || selectedLines.length === 0) return false;
    const norm = rfpNo.trim().toLowerCase();
    const devNorm = lockedDeveloper.trim().toLowerCase();
    return activeRfpGroups.some(
      (g) =>
        g.rfpNo.trim().toLowerCase() === norm &&
        (g.developer || '').trim().toLowerCase() === devNorm
    );
  }, [isRfpNoFormatValid, selectedLines.length, rfpNo, lockedDeveloper, activeRfpGroups]);

  const missingOnlineReceiptLine = useMemo(() => {
    if (createSource !== 'online_liquidation') return undefined;
    return selectedLines.find(
      (l) => !l.onlineReceipt?.receiptNo?.trim() || !l.onlineReceipt?.receiptDate?.trim()
    );
  }, [createSource, selectedLines]);

  // Keep draft Print Window live-synced when user enters/edits RFP Number while Print Window is open
  const livePrintableGroup = useMemo<RfpBatchGroup | null>(() => {
    if (!printableGroup) return null;
    if (!printableIsDraft) return printableGroup;
    const liveRfpNo = rfpNo.trim();
    return {
      ...printableGroup,
      rfpNo: liveRfpNo,
      rfpDate,
      rows: printableGroup.rows.map((r) => ({
        ...r,
        rfpNo: liveRfpNo,
        rfpDate,
      })),
    };
  }, [printableGroup, printableIsDraft, rfpNo, rfpDate]);

  const cancelledRfpGroups = useMemo(() => {
    const liveCancelled = (snapshot?.rfpGroups || []).filter((g) => g.isCancelled);
    const migCancelled = snapshot?.migratedCancelledRfpGroups || [];
    return [...liveCancelled, ...migCancelled].sort((a, b) => {
      const dateCmp = (b.rfpDate || '').localeCompare(a.rfpDate || '');
      if (dateCmp !== 0) return dateCmp;
      return (b.rfpNo || '').localeCompare(a.rfpNo || '');
    });
  }, [snapshot]);

  const cancelledSourceCounts = useMemo(() => {
    let live = 0;
    let migrated = 0;
    for (const g of cancelledRfpGroups) {
      if (g.sourceOrigin === 'Migrated_Bills_2026') {
        migrated++;
      } else {
        live++;
        if (g.hasMigratedSource) migrated++;
      }
    }
    return { all: cancelledRfpGroups.length, live, migrated };
  }, [cancelledRfpGroups]);

  // Pre-computed RFP Aging map + bucket counts for Tab 2 (RFP Directory)
  const rfpAgingByKey = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeRfpGroupAging>>();
    for (const g of activeRfpGroups) {
      map.set(g.groupKey, computeRfpGroupAging(g));
    }
    return map;
  }, [activeRfpGroups]);

  const rfpAgingCounts = useMemo(() => {
    const counts = { open: 0, '0-3d': 0, '4-7d': 0, '8-14d': 0, '15d+': 0 };
    for (const g of activeRfpGroups) {
      const ag = rfpAgingByKey.get(g.groupKey);
      if (!ag || ag.isSettled || !ag.bucket) continue;
      counts.open += 1;
      counts[ag.bucket] += 1;
    }
    return counts;
  }, [activeRfpGroups, rfpAgingByKey]);

  // Filtered Active RFP Groups (Tab 2)
  const filteredRfpGroups = useMemo(() => {
    const q = rfpSearch.trim().toLowerCase();
    const list = activeRfpGroups.filter((g) => {
      if (stageFilter === 'ONLINE' && !g.isOnlineLiquidation) return false;
      if (stageFilter === 'REGULAR' && g.isOnlineLiquidation) return false;
      if (
        stageFilter !== 'ALL' &&
        stageFilter !== 'ONLINE' &&
        stageFilter !== 'REGULAR' &&
        g.stage !== stageFilter
      ) {
        return false;
      }
      if (agingFilter !== 'all') {
        const ag = rfpAgingByKey.get(g.groupKey);
        if (!ag || ag.isSettled || ag.bucket !== agingFilter) return false;
      }
      if ((rfpDateFrom || rfpDateTo) && !matchesIsoDateRange(g.rfpDate, rfpDateFrom, rfpDateTo)) {
        return false;
      }
      if (!q) return true;
      return matchesAccountAwareQuery(
        [
          g.rfpNo,
          g.developer,
          g.billerSummary,
          g.cvNumber,
          g.expectedEbanking,
          g.rfpDate,
          g.stage,
          ...g.rows.map((r) => `${r.accountNo} ${r.requestId} ${r.site}`),
        ].join(' '),
        g.rows.map((r) => r.accountNo),
        q,
        snapshot,
        {
          fields: {
            rfp: g.rfpNo,
            cv: g.cvNumber,
            dev: g.developer,
            biller: g.billerSummary,
            status: g.stage,
            site: g.rows.map((r) => r.site).filter(Boolean).join(' '),
            type: g.payType,
          },
          flags: {
            rfp: true,
            cv: Boolean((g.cvNumber || '').trim()),
            or: g.orReceipts.length > 0,
            online: Boolean(g.isOnlineLiquidation),
            paid: g.stage === 'Paid' || g.stage === 'Paid & Liquidated',
          },
          amount: g.totalAmount,
        }
      );
    });

    if (!sortOldestFirst) return list;
    return [...list].sort((a, b) => {
      const agA = rfpAgingByKey.get(a.groupKey);
      const agB = rfpAgingByKey.get(b.groupKey);
      const settledA = agA?.isSettled ? 1 : 0;
      const settledB = agB?.isSettled ? 1 : 0;
      if (settledA !== settledB) return settledA - settledB;
      return (agB?.days ?? -1) - (agA?.days ?? -1) || (b.totalAmount || 0) - (a.totalAmount || 0);
    });
  }, [
    activeRfpGroups,
    snapshot,
    stageFilter,
    agingFilter,
    sortOldestFirst,
    rfpAgingByKey,
    rfpSearch,
    rfpDateFrom,
    rfpDateTo,
  ]);

  // Eligible Pending CV / Cheque Released RFPs in Tab 2 for Temporary Force ADV / Zero Bill tool
  const visibleForceEligibleGroups = useMemo(
    () =>
      filteredRfpGroups.filter(
        (g) => !g.isCancelled && (g.stage === 'Pending CV' || g.stage === 'Cheque Released')
      ),
    [filteredRfpGroups]
  );

  const selectedForceGroups = useMemo(
    () =>
      activeRfpGroups.filter(
        (g) =>
          !g.isCancelled &&
          (g.stage === 'Pending CV' || g.stage === 'Cheque Released') &&
          selectedReleasingGroupKeys.has(g.groupKey)
      ),
    [activeRfpGroups, selectedReleasingGroupKeys]
  );

  const canUseForceAdvOrZero = Boolean(canForceAdvOrZero);

  // Filtered Cancelled RFP Groups (Tab 4 Historical Archive — Live 2027 + Legacy 2026 Migrated)
  const filteredCancelledRfpGroups = useMemo(() => {
    const q = cancelledSearch.trim().toLowerCase();
    return cancelledRfpGroups.filter((g) => {
      if (cancelledSourceFilter === 'live' && g.sourceOrigin === 'Migrated_Bills_2026') {
        return false;
      }
      if (
        cancelledSourceFilter === 'migrated' &&
        g.sourceOrigin !== 'Migrated_Bills_2026' &&
        !g.hasMigratedSource
      ) {
        return false;
      }
      if (
        (cancelledDateFrom || cancelledDateTo) &&
        !matchesIsoDateRange(g.rfpDate, cancelledDateFrom, cancelledDateTo)
      ) {
        return false;
      }
      if (!q) return true;
      const originKeywords =
        g.sourceOrigin === 'Migrated_Bills_2026'
          ? 'migrated 2026 legacy'
          : g.hasMigratedSource
          ? 'migrated 2026 promoted'
          : 'live 2027';
      return matchesAccountAwareQuery(
        [
          g.rfpNo,
          g.developer,
          g.billerSummary,
          g.cvNumber,
          g.expectedEbanking,
          g.cancelReason,
          g.rfpDate,
          originKeywords,
          ...g.rows.map((r) => `${r.accountNo} ${r.requestId} ${r.site} ${r.biller}`),
        ].join(' '),
        g.rows.map((r) => r.accountNo),
        q,
        snapshot
      );
    });
  }, [
    cancelledRfpGroups,
    snapshot,
    cancelledSearch,
    cancelledSourceFilter,
    cancelledDateFrom,
    cancelledDateTo,
  ]);

  // Filtered OR Register (Tab 3)
  const filteredOrRecords = useMemo(() => {
    if (!snapshot) return [];
    const q = orSearch.trim().toLowerCase();
    return snapshot.cvOrAll.filter((r) => {
      if (!q) return true;
      return matchesAccountAwareQuery(
        [r.developer, r.rfpNo, r.cvNo, r.receiptType, r.accountNo, r.receiptNo].join(' '),
        r.accountNo,
        q,
        snapshot
      );
    });
  }, [snapshot, orSearch]);

  // KPIs
  const kpis = useMemo(() => {
    const groups = snapshot?.rfpGroups || [];
    let pendingCv = 0;
    let chequeReleased = 0;
    let paidRegular = 0;
    let paidLiquidated = 0;
    for (const g of groups) {
      if (g.stage === 'Pending CV') pendingCv += 1;
      else if (g.stage === 'Cheque Released') chequeReleased += 1;
      else if (g.stage === 'Paid') paidRegular += 1;
      else if (g.stage === 'Paid & Liquidated') paidLiquidated += 1;
    }
    return {
      readyRegular: eligibleRegularSoas.length,
      readyOnline: eligibleOnlinePayments.length,
      pendingCv,
      chequeReleased,
      paidRegular,
      paidLiquidated,
    };
  }, [snapshot, eligibleRegularSoas.length, eligibleOnlinePayments.length]);

  /* ======================= ACTION HANDLERS ======================= */

  const manualSoaPayeeSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const entry of snapshot?.payMethodLookups || []) {
      if (entry.payee) set.add(entry.payee);
    }
    for (const entry of snapshot?.accountLookups || []) {
      if (entry.payee) set.add(entry.payee);
    }
    for (const item of snapshot?.forProcessAll || []) {
      if (item.payee) set.add(item.payee);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [snapshot]);

  const manualSoaRecommendedPayMethod = useMemo(() => {
    if (!snapshot || !manualSoaOpen) return '';
    return lookupRecommendedPayMethod(manualSoaForm.payee, snapshot.recommendedPayMethodMap);
  }, [snapshot, manualSoaOpen, manualSoaForm.payee]);

  const manualSoaDuplicates = useMemo(() => {
    if (!manualSoaOpen || !snapshot) return [];
    return findDuplicatesForForm(
      snapshot,
      manualSoaForm.accountNo,
      manualSoaForm.year,
      manualSoaForm.month,
      manualSoaForm.type
    );
  }, [
    manualSoaOpen,
    snapshot,
    manualSoaForm.accountNo,
    manualSoaForm.year,
    manualSoaForm.month,
    manualSoaForm.type,
  ]);

  const manualSoaMathCheck = useMemo(
    () =>
      manualSoaOpen
        ? computeSoaMathCheck(
            manualSoaForm.arrear,
            manualSoaForm.currentDue,
            manualSoaForm.totalDue,
            manualSoaForm.amountBeforeDue
          )
        : null,
    [manualSoaOpen, manualSoaForm.arrear, manualSoaForm.currentDue, manualSoaForm.totalDue]
  );

  const manualSoaTreatmentInfo = useMemo(
    () =>
      classifySoaBillingTreatment({
        type: manualSoaForm.type,
        arrear: manualSoaForm.arrear,
        currentDue: manualSoaForm.currentDue,
        totalDue: manualSoaForm.totalDue,
        isCancelled: isCancelledSoaType(manualSoaForm.type),
      }),
    [manualSoaForm.type, manualSoaForm.arrear, manualSoaForm.currentDue, manualSoaForm.totalDue]
  );

  const manualSoaTreatmentSummary = useMemo(
    () => formatSoaTreatmentSummary(manualSoaTreatmentInfo),
    [manualSoaTreatmentInfo]
  );

  const manualSoaBeforeAfterInfo = useMemo(
    () =>
      computeBeforeAfterDueInfo({
        amountBeforeDue: manualSoaForm.amountBeforeDue,
        totalDue: manualSoaForm.totalDue,
        dueDate: manualSoaForm.dueDate,
      }),
    [manualSoaForm.amountBeforeDue, manualSoaForm.totalDue, manualSoaForm.dueDate]
  );

  const manualSoaAdvanceSummary = useMemo(() => {
    if (!manualSoaOpen || !snapshot || !manualSoaForm.accountNo.trim()) return null;
    const ledger = buildAccountHistoricalLedger(manualSoaForm.accountNo, snapshot);
    if (ledger.length === 0) return null;
    return computeAccountAdvanceSummary(ledger);
  }, [manualSoaOpen, snapshot, manualSoaForm.accountNo]);

  const openManualSoaModalNow = () => {
    const existingIds = new Set(
      (snapshot?.soaAll || []).map((s) => s.soaId.trim().toLowerCase()).filter(Boolean)
    );
    const yr = String(new Date().getFullYear());
    const mo = SOA_MONTH_OPTIONS[new Date().getMonth()];
    setManualSoaError(null);
    setManualSoaForm({
      soaId: generateManualSoaId(existingIds, yr, mo),
      type: snapshot?.transactionTypes[0] || 'Bills',
      year: yr,
      month: mo,
      accountNo: '',
      payee: '',
      site: '',
      dateSubmitted: todayIsoDate(),
      link: '',
      developer: '',
      from: '',
      to: '',
      dueDate: '',
      gracePeriod: '',
      consumption: '',
      arrear: '',
      currentDue: '',
      amountBeforeDue: '',
      totalDue: '',
      isOneOff: false,
    });
    setManualSoaOpen(true);
  };

  const handleOpenManualSoa = () => {
    if (pendingPrintedDraft) {
      onRequestConfirm({
        title: 'Official RFP Number Pending — Add Manual SOA?',
        description: `Print View was already opened${pendingPrintedDraft.wasPrinted ? ' and printed' : ''} for ${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'} (${pendingPrintedDraft.lines.length} bill${pendingPrintedDraft.lines.length === 1 ? '' : 's'}) without saving an RFP Number. If you already created that RFP in your external system, click Cancel and enter its RFP Number first before encoding a new SOA.`,
        confirmLabel: 'Yes, Encode Manual SOA',
        tone: 'primary',
        onConfirm: async () => {
          openManualSoaModalNow();
        },
      });
      return;
    }
    openManualSoaModalNow();
  };

  const updateManualSoaField = <K extends keyof SoaFormValues>(
    key: K,
    value: SoaFormValues[K]
  ) => {
    setManualSoaForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'accountNo') {
        const val = String(value);
        const normVal = normalizeAccountKey(val);
        const found = snapshot?.accountLookups.find(
          (a) =>
            normalizeAccountKey(a.accountNo) === normVal ||
            (a.accountNoAlt && normalizeAccountKey(a.accountNoAlt) === normVal) ||
            (a.linkedAccountNos || []).some((lnk) => normalizeAccountKey(lnk) === normVal) ||
            a.compositeAccount.toLowerCase() === val.trim().toLowerCase()
        );
        if (found) {
          next.payee = found.payee || prev.payee;
          next.site = found.site || prev.site;
          next.developer = found.developer || prev.developer;
        }
      }
      // Parity with Bills Intake & For_Process: auto-sync Total Due (excluding positive arrears,
      // applying negative advance credits) whenever Total Due hasn't been customized.
      if (key === 'currentDue' || key === 'arrear') {
        const prevCalc = computeEffectiveSoaTotal(prev.arrear, prev.currentDue);
        const prevTotal = parseMoneyNumber(prev.totalDue);
        const isAutoSynced =
          !prev.totalDue.trim() ||
          (prevCalc.expectedTotal !== null &&
            prevTotal !== null &&
            Math.abs(prevTotal - prevCalc.expectedTotal) <= 0.01);
        if (isAutoSynced) {
          const nextCalc = computeEffectiveSoaTotal(next.arrear, next.currentDue);
          next.totalDue =
            nextCalc.expectedTotal !== null ? nextCalc.expectedTotal.toFixed(2) : '';
        }
      }
      return next;
    });
    setManualSoaError(null);
  };

  const validateManualSoaForm = (): string | null => {
    if (!manualSoaForm.soaId.trim()) return 'SOA ID is required.';
    if (!manualSoaForm.type.trim()) return 'Transaction Type is required.';
    if (!/^\d{4}$/.test(manualSoaForm.year.trim())) return 'Enter a valid 4-digit billing Year.';
    if (!manualSoaForm.month.trim()) return 'Select a billing Month.';
    if (!manualSoaForm.accountNo.trim()) return 'Account No is required.';
    if (!manualSoaForm.payee.trim()) return 'Payee / Biller is required.';
    if (!manualSoaForm.developer.trim()) return 'Developer is required.';
    if (!isCancelledSoaType(manualSoaForm.type)) {
      if (!manualSoaForm.from.trim()) return 'Billing Cycle From date is required.';
      if (!manualSoaForm.to.trim()) return 'Billing Cycle To date is required.';
      if (!manualSoaForm.dueDate.trim()) return 'Due Date is required.';
      if (parseMoneyNumber(manualSoaForm.currentDue) === null) {
        return 'Enter a valid Current Due amount.';
      }
      if (parseMoneyNumber(manualSoaForm.totalDue) === null) {
        return 'Enter a valid Total Due amount.';
      }
    }
    return null;
  };

  const requestSaveManualSoaConfirm = () => {
    if (!snapshot) return;
    const validationErr = validateManualSoaForm();
    if (validationErr) {
      setManualSoaError(validationErr);
      return;
    }

    const isCancelled = isCancelledSoaType(manualSoaForm.type);
    const treatmentInfo = manualSoaTreatmentInfo;
    const willAutoAdvance = !isCancelled && isAutoAdvanceBillingTreatment(treatmentInfo.treatment);
    const advPreview = willAutoAdvance
      ? generateNextAdvanceRfpAndCvNumbers(snapshot, manualSoaForm.dueDate || manualSoaForm.to)
      : null;
    const dupSummary =
      manualSoaDuplicates.length > 0
        ? `WARNING: Duplicate key (${manualSoaForm.accountNo} · ${manualSoaForm.year} · ${manualSoaForm.month} · ${manualSoaForm.type}) found in ${manualSoaDuplicates
            .map((m) => `${m.source} (${m.referenceId})`)
            .join(', ')}.`
        : 'Duplicate check passed (no match in RFP_Request, Migrated_Bills_2026, or active SOA).';

    onRequestConfirm({
      title: willAutoAdvance ? 'Save & Auto-Process Advance SOA' : 'Save Paper Bill / Manual SOA',
      description: willAutoAdvance
        ? `Append advance-settled SOA ${manualSoaForm.soaId} and automatically generate ${advPreview?.rfpNo} / ${advPreview?.cvNumber} + ADVANCE OR in CV_OR using the Due Date?`
        : `Append manual SOA ${manualSoaForm.soaId} for Account ${manualSoaForm.accountNo} (${manualSoaForm.month} ${manualSoaForm.year}, ${formatPesoDisplay(manualSoaForm.totalDue)}) to the SOA sheet?`,
      details: [
        willAutoAdvance
          ? 'Target: Utility Bill V2027 / SOA + RFP_Request + CV_OR'
          : 'Target: Utility Bill V2027 / SOA',
        `SOA ID: ${manualSoaForm.soaId} · Type: ${manualSoaForm.type}`,
        `Payee: ${manualSoaForm.payee} · Account: ${manualSoaForm.accountNo} (${manualSoaForm.developer})`,
        `Period: ${manualSoaForm.month} ${manualSoaForm.year} · Current Due: ${formatPesoDisplay(manualSoaForm.currentDue)}${manualSoaForm.arrear.trim() ? ` · Arrear: ${formatPesoDisplay(manualSoaForm.arrear)}` : ''} · Total Due: ${formatPesoDisplay(manualSoaForm.totalDue)}`,
        ...(advPreview
          ? [
              `Auto-Advance RFP & CV: ${advPreview.rfpNo} · ${advPreview.cvNumber} (Pay Type: ADVANCE · OR Type: ADVANCE · All Dates: ${manualSoaForm.dueDate || manualSoaForm.to || 'Today'})`,
            ]
          : []),
        ...(treatmentInfo.treatment !== 'standard'
          ? [`Billing Treatment: ${treatmentInfo.label} — ${manualSoaTreatmentSummary}`]
          : []),
        dupSummary,
      ],
      confirmLabel: willAutoAdvance ? 'Save & Auto-Process Advance' : 'Save Paper Bill',
      tone: manualSoaDuplicates.length > 0 ? 'danger' : 'primary',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          const { rowIndex, autoAdvanced } = await appendSoaWithAutoAdvance(
            dbConfig,
            manualSoaForm,
            snapshot,
            currentUser.username
          );
          let patched = patchSnapshotAfterAppendSoa(dbConfig, snapshot, manualSoaForm, rowIndex);
          if (autoAdvanced) {
            patched = patchSnapshotAfterAutoAdvance(dbConfig, patched, [autoAdvanced]);
          }
          setSnapshot(patched);
          onSnapshotUpdated?.(patched);
          void autoSyncPrfOutboundFeedSilent(dbConfig, patched, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });

          let addedToCurrentRfp = false;
          if (
            !autoAdvanced &&
            treatmentInfo.requiresDisbursement &&
            createSource === 'soa_regular' &&
            matchesLockedGroup(manualSoaForm.developer, manualSoaForm.payee, manualSoaForm.accountNo)
          ) {
            addedToCurrentRfp = true;
            const inferredFormatId = inferPreferredRfpFormatId(
              patched.rfpFormatTemplates || [],
              manualSoaForm.payee,
              manualSoaForm.accountNo,
              patched
            );
            const effectiveAmount =
              manualSoaBeforeAfterInfo.recommendedAmount !== null
                ? manualSoaBeforeAfterInfo.recommendedAmount.toFixed(2)
                : manualSoaForm.totalDue || manualSoaForm.currentDue || '';
            setSelectedLines((prev) => [
              ...prev,
              {
                soaId: manualSoaForm.soaId.trim(),
                accountNo: manualSoaForm.accountNo.trim(),
                year: manualSoaForm.year,
                month: manualSoaForm.month,
                transactionType: manualSoaForm.type || 'Bills',
                biller: manualSoaForm.payee.trim(),
                site: manualSoaForm.site.trim(),
                developer: manualSoaForm.developer.trim(),
                submitted: manualSoaForm.dateSubmitted,
                link: manualSoaForm.link.trim(),
                dateFrom: manualSoaForm.from,
                dateTo: manualSoaForm.to,
                dueDate: manualSoaForm.dueDate,
                consumption: manualSoaForm.consumption.trim(),
                amount: effectiveAmount,
                rfpFormatId: inferredFormatId,
              },
            ]);
          }

          setManualSoaOpen(false);
          setStatusNotice(
            autoAdvanced
              ? `Advance SOA ${manualSoaForm.soaId} saved and auto-processed as ${autoAdvanced.rfpNo} / ${autoAdvanced.cvNumber} (OR: ADVANCE, Date: ${autoAdvanced.dueDateIso}).`
              : !treatmentInfo.requiresDisbursement
              ? `${treatmentInfo.label} SOA ${manualSoaForm.soaId} saved and auto-closed (skipped RFP batch).`
              : addedToCurrentRfp
              ? `Paper Bill SOA ${manualSoaForm.soaId} added to SOA tab and selected for RFP.`
              : `Paper Bill SOA ${manualSoaForm.soaId} saved to SOA tab (not added to active batch because current RFP is locked to ${lockedDeveloper || '—'} · ${lockedPayee || '—'}).`
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to add manual SOA.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const requestMoveOnlineToChequeConfirm = (target: OnlinePaymentRecord) => {
    if (!snapshot) return;
    onRequestConfirm({
      title: 'Move Online Payment to Regular Cheque',
      description: `Move ${target.soaId || target.accountNo} (${target.payee}) from Online_Payment back to Regular Cheque? Its Online_Payment status will be set to "Moved to Cheque" and it will immediately reappear under From SOA (Regular).`,
      details: [
        `Target: Utility Bill V2027 / Online_Payment (Row #${target.rowIndex})`,
        `Account: ${target.accountNo} · ${target.month} ${target.year}`,
        `Amount: ${formatPesoDisplay(target.totalDue || target.amountBeforeDue)} · New Status: Moved to Cheque`,
      ],
      confirmLabel: 'Move to Cheque',
      tone: 'primary',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          await moveOnlinePaymentToCheque(
            dbConfig,
            target,
            snapshot.onlinePaymentHeaders,
            currentUser.username
          );
          const patched = patchSnapshotAfterUpdateOnlinePayment(
            dbConfig,
            snapshot,
            target.rowIndex,
            { payType: 'Cheque', status: 'Moved to Cheque' }
          );
          setSnapshot(patched);
          onSnapshotUpdated?.(patched);
          void autoSyncPrfOutboundFeedSilent(dbConfig, patched, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setSelectedLines((prev) =>
            prev.filter((l) => l.onlinePaymentRowIndex !== target.rowIndex)
          );
          setStatusNotice(
            `Moved ${target.soaId || target.accountNo} to Regular Cheque — it is now available in From SOA (Regular).`
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to move online payment to cheque.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const requestCreateRfpConfirm = (autoPrintAfterSave?: 'all' | 'rfp') => {
    if (!snapshot || selectedLines.length === 0) return;
    if (
      pendingPrintedDraft &&
      buildRfpLinesSignature(pendingPrintedDraft.lines) !== buildRfpLinesSignature(selectedLines)
    ) {
      setError(
        `Finish saving or discard your pending RFP (${pendingPrintedDraft.developer || '—'} · ${pendingPrintedDraft.payee || 'Utility'}) first before creating a different RFP.`
      );
      return;
    }
    if (hasMixedDeveloperOrPayee) {
      setError('Each RFP must belong to the same Developer and same Payee.');
      return;
    }
    if (!isRfpNoFormatValid) {
      setError(
        'RFP Number must match YYYY-MM-NNNNNNN (4-digit year, 2-digit month 01–12, and non-zero 7-digit number, e.g. 2026-12-0000123).'
      );
      return;
    }
    if (isDuplicateActiveRfpNo) {
      setError(
        `RFP Number ${rfpNo} already exists in active RFP_Request for ${lockedDeveloper || 'this developer'}. RFP numbers may repeat across different developers, but never within the same developer.`
      );
      return;
    }
    const sourceKind = createSource;
    const missingReceiptLine =
      sourceKind === 'online_liquidation'
        ? selectedLines.find(
            (l) => !l.onlineReceipt?.receiptNo?.trim() || !l.onlineReceipt?.receiptDate?.trim()
          )
        : undefined;
    if (missingReceiptLine) {
      setError(
        `Receipt details are required for online payment account ${missingReceiptLine.accountNo} before creating the RFP.`
      );
      return;
    }
    const createdRfpNo = rfpNo;
    const linesToWrite = [...selectedLines];
    const payTypeToWrite = rfpPayType === 'E-Banking' ? 'E-Banking' : 'Cheque';
    const rfpDateToWrite = rfpDate;
    const isEbanking = payTypeToWrite === 'E-Banking';
    const rawEbankingVal = isEbanking
      ? expectedEbanking || snapshot.ebankingLookups?.[0]?.accountName || ''
      : '';
    const matchedEbanking = rawEbankingVal
      ? resolveEbankingLookup(snapshot.ebankingLookups, rawEbankingVal)
      : undefined;
    const ebankingToWrite = isEbanking
      ? matchedEbanking?.accountName || rawEbankingVal
      : '';
    const perEntryFormatMap: Record<string, string> = {};
    for (const l of linesToWrite) {
      const fKey = buildRfpEntryFormatKey(l);
      const tplId = l.rfpFormatId || availableRfpTemplates[0]?.id || '';
      if (tplId) perEntryFormatMap[fKey] = tplId;
    }

    const printSuffixLabel =
      autoPrintAfterSave === 'rfp'
        ? ' & Print RFP Slip'
        : autoPrintAfterSave === 'all'
          ? ' & Print Packet'
          : '';

    const allAttachedFees = linesToWrite.flatMap((l) =>
      (l.attachedFees || []).map((f) => ({ accountNo: l.accountNo, ...f }))
    );
    const newFeeSoasToCreate = allAttachedFees.filter((f) => f.createNewSoa);
    const existingConnectedFees = allAttachedFees.filter((f) => !f.createNewSoa);

    onRequestConfirm({
      title: `Create ${sourceKind === 'online_liquidation' ? 'Online Liquidation' : 'Regular'} RFP ${createdRfpNo} (${payTypeToWrite})${printSuffixLabel}`,
      description: `Write ${linesToWrite.length} bill entry(ies)${
        allAttachedFees.length > 0
          ? ` + ${allAttachedFees.length} additional fee SOA(s)`
          : ''
      } totaling ${formatPesoDisplay(String(selectedTotal))} to RFP_Request under ${createdRfpNo}? ${
        newFeeSoasToCreate.length > 0
          ? `${newFeeSoasToCreate.length} new fee SOA entry(ies) will also be automatically created in the SOA tab. `
          : ''
      }${
        sourceKind === 'online_liquidation'
          ? 'Linked Online_Payment rows will also be tagged RFP Created (and any missing Payment Date, Paid Amount, Payment Ref, or Fees will be backfilled from the receipt input). '
          : ''
      }${
        autoPrintAfterSave
          ? 'Printing will launch automatically right after the RFP is saved.'
          : ''
      }`,
      details: [
        `Target: Utility Bill V2027 / RFP_Request${newFeeSoasToCreate.length > 0 ? ' + SOA (new fees)' : ''}${sourceKind === 'online_liquidation' ? ' + Online_Payment + CV_OR' : ''}`,
        `RFP No: ${createdRfpNo} · Date: ${rfpDateToWrite} · RFP Type: ${payTypeToWrite}`,
        `Developer: ${lockedDeveloper || '—'} · Payee (Biller): ${lockedPayee || '—'}`,
        ...(isEbanking
          ? [
              matchedEbanking
                ? `Account Name: ${matchedEbanking.accountName} · Account Number: ${matchedEbanking.accountNo}`
                : `Account Name: ${ebankingToWrite || 'Not specified'}`,
            ]
          : [
              `Check Payable To: ${
                selectedPayees.length > 0 ? selectedPayees.join(', ') : 'Payee / Biller'
              }`,
            ]),
        `Bills: ${linesToWrite.length} · Billed Total: ${formatPesoDisplay(String(selectedTotal - selectedFeesTotal))}${
          selectedFeesTotal > 0 ? ` + Fees: ${formatPesoDisplay(String(selectedFeesTotal))}` : ''
        } · Combined Total: ${formatPesoDisplay(String(selectedTotal))}`,
        ...(newFeeSoasToCreate.length > 0
          ? [
              `Auto-Create Fee SOAs in SOA Tab (${newFeeSoasToCreate.length}): ${newFeeSoasToCreate
                .map((f) => `${f.accountNo} — ${f.type} ${formatPesoDisplay(f.amount)}`)
                .join('; ')}`,
            ]
          : []),
        ...(existingConnectedFees.length > 0
          ? [
              `Linked Existing Non-Bill SOAs (${existingConnectedFees.length}): ${existingConnectedFees
                .map((f) => `${f.existingSoaId || f.accountNo} — ${f.type} ${formatPesoDisplay(f.amount)}`)
                .join('; ')}`,
            ]
          : []),
        ...(sourceKind === 'online_liquidation'
          ? [
              `Online Receipts to save in CV_OR (${linesToWrite.filter((l) => l.onlineReceipt).length}): ${linesToWrite
                .map((l) =>
                  l.onlineReceipt
                    ? `${l.accountNo} — ${l.onlineReceipt.receiptType} #${l.onlineReceipt.receiptNo} (${formatDisplayDate(l.onlineReceipt.receiptDate)})`
                    : ''
                )
                .filter(Boolean)
                .join('; ')}`,
            ]
          : []),
        ...(() => {
          const overridden = linesToWrite.filter((l) => l.unpaidOverrideReason);
          if (overridden.length === 0) return [];
          return [
            `Unpaid Online Override (${overridden.length}): ${overridden
              .map((l) => `${l.accountNo} (${l.priorOnlineStatus || 'Pending'}) — ${l.unpaidOverrideReason}`)
              .join('; ')}`,
          ];
        })(),
      ],
      confirmLabel: autoPrintAfterSave ? `Save RFP${printSuffixLabel}` : 'Create RFP',
      tone: 'primary',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          const createPayload: CreateRfpPayload = {
            rfpNo: createdRfpNo,
            rfpDate: rfpDateToWrite,
            payType: payTypeToWrite,
            sourceKind,
            expectedEbanking: ebankingToWrite || undefined,
            lines: linesToWrite,
          };
          const batchRes = await createRfpBatch(
            dbConfig,
            createPayload,
            snapshot,
            currentUser.username
          );
          const createdDevNorm = (linesToWrite[0]?.developer || '').trim().toLowerCase();
          if (Object.keys(perEntryFormatMap).length > 0) {
            saveEntryFormatsForRfp(`${createdDevNorm}|${createdRfpNo}`, perEntryFormatMap);
          }
          setSelectedLines([]);
          setRfpSeq('');
          setPendingPrintedDraft(null);
          clearPendingRfpLock(currentUser.username);
          void releaseSoftLocks(dbConfig, {
            ownerUsername: currentUser.username,
            scope: 'rfp_soa',
          }).then(setSoftLocks);

          lastOwnSaveAtRef.current = Date.now();
          const fresh = patchSnapshotAfterCreateRfp(
            dbConfig,
            snapshot,
            createPayload,
            batchRes.createdArtifacts
          );
          setSnapshot(fresh);
          onSnapshotUpdated?.(fresh);
          syncVersionBaselineSilent();
          const triggerOutboundSync = () => {
            void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
          };
          triggerOutboundSync();
          if (autoPrintAfterSave && typeof window !== 'undefined') {
            // Re-trigger silently after the print dialog closes in case window.print() suspended the first request
            window.addEventListener('afterprint', triggerOutboundSync, { once: true });
          }
          setActiveTab('releasing');

          const newlyCreatedGroup = fresh.rfpGroups.find(
            (g) =>
              !g.isCancelled &&
              g.rfpNo.trim().toLowerCase() === createdRfpNo.toLowerCase() &&
              (!createdDevNorm || (g.developer || '').trim().toLowerCase() === createdDevNorm)
          );
          if (newlyCreatedGroup) {
            setPrintableIsDraft(false);
            setPrintableGroup(newlyCreatedGroup);
            setPendingAutoPrintJob(autoPrintAfterSave || null);
          }

          setStatusNotice(
            `Created ${sourceKind === 'online_liquidation' ? 'Online Liquidation' : 'Regular'} RFP ${createdRfpNo} (${linesToWrite.length} bill${linesToWrite.length > 1 ? 's' : ''}${
              batchRes.createdFeeSoaCount > 0
                ? ` · auto-created ${batchRes.createdFeeSoaCount} fee SOA${batchRes.createdFeeSoaCount > 1 ? 's' : ''} in SOA tab`
                : ''
            }).${
              autoPrintAfterSave ? ' Launching print dialog…' : ' Open Print Window is ready.'
            }`
          );
        } catch (err) {
          if (isConcurrencyConflictError(err)) {
            setError(formatConcurrencyConflictMessage(err));
            const freshAfterConflict = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, {
              forceRefresh: true,
            }).catch(() => null);
            if (freshAfterConflict) {
              setSnapshot(freshAfterConflict);
              onSnapshotUpdated?.(freshAfterConflict);
            }
            fetchSoftLocks(dbConfig).then(setSoftLocks).catch(() => {});
            return;
          }
          setError(err instanceof Error ? err.message : 'Failed to create RFP.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const openCvModal = (group: RfpBatchGroup) => {
    setCvModalGroup(group);
    setCvNumber(group.cvNumber || '');
    setCvDate(group.cvDate || todayIsoDate());
    setCvDateReceived(group.cvReceivedDate || todayIsoDate());
    setChequeNoInput('');
    setChequeDateInput('');
  };

  const requestCvReleaseConfirm = () => {
    if (!snapshot || !cvModalGroup || !cvNumber.trim() || !cvDate || !cvDateReceived) return;
    const targetGroup = cvModalGroup;
    const trimmedCv = cvNumber.trim();
    const selectedDate = cvDate;
    const selectedDateReceived = cvDateReceived;

    onRequestConfirm({
      title: targetGroup.isOnlineLiquidation
        ? `Receive Online Liquidation CV ${trimmedCv}`
        : `Receive CV ${trimmedCv} & Cheque`,
      description: targetGroup.isOnlineLiquidation
        ? `Record CV ${trimmedCv} (CV Date ${selectedDate}, Received ${selectedDateReceived}) on ${targetGroup.rfpNo} (CV Only, no cheque) and tag ${targetGroup.accountCount} SOA(s) as Paid & Liquidated?`
        : `Record CV ${trimmedCv} (CV Date ${selectedDate}, Received ${selectedDateReceived}) & Cheque on ${targetGroup.rfpNo} and tag ${targetGroup.accountCount} SOA(s) as Cheque Released?`,
      details: [
        `Target: Utility Bill V2027 / RFP_Request${targetGroup.isOnlineLiquidation ? ' + Online_Payment' : ''}`,
        `RFP: ${targetGroup.rfpNo} · CV Number: ${trimmedCv}`,
        `CV Date: ${selectedDate} · Date Received: ${selectedDateReceived}`,
        `Accounts: ${targetGroup.accountCount} · Total: ${formatPesoDisplay(String(targetGroup.totalAmount))}`,
      ],
      confirmLabel: targetGroup.isOnlineLiquidation ? 'Receive CV' : 'Receive CV & Cheque',
      tone: 'primary',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          if (targetGroup.isOnlineLiquidation) {
            await releaseOnlineLiquidationCv(
              dbConfig,
              targetGroup,
              trimmedCv,
              selectedDate,
              selectedDateReceived,
              snapshot,
              currentUser.username
            );
          } else {
            await releaseCvAndCheque(
              dbConfig,
              targetGroup,
              trimmedCv,
              selectedDate,
              selectedDateReceived,
              snapshot,
              currentUser.username,
              undefined,
              {
                chequeNo: chequeNoInput.trim() || undefined,
                chequeDate: chequeDateInput || undefined,
              }
            );
          }
          setCvModalGroup(null);

          lastOwnSaveAtRef.current = Date.now();
          const fresh = patchSnapshotAfterCvRelease(dbConfig, snapshot, targetGroup, {
            cvNumber: trimmedCv,
            cvDate: selectedDate,
            dateReceived: selectedDateReceived,
            isOnlineLiquidation: targetGroup.isOnlineLiquidation,
          });
          setSnapshot(fresh);
          onSnapshotUpdated?.(fresh);
          syncVersionBaselineSilent();
          void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });

          setStatusNotice(
            targetGroup.isOnlineLiquidation
              ? `Received CV ${trimmedCv} (Date Received: ${selectedDateReceived}) for Online Liquidation ${targetGroup.rfpNo} — tagged Paid & Liquidated.`
              : `Received CV ${trimmedCv} & Cheque (Date Received: ${selectedDateReceived}) for ${targetGroup.rfpNo} — tagged Cheque Released.`
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to save CV receiving details.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const openOrModal = (group: RfpBatchGroup) => {
    setOrModalGroup(group);
    const initialRows: EncodeOrEntryInput[] = group.rows.map((r) => ({
      accountNo: r.accountNo,
      receiptType: 'Official Receipt',
      receiptNo: '',
      receiptDate: todayIsoDate(),
      amount: r.rfpAmount || '',
    }));
    setOrEntries(
      initialRows.length > 0
        ? initialRows
        : [
            {
              accountNo: '',
              receiptType: 'Official Receipt',
              receiptNo: '',
              receiptDate: todayIsoDate(),
              amount: '',
            },
          ]
    );
  };

  const requestOrEncodeConfirm = () => {
    if (!snapshot || !orModalGroup) return;
    const validReceipts = orEntries.filter(
      (r) => r.receiptType.trim() || r.receiptNo.trim() || r.receiptDate.trim()
    );
    if (validReceipts.length === 0) {
      setError('Add at least one receipt row with a receipt type and date.');
      return;
    }
    const targetGroup = orModalGroup;

    onRequestConfirm({
      title: `Encode ${validReceipts.length} Receipt(s) for ${targetGroup.rfpNo}`,
      description: `Append ${validReceipts.length} receipt row(s) to CV_OR and tag ${targetGroup.rfpNo} (${targetGroup.accountCount} account(s)) as Paid?`,
      details: [
        'Target: Utility Bill V2027 / CV_OR + RFP_Request',
        `RFP: ${targetGroup.rfpNo} · CV: ${targetGroup.cvNumber || '—'}`,
        `Receipts to append: ${validReceipts.length}`,
      ],
      confirmLabel: 'Save OR & Mark Paid',
      tone: 'primary',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          const res = await encodeCvOrReceipts(
            dbConfig,
            targetGroup,
            validReceipts,
            snapshot,
            currentUser.username
          );
          setOrModalGroup(null);

          lastOwnSaveAtRef.current = Date.now();
          const fresh = patchSnapshotAfterEncodeOr(
            dbConfig,
            snapshot,
            targetGroup,
            res.createdCvOrRecords,
            res.latestReceiptDate
          );
          setSnapshot(fresh);
          onSnapshotUpdated?.(fresh);
          syncVersionBaselineSilent();
          void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });

          setStatusNotice(
            `Encoded ${res.createdCount} receipt(s) into CV_OR for ${targetGroup.rfpNo} — SOA tagged Paid.`
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to encode OR / Receipts.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const openCancelRfpModal = (group: RfpBatchGroup, initialReason = '') => {
    setTransferModalGroup(null);
    setCancelModalGroup(group);
    setCancelReasonInput(initialReason);
  };

  const openTransferRfpModal = (group: RfpBatchGroup, initialReason = '') => {
    setCancelModalGroup(null);
    setTransferInitialReason(initialReason);
    setTransferModalGroup(group);
  };

  const handleRfpTransferred = async (res: RfpTransferCompletedResult) => {
    setTransferModalGroup(null);
    setTransferInitialReason('');
    const fresh = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, {
      forceRefresh: true,
    });
    setSnapshot(fresh);
    onSnapshotUpdated?.(fresh);
    void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
      username: currentUser.username,
      role: currentUser.accessLevel,
    });

    // Always direct to RFP List (2. RFP & CV Releasing) with filters cleared so new RFP(s) are immediately visible
    setActiveTab('releasing');
    setStageFilter('ALL');
    setRfpSearch('');
    setRfpDateFrom('');
    setRfpDateTo('');

    const transferredDevNorm = (res.developer || '').trim().toLowerCase();
    if (res.createdRfpNos.length === 1) {
      setRecentTransferredRfps(null);
      const targetNo = res.createdRfpNos[0].trim().toLowerCase();
      const createdGroup = fresh.rfpGroups.find(
        (g) =>
          !g.isCancelled &&
          g.rfpNo.trim().toLowerCase() === targetNo &&
          (!transferredDevNorm || (g.developer || '').trim().toLowerCase() === transferredDevNorm)
      );
      if (createdGroup) {
        setPrintableIsDraft(false);
        setPrintableGroup(createdGroup);
      }
      setStatusNotice(
        `Cancelled RFP ${res.sourceRfpNo} and created replacement RFP ${res.createdRfpNos[0]} (${res.createdRowCount} line${
          res.createdRowCount === 1 ? '' : 's'
        }${
          res.returnedSoaCount > 0
            ? ` · ${res.returnedSoaCount} SOA(s) returned to Without RFP`
            : ''
        }). Print Window is ready with "Cancelled RFP: ${res.sourceRfpNo}".`
      );
    } else {
      // More than 1 RFP created: direct user to the RFP list with quick-print buttons for every new RFP
      setRecentTransferredRfps({
        sourceRfpNo: res.sourceRfpNo,
        developer: res.developer,
        rfpNos: res.createdRfpNos,
      });
      setStatusNotice(
        `Cancelled RFP ${res.sourceRfpNo} and split into ${res.createdRfpNos.length} new RFPs (${res.createdRfpNos.join(
          ', '
        )})${
          res.returnedSoaCount > 0
            ? ` · ${res.returnedSoaCount} SOA(s) returned to Without RFP`
            : ''
        }. Select any new RFP below to open its Print Window.`
      );
    }
  };

  const requestCancelRfpConfirm = () => {
    if (!snapshot || !cancelModalGroup) return;
    const targetGroup = cancelModalGroup;
    const reasonText = cancelReasonInput.trim();
    const cancelImpact = previewCancelRfpImpact(targetGroup, snapshot);
    const onlineRestoreParts: string[] = [];
    if (cancelImpact.groupedOnlineRestores.length > 0) {
      onlineRestoreParts.push(
        ...cancelImpact.groupedOnlineRestores.map(
          (g) =>
            `${g.count} online row${g.count > 1 ? 's' : ''} → ${g.restoreStatus}${
              g.wasUnpaidOverride ? ' (unpaid override)' : ''
            }`
        )
      );
    }
    if (cancelImpact.onlineRequeues.length > 0) {
      onlineRestoreParts.push(
        `${cancelImpact.onlineRequeues.length} migrated/PRF bill${
          cancelImpact.onlineRequeues.length > 1 ? 's' : ''
        } re-queued to Online_Payment (Paid)`
      );
    }
    const onlineRestoreSummary = onlineRestoreParts.join('; ');

    if (!canBypassApproval) {
      const diffs: ApprovalDiffItem[] = [
        {
          field: `RFP ${targetGroup.rfpNo}`,
          before: `Active (${targetGroup.accountCount} line(s) · ${formatPesoDisplay(String(targetGroup.totalAmount))})`,
          after: `Cancelled & return ${targetGroup.accountCount} SOA(s) to Without RFP`,
        },
        ...(onlineRestoreSummary
          ? [{ field: 'Online_Payment Restore', before: 'Linked to RFP', after: onlineRestoreSummary }]
          : []),
      ];
      onRequestConfirm({
        title: `Submit RFP Cancellation for Approval (${targetGroup.rfpNo})`,
        description: `Your account requires approval before cancelling RFP ${targetGroup.rfpNo}. This will submit a Pending request in the Approvals tab without cancelling the live RFP yet.`,
        details: [
          `RFP: ${targetGroup.rfpNo} · Developer: ${targetGroup.developer || '—'} · Type: ${targetGroup.payType || '—'}`,
          `Accounts affected: ${targetGroup.accountCount} · Total: ${formatPesoDisplay(String(targetGroup.totalAmount))}`,
          ...(onlineRestoreSummary ? [`Online_Payment restore: ${onlineRestoreSummary}`] : []),
          ...(reasonText ? [`Reason: ${reasonText}`] : ['Reason: (None specified)']),
        ],
        confirmLabel: 'Submit Cancellation for Approval',
        tone: 'danger',
        onConfirm: async () => {
          setBusy(true);
          setError(null);
          try {
            const created = await submitApprovalRequest(dbConfig, {
              requestType: 'RFP_CANCEL',
              targetLabel: `RFP ${targetGroup.rfpNo} (${targetGroup.developer || '—'} · ${targetGroup.billerSummary || '—'})`,
              targetKey: targetGroup.rfpNo,
              summary: `Cancel RFP ${targetGroup.rfpNo} (${targetGroup.accountCount} line(s) · ${formatPesoDisplay(String(targetGroup.totalAmount))})`,
              reason: reasonText || `Cancel RFP ${targetGroup.rfpNo}`,
              diffs,
              payload: {
                type: 'RFP_CANCEL',
                rfpNo: targetGroup.rfpNo,
                developer: targetGroup.developer,
                groupKey: targetGroup.groupKey,
                cancelReason: reasonText,
              },
              requestedBy: currentUser.username,
              requestedByName: currentUser.fullName || currentUser.username,
            });
            setCancelModalGroup(null);
            setCancelReasonInput('');
            setStatusNotice(
              `Submitted approval request ${created.approvalId} to cancel RFP ${targetGroup.rfpNo}. An Approver must approve it in the Approvals tab.`
            );
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to submit cancellation request.');
            throw err;
          } finally {
            setBusy(false);
          }
        },
      });
      return;
    }

    onRequestConfirm({
      title: `Cancel RFP ${targetGroup.rfpNo}`,
      description: `Cancel ${targetGroup.rfpNo} (${targetGroup.accountCount} account line(s))? All details will be archived in Cancelled RFPs, and every linked SOA will immediately return to Without RFP for re-processing.`,
      details: [
        `Target: Utility Bill V2027 / RFP_Request${targetGroup.isOnlineLiquidation ? ' + Online_Payment' : ''}`,
        `RFP: ${targetGroup.rfpNo} · Developer: ${targetGroup.developer || '—'} · Type: ${targetGroup.payType || '—'}`,
        `Accounts affected: ${targetGroup.accountCount} · Total: ${formatPesoDisplay(String(targetGroup.totalAmount))}`,
        ...(onlineRestoreSummary ? [`Online_Payment restore: ${onlineRestoreSummary}`] : []),
        ...(reasonText ? [`Reason: ${reasonText}`] : ['Reason: (None specified)']),
      ],
      confirmLabel: 'Confirm Cancel RFP',
      tone: 'danger',
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        try {
          const cancelRes = await cancelRfpBatch(
            dbConfig,
            targetGroup,
            snapshot,
            currentUser.username,
            reasonText
          );
          setCancelModalGroup(null);
          setCancelReasonInput('');
          lastOwnSaveAtRef.current = Date.now();
          const fresh = patchSnapshotAfterCancelRfp(
            dbConfig,
            snapshot,
            targetGroup,
            cancelRes.cancelStamp,
            cancelRes.onlineRestores,
            undefined,
            cancelRes.createdOnlineRows
          );
          setSnapshot(fresh);
          onSnapshotUpdated?.(fresh);
          syncVersionBaselineSilent();
          void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setStatusNotice(
            `Cancelled RFP ${targetGroup.rfpNo}. Archived in Cancelled RFPs, returned ${targetGroup.accountCount} SOA(s) to Without RFP${
              onlineRestoreSummary ? `, and updated ${onlineRestoreSummary}` : ''
            }.`
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to cancel RFP.');
          throw err;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleExportCancelledCsv = () => {
    if (filteredCancelledRfpGroups.length === 0) return;
    const headers = [
      'Source',
      'RFP No',
      'RFP Date',
      'Developer',
      'Workflow',
      'RFP Type',
      'E-Banking Account Name',
      'Previous CV No',
      'Previous CV Date',
      'Previous Date Received',
      'Cancellation Details',
      'SOA ID',
      'Account No',
      'Biller / Payee',
      'Site',
      'Month',
      'Year',
      'Cycle From',
      'Cycle To',
      'Due Date',
      'Consumption',
      'RFP Amount',
      'Current SOA Status',
    ];
    const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [headers.join(',')];
    for (const g of filteredCancelledRfpGroups) {
      const resolvedEb = resolveEbankingLookup(snapshot?.ebankingLookups, g.expectedEbanking);
      const ebDisplay = resolvedEb?.accountName || g.expectedEbanking || '';
      const sourceLabel =
        g.sourceOrigin === 'Migrated_Bills_2026'
          ? '2026 Migrated (Legacy)'
          : g.hasMigratedSource
          ? 'Live 2027 (Promoted 2026)'
          : 'Live 2027';
      for (const r of g.rows) {
        const linkedSoa = r.requestId ? soaByIdMap.get(r.requestId.trim().toLowerCase()) : undefined;
        const soaState = linkedSoa
          ? linkedSoa.hasRfp
            ? `Re-processed (${linkedSoa.matchedRfpRef || linkedSoa.lifecycleStatus})`
            : 'Returned to Without RFP'
          : g.sourceOrigin === 'Migrated_Bills_2026'
          ? '2026 Legacy Archive'
          : 'Unlinked / Manual';
        lines.push(
          [
            sourceLabel,
            g.rfpNo,
            g.rfpDate,
            r.developer || g.developer,
            g.isOnlineLiquidation ? 'Online Liquidation' : 'Regular',
            g.payType || '',
            ebDisplay,
            g.cvNumber || '',
            g.cvDate || '',
            g.cvReceivedDate || '',
            g.cancelReason || 'Cancelled',
            r.requestId,
            r.accountNo,
            r.biller,
            r.site,
            r.month,
            r.year,
            r.dateFrom,
            r.dateTo,
            r.dueDate,
            r.consumption,
            r.rfpAmount,
            soaState,
          ]
            .map((cell) => esc(String(cell ?? '')))
            .join(',')
        );
      }
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cancelled-rfps-history-${todayIsoDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportOrCsv = () => {
    if (filteredOrRecords.length === 0) return;
    const headers = ['Developer', 'RFP No', 'CV No', 'CV Date', 'Receipt Type / Details', 'Receipt Date'];
    const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [
      headers.join(','),
      ...filteredOrRecords.map((r) =>
        [r.developer, r.rfpNo, r.cvNo, r.cvDate, r.receiptType, r.receiptDate].map(esc).join(',')
      ),
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cv-or-register-${todayIsoDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-[1680px] mx-auto px-4 sm:px-6 py-5 space-y-4">
      <ToastBanner message={statusNotice} onDismiss={() => setStatusNotice(null)} />

      {/* Header */}
      <div
        className={
          experimentalMode
            ? 'exp-card flex flex-wrap items-center justify-between gap-3 px-4 py-3'
            : 'flex flex-wrap items-center justify-between gap-3'
        }
      >
        <div>
          {experimentalMode ? (
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-200/80 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-400">
                <Landmark className="h-4 w-4" />
              </div>
              <h1 className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                {experimentalMode === 'create_rfp' ? 'Create RFP' : 'RFP Directory'}
              </h1>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <Landmark className="w-5 h-5 text-blue-700" />
                <h1 className="text-xl font-bold tracking-tight text-slate-900">
                  RFP, CV &amp; OR Disbursement
                </h1>
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Create single or multi-account RFPs from SOA or Online Payments, release CV/Cheques, encode multiple ORs in{' '}
                <span className="font-mono">CV_OR</span>, and print half-letter ledgers &amp; summaries.
              </p>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {experimentalMode === 'create_rfp' ? (
            <div className="inline-flex items-center rounded-md border border-slate-200 bg-white p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className={`px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'create'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                Create RFP
              </button>
              <button
                type="button"
                onClick={() => handleSwitchWorkbenchTab('deferred')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'deferred'
                    ? 'bg-amber-700 text-white'
                    : pendingPrintedDraft
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {pendingPrintedDraft ? <Lock className="w-3 h-3" /> : <CalendarClock className="w-3 h-3" />}
                Deferred ({deferredSoas.length})
              </button>
              <button
                type="button"
                onClick={() => handleSwitchWorkbenchTab('contested')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'contested'
                    ? 'bg-rose-700 text-white'
                    : pendingPrintedDraft
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {pendingPrintedDraft ? <Lock className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
                Contested ({contestedSoas.length})
              </button>
            </div>
          ) : (
          <div className="inline-flex items-center rounded-md border border-slate-200 bg-white p-0.5 text-xs">
            {canViewCreate && experimentalMode !== 'rfp_directory' && (
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className={`px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'create'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                Create RFP
              </button>
            )}
            {canViewCv && (
              <button
                type="button"
                onClick={() => handleSwitchWorkbenchTab('releasing')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'releasing'
                    ? 'bg-blue-700 text-white'
                    : pendingPrintedDraft
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {pendingPrintedDraft && <Lock className="w-3 h-3" />}
                CV &amp; Releases ({activeRfpGroups.length})
              </button>
            )}
            {canAccessOr && (
              <button
                type="button"
                onClick={() => handleSwitchWorkbenchTab('or_register')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'or_register'
                    ? 'bg-blue-700 text-white'
                    : pendingPrintedDraft
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {pendingPrintedDraft && <Lock className="w-3 h-3" />}
                Receipts (OR) ({snapshot?.cvOrAll.length ?? 0})
              </button>
            )}
            {canViewReplenishment && (
              <button
                type="button"
                onClick={() => handleSwitchWorkbenchTab('replenishment')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'replenishment'
                    ? 'bg-blue-700 text-white'
                    : pendingPrintedDraft
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {pendingPrintedDraft && <Lock className="w-3 h-3" />}
                Replenishment ({snapshot?.onlineReplenishmentRows.length ?? 0})
              </button>
            )}
            {canViewCancelled && (
              <button
                type="button"
                onClick={() => handleSwitchWorkbenchTab('cancelled_history')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'cancelled_history'
                    ? 'bg-red-700 text-white'
                    : pendingPrintedDraft
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {pendingPrintedDraft && <Lock className="w-3 h-3" />}
                Cancelled ({cancelledRfpGroups.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => handleSwitchWorkbenchTab('deferred')}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'deferred'
                  ? 'bg-amber-700 text-white'
                  : pendingPrintedDraft
                    ? 'text-slate-400 cursor-not-allowed'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {pendingPrintedDraft ? <Lock className="w-3 h-3" /> : <CalendarClock className="w-3 h-3" />}
              Deferred ({deferredSoas.length})
            </button>
            <button
              type="button"
              onClick={() => handleSwitchWorkbenchTab('contested')}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'contested'
                  ? 'bg-rose-700 text-white'
                  : pendingPrintedDraft
                    ? 'text-slate-400 cursor-not-allowed'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {pendingPrintedDraft ? <Lock className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
              Contested ({contestedSoas.length})
            </button>
          </div>
          )}

          <button
            type="button"
            onClick={() => setShowDataIntegrity(true)}
            disabled={!snapshot}
            title="Check RFP batch date/field disparities, SOA mismatches, orphans, duplicates & one-off accounts"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              integrityIssueCount > 0
                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Integrity
            {integrityIssueCount > 0 && (
              <span className="rounded-full bg-amber-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white tabular-nums">
                {integrityIssueCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowOnlineBackfill(true)}
            disabled={!snapshot}
            title="Temporary tool: Backfill blank Payment Date, Paid Amount, Ref, Fees & Status on previous Online_Payment rows that already have an RFP"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-dashed text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              onlineBackfillCount > 0
                ? 'border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <CalendarClock className="w-3.5 h-3.5" />
            Backfill Online RFPs
            {onlineBackfillCount > 0 && (
              <span className="rounded-full bg-amber-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white tabular-nums">
                {onlineBackfillCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowAdvanceRfpTool(true)}
            disabled={!snapshot}
            title="Temporary tool: Check all pending CV / OR RFPs containing ADV or advance and move them to Advance Payment Processing"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-dashed text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              pendingAdvanceRfpCount > 0
                ? 'border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <FastForward className="w-3.5 h-3.5" />
            Advance RFPs
            {pendingAdvanceRfpCount > 0 && (
              <span className="rounded-full bg-amber-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white tabular-nums">
                {pendingAdvanceRfpCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void syncWorkspace(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Sync Sheets
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {(outboundSyncStatus.state === 'error' || outboundSyncStatus.state === 'warning') && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2.5 ${
            outboundSyncStatus.state === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-amber-200 bg-amber-50 text-amber-900'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              <strong>PRF_Outbound_Feed:</strong> {outboundSyncStatus.message}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {outboundSyncStatus.state === 'warning' &&
              outboundSyncStatus.excludedMigratedCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleRetryOutboundFromRfp(false)}
                  disabled={isRetryingOutbound}
                  className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  Include Promoted &amp; Sync Now
                </button>
              )}
            <button
              type="button"
              onClick={() => void handleRetryOutboundFromRfp()}
              disabled={isRetryingOutbound}
              className="rounded border border-current/25 bg-white px-2.5 py-1 text-[11px] font-semibold hover:bg-white/80 disabled:opacity-50"
            >
              {isRetryingOutbound ? 'Syncing…' : 'Retry Outbound Sync'}
            </button>
          </div>
        </div>
      )}

      {/* Persistent Lockout Banner whenever Print View was opened without saving an Official RFP # */}
      {pendingPrintedDraft && (
        <div className="rounded-xl border-2 border-rose-300 bg-rose-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Lock className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-bold uppercase tracking-wide text-rose-900">
                Portal Locked — Official RFP Number Required Before Continuing
              </div>
              <p className="text-xs text-rose-900/90 mt-0.5">
                {pendingPrintedDraft.wasPrinted ? (
                  <>
                    You printed{' '}
                    <strong>
                      {pendingPrintedDraft.printedJobs.join(', ') || 'supporting attachments'}
                    </strong>{' '}
                  </>
                ) : (
                  <>You opened Print View </>
                )}
                for{' '}
                <strong>
                  {pendingPrintedDraft.developer || '—'} · {pendingPrintedDraft.payee || 'Utility'}
                </strong>{' '}
                ({pendingPrintedDraft.lines.length} bill
                {pendingPrintedDraft.lines.length === 1 ? '' : 's'} ·{' '}
                <span className="font-mono font-semibold">
                  {formatPesoDisplay(String(pendingPrintedDraft.totalAmount))}
                </span>
                ) without saving its official RFP Number. Navigation &amp; new RFP creation are
                locked until saved or explicitly cancelled.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleResumePendingPrintedDraft}
              disabled={!snapshot}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-rose-700 text-xs font-bold text-white hover:bg-rose-800 disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              Resume &amp; Enter RFP #
            </button>
            <button
              type="button"
              onClick={requestDiscardPendingPrintedDraftConfirm}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-md border border-rose-300 bg-white text-xs font-semibold text-rose-800 hover:bg-rose-100 whitespace-nowrap transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              No RFP Created — Cancel Draft…
            </button>
          </div>
        </div>
      )}

      {/* Pipeline KPI Strip (compact inline pills in Experimental layout) */}
      {experimentalMode ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { label: 'SOA Ready (Cheque)', val: kpis.readyRegular, cls: 'text-slate-900' },
            { label: 'Online Queue', val: kpis.readyOnline, cls: 'text-blue-700' },
            { label: 'Pending CV', val: kpis.pendingCv, cls: 'text-amber-700' },
            { label: 'Cheque Released', val: kpis.chequeReleased, cls: 'text-blue-700' },
            { label: 'Paid (OR)', val: kpis.paidRegular, cls: 'text-emerald-700' },
            { label: 'Paid & Liquidated', val: kpis.paidLiquidated, cls: 'text-emerald-700' },
          ].map((k) => (
            <div
              key={k.label}
              className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs"
            >
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 whitespace-nowrap">
                {k.label}
              </span>
              <span className={`font-mono text-sm font-bold tabular-nums ${k.cls}`}>{k.val}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              SOA Ready (Cheque)
            </div>
            <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
              {kpis.readyRegular}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Online Liquidation Queue
            </div>
            <div className="text-lg font-bold text-blue-700 tabular-nums mt-0.5">
              {kpis.readyOnline}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              RFPs Pending CV
            </div>
            <div className="text-lg font-bold text-amber-700 tabular-nums mt-0.5">
              {kpis.pendingCv}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Cheque Released (For OR)
            </div>
            <div className="text-lg font-bold text-blue-700 tabular-nums mt-0.5">
              {kpis.chequeReleased}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Paid (OR Encoded)
            </div>
            <div className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
              {kpis.paidRegular}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Paid &amp; Liquidated
            </div>
            <div className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
              {kpis.paidLiquidated}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 1: CREATE RFP ==================== */}
      {activeTab === 'create' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* Left 5 cols: Source Picker (SOA Regular vs Online Payment Liquidation) */}
          <div className="xl:col-span-5 rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="p-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 bg-slate-50/70">
              <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => handleSwitchCreateSource('soa_regular')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                    createSource === 'soa_regular'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  From SOA (Regular · {eligibleRegularSoas.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchCreateSource('online_liquidation')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap ${
                    createSource === 'online_liquidation'
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  From Online Payment ({eligibleOnlinePayments.length})
                </button>
              </div>

              <div className="flex items-center gap-2">
                {createSource === 'soa_regular' ? (
                  <button
                    type="button"
                    onClick={handleOpenManualSoa}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
                  >
                    <FilePlus2 className="w-3.5 h-3.5" />
                    Encode Paper Bill
                  </button>
                ) : (
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={onlinePaidOnly}
                      onChange={(e) => setOnlinePaidOnly(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Paid Only
                  </label>
                )}
              </div>
            </div>

            <div className="p-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1">
                {(
                  [
                    ['all', 'All'],
                    ['fresh', 'Fresh 2027'],
                    ['migrated', 'Migrated'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setSourceOriginFilter(k)}
                    className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      sourceOriginFilter === k
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="relative flex-1">
                <Search className="pointer-events-none w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={sourceSearch}
                  onChange={(e) => setSourceSearch(e.target.value)}
                  onPaste={(e) => {
                    const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                    if (normalized) {
                      e.preventDefault();
                      setSourceSearch(normalized);
                    }
                  }}
                  title={SMART_SEARCH_TOOLTIP}
                  placeholder={
                    createSource === 'soa_regular'
                      ? 'Filter SOAs (smart search: comma = multi-account, -word, <500, overdue)...'
                      : 'Filter Online Payments (smart search: comma = multi-account, -word, >1000)...'
                  }
                  className="w-full pl-8 pr-7 py-1.5 text-xs rounded-md border border-slate-300 focus:outline-none focus:border-blue-600"
                />
                {sourceSearch && (
                  <button
                    type="button"
                    onClick={() => setSourceSearch('')}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <span className="text-[11px] text-slate-500 hidden sm:inline whitespace-nowrap">
                Sorted: <strong>Developer → Payee</strong>
              </span>
            </div>

            {selectedLines.length > 0 && (
              <div className="px-3.5 py-2 border-b border-blue-200 bg-blue-50/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-blue-950">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Lock className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                  <span className="truncate">
                    Locked to Developer: <strong>{lockedDeveloper || '—'}</strong> · Payee:{' '}
                    <strong>{lockedPayee || '—'}</strong>
                    {lockedSmeType ? (
                      <>
                        {' '}· SME: <strong>{lockedSmeType}</strong>
                      </>
                    ) : null}{' '}
                    — matching SOAs pushed to top.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLines([]);
                    setError(null);
                  }}
                  className="text-[11px] font-semibold text-blue-700 hover:text-red-700 whitespace-nowrap"
                >
                  Clear Lock
                </button>
              </div>
            )}

            <div className="overflow-x-auto max-h-[60vh]">
              {createSource === 'soa_regular' ? (
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-3 py-2 w-8"></th>
                      <th className="px-2.5 py-2">Developer &amp; Payee</th>
                      <th className="px-2.5 py-2">Account / SOA</th>
                      <th className="px-2.5 py-2">Period</th>
                      <th className="px-2.5 py-2">Due Date</th>
                      <th className="px-2.5 py-2 text-right">Total Due</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {eligibleRegularSoas.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                          No un-RFP&apos;d Regular SOAs match your filter. Use <strong>Manual SOA</strong> to add a new one directly.
                        </td>
                      </tr>
                    ) : (
                      (selectedLines.length > 0
                        ? [...eligibleRegularSoas].sort((a, b) => {
                            const kA = `${a.soaId.toLowerCase()}|${normalizeAccountKey(a.accountNo)}`;
                            const kB = `${b.soaId.toLowerCase()}|${normalizeAccountKey(b.accountNo)}`;
                            const rank = (soa: SoaRecord, key: string) => {
                              if (selectedKeySet.has(key) || attachedExistingFeeSoaKeySet.has(key)) return 0;
                              const fLock = soa.soaId
                                ? getForeignLock(softLocksByKey, buildRfpSoaLockKey(soa.soaId), currentUser.username)
                                : null;
                              if (!fLock && matchesLockedGroup(soa.developer, soa.payee, soa.accountNo)) return 1;
                              return 2;
                            };
                            return rank(a, kA) - rank(b, kB);
                          })
                        : eligibleRegularSoas
                      ).map((soa) => {
                        const key = `${soa.soaId.toLowerCase()}|${normalizeAccountKey(soa.accountNo)}`;
                        const isAttachedFee = attachedExistingFeeSoaKeySet.has(key);
                        const checked = selectedKeySet.has(key) || isAttachedFee;
                        const foreignLock = soa.soaId
                          ? getForeignLock(
                              softLocksByKey,
                              buildRfpSoaLockKey(soa.soaId),
                              currentUser.username
                            )
                          : null;
                        const compatible =
                          !foreignLock &&
                          (checked || matchesLockedGroup(soa.developer, soa.payee, soa.accountNo));
                        const isFeeRow = isNonBillConnectedSoaType(soa.type);
                        const connectedFees = !isFeeRow
                          ? findConnectedNonBillSoas(soa.accountNo, soa.year, soa.month, soa.soaId)
                          : [];
                        const smeType = smeTypeByNormAcc.get(normalizeAccountKey(soa.accountNo)) || '';
                        return (
                          <tr
                            key={`${soa.rowIndex}-${soa.soaId}`}
                            onClick={() => toggleSelectSoa(soa)}
                            title={
                              isAttachedFee
                                ? 'Included as a connected non-bill fee under its parent bill. Click to manage connected fees.'
                                : compatible
                                ? undefined
                                : `Locked to ${lockedDeveloper || '—'} · ${lockedPayee || '—'}${lockedSmeType ? ` · ${lockedSmeType}` : ''}. Each RFP must share the same Developer, Payee, and SME Type.`
                            }
                            className={`transition-colors ${
                              isAttachedFee
                                ? 'bg-indigo-50/70 cursor-pointer'
                                : checked
                                ? 'bg-blue-50/70 cursor-pointer'
                                : compatible
                                ? 'hover:bg-slate-50 cursor-pointer'
                                : 'opacity-45 bg-slate-50/50 cursor-not-allowed'
                            }`}
                          >
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!compatible}
                                onChange={() => {}}
                                className="rounded border-slate-300 disabled:cursor-not-allowed"
                              />
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="font-semibold text-slate-900">
                                {soa.developer || '—'}
                              </div>
                              <div className="text-[11px] text-slate-600">{soa.payee || '—'}</div>
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="inline-flex flex-wrap items-center gap-1.5 font-mono font-semibold text-slate-900">
                                <span>{soa.accountNo || '—'}</span>
                                {smeType && (
                                  <span
                                    title={`SME Type: ${smeType}`}
                                    className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-sky-800"
                                  >
                                    {smeType}
                                  </span>
                                )}
                                {isMigratedSoaId(soa.soaId) && (
                                  <span
                                    title="Promoted from Migrated_Bills_2026"
                                    className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-700"
                                  >
                                    Migrated
                                  </span>
                                )}
                                {isAttachedFee && (
                                  <span className="rounded border border-indigo-300 bg-indigo-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-800">
                                    Bundled with Bill
                                  </span>
                                )}
                                {foreignLock && (
                                  <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-900">
                                    {foreignLock.mode === 'printing' ? 'Printing' : 'In use'} ·{' '}
                                    {foreignLock.ownerName || foreignLock.ownerUsername}
                                    {canForceUnlock && (
                                      <button
                                        type="button"
                                        disabled={unlockingKey === foreignLock.key}
                                        onClick={(ev) => void handleForceUnlockSoa(ev, foreignLock)}
                                        className="ml-0.5 rounded bg-amber-700 px-1 py-0.2 text-[9.5px] font-bold text-white hover:bg-amber-800 disabled:opacity-50"
                                      >
                                        Unlock
                                      </button>
                                    )}
                                  </span>
                                )}
                                {!isFeeRow && connectedFees.length > 0 && (
                                  <span
                                    title={`Connected non-bill SOAs: ${connectedFees.map((f) => `${f.type} (${formatPesoDisplay(f.totalDue || f.currentDue)})`).join(', ')}`}
                                    className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-900"
                                  >
                                    +{connectedFees.length} Fee SOA{connectedFees.length > 1 ? 's' : ''}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500">
                                {soa.soaId} · {soa.site || 'No Site'}
                              </div>
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              <div className="text-slate-800">
                                {soa.month} {soa.year}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                <span className={isFeeRow ? 'font-semibold text-amber-800' : ''}>
                                  {soa.type}
                                </span>
                                {soa.billingTreatment === 'partial_advance' && (
                                  <span className="ml-1 font-medium text-blue-700">
                                    · Partial Adv. (-{formatPesoDisplay(soa.advanceApplied)})
                                  </span>
                                )}
                                {soa.billingTreatment === 'advance_deposit' && (
                                  <span className="ml-1 font-medium text-emerald-700">
                                    · Advance Deposit
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap font-mono text-[11px] tabular-nums text-slate-700">
                              {soa.dueDate || '—'}
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                              <div className="flex items-center justify-end gap-1.5">
                                <span>{formatPesoDisplay(soa.totalDue || soa.currentDue)}</span>
                                <button
                                  type="button"
                                  title="Open Account Ledger (Printable View)"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setLedgerTarget({
                                      accountNo: soa.accountNo,
                                      developer: soa.developer,
                                      biller: soa.payee,
                                      year: soa.year || undefined,
                                      highlightMonth: soa.month || undefined,
                                    });
                                  }}
                                  className="inline-flex items-center gap-0.5 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-blue-700 hover:bg-blue-100"
                                >
                                  <BookOpen className="h-2.5 w-2.5" />
                                  Ledger
                                </button>
                                {canContest && (
                                  <button
                                    type="button"
                                    title="Mark SOA as Contested"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setContestTargetSoa(soa);
                                    }}
                                    className="rounded border border-rose-200 bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-rose-700 hover:bg-rose-50"
                                  >
                                    Contest
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-3 py-2 w-8"></th>
                      <th className="px-2.5 py-2">Developer &amp; Payee</th>
                      <th className="px-2.5 py-2">Account / SOA</th>
                      <th className="px-2.5 py-2">Period</th>
                      <th className="px-2.5 py-2">Status</th>
                      <th className="px-2.5 py-2 text-right">Amount</th>
                      <th className="px-2.5 py-2 text-right">Re-route</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {eligibleOnlinePayments.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                          {onlinePaidOnly
                            ? 'No Paid Online Payments awaiting liquidation RFP. Uncheck "Paid Only" above to view all online rows.'
                            : 'No Online Payments awaiting liquidation RFP.'}
                        </td>
                      </tr>
                    ) : (
                      (selectedLines.length > 0
                        ? [...eligibleOnlinePayments].sort((a, b) => {
                            const rank = (op: OnlinePaymentRecord) => {
                              const k = `${op.soaId.toLowerCase()}|${normalizeAccountKey(op.accountNo)}`;
                              if (selectedKeySet.has(k)) return 0;
                              const mSoa = op.soaId ? soaByIdMap.get(op.soaId.trim().toLowerCase()) : undefined;
                              const dev = op.developer || mSoa?.developer || '';
                              const pay = op.payee || mSoa?.payee || '';
                              const fLock = op.soaId
                                ? getForeignLock(softLocksByKey, buildRfpSoaLockKey(op.soaId), currentUser.username)
                                : null;
                              if (!fLock && matchesLockedGroup(dev, pay, op.accountNo)) return 1;
                              return 2;
                            };
                            return rank(a) - rank(b);
                          })
                        : eligibleOnlinePayments
                      ).map((op) => {
                        const key = `${op.soaId.toLowerCase()}|${normalizeAccountKey(op.accountNo)}`;
                        const checked = selectedKeySet.has(key);
                        const paidReady = isOnlinePaymentRecordPaid(op);
                        const matchedSoa = op.soaId
                          ? soaByIdMap.get(op.soaId.trim().toLowerCase())
                          : undefined;
                        const rowDev = op.developer || matchedSoa?.developer || '';
                        const rowPayee = op.payee || matchedSoa?.payee || '';
                        const foreignLock = op.soaId
                          ? getForeignLock(
                              softLocksByKey,
                              buildRfpSoaLockKey(op.soaId),
                              currentUser.username
                            )
                          : null;
                        const compatible =
                          !foreignLock && (checked || matchesLockedGroup(rowDev, rowPayee, op.accountNo));
                        const smeType = smeTypeByNormAcc.get(normalizeAccountKey(op.accountNo)) || '';
                        return (
                          <tr
                            key={`${op.rowIndex}-${op.soaId}`}
                            onClick={() => toggleSelectOnline(op)}
                            title={
                              compatible
                                ? undefined
                                : `Locked to ${lockedDeveloper || '—'} · ${lockedPayee || '—'}${lockedSmeType ? ` · ${lockedSmeType}` : ''}. Each RFP must share the same Developer, Payee, and SME Type.`
                            }
                            className={`transition-colors ${
                              checked
                                ? 'bg-blue-50/70 cursor-pointer'
                                : compatible
                                ? 'hover:bg-slate-50 cursor-pointer'
                                : 'opacity-45 bg-slate-50/50 cursor-not-allowed'
                            }`}
                          >
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!compatible}
                                onChange={() => {}}
                                className="rounded border-slate-300 disabled:cursor-not-allowed"
                              />
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="font-semibold text-slate-900">
                                {rowDev || '—'}
                              </div>
                              <div className="text-[11px] text-slate-600">{rowPayee || '—'}</div>
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-900">
                                <span>{op.accountNo || '—'}</span>
                                {smeType && (
                                  <span
                                    title={`SME Type: ${smeType}`}
                                    className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-sky-800"
                                  >
                                    {smeType}
                                  </span>
                                )}
                                {isMigratedSoaId(op.soaId) && (
                                  <span
                                    title="Promoted from Migrated_Bills_2026"
                                    className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-700"
                                  >
                                    Migrated
                                  </span>
                                )}
                                {foreignLock && (
                                  <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-900">
                                    {foreignLock.mode === 'printing' ? 'Printing' : 'In use'} ·{' '}
                                    {foreignLock.ownerName || foreignLock.ownerUsername}
                                    {canForceUnlock && (
                                      <button
                                        type="button"
                                        disabled={unlockingKey === foreignLock.key}
                                        onClick={(ev) => void handleForceUnlockSoa(ev, foreignLock)}
                                        className="ml-0.5 rounded bg-amber-700 px-1 py-0.2 text-[9.5px] font-bold text-white hover:bg-amber-800 disabled:opacity-50"
                                      >
                                        Unlock
                                      </button>
                                    )}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500">
                                {op.soaId || `Row #${op.rowIndex}`}
                              </div>
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap text-slate-700">
                              {op.month} {op.year}
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              <span
                                className={
                                  paidReady
                                    ? 'text-emerald-700 font-semibold'
                                    : 'text-amber-700 font-medium'
                                }
                              >
                                {paidReady ? 'Paid (For Liquidation)' : op.status || 'Pending'}
                              </span>
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                              {formatPesoDisplay(op.totalDue || op.amountBeforeDue)}
                            </td>
                            <td
                              className="px-2.5 py-2 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLedgerTarget({
                                      accountNo: op.accountNo,
                                      developer: rowDev,
                                      biller: rowPayee,
                                      year: op.year || undefined,
                                      highlightMonth: op.month || undefined,
                                    })
                                  }
                                  title="Open Account Ledger (Printable View)"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                                >
                                  <BookOpen className="w-3 h-3" />
                                  Ledger
                                </button>
                                <button
                                  type="button"
                                  onClick={() => requestMoveOnlineToChequeConfirm(op)}
                                  title="Move this online payment back to Regular Cheque processing"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:border-amber-400 hover:text-amber-800"
                                >
                                  <ArrowRightLeft className="w-3 h-3" />
                                  Switch to Cheque
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Right 7 cols: Multi-Account RFP Builder (wider than SOA Selector) */}
          <div className="xl:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {createSource === 'online_liquidation'
                    ? 'Online Liquidation RFP Builder'
                    : 'Regular Cheque RFP Builder'}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {selectedLines.length > 1
                    ? `Multi-account RFP (${selectedLines.length} accounts) — includes separate printable summary + ledgers.`
                    : 'Select 1 or more accounts from the left table.'}
                </p>
              </div>
              {selectedLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (pendingPrintedDraft) {
                      requestDiscardPendingPrintedDraftConfirm();
                      return;
                    }
                    setSelectedLines([]);
                    setError(null);
                  }}
                  className="text-[11px] font-semibold text-slate-500 hover:text-red-700"
                >
                  {pendingPrintedDraft ? 'Cancel Locked Draft…' : 'Clear All'}
                </button>
              )}
            </div>

            {/* RFP Header Controls */}
            <div className="space-y-2.5 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-[11px] font-semibold text-slate-700">
                    RFP Number *{' '}
                    <span className="font-normal text-slate-500">(YYYY - MM - 7 digits)</span>
                  </label>
                  {isDuplicateActiveRfpNo ? (
                    <span className="font-mono text-[10.5px] font-semibold text-rose-700">
                      Duplicate ({lockedDeveloper || 'Same Dev'}): {rfpNo}
                    </span>
                  ) : isRfpNoFormatValid ? (
                    <span className="font-mono text-[10.5px] font-semibold text-emerald-700">
                      {rfpNo}
                    </span>
                  ) : (
                    <span className="text-[10.5px] text-amber-700">
                      {rfpSeqDigits ? 'Invalid YYYY-MM-NNNNNNN' : 'Optional until saving'}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={rfpYear}
                    onChange={(e) => setRfpYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    aria-label="RFP Year"
                    placeholder="YYYY"
                    className="w-[74px] px-2.5 py-1.5 rounded-md border border-slate-300 font-mono text-xs text-center tabular-nums focus:outline-none focus:border-blue-600"
                  />
                  <span className="font-mono font-bold text-slate-400">-</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={2}
                    value={rfpMonth}
                    onChange={(e) => setRfpMonth(e.target.value.replace(/\D/g, '').slice(0, 2))}
                    onBlur={() =>
                      setRfpMonth((prev) => (prev.trim() ? prev.trim().padStart(2, '0') : prev))
                    }
                    aria-label="RFP Month"
                    placeholder="MM"
                    className="w-[54px] px-2 py-1.5 rounded-md border border-slate-300 font-mono text-xs text-center tabular-nums focus:outline-none focus:border-blue-600"
                  />
                  <span className="font-mono font-bold text-slate-400">-</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    value={rfpSeq}
                    onChange={(e) => setRfpSeq(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    onBlur={() =>
                      setRfpSeq((prev) => (prev.trim() ? prev.trim().padStart(7, '0') : ''))
                    }
                    aria-label="RFP 7-digit sequence number"
                    placeholder="0000123"
                    className={`flex-1 min-w-0 px-2.5 py-1.5 rounded-md border font-mono text-xs tabular-nums focus:outline-none focus:border-blue-600 ${
                      isDuplicateActiveRfpNo
                        ? 'border-rose-400 bg-rose-50/40'
                        : rfpSeqDigits && !isRfpNoFormatValid
                          ? 'border-amber-400 bg-amber-50/40'
                          : 'border-slate-300'
                    }`}
                  />
                </div>
                <p className="mt-1 text-[10.5px] leading-snug text-slate-500">
                  Leave blank while preparing — open <strong>Print Packet</strong> to print
                  Ledgers &amp; Bill Scans first, then enter the saved RFP # inside the Print
                  Window to save &amp; print the RFP Slip.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    RFP Date *
                  </label>
                  <NumericDateInput
                    value={rfpDate}
                    onChange={setRfpDate}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    RFP Type *
                  </label>
                  <select
                    value={rfpPayType === 'E-Banking' ? 'E-Banking' : 'Cheque'}
                    onChange={(e) => {
                      const next = e.target.value;
                      setRfpPayType(next);
                      if (next === 'E-Banking' && !expectedEbanking) {
                        setExpectedEbanking(snapshot?.ebankingLookups?.[0]?.accountName || '');
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 text-xs font-semibold bg-white focus:outline-none focus:border-blue-600"
                  >
                    <option value="Cheque">Cheque</option>
                    <option value="E-Banking">E-Banking</option>
                  </select>
                </div>
              </div>
            </div>

            {rfpPayType === 'E-Banking' ? (
              <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-2.5 text-xs space-y-2">
                <div>
                  <label className="block text-[11px] font-semibold text-blue-950 mb-1">
                    E-Banking Account Name (Full Name · LUT_Dropdown) *
                  </label>
                  <select
                    value={
                      selectedEbankingEntry?.accountName ||
                      expectedEbanking ||
                      snapshot?.ebankingLookups?.[0]?.accountName ||
                      ''
                    }
                    onChange={(e) => setExpectedEbanking(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-md border border-blue-200 bg-white text-xs font-semibold focus:outline-none focus:border-blue-600"
                  >
                    {(snapshot?.ebankingLookups || []).map((eb) => (
                      <option key={`${eb.accountName}-${eb.accountNo}`} value={eb.accountName}>
                        {eb.accountName} ({eb.accountNo})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="rounded border border-blue-200/80 bg-white px-2.5 py-1.5 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <span className="text-slate-500 block text-[10px]">Payee (Biller)</span>
                    <span className="font-bold text-slate-900 truncate block">
                      {selectedPayees.length > 0
                        ? selectedPayees.join(', ')
                        : 'Selected Payee / Biller'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px]">Account Name</span>
                    <span className="font-bold text-slate-900 truncate block">
                      {selectedEbankingEntry?.accountName || expectedEbanking || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px]">Account Number</span>
                    <span className="font-mono font-bold text-slate-900 block">
                      {selectedEbankingEntry?.accountNo || '—'}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">Check Payable To:</span>
                <span className="font-bold text-slate-900 truncate">
                  {selectedPayees.length > 0
                    ? selectedPayees.join(', ')
                    : 'Selected Payee / Biller'}
                </span>
              </div>
            )}

            {hasMixedDeveloperOrPayee && (
              <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  Each RFP must contain only one Developer and one Payee. Remove mismatched lines before creating or printing.
                </span>
              </div>
            )}

            {/* Selected Accounts List — Individual Per-Entry RFP Format & Preview */}
            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-600">
                <span>Selected Entries ({selectedLines.length}) · Per-Entry RFP Format</span>
                <span className="font-mono text-slate-900 tabular-nums">
                  Total: {formatPesoDisplay(String(selectedTotal))}
                </span>
              </div>

              {selectedLines.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-500">
                  Check one or more matching rows on the left (same Developer &amp; same Payee) to build an RFP. Each entry has its own RFP Format.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 max-h-[340px] overflow-y-auto">
                  {selectedLines.map((line, idx) => {
                    const billedNum = parseMoneyNumber(line.amount) ?? 0;
                    const feeTotalNum = getRfpLineFeeTotal(line);
                    const combinedTotalNum = getRfpLineCombinedTotal(line);
                    const feeBreakdown = (line.attachedFees || [])
                      .map((f) => ({
                        type: f.type,
                        amount: parseMoneyNumber(f.amount) ?? 0,
                      }))
                      .filter((f) => f.amount > 0);
                    const availableConnectedForLine =
                      createSource === 'soa_regular' && !isNonBillConnectedSoaType(line.transactionType)
                        ? findConnectedNonBillSoas(line.accountNo, line.year, line.month, line.soaId)
                        : [];

                    const entryTpl =
                      availableRfpTemplates.find((t) => t.id === line.rfpFormatId) ||
                      availableRfpTemplates[0];
                    const lineLookup = snapshot?.accountLookups?.find(
                      (a) =>
                        normalizeAccountKey(a.accountNo) === normalizeAccountKey(line.accountNo)
                    );
                    const printAcctRes = resolveRfpPrintAccountDisplay({
                      accountNo: line.accountNo,
                      biller: line.biller,
                      lookup: lineLookup,
                      masterAccounts: snapshot?.masterAccounts,
                      specialRules: snapshot?.specialRules,
                      billers: snapshot?.billers,
                    });
                    const entryPreviewText = entryTpl
                      ? renderRfpParticularsFromTemplate(
                          entryTpl.template,
                          [
                            {
                              site: line.site,
                              month: line.month,
                              year: line.year,
                              accountNo: printAcctRes.displayAccountNo || line.accountNo,
                              transactionType: line.transactionType,
                              amount: line.amount,
                            },
                          ],
                          line.developer,
                          {
                            billedAmount: billedNum,
                            feeAmount: feeTotalNum,
                            totalAmount: combinedTotalNum,
                            feeBreakdown,
                          }
                        )
                      : '';
                    return (
                      <div
                        key={`${line.soaId}-${line.accountNo}-${idx}`}
                        className="px-3 py-2.5 space-y-2 text-xs bg-white"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-mono font-semibold text-slate-900 truncate flex flex-wrap items-center gap-1.5">
                              <span>
                                #{idx + 1} · {line.accountNo} · {line.biller || 'Utility'}
                              </span>
                              {printAcctRes.usedAltAccount && (
                                <span
                                  title={printAcctRes.matchedRule?.ruleName}
                                  className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-indigo-800"
                                >
                                  Print Alt Acct: {printAcctRes.displayAccountNo}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate">
                              {line.developer || '—'} · {line.site || 'No Site'} · {line.month}{' '}
                              {line.year} · {line.soaId}
                            </div>

                            {/* Automated Before vs. After Due Controls (Regular Cheque RFP) */}
                            {createSource === 'soa_regular' && (() => {
                              const lineSoa = line.soaId
                                ? soaByIdMap.get(line.soaId.trim().toLowerCase())
                                : undefined;
                              if (!lineSoa) return null;
                              const lineBa = computeBeforeAfterDueInfo({
                                amountBeforeDue: lineSoa.amountBeforeDue,
                                totalDue: lineSoa.totalDue || lineSoa.currentDue,
                                dueDate: lineSoa.dueDate,
                                referenceDate: rfpDate || todayIsoDate(),
                              });
                              if (!lineBa.hasPositiveDiff || lineBa.amountBeforeDue === null || lineBa.amountAfterDue === null) {
                                return null;
                              }
                              const hasSplitPenalty = Boolean(
                                (line.attachedFees || []).some(
                                  (f) =>
                                    f.createNewSoa &&
                                    f.type === 'Penalties' &&
                                    Math.abs((parseMoneyNumber(f.amount) ?? 0) - lineBa.difference) <= 0.05
                                )
                              );
                              const isBeforeActive =
                                !hasSplitPenalty &&
                                Math.abs(billedNum - lineBa.amountBeforeDue) <= 0.05;
                              const isAfterActive =
                                !hasSplitPenalty &&
                                Math.abs(billedNum - lineBa.amountAfterDue) <= 0.05;

                              const applyLineBeforeAfter = (mode: 'before' | 'after' | 'split') => {
                                const nextLines = selectedLines.map((l, i) => {
                                  if (i !== idx) return l;
                                  const otherFees = (l.attachedFees || []).filter(
                                    (f) => !(f.createNewSoa && f.id === 'new:Penalties')
                                  );
                                  if (mode === 'before') {
                                    return {
                                      ...l,
                                      amount: lineBa.amountBeforeDue!.toFixed(2),
                                      attachedFees: otherFees.length > 0 ? otherFees : undefined,
                                    };
                                  }
                                  if (mode === 'after') {
                                    return {
                                      ...l,
                                      amount: lineBa.amountAfterDue!.toFixed(2),
                                      attachedFees: otherFees.length > 0 ? otherFees : undefined,
                                    };
                                  }
                                  const splitFee: AttachedRfpFeeInput = {
                                    id: 'new:Penalties',
                                    type: 'Penalties',
                                    amount: lineBa.difference.toFixed(2),
                                    createNewSoa: true,
                                  };
                                  return {
                                    ...l,
                                    amount: lineBa.amountBeforeDue!.toFixed(2),
                                    attachedFees: [...otherFees, splitFee],
                                  };
                                });
                                setSelectedLines(nextLines);
                                if (pendingPrintedDraft) {
                                  syncPendingLockWithLines(nextLines);
                                }
                              };

                              return (
                                <div
                                  className={`mt-1.5 rounded border px-2 py-1 text-[10px] ${
                                    lineBa.isPastDue
                                      ? 'border-amber-200 bg-amber-50/70 text-amber-950'
                                      : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1">
                                    <span className="font-semibold">
                                      Before/After Diff: +{formatPesoDisplay(lineBa.difference)}
                                      {lineBa.percentDiff !== null && ` (+${lineBa.percentDiff.toFixed(1)}%)`}
                                    </span>
                                    <span className="font-mono text-[9.5px] opacity-80">
                                      {lineBa.isPastDue ? 'RFP Past Due' : 'RFP On/Before Due'}
                                    </span>
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => applyLineBeforeAfter('before')}
                                      className={`rounded border px-1.5 py-0.5 font-semibold transition-colors ${
                                        isBeforeActive
                                          ? 'border-emerald-700 bg-emerald-700 text-white'
                                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      Before ({formatPesoDisplay(lineBa.amountBeforeDue)})
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => applyLineBeforeAfter('after')}
                                      className={`rounded border px-1.5 py-0.5 font-semibold transition-colors ${
                                        isAfterActive
                                          ? 'border-amber-700 bg-amber-700 text-white'
                                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      After ({formatPesoDisplay(lineBa.amountAfterDue)})
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => applyLineBeforeAfter('split')}
                                      className={`rounded border px-1.5 py-0.5 font-semibold transition-colors ${
                                        hasSplitPenalty
                                          ? 'border-indigo-700 bg-indigo-700 text-white'
                                          : 'border-slate-300 bg-white text-indigo-700 hover:bg-indigo-50'
                                      }`}
                                    >
                                      Split +{formatPesoDisplay(lineBa.difference)} Penalties
                                    </button>
                                  </div>
                                </div>
                              );
                            })()}

                            {/* Attached Additional Fees Summary (shown as combined total in RFP) */}
                            {line.attachedFees && line.attachedFees.length > 0 && (
                              <div className="mt-1.5 rounded border border-amber-200 bg-amber-50/70 px-2 py-1 space-y-0.5 text-[10px]">
                                <div className="flex flex-wrap items-center justify-between gap-1 text-amber-950 font-semibold">
                                  <span>
                                    Billed {formatPesoDisplay(String(billedNum))} + Fees{' '}
                                    {formatPesoDisplay(String(feeTotalNum))}
                                  </span>
                                  <span className="font-mono text-slate-900">
                                    Total: {formatPesoDisplay(String(combinedTotalNum))}
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {line.attachedFees.map((f) => (
                                    <span
                                      key={f.id}
                                      className="inline-flex items-center gap-1 rounded bg-white border border-amber-200 px-1.5 py-0.5 text-[10px] text-amber-900"
                                    >
                                      {f.type}: {formatPesoDisplay(f.amount)}
                                      <span className="text-[9px] text-slate-500">
                                        {f.createNewSoa ? '(New SOA)' : `(${f.existingSoaId})`}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {availableConnectedForLine.length > 0 && (
                              <div className="mt-1">
                                <button
                                  type="button"
                                  onClick={() => openEditConnectedFeesModal(idx)}
                                  className="text-[10px] font-semibold text-indigo-700 hover:underline"
                                >
                                  {line.attachedFees && line.attachedFees.length > 0
                                    ? `Edit Connected Non-Bill SOAs (${line.attachedFees.length}/${availableConnectedForLine.length} included)`
                                    : `+ Add Connected Non-Bill SOAs (${availableConnectedForLine.length} available)`}
                                </button>
                              </div>
                            )}

                            {line.onlineReceipt && (
                              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900">
                                  <Receipt className="w-3 h-3 shrink-0" />
                                  {line.onlineReceipt.receiptType} #{line.onlineReceipt.receiptNo} ·{' '}
                                  {formatDisplayDate(line.onlineReceipt.receiptDate)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openEditOnlineReceiptModal(idx)}
                                  className="text-[10px] font-semibold text-blue-700 hover:underline"
                                >
                                  Edit Receipt &amp; Fees
                                </button>
                              </div>
                            )}
                            {line.unpaidOverrideReason && (
                              <div
                                title={`Override reason: ${line.unpaidOverrideReason}`}
                                className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900"
                              >
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                Unpaid override ({line.priorOnlineStatus || 'Pending'}):{' '}
                                <span className="truncate max-w-[180px] font-normal">
                                  {line.unpaidOverrideReason}
                                </span>
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-0.5 shrink-0">
                            {feeTotalNum > 0 ? (
                              <div className="text-right">
                                <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                                  {formatPesoDisplay(String(combinedTotalNum))}
                                </div>
                                <div className="text-[9.5px] text-slate-500">
                                  Combined Total
                                </div>
                              </div>
                            ) : (
                              <input
                                type="text"
                                value={line.amount}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setSelectedLines((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, amount: val } : item))
                                  );
                                }}
                                aria-label="RFP line amount"
                                className="w-24 px-2 py-1 text-right font-mono text-xs rounded border border-slate-300 tabular-nums"
                              />
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (pendingPrintedDraft) {
                                if (selectedLines.length <= 1) {
                                  requestDiscardPendingPrintedDraftConfirm();
                                  return;
                                }
                                onRequestConfirm({
                                  title: 'Remove Account From Locked Pending RFP?',
                                  description: `Print View was already opened for this RFP without saving an official RFP Number. Remove Account ${line.accountNo} (${line.month} ${line.year}) from the pending RFP draft? Only proceed if you have NOT saved this RFP in your external RFP system yet.`,
                                  confirmLabel: 'Remove From Pending Draft',
                                  tone: 'danger',
                                  onConfirm: async () => {
                                    const nextLines = selectedLines.filter((_, i) => i !== idx);
                                    setSelectedLines(nextLines);
                                    syncPendingLockWithLines(nextLines);
                                  },
                                });
                                return;
                              }
                              setSelectedLines((prev) => prev.filter((_, i) => i !== idx));
                            }}
                            className="p-1 text-slate-400 hover:text-red-600"
                            aria-label="Remove account from RFP"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {availableRfpTemplates.length > 0 && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] font-semibold text-slate-500 shrink-0">
                                RFP Format:
                              </span>
                              <select
                                value={entryTpl?.id || ''}
                                onChange={(e) => {
                                  const nextId = e.target.value;
                                  setSelectedLines((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, rfpFormatId: nextId } : item
                                    )
                                  );
                                }}
                                aria-label={`RFP Format for entry ${idx + 1}`}
                                className="flex-1 px-2 py-1 rounded border border-slate-300 bg-slate-50 text-[11px] font-medium text-slate-900 focus:outline-none focus:border-blue-600"
                              >
                                {availableRfpTemplates.map((tpl) => (
                                  <option key={tpl.id} value={tpl.id}>
                                    {tpl.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {entryPreviewText && (
                              <div className="rounded border border-slate-200 bg-slate-50/80 px-2 py-1 font-mono text-[10px] leading-snug text-slate-700 whitespace-pre-wrap">
                                {entryPreviewText}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] text-slate-600">
              {createSource === 'online_liquidation' ? (
                <span>
                  <strong>Online Liquidation Flow:</strong> Creating this RFP queues it for{' '}
                  <strong>CV Only</strong> release (no cheque). Once CV is released, SOAs are tagged{' '}
                  <strong>Paid &amp; Liquidated</strong>.
                </span>
              ) : (
                <span>
                  <strong>Regular OTC Flow:</strong> After RFP creation, Accounting releases{' '}
                  <strong>CV &amp; Cheque</strong> (tags SOA <em>Cheque Released</em>), followed by{' '}
                  <strong>OR Encoding</strong> (tags SOA <em>Paid</em>).
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <button
                type="button"
                disabled={selectedLines.length === 0 || hasMixedDeveloperOrPayee}
                onClick={handleOpenDraftPrintWindow}
                className="sm:col-span-5 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:border-blue-500 hover:text-blue-700 disabled:opacity-50 transition-colors"
              >
                <Printer className="w-3.5 h-3.5" />
                {isRfpNoFormatValid ? 'Print Packet' : 'Print Packet (Pre-RFP)'}
              </button>

              <button
                type="button"
                disabled={
                  !canCreateRfp ||
                  busy ||
                  selectedLines.length === 0 ||
                  !isRfpNoFormatValid ||
                  isDuplicateActiveRfpNo ||
                  hasMixedDeveloperOrPayee ||
                  Boolean(missingOnlineReceiptLine)
                }
                onClick={() => requestCreateRfpConfirm()}
                className="sm:col-span-7 py-2.5 px-3 rounded-lg bg-blue-700 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                {busy
                  ? 'Creating RFP…'
                  : `Create RFP (${selectedLines.length} · ${formatPesoDisplay(String(selectedTotal))})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: RFP & CV RELEASING ==================== */}
      {activeTab === 'releasing' && (
        <div className="space-y-3">
          {/* Filter Toolbar */}
          <div className="rounded-lg border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {(
                [
                  ['ALL', 'All Active'],
                  ['Pending CV', 'Pending CV'],
                  ['Cheque Released', 'Cheque Released'],
                  ['Paid', 'Paid (OR)'],
                  ['Paid & Liquidated', 'Paid & Liquidated'],
                  ['REGULAR', 'Regular'],
                  ['ONLINE', 'Online Liquidation'],
                ] as Array<[StageFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStageFilter(key)}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                    stageFilter === key
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}

              <span className="mx-1 h-4 w-px bg-slate-200 hidden sm:inline-block" aria-hidden="true" />

              {/* Inline RFP Aging Filters + Oldest First Sort */}
              <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">
                Aging:
              </span>
              {(
                [
                  ['all', `All (${rfpAgingCounts.open})`],
                  ['0-3d', `0–3d (${rfpAgingCounts['0-3d']})`],
                  ['4-7d', `4–7d (${rfpAgingCounts['4-7d']})`],
                  ['8-14d', `8–14d (${rfpAgingCounts['8-14d']})`],
                  ['15d+', `15d+ (${rfpAgingCounts['15d+']})`],
                ] as Array<[RfpAgingBucketKey, string]>
              ).map(([bKey, bLabel]) => {
                const isActive = agingFilter === bKey;
                const activeTone =
                  bKey === '15d+'
                    ? 'bg-rose-600 text-white border-rose-600'
                    : bKey === '8-14d'
                    ? 'bg-orange-600 text-white border-orange-600'
                    : bKey === '4-7d'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : bKey === '0-3d'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-slate-900 text-white border-slate-900';
                return (
                  <button
                    key={bKey}
                    type="button"
                    onClick={() => setAgingFilter(bKey)}
                    className={`rounded border px-2 py-1 text-[11px] font-semibold tabular-nums transition-colors whitespace-nowrap ${
                      isActive
                        ? activeTone
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {bLabel}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setSortOldestFirst((v) => !v)}
                title="Sort open RFPs from oldest to newest"
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  sortOldestFirst
                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Clock className="h-3 w-3" />
                Oldest First
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-slate-300 bg-slate-50/70 px-2 py-1 text-xs text-slate-700"
                title="Filter RFPs by RFP Date Created"
              >
                <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span className="text-[11px] font-medium text-slate-600 whitespace-nowrap">
                  Date Created
                </span>
                <NumericDateInput
                  aria-label="RFP Date Created from"
                  value={rfpDateFrom}
                  onChange={setRfpDateFrom}
                  className="w-[138px] rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 focus:border-blue-600 focus:outline-none"
                />
                <span className="text-slate-400 text-[11px]">–</span>
                <NumericDateInput
                  aria-label="RFP Date Created to"
                  value={rfpDateTo}
                  onChange={setRfpDateTo}
                  className="w-[138px] rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const today = todayIsoDate();
                    if (rfpDateFrom === today && rfpDateTo === today) {
                      setRfpDateFrom('');
                      setRfpDateTo('');
                    } else {
                      setRfpDateFrom(today);
                      setRfpDateTo(today);
                    }
                  }}
                  className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors whitespace-nowrap ${
                    rfpDateFrom === todayIsoDate() && rfpDateTo === todayIsoDate()
                      ? 'bg-blue-700 text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Today
                </button>
                {(rfpDateFrom || rfpDateTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setRfpDateFrom('');
                      setRfpDateTo('');
                    }}
                    aria-label="Clear RFP Date Created filter"
                    title="Clear RFP Date Created filter"
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={rfpSearch}
                  onChange={(e) => setRfpSearch(e.target.value)}
                  onPaste={(e) => {
                    const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                    if (normalized) {
                      e.preventDefault();
                      setRfpSearch(normalized);
                    }
                  }}
                  title={SMART_SEARCH_TOOLTIP}
                  placeholder="Search RFP, CV, Account, or NO cv / >10000..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs rounded-md border border-slate-300 focus:outline-none focus:border-blue-600"
                />
                  {rfpSearch && (
                    <button
                      type="button"
                      onClick={() => setRfpSearch('')}
                      aria-label="Clear RFP search"
                      title="Clear search"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {canUseForceAdvOrZero && (
                  <button
                    type="button"
                    disabled={selectedForceGroups.length === 0}
                    onClick={() => setForceAdvZeroModalMode('advance')}
                    title={
                      selectedForceGroups.length > 0
                        ? `Force ${selectedForceGroups.length} selected RFP(s) through Advance Payment or Zero Bill processing`
                        : 'Select one or more Pending CV / Cheque Released RFPs using the checkboxes below'
                    }
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      selectedForceGroups.length > 0
                        ? 'border-amber-400 bg-amber-500 text-white shadow-xs hover:bg-amber-600'
                        : 'border-amber-200 bg-amber-50/70 text-amber-800/70 cursor-not-allowed'
                    }`}
                  >
                    <FastForward className="h-3.5 w-3.5" />
                    <span>
                      Force ADV / Zero Bill
                      {selectedForceGroups.length > 0 ? ` (${selectedForceGroups.length})` : ''}
                    </span>
                    <span
                      className={`rounded px-1 py-0.2 text-[9px] font-bold uppercase tracking-wide ${
                        selectedForceGroups.length > 0
                          ? 'bg-amber-700/60 text-amber-50'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      TEMP
                    </span>
                  </button>
                )}
              </div>
            </div>

          {/* TEMPORARY: Bulk Action Bar when 1+ Pending CV / Cheque Released RFP is selected */}
          {canUseForceAdvOrZero && selectedForceGroups.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-amber-950">
                <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
                  Temporary Tool
                </span>
                <span className="font-semibold">
                  {selectedForceGroups.length} RFP{selectedForceGroups.length === 1 ? '' : 's'}{' '}
                  selected
                </span>
                <span className="font-mono text-[11px] text-amber-900">
                  (
                  {selectedForceGroups.reduce((s, g) => s + g.rows.length, 0)} line
                  {selectedForceGroups.reduce((s, g) => s + g.rows.length, 0) === 1 ? '' : 's'} ·{' '}
                  {formatPesoDisplay(
                    String(selectedForceGroups.reduce((s, g) => s + g.totalAmount, 0))
                  )}
                  )
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setForceAdvZeroModalMode('advance')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                >
                  <FastForward className="h-3.5 w-3.5" />
                  Force Advance Process
                </button>
                <button
                  type="button"
                  onClick={() => setForceAdvZeroModalMode('zero_bill')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800"
                >
                  <Ban className="h-3.5 w-3.5" />
                  Force Zero Bill Process
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedReleasingGroupKeys(new Set())}
                  className="rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          {/* Multi-RFP Transfer Quick-Print Banner */}
          {recentTransferredRfps && recentTransferredRfps.rfpNos.length > 1 && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/90 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-bold text-blue-950">
                  <ArrowRightLeft className="h-4 w-4 text-blue-700" />
                  <span>
                    {recentTransferredRfps.rfpNos.length} Replacement RFPs Created from Cancelled RFP{' '}
                    <span className="font-mono">{recentTransferredRfps.sourceRfpNo}</span> — Ready to Print
                  </span>
                </div>
                <p className="text-[11px] text-blue-900">
                  Each replacement RFP automatically prints{' '}
                  <strong className="font-mono">
                    &quot;Cancelled RFP: {recentTransferredRfps.sourceRfpNo}&quot;
                  </strong>{' '}
                  at the top. Click any RFP below to open its Print Window.
                </p>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {recentTransferredRfps.rfpNos.map((no) => {
                    const recDevNorm = (recentTransferredRfps.developer || '').trim().toLowerCase();
                    const matchedGroup = (snapshot?.rfpGroups || []).find(
                      (g) =>
                        !g.isCancelled &&
                        g.rfpNo.trim().toLowerCase() === no.trim().toLowerCase() &&
                        (!recDevNorm || (g.developer || '').trim().toLowerCase() === recDevNorm)
                    );
                    return (
                      <button
                        key={no}
                        type="button"
                        disabled={!matchedGroup}
                        onClick={() => {
                          if (!matchedGroup) return;
                          setPrintableIsDraft(false);
                          setPrintableGroup(matchedGroup);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 bg-white px-2.5 py-1 font-mono text-[11px] font-bold text-blue-800 hover:bg-blue-700 hover:text-white transition-colors disabled:opacity-50"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        Print {no}
                        {matchedGroup && (
                          <span className="font-sans text-[10px] font-medium opacity-80">
                            ({matchedGroup.accountCount} · {formatPesoDisplay(String(matchedGroup.totalAmount))})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRecentTransferredRfps(null)}
                className="rounded p-1 text-blue-700 hover:bg-blue-100"
                title="Dismiss quick-print bar"
                aria-label="Dismiss quick-print bar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* RFP Batch Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto max-h-[65vh]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    {canUseForceAdvOrZero && (
                      <th className="px-2.5 py-2.5 w-8 text-center">
                        <input
                          type="checkbox"
                          checked={
                            visibleForceEligibleGroups.length > 0 &&
                            visibleForceEligibleGroups.every((g) =>
                              selectedReleasingGroupKeys.has(g.groupKey)
                            )
                          }
                          disabled={visibleForceEligibleGroups.length === 0}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedReleasingGroupKeys((prev) => {
                              const next = new Set(prev);
                              for (const g of visibleForceEligibleGroups) {
                                if (checked) next.add(g.groupKey);
                                else next.delete(g.groupKey);
                              }
                              return next;
                            });
                          }}
                          title="Select all visible Pending CV / Cheque Released RFPs (for Force ADV / Zero Bill)"
                          aria-label="Select all visible pending RFPs"
                          className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500 cursor-pointer disabled:opacity-40"
                        />
                      </th>
                    )}
                    <th className="px-3 py-2.5 w-8"></th>
                    <th className="px-3 py-2.5 whitespace-nowrap">RFP No / Date</th>
                    <th className="px-3 py-2.5">Developer &amp; Biller</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">Mode</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Total Amount</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">CV / Cheque</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">ORs</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">Stage</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">Aging</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRfpGroups.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canUseForceAdvOrZero ? 11 : 10}
                        className="px-4 py-10 text-center text-slate-500"
                      >
                        No RFP batches match your current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRfpGroups.map((group) => {
                      const isExpanded = Boolean(expandedGroupKeys[group.groupKey]);
                      const isForceEligible =
                        !group.isCancelled &&
                        (group.stage === 'Pending CV' || group.stage === 'Cheque Released');
                      const isSelectedForForce =
                        isForceEligible && selectedReleasingGroupKeys.has(group.groupKey);
                      const isNewlyTransferred = Boolean(
                        recentTransferredRfps &&
                          (!recentTransferredRfps.developer ||
                            (group.developer || '').trim().toLowerCase() ===
                              recentTransferredRfps.developer.trim().toLowerCase()) &&
                          recentTransferredRfps.rfpNos.some(
                            (no) => no.trim().toLowerCase() === group.rfpNo.trim().toLowerCase()
                          )
                      );
                      return (
                        <React.Fragment key={group.groupKey}>
                          <tr
                            className={`transition-colors ${
                              isSelectedForForce
                                ? 'bg-amber-50/75 hover:bg-amber-50'
                                : isNewlyTransferred
                                ? 'bg-blue-50/70 hover:bg-blue-50'
                                : 'hover:bg-slate-50/80'
                            }`}
                          >
                            {canUseForceAdvOrZero && (
                              <td className="px-2.5 py-2.5 text-center">
                                {isForceEligible ? (
                                  <input
                                    type="checkbox"
                                    checked={isSelectedForForce}
                                    onChange={() => {
                                      setSelectedReleasingGroupKeys((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(group.groupKey)) next.delete(group.groupKey);
                                        else next.add(group.groupKey);
                                        return next;
                                      });
                                    }}
                                    title={`Select ${group.rfpNo} for Force ADV / Zero Bill`}
                                    aria-label={`Select ${group.rfpNo}`}
                                    className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500 cursor-pointer"
                                  />
                                ) : (
                                  <span className="text-slate-300" aria-hidden="true">
                                    ·
                                  </span>
                                )}
                              </td>
                            )}
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedGroupKeys((prev) => ({
                                    ...prev,
                                    [group.groupKey]: !prev[group.groupKey],
                                  }))
                                }
                                className="p-0.5 text-slate-500 hover:text-slate-900"
                                aria-label="Toggle RFP account details"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-4 h-4" />
                                ) : (
                                  <ChevronRight className="w-4 h-4" />
                                )}
                              </button>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5 font-mono font-bold text-slate-900">
                                <span>{group.rfpNo}</span>
                                {group.rows.some((r) => isMigratedSoaId(r.requestId)) && (
                                  <span
                                    title="Contains row(s) promoted from Migrated_Bills_2026"
                                    className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-700"
                                  >
                                    Migrated
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500">
                                {formatDisplayDate(group.rfpDate) || '—'} · {group.accountCount} acct
                                {group.accountCount > 1 ? 's' : ''}
                              </div>
                              {group.replacedCancelledRfpNos &&
                                group.replacedCancelledRfpNos.length > 0 && (
                                  <div
                                    title={`Replaces cancelled RFP: ${group.replacedCancelledRfpNos.join(', ')}`}
                                    className="mt-0.5 font-mono text-[10px] font-semibold text-amber-800"
                                  >
                                    Cancelled RFP: {group.replacedCancelledRfpNos.join(', ')}
                                  </div>
                                )}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-semibold text-slate-900">
                                {group.developer || '—'}
                              </div>
                              <div className="text-[11px] text-slate-600">{group.billerSummary}</div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="font-medium text-slate-800">
                                {group.isOnlineLiquidation ? 'Online Liquidation' : 'Regular Cheque'}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {group.isMultiAccount ? 'Multi-Account' : 'Single Account'} ·{' '}
                                {group.payType || '—'}
                                {group.expectedEbanking
                                  ? ` · ${
                                      resolveEbankingLookup(
                                        snapshot?.ebankingLookups,
                                        group.expectedEbanking
                                      )?.accountName || group.expectedEbanking
                                    }`
                                  : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900 whitespace-nowrap">
                              {formatPesoDisplay(String(group.totalAmount))}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap font-mono text-[11px]">
                              {group.cvNumber ? (
                                <>
                                  <div className="font-semibold text-slate-900">
                                    {group.cvNumber}
                                  </div>
                                  <div className="text-[10px] text-slate-500">
                                    CV: {formatDisplayDate(group.cvDate) || '—'}
                                  </div>
                                  {group.cvReceivedDate && (
                                    <div className="text-[10px] text-emerald-700">
                                      Rcvd: {formatDisplayDate(group.cvReceivedDate)}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-400">Pending</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                              {group.isOnlineLiquidation ? (
                                <span className="text-[11px] text-slate-400">CV Only</span>
                              ) : (
                                <span className="font-semibold text-slate-700">
                                  {group.orReceipts.length} receipt
                                  {group.orReceipts.length === 1 ? '' : 's'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <span className={getStageTextTone(group.stage)}>{group.stage}</span>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              {(() => {
                                const ag = rfpAgingByKey.get(group.groupKey) || computeRfpGroupAging(group);
                                return (
                                  <div className="inline-flex flex-col items-start gap-0.5">
                                    <span
                                      title={
                                        ag.isSettled
                                          ? ag.label
                                          : `${ag.label} ${ag.anchorLabel}${ag.anchorDateIso ? ` (${formatDisplayDate(ag.anchorDateIso)})` : ''}`
                                      }
                                      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10.5px] font-bold tabular-nums ${ag.badgeClass}`}
                                    >
                                      {ag.label}
                                    </span>
                                    {!ag.isSettled && ag.days !== null && (
                                      <span className="text-[9.5px] text-slate-500">
                                        {ag.anchorLabel}
                                      </span>
                                    )}
                                  </div>
                                );
                              })()}
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {/* Open Print Window */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPrintableIsDraft(false);
                                    setPrintableGroup(group);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  Print Window
                                </button>

                                {/* Receive CV / Cheque */}
                                {canRecordCv && !group.isCancelled && group.stage === 'Pending CV' && (
                                  <button
                                    type="button"
                                    onClick={() => openCvModal(group)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 text-[11px] font-semibold text-white hover:bg-blue-800"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    {group.isOnlineLiquidation
                                      ? 'Receive CV (Liquidation)'
                                      : 'Record CV & Cheque'}
                                  </button>
                                )}

                                {/* Encode OR / Receipts (Non-online Cheque Released or add more to Paid) */}
                                {canEncodeOr &&
                                  !group.isCancelled &&
                                  !group.isOnlineLiquidation &&
                                  (group.stage === 'Cheque Released' || group.stage === 'Paid') && (
                                    <button
                                      type="button"
                                      onClick={() => openOrModal(group)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 text-[11px] font-semibold text-white hover:bg-emerald-800"
                                    >
                                      <Receipt className="w-3.5 h-3.5" />
                                      {group.orReceipts.length > 0 ? '+ Add OR' : 'Encode OR'}
                                    </button>
                                  )}

                                {/* Edit RFP (Edit Details / Add SOA / Remove SOA) */}
                                {(canEditRfpData || canAddRfpSoa || canRemoveRfpSoa) &&
                                  !group.isCancelled && (
                                    <button
                                      type="button"
                                      onClick={() => setEditingRfpGroup(group)}
                                      title="Edit RFP details, add SOA, or remove SOA (with history)"
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      Edit
                                    </button>
                                  )}

                                {/* Cancel & Transfer to New RFP */}
                                {canCancelRfp &&
                                  canCreateRfp &&
                                  !group.isCancelled &&
                                  (group.stage === 'Pending CV' ||
                                    group.stage === 'Cheque Released') && (
                                    <button
                                      type="button"
                                      onClick={() => openTransferRfpModal(group)}
                                      title="Cancel & Transfer to New RFP(s) — edit before transfer, move all/some, or split"
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 bg-amber-50 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                    >
                                      <ArrowRightLeft className="w-3 h-3" />
                                      Transfer
                                    </button>
                                  )}

                                {/* Cancel RFP */}
                                {canCancelRfp &&
                                  !group.isCancelled &&
                                  (group.stage === 'Pending CV' ||
                                    group.stage === 'Cheque Released') && (
                                    <button
                                      type="button"
                                      onClick={() => openCancelRfpModal(group)}
                                      title="Cancel RFP and return SOAs to Without RFP"
                                      className="p-1 rounded border border-slate-200 bg-white text-slate-500 hover:text-red-700 hover:border-red-300"
                                    >
                                      <XCircle className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                              </div>
                            </td>
                          </tr>

                          {/* Expanded Account Breakdown */}
                          {isExpanded && (
                            <tr className="bg-slate-50/70">
                              <td colSpan={canUseForceAdvOrZero ? 11 : 10} className="px-6 py-3">
                                <div className="space-y-2">
                                  <div className="text-[11px] font-semibold text-slate-700">
                                    Accounts Included in {group.rfpNo} ({group.rows.length})
                                  </div>
                                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                                    {group.rows.map((r) => (
                                      <div
                                        key={r.rowIndex}
                                        className="rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px]"
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="font-mono font-bold text-slate-900">
                                            {r.accountNo}
                                          </span>
                                          <div className="flex items-center gap-1.5">
                                            <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                              {formatPesoDisplay(r.rfpAmount)}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setLedgerTarget({
                                                  accountNo: r.accountNo,
                                                  developer: r.developer || group.developer,
                                                  biller: r.biller,
                                                  year: r.year || undefined,
                                                  highlightMonth: r.month || undefined,
                                                  highlightRfpNo: group.rfpNo || undefined,
                                                })
                                              }
                                              title="Open Account Ledger (Printable View)"
                                              className="inline-flex items-center gap-0.5 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-blue-700 hover:bg-blue-100"
                                            >
                                              <BookOpen className="h-2.5 w-2.5" />
                                              Ledger
                                            </button>
                                          </div>
                                        </div>
                                        <div className="text-slate-600 mt-0.5">
                                          {r.biller || '—'} · {r.site || '—'}
                                        </div>
                                        <div className="text-[10px] text-slate-500 mt-0.5">
                                          {r.month} {r.year} · Cons: {r.consumption || '—'} · Due:{' '}
                                          {r.dueDate || '—'}
                                        </div>
                                      </div>
                                    ))}
                                  </div>

                                  {group.orReceipts.length > 0 && (
                                    <div className="pt-1">
                                      <div className="text-[11px] font-semibold text-emerald-800 mb-1">
                                        Encoded OR / Receipts ({group.orReceipts.length})
                                      </div>
                                      <div className="space-y-1">
                                        {group.orReceipts.map((orRec) => (
                                          <div
                                            key={orRec.rowIndex}
                                            className="text-[11px] text-slate-700 font-mono"
                                          >
                                            • {formatDisplayDate(orRec.receiptDate) || '—'} · {orRec.receiptType}
                                            {orRec.receiptNo ? ` #${orRec.receiptNo}` : ''}
                                            {orRec.accountNo ? ` (Acct ${orRec.accountNo})` : ''}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: OR REGISTER (CV_OR) ==================== */}
      {activeTab === 'or_register' && (
        <div className="space-y-3">
          <div className="rounded-lg border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={orSearch}
                onChange={(e) => setOrSearch(e.target.value)}
                onPaste={(e) => {
                  const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                  if (normalized) {
                    e.preventDefault();
                    setOrSearch(normalized);
                  }
                }}
                title={SMART_SEARCH_TOOLTIP}
                placeholder="Search CV_OR by Developer, RFP No, CV No, Receipt Type, Account..."
                className="w-full pl-8 pr-7 py-1.5 text-xs rounded-md border border-slate-300 focus:outline-none focus:border-blue-600"
              />
              {orSearch && (
                <button
                  type="button"
                  onClick={() => setOrSearch('')}
                  aria-label="Clear OR register search"
                  title="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleExportOrCsv}
              disabled={filteredOrRecords.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto max-h-[65vh]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Developer</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">RFP No</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">CV No</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">CV Date</th>
                    <th className="px-3 py-2.5">Receipt Type / Details</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">Receipt Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredOrRecords.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                        No OR / Receipt records encoded in CV_OR yet.
                      </td>
                    </tr>
                  ) : (
                    filteredOrRecords.map((rec) => (
                      <tr key={rec.rowIndex} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {rec.developer || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold text-blue-700 whitespace-nowrap">
                          {rec.rfpNo || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-800 whitespace-nowrap">
                          {rec.cvNo || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                          {formatDisplayDate(rec.cvDate) || '—'}
                        </td>
                        <td className="px-3 py-2 text-slate-800">{rec.receiptType || '—'}</td>
                        <td className="px-3 py-2 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                          {formatDisplayDate(rec.receiptDate) || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 4: CANCELLED RFPs HISTORICAL REGISTER ==================== */}
      {activeTab === 'replenishment' && snapshot && (
        <OnlineReplenishmentPanel
          currentUser={currentUser}
          dbConfig={dbConfig}
          snapshot={snapshot}
          canTag={canTagReplenishment}
          onRefreshSnapshot={async () => {
            await syncWorkspace(true);
          }}
        />
      )}

      {activeTab === 'deferred' && (
        <DeferredSoaPanel
          deferredSoas={deferredSoas}
          snapshot={snapshot}
          canDeferManage={canDefer}
          canDeferOverride={canDeferOverride}
          busySoaKey={deferBusyKey}
          onEditDefer={(soa) => setDeferTargetSoa(soa)}
          onReleaseDefer={handleReleaseDeferSoa}
        />
      )}

      {activeTab === 'contested' && (
        <ContestedSoasTabPanel
          contestedSoas={contestedSoas}
          snapshot={snapshot}
          contextLabel="RFP Creation"
          canContest={canContest}
          busySoaId={contestBusyKey}
          onResolve={handleResolveContestSoa}
          onEditReason={(soa) => setContestTargetSoa(soa)}
        />
      )}

      {activeTab === 'cancelled_history' && (
        <div className="space-y-3">
          {/* Summary & Filter Toolbar */}
          <div className="rounded-lg border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div>
                <span className="text-slate-500">Cancelled RFPs:</span>{' '}
                <strong className="font-mono text-red-700">{filteredCancelledRfpGroups.length}</strong>
                {filteredCancelledRfpGroups.length !== cancelledRfpGroups.length && (
                  <span className="text-slate-400 font-mono"> / {cancelledRfpGroups.length}</span>
                )}
              </div>
              <div>
                <span className="text-slate-500">Cancelled Account Lines:</span>{' '}
                <strong className="font-mono text-slate-900">
                  {filteredCancelledRfpGroups.reduce((s, g) => s + g.accountCount, 0)}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Cancelled Total:</span>{' '}
                <strong className="font-mono text-slate-900 tabular-nums">
                  {formatPesoDisplay(
                    String(filteredCancelledRfpGroups.reduce((s, g) => s + g.totalAmount, 0))
                  )}
                </strong>
              </div>
              <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                {(
                  [
                    ['all', `All (${cancelledSourceCounts.all})`],
                    ['live', `Live 2027 (${cancelledSourceCounts.live})`],
                    ['migrated', `2026 Migrated (${cancelledSourceCounts.migrated})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCancelledSourceFilter(key)}
                    className={`px-2 py-0.5 rounded font-semibold transition-colors whitespace-nowrap ${
                      cancelledSourceFilter === key
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-slate-300 bg-slate-50/70 px-2 py-1 text-xs text-slate-700"
                title="Filter Cancelled RFPs by RFP Date Created"
              >
                <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span className="text-[11px] font-medium text-slate-600 whitespace-nowrap">
                  Date Created
                </span>
                <NumericDateInput
                  aria-label="Cancelled RFP Date Created from"
                  value={cancelledDateFrom}
                  onChange={setCancelledDateFrom}
                  className="w-[138px] rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 focus:border-blue-600 focus:outline-none"
                />
                <span className="text-slate-400 text-[11px]">–</span>
                <NumericDateInput
                  aria-label="Cancelled RFP Date Created to"
                  value={cancelledDateTo}
                  onChange={setCancelledDateTo}
                  className="w-[138px] rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const today = todayIsoDate();
                    if (cancelledDateFrom === today && cancelledDateTo === today) {
                      setCancelledDateFrom('');
                      setCancelledDateTo('');
                    } else {
                      setCancelledDateFrom(today);
                      setCancelledDateTo(today);
                    }
                  }}
                  className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors whitespace-nowrap ${
                    cancelledDateFrom === todayIsoDate() && cancelledDateTo === todayIsoDate()
                      ? 'bg-blue-700 text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Today
                </button>
                {(cancelledDateFrom || cancelledDateTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCancelledDateFrom('');
                      setCancelledDateTo('');
                    }}
                    aria-label="Clear Cancelled RFP Date Created filter"
                    title="Clear Cancelled RFP Date Created filter"
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="relative w-64">
                <Search className="pointer-events-none w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={cancelledSearch}
                  onChange={(e) => setCancelledSearch(e.target.value)}
                  onPaste={(e) => {
                    const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                    if (normalized) {
                      e.preventDefault();
                      setCancelledSearch(normalized);
                    }
                  }}
                  title={SMART_SEARCH_TOOLTIP}
                  placeholder="Search RFP No, Account, Reason, Payee..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs rounded-md border border-slate-300 focus:outline-none focus:border-blue-600"
                />
                {cancelledSearch && (
                  <button
                    type="button"
                    onClick={() => setCancelledSearch('')}
                    aria-label="Clear cancelled RFP search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleExportCancelledCsv}
                disabled={filteredCancelledRfpGroups.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                Export History CSV
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-950">
            All cancelled RFPs remain permanently archived here with full account details. Every SOA linked to a cancelled RFP automatically returns to <strong>Without RFP</strong> so it can be re-processed into a new RFP.
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto max-h-[65vh]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 whitespace-nowrap">RFP No / Date</th>
                    <th className="px-3 py-2.5">Developer &amp; Payee</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">RFP Type / E-Banking</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Amount</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">Prev CV</th>
                    <th className="px-3 py-2.5">Cancellation Details</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCancelledRfpGroups.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        {cancelledRfpGroups.length === 0
                          ? 'No cancelled RFPs recorded yet.'
                          : 'No cancelled RFPs match your search.'}
                      </td>
                    </tr>
                  ) : (
                    filteredCancelledRfpGroups.map((group) => {
                      const ebMatch = resolveEbankingLookup(
                        snapshot?.ebankingLookups,
                        group.expectedEbanking
                      );
                      return (
                        <tr
                          key={`cancelled-${group.groupKey}`}
                          onClick={() => setCancelledDetailGroup(group)}
                          className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                        >
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-red-700 line-through">
                                {group.rfpNo}
                              </span>
                              {group.sourceOrigin === 'Migrated_Bills_2026' ? (
                                <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-amber-800">
                                  2026 Legacy
                                </span>
                              ) : group.hasMigratedSource ? (
                                <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-violet-800">
                                  2026 Migrated
                                </span>
                              ) : null}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              {formatDisplayDate(group.rfpDate) || '—'} · {group.accountCount} acct
                              {group.accountCount > 1 ? 's' : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-slate-900">
                              {group.developer || '—'}
                            </div>
                            <div className="text-[11px] text-slate-600">{group.billerSummary}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-slate-800">
                              {group.payType || (group.expectedEbanking ? 'E-Banking' : 'Cheque')}
                              {group.isOnlineLiquidation ? ' (Online Liq.)' : ''}
                            </div>
                            {group.expectedEbanking ? (
                              <div className="text-[10px] text-slate-500">
                                {ebMatch
                                  ? `${ebMatch.accountName} (${ebMatch.accountNo})`
                                  : group.expectedEbanking}
                              </div>
                            ) : (
                              <div className="text-[10px] text-slate-500">
                                Payable to: {group.billerSummary}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-700 whitespace-nowrap">
                            {formatPesoDisplay(String(group.totalAmount))}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap font-mono text-[11px] text-slate-600">
                            {group.cvNumber ? (
                              <>
                                <div>{group.cvNumber}</div>
                                <div className="text-[10px] text-slate-400">
                                  CV: {formatDisplayDate(group.cvDate) || '—'}
                                  {group.cvReceivedDate ? ` · Rcvd: ${formatDisplayDate(group.cvReceivedDate)}` : ''}
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 max-w-[280px]">
                            <div className="text-[11px] font-medium text-red-800 break-words">
                              {group.cancelReason || 'Cancelled'}
                            </div>
                          </td>
                          <td
                            className="px-3 py-2.5 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setCancelledDetailGroup(group)}
                                className="px-2.5 py-1 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700"
                              >
                                View Details
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPrintableIsDraft(false);
                                  setPrintableGroup(group);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                Print Window
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: ENCODE PAPER BILL / MANUAL SOA (FULL INTAKE PARITY) ==================== */}
      {manualSoaOpen && (
        <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Encode Paper Bill (Manual SOA)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Full parity with Bills Intake — saves to <span className="font-mono">SOA</span> and automatically selects payable bills for your RFP (skips Zero / Advance-settled bills).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManualSoaOpen(false)}
                className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {/* Duplicate Detection Alert */}
              {manualSoaDuplicates.length > 0 && (
                <div
                  role="alert"
                  className="rounded-md border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="min-w-0">
                      <p className="font-semibold">
                        Duplicate Combination Detected ({manualSoaForm.accountNo} · {manualSoaForm.year} ·{' '}
                        {manualSoaForm.month} · {manualSoaForm.type})
                      </p>
                      <ul className="mt-1 space-y-0.5 text-amber-900">
                        {manualSoaDuplicates.map((m, idx) => (
                          <li key={`${m.source}-${m.rowIndex}-${idx}`}>
                            Found in <span className="font-mono font-medium">{m.source}</span> — Ref{' '}
                            <span className="font-mono">{m.referenceId}</span> (Row #{m.rowIndex})
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {/* Arithmetic Mismatch Alert */}
              {manualSoaMathCheck && (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-900"
                >
                  <div className="flex items-center gap-2">
                    <Calculator className="h-4 w-4 shrink-0 text-red-700" />
                    <span>
                      {manualSoaMathCheck.positiveArrearExcluded
                        ? 'Current Due (excluding positive arrears) equals '
                        : 'Arrear + Current Due equals '}
                      <strong className="font-mono tabular-nums">
                        {formatPesoDisplay(String(manualSoaMathCheck.expected))}
                      </strong>
                      , which differs from Total Due (
                      <span className="font-mono tabular-nums">
                        {formatPesoDisplay(manualSoaForm.totalDue)}
                      </span>
                      ).{' '}
                      {manualSoaMathCheck.positiveArrearExcluded
                        ? 'Positive arrears belong to a separate prior-month SOA.'
                        : 'Verify against the paper bill.'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateManualSoaField('totalDue', manualSoaMathCheck.expected.toFixed(2))
                    }
                    className="rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-800 hover:bg-red-100 whitespace-nowrap"
                  >
                    Set Total to {formatPesoDisplay(String(manualSoaMathCheck.expected))}
                  </button>
                </div>
              )}

              {/* Inline Validation Error */}
              {manualSoaError && (
                <div
                  role="alert"
                  className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800"
                >
                  {manualSoaError}
                </div>
              )}

              {/* Section 1: Statement & Account */}
              <div>
                <h4 className="mb-2.5 border-b border-slate-100 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Statement &amp; Account
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      SOA ID <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      value={manualSoaForm.soaId}
                      onChange={(e) => updateManualSoaField('soaId', e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Transaction Type <span className="text-red-600">*</span>
                    </label>
                    <select
                      value={manualSoaForm.type}
                      onChange={(e) => updateManualSoaField('type', e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                    >
                      {(snapshot?.transactionTypes || ['Bills']).map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Month <span className="text-red-600">*</span>
                      </label>
                      <select
                        value={manualSoaForm.month}
                        onChange={(e) => updateManualSoaField('month', e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white"
                      >
                        {SOA_MONTH_OPTIONS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Year <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="number"
                        min={2020}
                        max={2099}
                        value={manualSoaForm.year}
                        onChange={(e) => updateManualSoaField('year', e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="block font-semibold text-slate-700">
                        Account No <span className="text-red-600">*</span>
                      </label>
                      <button
                        type="button"
                        disabled={!manualSoaForm.accountNo.trim() || !snapshot}
                        onClick={() =>
                          setLedgerTarget({
                            accountNo: manualSoaForm.accountNo.trim(),
                            developer: manualSoaForm.developer.trim(),
                            biller: manualSoaForm.payee.trim(),
                            year: manualSoaForm.year.trim() || undefined,
                            highlightMonth: manualSoaForm.month.trim() || undefined,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-40"
                      >
                        <BookOpen className="h-3 w-3" />
                        Ledger
                      </button>
                    </div>
                    <input
                      type="text"
                      list="rfp-manual-acct-list"
                      value={manualSoaForm.accountNo}
                      onChange={(e) => updateManualSoaField('accountNo', e.target.value)}
                      placeholder="Type or pick account..."
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono"
                    />
                    <datalist id="rfp-manual-acct-list">
                      {(snapshot?.accountLookups || []).map((a, idx) => (
                        <option key={`${a.accntId || idx}-${a.accountNo}`} value={a.accountNo}>
                          {a.developer ? `${a.developer} · ` : ''}
                          {a.payee || a.site}
                        </option>
                      ))}
                    </datalist>
                    <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(manualSoaForm.isOneOff)}
                        onChange={(e) => updateManualSoaField('isOneOff', e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600 focus:ring-amber-600"
                      />
                      <span>One-Off / Unregistered Account</span>
                      {manualSoaForm.isOneOff && (
                        <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          One-Off
                        </span>
                      )}
                    </label>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Developer <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      value={manualSoaForm.developer}
                      onChange={(e) => updateManualSoaField('developer', e.target.value)}
                      placeholder="e.g. CDC, TNADC"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="block font-semibold text-slate-700">
                        Payee / Biller <span className="text-red-600">*</span>
                      </label>
                      {manualSoaRecommendedPayMethod ? (
                        <span
                          className={`text-[11px] font-medium whitespace-nowrap ${
                            isOnlinePayMethod(manualSoaRecommendedPayMethod)
                              ? 'text-emerald-700'
                              : 'text-slate-600'
                          }`}
                        >
                          Recommended: {manualSoaRecommendedPayMethod}
                        </span>
                      ) : manualSoaForm.payee.trim() ? (
                        <span className="text-[11px] text-slate-400">No LUT_Dropdown match</span>
                      ) : null}
                    </div>
                    <input
                      type="text"
                      list="rfp-manual-payee-list"
                      value={manualSoaForm.payee}
                      onChange={(e) => updateManualSoaField('payee', e.target.value)}
                      placeholder="e.g. Meralco, Bocaue Water District"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                    />
                    <datalist id="rfp-manual-payee-list">
                      {manualSoaPayeeSuggestions.map((p) => (
                        <option key={p} value={p} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Site <span className="font-normal text-slate-400">(Optional)</span>
                    </label>
                    <input
                      type="text"
                      value={manualSoaForm.site}
                      onChange={(e) => updateManualSoaField('site', e.target.value)}
                      placeholder="e.g. B4, SJC"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Date Submitted <span className="font-normal text-slate-400">(Optional)</span>
                    </label>
                    <NumericDateInput
                      value={manualSoaForm.dateSubmitted}
                      onChange={(val) => updateManualSoaField('dateSubmitted', val)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono tabular-nums"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">
                      Scanned Bill / Drive Link{' '}
                      <span className="font-normal text-slate-400">(Optional)</span>
                    </label>
                    <input
                      type="url"
                      value={manualSoaForm.link}
                      onChange={(e) => updateManualSoaField('link', e.target.value)}
                      placeholder="https://drive.google.com/..."
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Billing Cycle & Dates */}
              <div>
                <h4 className="mb-2.5 border-b border-slate-100 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Billing Cycle &amp; Dates
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Cycle From <span className="text-red-600">*</span>
                    </label>
                    <NumericDateInput
                      value={manualSoaForm.from}
                      onChange={(val) => updateManualSoaField('from', val)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Cycle To <span className="text-red-600">*</span>
                    </label>
                    <NumericDateInput
                      value={manualSoaForm.to}
                      onChange={(val) => updateManualSoaField('to', val)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Due Date <span className="text-red-600">*</span>
                    </label>
                    <NumericDateInput
                      value={manualSoaForm.dueDate}
                      onChange={(val) => updateManualSoaField('dueDate', val)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Grace Period <span className="font-normal text-slate-400">(Optional)</span>
                    </label>
                    <NumericDateInput
                      value={manualSoaForm.gracePeriod}
                      onChange={(val) => updateManualSoaField('gracePeriod', val)}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono tabular-nums"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">Consumption</label>
                    <input
                      type="text"
                      value={manualSoaForm.consumption}
                      onChange={(e) => updateManualSoaField('consumption', e.target.value)}
                      placeholder="e.g. 420 kWh or 15 cu.m"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Section 3: Amounts (₱) — Arrears, Advances & Before/After Due */}
              <div>
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-1">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Amounts (₱)
                  </h4>
                  <span className="text-[11px] text-slate-400">
                    Use negative Arrear (e.g. -2000) for advance credits · Positive arrears excluded from Total Due
                  </span>
                </div>

                {manualSoaAdvanceSummary &&
                  manualSoaAdvanceSummary.currentAdvanceBalance > 0 &&
                  !isCancelledSoaType(manualSoaForm.type) &&
                  manualSoaTreatmentInfo.treatment !== 'advance_deposit' && (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-900">
                      <div className="min-w-0">
                        <span className="font-semibold">Available Advance / Credit Balance: </span>
                        <span className="font-mono font-semibold tabular-nums">
                          {formatPesoDisplay(manualSoaAdvanceSummary.currentAdvanceBalance)}
                        </span>
                        <span className="ml-1.5 text-[11px] text-blue-700">
                          (Deposits {formatPesoDisplay(manualSoaAdvanceSummary.totalAdvanceDeposited)} · Applied {formatPesoDisplay(manualSoaAdvanceSummary.totalAdvanceApplied)})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const credit = manualSoaAdvanceSummary.currentAdvanceBalance;
                          const current = parseMoneyNumber(manualSoaForm.currentDue) ?? 0;
                          const netTotal = Number((current - credit).toFixed(2));
                          setManualSoaForm((prev) => ({
                            ...prev,
                            arrear: (-credit).toFixed(2),
                            totalDue: netTotal.toFixed(2),
                          }));
                          setManualSoaError(null);
                        }}
                        className="rounded border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                      >
                        Apply -{formatPesoDisplay(manualSoaAdvanceSummary.currentAdvanceBalance)} as Arrear
                      </button>
                    </div>
                  )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Current Month Charges (₱) <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={manualSoaForm.currentDue}
                      onChange={(e) => updateManualSoaField('currentDue', e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 text-right font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Less: Advance / Credit (₱){' '}
                      <span className="font-normal text-slate-400">(Optional)</span>
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={(() => {
                        const n = parseMoneyNumber(manualSoaForm.arrear);
                        if (n !== null && n < -0.005) return Math.abs(n).toFixed(2);
                        return '';
                      })()}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) {
                          updateManualSoaField('arrear', '');
                          return;
                        }
                        const cleaned = raw.replace(/^-+/, '');
                        const n = parseMoneyNumber(cleaned);
                        updateManualSoaField('arrear', n !== null && n > 0 ? `-${cleaned}` : '');
                      }}
                      placeholder="0.00 (no minus sign)"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 text-right font-mono tabular-nums placeholder:font-sans"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Amount On/Before Due (₱){' '}
                      <span className="font-normal text-slate-400">(Optional)</span>
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={manualSoaForm.amountBeforeDue}
                      onChange={(e) => updateManualSoaField('amountBeforeDue', e.target.value)}
                      placeholder="Discount / pre-penalty"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 text-right font-mono tabular-nums placeholder:font-sans"
                    />
                    {(() => {
                      const bm = classifyBeforeAfterDueMode({
                        currentDue: manualSoaForm.currentDue,
                        arrear: manualSoaForm.arrear,
                        amountBeforeDue: manualSoaForm.amountBeforeDue,
                        totalDue: manualSoaForm.totalDue,
                      });
                      if (bm.mode === 'standard') return null;
                      return (
                        <div
                          className={`mt-1 inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            bm.mode === 'early_discount'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                          }`}
                        >
                          {bm.label}
                        </div>
                      );
                    })()}
                  </div>

                  <div className="sm:col-span-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                      <label className="flex items-center gap-1.5 font-semibold text-slate-700">
                        <span>
                          Total Due (₱) <span className="text-red-600">*</span>
                        </span>
                        {!manualSoaAdminOverride && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            Auto-calculated
                          </span>
                        )}
                      </label>
                      <div className="flex items-center gap-2.5">
                        {canOverrideSoaTotal && (
                          <button
                            type="button"
                            onClick={() => setManualSoaAdminOverride((v) => !v)}
                            className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                              manualSoaAdminOverride
                                ? 'border-amber-400 bg-amber-100 text-amber-900'
                                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            {manualSoaAdminOverride ? 'Admin Override: ON' : 'Admin Override'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setManualSoaForm((prev) => ({
                              ...prev,
                              arrear: '0.00',
                              currentDue: '0.00',
                              totalDue: '0.00',
                            }));
                            setManualSoaError(null);
                          }}
                          className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:underline"
                        >
                          Set as ₱0 Bill
                        </button>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => {
                            const calc = computeEffectiveSoaTotal(
                              manualSoaForm.arrear,
                              manualSoaForm.currentDue
                            );
                            if (calc.expectedTotal !== null) {
                              updateManualSoaField('totalDue', calc.expectedTotal.toFixed(2));
                            } else {
                              updateManualSoaField('totalDue', calc.effectiveArrear.toFixed(2));
                            }
                          }}
                          className="text-[11px] font-medium text-blue-700 hover:underline"
                        >
                          {(parseMoneyNumber(manualSoaForm.arrear) ?? 0) > 0.005
                            ? 'Auto-calc (Excl. +Arrear)'
                            : (parseMoneyNumber(manualSoaForm.arrear) ?? 0) < -0.005
                            ? 'Auto-calc (Current − Credit)'
                            : 'Match Current Due'}
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      readOnly={!manualSoaAdminOverride}
                      value={manualSoaForm.totalDue}
                      onChange={(e) => {
                        if (!manualSoaAdminOverride) return;
                        updateManualSoaField('totalDue', e.target.value);
                      }}
                      placeholder="0.00"
                      className={`w-full px-3 py-2 rounded border text-right font-mono text-sm font-semibold tabular-nums ${
                        !manualSoaAdminOverride
                          ? 'border-slate-200 bg-slate-50 text-slate-800 cursor-default'
                          : 'border-amber-400 bg-white text-slate-900'
                      }`}
                    />

                    {/* Before vs After Due Diff Banner */}
                    {!isCancelledSoaType(manualSoaForm.type) &&
                      manualSoaBeforeAfterInfo.amountBeforeDue !== null && (
                        <div
                          className={`mt-2 rounded-md border px-3 py-2 text-[11px] leading-relaxed ${
                            manualSoaBeforeAfterInfo.hasPositiveDiff
                              ? manualSoaBeforeAfterInfo.isPastDue
                                ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                                : 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                              : manualSoaBeforeAfterInfo.difference < -0.005
                              ? 'border-red-200 bg-red-50/80 text-red-900'
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">
                              {manualSoaBeforeAfterInfo.hasAnyDiff ? (
                                <>
                                  Before vs. After Due Diff:{' '}
                                  <span className="font-mono tabular-nums">
                                    {manualSoaBeforeAfterInfo.difference >= 0 ? '+' : ''}
                                    {formatPesoDisplay(manualSoaBeforeAfterInfo.difference)}
                                  </span>
                                  {manualSoaBeforeAfterInfo.percentDiff !== null && (
                                    <span className="ml-1 font-mono text-[10px] opacity-80">
                                      ({manualSoaBeforeAfterInfo.percentDiff >= 0 ? '+' : ''}
                                      {manualSoaBeforeAfterInfo.percentDiff.toFixed(1)}%)
                                    </span>
                                  )}
                                </>
                              ) : (
                                'Amount Before Due matches Total Due (₱0.00 difference)'
                              )}
                            </span>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  const before = parseMoneyNumber(manualSoaForm.amountBeforeDue);
                                  if (before !== null) {
                                    updateManualSoaField('totalDue', (before * 1.1).toFixed(2));
                                  }
                                }}
                                className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100"
                              >
                                Set After Due (+10%)
                              </button>
                              {manualSoaBeforeAfterInfo.difference < -0.005 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const before = parseMoneyNumber(manualSoaForm.amountBeforeDue);
                                    if (before !== null) {
                                      updateManualSoaField('totalDue', before.toFixed(2));
                                    }
                                  }}
                                  className="rounded border border-red-300 bg-white px-2 py-0.5 text-[10px] font-medium text-red-700 hover:bg-red-50"
                                >
                                  Match Before Due
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                    {/* Live Billing Treatment Preview */}
                    {!isCancelledSoaType(manualSoaForm.type) &&
                      manualSoaTreatmentInfo.treatment !== 'standard' && (
                        <div
                          className={`mt-2 rounded-md border px-3 py-2 text-[11px] leading-relaxed ${
                            manualSoaTreatmentInfo.treatment === 'advance_deposit' ||
                            manualSoaTreatmentInfo.treatment === 'full_advance'
                              ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                              : manualSoaTreatmentInfo.treatment === 'overpayment_credit' ||
                                manualSoaTreatmentInfo.treatment === 'partial_advance'
                              ? 'border-blue-200 bg-blue-50/80 text-blue-900'
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">
                              Billing Treatment: {manualSoaTreatmentInfo.label}
                            </span>
                            <span className="font-mono text-[10px] font-semibold uppercase tracking-wide">
                              {manualSoaTreatmentInfo.requiresDisbursement
                                ? 'Proceeds to Online / RFP'
                                : 'Auto-Closes at SOA (Skips Online / RFP)'}
                            </span>
                          </div>
                          <p className="mt-0.5 opacity-90">{manualSoaTreatmentSummary}</p>
                        </div>
                      )}
                  </div>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  Total {formatPesoDisplay(manualSoaForm.totalDue)}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                {manualSoaDuplicates.length > 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Duplicate ({manualSoaDuplicates.length})
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Clear
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setManualSoaOpen(false)}
                  className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    !manualSoaForm.soaId.trim() ||
                    !manualSoaForm.accountNo.trim() ||
                    !manualSoaForm.totalDue.trim()
                  }
                  onClick={requestSaveManualSoaConfirm}
                  className="px-4 py-1.5 rounded-md bg-emerald-700 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {!isCancelledSoaType(manualSoaForm.type) &&
                  isAutoAdvanceBillingTreatment(manualSoaTreatmentInfo.treatment)
                    ? 'Save & Auto-Process Advance'
                    : 'Save Paper Bill'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CV RECEIVING (REGULAR OR ONLINE LIQUIDATION) ==================== */}
      {cvModalGroup && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !busy) {
              e.stopPropagation();
              setCvModalGroup(null);
              return;
            }
            if (e.key !== 'Tab') return;
            const orderedStops: Array<HTMLElement | null> = [
              cvNumberInputRef.current,
              cvDateInputRef.current,
              cvDateReceivedInputRef.current,
              cvRecordButtonRef.current,
            ];
            const active = document.activeElement as HTMLElement | null;
            const currentIdx = orderedStops.indexOf(active);

            // If leaving Date Received forward via Tab, allow shorthand date commit to enable Record CV
            if (!e.shiftKey && currentIdx === 2) {
              e.preventDefault();
              window.requestAnimationFrame(() => {
                const recordBtn = cvRecordButtonRef.current;
                if (recordBtn && !recordBtn.disabled) {
                  recordBtn.focus();
                } else {
                  cvNumberInputRef.current?.focus();
                }
              });
              return;
            }

            const enabledStops = orderedStops.filter(
              (el): el is HTMLElement =>
                Boolean(el) && !(el as HTMLButtonElement | HTMLInputElement).disabled
            );
            if (enabledStops.length === 0) return;

            e.preventDefault();
            const enabledIdx = enabledStops.indexOf(active as HTMLElement);
            if (enabledIdx === -1) {
              (e.shiftKey ? enabledStops[enabledStops.length - 1] : enabledStops[0]).focus();
              return;
            }
            const nextIdx = e.shiftKey
              ? (enabledIdx - 1 + enabledStops.length) % enabledStops.length
              : (enabledIdx + 1) % enabledStops.length;
            enabledStops[nextIdx].focus();
          }}
        >
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {cvModalGroup.isOnlineLiquidation
                    ? 'CV Receiving — Online Payment Liquidation'
                    : 'CV Receiving — CV & Cheque (OTC Payment)'}
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">
                  {cvModalGroup.rfpNo} · {cvModalGroup.accountCount} account(s) ·{' '}
                  {formatPesoDisplay(String(cvModalGroup.totalAmount))}
                </p>
              </div>
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setCvModalGroup(null)}
                className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              {cvModalGroup.isOnlineLiquidation ? (
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-blue-950">
                  <strong>CV Only (No Cheque):</strong> Recording CV details tags the RFP &amp; SOA(s)
                  as <strong>Paid &amp; Liquidated</strong>. Fund-return monitoring continues in your
                  existing external tracker.
                </div>
              ) : (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                  <strong>Cheque Released:</strong> Recording CV details tags the SOA(s) as{' '}
                  <strong>Cheque Released</strong> (subject to OTC payment &amp; OR encoding).
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">CV Number *</label>
                <input
                  ref={cvNumberInputRef}
                  type="text"
                  autoFocus
                  value={cvNumber}
                  onChange={(e) => setCvNumber(e.target.value)}
                  placeholder="e.g. CV-2026-00412"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 font-mono text-xs focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/25"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">CV Date *</label>
                  <NumericDateInput
                    inputRef={cvDateInputRef}
                    selectOnFocus
                    value={cvDate}
                    onChange={setCvDate}
                    className="w-full px-3 py-2 rounded-md border border-slate-300 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/25"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date Received *</label>
                  <NumericDateInput
                    inputRef={cvDateReceivedInputRef}
                    selectOnFocus
                    value={cvDateReceived}
                    onChange={setCvDateReceived}
                    className="w-full px-3 py-2 rounded-md border border-slate-300 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/25"
                  />
                </div>
              </div>

              {!cvModalGroup.isOnlineLiquidation && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-slate-100">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Cheque No <span className="font-normal text-slate-400">(optional)</span>
                    </label>
                    <input
                      type="text"
                      tabIndex={-1}
                      value={chequeNoInput}
                      onChange={(e) => setChequeNoInput(e.target.value)}
                      placeholder="e.g. CHK-0001234"
                      className="w-full px-3 py-2 rounded-md border border-slate-300 font-mono text-xs focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Cheque Date <span className="font-normal text-slate-400">(optional)</span>
                    </label>
                    <NumericDateInput
                      tabIndex={-1}
                      value={chequeDateInput}
                      onChange={setChequeDateInput}
                      placeholder="MM-DD-YYYY"
                      className="w-full px-3 py-2 rounded-md border border-slate-300 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setCvModalGroup(null)}
                className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                ref={cvRecordButtonRef}
                type="button"
                disabled={!cvNumber.trim() || !cvDate || !cvDateReceived}
                onClick={requestCvReleaseConfirm}
                className="px-4 py-1.5 rounded-md bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1 disabled:opacity-50"
              >
                {cvModalGroup.isOnlineLiquidation
                  ? 'Record CV (Liquidated)'
                  : 'Record CV & Cheque'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: ENCODE MULTI-OR / RECEIPTS ==================== */}
      {orModalGroup && (
        <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Encode Official Receipts / Payment Receipts (CV_OR)
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">
                  {orModalGroup.rfpNo} · CV {orModalGroup.cvNumber || '—'} ·{' '}
                  {orModalGroup.accountCount} account(s) — supports multiple ORs per RFP/CV
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOrModalGroup(null)}
                className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">
                  Add one row per OR or receipt issued for the accounts under this CV. Once saved,
                  linked SOAs are tagged <strong>Paid</strong>.
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setOrEntries((prev) => [
                      ...prev,
                      {
                        accountNo: orModalGroup.rows[0]?.accountNo || '',
                        receiptType: 'Official Receipt',
                        receiptNo: '',
                        receiptDate: todayIsoDate(),
                        amount: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-blue-300 bg-blue-50 text-blue-700 font-semibold hover:bg-blue-100 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Receipt Row
                </button>
              </div>

              <div className="space-y-2">
                {orEntries.map((entry, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-lg border border-slate-200 p-2.5 bg-slate-50/50"
                  >
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                        Account No
                      </label>
                      <select
                        value={entry.accountNo}
                        onChange={(e) => {
                          const v = e.target.value;
                          setOrEntries((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, accountNo: v } : row))
                          );
                        }}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white font-mono text-[11px]"
                      >
                        <option value="">(All / Shared)</option>
                        {orModalGroup.rows.map((r) => (
                          <option key={r.rowIndex} value={r.accountNo}>
                            {r.accountNo} ({r.biller || r.site})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                        Receipt Type
                      </label>
                      <select
                        value={entry.receiptType}
                        onChange={(e) => {
                          const v = e.target.value;
                          setOrEntries((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, receiptType: v } : row))
                          );
                        }}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-[11px]"
                      >
                        {RECEIPT_TYPES.map((rt) => (
                          <option key={rt} value={rt}>
                            {rt}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                        OR / Ref #
                      </label>
                      <input
                        type="text"
                        value={entry.receiptNo}
                        onChange={(e) => {
                          const v = e.target.value;
                          setOrEntries((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, receiptNo: v } : row))
                          );
                        }}
                        placeholder="OR-12345"
                        className="w-full px-2 py-1.5 rounded border border-slate-300 font-mono text-[11px]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                        Receipt Date
                      </label>
                      <NumericDateInput
                        value={entry.receiptDate}
                        onChange={(v) => {
                          setOrEntries((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, receiptDate: v } : row))
                          );
                        }}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 font-mono text-[11px] tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-2 flex items-end gap-1">
                      <div className="flex-1">
                        <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                          Amount
                        </label>
                        <input
                          type="text"
                          value={entry.amount}
                          onChange={(e) => {
                            const v = e.target.value;
                            setOrEntries((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, amount: v } : row))
                            );
                          }}
                          className="w-full px-2 py-1.5 rounded border border-slate-300 font-mono text-[11px] text-right"
                        />
                      </div>
                      {orEntries.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setOrEntries((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1.5 text-slate-400 hover:text-red-600"
                          aria-label="Remove receipt row"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setOrModalGroup(null)}
                className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={orEntries.length === 0}
                onClick={requestOrEncodeConfirm}
                className="px-4 py-1.5 rounded-md bg-emerald-700 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                Save {orEntries.length} Receipt{orEntries.length === 1 ? '' : 's'} &amp; Mark Paid
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: ONLINE PAYMENT RECEIPT & ADDITIONAL FEES (REQUIRED ON ADD) ==================== */}
      {onlineReceiptModal && (() => {
        const billedNum = parseMoneyNumber(onlineReceiptModal.billedAmount) ?? 0;
        const existingConnectedFeeSum = onlineReceiptModal.connectedSoas.reduce(
          (sum, cs) =>
            onlineReceiptModal.selectedConnectedSoaIds[cs.soaId]
              ? sum + (parseMoneyNumber(cs.totalDue || cs.currentDue) ?? 0)
              : sum,
          0
        );
        const newCheckedFeeEntries = RFP_ADDITIONAL_FEE_TYPES.filter(
          (ft) => onlineReceiptModal.feeChecks[ft]?.enabled
        );
        const hasMissingFeeAmount = newCheckedFeeEntries.some(
          (ft) => (parseMoneyNumber(onlineReceiptModal.feeChecks[ft]?.amount || '') ?? 0) <= 0
        );
        const newFeeSum = newCheckedFeeEntries.reduce(
          (sum, ft) => sum + (parseMoneyNumber(onlineReceiptModal.feeChecks[ft]?.amount || '') ?? 0),
          0
        );
        const totalFeeSum = Number((existingConnectedFeeSum + newFeeSum).toFixed(2));
        const combinedModalTotal = Number((billedNum + totalFeeSum).toFixed(2));

        return (
          <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between shrink-0">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {onlineReceiptModal.mode === 'add'
                      ? 'Online Payment Receipt & Additional Fees'
                      : 'Edit Online Payment Receipt & Fees'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Confirm receipt details and check any additional fees (auto-creates separate Fee SOAs in SOA List while totaling in this RFP).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOnlineReceiptModal(null)}
                  className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs overflow-y-auto">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Account No</label>
                    <input
                      type="text"
                      value={onlineReceiptModal.entry.accountNo}
                      readOnly
                      className="w-full px-3 py-1.5 rounded-md border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Receipt Type *</label>
                    <select
                      value={onlineReceiptModal.entry.receiptType}
                      onChange={(e) =>
                        setOnlineReceiptModal((prev) =>
                          prev
                            ? { ...prev, entry: { ...prev.entry, receiptType: e.target.value } }
                            : prev
                        )
                      }
                      className="w-full px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs focus:outline-none focus:border-blue-600"
                    >
                      {RECEIPT_TYPES.map((rt) => (
                        <option key={rt} value={rt}>
                          {rt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">OR / Ref # *</label>
                    <input
                      type="text"
                      value={onlineReceiptModal.entry.receiptNo}
                      onChange={(e) =>
                        setOnlineReceiptModal((prev) =>
                          prev
                            ? { ...prev, entry: { ...prev.entry, receiptNo: e.target.value } }
                            : prev
                        )
                      }
                      placeholder="OR-12345 / Ref #"
                      className="w-full px-3 py-1.5 rounded-md border border-slate-300 font-mono text-xs focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Receipt Date *</label>
                    <NumericDateInput
                      value={onlineReceiptModal.entry.receiptDate}
                      onChange={(v) =>
                        setOnlineReceiptModal((prev) => {
                          if (!prev) return prev;
                          const prevBa = computeBeforeAfterDueInfo({
                            amountBeforeDue: prev.amountBeforeDue,
                            totalDue: prev.amountAfterDue,
                            dueDate: prev.dueDate,
                            referenceDate: prev.entry.receiptDate || todayIsoDate(),
                          });
                          const nextBa = computeBeforeAfterDueInfo({
                            amountBeforeDue: prev.amountBeforeDue,
                            totalDue: prev.amountAfterDue,
                            dueDate: prev.dueDate,
                            referenceDate: v || todayIsoDate(),
                          });
                          let nextBilled = prev.billedAmount;
                          if (nextBa.hasPositiveDiff && nextBa.recommendedAmountStr) {
                            const curNum = parseMoneyNumber(prev.billedAmount);
                            const matchesBeforeOrAfter =
                              curNum !== null &&
                              ((prevBa.amountBeforeDue !== null &&
                                Math.abs(curNum - prevBa.amountBeforeDue) <= 0.05) ||
                                (prevBa.amountAfterDue !== null &&
                                  Math.abs(curNum - prevBa.amountAfterDue) <= 0.05));
                            const isPenaltySplitActive = Boolean(
                              prev.feeChecks.Penalties?.enabled &&
                                Math.abs(
                                  (parseMoneyNumber(prev.feeChecks.Penalties.amount) ?? 0) -
                                    nextBa.difference
                                ) <= 0.05
                            );
                            if (matchesBeforeOrAfter && !isPenaltySplitActive) {
                              nextBilled = nextBa.recommendedAmountStr;
                            }
                          }
                          return {
                            ...prev,
                            billedAmount: nextBilled,
                            entry: { ...prev.entry, receiptDate: v },
                          };
                        })
                      }
                      className="w-full px-3 py-1.5 rounded-md border border-slate-300 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Billed Amount</label>
                    <input
                      type="text"
                      value={onlineReceiptModal.billedAmount}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOnlineReceiptModal((prev) =>
                          prev ? { ...prev, billedAmount: val } : prev
                        );
                      }}
                      placeholder="0.00"
                      className="w-full px-3 py-1.5 rounded-md border border-slate-300 font-mono text-xs text-right tabular-nums focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>

                {/* Automated Before vs. After Due Diff Bar (reacts to Receipt Date vs. Due Date) */}
                {(() => {
                  const modalBa = computeBeforeAfterDueInfo({
                    amountBeforeDue: onlineReceiptModal.amountBeforeDue,
                    totalDue: onlineReceiptModal.amountAfterDue,
                    dueDate: onlineReceiptModal.dueDate,
                    referenceDate: onlineReceiptModal.entry.receiptDate || todayIsoDate(),
                  });
                  if (
                    !modalBa.hasPositiveDiff ||
                    modalBa.amountBeforeDue === null ||
                    modalBa.amountAfterDue === null
                  ) {
                    return null;
                  }
                  const hasSplitPenalty = Boolean(
                    onlineReceiptModal.feeChecks.Penalties?.enabled &&
                      Math.abs(
                        (parseMoneyNumber(onlineReceiptModal.feeChecks.Penalties.amount) ?? 0) -
                          modalBa.difference
                      ) <= 0.05
                  );
                  const isBeforeSelected =
                    !hasSplitPenalty && Math.abs(billedNum - modalBa.amountBeforeDue) <= 0.05;
                  const isAfterSelected =
                    !hasSplitPenalty && Math.abs(billedNum - modalBa.amountAfterDue) <= 0.05;

                  return (
                    <div
                      className={`rounded-lg border p-3 space-y-2 ${
                        modalBa.isPastDue
                          ? 'border-amber-200 bg-amber-50/80 text-amber-950'
                          : 'border-emerald-200 bg-emerald-50/80 text-emerald-950'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          Before vs. After Due Diff: +{formatPesoDisplay(modalBa.difference)}
                          {modalBa.percentDiff !== null && (
                            <span className="ml-1 font-mono text-[10.5px] opacity-80">
                              (+{modalBa.percentDiff.toFixed(1)}%)
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[10.5px] font-semibold">
                          {modalBa.isPastDue
                            ? `Paid After Due (${formatDisplayDate(modalBa.dueDateIso) || '—'})`
                            : `Paid On/Before Due (${formatDisplayDate(modalBa.dueDateIso) || '—'})`}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setOnlineReceiptModal((prev) => {
                              if (!prev) return prev;
                              const nextChecks = { ...prev.feeChecks };
                              if (
                                nextChecks.Penalties?.enabled &&
                                Math.abs(
                                  (parseMoneyNumber(nextChecks.Penalties.amount) ?? 0) -
                                    modalBa.difference
                                ) <= 0.05
                              ) {
                                nextChecks.Penalties = { enabled: false, amount: '' };
                              }
                              return {
                                ...prev,
                                billedAmount: modalBa.amountBeforeDue!.toFixed(2),
                                feeChecks: nextChecks,
                              };
                            })
                          }
                          className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors ${
                            isBeforeSelected
                              ? 'border-emerald-700 bg-emerald-700 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          Before Due ({formatPesoDisplay(modalBa.amountBeforeDue)})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setOnlineReceiptModal((prev) => {
                              if (!prev) return prev;
                              const nextChecks = { ...prev.feeChecks };
                              if (
                                nextChecks.Penalties?.enabled &&
                                Math.abs(
                                  (parseMoneyNumber(nextChecks.Penalties.amount) ?? 0) -
                                    modalBa.difference
                                ) <= 0.05
                              ) {
                                nextChecks.Penalties = { enabled: false, amount: '' };
                              }
                              return {
                                ...prev,
                                billedAmount: modalBa.amountAfterDue!.toFixed(2),
                                feeChecks: nextChecks,
                              };
                            })
                          }
                          className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors ${
                            isAfterSelected
                              ? 'border-amber-700 bg-amber-700 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          After Due Combined ({formatPesoDisplay(modalBa.amountAfterDue)})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setOnlineReceiptModal((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    billedAmount: modalBa.amountBeforeDue!.toFixed(2),
                                    feeChecks: {
                                      ...prev.feeChecks,
                                      Penalties: {
                                        enabled: true,
                                        amount: modalBa.difference.toFixed(2),
                                      },
                                    },
                                  }
                                : prev
                            )
                          }
                          className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors ${
                            hasSplitPenalty
                              ? 'border-indigo-700 bg-indigo-700 text-white'
                              : 'border-indigo-300 bg-white text-indigo-800 hover:bg-indigo-50'
                          }`}
                        >
                          Split +{formatPesoDisplay(modalBa.difference)} as Penalties Fee SOA
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Existing Connected Non-Bill SOAs in SOA Tab (if any) */}
                {onlineReceiptModal.connectedSoas.length > 0 && (
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 space-y-2">
                    <div>
                      <div className="font-semibold text-indigo-950">
                        Existing Connected Non-Bill SOAs Found ({onlineReceiptModal.connectedSoas.length})
                      </div>
                      <p className="text-[11px] text-indigo-800">
                        Check which existing connected non-bill SOA(s) for this Account &amp; Period to include in this RFP:
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      {onlineReceiptModal.connectedSoas.map((cs) => (
                        <label
                          key={cs.soaId}
                          className="flex items-center justify-between gap-2 rounded border border-indigo-200 bg-white px-2.5 py-1.5 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={Boolean(onlineReceiptModal.selectedConnectedSoaIds[cs.soaId])}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setOnlineReceiptModal((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        selectedConnectedSoaIds: {
                                          ...prev.selectedConnectedSoaIds,
                                          [cs.soaId]: checked,
                                        },
                                      }
                                    : prev
                                );
                              }}
                              className="rounded border-indigo-300"
                            />
                            <span className="font-semibold text-slate-900">{cs.type}</span>
                            <span className="font-mono text-[10px] text-slate-500 truncate">
                              ({cs.soaId})
                            </span>
                          </div>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
                            {formatPesoDisplay(cs.totalDue || cs.currentDue)}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {/* Additional Fees Checklist (Auto-Creates Fee SOA Entries in SOA Tab) */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                  <div>
                    <div className="font-semibold text-slate-900">
                      Additional Fees (Check any that apply)
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Each checked fee automatically creates its own SOA entry in the SOA List and adds into this RFP total.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {RFP_ADDITIONAL_FEE_TYPES.map((feeType) => {
                      const cfg = onlineReceiptModal.feeChecks[feeType] || {
                        enabled: false,
                        amount: '',
                      };
                      return (
                        <div
                          key={feeType}
                          className={`rounded-md border px-2.5 py-2 transition-colors ${
                            cfg.enabled
                              ? 'border-blue-300 bg-blue-50/60'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <label className="flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={cfg.enabled}
                              onChange={(e) => {
                                const enabled = e.target.checked;
                                setOnlineReceiptModal((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        feeChecks: {
                                          ...prev.feeChecks,
                                          [feeType]: {
                                            enabled,
                                            amount: enabled ? prev.feeChecks[feeType]?.amount || '' : '',
                                          },
                                        },
                                      }
                                    : prev
                                );
                              }}
                              className="rounded border-slate-300"
                            />
                            <span className="font-semibold text-slate-800">{feeType}</span>
                          </label>
                          {cfg.enabled && (
                            <div className="mt-2 flex items-center gap-1.5">
                              <span className="text-[11px] font-semibold text-slate-500">₱</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={cfg.amount}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setOnlineReceiptModal((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          feeChecks: {
                                            ...prev.feeChecks,
                                            [feeType]: { enabled: true, amount: val },
                                          },
                                        }
                                      : prev
                                  );
                                }}
                                placeholder={`Enter ${feeType} amount`}
                                className="w-full px-2 py-1 rounded border border-blue-300 bg-white font-mono text-xs text-right tabular-nums focus:outline-none focus:border-blue-600"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {hasMissingFeeAmount && (
                    <p className="text-[11px] font-medium text-amber-700">
                      Enter a positive amount (&gt; 0) for each checked additional fee.
                    </p>
                  )}
                </div>

                {/* Live Billed + Fees = Combined RFP Total */}
                <div className="rounded-lg border border-slate-200 bg-slate-900 text-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="text-[10.5px] text-slate-300">
                      Billed Amount: <strong className="text-white">{formatPesoDisplay(String(billedNum))}</strong>
                      {' · '}
                      Additional Fees: <strong className="text-amber-300">{formatPesoDisplay(String(totalFeeSum))}</strong>
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {newCheckedFeeEntries.length > 0
                        ? `Will create ${newCheckedFeeEntries.length} new Fee SOA(s) in SOA List`
                        : 'No new Fee SOAs will be created'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">
                      Total RFP &amp; Receipt
                    </div>
                    <div className="font-mono text-sm font-bold tabular-nums">
                      {formatPesoDisplay(String(combinedModalTotal))}
                    </div>
                  </div>
                </div>

                <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 text-xs text-emerald-950 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={onlineReceiptModal.confirmedPaid}
                    onChange={(e) =>
                      setOnlineReceiptModal((prev) =>
                        prev ? { ...prev, confirmedPaid: e.target.checked } : prev
                      )
                    }
                    className="mt-0.5 rounded border-emerald-400"
                  />
                  <span>
                    Confirm this bill was already paid online and attach this receipt to the RFP.
                  </span>
                </label>
              </div>

              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setOnlineReceiptModal(null)}
                  className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    !onlineReceiptModal.confirmedPaid ||
                    !onlineReceiptModal.entry.receiptType.trim() ||
                    !onlineReceiptModal.entry.receiptNo.trim() ||
                    !onlineReceiptModal.entry.receiptDate.trim() ||
                    hasMissingFeeAmount
                  }
                  onClick={handleSaveOnlineReceiptModal}
                  className="px-4 py-1.5 rounded-md bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-45"
                >
                  {onlineReceiptModal.mode === 'add'
                    ? `Save Receipt & Add (${formatPesoDisplay(String(combinedModalTotal))})`
                    : `Update Receipt & Fees (${formatPesoDisplay(String(combinedModalTotal))})`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ==================== MODAL: CONNECTED NON-BILL SOAs SELECTION (REGULAR RFP) ==================== */}
      {connectedFeesModal && (() => {
        const billedNum = parseMoneyNumber(connectedFeesModal.billedAmount) ?? 0;
        const checkedSoas = connectedFeesModal.connectedSoas.filter(
          (s) => connectedFeesModal.selectedIds[s.soaId]
        );
        const feesSum = checkedSoas.reduce(
          (sum, s) => sum + (parseMoneyNumber(s.totalDue || s.currentDue) ?? 0),
          0
        );
        const combinedTotal = Number((billedNum + feesSum).toFixed(2));
        return (
          <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Connected Non-Bill SOAs Found
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {connectedFeesModal.billLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setConnectedFeesModal(null)}
                  className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3.5 text-xs">
                <p className="text-slate-600 leading-relaxed">
                  Select which connected non-bill SOA(s) to include with this bill in the RFP.
                  They remain separate entries in the <strong>SOA List</strong>, while this RFP displays them as one combined total with Billed Amount &amp; Fee breakdown.
                </p>

                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {connectedFeesModal.connectedSoas.map((cs) => {
                    const isChecked = Boolean(connectedFeesModal.selectedIds[cs.soaId]);
                    return (
                      <label
                        key={cs.soaId}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                          isChecked
                            ? 'border-blue-300 bg-blue-50/70'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setConnectedFeesModal((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      selectedIds: {
                                        ...prev.selectedIds,
                                        [cs.soaId]: checked,
                                      },
                                    }
                                  : prev
                              );
                            }}
                            className="rounded border-slate-300"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900">{cs.type}</div>
                            <div className="text-[10.5px] font-mono text-slate-500 truncate">
                              {cs.soaId} · {cs.month} {cs.year}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
                          {formatPesoDisplay(cs.totalDue || cs.currentDue)}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-900 text-white px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-300">
                    Billed: <strong className="text-white">{formatPesoDisplay(String(billedNum))}</strong>
                    {' + '}
                    Selected Fees ({checkedSoas.length}):{' '}
                    <strong className="text-amber-300">{formatPesoDisplay(String(feesSum))}</strong>
                  </div>
                  <div className="font-mono text-sm font-bold tabular-nums">
                    {formatPesoDisplay(String(combinedTotal))}
                  </div>
                </div>
              </div>

              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConnectedFeesModal(null)}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                {connectedFeesModal.mode === 'add' && (
                  <button
                    type="button"
                    onClick={() => handleSaveConnectedFeesModal(false)}
                    className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    Add Bill Only ({formatPesoDisplay(String(billedNum))})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleSaveConnectedFeesModal(true)}
                  className="px-4 py-1.5 rounded-md bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  {connectedFeesModal.mode === 'add'
                    ? checkedSoas.length > 0
                      ? `Add Bill + ${checkedSoas.length} Fee${checkedSoas.length > 1 ? 's' : ''} (${formatPesoDisplay(String(combinedTotal))})`
                      : `Add Bill (${formatPesoDisplay(String(billedNum))})`
                    : `Save Selection (${formatPesoDisplay(String(combinedTotal))})`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ==================== MODAL: CANCEL RFP (WITH REASON & WHAT WILL CHANGE PREVIEW) ==================== */}
      {cancelModalGroup && (() => {
        const cancelImpact = snapshot ? previewCancelRfpImpact(cancelModalGroup, snapshot) : null;
        return (
          <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-red-700">
                    Cancel RFP {cancelModalGroup.rfpNo}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {cancelModalGroup.developer || '—'} · {cancelModalGroup.accountCount} account(s) ·{' '}
                    {formatPesoDisplay(String(cancelModalGroup.totalAmount))}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCancelModalGroup(null)}
                  className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3.5 text-xs">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Cancellation Reason (Stored in Historical Archive)
                  </label>
                  <textarea
                    rows={3}
                    value={cancelReasonInput}
                    onChange={(e) => setCancelReasonInput(e.target.value)}
                    placeholder="e.g. Incorrect amount, changed payment mode from Cheque to E-Banking, duplicate submission..."
                    className="w-full px-3 py-2 rounded-md border border-slate-300 text-xs focus:outline-none focus:border-red-600"
                  />
                </div>

                <div className="rounded-lg border border-amber-200 bg-amber-50/80 p-3 space-y-2 text-amber-950">
                  <div className="text-[11px] font-bold text-amber-900">What will change</div>
                  <div className="space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        <strong>{cancelModalGroup.accountCount}</strong> SOA
                        {cancelModalGroup.accountCount > 1 ? 's' : ''} return to{' '}
                        <strong>Without RFP</strong>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] shrink-0">
                        <span className="rounded bg-white/80 px-1.5 py-0.5 border border-amber-200 text-slate-700">
                          In RFP
                        </span>
                        <span>→</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 border border-slate-200 font-semibold text-slate-800">
                          No RFP
                        </span>
                      </span>
                    </div>

                    {cancelImpact &&
                      cancelImpact.groupedOnlineRestores.map((g) => (
                        <div
                          key={`${g.restoreStatus}-${g.wasUnpaidOverride ? 'u' : 'p'}`}
                          className="flex items-center justify-between gap-2"
                        >
                          <span>
                            <strong>{g.count}</strong> online row{g.count > 1 ? 's' : ''} return to{' '}
                            <strong>{g.restoreStatus}</strong>
                            {g.wasUnpaidOverride ? ' (it was never paid)' : ''}
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] shrink-0">
                            <span className="rounded bg-white/80 px-1.5 py-0.5 border border-amber-200 text-slate-700">
                              In RFP
                            </span>
                            <span>→</span>
                            <span
                              className={`rounded px-1.5 py-0.5 border font-semibold ${
                                isPaidOnlineStatus(g.restoreStatus)
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-amber-100 border-amber-300 text-amber-900'
                              }`}
                            >
                              {g.restoreStatus}
                            </span>
                          </span>
                        </div>
                      ))}

                    {cancelImpact && cancelImpact.onlineRequeues.length > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          <strong>{cancelImpact.onlineRequeues.length}</strong> promoted/PRF bill
                          {cancelImpact.onlineRequeues.length > 1 ? 's' : ''} re-queued to{' '}
                          <strong>Online_Payment (Paid)</strong> for re-liquidation
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] shrink-0">
                          <span className="rounded bg-white/80 px-1.5 py-0.5 border border-amber-200 text-slate-700">
                            MIG PRF RFP
                          </span>
                          <span>→</span>
                          <span className="rounded px-1.5 py-0.5 border font-semibold bg-emerald-50 border-emerald-200 text-emerald-800">
                            Paid Online
                          </span>
                        </span>
                      </div>
                    )}

                    <div className="pt-1 text-[10.5px] text-amber-900/90 border-t border-amber-200/70">
                      A full-detail copy is permanently preserved in{' '}
                      <strong>4. Cancelled RFPs</strong>.
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 max-h-36 overflow-y-auto space-y-1">
                  <div className="text-[10.5px] font-semibold text-slate-600">
                    SOAs Returning to Without RFP ({cancelModalGroup.rows.length}):
                  </div>
                  {cancelModalGroup.rows.map((r) => (
                    <div
                      key={r.rowIndex}
                      className="flex items-center justify-between text-[11px] font-mono text-slate-800"
                    >
                      <span>
                        {r.accountNo} · {r.month} {r.year} ({r.requestId || 'Manual'})
                      </span>
                      <span className="font-semibold">{formatPesoDisplay(r.rfpAmount)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                {canCreateRfp ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openTransferRfpModal(cancelModalGroup, cancelReasonInput)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    Transfer to New RFP…
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCancelModalGroup(null)}
                    className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Keep RFP Active
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={requestCancelRfpConfirm}
                    className="px-4 py-1.5 rounded-md bg-red-700 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                  >
                    Cancel RFP &amp; Return SOAs
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ==================== MODAL: CANCELLED RFP FULL DETAILS POPUP ==================== */}
      {cancelledDetailGroup && (() => {
        const ebMatch = resolveEbankingLookup(
          snapshot?.ebankingLookups,
          cancelledDetailGroup.expectedEbanking
        );
        return (
          <div className="fixed inset-0 z-40 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900 font-mono">
                      Cancelled RFP {cancelledDetailGroup.rfpNo}
                    </h3>
                    <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold uppercase">
                      Cancelled
                    </span>
                    {cancelledDetailGroup.sourceOrigin === 'Migrated_Bills_2026' ? (
                      <span className="px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[10px] font-bold uppercase">
                        2026 Legacy (Migrated_Bills_2026)
                      </span>
                    ) : cancelledDetailGroup.hasMigratedSource ? (
                      <span className="px-2 py-0.5 rounded border border-violet-200 bg-violet-50 text-violet-800 text-[10px] font-bold uppercase">
                        Promoted 2026 Migrated
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {cancelledDetailGroup.developer || '—'} · {cancelledDetailGroup.billerSummary} ·{' '}
                    {cancelledDetailGroup.accountCount} account line
                    {cancelledDetailGroup.accountCount === 1 ? '' : 's'} ·{' '}
                    <strong className="font-mono text-slate-800">
                      {formatPesoDisplay(String(cancelledDetailGroup.totalAmount))}
                    </strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCancelledDetailGroup(null)}
                  className="p-1.5 rounded text-slate-500 hover:bg-slate-100"
                  aria-label="Close cancelled RFP details"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 overflow-y-auto space-y-4 text-xs">
                {/* Summary Metadata Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      RFP Date
                    </div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5">
                      {formatDisplayDate(cancelledDetailGroup.rfpDate) || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      RFP Type / Mode
                    </div>
                    <div className="font-semibold text-slate-900 mt-0.5">
                      {cancelledDetailGroup.payType ||
                        (cancelledDetailGroup.expectedEbanking ? 'E-Banking' : 'Cheque')}
                      {cancelledDetailGroup.isOnlineLiquidation ? ' (Online Liq.)' : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      {cancelledDetailGroup.expectedEbanking
                        ? 'E-Banking Account'
                        : 'Check Payable To'}
                    </div>
                    <div className="font-semibold text-slate-900 mt-0.5 truncate">
                      {cancelledDetailGroup.expectedEbanking
                        ? ebMatch
                          ? `${ebMatch.accountName} (${ebMatch.accountNo})`
                          : cancelledDetailGroup.expectedEbanking
                        : cancelledDetailGroup.billerSummary}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      Previous CV
                    </div>
                    <div className="font-mono text-slate-900 mt-0.5">
                      {cancelledDetailGroup.cvNumber
                        ? `${cancelledDetailGroup.cvNumber}${
                            cancelledDetailGroup.cvDate ? ` · ${formatDisplayDate(cancelledDetailGroup.cvDate)}` : ''
                          }${
                            cancelledDetailGroup.cvReceivedDate
                              ? ` · Rcvd ${formatDisplayDate(cancelledDetailGroup.cvReceivedDate)}`
                              : ''
                          }`
                        : '—'}
                    </div>
                  </div>
                </div>

                {/* Cancellation Reason Banner */}
                <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-red-900">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-red-700">
                    Cancellation Details
                  </div>
                  <div className="mt-0.5 font-medium">
                    {cancelledDetailGroup.cancelReason || 'Cancelled'}
                  </div>
                </div>

                {/* Complete Account Line-by-Line Table */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-slate-800">
                    Complete Account Breakdown ({cancelledDetailGroup.rows.length} line
                    {cancelledDetailGroup.rows.length === 1 ? '' : 's'})
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                        <tr>
                          <th className="px-2.5 py-2">SOA ID</th>
                          <th className="px-2.5 py-2">Account No</th>
                          <th className="px-2.5 py-2">Biller / Site</th>
                          <th className="px-2.5 py-2">Period</th>
                          <th className="px-2.5 py-2">Billing Cycle</th>
                          <th className="px-2.5 py-2">Due Date</th>
                          <th className="px-2.5 py-2 text-right">Cons.</th>
                          <th className="px-2.5 py-2 text-right">Amount</th>
                          <th className="px-2.5 py-2">Current SOA Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {cancelledDetailGroup.rows.map((r) => {
                          const linkedSoa = r.requestId
                            ? soaByIdMap.get(r.requestId.trim().toLowerCase())
                            : undefined;
                          return (
                            <tr key={`popup-c-row-${r.rowIndex}`}>
                              <td className="px-2.5 py-2 font-mono text-slate-600 whitespace-nowrap">
                                {r.requestId || '—'}
                              </td>
                              <td className="px-2.5 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                                {r.accountNo || '—'}
                              </td>
                              <td className="px-2.5 py-2">
                                <div className="font-medium text-slate-800">{r.biller || '—'}</div>
                                <div className="text-[10px] text-slate-500">
                                  {r.site || '—'} · {r.transactionType || 'Bills'}
                                </div>
                              </td>
                              <td className="px-2.5 py-2 whitespace-nowrap">
                                {r.month} {r.year}
                              </td>
                              <td className="px-2.5 py-2 font-mono text-[10.5px] whitespace-nowrap">
                                {r.dateFrom || r.dateTo
                                  ? `${r.dateFrom || '—'} → ${r.dateTo || '—'}`
                                  : '—'}
                              </td>
                              <td className="px-2.5 py-2 font-mono text-[10.5px] whitespace-nowrap">
                                {r.dueDate || '—'}
                              </td>
                              <td className="px-2.5 py-2 text-right tabular-nums">
                                {r.consumption || '—'}
                              </td>
                              <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                                {formatPesoDisplay(r.rfpAmount)}
                              </td>
                              <td className="px-2.5 py-2 whitespace-nowrap">
                                {linkedSoa ? (
                                  linkedSoa.hasRfp ? (
                                    <span className="font-semibold text-blue-700">
                                      Re-RFP&apos;d (
                                      {linkedSoa.matchedRfpRef || linkedSoa.lifecycleStatus})
                                    </span>
                                  ) : (
                                    <span className="font-semibold text-emerald-700">
                                      Returned to Without RFP
                                    </span>
                                  )
                                ) : (
                                  <span className="text-slate-400">No linked SOA</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = cancelledDetailGroup;
                    setCancelledDetailGroup(null);
                    setPrintableIsDraft(false);
                    setPrintableGroup(target);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:border-blue-500 hover:text-blue-700"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Packet
                </button>
                <button
                  type="button"
                  onClick={() => setCancelledDetailGroup(null)}
                  className="px-4 py-1.5 rounded-md bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ==================== DATA INTEGRITY & MISMATCH CHECKER MODAL ==================== */}
      {showDataIntegrity && snapshot && (
        <DataIntegrityModal
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canRepair={canEditRfpData || canCreateRfp}
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={async () => { await syncWorkspace(true); }}
          onClose={() => setShowDataIntegrity(false)}
        />
      )}

      {/* ==================== TEMPORARY: BACKFILL PREVIOUS ONLINE SOAS WITH RFP ==================== */}
      {showOnlineBackfill && snapshot && (
        <OnlinePaymentRfpBackfillModal
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canApply={canEditRfpData || canCreateRfp}
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={async () => { await syncWorkspace(true); }}
          onAppliedNotice={(msg) => setStatusNotice(msg)}
          onClose={() => setShowOnlineBackfill(false)}
        />
      )}

      {/* ==================== TEMPORARY: PENDING CV/OR ADVANCE RFP CHECK & MIGRATION ==================== */}
      {showAdvanceRfpTool && snapshot && (
        <PendingAdvanceRfpModal
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canApply={canRecordCv || canEncodeOr || canEditRfpData || canCreateRfp}
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={async () => {
            const fresh = await syncWorkspace(true);
            if (fresh) {
              void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
                username: currentUser.username,
                role: currentUser.accessLevel,
              });
            }
          }}
          onAppliedNotice={(msg) => setStatusNotice(msg)}
          onClose={() => setShowAdvanceRfpTool(false)}
        />
      )}

      {/* ==================== TEMPORARY: FORCE SELECTED RFP TO ADVANCE OR ZERO BILL ==================== */}
      {forceAdvZeroModalMode && snapshot && selectedForceGroups.length > 0 && (
        <ForceRfpAdvOrZeroModal
          snapshot={snapshot}
          selectedGroups={selectedForceGroups}
          initialMode={forceAdvZeroModalMode}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canApply={canUseForceAdvOrZero}
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={async () => {
            const fresh = await syncWorkspace(true);
            if (fresh) {
              void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
                username: currentUser.username,
                role: currentUser.accessLevel,
              });
            }
          }}
          onAppliedNotice={(msg) => setStatusNotice(msg)}
          onCompleted={() => setSelectedReleasingGroupKeys(new Set())}
          onClose={() => setForceAdvZeroModalMode(null)}
        />
      )}

      {/* ==================== EDIT RFP MODAL (DETAILS / ADD SOA / REMOVE SOA + HISTORY) ==================== */}
      {editingRfpGroup && snapshot && (
        <RfpEditModal
          group={editingRfpGroup}
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canEditData={canEditRfpData}
          canAddSoa={canAddRfpSoa}
          canRemoveSoa={canRemoveRfpSoa}
          canBypassApproval={canBypassApproval}
          onRequestConfirm={onRequestConfirm}
          onMutated={async (msg, patchedSnapshot) => {
            setStatusNotice(msg);
            if (patchedSnapshot) {
              setSnapshot(patchedSnapshot);
              onSnapshotUpdated?.(patchedSnapshot);
              void autoSyncPrfOutboundFeedSilent(dbConfig, patchedSnapshot, {
                username: currentUser.username,
                role: currentUser.accessLevel,
              });
            } else {
              const fresh = await syncWorkspace(true);
              if (fresh) {
                void autoSyncPrfOutboundFeedSilent(dbConfig, fresh, {
                  username: currentUser.username,
                  role: currentUser.accessLevel,
                });
              }
            }
          }}
          onClose={() => setEditingRfpGroup(null)}
        />
      )}

      {/* ==================== CANCEL & TRANSFER TO NEW RFP MODAL ==================== */}
      {transferModalGroup && snapshot && (
        <RfpTransferModal
          group={transferModalGroup}
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canBypassApproval={canBypassApproval}
          initialReason={transferInitialReason}
          onRequestConfirm={onRequestConfirm}
          onSwitchToCancelOnly={(reason) => openCancelRfpModal(transferModalGroup, reason)}
          onTransferred={handleRfpTransferred}
          onApprovalSubmitted={(msg) => setStatusNotice(msg)}
          onClose={() => {
            setTransferModalGroup(null);
            setTransferInitialReason('');
          }}
        />
      )}

      {/* ==================== OPEN PRINT WINDOW MODAL ==================== */}
      {livePrintableGroup && snapshot && (
        <RfpPrintableModal
          key={printableIsDraft ? 'draft-preview' : `saved::${livePrintableGroup.groupKey}`}
          group={livePrintableGroup}
          snapshot={snapshot}
          dbConfig={dbConfig}
          preparedBy={currentUser.fullName || currentUser.username}
          isDraftPreview={printableIsDraft}
          autoPrintJob={!printableIsDraft ? pendingAutoPrintJob : null}
          onAutoPrintConsumed={() => setPendingAutoPrintJob(null)}
          draftRfpControl={
            printableIsDraft
              ? {
                  rfpYear,
                  rfpMonth,
                  rfpSeq,
                  rfpNo,
                  isFormatValid: isRfpNoFormatValid,
                  isDuplicateRfpNo: isDuplicateActiveRfpNo,
                  canCreateRfp,
                  isSubmitting: busy,
                  isPrintedPendingSave: Boolean(
                    pendingPrintedDraft?.wasPrinted &&
                      buildRfpLinesSignature(pendingPrintedDraft.lines) ===
                        buildRfpLinesSignature(selectedLines)
                  ),
                  printedJobLabels: pendingPrintedDraft?.printedJobs || [],
                  missingOnlineReceiptAccountNo: missingOnlineReceiptLine?.accountNo,
                  onChangeYear: setRfpYear,
                  onChangeMonth: setRfpMonth,
                  onChangeSeq: setRfpSeq,
                  onBlurMonth: () =>
                    setRfpMonth((prev) => (prev.trim() ? prev.trim().padStart(2, '0') : prev)),
                  onBlurSeq: () =>
                    setRfpSeq((prev) => (prev.trim() ? prev.trim().padStart(7, '0') : '')),
                  onDraftPrinted: handleDraftPrinted,
                  onRequestCreateRfp: requestCreateRfpConfirm,
                  onMinimizeKeepLocked: () => {
                    setPrintableGroup(null);
                    setPrintableIsDraft(false);
                  },
                  onRequestDiscardPrintedDraft: requestDiscardPendingPrintedDraftConfirm,
                }
              : undefined
          }
          initialEntryFormatIds={
            printableIsDraft
              ? draftEntryFormatIds
              : rfpEntryFormatMap[livePrintableGroup.groupKey.toLowerCase()] ||
                rfpEntryFormatMap[livePrintableGroup.rfpNo.trim().toLowerCase()]
          }
          fallbackTemplateId={
            printableIsDraft
              ? undefined
              : legacyRfpFormatMap[livePrintableGroup.groupKey.toLowerCase()] ||
                legacyRfpFormatMap[livePrintableGroup.rfpNo.trim().toLowerCase()]
          }
          onEntryFormatChange={(entryFormatKey, tplId) => {
            if (printableIsDraft) {
              setSelectedLines((prev) =>
                prev.map((item) =>
                  buildRfpEntryFormatKey(item) === entryFormatKey
                    ? { ...item, rfpFormatId: tplId }
                    : item
                )
              );
            } else if (livePrintableGroup.rfpNo.trim()) {
              saveEntryFormatsForRfp(livePrintableGroup.groupKey, { [entryFormatKey]: tplId });
            }
          }}
          onClose={() => {
            setPrintableGroup(null);
            setPrintableIsDraft(false);
            setPendingAutoPrintJob(null);
          }}
        />
      )}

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
    </div>
  );
};
