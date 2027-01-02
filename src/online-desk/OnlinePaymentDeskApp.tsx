import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  HandCoins,
  History,
  Home,
  Landmark,
  Lock,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Sun,
  Undo2,
  Wallet,
  X,
} from 'lucide-react';
import {
  DESK_ADDON_FEE_TYPES,
  EARLY_CUTOFF_PAYEES_2D,
  GL_STATUS_PRESETS,
  GlTrackerRecord,
  OnlineDeskRoleScope,
  OnlineDeskWorkspaceData,
  OnlinePaymentRecord,
  RfpBatchGroup,
  SOURCE_FUND_PRESETS,
} from '../types/billing';
import { getInitialDatabaseConfig } from '../services/sheetsDatabase';
import {
  OnlineDeskTab,
  classifyGlStatusFlag,
  extractBareRfpNo,
  fetchOnlineDeskWorkspace,
  fetchPortalOnlineDeskWorkspace,
  normalizeGlRfpKey,
  submitDeskLogGlStatus,
  submitDeskMarkPaidOnline,
  submitDeskRevertReplenished,
  submitDeskTagReplenished,
  submitPortalLogGlStatus,
  submitPortalMarkPaidOnline,
  submitPortalRevertReplenished,
  submitPortalTagReplenished,
} from '../services/onlineDeskService';
import {
  autoSyncPrfOutboundFeedSilent,
  classifyBeforeAfterDueMode,
  fetchBillingWorkspaceSnapshot,
  formatPesoDisplay,
  getPartialPaymentSummary,
  getPreviousBillingPeriod,
  invalidateBillingSnapshotCache,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  matchesAccountAltMap,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parsePartialPaymentTranches,
  parseSheetDateToIso,
} from '../services/billingService';
import { DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import {
  exportRowsToCsv,
  formatDisplayDate,
  getTodayIsoDate,
  isUrgentDueDate,
} from '../utils/billingUi';
import { normalizeSmartSearchPaste, SMART_SEARCH_TOOLTIP } from '../utils/smartSearch';
import {
  ConsolidatedOnlineEntry,
  buildConsolidatedOnlineEntry,
  consolidateOnlineRowsToLatest,
  formatShortMonthLabel,
} from '../utils/onlineMultiMonth';
import { ConfirmModal } from '../components/ConfirmModal';
import { NotificationBellDropdown } from '../components/NotificationBellDropdown';
import { NumericDateInput } from '../components/NumericDateInput';
import { PortalLogo } from '../components/PortalLogo';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { ScannedBillViewer } from '../components/ScannedBillViewer';
import { ConfirmDialogState } from '../types/portal';
import {
  HistoricalGlEntriesModal,
  HistoricalGlFocusRfp,
} from './HistoricalGlEntriesModal';
import { OnlineDeskMobileView } from './OnlineDeskMobileView';
import { OnlineBorrowedPanel } from './OnlineBorrowedPanel';
import { ExecutiveDeskHub, ExecutiveHubView } from './ExecutiveDeskHub';
import { GcashLedgerView } from '../components/GcashLedgerView';
import {
  EligibleNonBillSoaItem,
  LossSoaDisplayItem,
  OnlineLossesPanel,
} from '../components/OnlineLossesPanel';

const ONLINE_DESK_TOKEN_STORAGE_KEY = 'ubpp_online_desk_token_v1';
const ONLINE_DESK_LAYOUT_STORAGE_KEY = 'ubpp_online_desk_layout_v2';

type DeskTab = OnlineDeskTab;

export interface OnlinePaymentDeskPortalMode {
  currentUserName: string;
  actorUsername: string;
  appsScriptUrl: string;
  roleScope: OnlineDeskRoleScope;
  activeTabOverride?: DeskTab;
  onTabChange?: (tab: DeskTab) => void;
  readOnly?: boolean;
  experimentalMode?: boolean;
  permissions?: {
    canViewToPay: boolean;
    canTagToPay: boolean;
    canViewForRfp: boolean;
    canViewLiquidation: boolean;
    canTagLiquidation: boolean;
    canViewBorrowed: boolean;
    canTagBorrowed: boolean;
  };
}

interface OnlinePaymentDeskAppProps {
  portalMode?: OnlinePaymentDeskPortalMode;
}

function shiftIsoDateDays(iso: string, deltaDays: number): string {
  const norm = parseSheetDateToIso(iso);
  if (!norm) return '';
  const d = new Date(`${norm}T00:00:00`);
  if (Number.isNaN(d.getTime())) return norm;
  d.setDate(d.getDate() + deltaDays);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getEffectivePayByDate(row: OnlinePaymentRecord): {
  effectiveDue: string;
  originalDue: string;
  cutoffDays: number;
} {
  const orig = parseSheetDateToIso(row.dueDate) || '';
  if (!orig) return { effectiveDue: '', originalDue: '', cutoffDays: 0 };
  const payeeNorm = (row.payee || '').trim().toLowerCase();
  const isEarly = EARLY_CUTOFF_PAYEES_2D.some(
    (p) => payeeNorm === p.toLowerCase() || payeeNorm.includes(p.toLowerCase())
  );
  if (isEarly) {
    return { effectiveDue: shiftIsoDateDays(orig, -2), originalDue: orig, cutoffDays: 2 };
  }
  return { effectiveDue: orig, originalDue: orig, cutoffDays: 0 };
}

function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const a = parseSheetDateToIso(fromIso);
  const b = parseSheetDateToIso(toIso);
  if (!a || !b) return null;
  const da = new Date(`${a}T00:00:00`);
  const db = new Date(`${b}T00:00:00`);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return null;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

function isRowPaidOnline(row: OnlinePaymentRecord): boolean {
  return isOnlinePaymentRecordPaid(row);
}

function isRowQueuedToPay(row: OnlinePaymentRecord): boolean {
  if (isMovedToChequeStatus(row.status)) return false;
  if (/rfp created|cancel|consolidated into|liquidat/i.test(row.status || '')) return false;
  return !isOnlinePaymentRecordPaid(row);
}

function getEffectivePaidPrincipal(row: OnlinePaymentRecord): number {
  const actual = parseMoneyNumber(row.actualAmountPaid || '');
  if (actual !== null && actual > 0) return actual;
  return parseMoneyNumber(row.totalDue) ?? 0;
}

function resolveRowSourceFund(row: OnlinePaymentRecord): string {
  if (row.sourceFund && row.sourceFund.trim()) return row.sourceFund.trim();
  const cs = (row.channelSourceFund || '').trim();
  if (!cs) return '';
  for (const preset of SOURCE_FUND_PRESETS) {
    if (cs.toLowerCase().includes(preset.toLowerCase())) return preset;
  }
  return cs;
}

interface FlexibleGroup<T> {
  key: string;
  label: string;
  isUrgent?: boolean;
  total: number;
  count: number;
  rows?: T[];
  subGroups?: Array<{
    key: string;
    label: string;
    total: number;
    rows: T[];
  }>;
}

export function OnlinePaymentDeskApp({ portalMode }: OnlinePaymentDeskAppProps = {}) {
  const isEmbedded = Boolean(portalMode);
  const isExperimental = Boolean(portalMode?.experimentalMode);
  const isReadOnly = Boolean(portalMode?.readOnly);

  const [token] = useState<string>(() => {
    if (portalMode) return '';
    const params = new URLSearchParams(window.location.search);
    const urlToken = (params.get('k') || params.get('token') || '').trim();
    if (urlToken) {
      try {
        window.localStorage.setItem(ONLINE_DESK_TOKEN_STORAGE_KEY, urlToken);
      } catch {
        // ignore storage restrictions
      }
      return urlToken;
    }
    try {
      return (window.localStorage.getItem(ONLINE_DESK_TOKEN_STORAGE_KEY) || '').trim();
    } catch {
      return '';
    }
  });

  const [fallbackAppsScriptUrl] = useState<string>(() => getInitialDatabaseConfig().appsScriptUrl);
  const appsScriptUrl = portalMode?.appsScriptUrl || fallbackAppsScriptUrl;
  const [darkMode, setDarkMode] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );

  const [data, setData] = useState<OnlineDeskWorkspaceData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const [activeTab, setActiveTab] = useState<DeskTab>(() => portalMode?.activeTabOverride || 'to_pay');
  const [search, setSearch] = useState('');
  const [devFilter, setDevFilter] = useState('ALL');
  const [sourceFundFilter, setSourceFundFilter] = useState('ALL');

  // Keep embedded tab synchronized when selected from Main Portal TopBar dropdown
  useEffect(() => {
    if (portalMode?.activeTabOverride) {
      setActiveTab(portalMode.activeTabOverride);
    }
  }, [portalMode?.activeTabOverride]);

  const handleSelectDeskTab = useCallback(
    (nextTab: DeskTab) => {
      setActiveTab(nextTab);
      portalMode?.onTabChange?.(nextTab);
    },
    [portalMode]
  );

  // Independent Checkbox Group-By Controls + Collapsible Group State
  const [toPayGroupDue, setToPayGroupDue] = useState(true);
  const [toPayGroupPayee, setToPayGroupPayee] = useState(true);
  const [forRfpGroupPaid, setForRfpGroupPaid] = useState(true);
  const [forRfpGroupPayee, setForRfpGroupPayee] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  // Tab 1: Selection & Mark Paid Modal (consolidated per-account entries)
  const [selectedRowIndices, setSelectedRowIndices] = useState<Set<number>>(new Set());
  const [markPaidEntries, setMarkPaidEntries] = useState<ConsolidatedOnlineEntry[] | null>(null);
  const [consolidateMultiMonth, setConsolidateMultiMonth] = useState(true);
  const [markPaidMode, setMarkPaidMode] = useState<'full' | 'partial'>('full');
  const [actualAmountsByRow, setActualAmountsByRow] = useState<Record<number, string>>({});
  const [payDate, setPayDate] = useState<string>(getTodayIsoDate());
  const [sourceFundPreset, setSourceFundPreset] = useState<string>(SOURCE_FUND_PRESETS[0]);
  const [sourceFundCustom, setSourceFundCustom] = useState<string>('');
  const [channelText, setChannelText] = useState<string>('GCash');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [discrepancyReason, setDiscrepancyReason] = useState<string>('');
  const [addOnFeeChecks, setAddOnFeeChecks] = useState<
    Record<string, { enabled: boolean; amount: string }>
  >(() =>
    Object.fromEntries(DESK_ADDON_FEE_TYPES.map((t) => [t, { enabled: false, amount: '' }]))
  );
  const [submitting, setSubmitting] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  // Split SOA Details + Attachment Viewer Modal
  const [inspectRow, setInspectRow] = useState<OnlinePaymentRecord | null>(null);
  const [inspectMobileTab, setInspectMobileTab] = useState<'details' | 'scan'>('details');

  useEffect(() => {
    setInspectMobileTab('details');
  }, [inspectRow?.rowIndex]);

  // Tab 3: Liquidation & GL_Tracker (incl. multi-select batch tag & multi-expand)
  const [liqStatusFilter, setLiqStatusFilter] = useState<'pending' | 'replenished' | 'all'>('pending');
  const [liqSortMode, setLiqSortMode] = useState<'expected_asc' | 'date_received_desc'>('expected_asc');
  const handleLiqStatusFilterChange = useCallback(
    (next: 'pending' | 'replenished' | 'all') => {
      setLiqStatusFilter(next);
      if (next === 'replenished') {
        setLiqSortMode('date_received_desc');
      } else if (next === 'pending') {
        setLiqSortMode('expected_asc');
      }
    },
    []
  );
  const [liqGlStatusFilter, setLiqGlStatusFilter] = useState<string>('ALL');
  const [liqGroupExpected, setLiqGroupExpected] = useState<boolean>(true);
  const [expandedLiqExpectedKeys, setExpandedLiqExpectedKeys] = useState<Set<string>>(new Set());
  const [selectedRfpKeys, setSelectedRfpKeys] = useState<Set<string>>(new Set());
  const [expandedRfpKeys, setExpandedRfpKeys] = useState<Set<string>>(new Set());
  const [glModalGroup, setGlModalGroup] = useState<RfpBatchGroup | null>(null);
  const [glDateChecked, setGlDateChecked] = useState<string>(getTodayIsoDate());
  const [glMilestoneDate, setGlMilestoneDate] = useState<string>(getTodayIsoDate());
  const [glStatusPreset, setGlStatusPreset] = useState<string>(GL_STATUS_PRESETS[0]);
  const [glStatusCustom, setGlStatusCustom] = useState<string>('');

  const [repModalGroups, setRepModalGroups] = useState<RfpBatchGroup[] | null>(null);
  const [repDateReceived, setRepDateReceived] = useState<string>(getTodayIsoDate());
  const [repRemarks, setRepRemarks] = useState<string>('');
  const [showGlHistoryModal, setShowGlHistoryModal] = useState<boolean>(false);
  const [glHistoryFocusRfp, setGlHistoryFocusRfp] = useState<HistoricalGlFocusRfp | null>(null);

  // Desktop View by default on desktop/portal (phones auto-use Mobile via isNarrowViewport) + Desktop/Mobile switcher persisted in localStorage
  const [layoutMode, setLayoutMode] = useState<'mobile' | 'desktop'>(() => {
    try {
      const saved = window.localStorage.getItem(ONLINE_DESK_LAYOUT_STORAGE_KEY);
      if (saved === 'desktop' || saved === 'mobile') return saved;
    } catch {
      // ignore storage restrictions
    }
    return 'desktop';
  });
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false
  );

  const handleSetLayoutMode = useCallback((mode: 'mobile' | 'desktop') => {
    setLayoutMode(mode);
    try {
      window.localStorage.setItem(ONLINE_DESK_LAYOUT_STORAGE_KEY, mode);
    } catch {
      // ignore storage restrictions
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => setIsNarrowViewport(e.matches);
    setIsNarrowViewport(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  const showMobileView = layoutMode === 'mobile' || isNarrowViewport;
  const isMobilePreviewFrame = layoutMode === 'mobile' && !isNarrowViewport;

  const openRfpGlHistory = useCallback((g: RfpBatchGroup) => {
    setGlHistoryFocusRfp({
      rfpKey: g.groupKey,
      rfpNo: g.rfpNo,
      developer: g.developer,
      rfpDate: g.rfpDate,
      totalAmount: g.totalAmount,
    });
    setShowGlHistoryModal(true);
  }, []);

  const todayIso = getTodayIsoDate();

  const toggleDarkMode = () => {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle('dark', next);
    try {
      window.localStorage.setItem('ubpp_theme', next ? 'dark' : 'light');
    } catch {
      // ignore
    }
  };

  const toggleGroupCollapse = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const loadWorkspace = useCallback(async () => {
    if (!portalMode && !token) {
      setError(
        'Missing Online Payment Desk access link token (?k=...). Please open the private bookmark link provided by your Administrator.'
      );
      setLoading(false);
      return;
    }
    if (!appsScriptUrl) {
      setError('Apps Script bridge URL is not configured in this build.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const ws = portalMode
        ? await fetchPortalOnlineDeskWorkspace(appsScriptUrl, {
            accessId: `PORTAL-${portalMode.actorUsername}`,
            picName: portalMode.currentUserName,
            roleScope: portalMode.roleScope,
          })
        : await fetchOnlineDeskWorkspace(appsScriptUrl, token);
      setData(ws);
      setSelectedRowIndices(new Set());
      setSelectedRfpKeys(new Set());
      if (ws.pic.roleScope === 'accounting_view') {
        setActiveTab('liquidation_gl');
      } else if (ws.pic.roleScope === 'liquidation_gl') {
        setActiveTab((prev) => (prev === 'to_pay' ? 'liquidation_gl' : prev));
      } else if (ws.pic.roleScope === 'online_payer') {
        setActiveTab((prev) => (prev === 'liquidation_gl' ? 'to_pay' : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Online Payment Desk.');
    } finally {
      setLoading(false);
    }
  }, [appsScriptUrl, token, portalMode?.actorUsername, portalMode?.currentUserName, portalMode?.roleScope, isEmbedded]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const effectiveScope = data?.pic.roleScope || portalMode?.roleScope;
  const isAccountingView = effectiveScope === 'accounting_view';
  const isExecutiveHub =
    !isEmbedded && (effectiveScope === 'desk_approvals_gcash' || effectiveScope === 'all');
  const canApprovalsHub = !isEmbedded && effectiveScope === 'desk_approvals_gcash';
  const [execView, setExecView] = useState<ExecutiveHubView>('hub');
  const effectiveReadOnly = isReadOnly || isAccountingView;
  const portalPerms = portalMode?.permissions;
  const canTab1 = portalPerms
    ? portalPerms.canViewToPay
    : effectiveScope === 'online_payer' ||
      effectiveScope === 'all' ||
      effectiveScope === 'desk_approvals_gcash';
  const canTagToPay = portalPerms
    ? !isReadOnly && portalPerms.canTagToPay
    : !effectiveReadOnly && canTab1;
  const canTab2 = portalPerms
    ? portalPerms.canViewForRfp
    : Boolean(effectiveScope) && !isAccountingView;
  const canTab3 = portalPerms
    ? portalPerms.canViewLiquidation
    : effectiveScope === 'liquidation_gl' ||
      effectiveScope === 'accounting_view' ||
      effectiveScope === 'all' ||
      effectiveScope === 'desk_approvals_gcash';
  const canTagLiquidation = portalPerms
    ? !isReadOnly && portalPerms.canTagLiquidation
    : !effectiveReadOnly && canTab3;
  const canTab4 = portalPerms
    ? portalPerms.canViewBorrowed
    : Boolean(effectiveScope) && !isAccountingView;
  const canTagBorrowed = portalPerms
    ? !isReadOnly && portalPerms.canTagBorrowed
    : !effectiveReadOnly && canTab4;
  const canTabGcash = !isEmbedded && effectiveScope === 'all';
  // In Main Portal (embedded), Losses lives in one single authoritative home (Online Pay -> Losses).
  // Standalone PIC links (Executive Desk & Full PIC) get View-Only Losses in Online Desk.
  const canTabLosses =
    !isEmbedded &&
    !isAccountingView &&
    (effectiveScope === 'all' || effectiveScope === 'desk_approvals_gcash');
  const canManageLosses = false;

  // Resolve canonical account grouping key using LUT_Accnts alt/equivalent account map
  // so accounts renamed across billing cycles still stack together into the same entry.
  const resolveCanonicalStackKey = useCallback(
    (accountNo: string): string => {
      const norm = normalizeAccountKey(accountNo);
      if (!norm) return '';
      const altTokens = data?.accountAltMap?.[norm];
      if (!altTokens) return norm;
      const tokens = altTokens
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .sort();
      return tokens.length > 0 ? `eq:${tokens[0]}` : norm;
    },
    [data?.accountAltMap]
  );

  // Build ALL Tab 1 consolidated stacks BEFORE devFilter/search so filtering by Developer
  // never splits an older month away from its account's latest SOA stack.
  const allToPayConsolidatedEntries = useMemo<ConsolidatedOnlineEntry[]>(() => {
    if (!data) return [];
    const queued = data.onlinePaymentRows.filter((r) => {
      if (!isRowQueuedToPay(r)) return false;
      if ((r.status || '').trim().toLowerCase() === 'contested') return false;
      if (r.soaId && data.soaById[r.soaId.toLowerCase()]?.isContested) return false;
      const linkedSoa = r.soaId ? data.soaById[r.soaId.toLowerCase()] : undefined;
      if (linkedSoa?.isLoss) return false;
      if (linkedSoa?.isDeferredActive) return false;
      if (
        !linkedSoa?.isDeferredMatured &&
        /^deferred|on\s*hold/i.test((r.status || '').trim())
      ) {
        return false;
      }
      if (r.soaId && data.activeRfpSoaIds.has(r.soaId.toLowerCase())) return false;
      return true;
    });

    return consolidateOnlineRowsToLatest(
      queued,
      (r) => (r.soaId ? data.soaById[r.soaId.toLowerCase()] : undefined),
      (r) => resolveCanonicalStackKey(r.accountNo)
    );
  }, [data, resolveCanonicalStackKey]);

  // Derived Tab 1 consolidated entries filtered by Developer + Search
  const toPayConsolidatedEntries = useMemo<ConsolidatedOnlineEntry[]>(() => {
    if (!data) return [];
    const byDev =
      devFilter !== 'ALL'
        ? allToPayConsolidatedEntries.filter((entry) =>
            entry.allRows.some((r) => (r.developer || '').toUpperCase() === devFilter)
          )
        : allToPayConsolidatedEntries;

    const q = search.trim().toLowerCase();
    const filtered = q
      ? byDev.filter((entry) =>
          entry.allRows.some((r) =>
            matchesAccountAltMap(
              [r.accountNo, r.payee, r.developer, r.month, r.year, r.soaId, r.status].join(' '),
              r.accountNo,
              q,
              data.accountAltMap,
              {
                fields: {
                  acc: r.accountNo,
                  soa: r.soaId,
                  biller: r.payee,
                  dev: r.developer,
                  month: r.month,
                  year: r.year,
                  status: r.status,
                },
                flags: {
                  online: true,
                  paid: false,
                  link: Boolean((r.link || '').trim()),
                },
                amount: parseMoneyNumber(r.totalDue),
                dueDateIso: parseSheetDateToIso(r.dueDate),
              }
            )
          )
        )
      : byDev;

    return [...filtered].sort((a, b) => {
      const da = getEffectivePayByDate(a.latestRow).effectiveDue || '9999-99-99';
      const db = getEffectivePayByDate(b.latestRow).effectiveDue || '9999-99-99';
      if (da !== db) return da.localeCompare(db);
      return (a.latestRow.payee || '').localeCompare(b.latestRow.payee || '');
    });
  }, [data, allToPayConsolidatedEntries, search, devFilter]);

  const consolidatedEntryByRowIndex = useMemo(() => {
    const map = new Map<number, ConsolidatedOnlineEntry>();
    for (const entry of allToPayConsolidatedEntries) {
      for (const row of entry.allRows) {
        map.set(row.rowIndex, entry);
      }
    }
    return map;
  }, [allToPayConsolidatedEntries]);

  const toPayRows = useMemo(
    () => toPayConsolidatedEntries.map((e) => e.latestRow),
    [toPayConsolidatedEntries]
  );

  const getToPayDisplayAmount = useCallback(
    (row: OnlinePaymentRecord): number => {
      const entry = consolidatedEntryByRowIndex.get(row.rowIndex);
      if (entry) return entry.consolidatedTotal;
      return parseMoneyNumber(row.totalDue) ?? 0;
    },
    [consolidatedEntryByRowIndex]
  );

  const getToPayRemainingAmount = useCallback(
    (row: OnlinePaymentRecord): number => {
      const payable = getToPayDisplayAmount(row);
      return getPartialPaymentSummary(row, payable).remainingBalance;
    },
    [getToPayDisplayAmount]
  );

  // Flexible grouping for Tab 1 (Due Date, Payee, Both, or Flat) using consolidated amounts
  const toPayGroups = useMemo<FlexibleGroup<OnlinePaymentRecord>[]>(() => {
    if (!toPayGroupDue && !toPayGroupPayee) return [];
    if (toPayGroupDue && toPayGroupPayee) {
      const byDue = new Map<string, Map<string, OnlinePaymentRecord[]>>();
      for (const r of toPayRows) {
        const eff = getEffectivePayByDate(r).effectiveDue || 'NO_DUE';
        const payee = (r.payee || 'Unassigned Payee').trim();
        if (!byDue.has(eff)) byDue.set(eff, new Map());
        const pm = byDue.get(eff)!;
        const list = pm.get(payee) || [];
        list.push(r);
        pm.set(payee, list);
      }
      return Array.from(byDue.entries())
        .sort(([a], [b]) => (a === 'NO_DUE' ? '9999-99-99' : a).localeCompare(b === 'NO_DUE' ? '9999-99-99' : b))
        .map(([dueKey, pm]) => {
          const subGroups = Array.from(pm.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([payeeLabel, rows]) => ({
              key: `tp|${dueKey}|${payeeLabel}`,
              label: payeeLabel,
              total: rows.reduce((s, x) => s + getToPayDisplayAmount(x), 0),
              rows,
            }));
          return {
            key: `tp|${dueKey}`,
            label: dueKey === 'NO_DUE' ? 'No Due Date' : `Pay By: ${formatDisplayDate(dueKey)}`,
            isUrgent: dueKey !== 'NO_DUE' && isUrgentDueDate(dueKey),
            total: subGroups.reduce((s, g) => s + g.total, 0),
            count: subGroups.reduce((s, g) => s + g.rows.length, 0),
            subGroups,
          };
        });
    }
    if (toPayGroupDue) {
      const byDue = new Map<string, OnlinePaymentRecord[]>();
      for (const r of toPayRows) {
        const eff = getEffectivePayByDate(r).effectiveDue || 'NO_DUE';
        const list = byDue.get(eff) || [];
        list.push(r);
        byDue.set(eff, list);
      }
      return Array.from(byDue.entries())
        .sort(([a], [b]) => (a === 'NO_DUE' ? '9999-99-99' : a).localeCompare(b === 'NO_DUE' ? '9999-99-99' : b))
        .map(([dueKey, rows]) => ({
          key: `tp|${dueKey}`,
          label: dueKey === 'NO_DUE' ? 'No Due Date' : `Pay By: ${formatDisplayDate(dueKey)}`,
          isUrgent: dueKey !== 'NO_DUE' && isUrgentDueDate(dueKey),
          total: rows.reduce((s, x) => s + getToPayDisplayAmount(x), 0),
          count: rows.length,
          rows,
        }));
    }
    // Payee only
    const byPayee = new Map<string, OnlinePaymentRecord[]>();
    for (const r of toPayRows) {
      const payee = (r.payee || 'Unassigned Payee').trim();
      const list = byPayee.get(payee) || [];
      list.push(r);
      byPayee.set(payee, list);
    }
    return Array.from(byPayee.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([payeeLabel, rows]) => ({
        key: `tp-payee|${payeeLabel}`,
        label: `Payee: ${payeeLabel}`,
        total: rows.reduce((s, x) => s + getToPayDisplayAmount(x), 0),
        count: rows.length,
        rows,
      }));
  }, [toPayRows, toPayGroupDue, toPayGroupPayee, getToPayDisplayAmount]);

  // Derived Tab 2 rows (For RFP — Paid Online, NOT in active RFP)
  const forRfpRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlinePaymentRows
      .filter((r) => {
        if (!isRowPaidOnline(r)) return false;
        if (r.soaId && data.soaById[r.soaId.toLowerCase()]?.isLoss) return false;
        if (/rfp created/i.test(r.status || '')) return false;
        if (r.soaId && data.activeRfpSoaIds.has(r.soaId.toLowerCase())) return false;
        if (devFilter !== 'ALL' && (r.developer || '').toUpperCase() !== devFilter) return false;
        const sf = resolveRowSourceFund(r);
        if (sourceFundFilter !== 'ALL' && sf.toLowerCase() !== sourceFundFilter.toLowerCase()) return false;
        if (!q) return true;
        return matchesAccountAltMap(
          [
            r.accountNo,
            r.payee,
            r.developer,
            r.month,
            r.year,
            r.soaId,
            sf,
            r.paidBy || '',
            r.channelSourceFund || '',
          ].join(' '),
          r.accountNo,
          q,
          data.accountAltMap,
          {
            fields: {
              acc: r.accountNo,
              soa: r.soaId,
              biller: r.payee,
              dev: r.developer,
              month: r.month,
              year: r.year,
              fund: sf,
              ref: r.paymentRef,
              status: r.status,
            },
            flags: {
              online: true,
              paid: true,
              rfp: false,
              fee:
                (parseMoneyNumber(r.transactionFee) ?? 0) +
                  (parseMoneyNumber(r.transferFee) ?? 0) >
                0,
              link: Boolean((r.link || '').trim()),
            },
            amount: parseMoneyNumber(r.actualAmountPaid || r.totalDue),
            dueDateIso: parseSheetDateToIso(r.dueDate),
            isSettledOrClosed: true,
          }
        );
      })
      .sort((a, b) => {
        const d = (a.paymentDate || '9999-99-99').localeCompare(b.paymentDate || '9999-99-99');
        if (d !== 0) return d;
        return (a.payee || '').localeCompare(b.payee || '');
      });
  }, [data, search, devFilter, sourceFundFilter]);

  // Pre-index auto-created Online Desk Add-On Fee SOAs (`SOA-FEE-...`) by primary paid rowIndex
  // so Penalties, Surcharges, Reconnection Fees, etc. are included in Fees & Total Paid without
  // double-counting Transaction Fee / Transfer Fee already stored on Online_Payment.
  const rowFeeBreakdownByRowIndex = useMemo(() => {
    const map = new Map<
      number,
      { txFee: number; trFee: number; otherFees: number; totalFees: number; otherFeeDetails: string[] }
    >();
    if (!data) return map;

    const deskFeeSoasByPeriodAcct = new Map<string, Array<(typeof data.soaById)[string]>>();
    const opSoaIdSet = new Set<string>(
      (data.onlinePaymentRows || [])
        .map((r) => (r.soaId || '').trim().toLowerCase())
        .filter(Boolean)
    );
    for (const [k, s] of Object.entries(data.soaById || {})) {
      if (!k.startsWith('soa-fee-') || s.isLoss) continue;
      const pk = `${normalizeAccountKey(s.accountNo)}|${normalizeYearValue(s.year)}|${normalizeMonthName(s.month).toLowerCase()}`;
      if (!pk) continue;
      const list = deskFeeSoasByPeriodAcct.get(pk) || [];
      list.push(s);
      deskFeeSoasByPeriodAcct.set(pk, list);
    }

    const consumedFeeIds = new Set<string>();
    for (const r of data.onlinePaymentRows || []) {
      let txFee = parseMoneyNumber(r.transactionFee) ?? 0;
      let trFee = parseMoneyNumber(r.transferFee) ?? 0;
      let otherFees = 0;
      const otherFeeDetails: string[] = [];

      if (isRowPaidOnline(r)) {
        const pk = `${normalizeAccountKey(r.accountNo)}|${normalizeYearValue(r.year)}|${normalizeMonthName(r.month).toLowerCase()}`;
        const linked = pk ? deskFeeSoasByPeriodAcct.get(pk) || [] : [];
        for (const feeSoa of linked) {
          const feeIdLow = (feeSoa.soaId || '').trim().toLowerCase();
          if (!feeIdLow || opSoaIdSet.has(feeIdLow) || consumedFeeIds.has(feeIdLow)) continue;
          const feeAmt = parseMoneyNumber(feeSoa.totalDue) ?? parseMoneyNumber(feeSoa.currentDue) ?? 0;
          if (feeAmt <= 0) continue;
          const feeType = (feeSoa.type || '').trim();
          const feeTypeLow = feeType.toLowerCase();
          consumedFeeIds.add(feeIdLow);
          if (feeTypeLow === 'transaction fee') {
            if (txFee <= 0) txFee = feeAmt;
          } else if (feeTypeLow === 'transfer fee') {
            if (trFee <= 0) trFee = feeAmt;
          } else {
            otherFees = Number((otherFees + feeAmt).toFixed(2));
            otherFeeDetails.push(`${feeType || 'Other Fee'}: ${formatPesoDisplay(feeAmt)}`);
          }
        }
      }

      map.set(r.rowIndex, {
        txFee,
        trFee,
        otherFees,
        totalFees: Number((txFee + trFee + otherFees).toFixed(2)),
        otherFeeDetails,
      });
    }
    return map;
  }, [data]);

  const getRowFeeBreakdown = useCallback(
    (r: OnlinePaymentRecord) => {
      const hit = rowFeeBreakdownByRowIndex.get(r.rowIndex);
      if (hit) return hit;
      const txFee = parseMoneyNumber(r.transactionFee) ?? 0;
      const trFee = parseMoneyNumber(r.transferFee) ?? 0;
      return {
        txFee,
        trFee,
        otherFees: 0,
        totalFees: Number((txFee + trFee).toFixed(2)),
        otherFeeDetails: [] as string[],
      };
    },
    [rowFeeBreakdownByRowIndex]
  );

  // Flexible grouping for Tab 2 (Date Paid, Payee, Both, or Flat)
  const forRfpGroups = useMemo<FlexibleGroup<OnlinePaymentRecord>[]>(() => {
    if (!forRfpGroupPaid && !forRfpGroupPayee) return [];
    const rowTotal = (x: OnlinePaymentRecord) =>
      getEffectivePaidPrincipal(x) + getRowFeeBreakdown(x).totalFees;

    if (forRfpGroupPaid && forRfpGroupPayee) {
      const byPaid = new Map<string, Map<string, OnlinePaymentRecord[]>>();
      for (const r of forRfpRows) {
        const pd = r.paymentDate || 'NO_PAID_DATE';
        const payee = (r.payee || 'Unassigned Payee').trim();
        if (!byPaid.has(pd)) byPaid.set(pd, new Map());
        const pm = byPaid.get(pd)!;
        const list = pm.get(payee) || [];
        list.push(r);
        pm.set(payee, list);
      }
      return Array.from(byPaid.entries())
        .sort(([a], [b]) => (a === 'NO_PAID_DATE' ? '9999-99-99' : a).localeCompare(b === 'NO_PAID_DATE' ? '9999-99-99' : b))
        .map(([paidKey, pm]) => {
          const subGroups = Array.from(pm.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([payeeLabel, rows]) => ({
              key: `fr|${paidKey}|${payeeLabel}`,
              label: payeeLabel,
              total: rows.reduce((s, x) => s + rowTotal(x), 0),
              rows,
            }));
          return {
            key: `fr|${paidKey}`,
            label: paidKey === 'NO_PAID_DATE' ? 'No Date Paid' : `Date Paid: ${formatDisplayDate(paidKey)}`,
            total: subGroups.reduce((s, g) => s + g.total, 0),
            count: subGroups.reduce((s, g) => s + g.rows.length, 0),
            subGroups,
          };
        });
    }
    if (forRfpGroupPaid) {
      const byPaid = new Map<string, OnlinePaymentRecord[]>();
      for (const r of forRfpRows) {
        const pd = r.paymentDate || 'NO_PAID_DATE';
        const list = byPaid.get(pd) || [];
        list.push(r);
        byPaid.set(pd, list);
      }
      return Array.from(byPaid.entries())
        .sort(([a], [b]) => (a === 'NO_PAID_DATE' ? '9999-99-99' : a).localeCompare(b === 'NO_PAID_DATE' ? '9999-99-99' : b))
        .map(([paidKey, rows]) => ({
          key: `fr|${paidKey}`,
          label: paidKey === 'NO_PAID_DATE' ? 'No Date Paid' : `Date Paid: ${formatDisplayDate(paidKey)}`,
          total: rows.reduce((s, x) => s + rowTotal(x), 0),
          count: rows.length,
          rows,
        }));
    }
    // Payee only
    const byPayee = new Map<string, OnlinePaymentRecord[]>();
    for (const r of forRfpRows) {
      const payee = (r.payee || 'Unassigned Payee').trim();
      const list = byPayee.get(payee) || [];
      list.push(r);
      byPayee.set(payee, list);
    }
    return Array.from(byPayee.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([payeeLabel, rows]) => ({
        key: `fr-payee|${payeeLabel}`,
        label: `Payee: ${payeeLabel}`,
        total: rows.reduce((s, x) => s + rowTotal(x), 0),
        count: rows.length,
        rows,
      }));
  }, [forRfpRows, forRfpGroupPaid, forRfpGroupPayee]);

  // Index Online_Replenishment & GL_Tracker by normalized rfpKey (with bare RFP No. fallback)
  const replenishmentByKey = useMemo(() => {
    const m = new Map<string, OnlineDeskWorkspaceData['onlineReplenishmentRows'][number]>();
    for (const r of data?.onlineReplenishmentRows || []) {
      const k = normalizeGlRfpKey(r.rfpKey);
      if (k) m.set(k, r);
    }
    return m;
  }, [data]);

  const rfpSourceFundMap = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    if (!data) return out;
    const opBySoaId = new Map<string, OnlinePaymentRecord>();
    const opByHelper = new Map<string, OnlinePaymentRecord>();
    for (const op of data.onlinePaymentRows || []) {
      if (op.soaId) opBySoaId.set(op.soaId.trim().toLowerCase(), op);
      const hk = `${normalizeMonthName(op.month).toLowerCase()}_${normalizeYearValue(op.year)}_${normalizeAccountKey(op.accountNo)}`;
      if (!opByHelper.has(hk)) opByHelper.set(hk, op);
    }

    for (const g of data.onlineRfpGroups || []) {
      const normKey = normalizeGlRfpKey(g.groupKey);
      const rep = replenishmentByKey.get(normKey);
      if (rep?.sourceFund && rep.sourceFund.trim()) {
        out[g.groupKey.toLowerCase()] = rep.sourceFund.trim();
        out[normKey] = rep.sourceFund.trim();
        continue;
      }
      const funds = new Set<string>();
      for (const r of g.rows) {
        const byId = r.requestId ? opBySoaId.get(r.requestId.trim().toLowerCase()) : undefined;
        const hk = `${normalizeMonthName(r.month).toLowerCase()}_${normalizeYearValue(r.year)}_${normalizeAccountKey(r.accountNo)}`;
        const matchedOp = byId || opByHelper.get(hk);
        if (matchedOp) {
          const sf = resolveRowSourceFund(matchedOp);
          if (sf) funds.add(sf);
        }
      }
      if (funds.size > 0) {
        const joined = Array.from(funds).join(' / ');
        out[g.groupKey.toLowerCase()] = joined;
        out[normKey] = joined;
      }
    }
    return out;
  }, [data, replenishmentByKey]);

  const glTimelineIndex = useMemo(() => {
    const byFullKey = new Map<string, GlTrackerRecord[]>();
    const byBareNo = new Map<string, GlTrackerRecord[]>();

    const pushTo = (map: Map<string, GlTrackerRecord[]>, key: string, item: GlTrackerRecord) => {
      if (!key) return;
      const list = map.get(key) || [];
      list.push(item);
      map.set(key, list);
    };

    for (const g of data?.glTrackerRows || []) {
      const fullKey = normalizeGlRfpKey(g.rfpKey);
      if (!fullKey) continue;
      pushTo(byFullKey, fullKey, g);
      const bare = extractBareRfpNo(g.rfpKey);
      if (bare) pushTo(byBareNo, bare, g);
    }

    const sortList = (list: GlTrackerRecord[]) => {
      list.sort((a, b) => {
        const da = parseSheetDateToIso(a.glDate) || parseSheetDateToIso(a.dateChecked) || '';
        const db = parseSheetDateToIso(b.glDate) || parseSheetDateToIso(b.dateChecked) || '';
        if (da !== db) return da.localeCompare(db);
        return (a.rowIndex || 0) - (b.rowIndex || 0);
      });
    };

    for (const list of byFullKey.values()) sortList(list);
    for (const list of byBareNo.values()) sortList(list);
    return { byFullKey, byBareNo };
  }, [data]);

  const getGlTimelineForGroup = useCallback(
    (g: RfpBatchGroup): GlTrackerRecord[] => {
      const fullKey = normalizeGlRfpKey(g.groupKey);
      const exact = glTimelineIndex.byFullKey.get(fullKey);
      const bareKey = normalizeGlRfpKey(g.rfpNo);
      const bareMatches = bareKey ? glTimelineIndex.byBareNo.get(bareKey) : undefined;
      if (!bareMatches || bareMatches.length === 0) return exact || [];

      const devPrefix = (g.developer || '').trim().toLowerCase();
      const filteredBare = bareMatches.filter((row) => {
        const rk = normalizeGlRfpKey(row.rfpKey);
        if (rk === fullKey || rk === bareKey) return true;
        if (devPrefix && rk.startsWith(`${devPrefix}-`)) return true;
        // Allow bare RFP numbers without an explicit developer prefix (e.g. 2026-04-0001234)
        return !/^[a-z][a-z0-9]*-/.test(rk);
      });

      if (!exact || exact.length === 0) return filteredBare;
      if (filteredBare.length <= exact.length) return exact;

      const seen = new Set<string>();
      const merged: GlTrackerRecord[] = [];
      for (const item of [...exact, ...filteredBare]) {
        const sig = `${item.rowIndex}|${item.rfpKey}|${item.dateChecked}|${item.glDate}|${item.glStatus}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        merged.push(item);
      }
      merged.sort((a, b) => {
        const da = parseSheetDateToIso(a.glDate) || parseSheetDateToIso(a.dateChecked) || '';
        const db = parseSheetDateToIso(b.glDate) || parseSheetDateToIso(b.dateChecked) || '';
        if (da !== db) return da.localeCompare(db);
        return (a.rowIndex || 0) - (b.rowIndex || 0);
      });
      return merged;
    },
    [glTimelineIndex]
  );

  const tab3Metrics = useMemo(() => {
    const paidNoRfpTotal = forRfpRows.reduce(
      (sum, r) => sum + getEffectivePaidPrincipal(r) + getRowFeeBreakdown(r).totalFees,
      0
    );
    let rfpAwaitingTotal = 0;
    let rfpAwaitingCount = 0;
    const buckets = {
      d0_3: { count: 0, amount: 0 },
      d4_7: { count: 0, amount: 0 },
      d8_14: { count: 0, amount: 0 },
      d15p: { count: 0, amount: 0 },
    };

    for (const g of data?.onlineRfpGroups || []) {
      const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
      const isReplenished = Boolean(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      if (!isReplenished) {
        rfpAwaitingTotal += g.totalAmount;
        rfpAwaitingCount += 1;
        const age = daysBetweenIso(g.rfpDate, todayIso) ?? 0;
        if (age <= 3) {
          buckets.d0_3.count += 1;
          buckets.d0_3.amount += g.totalAmount;
        } else if (age <= 7) {
          buckets.d4_7.count += 1;
          buckets.d4_7.amount += g.totalAmount;
        } else if (age <= 14) {
          buckets.d8_14.count += 1;
          buckets.d8_14.amount += g.totalAmount;
        } else {
          buckets.d15p.count += 1;
          buckets.d15p.amount += g.totalAmount;
        }
      }
    }

    return {
      paidNoRfpTotal,
      rfpAwaitingTotal,
      rfpAwaitingCount,
      totalExposure: paidNoRfpTotal + rfpAwaitingTotal,
      buckets,
    };
  }, [forRfpRows, data, replenishmentByKey, todayIso]);

  const { liqGlStatusOptions, liqCriticalCount } = useMemo(() => {
    if (!data) return { liqGlStatusOptions: [] as string[], liqCriticalCount: 0 };
    const statusSet = new Set<string>();
    let critCount = 0;
    for (const g of data.onlineRfpGroups) {
      const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
      const isReplenished = Boolean(
        rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus))
      );
      if ((isAccountingView || liqStatusFilter === 'pending') && isReplenished) continue;
      if (!isAccountingView && liqStatusFilter === 'replenished' && !isReplenished) continue;
      if (devFilter !== 'ALL' && g.developer.toUpperCase() !== devFilter) continue;
      const sf =
        rfpSourceFundMap[normalizeGlRfpKey(g.groupKey)] ||
        rfpSourceFundMap[g.groupKey.toLowerCase()] ||
        '';
      if (sourceFundFilter !== 'ALL' && !sf.toLowerCase().includes(sourceFundFilter.toLowerCase())) {
        continue;
      }
      const glList = getGlTimelineForGroup(g);
      const latestGl = glList.length > 0 ? glList[glList.length - 1] : null;
      if (latestGl?.glStatus) statusSet.add(latestGl.glStatus.trim());
      if (classifyGlStatusFlag(latestGl?.glStatus).isCritical) {
        critCount += 1;
      }
    }
    return {
      liqGlStatusOptions: Array.from(statusSet).sort((a, b) => a.localeCompare(b)),
      liqCriticalCount: critCount,
    };
  }, [data, replenishmentByKey, getGlTimelineForGroup, rfpSourceFundMap, isAccountingView, liqStatusFilter, devFilter, sourceFundFilter]);

  const filteredRfpGroups = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlineRfpGroups.filter((g) => {
      const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
      const isReplenished = Boolean(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      if ((isAccountingView || liqStatusFilter === 'pending') && isReplenished) return false;
      if (!isAccountingView && liqStatusFilter === 'replenished' && !isReplenished) return false;
      if (devFilter !== 'ALL' && g.developer.toUpperCase() !== devFilter) return false;
      const sf = rfpSourceFundMap[normalizeGlRfpKey(g.groupKey)] || rfpSourceFundMap[g.groupKey.toLowerCase()] || '';
      if (sourceFundFilter !== 'ALL' && !sf.toLowerCase().includes(sourceFundFilter.toLowerCase())) {
        return false;
      }
      const glList = getGlTimelineForGroup(g);
      const latestGl = glList.length > 0 ? glList[glList.length - 1] : null;
      const latestGlStatus = (latestGl?.glStatus || '').trim();
      if (liqGlStatusFilter === '__CRITICAL__') {
        if (!classifyGlStatusFlag(latestGlStatus).isCritical) return false;
      } else if (liqGlStatusFilter === '__NO_GL__') {
        if (latestGlStatus !== '') return false;
      } else if (liqGlStatusFilter !== 'ALL') {
        if (latestGlStatus.toLowerCase() !== liqGlStatusFilter.toLowerCase()) return false;
      }
      if (!q) return true;
      return matchesAccountAltMap(
        [
          g.rfpNo,
          g.developer,
          g.billerSummary,
          sf,
          ...g.rows.map((r) => r.accountNo),
          ...glList.map((gl) => gl.glStatus),
        ].join(' '),
        g.rows.map((r) => r.accountNo),
        q,
        data.accountAltMap,
        {
          fields: {
            rfp: g.rfpNo,
            dev: g.developer,
            biller: g.billerSummary,
            fund: sf,
            status: latestGlStatus || g.stage,
          },
          flags: {
            rfp: true,
            cv: Boolean((g.cvNumber || '').trim()),
            online: true,
            paid: true,
          },
          amount: g.totalAmount,
        }
      );
    }).sort((a, b) => {
      if (liqSortMode === 'date_received_desc') {
        const repA = replenishmentByKey.get(normalizeGlRfpKey(a.groupKey));
        const repB = replenishmentByKey.get(normalizeGlRfpKey(b.groupKey));
        const da = parseSheetDateToIso(repA?.dateReplenished || '') || '';
        const db = parseSheetDateToIso(repB?.dateReplenished || '') || '';
        if (da !== db) {
          if (!da) return 1;
          if (!db) return -1;
          return db.localeCompare(da); // latest Date Received first
        }
        const devCmp = (a.developer || '').localeCompare(b.developer || '');
        if (devCmp !== 0) return devCmp;
        return (b.rfpNo || '').localeCompare(a.rfpNo || '');
      }
      const ea = (a.expectedEbanking || '').trim() || '9999-99-99';
      const eb = (b.expectedEbanking || '').trim() || '9999-99-99';
      if (ea !== eb) return ea.localeCompare(eb);
      const devCmp = (a.developer || '').localeCompare(b.developer || '');
      if (devCmp !== 0) return devCmp;
      return (a.rfpNo || '').localeCompare(b.rfpNo || '');
    });
  }, [data, replenishmentByKey, getGlTimelineForGroup, rfpSourceFundMap, isAccountingView, liqStatusFilter, liqSortMode, liqGlStatusFilter, devFilter, sourceFundFilter, search]);

  const liqExpectedDateGroups = useMemo(() => {
    const isByReceived = liqSortMode === 'date_received_desc';
    const map = new Map<string, RfpBatchGroup[]>();
    for (const g of filteredRfpGroups) {
      let groupKey = 'NO_DATE';
      if (isByReceived) {
        const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
        groupKey = parseSheetDateToIso(rep?.dateReplenished || '') || 'NO_DATE';
      } else {
        groupKey = (g.expectedEbanking || '').trim() || 'NO_DATE';
      }
      const list = map.get(groupKey) || [];
      list.push(g);
      map.set(groupKey, list);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => {
        if (isByReceived) {
          if (a === 'NO_DATE' && b === 'NO_DATE') return 0;
          if (a === 'NO_DATE') return 1;
          if (b === 'NO_DATE') return -1;
          return b.localeCompare(a); // latest Date Received first
        }
        return (a === 'NO_DATE' ? '9999-99-99' : a).localeCompare(
          b === 'NO_DATE' ? '9999-99-99' : b
        );
      })
      .map(([dateKey, rows]) => ({
        key: `liq|${isByReceived ? 'rec' : 'exp'}|${dateKey}`,
        expectedDate: dateKey === 'NO_DATE' ? '' : dateKey,
        label: isByReceived
          ? dateKey === 'NO_DATE'
            ? 'No Date Received'
            : `Received: ${formatDisplayDate(dateKey)}`
          : dateKey === 'NO_DATE'
          ? 'No Expected Date'
          : `Expected: ${formatDisplayDate(dateKey)}`,
        rows,
        count: rows.length,
        total: rows.reduce((s, r) => s + r.totalAmount, 0),
      }));
  }, [filteredRfpGroups, liqSortMode, replenishmentByKey]);

  // Always start collapsed whenever workspace data reloads or grouping toggles
  useEffect(() => {
    setExpandedLiqExpectedKeys(new Set());
    setExpandedRfpKeys(new Set());
  }, [data, liqGroupExpected]);

  const toPayTotals = useMemo(() => {
    let visibleTotal = 0;
    let selectedTotal = 0;
    let selectedCount = 0;
    for (const r of toPayRows) {
      const amt = getToPayRemainingAmount(r);
      visibleTotal += amt;
      if (selectedRowIndices.has(r.rowIndex)) {
        selectedTotal += amt;
        selectedCount += 1;
      }
    }
    return { visibleTotal, selectedTotal, selectedCount };
  }, [toPayRows, selectedRowIndices, getToPayRemainingAmount]);

  const forRfpTotals = useMemo(() => {
    let principal = 0;
    let fees = 0;
    for (const r of forRfpRows) {
      principal += getEffectivePaidPrincipal(r);
      fees += getRowFeeBreakdown(r).totalFees;
    }
    return { principal, fees, grandTotal: principal + fees };
  }, [forRfpRows, getRowFeeBreakdown]);

  const tab3SelectionTotals = useMemo(() => {
    let filteredTotal = 0;
    let selectedTotal = 0;
    let selectedCount = 0;
    for (const g of filteredRfpGroups) {
      filteredTotal += g.totalAmount;
      if (selectedRfpKeys.has(g.groupKey)) {
        selectedTotal += g.totalAmount;
        selectedCount += 1;
      }
    }
    return { filteredTotal, selectedTotal, selectedCount };
  }, [filteredRfpGroups, selectedRfpKeys]);

  const selectablePendingRfpGroups = useMemo(
    () =>
      filteredRfpGroups.filter((g) => {
        const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
        return !(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      }),
    [filteredRfpGroups, replenishmentByKey]
  );

  const visibleSelectablePendingRfpGroups = useMemo(() => {
    if (!liqGroupExpected) return selectablePendingRfpGroups;
    return selectablePendingRfpGroups.filter((g) => {
      const expKey = (g.expectedEbanking || '').trim() || 'NO_EXPECTED';
      return expandedLiqExpectedKeys.has(expKey);
    });
  }, [liqGroupExpected, selectablePendingRfpGroups, expandedLiqExpectedKeys]);

  // Clear stale RFP selections whenever Tab 3 filters change
  useEffect(() => {
    setSelectedRfpKeys(new Set());
  }, [liqStatusFilter, liqGlStatusFilter, devFilter, sourceFundFilter, search, liqGroupExpected]);

  const developers = useMemo(() => {
    const s = new Set<string>();
    (data?.onlinePaymentRows || []).forEach((r) => {
      if (r.developer) s.add(r.developer.toUpperCase());
    });
    (data?.onlineRfpGroups || []).forEach((g) => {
      if (g.developer) s.add(g.developer.toUpperCase());
    });
    return Array.from(s).sort();
  }, [data]);

  const allSourceFunds = useMemo(() => {
    const s = new Set<string>(SOURCE_FUND_PRESETS);
    (data?.onlinePaymentRows || []).forEach((r) => {
      const sf = resolveRowSourceFund(r);
      if (sf) s.add(sf);
    });
    Object.values(rfpSourceFundMap).forEach((sf) => {
      if (sf) s.add(sf);
    });
    return Array.from(s);
  }, [data, rfpSourceFundMap]);

  // Derived Mark Paid helpers across single or multi-account selections
  const markPaidMultiMonthEntries = useMemo(
    () => (markPaidEntries || []).filter((e) => e.isMultiMonth),
    [markPaidEntries]
  );

  const markPaidOlderRowCount = useMemo(
    () => markPaidMultiMonthEntries.reduce((sum, e) => sum + e.olderRows.length, 0),
    [markPaidMultiMonthEntries]
  );

  const markPaidFlatRows = useMemo(
    () => (markPaidEntries || []).flatMap((e) => e.allRows),
    [markPaidEntries]
  );

  const isSinglePartialCapable = Boolean(markPaidEntries && markPaidEntries.length === 1);
  const singlePartialTarget = isSinglePartialCapable && markPaidEntries ? markPaidEntries[0] : null;
  const singlePartialSummary = useMemo(() => {
    if (!singlePartialTarget) return null;
    return getPartialPaymentSummary(
      singlePartialTarget.latestRow,
      singlePartialTarget.consolidatedTotal
    );
  }, [singlePartialTarget]);

  // Check unexplained discrepancy (Actual Paid != Expected Encoded/Consolidated SOA)
  const hasUnexplainedDiscrepancy = useMemo(() => {
    if (!markPaidEntries || markPaidEntries.length === 0) return false;
    if (isSinglePartialCapable && markPaidMode === 'partial') return false;
    if (consolidateMultiMonth) {
      return markPaidEntries.some((entry) => {
        const act = parseMoneyNumber(actualAmountsByRow[entry.latestRow.rowIndex] || '') ?? 0;
        const partial = getPartialPaymentSummary(entry.latestRow, entry.consolidatedTotal);
        if (partial.paidSoFar > 0 && Math.abs(act - partial.remainingBalance) <= 0.01) return false;
        const matchesConsolidated = Math.abs(act - entry.consolidatedTotal) <= 0.01;
        const matchesLatestRaw = Math.abs(act - entry.latestTotalDue) <= 0.01;
        const sumRaw = entry.allRows.reduce((s, r) => s + (parseMoneyNumber(r.totalDue) ?? 0), 0);
        const matchesSumRaw = entry.isMultiMonth && Math.abs(act - sumRaw) <= 0.01;
        return !matchesConsolidated && !matchesLatestRaw && !matchesSumRaw;
      });
    }
    return markPaidFlatRows.some((r) => {
      const enc = parseMoneyNumber(r.totalDue) ?? 0;
      const partial = getPartialPaymentSummary(r, enc);
      const act = parseMoneyNumber(actualAmountsByRow[r.rowIndex] || '') ?? 0;
      if (partial.paidSoFar > 0 && Math.abs(act - partial.remainingBalance) <= 0.01) return false;
      return Math.abs(act - enc) > 0.01;
    });
  }, [
    markPaidEntries,
    markPaidFlatRows,
    consolidateMultiMonth,
    actualAmountsByRow,
    isSinglePartialCapable,
    markPaidMode,
  ]);

  const openMarkPaidModal = (rows: OnlinePaymentRecord[]) => {
    const entriesByKey = new Map<string, ConsolidatedOnlineEntry>();
    for (const r of rows) {
      const existingEntry = consolidatedEntryByRowIndex.get(r.rowIndex);
      if (existingEntry) {
        entriesByKey.set(existingEntry.key, existingEntry);
      } else {
        const stackKey = resolveCanonicalStackKey(r.accountNo);
        const normKey = normalizeAccountKey(r.accountNo);
        const matchedByAcct = allToPayConsolidatedEntries.find(
          (e) =>
            (stackKey && resolveCanonicalStackKey(e.latestRow.accountNo) === stackKey) ||
            (normKey && e.key === normKey)
        );
        if (matchedByAcct) {
          entriesByKey.set(matchedByAcct.key, matchedByAcct);
        } else {
          const single = buildConsolidatedOnlineEntry([r], (row) =>
            row.soaId && data ? data.soaById[row.soaId.toLowerCase()] : undefined
          );
          entriesByKey.set(single.key, single);
        }
      }
    }

    const entries = Array.from(entriesByKey.values());
    if (entries.length === 0) return;

    setMarkPaidEntries(entries);
    setConsolidateMultiMonth(true);
    setMarkPaidMode('full');

    const initAmounts: Record<number, string> = {};
    for (const entry of entries) {
      // Prefill latestRow with remaining balance (if already partially paid) or consolidatedTotal
      const partial = getPartialPaymentSummary(entry.latestRow, entry.consolidatedTotal);
      const targetAmt = partial.paidSoFar > 0 ? partial.remainingBalance : entry.consolidatedTotal;
      initAmounts[entry.latestRow.rowIndex] = targetAmt > 0 ? targetAmt.toFixed(2) : '';
      // Also prefill older rows in case the user toggles consolidation off
      for (const oldRow of entry.olderRows) {
        const num = parseMoneyNumber(oldRow.totalDue) ?? 0;
        initAmounts[oldRow.rowIndex] = num > 0 ? num.toFixed(2) : '';
      }
    }
    setActualAmountsByRow(initAmounts);

    setPayDate(getTodayIsoDate());
    setSourceFundPreset(SOURCE_FUND_PRESETS[0]);
    setSourceFundCustom('');
    setChannelText('GCash');
    setPaymentRef('');
    setDiscrepancyReason('');
    setAddOnFeeChecks(
      Object.fromEntries(DESK_ADDON_FEE_TYPES.map((t) => [t, { enabled: false, amount: '' }]))
    );
  };

  const executeMarkPaidOnline = async (
    entriesToMark: ConsolidatedOnlineEntry[],
    shouldConsolidate: boolean,
    resolvedSourceFund: string,
    isPartialMode = false
  ) => {
    setSubmitting(true);
    setToast(null);
    try {
      const txFeeNum = addOnFeeChecks['Transaction Fee']?.enabled
        ? parseMoneyNumber(addOnFeeChecks['Transaction Fee'].amount) ?? 0
        : 0;
      const trFeeNum = addOnFeeChecks['Transfer Fee']?.enabled
        ? parseMoneyNumber(addOnFeeChecks['Transfer Fee'].amount) ?? 0
        : 0;
      const combinedChannelSource = [channelText.trim(), resolvedSourceFund]
        .filter(Boolean)
        .join(' · ');

      const anchorRow = entriesToMark[0].latestRow;
      const addOnFees = DESK_ADDON_FEE_TYPES.filter(
        (ft) => addOnFeeChecks[ft]?.enabled && (parseMoneyNumber(addOnFeeChecks[ft].amount) ?? 0) > 0
      ).map((ft) => ({
        type: ft,
        amount: parseMoneyNumber(addOnFeeChecks[ft].amount) ?? 0,
        accountNo: anchorRow.accountNo,
        year: anchorRow.year,
        month: anchorRow.month,
        developer: anchorRow.developer,
        payee: anchorRow.payee,
        dueDate: anchorRow.dueDate || payDate,
        link: anchorRow.link || '',
      }));

      const payload: Parameters<typeof submitDeskMarkPaidOnline>[2] = [];
      let appliedFeesOnFirst = false;
      const actorLabel = portalMode?.currentUserName || data?.pic.picName || 'PIC';

      for (const entry of entriesToMark) {
        const latest = entry.latestRow;
        const existingPartial = getPartialPaymentSummary(latest, entry.consolidatedTotal);
        const useTrancheFlow =
          entriesToMark.length === 1 &&
          (isPartialMode || existingPartial.tranches.length > 0 || existingPartial.paidSoFar > 0);

        if (useTrancheFlow) {
          const trancheAmt = parseMoneyNumber(actualAmountsByRow[latest.rowIndex] || '') ?? 0;
          const baseTranches =
            existingPartial.tranches.length > 0
              ? [...existingPartial.tranches]
              : existingPartial.paidSoFar > 0
                ? [
                    {
                      id: `TR-PREV-1`,
                      paymentDate: latest.paymentDate || payDate,
                      amount: existingPartial.paidSoFar,
                      transactionFee: existingPartial.txFeesSoFar,
                      transferFee: existingPartial.trFeesSoFar,
                      sourceFund: latest.sourceFund || resolvedSourceFund,
                      paymentRef: latest.paymentRef || '',
                      paidBy: latest.paidBy || actorLabel,
                      remarks: latest.paymentRemarks || '',
                    },
                  ]
                : [];
          const nextTranche = {
            id: `TR-${Date.now()}-${baseTranches.length + 1}`,
            paymentDate: payDate,
            amount: Math.round(trancheAmt * 100) / 100,
            transactionFee: Math.round(txFeeNum * 100) / 100,
            transferFee: Math.round(trFeeNum * 100) / 100,
            sourceFund: resolvedSourceFund,
            paymentRef: paymentRef.trim(),
            paidBy: actorLabel,
            remarks: discrepancyReason.trim(),
          };
          const allTranches = [...baseTranches, nextTranche];
          const cumPrincipal =
            Math.round(allTranches.reduce((s, t) => s + t.amount, 0) * 100) / 100;
          const cumTxFee =
            Math.round(allTranches.reduce((s, t) => s + t.transactionFee, 0) * 100) / 100;
          const cumTrFee =
            Math.round(allTranches.reduce((s, t) => s + t.transferFee, 0) * 100) / 100;
          const remainingAfter = Math.max(
            0,
            Math.round((entry.consolidatedTotal - cumPrincipal) * 100) / 100
          );
          const nextStatus =
            isPartialMode && remainingAfter > 0.009 ? 'Partially Paid Online' : 'Paid Online';
          const joinedRefs = Array.from(
            new Set(allTranches.map((t) => t.paymentRef).filter(Boolean))
          ).join(', ');
          const latestLabel = `${latest.month} ${latest.year}`.trim();

          payload.push({
            rowIndex: latest.rowIndex,
            soaId: latest.soaId,
            accountNo: latest.accountNo,
            status: nextStatus,
            paymentDate: payDate,
            actualAmountPaid: cumPrincipal > 0 ? cumPrincipal.toFixed(2) : '',
            transactionFee: cumTxFee > 0 ? cumTxFee.toFixed(2) : '',
            transferFee: cumTrFee > 0 ? cumTrFee.toFixed(2) : '',
            sourceFund: resolvedSourceFund,
            channelSourceFund: combinedChannelSource,
            paymentRef: joinedRefs,
            paymentRemarks: discrepancyReason.trim() || latest.paymentRemarks || '',
            coveredPeriods: shouldConsolidate && entry.isMultiMonth ? entry.coveredPeriodsStr : undefined,
            partialPaymentsJson: JSON.stringify(allTranches),
            summary:
              nextStatus === 'Partially Paid Online'
                ? `Partial Payment #${allTranches.length} (${formatPesoDisplay(trancheAmt)} · Paid ${formatPesoDisplay(cumPrincipal)} / ${formatPesoDisplay(entry.consolidatedTotal)})`
                : `Final Tranche #${allTranches.length} (${formatPesoDisplay(trancheAmt)}) — Completed Paid Online (${formatPesoDisplay(cumPrincipal)})`,
          });

          // Only mark stacked older months Consolidated once the final tranche settles the bill
          if (nextStatus === 'Paid Online' && shouldConsolidate && entry.isMultiMonth) {
            for (const oldRow of entry.olderRows) {
              payload.push({
                rowIndex: oldRow.rowIndex,
                soaId: oldRow.soaId,
                accountNo: oldRow.accountNo,
                status: `Paid Online (Consolidated into ${latestLabel})`,
                paymentDate: payDate,
                actualAmountPaid: '',
                transactionFee: '',
                transferFee: '',
                sourceFund: resolvedSourceFund,
                channelSourceFund: combinedChannelSource,
                paymentRef: joinedRefs,
                paymentRemarks: discrepancyReason.trim(),
                coveredPeriods: '',
                summary: `Marked Paid Online (Consolidated into ${latestLabel} · ${latest.soaId || latest.accountNo})`,
              });
            }
          }
          continue;
        }

        if (shouldConsolidate && entry.isMultiMonth) {
          const latest = entry.latestRow;
          const latestLabel = `${latest.month} ${latest.year}`.trim();
          const actNum = parseMoneyNumber(actualAmountsByRow[latest.rowIndex] || '') ?? 0;
          const attachFeesHere = !appliedFeesOnFirst;
          appliedFeesOnFirst = true;

          // 1. Latest month receives Paid Online + Actual Amount Paid + CoveredPeriods
          payload.push({
            rowIndex: latest.rowIndex,
            soaId: latest.soaId,
            accountNo: latest.accountNo,
            status: 'Paid Online',
            paymentDate: payDate,
            actualAmountPaid: actNum > 0 ? actNum.toFixed(2) : '',
            transactionFee: attachFeesHere && txFeeNum > 0 ? String(txFeeNum) : '',
            transferFee: attachFeesHere && trFeeNum > 0 ? String(trFeeNum) : '',
            sourceFund: resolvedSourceFund,
            channelSourceFund: combinedChannelSource,
            paymentRef: paymentRef.trim(),
            paymentRemarks: discrepancyReason.trim(),
            coveredPeriods: entry.coveredPeriodsStr,
            summary: `Consolidated ${entry.allRows.length} months (${entry.coveredPeriodsStr}) & Marked Paid Online`,
          });

          // 2. Older months in the stack receive "Paid Online (Consolidated into <Latest>)"
          //    with blank Actual Amount Paid so the whole stack is clearly tagged Paid Online
          //    while staying excluded from For RFP / KPI totals to prevent double-counting.
          for (const oldRow of entry.olderRows) {
            payload.push({
              rowIndex: oldRow.rowIndex,
              soaId: oldRow.soaId,
              accountNo: oldRow.accountNo,
              status: `Paid Online (Consolidated into ${latestLabel})`,
              paymentDate: payDate,
              actualAmountPaid: '',
              transactionFee: '',
              transferFee: '',
              sourceFund: resolvedSourceFund,
              channelSourceFund: combinedChannelSource,
              paymentRef: paymentRef.trim(),
              paymentRemarks: discrepancyReason.trim(),
              coveredPeriods: '',
              summary: `Marked Paid Online (Consolidated into ${latestLabel} · ${latest.soaId || latest.accountNo})`,
            });
          }
        } else {
          for (const r of entry.allRows) {
            const actNum = parseMoneyNumber(actualAmountsByRow[r.rowIndex] || '');
            const attachFeesHere = !appliedFeesOnFirst;
            appliedFeesOnFirst = true;
            payload.push({
              rowIndex: r.rowIndex,
              soaId: r.soaId,
              accountNo: r.accountNo,
              status: 'Paid Online',
              paymentDate: payDate,
              actualAmountPaid: actNum !== null && actNum > 0 ? actNum.toFixed(2) : '',
              transactionFee: attachFeesHere && txFeeNum > 0 ? String(txFeeNum) : '',
              transferFee: attachFeesHere && trFeeNum > 0 ? String(trFeeNum) : '',
              sourceFund: resolvedSourceFund,
              channelSourceFund: combinedChannelSource,
              paymentRef: paymentRef.trim(),
              paymentRemarks: discrepancyReason.trim(),
            });
          }
        }
      }

      const res = portalMode
        ? await submitPortalMarkPaidOnline(
            appsScriptUrl,
            { picName: portalMode.currentUserName, username: portalMode.actorUsername },
            payload,
            addOnFees
          )
        : await submitDeskMarkPaidOnline(appsScriptUrl, token, payload, addOnFees);
      setMarkPaidEntries(null);
      setInspectRow(null);
      const consolidatedOlderCount = shouldConsolidate
        ? entriesToMark.reduce((sum, e) => sum + e.olderRows.length, 0)
        : 0;
      setToast({
        tone: 'success',
        text: `Saved ${res.updatedCount} row(s) Paid Online${
          consolidatedOlderCount > 0
            ? ` (incl. ${consolidatedOlderCount} stacked older month${consolidatedOlderCount === 1 ? '' : 's'} tagged Paid Online · Consolidated)`
            : ''
        } (${resolvedSourceFund} · ${res.picName})${
          res.createdFeeSoas ? ` + auto-created ${res.createdFeeSoas} separate Add-On Fee SOA(s)` : ''
        }.`,
      });
      // Optimistically patch Online_Payment rows (and newly-created Add-On Fee SOAs) in memory
      const patchByRow = new Map(payload.map((p) => [p.rowIndex, p]));
      const optFeeTs = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
      setData((prev) => {
        if (!prev) return prev;
        const nextSoaById = { ...(prev.soaById || {}) };
        addOnFees.forEach((fee, idx) => {
          const id = `SOA-FEE-${optFeeTs}-${idx + 1}`;
          nextSoaById[id.toLowerCase()] = {
            soaId: id,
            type: fee.type,
            accountNo: fee.accountNo,
            payee: fee.payee || '',
            site: '',
            developer: fee.developer || '',
            year: fee.year || '',
            month: fee.month || '',
            dueDate: fee.dueDate || payDate,
            gracePeriod: '',
            arrear: '',
            currentDue: fee.amount.toFixed(2),
            amountBeforeDue: '',
            totalDue: fee.amount.toFixed(2),
            link: fee.link || '',
            consumption: '',
            dateFrom: '',
            dateTo: '',
            isContested: false,
            contestReason: '',
          };
        });
        return {
          ...prev,
          loadedAt: new Date().toISOString(),
          soaById: nextSoaById,
          onlinePaymentRows: prev.onlinePaymentRows.map((row) => {
            const p = patchByRow.get(row.rowIndex);
            if (!p) return row;
            const nextStatus = p.status || 'Paid Online';
            const nextCells = {
              ...(row.cells || {}),
              Status: nextStatus,
              ...(p.coveredPeriods ? { CoveredPeriods: p.coveredPeriods } : {}),
              ...(p.partialPaymentsJson !== undefined
                ? { 'Partial Payments JSON': p.partialPaymentsJson }
                : {}),
            };
            return {
              ...row,
              status: nextStatus,
              paymentDate: p.paymentDate || row.paymentDate,
              actualAmountPaid: p.actualAmountPaid ?? row.actualAmountPaid,
              transactionFee: p.transactionFee ?? row.transactionFee,
              transferFee: p.transferFee ?? row.transferFee,
              sourceFund: p.sourceFund || row.sourceFund,
              channelSourceFund: p.channelSourceFund || row.channelSourceFund,
              paymentRef: p.paymentRef ?? row.paymentRef,
              paidBy: res.picName || row.paidBy,
              paymentRemarks: p.paymentRemarks ?? row.paymentRemarks,
              partialPaymentsJson:
                p.partialPaymentsJson !== undefined ? p.partialPaymentsJson : row.partialPaymentsJson,
              cells: nextCells,
            };
          }),
        };
      });
      setSelectedRowIndices(new Set());
      if (portalMode) {
        invalidateBillingSnapshotCache();
        const syncDbConfig = {
          mode: 'apps_script' as const,
          appsScriptUrl,
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          usersSheetName: 'Users',
        };
        void fetchBillingWorkspaceSnapshot(syncDbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID, {
          forceRefresh: true,
        })
          .then((freshSnap) => {
            autoSyncPrfOutboundFeedSilent(syncDbConfig, freshSnap, {
              username: portalMode.actorUsername,
              role: 'Online Payment Desk',
            });
          })
          .catch(() => {
            // Non-blocking background sync
          });
      }
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to mark paid online.',
      });
      throw err;
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmMarkPaid = (e: React.FormEvent) => {
    e.preventDefault();
    if (!markPaidEntries || markPaidEntries.length === 0) return;
    const resolvedSourceFund =
      sourceFundPreset === '__CUSTOM__' ? sourceFundCustom.trim() : sourceFundPreset;
    if (!resolvedSourceFund) return;
    if (hasUnexplainedDiscrepancy && !discrepancyReason.trim()) return;

    const shouldConsolidate = consolidateMultiMonth;
    const principalTotal = shouldConsolidate
      ? markPaidEntries.reduce(
          (sum, entry) =>
            sum + (parseMoneyNumber(actualAmountsByRow[entry.latestRow.rowIndex] || '') ?? 0),
          0
        )
      : markPaidFlatRows.reduce(
          (sum, r) => sum + (parseMoneyNumber(actualAmountsByRow[r.rowIndex] || '') ?? 0),
          0
        );
    const addOnTotal = DESK_ADDON_FEE_TYPES.reduce((sum, ft) => {
      if (!addOnFeeChecks[ft]?.enabled) return sum;
      return sum + (parseMoneyNumber(addOnFeeChecks[ft].amount) ?? 0);
    }, 0);

    const consolidatedOlderTotal = shouldConsolidate
      ? markPaidEntries.reduce((sum, entry) => sum + entry.olderRows.length, 0)
      : 0;

    const previewLabels = markPaidEntries.slice(0, 4).map((entry) => {
      const r = entry.latestRow;
      if (shouldConsolidate && entry.isMultiMonth) {
        const arrearSummary = entry.priorArrearTags
          .map((t) => `${t.label} ${formatPesoDisplay(t.amount)}`)
          .join(', ');
        return `${r.payee} · ${r.accountNo} (${r.month} ${r.year}; Arrears: ${arrearSummary})`;
      }
      return `${r.payee} · ${r.accountNo} (${r.month} ${r.year})`;
    });
    if (markPaidEntries.length > 4) {
      previewLabels.push(`+ ${markPaidEntries.length - 4} more account(s)`);
    }

    const details: string[] = [
      shouldConsolidate && consolidatedOlderTotal > 0
        ? `Payments: ${markPaidEntries.length} latest SOA(s) marked Paid Online + ${consolidatedOlderTotal} older month(s) tagged Consolidated`
        : `Bills to mark Paid Online: ${shouldConsolidate ? markPaidEntries.length : markPaidFlatRows.length}`,
      `Bill(s): ${previewLabels.join('; ')}`,
      `Total Paid: ${formatPesoDisplay(principalTotal + addOnTotal)}${
        addOnTotal > 0
          ? ` (Principal ${formatPesoDisplay(principalTotal)} + Fees ${formatPesoDisplay(addOnTotal)})`
          : ''
      }`,
      `Date Paid: ${formatDisplayDate(payDate)} · Source Fund: ${resolvedSourceFund}`,
    ];
    if (channelText.trim() || paymentRef.trim()) {
      details.push(
        `Channel / Ref: ${[channelText.trim(), paymentRef.trim()].filter(Boolean).join(' · ')}`
      );
    }
    if (discrepancyReason.trim()) {
      details.push(`Discrepancy Note: ${discrepancyReason.trim()}`);
    }

    const entriesSnapshot = [...markPaidEntries];
    const partialModeSnapshot = isSinglePartialCapable && markPaidMode === 'partial';
    const partialRemainingPreview =
      partialModeSnapshot && singlePartialTarget && singlePartialSummary
        ? Math.max(
            0,
            Math.round(
              (singlePartialTarget.consolidatedTotal -
                (singlePartialSummary.paidSoFar + principalTotal)) *
                100
            ) / 100
          )
        : 0;
    if (partialModeSnapshot && singlePartialTarget && singlePartialSummary) {
      details.push(
        `Partial Progress: Paid ${formatPesoDisplay(singlePartialSummary.paidSoFar + principalTotal)} of ${formatPesoDisplay(singlePartialTarget.consolidatedTotal)} · Remaining Balance: ${formatPesoDisplay(partialRemainingPreview)}`
      );
    }
    setConfirmDialog({
      title:
        partialModeSnapshot && partialRemainingPreview > 0.009
          ? 'Confirm Partial Payment Online'
          : 'Confirm Mark Paid Online',
      description:
        partialModeSnapshot && partialRemainingPreview > 0.009
          ? 'This tranche will be recorded and the bill will stay in To Pay with its updated Remaining Balance.'
          : 'Please double-check the payment details below before updating Online_Payment in Google Sheets.',
      confirmLabel:
        partialModeSnapshot && partialRemainingPreview > 0.009
          ? 'Yes, Save Partial Payment'
          : 'Yes, Mark Paid Online',
      tone: 'primary',
      details,
      onConfirm: () =>
        executeMarkPaidOnline(
          entriesSnapshot,
          shouldConsolidate,
          resolvedSourceFund,
          partialModeSnapshot
        ),
    });
  };

  const handleConfirmLogGl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!glModalGroup) return;
    const statusText = glStatusPreset === '__CUSTOM__' ? glStatusCustom.trim() : glStatusPreset;
    if (!statusText) return;
    setSubmitting(true);
    setToast(null);
    try {
      const glPayload = {
        rfpKey: glModalGroup.groupKey,
        dateChecked: glDateChecked,
        glDate: glMilestoneDate,
        glStatus: statusText,
      };
      const res = portalMode
        ? await submitPortalLogGlStatus(
            appsScriptUrl,
            { picName: portalMode.currentUserName, username: portalMode.actorUsername },
            glPayload
          )
        : await submitDeskLogGlStatus(appsScriptUrl, token, glPayload);
      const targetGlGroupKey = glModalGroup.groupKey;
      setGlModalGroup(null);
      setToast({
        tone: 'success',
        text:
          res.appended > 0
            ? `Logged GL Status "${statusText}" for ${targetGlGroupKey}.`
            : `Milestone "${statusText}" (${glMilestoneDate}) is already logged for ${targetGlGroupKey}.`,
      });
      if (res.appended > 0) {
        if (portalMode) invalidateBillingSnapshotCache();
        const actorLabel = portalMode?.currentUserName || data?.pic.picName || 'Online Desk';
        setData((prev) => {
          if (!prev) return prev;
          const nextRowIdx =
            prev.glTrackerRows.reduce((m, r) => Math.max(m, r.rowIndex || 0), 1) + 1;
          return {
            ...prev,
            loadedAt: new Date().toISOString(),
            glTrackerRows: [
              ...prev.glTrackerRows,
              {
                rowIndex: nextRowIdx,
                dateChecked: glDateChecked,
                rfpKey: targetGlGroupKey,
                glDate: glMilestoneDate,
                glStatus: statusText,
                encodedBy: actorLabel,
              },
            ],
          };
        });
      }
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to log GL status.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const executeTagReplenished = async (groupsToTag: RfpBatchGroup[]) => {
    setSubmitting(true);
    setToast(null);
    try {
      const repPayload = {
        groups: groupsToTag,
        dateReplenished: repDateReceived,
        remarks: repRemarks.trim(),
        sourceFundByGroupKey: rfpSourceFundMap,
      };
      if (portalMode) {
        await submitPortalTagReplenished(
          appsScriptUrl,
          { picName: portalMode.currentUserName, username: portalMode.actorUsername },
          repPayload
        );
      } else {
        await submitDeskTagReplenished(appsScriptUrl, token, repPayload);
      }
      const count = groupsToTag.length;
      const repDateSaved = repDateReceived;
      const repRemarksSaved = repRemarks.trim();
      const actorTag = portalMode
        ? `Main Portal Desk (${portalMode.currentUserName})`
        : `Online Desk (${data?.pic.picName || 'PIC'})`;
      setRepModalGroups(null);
      setToast({
        tone: 'success',
        text: `Tagged ${count} RFP${count === 1 ? '' : 's'} as Replenished (${formatDisplayDate(repDateSaved)}).`,
      });
      setData((prev) => {
        if (!prev) return prev;
        const taggedByNormKey = new Map<string, RfpBatchGroup>();
        for (const g of groupsToTag) {
          taggedByNormKey.set(normalizeGlRfpKey(g.groupKey), g);
        }
        const matchedKeys = new Set<string>();
        const updatedRows = prev.onlineReplenishmentRows.map((row) => {
          const nk = normalizeGlRfpKey(row.rfpKey);
          const grp = taggedByNormKey.get(nk);
          if (!grp) return row;
          matchedKeys.add(nk);
          return {
            ...row,
            replenishmentStatus: 'Replenished',
            dateReplenished: repDateSaved,
            remarks: repRemarksSaved || row.remarks,
            syncSource: actorTag,
          };
        });
        let nextRowIdx =
          prev.onlineReplenishmentRows.reduce((m, r) => Math.max(m, r.rowIndex || 0), 1) + 1;
        for (const g of groupsToTag) {
          const nk = normalizeGlRfpKey(g.groupKey);
          if (matchedKeys.has(nk)) continue;
          const sf =
            rfpSourceFundMap[nk] || rfpSourceFundMap[g.groupKey.toLowerCase()] || '';
          updatedRows.push({
            rowIndex: nextRowIdx++,
            rfpKey: g.groupKey,
            developer: g.developer,
            rfpNo: g.rfpNo,
            rfpDate: g.rfpDate,
            accountCount: g.accountCount,
            coveredLines: g.rows.map((r) => `${r.month}_${r.year}_${r.accountNo}`),
            rfpTotalAmount: Number(g.totalAmount.toFixed(2)),
            onlinePaidPrincipal: Number(g.totalAmount.toFixed(2)),
            onlinePaidFees: 0,
            varianceAmount: 0,
            checkStatus: 'VERIFIED',
            replenishmentStatus: 'Replenished',
            dateReplenished: repDateSaved,
            expectedDate: '',
            sourceFund: sf,
            remarks: repRemarksSaved,
            updatedAt: new Date().toISOString(),
            syncSource: actorTag,
          });
        }
        return {
          ...prev,
          loadedAt: new Date().toISOString(),
          onlineReplenishmentRows: updatedRows,
        };
      });
      setSelectedRfpKeys(new Set());
      if (portalMode) invalidateBillingSnapshotCache();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to tag replenished.',
      });
      throw err;
    } finally {
      setSubmitting(false);
    }
  };

  const executeRevertReplenished = async (group: RfpBatchGroup) => {
    setSubmitting(true);
    setToast(null);
    try {
      const sf =
        rfpSourceFundMap[normalizeGlRfpKey(group.groupKey)] ||
        rfpSourceFundMap[group.groupKey.toLowerCase()] ||
        '';
      if (portalMode) {
        await submitPortalRevertReplenished(
          appsScriptUrl,
          { picName: portalMode.currentUserName, username: portalMode.actorUsername },
          { group, sourceFund: sf }
        );
      } else {
        await submitDeskRevertReplenished(appsScriptUrl, token, { group, sourceFund: sf });
      }
      setToast({
        tone: 'success',
        text: `Reverted ${group.groupKey} back to For Replenishment.`,
      });
      const targetNk = normalizeGlRfpKey(group.groupKey);
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          loadedAt: new Date().toISOString(),
          onlineReplenishmentRows: prev.onlineReplenishmentRows.map((row) =>
            normalizeGlRfpKey(row.rfpKey) === targetNk
              ? {
                  ...row,
                  replenishmentStatus: 'For Replenishment',
                  dateReplenished: '',
                }
              : row
          ),
        };
      });
      if (portalMode) invalidateBillingSnapshotCache();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to revert replenished status.',
      });
      throw err;
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestRevertReplenished = (group: RfpBatchGroup) => {
    const rep = replenishmentByKey.get(normalizeGlRfpKey(group.groupKey));
    const details: string[] = [
      `RFP: ${group.groupKey} (${formatPesoDisplay(group.totalAmount)})`,
      ...(rep?.dateReplenished ? [`Current Date Replenished: ${formatDisplayDate(rep.dateReplenished)}`] : []),
      ...(rep?.syncSource ? [`Previously Tagged By: ${rep.syncSource}`] : []),
    ];
    setConfirmDialog({
      title: 'Revert Replenished Status to Pending?',
      description:
        'This clears Date Replenished and sets this RFP back to "For Replenishment" in Online_Replenishment (logged to Audit_Change_Log).',
      confirmLabel: 'Yes, Revert to Pending',
      tone: 'danger',
      details,
      onConfirm: () => executeRevertReplenished(group),
    });
  };

  const handleConfirmTagReplenished = (e: React.FormEvent) => {
    e.preventDefault();
    if (!repModalGroups || repModalGroups.length === 0 || !repDateReceived) return;

    const totalAmt = repModalGroups.reduce((s, g) => s + g.totalAmount, 0);
    const rfpList = repModalGroups
      .slice(0, 5)
      .map((g) => {
        const sf = rfpSourceFundMap[normalizeGlRfpKey(g.groupKey)] || rfpSourceFundMap[g.groupKey.toLowerCase()];
        return sf ? `${g.groupKey} [${sf}]` : g.groupKey;
      });
    if (repModalGroups.length > 5) {
      rfpList.push(`+ ${repModalGroups.length - 5} more RFP(s)`);
    }

    const details: string[] = [
      `RFPs to Tag Replenished: ${repModalGroups.length} (${rfpList.join(', ')})`,
      `Combined RFP Total: ${formatPesoDisplay(totalAmt)}`,
      `Date Funds Received: ${formatDisplayDate(repDateReceived)}`,
    ];
    if (repRemarks.trim()) {
      details.push(`Bank Credit Ref / Remarks: ${repRemarks.trim()}`);
    }
    const noGlRfps = repModalGroups.filter((g) => getGlTimelineForGroup(g).length === 0);
    if (noGlRfps.length > 0) {
      details.push(
        `⚠ Warning: ${noGlRfps.length} selected RFP(s) have NO GL Status yet (${noGlRfps
          .slice(0, 3)
          .map((g) => g.groupKey)
          .join(', ')}${noGlRfps.length > 3 ? '…' : ''})`
      );
    }

    const groupsSnapshot = [...repModalGroups];
    setConfirmDialog({
      title: 'Confirm Fund Replenishment',
      description:
        'Please confirm that the funds for the RFP(s) below have been received before updating Online_Replenishment in Google Sheets.',
      confirmLabel: `Yes, Tag ${groupsSnapshot.length} Replenished`,
      tone: 'primary',
      details,
      onConfirm: () => executeTagReplenished(groupsSnapshot),
    });
  };

  const handleExportToPayCsv = () => {
    const headers = [
      'Effective Pay-By Date',
      'Original Due Date',
      'Grace Period',
      'Account No',
      'Period',
      'Covered Months',
      'Payee',
      'Developer',
      'Site',
      'Arrears',
      'Encoded Total Due',
      'Consolidated Payable',
      'SOA ID',
      'Status',
    ];
    const rows = toPayRows.map((r) => {
      const entry = consolidatedEntryByRowIndex.get(r.rowIndex);
      const eff = getEffectivePayByDate(r);
      const soa = r.soaId ? data?.soaById[r.soaId.toLowerCase()] : undefined;
      const arrearNum = parseMoneyNumber(soa?.arrear) ?? 0;
      const encodedDue = parseMoneyNumber(r.totalDue) ?? 0;
      const payable = getToPayDisplayAmount(r);
      const coveredMonths = entry
        ? entry.allRows.map((x) => `${x.month} ${x.year}`.trim()).join('; ')
        : `${r.month} ${r.year}`.trim();
      return [
        eff.effectiveDue || '',
        eff.originalDue || '',
        soa?.gracePeriod || '',
        r.accountNo,
        `${r.month} ${r.year}`.trim(),
        coveredMonths,
        r.payee,
        r.developer,
        soa?.site || '',
        arrearNum > 0 ? arrearNum.toFixed(2) : '',
        encodedDue.toFixed(2),
        payable.toFixed(2),
        r.soaId || '',
        r.status || 'Pending',
      ];
    });
    exportRowsToCsv(`To_Pay_Online_${todayIso}.csv`, headers, rows);
  };

  const handleExportLiquidationCsv = () => {
    const headers = [
      'Expected Date',
      'RFP Key',
      'Developer',
      'RFP No',
      'RFP Date',
      'Bill Count',
      'Source Fund',
      'RFP Amount',
      'RFP Age (Days)',
      'Overdue (Days)',
      'Latest GL Status',
      'GL Critical Flag',
      'GL Date',
      'Replenishment Status',
      'Date Replenished',
      'Covered Accounts',
    ];
    const rows = filteredRfpGroups.map((g) => {
      const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
      const isReplenished = Boolean(
        rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus))
      );
      const glList = getGlTimelineForGroup(g);
      const latestGl = glList.length > 0 ? glList[glList.length - 1] : null;
      const glFlag = classifyGlStatusFlag(latestGl?.glStatus);
      const rfpAge = daysBetweenIso(g.rfpDate, todayIso);
      const overdueDays =
        !isReplenished && g.expectedEbanking
          ? daysBetweenIso(g.expectedEbanking, todayIso)
          : null;
      const resolvedSf =
        rfpSourceFundMap[normalizeGlRfpKey(g.groupKey)] ||
        rfpSourceFundMap[g.groupKey.toLowerCase()] ||
        '';
      const coveredAccts = g.rows.map((r) => `${r.accountNo} (${r.month} ${r.year})`).join('; ');
      return [
        g.expectedEbanking || '',
        g.groupKey,
        g.developer,
        g.rfpNo,
        g.rfpDate || '',
        String(g.accountCount),
        resolvedSf,
        g.totalAmount.toFixed(2),
        rfpAge !== null ? String(rfpAge) : '',
        overdueDays !== null && overdueDays > 0 ? String(overdueDays) : '',
        latestGl?.glStatus || 'No GL Status',
        glFlag.isCritical ? `CRITICAL (${glFlag.criticalReason || ''})` : '',
        latestGl?.glDate || '',
        isReplenished ? 'Replenished' : 'For Replenishment',
        rep?.dateReplenished || '',
        coveredAccts,
      ];
    });
    exportRowsToCsv(`Fund_Liquidation_GL_${todayIso}.csv`, headers, rows);
  };

  const handleExportForRfpCsv = () => {
    const headers = [
      'Date Paid',
      'Payee',
      'Account No',
      'Period',
      'Developer',
      'Encoded Due',
      'Actual Paid',
      'Tx Fee',
      'Transfer Fee',
      'Other Fees / Penalties',
      'Other Fee Breakdown',
      'Total Paid',
      'Days Awaiting RFP',
      'Source Fund',
      'Payment Ref / OR',
      'Paid By',
      'Discrepancy / Remarks',
    ];
    const rows = forRfpRows.map((r) => {
      const encoded = parseMoneyNumber(r.totalDue) ?? 0;
      const actual = getEffectivePaidPrincipal(r);
      const fb = getRowFeeBreakdown(r);
      const days = daysBetweenIso(r.paymentDate || '', todayIso);
      return [
        r.paymentDate || '',
        r.payee,
        r.accountNo,
        `${r.month} ${r.year}`.trim(),
        r.developer,
        encoded.toFixed(2),
        actual.toFixed(2),
        fb.txFee.toFixed(2),
        fb.trFee.toFixed(2),
        fb.otherFees > 0 ? fb.otherFees.toFixed(2) : '',
        fb.otherFeeDetails.join('; '),
        (actual + fb.totalFees).toFixed(2),
        days !== null ? String(days) : '',
        resolveRowSourceFund(r),
        r.paymentRef || '',
        r.paidBy || '',
        r.paymentRemarks || '',
      ];
    });
    exportRowsToCsv(`For_RFP_Online_Paid_${todayIso}.csv`, headers, rows);
  };

  const handleCollapseAllGroups = (groups: FlexibleGroup<OnlinePaymentRecord>[]) => {
    const allKeys: string[] = [];
    groups.forEach((g) => {
      allKeys.push(g.key);
      g.subGroups?.forEach((s) => allKeys.push(s.key));
    });
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      allKeys.forEach((k) => next.add(k));
      return next;
    });
  };

  const handleExpandAllGroups = (groups: FlexibleGroup<OnlinePaymentRecord>[]) => {
    const allKeys: string[] = [];
    groups.forEach((g) => {
      allKeys.push(g.key);
      g.subGroups?.forEach((s) => allKeys.push(s.key));
    });
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      allKeys.forEach((k) => next.delete(k));
      return next;
    });
  };

  const renderToPayRow = (r: OnlinePaymentRecord) => {
    const { effectiveDue, originalDue, cutoffDays } = getEffectivePayByDate(r);
    const urgent = isUrgentDueDate(effectiveDue);
    const checked = selectedRowIndices.has(r.rowIndex);
    const coveredPeriods = r.cells?.CoveredPeriods || '';
    const soaInfo = r.soaId ? data?.soaById[r.soaId.toLowerCase()] : undefined;
    const arrearNum = parseMoneyNumber(soaInfo?.arrear || '') ?? 0;
    const gracePeriod = (soaInfo?.gracePeriod || '').trim();
    const entry = consolidatedEntryByRowIndex.get(r.rowIndex);
    const displayAmount = entry ? entry.consolidatedTotal : parseMoneyNumber(r.totalDue) ?? 0;

    return (
      <tr key={r.rowIndex} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
        <td className="px-3 py-2.5 text-center">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => {
              setSelectedRowIndices((prev) => {
                const next = new Set(prev);
                if (e.target.checked) next.add(r.rowIndex);
                else next.delete(r.rowIndex);
                return next;
              });
            }}
          />
        </td>
        <td className="px-3 py-2.5">
          <div className="font-mono font-semibold text-slate-900 dark:text-white">{r.accountNo}</div>
          <div className="text-[10.5px] text-slate-500">
            {r.soaId}
            {soaInfo?.site ? ` · ${soaInfo.site}` : ''}
          </div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium">
            {r.month} {r.year}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {entry?.isMultiMonth ? (
              <>
                {entry.arrearsStatus === 'missing_arrears' ? (
                  <>
                    <span
                      title={`${entry.allRows.length} separate monthly SOAs stacked into one payable (${formatPesoDisplay(entry.consolidatedTotal)})`}
                      className="inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300"
                    >
                      {entry.allRows.length} mos stacked
                    </span>
                    {entry.priorArrearTags.map((tag) => (
                      <span
                        key={tag.rowIndex}
                        title={`${tag.month} ${tag.year} (${formatPesoDisplay(tag.amount)}) stacked into ${r.month} ${r.year}`}
                        className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {tag.label} {formatPesoDisplay(tag.amount)}
                      </span>
                    ))}
                    <span
                      title={`${r.month} ${r.year} current bill (${formatPesoDisplay(entry.latestTotalDue)})`}
                      className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      + {formatShortMonthLabel(r.month, r.year, r.year)}{' '}
                      {formatPesoDisplay(entry.latestTotalDue)}
                    </span>
                  </>
                ) : (
                  <>
                    {entry.priorArrearTags.map((tag) => (
                      <span
                        key={tag.rowIndex}
                        title={
                          tag.matchedInLatestArrear
                            ? `${tag.month} ${tag.year} (${formatPesoDisplay(tag.amount)}) matched in ${r.month} encoded arrears`
                            : `${tag.month} ${tag.year} (${formatPesoDisplay(tag.amount)}) prior unpaid bill`
                        }
                        className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          tag.matchedInLatestArrear && entry.arrearsStatus === 'matched'
                            ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                            : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'
                        }`}
                      >
                        {tag.label} {formatPesoDisplay(tag.amount)}
                        {tag.matchedInLatestArrear && entry.arrearsStatus === 'matched' ? ' ✓' : ''}
                      </span>
                    ))}
                    {entry.arrearsStatus === 'variance' && (
                      <span
                        title={`Latest SOA encoded arrears (${formatPesoDisplay(entry.latestEncodedArrear)}) differs from backtracked prior month(s) (${formatPesoDisplay(entry.backtrackedPriorTotal)})`}
                        className="inline-block rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200"
                      >
                        Diff {entry.arrearsDelta > 0 ? '+' : ''}
                        {formatPesoDisplay(entry.arrearsDelta)}
                      </span>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                {coveredPeriods && (
                  <span className="inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                    {coveredPeriods}
                  </span>
                )}
                {arrearNum > 0 && (
                  <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                    Arrears {formatPesoDisplay(arrearNum)}
                  </span>
                )}
              </>
            )}
          </div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium text-slate-900 dark:text-white">{r.payee || '—'}</div>
          <div className="text-[11px] text-slate-500">{r.developer || '—'}</div>
        </td>
        <td className="px-3 py-2.5">
          <span
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
              urgent
                ? 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            {urgent && <AlertTriangle className="h-3 w-3" />}
            {effectiveDue ? formatDisplayDate(effectiveDue) : '—'}
          </span>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {cutoffDays > 0 && originalDue && (
              <span className="inline-block rounded bg-orange-100 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-orange-900 dark:bg-orange-900/50 dark:text-orange-200">
                -2d cutoff (Bill: {formatDisplayDate(originalDue)})
              </span>
            )}
            {gracePeriod && (
              <span className="inline-block rounded bg-emerald-100 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200">
                Grace: {formatDisplayDate(gracePeriod)}
              </span>
            )}
          </div>
        </td>
        <td className="px-3 py-2.5 text-right font-mono">
          <div className="font-bold text-slate-900 dark:text-white">
            {formatPesoDisplay(displayAmount)}
          </div>
          {(() => {
            const p = getPartialPaymentSummary(r, displayAmount);
            if (p.paidSoFar <= 0) return null;
            return (
              <div className="mt-0.5 space-y-0.5 text-[10.5px]">
                <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                  Paid {formatPesoDisplay(p.paidSoFar)}
                  {p.tranches.length > 0 ? ` (${p.tranches.length} tx)` : ''}
                </div>
                <div className="font-bold text-amber-700 dark:text-amber-300">
                  Bal {formatPesoDisplay(p.remainingBalance)}
                </div>
              </div>
            );
          })()}
        </td>
        <td className="px-3 py-2.5 text-center">
          <button
            type="button"
            onClick={() => setInspectRow(r)}
            className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
          >
            <Eye className="h-3 w-3" /> View SOA
          </button>
        </td>
        <td className="px-3 py-2.5 text-right">
          {canTagToPay ? (
            <button
              type="button"
              onClick={() => openMarkPaidModal([r])}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
            >
              <CheckCircle2 className="h-3 w-3" /> Mark Paid
            </button>
          ) : (
            <span className="text-[11px] text-slate-400">View only</span>
          )}
        </td>
      </tr>
    );
  };

  const renderForRfpRow = (r: OnlinePaymentRecord) => {
    const encoded = parseMoneyNumber(r.totalDue) ?? 0;
    const actual = getEffectivePaidPrincipal(r);
    const hasDiff = Math.abs(actual - encoded) > 0.009;
    const fb = getRowFeeBreakdown(r);
    const fees = fb.totalFees;
    const age = daysBetweenIso(r.paymentDate || '', todayIso);
    const sf = resolveRowSourceFund(r);
    const tranches = parsePartialPaymentTranches(
      r.partialPaymentsJson || r.cells?.['Partial Payments JSON']
    );

    return (
      <tr key={r.rowIndex} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
        <td className="px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono font-semibold">{r.accountNo}</span>
            {tranches.length > 1 && (
              <span
                title={tranches
                  .map(
                    (t, idx) =>
                      `#${idx + 1} (${t.paymentDate}): ${formatPesoDisplay(t.amount)}${
                        t.transactionFee + t.transferFee > 0
                          ? ` + ${formatPesoDisplay(t.transactionFee + t.transferFee)} fee`
                          : ''
                      }`
                  )
                  .join('\n')}
                className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 font-sans text-[9.5px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
              >
                {tranches.length} tranches
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500">
            {r.month} {r.year}
            {r.cells?.CoveredPeriods ? ` · ${r.cells.CoveredPeriods}` : ''}
          </div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium">{r.payee || '—'}</div>
          <div className="text-[11px] text-slate-500">{r.developer || '—'}</div>
        </td>
        <td className="px-3 py-2.5 text-right font-mono">
          <div>{formatPesoDisplay(actual)}</div>
          {hasDiff && (
            <div className="text-[10px] text-amber-700 dark:text-amber-300">
              SOA: {formatPesoDisplay(encoded)}
            </div>
          )}
        </td>
        <td
          className="px-3 py-2.5 text-right font-mono text-slate-600 dark:text-slate-400"
          title={
            [
              fb.txFee > 0 ? `Tx Fee: ${formatPesoDisplay(fb.txFee)}` : '',
              fb.trFee > 0 ? `Transfer Fee: ${formatPesoDisplay(fb.trFee)}` : '',
              ...fb.otherFeeDetails,
            ]
              .filter(Boolean)
              .join(' · ') || undefined
          }
        >
          {fees > 0 ? (
            <>
              <div>{formatPesoDisplay(fees)}</div>
              {fb.otherFees > 0 && (
                <div className="font-sans text-[10px] text-amber-700 dark:text-amber-300">
                  incl. {fb.otherFeeDetails.join(', ')}
                </div>
              )}
            </>
          ) : (
            '—'
          )}
        </td>
        <td className="px-3 py-2.5 text-right font-mono font-bold">
          {formatPesoDisplay(actual + fees)}
        </td>
        <td className="px-3 py-2.5">
          <div className="font-mono text-[11px]">
            {r.paymentDate ? formatDisplayDate(r.paymentDate) : '—'}
          </div>
          {age !== null && (
            <span
              className={`mt-0.5 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                age >= 7
                  ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                  : age >= 3
                  ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
              }`}
            >
              {age}d for RFP
            </span>
          )}
        </td>
        <td className="px-3 py-2.5 text-[11px]">
          {sf && (
            <span className="inline-block rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
              {sf}
            </span>
          )}
          <div className="mt-0.5 text-slate-500">
            {[r.paymentRef, r.paidBy].filter(Boolean).join(' · ') || '—'}
          </div>
          {r.paymentRemarks && (
            <div className="mt-0.5 text-[10px] italic text-amber-800 dark:text-amber-300">
              Note: {r.paymentRemarks}
            </div>
          )}
        </td>
      </tr>
    );
  };

  // Error / Revoked / Missing Token Screen
  if (!loading && error && !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-base font-bold text-slate-900 dark:text-white">
            Online Payment Desk — Access Restricted
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{error}</p>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const inspectSoa = inspectRow?.soaId ? data?.soaById[inspectRow.soaId.toLowerCase()] : undefined;
  const inspectCutoff = inspectRow ? getEffectivePayByDate(inspectRow) : null;

  const handleNotifDeepLink = useCallback(
    (deepLink: string) => {
      const dl = (deepLink || '').trim().toLowerCase();
      if (dl.startsWith('approvals') && isExecutiveHub) {
        setExecView('approvals');
        return;
      }
      if (dl.startsWith('gcash')) {
        if (isExecutiveHub) {
          setExecView('gcash');
          return;
        }
        if (canTabGcash) {
          setActiveTab('gcash');
          return;
        }
      }
      if (isExecutiveHub) {
        setExecView('desk');
      }
      if (dl.includes('for_rfp') && canTab2) {
        setActiveTab('for_rfp');
      } else if (dl.includes('liquidation_gl') && canTab3) {
        setActiveTab('liquidation_gl');
        if (dl.includes('critical')) {
          setLiqGlStatusFilter('__CRITICAL__');
        }
      } else if (dl.includes('to_pay') && canTab1) {
        setActiveTab('to_pay');
      }
    },
    [isExecutiveHub, canTab1, canTab2, canTab3]
  );

  const deskLossItems = useMemo<LossSoaDisplayItem[]>(() => {
    if (!data) return [];
    const opBySoaId = new Map(
      data.onlinePaymentRows
        .filter((op) => op.soaId)
        .map((op) => [op.soaId.trim().toLowerCase(), op])
    );
    return Object.values(data.soaById)
      .filter((s) => Boolean(s.isLoss) && (s.type || '').toLowerCase() !== 'cancelled')
      .map((s) => {
        const op = s.soaId ? opBySoaId.get(s.soaId.trim().toLowerCase()) : undefined;
        const amt = parseMoneyNumber(s.totalDue) ?? parseMoneyNumber(s.currentDue) ?? 0;
        return {
          soaId: s.soaId,
          rowIndex: s.rowIndex || 0,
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
  }, [data]);

  const deskEligibleNonBillSoas = useMemo<EligibleNonBillSoaItem[]>(() => {
    if (!data) return [];
    const opBySoaId = new Map(
      data.onlinePaymentRows
        .filter((op) => op.soaId)
        .map((op) => [op.soaId.trim().toLowerCase(), op])
    );
    return Object.values(data.soaById)
      .filter(
        (s) =>
          !s.isLoss &&
          (s.type || '').trim().toLowerCase() !== 'bills' &&
          (s.type || '').trim().toLowerCase() !== 'cancelled' &&
          !data.activeRfpSoaIds.has((s.soaId || '').toLowerCase())
      )
      .map((s) => {
        const op = s.soaId ? opBySoaId.get(s.soaId.trim().toLowerCase()) : undefined;
        return {
          soaId: s.soaId,
          rowIndex: s.rowIndex || 0,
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
  }, [data]);

  const deskTotalLossesAmount = useMemo(
    () => Math.round(deskLossItems.reduce((sum, l) => sum + l.amount, 0) * 100) / 100,
    [deskLossItems]
  );

  if (isExecutiveHub && data && execView !== 'desk') {
    return (
      <ExecutiveDeskHub
        appsScriptUrl={appsScriptUrl}
        token={token}
        picName={data.pic.picName}
        canApprovals={canApprovalsHub}
        view={execView}
        onSelectView={setExecView}
        onJumpToDeskTab={(targetTab) => {
          setActiveTab(targetTab);
          setExecView('desk');
        }}
        onOpenDeepLink={(dl) => handleNotifDeepLink(dl)}
        showMobileView={showMobileView}
        onSetLayoutMode={handleSetLayoutMode}
        deskBadges={{
          toPayCount: toPayRows.length,
          forRfpCount: forRfpRows.length,
          liqPendingCount: tab3Metrics.rfpAwaitingCount,
        }}
        kpiSummary={{
          toPayTotal: toPayTotals.visibleTotal,
          toPayCount: toPayRows.length,
          forRfpTotal: forRfpTotals.grandTotal,
          forRfpCount: forRfpRows.length,
          forLiqTotal: tab3Metrics.totalExposure,
          forLiqCount: tab3Metrics.rfpAwaitingCount,
          lossesTotal: deskTotalLossesAmount,
          lossesCount: deskLossItems.length,
        }}
      />
    );
  }

  return (
    <div
      className={
        isEmbedded
          ? 'bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100'
          : 'min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100'
      }
    >
      {/* Focused Header (Compact single-row app bar on mobile phones; desktop/switcher bar on wider screens) */}
      <header
        className={
          isEmbedded
            ? 'border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
            : 'sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95'
        }
      >
        {showMobileView && !isMobilePreviewFrame ? (
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {!isEmbedded && <PortalLogo className="h-7 w-7 shrink-0" />}
              <div className="min-w-0">
                <h1 className="truncate text-sm font-bold tracking-tight text-slate-900 dark:text-white">
                  Online Desk
                </h1>
                {data && (
                  <p className="truncate text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                    {data.pic.picName} ·{' '}
                    {isAccountingView
                      ? 'Accounting View'
                      : isReadOnly
                      ? 'View Only'
                      : data.pic.roleScope === 'desk_approvals_gcash'
                      ? 'Executive'
                      : data.pic.roleScope === 'online_payer'
                      ? 'Payer'
                      : data.pic.roleScope === 'liquidation_gl'
                      ? 'Liquidation/GL'
                      : 'Full'}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {!isEmbedded && !isAccountingView && token && (
                <NotificationBellDropdown
                  appsScriptUrl={appsScriptUrl}
                  identity={{ mode: 'desk', token }}
                  onOpenDeepLink={(dl) => handleNotifDeepLink(dl)}
                  compact
                />
              )}
              {!isEmbedded && <PWAInstallButton compact />}
              {isExecutiveHub && (
                <button
                  type="button"
                  onClick={() => setExecView('hub')}
                  aria-label="Back to Executive Hub"
                  title="Back to Executive Hub"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-blue-200 bg-blue-50 text-blue-700 active:scale-95 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <Home className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadWorkspace()}
                disabled={loading}
                aria-label="Refresh Online Desk"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 active:scale-95 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              {!isEmbedded && (
                <button
                  type="button"
                  onClick={toggleDarkMode}
                  aria-label="Toggle theme"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div
            className={`mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 sm:px-6 ${
              isEmbedded ? 'py-2.5' : 'py-3'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {!isEmbedded && <PortalLogo className="h-8 w-8" />}
              {isExperimental && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-200/80 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-400">
                  <Wallet className="h-4 w-4" />
                </div>
              )}
              <div>
                <h1 className="text-sm font-bold tracking-tight text-slate-900 dark:text-white sm:text-base">
                  Online Payment Desk
                </h1>
                {!isExperimental && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {isEmbedded
                      ? 'Integrated Main Portal View · Online Payments, Awaiting RFP & Fund Liquidation / GL Tracker'
                      : 'Utility Bills · Simplified PIC Workbench'}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {data && !isExperimental && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <span>{isEmbedded ? 'User' : 'PIC'}: {data.pic.picName}</span>
                  <span className="text-[10px] font-normal opacity-75">
                    ({isAccountingView ? 'Accounting View' : isReadOnly ? 'View Only' : data.pic.roleScope === 'desk_approvals_gcash' ? 'Executive' : data.pic.roleScope === 'online_payer' ? 'Payer' : data.pic.roleScope === 'liquidation_gl' ? 'Liquidation/GL' : 'Full'})
                  </span>
                </div>
              )}
              <div
                className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-700 dark:bg-slate-800/80"
                role="group"
                aria-label="Layout view mode"
              >
                <button
                  type="button"
                  onClick={() => handleSetLayoutMode('desktop')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    !showMobileView
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                  title="Desktop table layout"
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Desktop</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSetLayoutMode('mobile')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    showMobileView
                      ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-500'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                  title="Mobile touch layout"
                >
                  <Smartphone className="h-3.5 w-3.5" />
                  <span>Mobile</span>
                </button>
              </div>
              {!isEmbedded && !isAccountingView && token && (
                <NotificationBellDropdown
                  appsScriptUrl={appsScriptUrl}
                  identity={{ mode: 'desk', token }}
                  onOpenDeepLink={(dl) => handleNotifDeepLink(dl)}
                />
              )}
              {!isEmbedded && <PWAInstallButton compact />}
              {isExecutiveHub && (
                <button
                  type="button"
                  onClick={() => setExecView('hub')}
                  aria-label="Back to Executive Hub"
                  title="Back to Executive Hub"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <Home className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadWorkspace()}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              {!isEmbedded && (
                <button
                  type="button"
                  onClick={toggleDarkMode}
                  className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  aria-label="Toggle theme"
                >
                  {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Tab Navigation Bar (Desktop layout; only rendered once scope is resolved to avoid flashing hidden tabs) */}
        {!showMobileView && Boolean(effectiveScope) && (
          <div className="mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-4 sm:px-6">
            {canTab1 && (
              <button
                type="button"
                onClick={() => handleSelectDeskTab('to_pay')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'to_pay'
                    ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <CreditCard className="h-3.5 w-3.5" />
                1. To Pay Online
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
                  {toPayRows.length}
                </span>
              </button>
            )}
            {canTab2 && (
              <button
                type="button"
                onClick={() => handleSelectDeskTab('for_rfp')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'for_rfp'
                    ? 'border-amber-600 text-amber-800 dark:border-amber-400 dark:text-amber-300'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                2. For RFP
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
                  {forRfpRows.length}
                </span>
              </button>
            )}
            {canTab3 && (
              <button
                type="button"
                onClick={() => handleSelectDeskTab('liquidation_gl')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'liquidation_gl'
                    ? 'border-teal-600 text-teal-800 dark:border-teal-400 dark:text-teal-300'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <Landmark className="h-3.5 w-3.5" />
                {isAccountingView ? 'Fund Liquidation & GL Tracker' : '3. Fund Liquidation & GL Tracker'}
                <span className="rounded-full bg-teal-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-teal-900 dark:bg-teal-900/50 dark:text-teal-200">
                  {tab3Metrics.rfpAwaitingCount}
                </span>
              </button>
            )}
            {canTab4 && (
              <button
                type="button"
                onClick={() => handleSelectDeskTab('borrowed')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'borrowed'
                    ? 'border-purple-600 text-purple-800 dark:border-purple-400 dark:text-purple-300'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <HandCoins className="h-3.5 w-3.5" />
                4. Borrowed
                <span className="rounded-full bg-purple-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-purple-900 dark:bg-purple-900/50 dark:text-purple-200">
                  {(data?.borrowedRows || []).filter((b) => (b.status || '').toLowerCase() !== 'returned').length}
                </span>
              </button>
            )}
            {canTabLosses && (
              <button
                type="button"
                onClick={() => handleSelectDeskTab('losses')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'losses'
                    ? 'border-rose-600 text-rose-800 dark:border-rose-400 dark:text-rose-300'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                Losses
                <span className="rounded-full bg-rose-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-rose-900 dark:bg-rose-900/50 dark:text-rose-200">
                  {deskLossItems.length}
                </span>
              </button>
            )}
            {canTabGcash && (
              <button
                type="button"
                onClick={() => handleSelectDeskTab('gcash')}
                className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'gcash'
                    ? 'border-sky-600 text-sky-800 dark:border-sky-400 dark:text-sky-300'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <Wallet className="h-3.5 w-3.5" />
                5. GCash
                <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-900/50 dark:text-sky-200">
                  View
                </span>
              </button>
            )}
          </div>
        )}
      </header>

      {showMobileView ? (
        <div className={isMobilePreviewFrame ? 'mx-auto max-w-[1440px] px-4 py-4 sm:px-6' : ''}>
          {toast && (
            <div
              className={`mx-auto mb-3 flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs font-medium ${
                isMobilePreviewFrame ? 'max-w-[420px]' : 'mx-3 mt-3'
              } ${
                toast.tone === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                  : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
              }`}
            >
              <span>{toast.text}</span>
              <button type="button" onClick={() => setToast(null)} className="ml-3 opacity-70 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <OnlineDeskMobileView
            isPreviewFrame={isMobilePreviewFrame}
            isEmbedded={isEmbedded}
            isReadOnly={effectiveReadOnly}
            isAccountingView={isAccountingView}
            loading={loading}
            activeTab={activeTab}
            onSelectTab={handleSelectDeskTab}
            canTab1={canTab1}
            canTagToPay={canTagToPay}
            canTab2={canTab2}
            canTab3={canTab3}
            canTagLiquidation={canTagLiquidation}
            canTab4={canTab4}
            canTagBorrowed={canTagBorrowed}
            canTabLosses={canTabLosses}
            canManageLosses={canManageLosses}
            lossItems={deskLossItems}
            eligibleNonBillSoas={deskEligibleNonBillSoas}
            canTabGcash={canTabGcash}
            data={data}
            todayIso={todayIso}
            onRefresh={() => void loadWorkspace()}
            onBackToHub={isExecutiveHub ? () => setExecView('hub') : undefined}
            search={search}
            onSearchChange={setSearch}
            devFilter={devFilter}
            onDevFilterChange={setDevFilter}
            developers={developers}
            sourceFundFilter={sourceFundFilter}
            onSourceFundFilterChange={setSourceFundFilter}
            allSourceFunds={allSourceFunds}
            toPayGroupDue={toPayGroupDue}
            onToggleToPayGroupDue={setToPayGroupDue}
            toPayGroupPayee={toPayGroupPayee}
            onToggleToPayGroupPayee={setToPayGroupPayee}
            forRfpGroupPaid={forRfpGroupPaid}
            onToggleForRfpGroupPaid={setForRfpGroupPaid}
            forRfpGroupPayee={forRfpGroupPayee}
            onToggleForRfpGroupPayee={setForRfpGroupPayee}
            toPayRows={toPayRows}
            toPayGroups={toPayGroups}
            toPayTotals={toPayTotals}
            selectedRowIndices={selectedRowIndices}
            onToggleRowSelect={(rowIndex, checked) => {
              setSelectedRowIndices((prev) => {
                const next = new Set(prev);
                if (checked) next.add(rowIndex);
                else next.delete(rowIndex);
                return next;
              });
            }}
            onToggleRowsBatchSelect={(rowIndices, checked) => {
              setSelectedRowIndices((prev) => {
                const next = new Set(prev);
                rowIndices.forEach((idx) => {
                  if (checked) next.add(idx);
                  else next.delete(idx);
                });
                return next;
              });
            }}
            onClearRowSelection={() => setSelectedRowIndices(new Set())}
            consolidatedEntryByRowIndex={consolidatedEntryByRowIndex}
            getEffectivePayByDate={getEffectivePayByDate}
            onInspectRow={(row) => setInspectRow(row)}
            onOpenMarkPaidModal={openMarkPaidModal}
            forRfpRows={forRfpRows}
            forRfpGroups={forRfpGroups}
            forRfpTotals={forRfpTotals}
            getRowFeeBreakdown={getRowFeeBreakdown}
            getEffectivePaidPrincipal={getEffectivePaidPrincipal}
            resolveRowSourceFund={resolveRowSourceFund}
            daysBetweenIso={daysBetweenIso}
            liqStatusFilter={liqStatusFilter}
            onLiqStatusFilterChange={handleLiqStatusFilterChange}
            liqSortMode={liqSortMode}
            onLiqSortModeChange={setLiqSortMode}
            liqGlStatusFilter={liqGlStatusFilter}
            onLiqGlStatusFilterChange={setLiqGlStatusFilter}
            liqGlStatusOptions={liqGlStatusOptions}
            liqCriticalCount={liqCriticalCount}
            liqGroupExpected={liqGroupExpected}
            onToggleLiqGroupExpected={setLiqGroupExpected}
            liqExpectedDateGroups={liqExpectedDateGroups}
            onExportLiquidationCsv={
              isEmbedded || isAccountingView ? handleExportLiquidationCsv : undefined
            }
            filteredRfpGroups={filteredRfpGroups}
            selectablePendingRfpGroups={selectablePendingRfpGroups}
            selectedRfpKeys={selectedRfpKeys}
            onToggleRfpSelect={(groupKey, checked) => {
              setSelectedRfpKeys((prev) => {
                const next = new Set(prev);
                if (checked) next.add(groupKey);
                else next.delete(groupKey);
                return next;
              });
            }}
            onClearRfpSelection={() => setSelectedRfpKeys(new Set())}
            tab3Metrics={tab3Metrics}
            tab3SelectionTotals={tab3SelectionTotals}
            replenishmentByKey={replenishmentByKey}
            rfpSourceFundMap={rfpSourceFundMap}
            getGlTimelineForGroup={getGlTimelineForGroup}
            onOpenAllGlHistory={() => {
              setGlHistoryFocusRfp(null);
              setShowGlHistoryModal(true);
            }}
            onOpenRfpGlHistory={openRfpGlHistory}
            onOpenLogGlModal={(g) => {
              setGlModalGroup(g);
              setGlDateChecked(todayIso);
              setGlMilestoneDate(todayIso);
              setGlStatusPreset(GL_STATUS_PRESETS[0]);
              setGlStatusCustom('');
            }}
            onOpenTagReplenishedModal={(groups) => {
              setRepModalGroups(groups);
              setRepDateReceived(todayIso);
              setRepRemarks('');
            }}
            onRevertReplenished={handleRequestRevertReplenished}
            appsScriptUrl={appsScriptUrl}
            deskToken={isEmbedded ? undefined : token}
            actorName={data?.pic.picName || portalMode?.currentUserName || 'PIC'}
            onShowNotice={(text, tone) => setToast({ text, tone: tone || 'success' })}
          />
        </div>
      ) : (
      <main className="mx-auto max-w-[1440px] space-y-4 px-4 py-5 sm:px-6">
        {toast && (
          <div
            className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs font-medium ${
              toast.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-3 opacity-70 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Shared Search, Filter & Checkbox Group-By Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onPaste={(e) => {
                  const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                  if (normalized) {
                    e.preventDefault();
                    setSearch(normalized);
                  }
                }}
                title={SMART_SEARCH_TOOLTIP}
                placeholder="Search account, payee, RFP, or smart query (<100, overdue)…"
                className="w-60 rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <select
              value={devFilter}
              onChange={(e) => setDevFilter(e.target.value)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Developers</option>
              {developers.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            {(activeTab === 'for_rfp' || activeTab === 'liquidation_gl') && (
              <select
                value={sourceFundFilter}
                onChange={(e) => setSourceFundFilter(e.target.value)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="ALL">All Source Funds</option>
                {allSourceFunds.map((sf) => (
                  <option key={sf} value={sf}>
                    {sf}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'to_pay' && (
              <>
                <div className="inline-flex items-center gap-2.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800">
                  <span className="font-semibold text-slate-500">Group by:</span>
                  <label className="inline-flex cursor-pointer items-center gap-1 font-medium">
                    <input
                      type="checkbox"
                      checked={toPayGroupDue}
                      onChange={(e) => setToPayGroupDue(e.target.checked)}
                    />
                    Due Date
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1 font-medium">
                    <input
                      type="checkbox"
                      checked={toPayGroupPayee}
                      onChange={(e) => setToPayGroupPayee(e.target.checked)}
                    />
                    Payee
                  </label>
                </div>
                {(toPayGroupDue || toPayGroupPayee) && toPayGroups.length > 0 && (
                  <div className="inline-flex rounded-md border border-slate-200 bg-white text-xs dark:border-slate-700 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => handleCollapseAllGroups(toPayGroups)}
                      className="rounded-l-md px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Collapse All
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExpandAllGroups(toPayGroups)}
                      className="rounded-r-md border-l border-slate-200 px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Expand All
                    </button>
                  </div>
                )}
                {canTagToPay && selectedRowIndices.size > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      openMarkPaidModal(toPayRows.filter((r) => selectedRowIndices.has(r.rowIndex)))
                    }
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Mark Selected Paid ({toPayTotals.selectedCount} · {formatPesoDisplay(toPayTotals.selectedTotal)})
                  </button>
                )}
                {isEmbedded && (
                  <button
                    type="button"
                    onClick={handleExportToPayCsv}
                    disabled={toPayRows.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </button>
                )}
              </>
            )}

            {activeTab === 'for_rfp' && (
              <>
                <div className="inline-flex items-center gap-2.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800">
                  <span className="font-semibold text-slate-500">Group by:</span>
                  <label className="inline-flex cursor-pointer items-center gap-1 font-medium">
                    <input
                      type="checkbox"
                      checked={forRfpGroupPaid}
                      onChange={(e) => setForRfpGroupPaid(e.target.checked)}
                    />
                    Date Paid
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1 font-medium">
                    <input
                      type="checkbox"
                      checked={forRfpGroupPayee}
                      onChange={(e) => setForRfpGroupPayee(e.target.checked)}
                    />
                    Payee
                  </label>
                </div>
                {(forRfpGroupPaid || forRfpGroupPayee) && forRfpGroups.length > 0 && (
                  <div className="inline-flex rounded-md border border-slate-200 bg-white text-xs dark:border-slate-700 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => handleCollapseAllGroups(forRfpGroups)}
                      className="rounded-l-md px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Collapse All
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExpandAllGroups(forRfpGroups)}
                      className="rounded-r-md border-l border-slate-200 px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Expand All
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleExportForRfpCsv}
                  disabled={forRfpRows.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </button>
              </>
            )}

            {activeTab === 'liquidation_gl' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setGlHistoryFocusRfp(null);
                    setShowGlHistoryModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50/80 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200 dark:hover:bg-indigo-900/60"
                  title="View all historical GL_Tracker entries across pending, replenished, and archived RFPs"
                >
                  <History className="h-3.5 w-3.5" />
                  Historical GL Entries
                  <span className="rounded-full bg-indigo-100 px-1.5 py-0.2 font-mono text-[10.5px] font-bold text-indigo-800 dark:bg-indigo-900/70 dark:text-indigo-200">
                    {data?.glTrackerRows?.length ?? 0}
                  </span>
                </button>
                {(isEmbedded || isAccountingView) && (
                  <button
                    type="button"
                    onClick={handleExportLiquidationCsv}
                    disabled={filteredRfpGroups.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </button>
                )}
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={liqGroupExpected}
                    onChange={(e) => setLiqGroupExpected(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  Group by Expected Date
                </label>
                {filteredRfpGroups.length > 0 && (
                  <div className="inline-flex rounded-md border border-slate-200 bg-white text-xs dark:border-slate-700 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setExpandedLiqExpectedKeys(new Set());
                        setExpandedRfpKeys(new Set());
                      }}
                      className="rounded-l-md px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Collapse All
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (liqGroupExpected) {
                          setExpandedLiqExpectedKeys(
                            new Set(liqExpectedDateGroups.map((grp) => grp.key))
                          );
                        } else {
                          setExpandedRfpKeys(new Set(filteredRfpGroups.map((g) => g.groupKey)));
                        }
                      }}
                      className="rounded-r-md border-l border-slate-200 px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Expand All
                    </button>
                  </div>
                )}
                {canTagLiquidation && selectedRfpKeys.size > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const picked = selectablePendingRfpGroups.filter((g) =>
                        selectedRfpKeys.has(g.groupKey)
                      );
                      if (picked.length > 0) {
                        setRepModalGroups(picked);
                        setRepDateReceived(todayIso);
                        setRepRemarks('');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Tag Selected Replenished ({tab3SelectionTotals.selectedCount} ·{' '}
                    {formatPesoDisplay(tab3SelectionTotals.selectedTotal)})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setLiqGlStatusFilter((prev) =>
                      prev === '__CRITICAL__' ? 'ALL' : '__CRITICAL__'
                    )
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    liqGlStatusFilter === '__CRITICAL__'
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : liqCriticalCount > 0
                        ? 'border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                  title="Filter Critical GL flags: Returned, Cancelled, Not Submitted, or No GL Status"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Critical
                  <span
                    className={`rounded-full px-1.5 py-0.2 font-mono text-[10.5px] font-bold ${
                      liqGlStatusFilter === '__CRITICAL__'
                        ? 'bg-white/20 text-white'
                        : 'bg-rose-200/80 text-rose-900 dark:bg-rose-900/70 dark:text-rose-100'
                    }`}
                  >
                    {liqCriticalCount}
                  </span>
                </button>
                <select
                  value={liqGlStatusFilter}
                  onChange={(e) => setLiqGlStatusFilter(e.target.value)}
                  aria-label="Filter by GL Status"
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="ALL">All GL Statuses</option>
                  <option value="__CRITICAL__">Critical Only ({liqCriticalCount})</option>
                  <option value="__NO_GL__">No GL Status</option>
                  {liqGlStatusOptions.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
                {!isAccountingView && (
                  <>
                    <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                      {(['pending', 'replenished', 'all'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => handleLiqStatusFilterChange(st)}
                          className={`rounded px-2.5 py-1 font-semibold capitalize ${
                            liqStatusFilter === st
                              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                    {liqStatusFilter !== 'pending' && (
                      <select
                        value={liqSortMode}
                        onChange={(e) =>
                          setLiqSortMode(e.target.value as 'expected_asc' | 'date_received_desc')
                        }
                        aria-label="Sort replenished items"
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <option value="date_received_desc">Sort: Date Received (Latest)</option>
                        <option value="expected_asc">Sort: Expected Date</option>
                      </select>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* ==================== TAB 1: TO PAY ONLINE ==================== */}
        {activeTab === 'to_pay' && canTab1 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-xs text-indigo-950 dark:border-indigo-800/60 dark:bg-indigo-950/30 dark:text-indigo-200">
              <div className="font-mono font-bold">
                Total To Pay: {formatPesoDisplay(toPayTotals.visibleTotal)}{' '}
                <span className="font-sans font-normal opacity-80">
                  ({toPayRows.length} bill{toPayRows.length === 1 ? '' : 's'})
                </span>
              </div>
              <div className="font-mono font-bold text-emerald-800 dark:text-emerald-300">
                Selected: {formatPesoDisplay(toPayTotals.selectedTotal)}{' '}
                <span className="font-sans font-normal opacity-80">
                  ({toPayTotals.selectedCount} bill{toPayTotals.selectedCount === 1 ? '' : 's'})
                </span>
              </div>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                <tr>
                  <th className="w-9 px-3 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={toPayRows.length > 0 && selectedRowIndices.size === toPayRows.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedRowIndices(new Set(toPayRows.map((r) => r.rowIndex)));
                        } else {
                          setSelectedRowIndices(new Set());
                        }
                      }}
                    />
                  </th>
                  <th className="px-3 py-2.5 text-left">Account No</th>
                  <th className="px-3 py-2.5 text-left">Period &amp; Arrears</th>
                  <th className="px-3 py-2.5 text-left">Payee &amp; Developer</th>
                  <th className="px-3 py-2.5 text-left">Pay-By / Cutoff &amp; Grace</th>
                  <th className="px-3 py-2.5 text-right">Amount Due</th>
                  <th className="px-3 py-2.5 text-center">Details &amp; Scan</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {toPayRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      {loading ? 'Loading bills to pay online…' : 'All queued online bills are paid!'}
                    </td>
                  </tr>
                ) : !toPayGroupDue && !toPayGroupPayee ? (
                  toPayRows.map(renderToPayRow)
                ) : (
                  toPayGroups.map((grp) => {
                    const isCollapsed = collapsedGroups.has(grp.key);
                    const grpRows = grp.rows || grp.subGroups?.flatMap((s) => s.rows) || [];
                    const allGrpSelected =
                      grpRows.length > 0 && grpRows.every((x) => selectedRowIndices.has(x.rowIndex));

                    return (
                      <Fragment key={grp.key}>
                        <tr className="bg-slate-100/90 dark:bg-slate-800/80">
                          <td className="px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={allGrpSelected}
                              onChange={(e) => {
                                setSelectedRowIndices((prev) => {
                                  const next = new Set(prev);
                                  grpRows.forEach((x) => {
                                    if (e.target.checked) next.add(x.rowIndex);
                                    else next.delete(x.rowIndex);
                                  });
                                  return next;
                                });
                              }}
                            />
                          </td>
                          <td colSpan={7} className="px-3 py-2">
                            <button
                              type="button"
                              onClick={() => toggleGroupCollapse(grp.key)}
                              className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                            >
                              <div className="flex items-center gap-2">
                                {isCollapsed ? (
                                  <ChevronRight className="h-4 w-4 text-slate-500" />
                                ) : (
                                  <ChevronDown className="h-4 w-4 text-slate-500" />
                                )}
                                <span
                                  className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                                    grp.isUrgent
                                      ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                                      : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200'
                                  }`}
                                >
                                  {grp.label}
                                </span>
                                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                  {grp.count} bill{grp.count === 1 ? '' : 's'}
                                </span>
                              </div>
                              <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                                {formatPesoDisplay(grp.total)}
                              </span>
                            </button>
                          </td>
                        </tr>

                        {!isCollapsed && grp.rows && grp.rows.map(renderToPayRow)}

                        {!isCollapsed &&
                          grp.subGroups &&
                          grp.subGroups.map((sub) => {
                            const subCollapsed = collapsedGroups.has(sub.key);
                            const allSubSelected = sub.rows.every((x) =>
                              selectedRowIndices.has(x.rowIndex)
                            );
                            return (
                              <Fragment key={sub.key}>
                                <tr className="bg-indigo-50/40 dark:bg-indigo-950/20">
                                  <td className="px-3 py-1.5 text-center">
                                    <input
                                      type="checkbox"
                                      checked={allSubSelected}
                                      onChange={(e) => {
                                        setSelectedRowIndices((prev) => {
                                          const next = new Set(prev);
                                          sub.rows.forEach((x) => {
                                            if (e.target.checked) next.add(x.rowIndex);
                                            else next.delete(x.rowIndex);
                                          });
                                          return next;
                                        });
                                      }}
                                    />
                                  </td>
                                  <td colSpan={7} className="px-3 py-1.5">
                                    <button
                                      type="button"
                                      onClick={() => toggleGroupCollapse(sub.key)}
                                      className="flex w-full items-center justify-between text-left"
                                    >
                                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-indigo-900 dark:text-indigo-200">
                                        {subCollapsed ? (
                                          <ChevronRight className="h-3.5 w-3.5" />
                                        ) : (
                                          <ChevronDown className="h-3.5 w-3.5" />
                                        )}
                                        Payee: {sub.label}{' '}
                                        <span className="font-normal text-slate-500">
                                          ({sub.rows.length})
                                        </span>
                                      </span>
                                      <span className="font-mono text-[11px] font-semibold text-indigo-800 dark:text-indigo-300">
                                        Subtotal: {formatPesoDisplay(sub.total)}
                                      </span>
                                    </button>
                                  </td>
                                </tr>
                                {!subCollapsed && sub.rows.map(renderToPayRow)}
                              </Fragment>
                            );
                          })}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          </div>
        )}

        {/* ==================== TAB 2: FOR RFP ==================== */}
        {activeTab === 'for_rfp' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <div>
                <strong>For RFP (Left-Behind Payment Check):</strong> Bills already tagged{' '}
                <strong>Paid Online</strong> that have <strong>no active RFP yet</strong> in{' '}
                <code>RFP_Request</code>.
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono font-bold">
                <span className="font-normal opacity-85">
                  Principal: {formatPesoDisplay(forRfpTotals.principal)} + Fees:{' '}
                  {formatPesoDisplay(forRfpTotals.fees)}
                </span>
                <span>
                  Total For RFP: {formatPesoDisplay(forRfpTotals.grandTotal)} ({forRfpRows.length} bills)
                </span>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Account &amp; Period</th>
                    <th className="px-3 py-2.5 text-left">Payee / Dev</th>
                    <th className="px-3 py-2.5 text-right">Actual Paid</th>
                    <th className="px-3 py-2.5 text-right">Fees (Tx + Tr)</th>
                    <th className="px-3 py-2.5 text-right">Total Paid</th>
                    <th className="px-3 py-2.5 text-left">Date Paid &amp; Age</th>
                    <th className="px-3 py-2.5 text-left">Source Fund / Ref / PIC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {forRfpRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        Zero left-behind bills — every paid online SOA already has an active RFP!
                      </td>
                    </tr>
                  ) : !forRfpGroupPaid && !forRfpGroupPayee ? (
                    forRfpRows.map(renderForRfpRow)
                  ) : (
                    forRfpGroups.map((grp) => {
                      const isCollapsed = collapsedGroups.has(grp.key);
                      return (
                        <Fragment key={grp.key}>
                          <tr className="bg-amber-50/90 dark:bg-amber-950/40">
                            <td colSpan={7} className="px-3 py-2">
                              <button
                                type="button"
                                onClick={() => toggleGroupCollapse(grp.key)}
                                className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                              >
                                <div className="flex items-center gap-2">
                                  {isCollapsed ? (
                                    <ChevronRight className="h-4 w-4 text-amber-800" />
                                  ) : (
                                    <ChevronDown className="h-4 w-4 text-amber-800" />
                                  )}
                                  <span className="rounded bg-amber-200/80 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-950 dark:bg-amber-900/60 dark:text-amber-200">
                                    {grp.label}
                                  </span>
                                  <span className="text-[11px] font-medium text-amber-900 dark:text-amber-300">
                                    {grp.count} bill{grp.count === 1 ? '' : 's'}
                                  </span>
                                </div>
                                <span className="font-mono text-xs font-bold text-amber-950 dark:text-amber-100">
                                  {formatPesoDisplay(grp.total)}
                                </span>
                              </button>
                            </td>
                          </tr>

                          {!isCollapsed && grp.rows && grp.rows.map(renderForRfpRow)}

                          {!isCollapsed &&
                            grp.subGroups &&
                            grp.subGroups.map((sub) => {
                              const subCollapsed = collapsedGroups.has(sub.key);
                              return (
                                <Fragment key={sub.key}>
                                  <tr className="bg-slate-50/90 dark:bg-slate-800/50">
                                    <td colSpan={7} className="px-4 py-1.5">
                                      <button
                                        type="button"
                                        onClick={() => toggleGroupCollapse(sub.key)}
                                        className="flex w-full items-center justify-between text-left"
                                      >
                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 dark:text-slate-200">
                                          {subCollapsed ? (
                                            <ChevronRight className="h-3.5 w-3.5" />
                                          ) : (
                                            <ChevronDown className="h-3.5 w-3.5" />
                                          )}
                                          Payee: {sub.label}{' '}
                                          <span className="font-normal text-slate-500">
                                            ({sub.rows.length})
                                          </span>
                                        </span>
                                        <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                          Subtotal: {formatPesoDisplay(sub.total)}
                                        </span>
                                      </button>
                                    </td>
                                  </tr>
                                  {!subCollapsed && sub.rows.map(renderForRfpRow)}
                                </Fragment>
                              );
                            })}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: FUND LIQUIDATION & GL_TRACKER ==================== */}
        {activeTab === 'liquidation_gl' && canTab3 && (
          <div className="space-y-4">
            {/* Revolving Fund Exposure & Aging Strip */}
            <div className={`grid grid-cols-1 gap-3 ${isAccountingView ? 'md:grid-cols-2' : 'md:grid-cols-4'}`}>
              {!isAccountingView && (
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    For RFP (Paid, No RFP Yet)
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-amber-700 dark:text-amber-300">
                    {formatPesoDisplay(tab3Metrics.paidNoRfpTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500">{forRfpRows.length} bill(s)</div>
                </div>
              )}
              {!isAccountingView && (
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    RFP Created (Awaiting Credit)
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-indigo-700 dark:text-indigo-300">
                    {formatPesoDisplay(tab3Metrics.rfpAwaitingTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500">{tab3Metrics.rfpAwaitingCount} RFP(s)</div>
                </div>
              )}
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5 dark:border-teal-800/60 dark:bg-teal-950/30">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-300">
                  Total Unreplenished Exposure
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-teal-900 dark:text-teal-200">
                  {formatPesoDisplay(tab3Metrics.totalExposure)}
                </div>
                <div className="text-[11px] text-teal-700 dark:text-teal-400">Revolving fund cash out</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Pending RFP Aging Buckets
                </div>
                <div className="mt-1.5 grid grid-cols-4 gap-1 text-center font-mono text-[10.5px]">
                  <div className="rounded bg-emerald-50 py-1 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    <div className="font-bold">{tab3Metrics.buckets.d0_3.count}</div>
                    <div>0–3d</div>
                  </div>
                  <div className="rounded bg-sky-50 py-1 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                    <div className="font-bold">{tab3Metrics.buckets.d4_7.count}</div>
                    <div>4–7d</div>
                  </div>
                  <div className="rounded bg-amber-50 py-1 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    <div className="font-bold">{tab3Metrics.buckets.d8_14.count}</div>
                    <div>8–14d</div>
                  </div>
                  <div className="rounded bg-rose-50 py-1 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200">
                    <div className="font-bold">{tab3Metrics.buckets.d15p.count}</div>
                    <div>15d+</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Filtered & Selected Totals Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/60 px-4 py-2.5 text-xs text-teal-950 dark:border-teal-800/60 dark:bg-teal-950/30 dark:text-teal-200">
              <div className="font-mono font-bold">
                Filtered RFPs Total: {formatPesoDisplay(tab3SelectionTotals.filteredTotal)}{' '}
                <span className="font-sans font-normal opacity-80">
                  ({filteredRfpGroups.length} RFP{filteredRfpGroups.length === 1 ? '' : 's'})
                </span>
              </div>
              {canTagLiquidation && (
                <div className="font-mono font-bold text-teal-800 dark:text-teal-300">
                  Selected: {formatPesoDisplay(tab3SelectionTotals.selectedTotal)}{' '}
                  <span className="font-sans font-normal opacity-80">
                    ({tab3SelectionTotals.selectedCount} RFP{tab3SelectionTotals.selectedCount === 1 ? '' : 's'})
                  </span>
                </div>
              )}
            </div>

            {/* Online RFPs & GL_Tracker Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="w-9 px-2 py-2.5 text-center">
                      {canTagLiquidation && (
                        <input
                          type="checkbox"
                          title={
                            liqGroupExpected
                              ? 'Select all pending RFPs in currently expanded groups'
                              : 'Select all visible pending RFPs'
                          }
                          disabled={visibleSelectablePendingRfpGroups.length === 0}
                          checked={
                            visibleSelectablePendingRfpGroups.length > 0 &&
                            visibleSelectablePendingRfpGroups.every((g) =>
                              selectedRfpKeys.has(g.groupKey)
                            )
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedRfpKeys(
                                new Set(visibleSelectablePendingRfpGroups.map((g) => g.groupKey))
                              );
                            } else {
                              setSelectedRfpKeys(new Set());
                            }
                          }}
                        />
                      )}
                    </th>
                    <th className="w-8 px-1 py-2.5" />
                    <th className="px-3 py-2.5 text-left">Expected Date &amp; Age</th>
                    <th className="px-3 py-2.5 text-left">RFP Key &amp; Source Fund</th>
                    <th className="px-3 py-2.5 text-right">RFP Amount</th>
                    <th className="px-3 py-2.5 text-left">Latest GL Status</th>
                    <th className="px-3 py-2.5 text-left">Replenishment</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRfpGroups.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                        No Online RFPs match the current filter.
                      </td>
                    </tr>
                  ) : (() => {
                    const renderRfpGroupRow = (g: RfpBatchGroup) => {
                      const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
                      const isReplenished = Boolean(
                        rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus))
                      );
                      const glList = getGlTimelineForGroup(g);
                      const latestGl = glList.length > 0 ? glList[glList.length - 1] : null;
                      const rfpAge = daysBetweenIso(g.rfpDate, todayIso);
                      const overdueDays =
                        !isReplenished && g.expectedEbanking
                          ? daysBetweenIso(g.expectedEbanking, todayIso)
                          : null;
                      const daysSinceCheck = latestGl
                        ? daysBetweenIso(latestGl.dateChecked || latestGl.glDate, todayIso)
                        : null;
                      const isExpanded = expandedRfpKeys.has(g.groupKey);
                      const resolvedSf =
                        rfpSourceFundMap[normalizeGlRfpKey(g.groupKey)] ||
                        rfpSourceFundMap[g.groupKey.toLowerCase()] ||
                        '';

                      return (
                        <Fragment key={g.groupKey}>
                          <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="px-2 py-2.5 text-center">
                              {canTagLiquidation && !isReplenished && (
                                <input
                                  type="checkbox"
                                  checked={selectedRfpKeys.has(g.groupKey)}
                                  onChange={(e) => {
                                    setSelectedRfpKeys((prev) => {
                                      const next = new Set(prev);
                                      if (e.target.checked) next.add(g.groupKey);
                                      else next.delete(g.groupKey);
                                      return next;
                                    });
                                  }}
                                />
                              )}
                            </td>
                            <td className="px-1 py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRfpKeys((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(g.groupKey)) next.delete(g.groupKey);
                                    else next.add(g.groupKey);
                                    return next;
                                  })
                                }
                                className="rounded p-1 text-slate-400 hover:text-slate-700"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-mono text-[11px] font-semibold text-slate-900 dark:text-white">
                                {g.expectedEbanking ? formatDisplayDate(g.expectedEbanking) : '—'}
                              </div>
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {rfpAge !== null && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                    {rfpAge}d old
                                  </span>
                                )}
                                {overdueDays !== null && overdueDays > 0 && (
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-800 dark:bg-rose-900/50 dark:text-rose-200">
                                    +{overdueDays}d overdue
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-mono font-bold text-slate-900 dark:text-white">
                                {g.groupKey}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                <span>
                                  {g.rfpDate ? formatDisplayDate(g.rfpDate) : '—'} · {g.accountCount}{' '}
                                  bill{g.accountCount === 1 ? '' : 's'}
                                </span>
                                {resolvedSf && (
                                  <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                                    {resolvedSf}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold">
                              {formatPesoDisplay(g.totalAmount)}
                            </td>
                            <td className="px-3 py-2.5">
                              {(() => {
                                const glFlag = classifyGlStatusFlag(latestGl?.glStatus);
                                if (latestGl) {
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => openRfpGlHistory(g)}
                                      className="group text-left"
                                      title={`View all ${glList.length} historical GL entr${glList.length === 1 ? 'y' : 'ies'} for ${g.groupKey}`}
                                    >
                                      <div className="flex flex-wrap items-center gap-1">
                                        {glFlag.isCritical && (
                                          <span className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-white">
                                            <AlertTriangle className="h-2.5 w-2.5" />
                                            Critical
                                          </span>
                                        )}
                                        <span
                                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                                            glFlag.isCritical
                                              ? 'border-rose-300 bg-rose-50 text-rose-800 group-hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
                                              : 'border-indigo-200 bg-indigo-50 text-indigo-800 group-hover:border-indigo-300 group-hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200 dark:group-hover:bg-indigo-900/60'
                                          }`}
                                        >
                                          {latestGl.glStatus}
                                          {glList.length > 1 && (
                                            <span
                                              className={`rounded px-1 font-mono text-[9.5px] font-bold ${
                                                glFlag.isCritical
                                                  ? 'bg-rose-200/70 text-rose-900 dark:bg-rose-900/80 dark:text-rose-100'
                                                  : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/80 dark:text-indigo-200'
                                              }`}
                                            >
                                              {glList.length}
                                            </span>
                                          )}
                                        </span>
                                      </div>
                                      <div className="mt-0.5 text-[10.5px] text-slate-500">
                                        GL: {latestGl.glDate ? formatDisplayDate(latestGl.glDate) : '—'}
                                        {daysSinceCheck !== null ? ` · checked ${daysSinceCheck}d ago` : ''}
                                      </div>
                                    </button>
                                  );
                                }
                                return (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10.5px] font-bold text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                                    <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                                    Critical · No GL Status
                                  </span>
                                );
                              })()}
                            </td>
                            <td className="px-3 py-2.5">
                              {isReplenished ? (
                                <div>
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
                                    <CheckCircle2 className="h-3 w-3" /> Replenished
                                  </span>
                                  <div className="mt-0.5 font-mono text-[10.5px] text-slate-500">
                                    {rep?.dateReplenished ? formatDisplayDate(rep.dateReplenished) : ''}
                                  </div>
                                  {rep?.syncSource && (
                                    <div
                                      className="mt-0.5 max-w-[165px] truncate text-[10px] text-slate-500 dark:text-slate-400"
                                      title={`Tagged by: ${rep.syncSource}${rep.remarks ? ` · ${rep.remarks}` : ''}`}
                                    >
                                      by {rep.syncSource}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-semibold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
                                  For Replenishment
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openRfpGlHistory(g)}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/70 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-200"
                                  title={`View Historical GL Entries specific to ${g.groupKey}`}
                                >
                                  <History className="h-3 w-3" />
                                  History
                                  {glList.length > 0 && (
                                    <span className="rounded bg-slate-100 px-1 font-mono text-[10px] font-bold text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                      {glList.length}
                                    </span>
                                  )}
                                </button>
                                {canTagLiquidation && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setGlModalGroup(g);
                                        setGlDateChecked(todayIso);
                                        setGlMilestoneDate(todayIso);
                                        setGlStatusPreset(GL_STATUS_PRESETS[0]);
                                        setGlStatusCustom('');
                                      }}
                                      className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                                    >
                                      <Plus className="h-3 w-3" /> Log GL
                                    </button>
                                    {!isReplenished ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setRepModalGroups([g]);
                                          setRepDateReceived(todayIso);
                                          setRepRemarks('');
                                        }}
                                        className="inline-flex items-center gap-1 rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700"
                                      >
                                        <CheckCircle2 className="h-3 w-3" /> Tag Replenished
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={submitting}
                                        onClick={() => handleRequestRevertReplenished(g)}
                                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200 dark:hover:bg-rose-900/60"
                                        title="Untag Replenished and revert back to For Replenishment"
                                      >
                                        <Undo2 className="h-3 w-3" /> Untag
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                              <td colSpan={8} className="px-5 py-4">
                                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                                        GL_Tracker Milestone Timeline ({glList.length})
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => openRfpGlHistory(g)}
                                        className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                                      >
                                        <History className="h-3 w-3" /> Open Full History
                                      </button>
                                    </div>
                                    {glList.length === 0 ? (
                                      <p className="mt-2 text-xs text-slate-500">
                                        No GL milestones logged yet. Click &quot;+ Log GL&quot; to record the first accounting status.
                                      </p>
                                    ) : (
                                      <ol className="mt-2.5 space-y-2 border-l-2 border-indigo-200 pl-3 dark:border-indigo-800">
                                        {glList.map((gl, idx) => {
                                          const prevGl = idx > 0 ? glList[idx - 1] : null;
                                          const stageDays = prevGl
                                            ? daysBetweenIso(
                                                prevGl.glDate || prevGl.dateChecked,
                                                gl.glDate || gl.dateChecked
                                              )
                                            : daysBetweenIso(g.rfpDate, gl.glDate || gl.dateChecked);
                                          return (
                                            <li key={`${gl.rfpKey}-${idx}`} className="text-xs">
                                              <div className="flex flex-wrap items-center gap-2">
                                                <span className="font-semibold text-slate-900 dark:text-white">
                                                  {gl.glStatus}
                                                </span>
                                                {stageDays !== null && (
                                                  <span
                                                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                                      stageDays >= 5
                                                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                                                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                                    }`}
                                                  >
                                                    +{stageDays}d from {idx === 0 ? 'RFP' : 'prev stage'}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="text-[11px] text-slate-500">
                                                GL Date: {gl.glDate ? formatDisplayDate(gl.glDate) : '—'} · Checked:{' '}
                                                {gl.dateChecked ? formatDisplayDate(gl.dateChecked) : '—'}
                                                {gl.encodedBy ? ` · by ${gl.encodedBy}` : ''}
                                              </div>
                                            </li>
                                          );
                                        })}
                                      </ol>
                                    )}
                                  </div>

                                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                                      Covered SOAs ({g.rows.length})
                                    </div>
                                    <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                                      {g.rows.map((r) => (
                                        <div
                                          key={r.rowIndex}
                                          className="flex items-center justify-between py-1.5 text-xs"
                                        >
                                          <div>
                                            <span className="font-mono font-semibold">{r.accountNo}</span>{' '}
                                            <span className="text-slate-500">
                                              · {r.month} {r.year} · {r.biller}
                                            </span>
                                          </div>
                                          <span className="font-mono font-semibold">
                                            {formatPesoDisplay(r.rfpAmount)}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    };

                    if (!liqGroupExpected) {
                      return filteredRfpGroups.map(renderRfpGroupRow);
                    }

                    return liqExpectedDateGroups.map((grp) => {
                      const isGrpExpanded = expandedLiqExpectedKeys.has(grp.key);
                      return (
                        <Fragment key={grp.key}>
                          <tr
                            onClick={() =>
                              setExpandedLiqExpectedKeys((prev) => {
                                const next = new Set(prev);
                                if (next.has(grp.key)) next.delete(grp.key);
                                else next.add(grp.key);
                                return next;
                              })
                            }
                            className="cursor-pointer bg-teal-50/80 hover:bg-teal-100/70 dark:bg-teal-950/40 dark:hover:bg-teal-950/60"
                          >
                            <td colSpan={8} className="px-3 py-2">
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex items-center gap-2">
                                  {isGrpExpanded ? (
                                    <ChevronDown className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                                  ) : (
                                    <ChevronRight className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                                  )}
                                  <span className="font-mono text-xs font-bold text-teal-950 dark:text-teal-100">
                                    {grp.label}
                                  </span>
                                  <span className="rounded-full bg-teal-200/70 px-2 py-0.5 font-mono text-[10.5px] font-bold text-teal-900 dark:bg-teal-900/70 dark:text-teal-200">
                                    {grp.count} RFP{grp.count === 1 ? '' : 's'}
                                  </span>
                                </div>
                                <span className="font-mono text-xs font-bold tabular-nums text-teal-950 dark:text-teal-100">
                                  {formatPesoDisplay(grp.total)}
                                </span>
                              </div>
                            </td>
                          </tr>
                          {isGrpExpanded && grp.rows.map(renderRfpGroupRow)}
                        </Fragment>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== TAB 4: BORROWED ==================== */}
        {activeTab === 'borrowed' && canTab4 && (
          <OnlineBorrowedPanel
            rows={data?.borrowedRows || []}
            appsScriptUrl={appsScriptUrl}
            token={isEmbedded ? undefined : token}
            actorName={data?.pic.picName || portalMode?.currentUserName || 'PIC'}
            syncing={loading}
            canEdit={canTagBorrowed}
            onChanged={loadWorkspace}
            onNotice={(text, tone) => setToast({ text, tone: tone || 'success' })}
          />
        )}

        {/* ==================== TAB 4b: LOSSES ==================== */}
        {activeTab === 'losses' && canTabLosses && (
          <OnlineLossesPanel
            mode={isEmbedded ? 'portal' : 'desk'}
            appsScriptUrl={appsScriptUrl}
            dbConfig={
              isEmbedded
                ? {
                    mode: 'apps_script',
                    appsScriptUrl,
                    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
                    usersSheetName: 'Users',
                  }
                : undefined
            }
            deskToken={isEmbedded ? undefined : token}
            actorUsername={
              isEmbedded
                ? portalMode?.actorUsername || portalMode?.currentUserName || 'User'
                : data?.pic.picName || 'PIC'
            }
            canManage={canManageLosses}
            losses={deskLossItems}
            eligibleNonBillSoas={deskEligibleNonBillSoas}
            syncing={loading}
            onChanged={loadWorkspace}
            onNotice={(text, tone) => setToast({ text, tone: tone || 'success' })}
          />
        )}

        {/* ==================== TAB 5: GCASH (VIEW ONLY · ALL SCOPE) ==================== */}
        {activeTab === 'gcash' && canTabGcash && (
          <GcashLedgerView
            appsScriptUrl={appsScriptUrl}
            mode="desk"
            deskToken={token}
            canManage={false}
          />
        )}
      </main>
      )}

      {/* ==================== SPLIT SOA DETAILS + ATTACHMENT PREVIEW MODAL ==================== */}
      {inspectRow && (
        <div
          className={`fixed inset-0 z-50 flex justify-center bg-slate-950/70 backdrop-blur-[2px] ${
            showMobileView
              ? isMobilePreviewFrame
                ? 'items-center p-3'
                : 'items-end p-0'
              : 'items-center p-4'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectRow(null);
          }}
        >
          {showMobileView ? (
            <div
              className={`flex w-full flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 ${
                isMobilePreviewFrame
                  ? 'h-[82vh] max-w-[420px] rounded-2xl'
                  : 'h-[92dvh] rounded-t-2xl border-x-0 border-b-0'
              }`}
            >
              <div className="flex justify-center pt-2 pb-1">
                <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
              </div>

              <div className="flex items-start justify-between gap-2 border-b border-slate-200 px-3.5 pt-1 pb-2.5 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="truncate font-mono text-sm font-bold text-slate-900 dark:text-white">
                    {inspectRow.accountNo}
                  </div>
                  <p className="truncate text-[11px] text-slate-500">
                    {inspectRow.month} {inspectRow.year} · {inspectRow.payee} ({inspectRow.developer})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectRow(null)}
                  aria-label="Close SOA viewer"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Mobile 2-Tab Switcher: SOA Details vs Bill Scan */}
              <div className="grid grid-cols-2 gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60">
                <button
                  type="button"
                  onClick={() => setInspectMobileTab('details')}
                  className={`h-9 rounded-lg text-xs font-semibold transition-colors ${
                    inspectMobileTab === 'details'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  SOA Details
                </button>
                <button
                  type="button"
                  onClick={() => setInspectMobileTab('scan')}
                  className={`h-9 rounded-lg text-xs font-semibold transition-colors ${
                    inspectMobileTab === 'scan'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  Bill Scan {inspectRow.link ? '· Ready' : '· None'}
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {inspectMobileTab === 'details' ? (
                  <div className="space-y-2.5 p-3.5 text-xs">
                    {/* Prominent Amount Banner */}
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 dark:border-indigo-800/60 dark:bg-indigo-950/40">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10.5px] font-bold uppercase tracking-wide text-indigo-800 dark:text-indigo-300">
                          Total Due (Encoded)
                        </span>
                        <span className="font-mono text-base font-extrabold text-indigo-900 dark:text-indigo-200">
                          {formatPesoDisplay(inspectRow.totalDue)}
                        </span>
                      </div>
                      <div className="mt-2 space-y-1 border-t border-indigo-200/70 pt-2 text-[11px] dark:border-indigo-800/60">
                        <div className="flex justify-between">
                          <span className="text-slate-600 dark:text-slate-400">Arrear / Prev Balance</span>
                          <span className="font-mono font-semibold">
                            {inspectSoa?.arrear ? formatPesoDisplay(inspectSoa.arrear) : '₱0.00'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600 dark:text-slate-400">Current Due</span>
                          <span className="font-mono font-semibold">
                            {inspectSoa?.currentDue ? formatPesoDisplay(inspectSoa.currentDue) : '—'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600 dark:text-slate-400">Amount On/Before Due</span>
                          <span className="font-mono font-semibold">
                            {inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue
                              ? formatPesoDisplay(inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue)
                              : '—'}
                          </span>
                        </div>
                        {(() => {
                          const bm = classifyBeforeAfterDueMode({
                            currentDue: inspectSoa?.currentDue,
                            arrear: inspectSoa?.arrear,
                            amountBeforeDue: inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue,
                            totalDue: inspectRow.totalDue || inspectSoa?.totalDue,
                          });
                          if (bm.mode === 'standard') return null;
                          return (
                            <div
                              className={`mt-1.5 rounded-md border px-2 py-1 text-[10.5px] font-semibold ${
                                bm.mode === 'early_discount'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                                  : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                              }`}
                            >
                              {bm.label}
                            </div>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Late-Payment Cutoff Notice when prior month is already paid / in RFP */}
                    {(() => {
                      const prevPeriod = getPreviousBillingPeriod(inspectRow.year, inspectRow.month, 1);
                      if (!prevPeriod || !data) return null;
                      const normAcct = normalizeAccountKey(inspectRow.accountNo);
                      const prevPaidOp = (data.onlinePaymentRows || []).find(
                        (op) =>
                          op.rowIndex !== inspectRow.rowIndex &&
                          !isMovedToChequeStatus(op.status) &&
                          isOnlinePaymentRecordPaid(op) &&
                          normalizeAccountKey(op.accountNo) === normAcct &&
                          normalizeYearValue(op.year) === prevPeriod.year &&
                          normalizeMonthName(op.month).toLowerCase() === prevPeriod.month.toLowerCase()
                      );
                      if (!prevPaidOp) return null;
                      const prevAmt = prevPaidOp.actualAmountPaid || prevPaidOp.totalDue;
                      return (
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 text-[11px] text-emerald-950 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200">
                          <div className="font-semibold">
                            ✓ Prior Month Already Paid ({prevPeriod.month} {prevPeriod.year})
                          </div>
                          <p className="mt-0.5 text-[10.5px] opacity-90">
                            {formatPesoDisplay(prevAmt)} was already paid online
                            {prevPaidOp.paymentDate ? ` on ${formatDisplayDate(prevPaidOp.paymentDate)}` : ''}. If the PDF scan prints an unpaid arrear from {prevPeriod.month}, pay {inspectRow.month} current charges only.
                          </p>
                        </div>
                      );
                    })()}

                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                        Dates &amp; Cutoff
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-[11.5px]">
                        <div>
                          <dt className="text-[10px] text-slate-500">Pay-By Date</dt>
                          <dd className="font-mono font-bold text-rose-700 dark:text-rose-300">
                            {inspectCutoff?.effectiveDue ? formatDisplayDate(inspectCutoff.effectiveDue) : '—'}
                            {inspectCutoff && inspectCutoff.cutoffDays > 0 && (
                              <span className="ml-1 rounded bg-orange-100 px-1 py-0.2 text-[9px] text-orange-900">
                                -2d
                              </span>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] text-slate-500">Bill Due Date</dt>
                          <dd className="font-mono">
                            {inspectCutoff?.originalDue ? formatDisplayDate(inspectCutoff.originalDue) : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] text-slate-500">Cycle From</dt>
                          <dd className="font-mono">
                            {inspectSoa?.dateFrom ? formatDisplayDate(inspectSoa.dateFrom) : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] text-slate-500">Cycle To</dt>
                          <dd className="font-mono">
                            {inspectSoa?.dateTo ? formatDisplayDate(inspectSoa.dateTo) : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] text-slate-500">Grace Period</dt>
                          <dd className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                            {inspectSoa?.gracePeriod ? formatDisplayDate(inspectSoa.gracePeriod) : 'None'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] text-slate-500">Consumption</dt>
                          <dd className="font-mono">{inspectSoa?.consumption || '—'}</dd>
                        </div>
                      </dl>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                        Bill Identity
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-[11.5px]">
                        <div>
                          <dt className="text-[10px] text-slate-500">SOA ID</dt>
                          <dd className="break-all font-mono font-semibold">{inspectRow.soaId || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[10px] text-slate-500">Type</dt>
                          <dd className="font-semibold">{inspectSoa?.type || inspectRow.type || 'Bills'}</dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-[10px] text-slate-500">Developer / Site</dt>
                          <dd className="font-semibold">
                            {[inspectRow.developer, inspectSoa?.site].filter(Boolean).join(' · ') || '—'}
                          </dd>
                        </div>
                        {inspectRow.cells?.CoveredPeriods && (
                          <div className="col-span-2">
                            <dt className="text-[10px] text-slate-500">Covered Periods</dt>
                            <dd className="font-semibold text-indigo-700 dark:text-indigo-300">
                              {inspectRow.cells.CoveredPeriods}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full min-h-[320px] flex-col bg-slate-100/70 p-2.5 dark:bg-slate-950">
                    {inspectRow.link ? (
                      <ScannedBillViewer
                        link={inspectRow.link}
                        title={`${inspectRow.accountNo} · ${inspectRow.month} ${inspectRow.year}`}
                        subtitle={`${inspectRow.payee} — ${formatPesoDisplay(inspectRow.totalDue)}`}
                      />
                    ) : (
                      <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
                        No attachment link recorded for this SOA.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Mobile Sticky Bottom Actions */}
              <div className="flex items-center gap-2 border-t border-slate-200 bg-white px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900">
                {inspectRow.link ? (
                  <a
                    href={inspectRow.link}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open Scan
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => setInspectRow(null)}
                    className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    Close
                  </button>
                )}
                {canTagToPay && isRowQueuedToPay(inspectRow) ? (
                  <button
                    type="button"
                    onClick={() => openMarkPaidModal([inspectRow])}
                    className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Mark Paid
                  </button>
                ) : (
                  inspectRow.link && (
                    <button
                      type="button"
                      onClick={() => setInspectRow(null)}
                      className="h-11 flex-1 rounded-xl bg-slate-900 px-3 text-xs font-bold text-white dark:bg-slate-700"
                    >
                      Done
                    </button>
                  )
                )}
              </div>
            </div>
          ) : (
            <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Encoded SOA Details &amp; Attachment — {inspectRow.accountNo}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {inspectRow.month} {inspectRow.year} · {inspectRow.payee} ({inspectRow.developer})
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {inspectRow.link && (
                    <a
                      href={inspectRow.link}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Open Scan
                    </a>
                  )}
                  {canTagToPay && isRowQueuedToPay(inspectRow) && (
                    <button
                      type="button"
                      onClick={() => openMarkPaidModal([inspectRow])}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Mark Paid Online
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectRow(null)}
                    className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-200 overflow-hidden lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
                <div className="overflow-y-auto p-4 lg:col-span-5">
                  <div className="space-y-3 text-xs">
                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                      <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
                        Bill Identity
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                        <div>
                          <dt className="text-[10.5px] text-slate-500">SOA ID</dt>
                          <dd className="font-mono font-semibold">{inspectRow.soaId || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Account No</dt>
                          <dd className="font-mono font-semibold">{inspectRow.accountNo || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Payee / Biller</dt>
                          <dd className="font-semibold">{inspectRow.payee || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Developer / Site</dt>
                          <dd className="font-semibold">
                            {[inspectRow.developer, inspectSoa?.site].filter(Boolean).join(' · ') || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Billing Period</dt>
                          <dd className="font-semibold">
                            {inspectRow.month} {inspectRow.year}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Type</dt>
                          <dd className="font-semibold">{inspectSoa?.type || inspectRow.type || 'Bills'}</dd>
                        </div>
                        {inspectRow.cells?.CoveredPeriods && (
                          <div className="col-span-2">
                            <dt className="text-[10.5px] text-slate-500">Covered Periods (Multi-Month)</dt>
                            <dd className="font-semibold text-indigo-700 dark:text-indigo-300">
                              {inspectRow.cells.CoveredPeriods}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                      <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
                        Dates, Cutoff &amp; Consumption
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Cycle From</dt>
                          <dd className="font-mono">
                            {inspectSoa?.dateFrom ? formatDisplayDate(inspectSoa.dateFrom) : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Cycle To</dt>
                          <dd className="font-mono">
                            {inspectSoa?.dateTo ? formatDisplayDate(inspectSoa.dateTo) : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Effective Pay-By Date</dt>
                          <dd className="font-mono font-bold text-rose-700 dark:text-rose-300">
                            {inspectCutoff?.effectiveDue ? formatDisplayDate(inspectCutoff.effectiveDue) : '—'}
                            {inspectCutoff && inspectCutoff.cutoffDays > 0 && (
                              <span className="ml-1 rounded bg-orange-100 px-1 py-0.2 text-[9.5px] text-orange-900">
                                -2d cutoff
                              </span>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Printed Bill Due Date</dt>
                          <dd className="font-mono">
                            {inspectCutoff?.originalDue ? formatDisplayDate(inspectCutoff.originalDue) : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Grace Period</dt>
                          <dd className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                            {inspectSoa?.gracePeriod ? formatDisplayDate(inspectSoa.gracePeriod) : 'None'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10.5px] text-slate-500">Consumption</dt>
                          <dd className="font-mono">{inspectSoa?.consumption || '—'}</dd>
                        </div>
                      </dl>
                    </div>

                    <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-800/60 dark:bg-indigo-950/30">
                      <div className="text-[10.5px] font-bold uppercase tracking-wide text-indigo-800 dark:text-indigo-300">
                        Encoded Amounts
                      </div>
                      <dl className="mt-2 space-y-1.5">
                        <div className="flex justify-between">
                          <dt className="text-slate-600 dark:text-slate-400">Arrear / Previous Balance</dt>
                          <dd className="font-mono font-semibold">
                            {inspectSoa?.arrear ? formatPesoDisplay(inspectSoa.arrear) : '₱0.00'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-600 dark:text-slate-400">Current Due</dt>
                          <dd className="font-mono font-semibold">
                            {inspectSoa?.currentDue ? formatPesoDisplay(inspectSoa.currentDue) : '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-600 dark:text-slate-400">Amount Before Due</dt>
                          <dd className="font-mono font-semibold">
                            {inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue
                              ? formatPesoDisplay(inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue)
                              : '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between border-t border-indigo-200 pt-1.5 text-sm font-bold dark:border-indigo-800">
                          <dt>Total Due (Encoded)</dt>
                          <dd className="font-mono text-indigo-900 dark:text-indigo-200">
                            {formatPesoDisplay(inspectRow.totalDue)}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                </div>

                <div className="min-h-0 overflow-auto bg-slate-100/60 p-3 lg:col-span-7 dark:bg-slate-950">
                  {inspectRow.link ? (
                    <ScannedBillViewer
                      link={inspectRow.link}
                      title={`${inspectRow.accountNo} · ${inspectRow.month} ${inspectRow.year}`}
                      subtitle={`${inspectRow.payee} — ${formatPesoDisplay(inspectRow.totalDue)}`}
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-slate-500">
                      No attachment link recorded for this SOA.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== MARK PAID ONLINE MODAL ==================== */}
      {markPaidEntries && (
        <div
          className={`fixed inset-0 z-50 flex justify-center bg-slate-950/60 backdrop-blur-[2px] ${
            showMobileView
              ? isMobilePreviewFrame
                ? 'items-center p-3'
                : 'items-end p-0'
              : 'items-center p-4'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setMarkPaidEntries(null);
          }}
        >
          <form
            onSubmit={handleConfirmMarkPaid}
            className={
              showMobileView
                ? `flex w-full flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 ${
                    isMobilePreviewFrame
                      ? 'max-h-[82vh] max-w-[420px] rounded-2xl'
                      : 'max-h-[90dvh] rounded-t-2xl border-x-0 border-b-0'
                  }`
                : 'max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900'
            }
          >
            {showMobileView && (
              <div className="flex justify-center pt-2 pb-1">
                <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
              </div>
            )}

            <div
              className={
                showMobileView
                  ? 'flex items-center justify-between border-b border-slate-200 px-4 pt-1 pb-2.5 dark:border-slate-800'
                  : 'flex items-center justify-between'
              }
            >
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Mark Paid Online (
                  {consolidateMultiMonth ? markPaidEntries.length : markPaidFlatRows.length} bill
                  {(consolidateMultiMonth ? markPaidEntries.length : markPaidFlatRows.length) === 1
                    ? ''
                    : 's'}
                  )
                </h3>
                {showMobileView && (
                  <p className="text-[11px] text-slate-500">Verify actual amount &amp; payment details</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setMarkPaidEntries(null)}
                aria-label="Close Mark Paid Online"
                className={
                  showMobileView
                    ? 'flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : ''
                }
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className={showMobileView ? 'min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3' : ''}>
              {/* Multi-Month Arrears Consolidation Toggle (works for single or multi-account batches) */}
              {markPaidMultiMonthEntries.length > 0 && (
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-violet-200 bg-violet-50/70 p-3 text-xs text-violet-950 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200">
                  <input
                    type="checkbox"
                    checked={consolidateMultiMonth}
                    onChange={(e) => setConsolidateMultiMonth(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <div>
                    <div className="font-bold">
                      Consolidate {markPaidMultiMonthEntries.length} multi-month account
                      {markPaidMultiMonthEntries.length === 1 ? '' : 's'} into Latest SOA
                    </div>
                    <div className="mt-0.5 text-[11px] opacity-85">
                      Tags latest month as <strong>Paid Online</strong> with <code>CoveredPeriods</code>{' '}
                      and tags {markPaidOlderRowCount} older stacked month
                      {markPaidOlderRowCount === 1 ? '' : 's'} as{' '}
                      <strong>Paid Online (Consolidated)</strong> (blank paid amount so totals never double-count).
                    </div>
                  </div>
                </label>
              )}

              {/* Single-Bill Full vs Partial Payment Toggle + Prior Tranches */}
              {isSinglePartialCapable && singlePartialTarget && singlePartialSummary && (
                <div className="mt-3 space-y-2 rounded-xl border border-sky-200 bg-sky-50/60 p-3 text-xs dark:border-sky-800/70 dark:bg-sky-950/30">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10.5px] font-bold uppercase tracking-wide text-sky-900 dark:text-sky-200">
                      Payment Mode
                    </span>
                    <div className="inline-flex rounded-lg border border-sky-200 bg-white p-0.5 dark:border-sky-800 dark:bg-slate-900">
                      <button
                        type="button"
                        onClick={() => {
                          setMarkPaidMode('full');
                          const rem =
                            singlePartialSummary.paidSoFar > 0
                              ? singlePartialSummary.remainingBalance
                              : singlePartialTarget.consolidatedTotal;
                          setActualAmountsByRow((prev) => ({
                            ...prev,
                            [singlePartialTarget.latestRow.rowIndex]:
                              rem > 0 ? rem.toFixed(2) : '',
                          }));
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                          markPaidMode === 'full'
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                        }`}
                      >
                        {singlePartialSummary.paidSoFar > 0 ? 'Final Balance' : 'Full Payment'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMarkPaidMode('partial');
                          setActualAmountsByRow((prev) => ({
                            ...prev,
                            [singlePartialTarget.latestRow.rowIndex]: '',
                          }));
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                          markPaidMode === 'partial'
                            ? 'bg-amber-600 text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                        }`}
                      >
                        Partial Payment
                      </button>
                    </div>
                  </div>

                  {markPaidMode === 'partial' && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-semibold text-slate-500">Quick fill:</span>
                      {[
                        { label: '₱10,000', val: Math.min(10000, singlePartialSummary.remainingBalance) },
                        { label: '₱25,000', val: Math.min(25000, singlePartialSummary.remainingBalance) },
                        { label: '50%', val: Math.round((singlePartialSummary.remainingBalance / 2) * 100) / 100 },
                      ]
                        .filter((p) => p.val > 0 && p.val < singlePartialSummary.remainingBalance - 0.01)
                        .map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              setActualAmountsByRow((prev) => ({
                                ...prev,
                                [singlePartialTarget.latestRow.rowIndex]: preset.val.toFixed(2),
                              }))
                            }
                            className="rounded-md border border-amber-300 bg-white px-2 py-0.5 font-mono text-[10.5px] font-semibold text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-300"
                          >
                            {preset.label}
                          </button>
                        ))}
                    </div>
                  )}

                  {(() => {
                    const thisAmt =
                      parseMoneyNumber(
                        actualAmountsByRow[singlePartialTarget.latestRow.rowIndex] || ''
                      ) ?? 0;
                    const afterPaid =
                      Math.round((singlePartialSummary.paidSoFar + thisAmt) * 100) / 100;
                    const remAfter = Math.max(
                      0,
                      Math.round((singlePartialTarget.consolidatedTotal - afterPaid) * 100) / 100
                    );
                    return (
                      <div className="grid grid-cols-3 gap-2 rounded-lg border border-sky-200/70 bg-white/90 px-2.5 py-2 font-mono text-[11px] dark:border-sky-800/50 dark:bg-slate-900/70">
                        <div>
                          <div className="font-sans text-[9.5px] font-semibold uppercase text-slate-400">
                            Payable
                          </div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {formatPesoDisplay(singlePartialTarget.consolidatedTotal)}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[9.5px] font-semibold uppercase text-emerald-600">
                            Paid So Far
                          </div>
                          <div className="font-bold text-emerald-700 dark:text-emerald-400">
                            {formatPesoDisplay(singlePartialSummary.paidSoFar)}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[9.5px] font-semibold uppercase text-amber-600">
                            Rem. After
                          </div>
                          <div className="font-bold text-amber-700 dark:text-amber-300">
                            {formatPesoDisplay(remAfter)}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {singlePartialSummary.tranches.length > 0 && (
                    <div className="space-y-1 border-t border-sky-200/70 pt-2 dark:border-sky-800/50">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                        Previous Tranches ({singlePartialSummary.tranches.length})
                      </div>
                      {singlePartialSummary.tranches.map((tr, idx) => (
                        <div
                          key={tr.id || idx}
                          className="flex items-center justify-between gap-2 rounded bg-white/80 px-2 py-1 font-mono text-[10.5px] dark:bg-slate-900/60"
                        >
                          <span className="truncate text-slate-600 dark:text-slate-300">
                            #{idx + 1} · {formatDisplayDate(tr.paymentDate)} · {tr.sourceFund || 'Online'}
                            {tr.paymentRef ? ` · ${tr.paymentRef}` : ''}
                          </span>
                          <span className="shrink-0 font-semibold text-emerald-700 dark:text-emerald-400">
                            {formatPesoDisplay(tr.amount)}
                            {tr.transactionFee + tr.transferFee > 0
                              ? ` (+${formatPesoDisplay(tr.transactionFee + tr.transferFee)} fee)`
                              : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Actual Amount Paid Section */}
              <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
                <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
                  {isSinglePartialCapable && markPaidMode === 'partial'
                    ? 'Partial Tranche Principal Amount (Excl. Add-On Fees)'
                    : 'Actual Principal Paid (Excl. Add-On Fees)'}
                </div>
                {consolidateMultiMonth
                  ? markPaidEntries.map((entry) => {
                      const r = entry.latestRow;
                      const curVal = actualAmountsByRow[r.rowIndex] ?? '';
                      const curNum = parseMoneyNumber(curVal) ?? 0;
                      const diff = curNum - entry.consolidatedTotal;
                      return (
                        <div
                          key={entry.key}
                          className={
                            showMobileView
                              ? 'space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900'
                              : 'flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900'
                          }
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="truncate font-mono font-semibold">{r.accountNo}</div>
                                <div className="text-[10.5px] text-slate-500">
                                  {r.month} {r.year} ·{' '}
                                  {entry.isMultiMonth
                                    ? entry.arrearsStatus === 'matched'
                                      ? `Latest SOA ${formatPesoDisplay(entry.latestTotalDue)} (incl. arrears ✓)`
                                      : entry.arrearsStatus === 'missing_arrears'
                                        ? `${entry.allRows.length} mos stacked · ${formatShortMonthLabel(r.month, r.year, r.year)} ${formatPesoDisplay(entry.latestTotalDue)} + Prior ${formatPesoDisplay(entry.backtrackedPriorTotal)}`
                                        : `Latest SOA ${formatPesoDisplay(entry.latestTotalDue)} (Arr. diff ${entry.arrearsDelta > 0 ? '+' : ''}${formatPesoDisplay(entry.arrearsDelta)})`
                                    : `Encoded: ${formatPesoDisplay(entry.latestTotalDue)}`}
                                </div>
                              </div>
                              {showMobileView && Math.abs(diff) > 0.009 && (
                                <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                                  {diff > 0 ? '+' : ''}
                                  {diff.toFixed(2)}
                                </span>
                              )}
                            </div>
                            {entry.isMultiMonth && entry.priorArrearTags.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {entry.arrearsStatus === 'missing_arrears' ? (
                                  <>
                                    <span className="inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                                      {entry.allRows.length} mos stacked
                                    </span>
                                    {entry.priorArrearTags.map((tag) => (
                                      <span
                                        key={tag.rowIndex}
                                        className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                      >
                                        {tag.label} {formatPesoDisplay(tag.amount)}
                                      </span>
                                    ))}
                                    <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                      + {formatShortMonthLabel(r.month, r.year, r.year)}{' '}
                                      {formatPesoDisplay(entry.latestTotalDue)}
                                    </span>
                                  </>
                                ) : (
                                  entry.priorArrearTags.map((tag) => (
                                    <span
                                      key={tag.rowIndex}
                                      className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                        tag.matchedInLatestArrear && entry.arrearsStatus === 'matched'
                                          ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                                          : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'
                                      }`}
                                    >
                                      {tag.label} {formatPesoDisplay(tag.amount)}
                                      {tag.matchedInLatestArrear && entry.arrearsStatus === 'matched'
                                        ? ' ✓'
                                        : ''}
                                    </span>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {!showMobileView && Math.abs(diff) > 0.009 && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                                {diff > 0 ? '+' : ''}
                                {diff.toFixed(2)}
                              </span>
                            )}
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={curVal}
                              onChange={(e) =>
                                setActualAmountsByRow((prev) => ({
                                  ...prev,
                                  [r.rowIndex]: e.target.value,
                                }))
                              }
                              required
                              className={
                                showMobileView
                                  ? 'h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-right font-mono text-sm font-bold dark:border-slate-700 dark:bg-slate-800'
                                  : 'w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs font-semibold dark:border-slate-700 dark:bg-slate-800'
                              }
                            />
                          </div>
                        </div>
                      );
                    })
                  : markPaidFlatRows.map((r) => {
                      const encoded = parseMoneyNumber(r.totalDue) ?? 0;
                      const curVal = actualAmountsByRow[r.rowIndex] ?? '';
                      const curNum = parseMoneyNumber(curVal) ?? 0;
                      const diff = curNum - encoded;
                      return (
                        <div
                          key={r.rowIndex}
                          className={
                            showMobileView
                              ? 'space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900'
                              : 'flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900'
                          }
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate font-mono font-semibold">{r.accountNo}</div>
                              <div className="text-[10.5px] text-slate-500">
                                {r.month} {r.year} · Encoded: {formatPesoDisplay(encoded)}
                              </div>
                            </div>
                            {showMobileView && Math.abs(diff) > 0.009 && (
                              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                                {diff > 0 ? '+' : ''}
                                {diff.toFixed(2)}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {!showMobileView && Math.abs(diff) > 0.009 && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                                {diff > 0 ? '+' : ''}
                                {diff.toFixed(2)}
                              </span>
                            )}
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={curVal}
                              onChange={(e) =>
                                setActualAmountsByRow((prev) => ({
                                  ...prev,
                                  [r.rowIndex]: e.target.value,
                                }))
                              }
                              required
                              className={
                                showMobileView
                                  ? 'h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-right font-mono text-sm font-bold dark:border-slate-700 dark:bg-slate-800'
                                  : 'w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs font-semibold dark:border-slate-700 dark:bg-slate-800'
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
              </div>

              {/* Unexplained Discrepancy Reason (shown when Actual != Encoded) */}
              {hasUnexplainedDiscrepancy && (
                <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-700 dark:bg-amber-950/40">
                  <label className="block font-bold text-amber-950 dark:text-amber-200">
                    Discrepancy Reason (Actual Paid ≠ Encoded SOA — Required)
                  </label>
                  <input
                    type="text"
                    value={discrepancyReason}
                    onChange={(e) => setDiscrepancyReason(e.target.value)}
                    placeholder="e.g., Biller adjusted bill / credit applied / rounding"
                    required
                    className={
                      showMobileView
                        ? 'mt-1.5 h-10 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs text-slate-900 dark:border-amber-700 dark:bg-slate-900 dark:text-white'
                        : 'mt-1.5 w-full rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-amber-700 dark:bg-slate-900 dark:text-white'
                    }
                  />
                </div>
              )}

              {/* Add-On Fees (Auto-Creates Separate SOA Entry) */}
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-700 dark:bg-slate-800/40">
                <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Add-On Fees (Auto-Creates Separate SOA for RFP)
                </div>
                <div
                  className={
                    showMobileView
                      ? 'mt-2 grid grid-cols-1 gap-2'
                      : 'mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2'
                  }
                >
                  {DESK_ADDON_FEE_TYPES.map((ft) => {
                    const st = addOnFeeChecks[ft] || { enabled: false, amount: '' };
                    return (
                      <div
                        key={ft}
                        className={
                          showMobileView
                            ? 'flex min-h-[40px] items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900'
                            : 'flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900'
                        }
                      >
                        <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                          <input
                            type="checkbox"
                            checked={st.enabled}
                            onChange={(e) =>
                              setAddOnFeeChecks((prev) => ({
                                ...prev,
                                [ft]: { ...st, enabled: e.target.checked },
                              }))
                            }
                            className="h-4 w-4"
                          />
                          <span>{ft}</span>
                        </label>
                        {st.enabled && (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={st.amount}
                            onChange={(e) =>
                              setAddOnFeeChecks((prev) => ({
                                ...prev,
                                [ft]: { ...st, amount: e.target.value },
                              }))
                            }
                            placeholder="0.00"
                            required
                            className={
                              showMobileView
                                ? 'h-8 w-24 rounded-md border border-slate-300 px-2 text-right font-mono text-xs dark:border-slate-700 dark:bg-slate-800'
                                : 'w-20 rounded border border-slate-300 px-1.5 py-0.5 text-right font-mono text-xs dark:border-slate-700 dark:bg-slate-800'
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="mt-3 space-y-3">
                <div className={showMobileView ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-2.5'}>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Date Paid
                    </label>
                    <NumericDateInput
                      value={payDate}
                      onChange={setPayDate}
                      className={
                        showMobileView
                          ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                          : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                      }
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Source Fund
                    </label>
                    <select
                      value={sourceFundPreset}
                      onChange={(e) => setSourceFundPreset(e.target.value)}
                      className={
                        showMobileView
                          ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                          : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                      }
                    >
                      {SOURCE_FUND_PRESETS.map((sf) => (
                        <option key={sf} value={sf}>
                          {sf}
                        </option>
                      ))}
                      <option value="__CUSTOM__">Other / Custom Fund…</option>
                    </select>
                  </div>
                </div>

                {sourceFundPreset === '__CUSTOM__' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Custom Source Fund Name
                    </label>
                    <input
                      type="text"
                      value={sourceFundCustom}
                      onChange={(e) => setSourceFundCustom(e.target.value)}
                      placeholder="Enter Source Fund…"
                      required
                      className={
                        showMobileView
                          ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                          : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                      }
                    />
                  </div>
                )}

                <div className={showMobileView ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-2.5'}>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Payment Channel
                    </label>
                    <input
                      type="text"
                      value={channelText}
                      onChange={(e) => setChannelText(e.target.value)}
                      placeholder="e.g., GCash, Maya, BDO"
                      className={
                        showMobileView
                          ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                          : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                      }
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Payment Ref / OR (Optional)
                    </label>
                    <input
                      type="text"
                      value={paymentRef}
                      onChange={(e) => setPaymentRef(e.target.value)}
                      placeholder="e.g., Ref #123456"
                      className={
                        showMobileView
                          ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                          : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                      }
                    />
                  </div>
                </div>
              </div>
            </div>

            <div
              className={
                showMobileView
                  ? 'grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900'
                  : 'mt-5 flex justify-end gap-2'
              }
            >
              <button
                type="button"
                onClick={() => setMarkPaidEntries(null)}
                className={
                  showMobileView
                    ? 'h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                    : 'rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300'
                }
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !payDate}
                className={
                  showMobileView
                    ? 'h-11 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50'
                    : 'rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50'
                }
              >
                {submitting ? 'Saving…' : showMobileView ? 'Confirm Paid' : 'Confirm Paid Online'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== LOG GL_TRACKER MILESTONE MODAL ==================== */}
      {glModalGroup && (
        <div
          className={`fixed inset-0 z-50 flex justify-center bg-slate-950/60 backdrop-blur-[2px] ${
            showMobileView
              ? isMobilePreviewFrame
                ? 'items-center p-3'
                : 'items-end p-0'
              : 'items-center p-4'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setGlModalGroup(null);
          }}
        >
          <form
            onSubmit={handleConfirmLogGl}
            className={
              showMobileView
                ? `flex w-full flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 ${
                    isMobilePreviewFrame
                      ? 'max-h-[82vh] max-w-[420px] rounded-2xl'
                      : 'max-h-[88dvh] rounded-t-2xl border-x-0 border-b-0'
                  }`
                : 'w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900'
            }
          >
            {showMobileView && (
              <div className="flex justify-center pt-2 pb-1">
                <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
              </div>
            )}

            <div
              className={
                showMobileView
                  ? 'flex items-center justify-between border-b border-slate-200 px-4 pt-1 pb-2.5 dark:border-slate-800'
                  : 'flex items-center justify-between'
              }
            >
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                  {showMobileView ? 'Log GL Update' : `Log GL_Tracker Update — ${glModalGroup.groupKey}`}
                </h3>
                {showMobileView && (
                  <p className="truncate font-mono text-[11px] text-slate-500">
                    {glModalGroup.groupKey} · {formatPesoDisplay(glModalGroup.totalAmount)}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setGlModalGroup(null)}
                aria-label="Close GL Update"
                className={
                  showMobileView
                    ? 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : ''
                }
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div
              className={
                showMobileView
                  ? 'min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5'
                  : 'mt-3 space-y-3'
              }
            >
              <div className={showMobileView ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-2.5'}>
                <div>
                  <label className="block text-xs font-semibold">Date Checked</label>
                  <NumericDateInput
                    value={glDateChecked}
                    onChange={setGlDateChecked}
                    className={
                      showMobileView
                        ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                        : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold">GL Date (Milestone)</label>
                  <NumericDateInput
                    value={glMilestoneDate}
                    onChange={setGlMilestoneDate}
                    className={
                      showMobileView
                        ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                        : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                    }
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold">GL Accounting Status</label>
                <select
                  value={glStatusPreset}
                  onChange={(e) => setGlStatusPreset(e.target.value)}
                  className={
                    showMobileView
                      ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                      : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                  }
                >
                  {GL_STATUS_PRESETS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Custom GL Status…</option>
                </select>
              </div>
              {glStatusPreset === '__CUSTOM__' && (
                <div>
                  <label className="block text-xs font-semibold">Custom GL Status</label>
                  <input
                    type="text"
                    value={glStatusCustom}
                    onChange={(e) => setGlStatusCustom(e.target.value)}
                    placeholder="Enter exact GL status…"
                    required
                    className={
                      showMobileView
                        ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                        : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                    }
                  />
                </div>
              )}
            </div>

            <div
              className={
                showMobileView
                  ? 'grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900'
                  : 'mt-5 flex justify-end gap-2'
              }
            >
              <button
                type="button"
                onClick={() => setGlModalGroup(null)}
                className={
                  showMobileView
                    ? 'h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                    : 'rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300'
                }
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={
                  showMobileView
                    ? 'h-11 rounded-xl bg-indigo-600 px-3 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50'
                    : 'rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50'
                }
              >
                {submitting ? 'Saving…' : showMobileView ? 'Save GL' : 'Append GL Milestone'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== TAG REPLENISHED MODAL (SINGLE OR BATCH) ==================== */}
      {repModalGroups && repModalGroups.length > 0 && (
        <div
          className={`fixed inset-0 z-50 flex justify-center bg-slate-950/60 backdrop-blur-[2px] ${
            showMobileView
              ? isMobilePreviewFrame
                ? 'items-center p-3'
                : 'items-end p-0'
              : 'items-center p-4'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setRepModalGroups(null);
          }}
        >
          <form
            onSubmit={handleConfirmTagReplenished}
            className={
              showMobileView
                ? `flex w-full flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 ${
                    isMobilePreviewFrame
                      ? 'max-h-[82vh] max-w-[420px] rounded-2xl'
                      : 'max-h-[88dvh] rounded-t-2xl border-x-0 border-b-0'
                  }`
                : 'w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900'
            }
          >
            {showMobileView && (
              <div className="flex justify-center pt-2 pb-1">
                <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
              </div>
            )}

            <div
              className={
                showMobileView
                  ? 'flex items-center justify-between border-b border-slate-200 px-4 pt-1 pb-2.5 dark:border-slate-800'
                  : 'flex items-center justify-between'
              }
            >
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Tag Replenished ({repModalGroups.length} RFP{repModalGroups.length === 1 ? '' : 's'})
                </h3>
                {showMobileView && (
                  <p className="text-[11px] text-slate-500">Record date funds were received</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setRepModalGroups(null)}
                aria-label="Close Tag Replenished"
                className={
                  showMobileView
                    ? 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : ''
                }
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className={showMobileView ? 'min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5' : ''}>
              <div className="mt-2 space-y-1 rounded-xl bg-teal-50 px-3 py-2.5 text-xs text-teal-900 dark:bg-teal-950/50 dark:text-teal-200">
                <div className="flex items-center justify-between gap-2">
                  <span>Combined RFP Total</span>
                  <strong className="font-mono text-sm">
                    {formatPesoDisplay(repModalGroups.reduce((s, g) => s + g.totalAmount, 0))}
                  </strong>
                </div>
                <div className="max-h-24 overflow-y-auto font-mono text-[10.5px] opacity-85">
                  {repModalGroups
                    .map((g) => {
                      const sf = rfpSourceFundMap[g.groupKey.toLowerCase()];
                      return sf ? `${g.groupKey} [${sf}]` : g.groupKey;
                    })
                    .join(', ')}
                </div>
              </div>

              <div className="mt-3 space-y-3">
                <div>
                  <label className="block text-xs font-semibold">Date Funds Received</label>
                  <NumericDateInput
                    value={repDateReceived}
                    onChange={setRepDateReceived}
                    className={
                      showMobileView
                        ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                        : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold">Bank Credit Ref / Remarks (Optional)</label>
                  <input
                    type="text"
                    value={repRemarks}
                    onChange={(e) => setRepRemarks(e.target.value)}
                    placeholder="e.g., Credited to BDO payroll account"
                    className={
                      showMobileView
                        ? 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-800'
                        : 'mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800'
                    }
                  />
                </div>
              </div>
            </div>

            <div
              className={
                showMobileView
                  ? 'grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900'
                  : 'mt-5 flex justify-end gap-2'
              }
            >
              <button
                type="button"
                onClick={() => setRepModalGroups(null)}
                className={
                  showMobileView
                    ? 'h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                    : 'rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300'
                }
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !repDateReceived}
                className={
                  showMobileView
                    ? 'h-11 rounded-xl bg-teal-600 px-3 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-50'
                    : 'rounded-md bg-teal-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50'
                }
              >
                {submitting
                  ? 'Saving…'
                  : showMobileView
                  ? `Replenish (${repModalGroups.length})`
                  : `Confirm ${repModalGroups.length} Replenished`}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* ==================== HISTORICAL GL ENTRIES MODAL ==================== */}
      <HistoricalGlEntriesModal
        open={showGlHistoryModal}
        onClose={() => {
          setShowGlHistoryModal(false);
          setGlHistoryFocusRfp(null);
        }}
        glTrackerRows={data?.glTrackerRows || []}
        onlineRfpGroups={data?.onlineRfpGroups || []}
        onlineReplenishmentRows={data?.onlineReplenishmentRows || []}
        rfpSourceFundMap={rfpSourceFundMap}
        initialDeveloper={devFilter}
        focusRfp={glHistoryFocusRfp}
        onClearFocusRfp={() => setGlHistoryFocusRfp(null)}
        mobileView={showMobileView}
        mobilePreviewFrame={isMobilePreviewFrame}
      />

      {/* ==================== CONFIRMATION MODAL (MARK PAID / TAG REPLENISHED) ==================== */}
      <ConfirmModal
        dialog={confirmDialog}
        onClose={() => setConfirmDialog(null)}
        compactMobile={showMobileView}
        mobilePreviewFrame={isMobilePreviewFrame}
      />
    </div>
  );
}
