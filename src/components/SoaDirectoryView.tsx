import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  BookOpen,
  Calculator,
  Calendar,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FolderKanban,
  History,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  SOA_CANCELLED_TYPE,
  SOA_MONTH_OPTIONS,
  SoaFormValues,
  SoaRecord,
  isAutoClosedSoaStatus,
  isCancelledSoaType,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  autoProcessAdvanceSoas,
  autoSyncPrfOutboundFeedSilent,
  buildAccountHistoricalLedger,
  cancelSoaRecord,
  classifySoaBillingTreatment,
  computeAccountAdvanceSummary,
  computeBeforeAfterDueInfo,
  classifyBeforeAfterDueMode,
  computeEffectiveSoaTotal,
  computeSoaMathCheck,
  fetchBillingWorkspaceSnapshot,
  isAutoAdvanceBillingTreatment,
  isConsolidatedOnlinePaymentStatus,
  isMigratedSoaId,
  findDuplicatesForForm,
  formatPesoDisplay,
  formatSoaTreatmentSummary,
  generateNextAdvanceRfpAndCvNumbers,
  getCachedBillingSnapshot,
  isOnlinePayMethod,
  lookupRecommendedPayMethod,
  matchesAccountAwareQuery,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
  patchSnapshotAfterAutoAdvance,
  patchSnapshotAfterCancelSoa,
  patchSnapshotAfterUpdateSoa,
  setSoaContestedStatus,
  setSoaDeferredStatus,
  updateSoaRecord,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { normalizeSmartSearchPaste, SMART_SEARCH_TOOLTIP } from '../utils/smartSearch';
import {
  exportRowsToCsv,
  formatDisplayDate,
  getDueDateUrgency,
  getTodayIsoDate,
  isUrgentDueDate,
  matchesIsoDateRange,
} from '../utils/billingUi';
import { NumericDateInput } from './NumericDateInput';
import { ContestedSoaDialog } from './ContestedSoaPanel';
import { DeferredSoaDialog } from './DeferredSoaPanel';
import { SoaLifecycleModal } from './SoaLifecycleModal';
import {
  AccountLedgerPopupModal,
  AccountLedgerPopupTarget,
} from './AccountLedgerPopupModal';
import { ScannedBillViewer } from './ScannedBillViewer';
import { DataIntegrityModal } from './DataIntegrityModal';
import { runDataIntegrityScan } from '../services/dataIntegrityService';
import { OnlinePaymentRfpBackfillModal } from './OnlinePaymentRfpBackfillModal';
import { scanOnlinePaymentRfpBackfillCandidates } from '../services/onlinePaymentBackfillService';
import { ToastBanner } from './ToastBanner';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';
import { submitApprovalRequest } from '../services/approvalService';
import { ApprovalDiffItem } from '../types/approval';

interface SoaDirectoryViewProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  canEdit: boolean;
  canBypassApproval?: boolean;
  canOverrideTotal?: boolean;
  canContest?: boolean;
  canDefer?: boolean;
  canDeferOverride?: boolean;
  initialSearch?: string;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  experimentalMode?: boolean;
}

type StatusFilter =
  | 'all'
  | 'active'
  | 'urgent'
  | 'no_rfp'
  | 'with_rfp'
  | 'cheque_released'
  | 'paid'
  | 'paid_liquidated'
  | 'online_payment'
  | 'advance_credit'
  | 'zero_bill'
  | 'deferred'
  | 'contested'
  | 'one_off'
  | 'cancelled';

type ModalMode = 'view' | 'edit';

const STATUS_PILLS: Array<{ key: StatusFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'urgent', label: 'Due ≤ 3d / Overdue' },
  { key: 'no_rfp', label: 'No RFP' },
  { key: 'with_rfp', label: 'RFP Processing' },
  { key: 'cheque_released', label: 'Cheque Released' },
  { key: 'paid', label: 'Paid (OR)' },
  { key: 'paid_liquidated', label: 'Paid & Liquidated' },
  { key: 'online_payment', label: 'Online Payment' },
  { key: 'advance_credit', label: 'Advance / Credit' },
  { key: 'zero_bill', label: 'Zero Bill' },
  { key: 'deferred', label: 'Deferred' },
  { key: 'contested', label: 'Contested' },
  { key: 'one_off', label: 'One-Off' },
  { key: 'cancelled', label: 'Cancelled' },
];

function compareTextAsc(a: string, b: string): number {
  const normA = (a || '').trim();
  const normB = (b || '').trim();
  if (!normA && !normB) return 0;
  if (!normA) return 1;
  if (!normB) return -1;
  return normA.localeCompare(normB, undefined, { numeric: true, sensitivity: 'base' });
}

function compareIsoDateAsc(a: string, b: string): number {
  const normA = parseSheetDateToIso(a) || (a || '').trim();
  const normB = parseSheetDateToIso(b) || (b || '').trim();
  if (!normA && !normB) return 0;
  if (!normA) return 1;
  if (!normB) return -1;
  return normA.localeCompare(normB);
}

function buildFormFromSoaRecord(record: SoaRecord): SoaFormValues {
  return {
    soaId: record.soaId,
    type: record.type || 'Bills',
    year: record.year,
    month: record.month || SOA_MONTH_OPTIONS[new Date().getMonth()],
    accountNo: record.accountNo,
    payee: record.payee,
    site: record.site,
    dateSubmitted: record.dateSubmitted,
    link: record.link,
    developer: record.developer,
    from: record.from,
    to: record.to,
    dueDate: record.dueDate,
    gracePeriod: record.gracePeriod,
    consumption: record.consumption,
    arrear: record.arrear,
    currentDue: record.currentDue,
    amountBeforeDue: record.amountBeforeDue,
    totalDue: record.totalDue,
    isOneOff: Boolean(record.isOneOff),
  };
}

function validateSoaForm(form: SoaFormValues): string | null {
  if (!form.soaId.trim()) return 'SOA ID is required.';
  if (!form.type.trim()) return 'Transaction Type is required.';
  if (!/^\d{4}$/.test(form.year.trim())) return 'Enter a valid 4-digit billing Year.';
  if (!form.month.trim()) return 'Select a billing Month.';
  if (!form.accountNo.trim()) return 'Account No is required.';
  if (!form.payee.trim()) return 'Payee is required.';
  if (!form.developer.trim()) return 'Developer is required.';

  if (!isCancelledSoaType(form.type)) {
    if (!form.from.trim()) return 'Billing Cycle From date is required.';
    if (!form.to.trim()) return 'Billing Cycle To date is required.';
    if (!form.dueDate.trim()) return 'Due Date is required.';
    if (parseMoneyNumber(form.currentDue) === null) {
      return 'Enter a valid Current Due amount.';
    }
    if (parseMoneyNumber(form.totalDue) === null) {
      return 'Enter a valid Total Due amount.';
    }
  }
  return null;
}

/**
 * Dedicated SOA directory tab for viewing, searching, filtering, and editing SOA records.
 */
export function SoaDirectoryView({
  currentUser,
  dbConfig,
  canEdit,
  canBypassApproval = true,
  canOverrideTotal = false,
  canContest = false,
  canDefer = false,
  canDeferOverride = false,
  initialSearch,
  onRequestConfirm,
  experimentalMode = false,
}: SoaDirectoryViewProps) {
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [expPage, setExpPage] = useState(1);
  const [expPageSize, setExpPageSize] = useState(25);
  const [isLoading, setIsLoading] = useState(() =>
    !getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Search & filter controls
  const [searchQuery, setSearchQuery] = useState(initialSearch || '');
  const [contestTargetSoa, setContestTargetSoa] = useState<SoaRecord | null>(null);
  const [contestBusyKey, setContestBusyKey] = useState<string | null>(null);
  const [deferTargetSoa, setDeferTargetSoa] = useState<SoaRecord | null>(null);
  const [deferBusyKey, setDeferBusyKey] = useState<string | null>(null);
  const [lifecycleTargetSoa, setLifecycleTargetSoa] = useState<SoaRecord | null>(null);

  const handleConfirmDeferSoa = async (
    soa: SoaRecord,
    deferUntilDate: string,
    reason: string
  ) => {
    setDeferBusyKey(soa.soaId || String(soa.rowIndex));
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
          moduleSource: 'SOA Directory · Deferred (Next Cycle)',
        }
      );
      setDeferTargetSoa(null);
      setStatusNotice(
        `Deferred ${soa.accountNo} (${soa.month} ${soa.year}) until ${formatDisplayDate(deferUntilDate) || deferUntilDate}.`
      );
      await loadDirectory(true);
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
        ? `Clears the matured Deferred (Next Cycle) flag on ${soa.accountNo} (${soa.month} ${soa.year}).`
        : `Moves ${soa.accountNo} (${soa.month} ${soa.year}) back into Online Pay before maturity (${soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'Next Cycle'}). Logged to Audit_Change_Log.`,
      details: [
        `Account: ${soa.accountNo} · ${soa.month} ${soa.year} · ${formatPesoDisplay(soa.totalDue)}`,
        `Payee: ${soa.payee || '—'} · Developer: ${soa.developer || '—'}`,
      ],
      confirmLabel: isMatured ? 'Clear Hold Flag' : 'Override & Release Now',
      tone: 'primary',
      onConfirm: async () => {
        setDeferBusyKey(soa.soaId || String(soa.rowIndex));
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
              moduleSource: 'SOA Directory · Release Deferred',
            }
          );
          setStatusNotice(`Released ${soa.accountNo} (${soa.month} ${soa.year}) back to Online Pay.`);
          await loadDirectory(true);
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
  const [ledgerTarget, setLedgerTarget] = useState<AccountLedgerPopupTarget | null>(null);

  const handleConfirmContestSoa = async (soa: SoaRecord, reason: string) => {
    setContestBusyKey(soa.soaId || String(soa.rowIndex));
    try {
      await setSoaContestedStatus(dbConfig, snapshot, soa, true, reason, {
        username: currentUser.username,
        role: currentUser.accessLevel,
        moduleSource: 'SOA Directory · Contested SOA',
      });
      setContestTargetSoa(null);
      setStatusNotice(`Marked ${soa.accountNo} (${soa.month} ${soa.year}) as Contested.`);
      await loadDirectory(true);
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
        moduleSource: 'SOA Directory · Contested SOA',
      });
      setStatusNotice(
        `Resolved contest on ${soa.accountNo} (${soa.month} ${soa.year}) — returned to normal queue.`
      );
      await loadDirectory(true);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to resolve contested SOA.');
    } finally {
      setContestBusyKey(null);
    }
  };

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [originFilter, setOriginFilter] = useState<'all' | 'fresh' | 'migrated'>('all');
  const [yearFilter, setYearFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [payMethodFilter, setPayMethodFilter] = useState('');
  const [developerFilter, setDeveloperFilter] = useState('');
  const [dateCreatedFrom, setDateCreatedFrom] = useState('');
  const [dateCreatedTo, setDateCreatedTo] = useState('');

  // View / Edit Modal state
  const [selectedRecord, setSelectedRecord] = useState<SoaRecord | null>(null);
  const [modalMode, setModalMode] = useState<ModalMode>('view');
  const [form, setForm] = useState<SoaFormValues | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [adminOverrideUnlocked, setAdminOverrideUnlocked] = useState(false);
  const [showDataIntegrity, setShowDataIntegrity] = useState(false);
  const [showOnlineBackfill, setShowOnlineBackfill] = useState(false);

  const integrityIssueCount = useMemo(
    () => (snapshot ? runDataIntegrityScan(snapshot).totalActionableIssues : 0),
    [snapshot]
  );

  const onlineBackfillCount = useMemo(
    () => (snapshot ? scanOnlinePaymentRfpBackfillCandidates(snapshot).candidates.length : 0),
    [snapshot]
  );

  const loadDirectory = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const next = await fetchBillingWorkspaceSnapshot(
          dbConfig,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          { forceRefresh }
        );
        setSnapshot(next);
        setSelectedRecord((prev) => {
          if (!prev) return null;
          const refreshed = next.soaAll.find((r) => r.rowIndex === prev.rowIndex) || null;
          if (refreshed) {
            setForm(buildFormFromSoaRecord(refreshed));
          }
          return refreshed;
        });
      } catch (err) {
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load SOA records from Utility Bill V2027.'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadDirectory(false);
  }, [loadDirectory]);

  // Receive background Migrated_Bills_2026 hydration automatically so Quick Ledgers populate without visiting Reports first
  useEffect(() => {
    return subscribeBillingSnapshotUpdates((updated) => {
      setSnapshot((prev) => {
        if (!prev) return updated;
        if ((updated.migratedAll?.length || 0) > (prev.migratedAll?.length || 0)) {
          return updated;
        }
        return prev;
      });
    });
  }, []);

  useEffect(() => {
    if (!selectedRecord) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-confirm-modal="true"]')) return;
        setSelectedRecord(null);
        setForm(null);
        setFormError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedRecord]);

  const soaAll = snapshot?.soaAll || [];

  const summaryCounts = useMemo(() => {
    let active = 0;
    let noRfp = 0;
    let withRfp = 0;
    let inOnlinePayment = 0;
    let autoClosed = 0;
    let cancelled = 0;

    for (const r of soaAll) {
      if (r.isCancelled) {
        cancelled += 1;
      } else {
        active += 1;
        if (r.hasRfp) {
          withRfp += 1;
        } else if (isAutoClosedSoaStatus(r.lifecycleStatus)) {
          autoClosed += 1;
        } else {
          noRfp += 1;
        }
        if (r.isInOnlinePayment) {
          inOnlinePayment += 1;
        }
      }
    }

    return {
      total: soaAll.length,
      active,
      noRfp,
      withRfp,
      inOnlinePayment,
      autoClosed,
      cancelled,
    };
  }, [soaAll]);

  const pendingAutoAdvanceSoas = useMemo(
    () =>
      soaAll.filter(
        (r) => !r.isCancelled && !r.hasRfp && isAutoAdvanceBillingTreatment(r.billingTreatment)
      ),
    [soaAll]
  );

  const filterOptions = useMemo(() => {
    const years = new Set<string>();
    const months = new Set<string>();
    const types = new Set<string>();
    const payMethods = new Set<string>();
    const developers = new Set<string>();

    for (const r of soaAll) {
      if (r.year) years.add(r.year);
      if (r.month) months.add(r.month);
      if (r.type) types.add(r.type);
      if (r.recommendedPayType) payMethods.add(r.recommendedPayType);
      if (r.developer) developers.add(r.developer);
    }

    const monthOrder = new Map<string, number>(
      SOA_MONTH_OPTIONS.map((m, i) => [m.toLowerCase(), i])
    );

    return {
      years: Array.from(years).sort((a, b) => b.localeCompare(a)),
      months: Array.from(months).sort(
        (a, b) =>
          (monthOrder.get(a.toLowerCase()) ?? 99) - (monthOrder.get(b.toLowerCase()) ?? 99)
      ),
      types: Array.from(types).sort((a, b) => a.localeCompare(b)),
      payMethods: Array.from(payMethods).sort((a, b) => a.localeCompare(b)),
      developers: Array.from(developers).sort((a, b) => a.localeCompare(b)),
    };
  }, [soaAll]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      statusFilter !== 'all' ||
      originFilter !== 'all' ||
      yearFilter ||
      monthFilter ||
      typeFilter ||
      payMethodFilter ||
      developerFilter ||
      dateCreatedFrom ||
      dateCreatedTo
  );

  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setOriginFilter('all');
    setYearFilter('');
    setMonthFilter('');
    setTypeFilter('');
    setPayMethodFilter('');
    setDeveloperFilter('');
    setDateCreatedFrom('');
    setDateCreatedTo('');
  };

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = soaAll.filter((r) => {
      if (originFilter === 'migrated' && !isMigratedSoaId(r.soaId)) return false;
      if (originFilter === 'fresh' && isMigratedSoaId(r.soaId)) return false;
      if (statusFilter === 'active' && r.isCancelled) return false;
      if (
        statusFilter === 'urgent' &&
        (r.isCancelled ||
          r.lifecycleStatus === 'Paid' ||
          r.lifecycleStatus === 'Paid & Liquidated' ||
          r.lifecycleStatus === 'Replenished (Awaiting CV)' ||
          isAutoClosedSoaStatus(r.lifecycleStatus) ||
          !isUrgentDueDate(r.dueDate))
      ) {
        return false;
      }
      if (statusFilter === 'no_rfp' && r.lifecycleStatus !== 'No RFP') return false;
      if (statusFilter === 'with_rfp' && (r.isCancelled || !r.hasRfp)) return false;
      if (statusFilter === 'cheque_released' && r.lifecycleStatus !== 'Cheque Released') {
        return false;
      }
      if (statusFilter === 'paid' && r.lifecycleStatus !== 'Paid') return false;
      if (statusFilter === 'paid_liquidated' && r.lifecycleStatus !== 'Paid & Liquidated') {
        return false;
      }
      if (statusFilter === 'online_payment' && (r.isCancelled || !r.isInOnlinePayment)) {
        return false;
      }
      if (
        statusFilter === 'advance_credit' &&
        (r.isCancelled ||
          (r.billingTreatment !== 'advance_deposit' &&
            r.billingTreatment !== 'partial_advance' &&
            r.billingTreatment !== 'full_advance' &&
            r.billingTreatment !== 'overpayment_credit'))
      ) {
        return false;
      }
      if (statusFilter === 'zero_bill' && (r.isCancelled || r.billingTreatment !== 'zero_bill')) {
        return false;
      }
      if (statusFilter === 'deferred' && (r.isCancelled || !r.isDeferred)) {
        return false;
      }
      if (statusFilter === 'contested' && (r.isCancelled || !r.isContested)) {
        return false;
      }
      if (statusFilter === 'one_off' && (r.isCancelled || !r.isOneOff)) {
        return false;
      }
      if (statusFilter === 'cancelled' && !r.isCancelled) return false;

      if (yearFilter && r.year !== yearFilter) return false;
      if (monthFilter && r.month.toLowerCase() !== monthFilter.toLowerCase()) return false;
      if (typeFilter && r.type.toLowerCase() !== typeFilter.toLowerCase()) return false;
      if (payMethodFilter === '__UNASSIGNED__') {
        if (r.recommendedPayType) return false;
      } else if (
        payMethodFilter &&
        r.recommendedPayType.toLowerCase() !== payMethodFilter.toLowerCase()
      ) {
        return false;
      }
      if (developerFilter && r.developer.toLowerCase() !== developerFilter.toLowerCase()) {
        return false;
      }
      if (
        (dateCreatedFrom || dateCreatedTo) &&
        !matchesIsoDateRange(r.dateCreated || r.dateSubmitted, dateCreatedFrom, dateCreatedTo)
      ) {
        return false;
      }

      if (!q) return true;
      const isClosed =
        r.lifecycleStatus === 'Paid' ||
        r.lifecycleStatus === 'Paid & Liquidated' ||
        r.lifecycleStatus === 'Settled via Advance' ||
        r.lifecycleStatus === 'Zero Bill' ||
        r.lifecycleStatus === 'Credit Carryover' ||
        r.lifecycleStatus === 'Cancelled';
      return matchesAccountAwareQuery(
        [
          r.soaId,
          r.accountNo,
          r.payee,
          r.site,
          r.developer,
          r.month,
          r.year,
          r.type,
          r.recommendedPayType,
          r.dateSubmitted,
          r.dateCreated || '',
          r.dueDate,
          r.matchedRfpRef || '',
          r.matchedCvNo || '',
          r.lifecycleStatus || '',
          r.totalDue,
        ].join(' '),
        r.accountNo,
        q,
        snapshot,
        {
          fields: {
            soa: r.soaId,
            acc: r.accountNo,
            biller: r.payee,
            site: r.site,
            dev: r.developer,
            month: r.month,
            year: r.year,
            type: r.type,
            rfp: r.matchedRfpRef,
            cv: r.matchedCvNo,
            status: r.lifecycleStatus,
          },
          flags: {
            rfp: Boolean(r.hasRfp || r.matchedRfpRef),
            cv: Boolean(r.matchedCvNo),
            or: r.lifecycleStatus === 'Paid' || r.lifecycleStatus === 'Paid & Liquidated',
            link: Boolean((r.link || '').trim()),
            arrear: (parseMoneyNumber(r.arrear) ?? 0) > 0,
            online: Boolean(r.isInOnlinePayment),
            paid: r.lifecycleStatus === 'Paid' || r.lifecycleStatus === 'Paid & Liquidated',
            deferred: Boolean(r.isDeferredActive),
            contested: Boolean(r.isContested),
          },
          amount: parseMoneyNumber(r.totalDue),
          dueDateIso: parseSheetDateToIso(r.dueDate),
          isSettledOrClosed: isClosed,
        }
      );
    });

    // Default sort: Due Date -> Payee -> Developer -> Pay Method (tie-breaker: Account No)
    return [...filtered].sort(
      (a, b) =>
        compareIsoDateAsc(a.dueDate, b.dueDate) ||
        compareTextAsc(a.payee, b.payee) ||
        compareTextAsc(a.developer, b.developer) ||
        compareTextAsc(a.recommendedPayType, b.recommendedPayType) ||
        compareTextAsc(a.accountNo, b.accountNo)
    );
  }, [
    snapshot,
    soaAll,
    searchQuery,
    statusFilter,
    originFilter,
    yearFilter,
    monthFilter,
    typeFilter,
    payMethodFilter,
    developerFilter,
    dateCreatedFrom,
    dateCreatedTo,
  ]);

  const filteredTotalAmount = useMemo(() => {
    return filteredRecords.reduce((sum, r) => {
      if (r.isCancelled) return sum;
      return sum + (parseMoneyNumber(r.totalDue) ?? 0);
    }, 0);
  }, [filteredRecords]);

  const selectedRecordIndex = useMemo(() => {
    if (!selectedRecord) return -1;
    return filteredRecords.findIndex((r) => r.rowIndex === selectedRecord.rowIndex);
  }, [filteredRecords, selectedRecord]);

  const handleExportCsv = () => {
    const headers = [
      'Account No',
      'Month',
      'Year',
      'Type',
      'Payee',
      'Site',
      'Developer',
      'Date Submitted',
      'Due Date',
      'Pay Method',
      'Amount Before Due',
      'Total Due',
      'After-Due Diff',
      'Status',
      'RFP Ref',
      'CV No',
      'Link',
    ];
    const rows = filteredRecords.map((r) => {
      const baInfo = computeBeforeAfterDueInfo({
        amountBeforeDue: r.amountBeforeDue,
        totalDue: r.totalDue,
        dueDate: r.dueDate,
      });
      return [
        r.accountNo,
        r.month,
        r.year,
        r.type,
        r.payee,
        r.site,
        r.developer,
        r.dateSubmitted,
        r.dueDate,
        r.recommendedPayType || 'Unassigned',
        r.amountBeforeDue ? (parseMoneyNumber(r.amountBeforeDue)?.toFixed(2) ?? r.amountBeforeDue) : '',
        parseMoneyNumber(r.totalDue)?.toFixed(2) ?? r.totalDue,
        baInfo.hasAnyDiff ? baInfo.difference.toFixed(2) : '',
        r.lifecycleStatus || (r.isCancelled ? 'Cancelled' : 'No RFP'),
        r.matchedRfpRef || '',
        r.matchedCvNo || '',
        r.link,
      ];
    });
    exportRowsToCsv('soa-directory.csv', headers, rows);
  };

  // Lookup helpers for edit modal
  const accountLookupByNorm = useMemo(() => {
    const map = new Map<string, { developer: string; site: string; payee: string }>();
    for (const entry of snapshot?.accountLookups || []) {
      const info = {
        developer: entry.developer,
        site: entry.site,
        payee: entry.payee,
      };
      const primaryKey = normalizeAccountKey(entry.accountNo);
      if (primaryKey) map.set(primaryKey, info);
      if (entry.accountNoAlt) {
        const altKey = normalizeAccountKey(entry.accountNoAlt);
        if (altKey && !map.has(altKey)) map.set(altKey, info);
      }
      for (const linked of entry.linkedAccountNos || []) {
        const lk = normalizeAccountKey(linked);
        if (lk && !map.has(lk)) map.set(lk, info);
      }
    }
    return map;
  }, [snapshot]);

  const payeeSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const entry of snapshot?.payMethodLookups || []) {
      if (entry.payee) set.add(entry.payee);
    }
    for (const entry of snapshot?.accountLookups || []) {
      if (entry.payee) set.add(entry.payee);
    }
    for (const r of soaAll) {
      if (r.payee) set.add(r.payee);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [snapshot, soaAll]);

  const transactionTypeOptions = useMemo(() => {
    const base = snapshot?.transactionTypes || [
      'Bills',
      'Transfer Fee',
      'Transaction Fee',
      'Recon Fee',
      'Membership Fee',
      'Surcharge',
      'Penalties',
      'SD Update',
      'LBC',
    ];
    const set = new Set<string>(base);
    if (form?.type && !set.has(form.type)) {
      set.add(form.type);
    }
    if (!Array.from(set).some((t) => isCancelledSoaType(t))) {
      set.add(SOA_CANCELLED_TYPE);
    }
    return Array.from(set);
  }, [snapshot, form?.type]);

  const liveRecommendedPayMethod = useMemo(() => {
    if (!snapshot || !form) return '';
    return lookupRecommendedPayMethod(form.payee, snapshot.recommendedPayMethodMap);
  }, [snapshot, form]);

  const liveDuplicateMatches = useMemo(() => {
    if (!selectedRecord || !form || modalMode !== 'edit') return [];
    return findDuplicatesForForm(
      snapshot,
      form.accountNo,
      form.year,
      form.month,
      form.type,
      selectedRecord.rowIndex
    );
  }, [snapshot, selectedRecord, form, modalMode]);

  const mathCheck = useMemo(() => {
    if (!form) return null;
    return computeSoaMathCheck(form.arrear, form.currentDue, form.totalDue, form.amountBeforeDue);
  }, [form]);

  const editBeforeAfterMode = useMemo(() => {
    if (!form) return { mode: 'standard' as const, diffAmount: 0, percentDiff: null, label: '' };
    return classifyBeforeAfterDueMode({
      currentDue: form.currentDue,
      arrear: form.arrear,
      amountBeforeDue: form.amountBeforeDue,
      totalDue: form.totalDue,
    });
  }, [form]);

  const liveEditTreatmentInfo = useMemo(() => {
    if (!form) return null;
    return classifySoaBillingTreatment({
      type: form.type,
      arrear: form.arrear,
      currentDue: form.currentDue,
      totalDue: form.totalDue,
      isCancelled: isCancelledSoaType(form.type),
    });
  }, [form]);

  const liveEditTreatmentSummary = useMemo(
    () => (liveEditTreatmentInfo ? formatSoaTreatmentSummary(liveEditTreatmentInfo) : ''),
    [liveEditTreatmentInfo]
  );

  const editAccountAdvanceSummary = useMemo(() => {
    if (!snapshot || !form?.accountNo.trim() || modalMode !== 'edit') return null;
    const ledger = buildAccountHistoricalLedger(form.accountNo, snapshot);
    if (ledger.length === 0) return null;
    return computeAccountAdvanceSummary(ledger);
  }, [snapshot, form?.accountNo, modalMode]);

  const selectedRecordBeforeAfterInfo = useMemo(() => {
    if (!selectedRecord) return null;
    return computeBeforeAfterDueInfo({
      amountBeforeDue: selectedRecord.amountBeforeDue,
      totalDue: selectedRecord.totalDue,
      dueDate: selectedRecord.dueDate,
    });
  }, [selectedRecord]);

  const liveEditBeforeAfterInfo = useMemo(() => {
    if (!form) return null;
    return computeBeforeAfterDueInfo({
      amountBeforeDue: form.amountBeforeDue,
      totalDue: form.totalDue,
      dueDate: form.dueDate,
    });
  }, [form]);

  const openModal = (record: SoaRecord, mode: ModalMode) => {
    setSelectedRecord(record);
    setModalMode(mode === 'edit' && canEdit ? 'edit' : 'view');
    setForm(buildFormFromSoaRecord(record));
    setFormError(null);
  };

  const closeModal = () => {
    setSelectedRecord(null);
    setForm(null);
    setFormError(null);
  };

  const updateField = <K extends keyof SoaFormValues>(key: K, value: SoaFormValues[K]) => {
    setForm((prev) => {
      if (!prev) return prev;
      const next = { ...prev, [key]: value };
      if (key === 'accountNo') {
        const match = accountLookupByNorm.get(normalizeAccountKey(String(value)));
        if (match) {
          if (!prev.developer.trim() && match.developer) next.developer = match.developer;
          if (!prev.payee.trim() && match.payee) next.payee = match.payee;
          if (!prev.site.trim() && match.site) next.site = match.site;
        }
      }
      return next;
    });
    setFormError(null);
  };

  const handleBatchAutoProcessAdvances = () => {
    if (!snapshot || !canEdit || pendingAutoAdvanceSoas.length === 0) return;
    const targets = pendingAutoAdvanceSoas;
    const samplePreview = generateNextAdvanceRfpAndCvNumbers(
      snapshot,
      targets[0].dueDate || targets[0].to
    );

    onRequestConfirm({
      title: `Auto-Process ${targets.length} Advance SOA${targets.length === 1 ? '' : 's'}`,
      description: `Automatically run ${targets.length} existing advance-settled SOA record${targets.length === 1 ? '' : 's'} through RFP_Request (-ADV RFP & CV, Pay Type = ADVANCE, Paid) and CV_OR (Receipt Type = ADVANCE) using each bill's Due Date, then sync PRF_Outbound_Feed.`,
      details: [
        'Target: Utility Bill V2027 / RFP_Request + CV_OR + PRF_Outbound_Feed',
        `Records to process: ${targets.length} (${targets
          .slice(0, 4)
          .map((t) => `${t.accountNo} · ${t.month} ${t.year}`)
          .join('; ')}${targets.length > 4 ? ` +${targets.length - 4} more` : ''})`,
        `Format: Unique RFP (${samplePreview.rfpNo}, …) · CV (${samplePreview.cvNumber}, …) · OR Type: ADVANCE · All Dates: Bill Due Date`,
      ],
      confirmLabel: `Auto-Process ${targets.length} Advance${targets.length === 1 ? '' : 's'}`,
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
          setSnapshot(next);
          void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setStatusNotice(
            `Auto-processed ${res.processedCount} advance SOA(s) into RFP_Request (-ADV) and CV_OR (ADVANCE) and queued PRF_Outbound_Feed sync.`
          );
        } else {
          setStatusNotice('No eligible un-RFP’d advance SOAs remained to process.');
        }
      },
    });
  };

  const handleSaveSoaEdit = () => {
    if (!selectedRecord || !form || !canEdit) return;
    const err = validateSoaForm(form);
    if (err) {
      setFormError(err);
      return;
    }

    const targetRow = selectedRecord.rowIndex;

    if (!canBypassApproval) {
      const beforeForm = buildFormFromSoaRecord(selectedRecord);
      const diffFields: Array<{ key: keyof SoaFormValues; label: string }> = [
        { key: 'type', label: 'Type' },
        { key: 'payee', label: 'Payee' },
        { key: 'accountNo', label: 'Account No' },
        { key: 'developer', label: 'Developer' },
        { key: 'site', label: 'Site' },
        { key: 'year', label: 'Year' },
        { key: 'month', label: 'Month' },
        { key: 'from', label: 'Period From' },
        { key: 'to', label: 'Period To' },
        { key: 'dueDate', label: 'Due Date' },
        { key: 'consumption', label: 'Consumption' },
        { key: 'arrear', label: 'Arrear' },
        { key: 'currentDue', label: 'Current Due' },
        { key: 'totalDue', label: 'Total Due' },
      ];
      const diffs: ApprovalDiffItem[] = diffFields
        .filter(({ key }) => String(beforeForm[key] ?? '').trim() !== String(form[key] ?? '').trim())
        .map(({ key, label }) => ({
          field: label,
          before: String(beforeForm[key] ?? '').trim() || '—',
          after: String(form[key] ?? '').trim() || '—',
        }));

      if (diffs.length === 0) {
        setFormError('No changes detected to submit for approval.');
        return;
      }

      onRequestConfirm({
        title: `Submit SOA Edit for Approval (${form.soaId})`,
        description: `Your account requires approval before editing SOA records. This will queue an approval request for ${form.soaId} (${diffs.length} changed field${diffs.length > 1 ? 's' : ''}) without modifying the live sheet yet.`,
        details: [
          `Target: SOA ${form.soaId} · ${form.accountNo} (${form.payee})`,
          ...diffs.slice(0, 5).map((d) => `${d.field}: ${d.before} → ${d.after}`),
          ...(diffs.length > 5 ? [`…and ${diffs.length - 5} more field(s)`] : []),
        ],
        confirmLabel: 'Submit for Approval',
        tone: 'primary',
        onConfirm: async () => {
          const created = await submitApprovalRequest(dbConfig, {
            requestType: 'SOA_EDIT',
            targetLabel: `SOA ${form.soaId} (${form.accountNo} · ${form.payee})`,
            targetKey: form.soaId || `ROW-${targetRow}`,
            summary: `Edit ${diffs.length} field(s) on SOA ${form.soaId} (${form.month} ${form.year})`,
            reason: 'SOA edit requested via SOA Directory',
            diffs,
            payload: {
              type: 'SOA_EDIT',
              rowIndex: targetRow,
              soaId: form.soaId,
              form,
              liveHeaders: snapshot?.soaHeaders,
            },
            requestedBy: currentUser.username,
            requestedByName: currentUser.fullName || currentUser.username,
          });
          setStatusNotice(
            `Submitted approval request ${created.approvalId} to edit SOA ${form.soaId}. An Approver must approve it in the Approvals tab before changes take effect.`
          );
          setForm(beforeForm);
          setModalMode('view');
        },
      });
      return;
    }

    const isCancelled = isCancelledSoaType(form.type);
    const nextTreatment = classifySoaBillingTreatment({
      type: form.type,
      arrear: form.arrear,
      currentDue: form.currentDue,
      totalDue: form.totalDue,
      isCancelled,
    });
    const willAutoAdvance =
      !isCancelled &&
      !selectedRecord.hasRfp &&
      isAutoAdvanceBillingTreatment(nextTreatment.treatment);
    const advPreview = willAutoAdvance
      ? generateNextAdvanceRfpAndCvNumbers(snapshot, form.dueDate || form.to)
      : null;

    onRequestConfirm({
      title: `Update SOA ${form.soaId}`,
      description: willAutoAdvance
        ? `Saves row #${targetRow} in SOA and automatically generates ${advPreview?.rfpNo} / ${advPreview?.cvNumber} + ADVANCE OR in CV_OR using the Due Date.`
        : `Saves your changes to row #${targetRow} of the SOA worksheet in Utility Bill V2027 (edited by ${currentUser.username}).`,
      details: [
        willAutoAdvance
          ? `Target: Utility Bill V2027 / SOA (Row #${targetRow}) + RFP_Request + CV_OR`
          : `Target: Utility Bill V2027 / SOA (Row #${targetRow})`,
        `Type: ${form.type} · Period: ${form.month} ${form.year}`,
        `Payee: ${form.payee} · Account: ${form.accountNo} (${form.developer})`,
        `Due Date: ${form.dueDate || '—'} · Total Due: ${formatPesoDisplay(form.totalDue)}`,
        ...(advPreview
          ? [
              `Auto-Advance RFP & CV: ${advPreview.rfpNo} · ${advPreview.cvNumber} (Pay Type: ADVANCE · OR Type: ADVANCE · All Dates: ${form.dueDate || form.to || 'Today'})`,
            ]
          : []),
      ],
      confirmLabel: willAutoAdvance ? 'Save & Auto-Process Advance' : 'Save SOA Changes',
      tone: 'primary',
      onConfirm: async () => {
        await updateSoaRecord(
          dbConfig,
          targetRow,
          form,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          snapshot?.soaHeaders
        );
        if (snapshot) {
          let next = patchSnapshotAfterUpdateSoa(
            dbConfig,
            snapshot,
            targetRow,
            form,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          let updatedRec = next.soaAll.find((r) => r.rowIndex === targetRow) || null;
          let advSummary = '';
          if (willAutoAdvance && updatedRec && !updatedRec.hasRfp) {
            const advRes = await autoProcessAdvanceSoas(
              dbConfig,
              [updatedRec],
              next,
              currentUser.username,
              DEFAULT_OPERATIONAL_SPREADSHEET_ID
            );
            if (advRes.items.length > 0) {
              next = patchSnapshotAfterAutoAdvance(
                dbConfig,
                next,
                advRes.items,
                DEFAULT_OPERATIONAL_SPREADSHEET_ID
              );
              updatedRec = next.soaAll.find((r) => r.rowIndex === targetRow) || null;
              const firstAdv = advRes.items[0];
              advSummary = ` and auto-generated ${firstAdv.rfpNo} / ${firstAdv.cvNumber} (OR: ADVANCE)`;
            }
          }
          setStatusNotice(`Updated SOA ${form.soaId} (row #${targetRow})${advSummary}.`);
          setSnapshot(next);
          void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setSelectedRecord(updatedRec);
          if (updatedRec) {
            setForm(buildFormFromSoaRecord(updatedRec));
            setModalMode('view');
          }
        } else {
          setStatusNotice(`Updated SOA ${form.soaId} (row #${targetRow}).`);
          await loadDirectory(true);
        }
      },
    });
  };

  const handleCancelSoa = () => {
    if (!selectedRecord || !canEdit || selectedRecord.isCancelled) return;
    const record = selectedRecord;
    onRequestConfirm({
      title: `Cancel SOA ${record.soaId}`,
      description:
        'Marks this SOA record Type as "Cancel" in Google Sheets while preserving the row for audit history. Cancelled SOAs are excluded from duplicate checks.',
      details: [
        `Target: Utility Bill V2027 / SOA (Row #${record.rowIndex})`,
        `Account: ${record.accountNo} · ${record.month} ${record.year}`,
        `Current Type: ${record.type} → New Type: ${SOA_CANCELLED_TYPE}`,
      ],
      confirmLabel: 'Mark as Cancelled',
      tone: 'danger',
      onConfirm: async () => {
        await cancelSoaRecord(
          dbConfig,
          record.rowIndex,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          snapshot?.soaHeaders
        );
        setStatusNotice(`Marked SOA ${record.soaId} as Cancelled.`);
        if (snapshot) {
          const next = patchSnapshotAfterCancelSoa(
            dbConfig,
            snapshot,
            record.rowIndex,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          setSnapshot(next);
          const updatedRec = next.soaAll.find((r) => r.rowIndex === record.rowIndex) || null;
          void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setSelectedRecord(updatedRec);
          if (updatedRec) {
            setForm(buildFormFromSoaRecord(updatedRec));
            setModalMode('view');
          }
        } else {
          await loadDirectory(true);
        }
      },
    });
  };

  const renderStatusBadge = (record: SoaRecord) => {
    const status = record.lifecycleStatus;
    if (record.isCancelled || status === 'Cancelled') {
      return (
        <span className="inline-flex items-center rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700 whitespace-nowrap">
          Cancelled
        </span>
      );
    }
    if (status === 'Paid & Liquidated') {
      return (
        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
            Paid &amp; Liquidated
          </span>
          {(record.matchedCvNo || record.matchedRfpRef) && (
            <span className="font-mono text-[10px] text-slate-500">
              {record.matchedCvNo || record.matchedRfpRef}
            </span>
          )}
        </div>
      );
    }
    if (status === 'Replenished (Awaiting CV)') {
      return (
        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-flex items-center rounded border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
            Replenished (Awaiting CV)
          </span>
          {record.matchedRfpRef && (
            <span className="font-mono text-[10px] text-slate-500">{record.matchedRfpRef}</span>
          )}
        </div>
      );
    }
    if (status === 'Paid') {
      return (
        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
            Paid
          </span>
          {(record.matchedCvNo || record.matchedRfpRef) && (
            <span className="font-mono text-[10px] text-slate-500">
              {record.matchedCvNo || record.matchedRfpRef}
            </span>
          )}
        </div>
      );
    }
    if (status === 'Cheque Released') {
      return (
        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-flex items-center rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
            Cheque Released
          </span>
          {record.matchedCvNo && (
            <span className="font-mono text-[10px] text-slate-500">{record.matchedCvNo}</span>
          )}
        </div>
      );
    }
    if (status === 'Paid Online (For Liquidation)') {
      const isConsol = isConsolidatedOnlinePaymentStatus(record.onlinePaymentStatus);
      return (
        <span
          title={isConsol ? record.onlinePaymentStatus : undefined}
          className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 whitespace-nowrap"
        >
          {isConsol ? 'Paid Online (Consolidated)' : 'Paid Online (For Liquidation)'}
        </span>
      );
    }
    if (record.hasRfp || status === 'RFP Processing') {
      return (
        <span className="inline-flex items-center rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 whitespace-nowrap">
          RFP: {record.matchedRfpRef || 'Processing'}
        </span>
      );
    }
    if (status === 'Settled via Advance') {
      return (
        <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 whitespace-nowrap">
          Settled via Advance
        </span>
      );
    }
    if (status === 'Credit Carryover') {
      return (
        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-flex items-center rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
            Credit Carryover
          </span>
          {record.creditRemaining > 0 && (
            <span className="font-mono text-[10px] text-blue-700 tabular-nums">
              Cr. {formatPesoDisplay(record.creditRemaining)}
            </span>
          )}
        </div>
      );
    }
    if (status === 'Zero Bill') {
      return (
        <span className="inline-flex items-center rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 whitespace-nowrap">
          Zero Bill
        </span>
      );
    }
    if (record.isLoss) {
      return (
        <span
          title={
            record.lossReason
              ? `Tagged as Loss (${record.lossDate || ''}): ${record.lossReason}`
              : 'Tagged as Loss (reversible in Online Pay → Losses)'
          }
          className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-100/80 px-2 py-0.5 text-[11px] font-semibold text-rose-900 whitespace-nowrap"
        >
          Loss{record.lossSourceFund ? ` · ${record.lossSourceFund}` : ''}
        </span>
      );
    }
    if (record.isContested || status === 'Contested') {
      return (
        <span
          title={record.contestReason ? `Contested: ${record.contestReason}` : 'SOA under contest'}
          className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800 whitespace-nowrap"
        >
          <ShieldAlert className="h-3 w-3" />
          Contested
        </span>
      );
    }
    if (record.isDeferredActive || status === 'Deferred (Next Cycle)') {
      return (
        <span
          title={
            record.deferReason
              ? `Deferred until ${record.deferUntilDate || 'next cycle'}: ${record.deferReason}`
              : `Deferred until ${record.deferUntilDate || 'next cycle'}`
          }
          className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap"
        >
          <CalendarClock className="h-3 w-3" />
          Deferred · Next Cycle
        </span>
      );
    }
    if (record.isDeferredMatured && !record.hasRfp) {
      return (
        <span
          title={`Matured from Deferred Hold (${record.deferUntilDate || ''}) — ready for Online Pay`}
          className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 whitespace-nowrap"
        >
          <CalendarClock className="h-3 w-3" />
          Matured from Hold
        </span>
      );
    }
    if (record.isInOnlinePayment || status === 'Queued Online') {
      if ((record.onlinePaymentStatus || '').toLowerCase().includes('partially paid')) {
        return (
          <span
            title="Partially Paid Online — remaining balance still queued in Online Desk To Pay"
            className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap"
          >
            Partially Paid Online
          </span>
        );
      }
      if (isConsolidatedOnlinePaymentStatus(record.onlinePaymentStatus)) {
        return (
          <span
            title={record.onlinePaymentStatus}
            className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 whitespace-nowrap"
          >
            Paid Online (Consolidated)
          </span>
        );
      }
      return (
        <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 whitespace-nowrap">
          Queued Online
        </span>
      );
    }
    return (
      <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 whitespace-nowrap">
        No RFP
      </span>
    );
  };

  return (
    <main className="mx-auto flex max-w-[1600px] flex-col px-4 py-4 lg:h-[calc(100vh-4rem)] lg:px-6">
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
                <FolderKanban className="h-4 w-4" />
              </div>
              <h1 className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                SOA Directory
              </h1>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="font-display text-lg font-semibold tracking-tight text-slate-900">
                SOA Directory
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                <span>{snapshot ? summaryCounts.total : '—'} Total SOAs</span>
                <span aria-hidden="true">·</span>
                <span>{snapshot ? summaryCounts.noRfp : '—'} No RFP</span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700">
                  {snapshot ? summaryCounts.inOnlinePayment : '—'} In Online Payment
                </span>
                <span aria-hidden="true">·</span>
                <span>{snapshot ? summaryCounts.withRfp : '—'} With RFP</span>
                {summaryCounts.autoClosed > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-blue-700">{summaryCounts.autoClosed} Adv./Zero Closed</span>
                  </>
                )}
                {summaryCounts.cancelled > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-red-700">{summaryCounts.cancelled} Cancelled</span>
                  </>
                )}
                {snapshot && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-semibold text-slate-900">
                      Active Sum {formatPesoDisplay(filteredTotalAmount.toFixed(2))}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canEdit && pendingAutoAdvanceSoas.length > 0 && (
            <button
              type="button"
              onClick={handleBatchAutoProcessAdvances}
              disabled={isLoading}
              title="Automatically generate unique -ADV RFP, -ADV CV, and ADVANCE OR (CV_OR) records using each bill's Due Date"
              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 transition-colors hover:bg-indigo-100 disabled:opacity-50 whitespace-nowrap"
            >
              <Zap className="h-3.5 w-3.5" />
              Auto-Process Advances ({pendingAutoAdvanceSoas.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowDataIntegrity(true)}
            disabled={!snapshot}
            title="Check RFP batch disparities, SOA mismatches, orphans, duplicates & one-off accounts"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              integrityIssueCount > 0
                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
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
            className={`inline-flex items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              onlineBackfillCount > 0
                ? 'border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5" />
            Backfill Online RFPs
            {onlineBackfillCount > 0 && (
              <span className="rounded-full bg-amber-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white tabular-nums">
                {onlineBackfillCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredRecords.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void loadDirectory(true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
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
            onClick={() => void loadDirectory(true)}
            className="font-medium underline underline-offset-2 whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* Search & Filters Container */}
      <section
        aria-label="Search and filter SOA records"
        className="mt-3.5 rounded-lg border border-slate-200 bg-white px-4 py-3 shrink-0"
      >
        <div className={experimentalMode ? 'flex flex-col gap-2.5' : 'flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between'}>
          {/* Search Input */}
          <div className={experimentalMode ? 'relative w-full' : 'relative flex-1 lg:max-w-md'}>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onPaste={(e) => {
                const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                if (normalized) {
                  e.preventDefault();
                  setSearchQuery(normalized);
                }
              }}
              title={SMART_SEARCH_TOOLTIP}
              placeholder="Search SOA ID, account, payee, or smart query (e.g. HAS rfp NO cv, <100, overdue)..."
              aria-label="Search SOA records"
              className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Dropdown Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by year"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="">All Years</option>
              {filterOptions.years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="">All Months</option>
              {filterOptions.months.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by transaction type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="">All Types</option>
              {filterOptions.types.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by pay method"
              value={payMethodFilter}
              onChange={(e) => setPayMethodFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="">All Pay Methods</option>
              {filterOptions.payMethods.map((pm) => (
                <option key={pm} value={pm}>
                  {pm}
                </option>
              ))}
              <option value="__UNASSIGNED__">Unassigned</option>
            </select>

            <select
              aria-label="Filter by developer"
              value={developerFilter}
              onChange={(e) => setDeveloperFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="">All Developers</option>
              {filterOptions.developers.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <div
              className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-slate-300 bg-slate-50/70 px-2 py-1 text-xs text-slate-700"
              title="Filter SOAs by Date Created / Submitted"
            >
              <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="text-[11px] font-medium text-slate-600 whitespace-nowrap">
                Date Created
              </span>
              <NumericDateInput
                aria-label="Date Created from"
                value={dateCreatedFrom}
                onChange={setDateCreatedFrom}
                className="w-[138px] rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 focus:border-blue-700 focus:outline-none"
              />
              <span className="text-slate-400 text-[11px]">–</span>
              <NumericDateInput
                aria-label="Date Created to"
                value={dateCreatedTo}
                onChange={setDateCreatedTo}
                className="w-[138px] rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 focus:border-blue-700 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  const today = getTodayIsoDate();
                  if (dateCreatedFrom === today && dateCreatedTo === today) {
                    setDateCreatedFrom('');
                    setDateCreatedTo('');
                  } else {
                    setDateCreatedFrom(today);
                    setDateCreatedTo(today);
                  }
                }}
                className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors whitespace-nowrap ${
                  dateCreatedFrom === getTodayIsoDate() && dateCreatedTo === getTodayIsoDate()
                    ? 'bg-blue-700 text-white'
                    : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Today
              </button>
              {(dateCreatedFrom || dateCreatedTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setDateCreatedFrom('');
                    setDateCreatedTo('');
                  }}
                  aria-label="Clear Date Created filter"
                  title="Clear Date Created filter"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Status Filter Pills */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_PILLS.map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() => setStatusFilter(pill.key)}
                className={`rounded border px-2.5 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  statusFilter === pill.key
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {pill.label}
              </button>
            ))}

            <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />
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
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  originFilter === k
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
            <span>Sorted by Due Date → Payee → Developer → Pay Method</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Showing {filteredRecords.length} of {soaAll.length} SOA record
              {soaAll.length === 1 ? '' : 's'}
            </span>
          </div>
        </div>
      </section>

      {/* Main SOA Table */}
      <section
        aria-label="SOA worksheet records"
        className="mt-3.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
      >
        <div className="min-h-0 flex-1 overflow-auto">
          {isLoading && !snapshot ? (
            <div className="space-y-2.5 p-5">
              <div className="h-9 animate-pulse rounded bg-slate-100" />
              <div className="h-9 animate-pulse rounded bg-slate-100" />
              <div className="h-9 animate-pulse rounded bg-slate-100" />
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="flex h-full min-h-[280px] flex-col items-center justify-center p-8 text-center">
              <p className="font-display text-sm font-semibold text-slate-900">
                {hasActiveFilters ? 'No SOA records match your filters' : 'No SOA records found'}
              </p>
              <p className="mt-1 max-w-sm text-xs text-slate-500">
                {hasActiveFilters
                  ? 'Try clearing your search query or resetting the filter dropdowns.'
                  : 'Transfer requests from SOA Processing to populate the SOA worksheet.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-20 border-b border-slate-200 bg-slate-50">
                <tr>
                  <th className="sticky left-0 z-20 bg-slate-50 px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 shadow-[1px_0_0_0_rgba(226,232,240,1)] whitespace-nowrap">
                    Account No
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Period
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Type
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Payee
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Site
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Developer
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Date Submitted
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Due Date
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Pay Method
                  </th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Total Due
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Status
                  </th>
                  <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    Scan
                  </th>
                  <th className="sticky right-0 z-20 bg-slate-50 px-3.5 py-2.5 text-right text-[11px] font-semibold text-slate-600 shadow-[-1px_0_0_0_rgba(226,232,240,1)] whitespace-nowrap">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(experimentalMode
                  ? filteredRecords.slice(
                      (Math.min(expPage, Math.max(1, Math.ceil(filteredRecords.length / expPageSize))) - 1) *
                        expPageSize,
                      Math.min(expPage, Math.max(1, Math.ceil(filteredRecords.length / expPageSize))) *
                        expPageSize
                    )
                  : filteredRecords
                ).map((record) => {
                  const urgency =
                    record.isCancelled || isAutoClosedSoaStatus(record.lifecycleStatus)
                      ? null
                      : getDueDateUrgency(record.dueDate);
                  return (
                  <tr
                    key={`soa-dir-${record.rowIndex}-${record.soaId}`}
                    onClick={() => openModal(record, 'view')}
                    className={`group cursor-pointer transition-colors hover:bg-slate-50 ${
                      record.isCancelled ? 'bg-slate-50/50 text-slate-400' : ''
                    }`}
                  >
                    <td className="sticky left-0 z-10 bg-white px-3.5 py-2.5 font-mono font-semibold text-slate-900 shadow-[1px_0_0_0_rgba(241,245,249,1)] group-hover:bg-slate-50 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span>{record.accountNo || '—'}</span>
                        {isMigratedSoaId(record.soaId) && (
                          <span
                            title="Promoted from Migrated_Bills_2026 (rollback available in 2026 Cutover)"
                            className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-indigo-700"
                          >
                            Migrated
                          </span>
                        )}
                        {record.isOneOff && (
                          <span
                            title="One-Off / Unregistered Account (no LUT_Accnts master row required)"
                            className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-800"
                          >
                            One-Off
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-700 tabular-nums whitespace-nowrap">
                      {[record.month, record.year].filter(Boolean).join(' ') || '—'}
                    </td>
                    <td
                      className={`px-3.5 py-2.5 whitespace-nowrap ${
                        record.isCancelled ? 'font-semibold text-red-700' : 'text-slate-700'
                      }`}
                    >
                      {record.type || '—'}
                    </td>
                    <td className="max-w-[200px] truncate px-3.5 py-2.5 text-slate-800">
                      {record.payee || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                      {record.site || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                      {record.developer || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                      {formatDisplayDate(record.dateSubmitted) || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span>{formatDisplayDate(record.dueDate) || '—'}</span>
                        {urgency && (
                          <span
                            className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-medium ${
                              urgency.kind === 'overdue'
                                ? 'border border-red-200 bg-red-50 text-red-700'
                                : 'border border-amber-300 bg-amber-50 text-amber-800'
                            }`}
                          >
                            {urgency.label}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <span
                        className={
                          isOnlinePayMethod(record.recommendedPayType)
                            ? 'font-medium text-emerald-700'
                            : record.recommendedPayType
                            ? 'text-slate-700'
                            : 'text-slate-400'
                        }
                      >
                        {record.recommendedPayType || 'Unassigned'}
                      </span>
                    </td>
                    <td
                      className={`px-3.5 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                        record.isCancelled
                          ? 'text-slate-400 line-through'
                          : record.billingTreatment === 'overpayment_credit'
                          ? 'text-blue-700'
                          : 'text-slate-900'
                      }`}
                    >
                      <div>{formatPesoDisplay(record.totalDue)}</div>
                      {!record.isCancelled && (() => {
                        const ba = computeBeforeAfterDueInfo({
                          amountBeforeDue: record.amountBeforeDue,
                          totalDue: record.totalDue,
                          dueDate: record.dueDate,
                        });
                        if (!ba.hasPositiveDiff) return null;
                        return (
                          <div
                            title={`Before Due: ${formatPesoDisplay(ba.amountBeforeDue ?? 0)} · After Due: ${formatPesoDisplay(ba.amountAfterDue ?? 0)} · Diff: +${formatPesoDisplay(ba.difference)}`}
                            className={`font-sans text-[10px] font-medium ${
                              ba.isPastDue ? 'text-amber-700' : 'text-emerald-700'
                            }`}
                          >
                            Before: {formatPesoDisplay(ba.amountBeforeDue ?? 0)} (+{formatPesoDisplay(ba.difference)})
                          </div>
                        );
                      })()}
                      {!record.isCancelled && record.billingTreatment === 'partial_advance' && (
                        <div className="font-sans text-[10px] font-medium text-blue-700">
                          Adv. -{formatPesoDisplay(record.advanceApplied)}
                        </div>
                      )}
                      {!record.isCancelled && record.billingTreatment === 'advance_deposit' && (
                        <div className="font-sans text-[10px] font-medium text-emerald-700">
                          Advance Deposit
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      {renderStatusBadge(record)}
                    </td>
                    <td
                      className="px-3.5 py-2.5 whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/^https?:\/\//i.test(record.link) ? (
                        <a
                          href={record.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                        >
                          View
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td
                      className="sticky right-0 z-10 bg-white px-3.5 py-2.5 text-right shadow-[-1px_0_0_0_rgba(241,245,249,1)] group-hover:bg-slate-50 whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openModal(record, 'view')}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-slate-500 hover:text-slate-900"
                        >
                          <Eye className="h-3 w-3" />
                          View
                        </button>
                        <button
                          type="button"
                          onClick={() => setLifecycleTargetSoa(record)}
                          title="View SOA Lifecycle & Audit Trail (current stage, linked Online/RFP/CV/OR & recent history)"
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-600 hover:text-blue-700"
                        >
                          <History className="h-3 w-3" />
                          Timeline
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setLedgerTarget({
                              accountNo: record.accountNo,
                              developer: record.developer,
                              biller: record.payee,
                              year: record.year || undefined,
                              highlightMonth: record.month || undefined,
                              highlightRfpNo: record.matchedRfpRef || undefined,
                            })
                          }
                          title="Open Account Ledger (Printable View)"
                          className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                        >
                          <BookOpen className="h-3 w-3" />
                          Ledger
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openModal(record, 'edit')}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-800 hover:border-blue-700 hover:text-blue-700"
                          >
                            <Pencil className="h-3 w-3" />
                            Edit
                          </button>
                        )}
                        {(canDefer || canDeferOverride) &&
                          !record.isCancelled &&
                          !record.hasRfp &&
                          !record.isContested &&
                          (record.isDeferred ||
                            isOnlinePayMethod(record.recommendedPayType) ||
                            record.isInOnlinePayment) && (
                            record.isDeferred ? (
                              (record.isDeferredMatured ? canDefer || canDeferOverride : canDeferOverride) ? (
                                <button
                                  type="button"
                                  onClick={() => handleReleaseDeferSoa(record)}
                                  disabled={deferBusyKey === (record.soaId || String(record.rowIndex))}
                                  title={
                                    record.isDeferredMatured
                                      ? 'Clear matured Deferred hold flag'
                                      : 'Admin Override: release Deferred SOA early'
                                  }
                                  className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                                >
                                  <CalendarClock className="h-3 w-3" />
                                  Release
                                </button>
                              ) : null
                            ) : canDefer ? (
                              <button
                                type="button"
                                onClick={() => setDeferTargetSoa(record)}
                                title="Defer Online SOA to Next Cycle (hold for consolidation)"
                                className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-50"
                              >
                                <CalendarClock className="h-3 w-3" />
                                Defer
                              </button>
                            ) : null
                          )}
                        {canContest && !record.isCancelled && !record.hasRfp && (
                          record.isContested ? (
                            <button
                              type="button"
                              onClick={() => void handleResolveContestSoa(record)}
                              disabled={contestBusyKey === (record.soaId || String(record.rowIndex))}
                              title={record.contestReason ? `Resolve contest: ${record.contestReason}` : 'Resolve Contested SOA'}
                              className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              Resolve
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setContestTargetSoa(record)}
                              title="Mark SOA as Contested (temporarily hold from payment)"
                              className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              Contest
                            </button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        {experimentalMode && filteredRecords.length > 0 && (() => {
          const totalPages = Math.max(1, Math.ceil(filteredRecords.length / expPageSize));
          const safePage = Math.min(expPage, totalPages);
          const startIdx = (safePage - 1) * expPageSize + 1;
          const endIdx = Math.min(filteredRecords.length, safePage * expPageSize);
          return (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600 shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              <div className="tabular-nums">
                Showing <span className="font-semibold text-slate-900 dark:text-slate-100">{startIdx}–{endIdx}</span> of{' '}
                <span className="font-semibold text-slate-900 dark:text-slate-100">{filteredRecords.length}</span> records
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

      {/* VIEW / EDIT SOA MODAL (z-40 so ConfirmModal z-50 stacks cleanly above) */}
      {selectedRecord && form && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="soa-directory-modal-title"
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-3 sm:p-5"
          onClick={closeModal}
        >
          <div
            className="flex h-[90vh] max-h-[860px] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3.5 shrink-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="soa-directory-modal-title"
                    className="font-display text-base font-semibold tracking-tight text-slate-900"
                  >
                    {modalMode === 'edit' ? 'Edit SOA Record' : 'SOA Record Details'}
                  </h2>
                  <span className="font-mono text-xs font-medium text-slate-500">
                    {selectedRecord.soaId}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    SOA Row #{selectedRecord.rowIndex}
                  </span>
                  {renderStatusBadge(selectedRecord)}
                </div>
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  {selectedRecord.payee || 'Unassigned Payee'} ·{' '}
                  <span className="font-mono text-slate-700">{selectedRecord.accountNo}</span> ·{' '}
                  {selectedRecord.month} {selectedRecord.year}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {selectedRecordIndex !== -1 && filteredRecords.length > 1 && (
                  <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs">
                    <button
                      type="button"
                      disabled={selectedRecordIndex <= 0}
                      onClick={() => openModal(filteredRecords[selectedRecordIndex - 1], modalMode)}
                      aria-label="Previous SOA record"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </button>
                    <span className="px-1 font-mono text-[11px] text-slate-500 tabular-nums">
                      {selectedRecordIndex + 1}/{filteredRecords.length}
                    </span>
                    <button
                      type="button"
                      disabled={selectedRecordIndex >= filteredRecords.length - 1}
                      onClick={() => openModal(filteredRecords[selectedRecordIndex + 1], modalMode)}
                      aria-label="Next SOA record"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {canEdit && (
                  <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setForm(buildFormFromSoaRecord(selectedRecord));
                        setFormError(null);
                        setModalMode('view');
                      }}
                      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        modalMode === 'view'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalMode('edit')}
                      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        modalMode === 'edit'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Edit
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={closeModal}
                  aria-label="Close SOA modal"
                  className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Modal Split Body */}
            <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
              {/* Left Column: Read-Only Details OR Edit Form */}
              <div className="overflow-y-auto border-b border-slate-200 bg-white p-5 lg:border-r lg:border-b-0">
                {modalMode === 'view' ? (
                  <div className="space-y-5">
                    {selectedRecord.isDeferred && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950">
                        <div className="space-y-0.5">
                          <div className="inline-flex items-center gap-1.5 font-semibold">
                            <CalendarClock className="h-3.5 w-3.5 text-amber-700" />
                            {selectedRecord.isDeferredMatured
                              ? 'Deferred Hold Matured — Ready for Online Pay'
                              : 'Deferred (Next Cycle) — Held for Online Consolidation'}
                          </div>
                          <div className="text-[11px] text-amber-900">
                            Maturity:{' '}
                            <strong className="font-mono">
                              {selectedRecord.deferUntilDate
                                ? formatDisplayDate(selectedRecord.deferUntilDate)
                                : 'Next Bill'}
                            </strong>
                            {selectedRecord.deferredBy ? ` · Held by ${selectedRecord.deferredBy}` : ''}
                            {selectedRecord.deferReason ? ` · ${selectedRecord.deferReason}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {canDefer && (
                            <button
                              type="button"
                              onClick={() => setDeferTargetSoa(selectedRecord)}
                              className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                            >
                              Edit Hold
                            </button>
                          )}
                          {(selectedRecord.isDeferredMatured
                            ? canDefer || canDeferOverride
                            : canDeferOverride) && (
                            <button
                              type="button"
                              onClick={() => handleReleaseDeferSoa(selectedRecord)}
                              className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-800"
                            >
                              {selectedRecord.isDeferredMatured ? 'Clear Hold' : 'Release (Override)'}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    {/* Financial Summary Strip */}
                    <div className="grid grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">Total Due</p>
                        <p className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                          {formatPesoDisplay(selectedRecord.totalDue)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">Pay Method</p>
                        <p
                          className={`mt-1 text-sm font-semibold ${
                            isOnlinePayMethod(selectedRecord.recommendedPayType)
                              ? 'text-emerald-700'
                              : selectedRecord.recommendedPayType
                              ? 'text-slate-800'
                              : 'text-slate-400'
                          }`}
                        >
                          {selectedRecord.recommendedPayType || 'Unassigned'}
                        </p>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100">
                      <div className="pb-3.5">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Account &amp; Statement Info
                        </h3>
                        <dl className="mt-2.5 grid grid-cols-1 gap-y-2 text-xs sm:grid-cols-2 sm:gap-x-6">
                          <div>
                            <dt className="text-slate-500">SOA ID</dt>
                            <dd className="font-mono font-medium text-slate-900">
                              {selectedRecord.soaId || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Transaction Type</dt>
                            <dd className="font-medium text-slate-900">
                              {selectedRecord.type || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Account No</dt>
                            <dd className="font-mono font-semibold text-slate-900">
                              {selectedRecord.accountNo || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Billing Period</dt>
                            <dd className="font-medium text-slate-900 tabular-nums">
                              {[selectedRecord.month, selectedRecord.year].filter(Boolean).join(' ') || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Payee / Biller</dt>
                            <dd className="font-medium text-slate-900">
                              {selectedRecord.payee || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Site</dt>
                            <dd className="font-medium text-slate-900">
                              {selectedRecord.site || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Developer</dt>
                            <dd className="font-medium text-slate-900">
                              {selectedRecord.developer || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Date Submitted</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {formatDisplayDate(selectedRecord.dateSubmitted) || '—'}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="py-3.5">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Billing Dates &amp; Usage
                        </h3>
                        <dl className="mt-2.5 grid grid-cols-1 gap-y-2 text-xs sm:grid-cols-2 sm:gap-x-6">
                          <div>
                            <dt className="text-slate-500">Cycle From</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {selectedRecord.from || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Cycle To</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {selectedRecord.to || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Due Date</dt>
                            <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatDisplayDate(selectedRecord.dueDate) || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Grace Period</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {formatDisplayDate(selectedRecord.gracePeriod) || '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Consumption</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {selectedRecord.consumption || '—'}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="pt-3.5">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Amount Breakdown
                        </h3>
                        <dl className="mt-2.5 grid grid-cols-2 gap-4 text-xs">
                          <div>
                            <dt className="text-slate-500">Arrear</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {formatPesoDisplay(selectedRecord.arrear)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Current Due</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {formatPesoDisplay(selectedRecord.currentDue)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Amount Before Due</dt>
                            <dd className="font-mono text-slate-800 tabular-nums">
                              {formatPesoDisplay(selectedRecord.amountBeforeDue)}
                            </dd>
                          </div>
                          <div>
                            <dt className="font-semibold text-slate-900">Total Due (After Due)</dt>
                            <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatPesoDisplay(selectedRecord.totalDue)}
                            </dd>
                          </div>
                        </dl>
                        {selectedRecordBeforeAfterInfo?.hasAnyDiff && (
                          <div
                            className={`mt-3 rounded-md border px-3 py-2 text-[11px] ${
                              selectedRecordBeforeAfterInfo.isPastDue
                                ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                                : 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold">
                                After-Due Difference:{' '}
                                <span className="font-mono tabular-nums">
                                  {selectedRecordBeforeAfterInfo.difference >= 0 ? '+' : ''}
                                  {formatPesoDisplay(selectedRecordBeforeAfterInfo.difference)}
                                </span>
                                {selectedRecordBeforeAfterInfo.percentDiff !== null && (
                                  <span className="ml-1 font-mono text-[10px] opacity-80">
                                    ({selectedRecordBeforeAfterInfo.percentDiff >= 0 ? '+' : ''}
                                    {selectedRecordBeforeAfterInfo.percentDiff.toFixed(1)}%)
                                  </span>
                                )}
                              </span>
                              <span className="font-mono text-[10.5px] font-semibold">
                                Auto-Payable Today:{' '}
                                {formatPesoDisplay(selectedRecordBeforeAfterInfo.recommendedAmount ?? '')} (
                                {selectedRecordBeforeAfterInfo.recommendedBasis === 'before_due'
                                  ? 'Before Due'
                                  : 'After Due'}
                                )
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div>
                    {(selectedRecord.hasRfp || selectedRecord.isInOnlinePayment) && (
                      <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-950">
                        This SOA is already linked ({selectedRecord.hasRfp ? `RFP ${selectedRecord.matchedRfpRef}` : 'Online_Payment'}). Saving edits updates only the{' '}
                        <span className="font-mono font-semibold">SOA</span> sheet row.
                      </div>
                    )}

                    {liveDuplicateMatches.length > 0 && (
                      <div
                        role="alert"
                        className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                          <div>
                            <p className="font-semibold">
                              Duplicate Key Detected ({form.accountNo} · {form.year} · {form.month} ·{' '}
                              {form.type})
                            </p>
                            <ul className="mt-1 space-y-0.5 text-amber-900">
                              {liveDuplicateMatches.map((m, idx) => (
                                <li key={`${m.source}-${m.rowIndex}-${idx}`}>
                                  Found in <span className="font-mono">{m.source}</span> —{' '}
                                  <span className="font-mono">{m.referenceId}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      </div>
                    )}

                    {mathCheck && (
                      <div
                        role="status"
                        className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-900"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Calculator className="h-3.5 w-3.5 text-red-700 shrink-0" />
                          <span>
                            {mathCheck.positiveArrearExcluded
                              ? 'Current Due (excluding positive arrears) = '
                              : 'Arrear + Current Due = '}
                            <strong className="font-mono tabular-nums">
                              {formatPesoDisplay(String(mathCheck.expected))}
                            </strong>
                            {mathCheck.positiveArrearExcluded &&
                              ' · Positive arrears belong to a separate prior-month SOA.'}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => updateField('totalDue', mathCheck.expected.toFixed(2))}
                          className="rounded border border-red-300 bg-white px-2 py-0.5 text-[11px] font-medium text-red-800 hover:bg-red-100 whitespace-nowrap"
                        >
                          Set Total to {formatPesoDisplay(String(mathCheck.expected))}
                        </button>
                      </div>
                    )}

                    {formError && (
                      <div
                        role="alert"
                        className="mb-4 rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800"
                      >
                        {formError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="dir-soa-id" className="block text-xs font-medium text-slate-700">
                          SOA ID <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="dir-soa-id"
                          type="text"
                          value={form.soaId}
                          onChange={(e) => updateField('soaId', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-type" className="block text-xs font-medium text-slate-700">
                          Transaction Type <span className="text-red-600">*</span>
                        </label>
                        <select
                          id="dir-soa-type"
                          value={form.type}
                          onChange={(e) => updateField('type', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        >
                          {transactionTypeOptions.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="dir-soa-year" className="block text-xs font-medium text-slate-700">
                          Year <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="dir-soa-year"
                          type="number"
                          min={2020}
                          max={2099}
                          value={form.year}
                          onChange={(e) => updateField('year', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-month" className="block text-xs font-medium text-slate-700">
                          Month <span className="text-red-600">*</span>
                        </label>
                        <select
                          id="dir-soa-month"
                          value={form.month}
                          onChange={(e) => updateField('month', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        >
                          {!form.month && <option value="">Select month...</option>}
                          {SOA_MONTH_OPTIONS.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="dir-soa-account" className="block text-xs font-medium text-slate-700">
                          Account No <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="dir-soa-account"
                          type="text"
                          list="ubpp-dir-account-list"
                          value={form.accountNo}
                          onChange={(e) => updateField('accountNo', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <datalist id="ubpp-dir-account-list">
                          {(snapshot?.accountLookups || []).map((acc, idx) => (
                            <option
                              key={`${acc.accntId || idx}-${acc.accountNo}`}
                              value={acc.accountNo}
                            >
                              {acc.developer ? `${acc.developer} · ` : ''}
                              {acc.payee || acc.site}
                            </option>
                          ))}
                        </datalist>
                        <label
                          htmlFor="dir-soa-is-one-off"
                          className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer select-none"
                          title="Flag this bill as a one-off or unregistered utility account (no LUT_Accnts master row required)"
                        >
                          <input
                            id="dir-soa-is-one-off"
                            type="checkbox"
                            checked={Boolean(form.isOneOff)}
                            onChange={(e) => updateField('isOneOff', e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600 focus:ring-amber-600"
                          />
                          <span>One-Off / Unregistered Account</span>
                        </label>
                      </div>

                      <div>
                        <label htmlFor="dir-soa-developer" className="block text-xs font-medium text-slate-700">
                          Developer <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="dir-soa-developer"
                          type="text"
                          value={form.developer}
                          onChange={(e) => updateField('developer', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="dir-soa-payee" className="block text-xs font-medium text-slate-700">
                            Payee <span className="text-red-600">*</span>
                          </label>
                          {liveRecommendedPayMethod && (
                            <span
                              className={`text-[11px] font-medium ${
                                isOnlinePayMethod(liveRecommendedPayMethod)
                                  ? 'text-emerald-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              Recommended Pay Method: {liveRecommendedPayMethod}
                            </span>
                          )}
                        </div>
                        <input
                          id="dir-soa-payee"
                          type="text"
                          list="ubpp-dir-payee-list"
                          value={form.payee}
                          onChange={(e) => updateField('payee', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <datalist id="ubpp-dir-payee-list">
                          {payeeSuggestions.map((p) => (
                            <option key={p} value={p} />
                          ))}
                        </datalist>
                      </div>

                      <div>
                        <label htmlFor="dir-soa-site" className="block text-xs font-medium text-slate-700">
                          Site
                        </label>
                        <input
                          id="dir-soa-site"
                          type="text"
                          value={form.site}
                          onChange={(e) => updateField('site', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-date-submitted" className="block text-xs font-medium text-slate-700">
                          Date Submitted
                        </label>
                        <NumericDateInput
                          id="dir-soa-date-submitted"
                          value={form.dateSubmitted}
                          onChange={(val) => updateField('dateSubmitted', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor="dir-soa-link" className="block text-xs font-medium text-slate-700">
                          Scanned Bill / Drive Link
                        </label>
                        <input
                          id="dir-soa-link"
                          type="url"
                          value={form.link}
                          onChange={(e) => updateField('link', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-from" className="block text-xs font-medium text-slate-700">
                          From <span className="text-red-600">*</span>
                        </label>
                        <NumericDateInput
                          id="dir-soa-from"
                          value={form.from}
                          onChange={(val) => updateField('from', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-to" className="block text-xs font-medium text-slate-700">
                          To <span className="text-red-600">*</span>
                        </label>
                        <NumericDateInput
                          id="dir-soa-to"
                          value={form.to}
                          onChange={(val) => updateField('to', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-due" className="block text-xs font-medium text-slate-700">
                          Due Date <span className="text-red-600">*</span>
                        </label>
                        <NumericDateInput
                          id="dir-soa-due"
                          value={form.dueDate}
                          onChange={(val) => updateField('dueDate', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-grace" className="block text-xs font-medium text-slate-700">
                          Grace Period
                        </label>
                        <NumericDateInput
                          id="dir-soa-grace"
                          value={form.gracePeriod}
                          onChange={(val) => updateField('gracePeriod', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-consumption" className="block text-xs font-medium text-slate-700">
                          Consumption
                        </label>
                        <input
                          id="dir-soa-consumption"
                          type="text"
                          value={form.consumption}
                          onChange={(e) => updateField('consumption', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {editAccountAdvanceSummary &&
                        editAccountAdvanceSummary.currentAdvanceBalance > 0 &&
                        !isCancelledSoaType(form.type) &&
                        liveEditTreatmentInfo?.treatment !== 'advance_deposit' && (
                          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-900">
                            <div className="min-w-0">
                              <span className="font-semibold">
                                Available Advance / Credit Balance:{' '}
                              </span>
                              <span className="font-mono font-semibold tabular-nums">
                                {formatPesoDisplay(
                                  editAccountAdvanceSummary.currentAdvanceBalance
                                )}
                              </span>
                              <span className="ml-1.5 text-[11px] text-blue-700">
                                (Deposits {formatPesoDisplay(editAccountAdvanceSummary.totalAdvanceDeposited)} · Applied {formatPesoDisplay(editAccountAdvanceSummary.totalAdvanceApplied)})
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const credit = editAccountAdvanceSummary.currentAdvanceBalance;
                                const current = parseMoneyNumber(form.currentDue) ?? 0;
                                const netTotal = Number((current - credit).toFixed(2));
                                setForm((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        arrear: (-credit).toFixed(2),
                                        totalDue: netTotal.toFixed(2),
                                      }
                                    : prev
                                );
                                setFormError(null);
                              }}
                              className="rounded border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                            >
                              Apply -{formatPesoDisplay(editAccountAdvanceSummary.currentAdvanceBalance)} as Arrear
                            </button>
                          </div>
                        )}

                      <div>
                        <label htmlFor="dir-soa-current" className="block text-xs font-medium text-slate-700">
                          Current Month Charges (₱) <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="dir-soa-current"
                          type="text"
                          inputMode="decimal"
                          value={form.currentDue}
                          onChange={(e) => updateField('currentDue', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label htmlFor="dir-soa-arrear" className="block text-xs font-medium text-slate-700">
                          Less: Advance / Credit (₱){' '}
                          <span className="font-normal text-slate-400">(Positive amt)</span>
                        </label>
                        <input
                          id="dir-soa-arrear"
                          type="text"
                          inputMode="decimal"
                          value={(() => {
                            const n = parseMoneyNumber(form.arrear);
                            if (n !== null && n < -0.005) return Math.abs(n).toFixed(2);
                            return '';
                          })()}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            if (!raw) {
                              updateField('arrear', '');
                              return;
                            }
                            const cleaned = raw.replace(/^-+/, '');
                            const n = parseMoneyNumber(cleaned);
                            updateField('arrear', n !== null && n > 0 ? `-${cleaned}` : '');
                          }}
                          placeholder="0.00 (no minus sign needed)"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        {(parseMoneyNumber(form.arrear) ?? 0) > 0.005 && (
                          <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-amber-700">
                            <span>Legacy +arrear ({formatPesoDisplay(form.arrear)}) excluded from Total.</span>
                            <button
                              type="button"
                              onClick={() => updateField('arrear', '')}
                              className="font-semibold underline hover:text-amber-900"
                            >
                              Clear
                            </button>
                          </div>
                        )}
                      </div>

                      <div>
                        <label htmlFor="dir-soa-before-due" className="block text-xs font-medium text-slate-700">
                          Amount On/Before Due (₱)
                        </label>
                        <input
                          id="dir-soa-before-due"
                          type="text"
                          inputMode="decimal"
                          value={form.amountBeforeDue}
                          onChange={(e) => updateField('amountBeforeDue', e.target.value)}
                          placeholder="Early discount / pre-penalty"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        {editBeforeAfterMode.mode !== 'standard' && (
                          <div
                            className={`mt-1 inline-flex rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${
                              editBeforeAfterMode.mode === 'early_discount'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-amber-200 bg-amber-50 text-amber-900'
                            }`}
                          >
                            {editBeforeAfterMode.label}
                          </div>
                        )}
                      </div>

                      <div className="sm:col-span-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label htmlFor="dir-soa-total" className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                            <span>
                              Total Due (₱) <span className="text-red-600">*</span>
                            </span>
                            {!adminOverrideUnlocked && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                                Auto-calculated
                              </span>
                            )}
                          </label>
                          <div className="flex items-center gap-2.5">
                            {canOverrideTotal && (
                              <button
                                type="button"
                                onClick={() => setAdminOverrideUnlocked((v) => !v)}
                                className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                  adminOverrideUnlocked
                                    ? 'border-amber-400 bg-amber-100 text-amber-900'
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                {adminOverrideUnlocked ? 'Admin Override: ON' : 'Admin Override'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setForm((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        arrear: '0.00',
                                        currentDue: '0.00',
                                        totalDue: '0.00',
                                      }
                                    : prev
                                );
                                setFormError(null);
                              }}
                              className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:underline"
                            >
                              Set as ₱0 Bill
                            </button>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => {
                                const calc = computeEffectiveSoaTotal(form.arrear, form.currentDue);
                                if (calc.expectedTotal !== null) {
                                  updateField('totalDue', calc.expectedTotal.toFixed(2));
                                } else {
                                  updateField('totalDue', calc.effectiveArrear.toFixed(2));
                                }
                              }}
                              className="text-[11px] font-medium text-blue-700 hover:underline"
                            >
                              {(parseMoneyNumber(form.arrear) ?? 0) > 0.005
                                ? 'Auto-calc (Excl. +Arrear)'
                                : (parseMoneyNumber(form.arrear) ?? 0) < -0.005
                                ? 'Auto-calc (Current − Credit)'
                                : 'Match Current Due'}
                            </button>
                          </div>
                        </div>
                        <input
                          id="dir-soa-total"
                          type="text"
                          inputMode="decimal"
                          readOnly={!adminOverrideUnlocked}
                          value={form.totalDue}
                          onChange={(e) => {
                            if (!adminOverrideUnlocked) return;
                            updateField('totalDue', e.target.value);
                          }}
                          className={`mt-1 w-full rounded-md border px-3 py-2 text-right font-mono text-sm font-semibold tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            !adminOverrideUnlocked
                              ? 'border-slate-200 bg-slate-50 text-slate-800 cursor-default'
                              : 'border-amber-400 bg-white text-slate-900'
                          }`}
                        />
                        {liveEditBeforeAfterInfo && liveEditBeforeAfterInfo.amountBeforeDue !== null && (
                          <div
                            className={`mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                              liveEditBeforeAfterInfo.hasPositiveDiff
                                ? liveEditBeforeAfterInfo.isPastDue
                                  ? 'border-amber-200 bg-amber-50/70 text-amber-900'
                                  : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                                : 'border-slate-200 bg-slate-50 text-slate-700'
                            }`}
                          >
                            <span>
                              {liveEditBeforeAfterInfo.hasAnyDiff ? (
                                <>
                                  After-Due Diff:{' '}
                                  <strong className="font-mono tabular-nums">
                                    {liveEditBeforeAfterInfo.difference >= 0 ? '+' : ''}
                                    {formatPesoDisplay(liveEditBeforeAfterInfo.difference)}
                                  </strong>
                                  {liveEditBeforeAfterInfo.percentDiff !== null && (
                                    <span className="ml-1 font-mono text-[10px]">
                                      ({liveEditBeforeAfterInfo.percentDiff >= 0 ? '+' : ''}
                                      {liveEditBeforeAfterInfo.percentDiff.toFixed(1)}%)
                                    </span>
                                  )}
                                  {' · '}Auto-payable today:{' '}
                                  <strong className="font-mono tabular-nums">
                                    {formatPesoDisplay(liveEditBeforeAfterInfo.recommendedAmount ?? '')}
                                  </strong>
                                </>
                              ) : (
                                <>Before Due equals Total Due (₱0.00 diff).</>
                              )}
                            </span>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  const before = parseMoneyNumber(form.amountBeforeDue);
                                  if (before !== null) {
                                    updateField('totalDue', (before * 1.1).toFixed(2));
                                  }
                                }}
                                className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100"
                              >
                                +10% After Due
                              </button>
                            </div>
                          </div>
                        )}
                        {!isCancelledSoaType(form.type) &&
                          liveEditTreatmentInfo &&
                          liveEditTreatmentInfo.treatment !== 'standard' && (
                            <div
                              className={`mt-2 rounded-md border px-3 py-2 text-[11px] leading-relaxed ${
                                liveEditTreatmentInfo.treatment === 'advance_deposit' ||
                                liveEditTreatmentInfo.treatment === 'full_advance'
                                  ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                                  : liveEditTreatmentInfo.treatment === 'overpayment_credit' ||
                                    liveEditTreatmentInfo.treatment === 'partial_advance'
                                  ? 'border-blue-200 bg-blue-50/80 text-blue-900'
                                  : 'border-slate-200 bg-slate-50 text-slate-700'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold">
                                  Billing Treatment: {liveEditTreatmentInfo.label}
                                </span>
                                <span className="font-mono text-[10px] font-semibold uppercase tracking-wide">
                                  {liveEditTreatmentInfo.requiresDisbursement
                                    ? 'Proceeds to Online / RFP'
                                    : 'Auto-Closes at SOA (Skips Online / RFP)'}
                                </span>
                              </div>
                              <p className="mt-0.5 opacity-90">{liveEditTreatmentSummary}</p>
                            </div>
                          )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Right Column: Scanned Bill Viewer */}
              <div className="min-h-[340px] min-w-0 bg-slate-50">
                <ScannedBillViewer
                  link={modalMode === 'edit' ? form.link : selectedRecord.link}
                  title={`${selectedRecord.accountNo} — ${selectedRecord.payee || selectedRecord.type}`}
                  subtitle={`${selectedRecord.month} ${selectedRecord.year} · ${selectedRecord.soaId}`}
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
              <div className="flex items-center gap-2">
                {modalMode === 'edit' && canEdit && !selectedRecord.isCancelled && (
                  <button
                    type="button"
                    onClick={handleCancelSoa}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    Cancel SOA
                  </button>
                )}
                <span className="text-xs text-slate-500">
                  {modalMode === 'edit'
                    ? 'Changes require confirmation and write directly to SOA.'
                    : 'Read-only inspection of the SOA worksheet record.'}
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                >
                  Close
                </button>
                {modalMode === 'view' && canEdit && (
                  <button
                    type="button"
                    onClick={() => setModalMode('edit')}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit SOA
                  </button>
                )}
                {modalMode === 'edit' && canEdit && (
                  <button
                    type="button"
                    onClick={handleSaveSoaEdit}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save Changes
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showDataIntegrity && snapshot && (
        <DataIntegrityModal
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canRepair={canEdit}
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={() => loadDirectory(true)}
          onClose={() => setShowDataIntegrity(false)}
        />
      )}

      {showOnlineBackfill && snapshot && (
        <OnlinePaymentRfpBackfillModal
          snapshot={snapshot}
          dbConfig={dbConfig}
          currentUser={currentUser}
          canApply={canEdit}
          onRequestConfirm={onRequestConfirm}
          onRefreshSnapshot={() => loadDirectory(true)}
          onAppliedNotice={(msg) => setStatusNotice(msg)}
          onClose={() => setShowOnlineBackfill(false)}
        />
      )}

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

      <SoaLifecycleModal
        soa={lifecycleTargetSoa}
        snapshot={snapshot}
        dbConfig={dbConfig}
        onClose={() => setLifecycleTargetSoa(null)}
      />

      <AccountLedgerPopupModal
        key={ledgerTarget ? `ledger-${ledgerTarget.accountNo}-${ledgerTarget.year || ''}` : 'ledger-none'}
        target={ledgerTarget}
        snapshot={snapshot}
        onClose={() => setLedgerTarget(null)}
      />

      <ToastBanner message={statusNotice} onDismiss={() => setStatusNotice(null)} />
    </main>
  );
}
