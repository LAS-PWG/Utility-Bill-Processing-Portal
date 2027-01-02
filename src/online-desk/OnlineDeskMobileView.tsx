import { Fragment, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Copy,
  CreditCard,
  Download,
  Eye,
  HandCoins,
  History,
  Home,
  Landmark,
  Plus,
  RefreshCw,
  Search,
  Undo2,
  Wallet,
  X,
} from 'lucide-react';
import {
  GlTrackerRecord,
  OnlineDeskWorkspaceData,
  OnlinePaymentRecord,
  OnlineReplenishmentRecord,
  RfpBatchGroup,
} from '../types/billing';
import {
  OnlineDeskTab,
  classifyGlStatusFlag,
  normalizeGlRfpKey,
} from '../services/onlineDeskService';
import {
  formatPesoDisplay,
  getPartialPaymentSummary,
  parseMoneyNumber,
} from '../services/billingService';
import { formatDisplayDate, isUrgentDueDate } from '../utils/billingUi';
import { ConsolidatedOnlineEntry, formatShortMonthLabel } from '../utils/onlineMultiMonth';
import { OnlineBorrowedPanel } from './OnlineBorrowedPanel';
import { GcashLedgerView } from '../components/GcashLedgerView';
import {
  EligibleNonBillSoaItem,
  LossSoaDisplayItem,
  OnlineLossesPanel,
} from '../components/OnlineLossesPanel';
import { DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';

export interface MobileDeskFlexibleGroup<T> {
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

export interface OnlineDeskMobileViewProps {
  isPreviewFrame: boolean;
  isEmbedded: boolean;
  isReadOnly: boolean;
  isAccountingView?: boolean;
  loading: boolean;
  activeTab: OnlineDeskTab;
  onSelectTab: (tab: OnlineDeskTab) => void;
  canTab1: boolean;
  canTagToPay?: boolean;
  canTab2?: boolean;
  canTab3: boolean;
  canTagLiquidation?: boolean;
  canTab4?: boolean;
  canTagBorrowed?: boolean;
  canTabLosses?: boolean;
  canManageLosses?: boolean;
  lossItems?: LossSoaDisplayItem[];
  eligibleNonBillSoas?: EligibleNonBillSoaItem[];
  canTabGcash?: boolean;
  data: OnlineDeskWorkspaceData | null;
  todayIso: string;
  onRefresh: () => void;
  onBackToHub?: () => void;
  // Shared filters
  search: string;
  onSearchChange: (val: string) => void;
  devFilter: string;
  onDevFilterChange: (val: string) => void;
  developers: string[];
  sourceFundFilter: string;
  onSourceFundFilterChange: (val: string) => void;
  allSourceFunds: string[];
  // Group toggles
  toPayGroupDue: boolean;
  onToggleToPayGroupDue: (v: boolean) => void;
  toPayGroupPayee: boolean;
  onToggleToPayGroupPayee: (v: boolean) => void;
  forRfpGroupPaid: boolean;
  onToggleForRfpGroupPaid: (v: boolean) => void;
  forRfpGroupPayee: boolean;
  onToggleForRfpGroupPayee: (v: boolean) => void;
  // Tab 1 data & handlers
  toPayRows: OnlinePaymentRecord[];
  toPayGroups: MobileDeskFlexibleGroup<OnlinePaymentRecord>[];
  toPayTotals: { visibleTotal: number; selectedTotal: number; selectedCount: number };
  selectedRowIndices: Set<number>;
  onToggleRowSelect: (rowIndex: number, checked: boolean) => void;
  onToggleRowsBatchSelect: (rowIndices: number[], checked: boolean) => void;
  onClearRowSelection: () => void;
  consolidatedEntryByRowIndex: Map<number, ConsolidatedOnlineEntry>;
  getEffectivePayByDate: (row: OnlinePaymentRecord) => {
    effectiveDue: string;
    originalDue: string;
    cutoffDays: number;
  };
  onInspectRow: (row: OnlinePaymentRecord) => void;
  onOpenMarkPaidModal: (rows: OnlinePaymentRecord[]) => void;
  // Tab 2 data & handlers
  forRfpRows: OnlinePaymentRecord[];
  forRfpGroups: MobileDeskFlexibleGroup<OnlinePaymentRecord>[];
  forRfpTotals: { principal: number; fees: number; grandTotal: number };
  getRowFeeBreakdown?: (row: OnlinePaymentRecord) => {
    txFee: number;
    trFee: number;
    otherFees: number;
    totalFees: number;
    otherFeeDetails: string[];
  };
  getEffectivePaidPrincipal: (row: OnlinePaymentRecord) => number;
  resolveRowSourceFund: (row: OnlinePaymentRecord) => string;
  daysBetweenIso: (fromIso: string, toIso: string) => number | null;
  // Tab 3 data & handlers
  liqStatusFilter: 'pending' | 'replenished' | 'all';
  onLiqStatusFilterChange: (val: 'pending' | 'replenished' | 'all') => void;
  liqSortMode?: 'expected_asc' | 'date_received_desc';
  onLiqSortModeChange?: (val: 'expected_asc' | 'date_received_desc') => void;
  liqGlStatusFilter: string;
  onLiqGlStatusFilterChange: (val: string) => void;
  liqGlStatusOptions: string[];
  liqCriticalCount: number;
  liqGroupExpected: boolean;
  onToggleLiqGroupExpected: (v: boolean) => void;
  liqExpectedDateGroups: Array<{
    key: string;
    expectedDate: string;
    label: string;
    rows: RfpBatchGroup[];
    count: number;
    total: number;
  }>;
  onExportLiquidationCsv?: () => void;
  filteredRfpGroups: RfpBatchGroup[];
  selectablePendingRfpGroups: RfpBatchGroup[];
  selectedRfpKeys: Set<string>;
  onToggleRfpSelect: (groupKey: string, checked: boolean) => void;
  onClearRfpSelection: () => void;
  tab3Metrics: {
    paidNoRfpTotal: number;
    rfpAwaitingTotal: number;
    rfpAwaitingCount: number;
    totalExposure: number;
    buckets: {
      d0_3: { count: number; amount: number };
      d4_7: { count: number; amount: number };
      d8_14: { count: number; amount: number };
      d15p: { count: number; amount: number };
    };
  };
  tab3SelectionTotals: {
    filteredTotal: number;
    selectedTotal: number;
    selectedCount: number;
  };
  replenishmentByKey: Map<string, OnlineReplenishmentRecord>;
  rfpSourceFundMap: Record<string, string>;
  getGlTimelineForGroup: (group: RfpBatchGroup) => GlTrackerRecord[];
  onOpenAllGlHistory: () => void;
  onOpenRfpGlHistory: (group: RfpBatchGroup) => void;
  onOpenLogGlModal: (group: RfpBatchGroup) => void;
  onOpenTagReplenishedModal: (groups: RfpBatchGroup[]) => void;
  onRevertReplenished?: (group: RfpBatchGroup) => void;
  appsScriptUrl: string;
  deskToken?: string;
  actorName: string;
  onShowNotice?: (text: string, tone?: 'success' | 'error') => void;
}

export function OnlineDeskMobileView({
  isPreviewFrame,
  isEmbedded,
  isReadOnly,
  isAccountingView = false,
  loading,
  activeTab,
  onSelectTab,
  canTab1,
  canTagToPay,
  canTab2 = true,
  canTab3,
  canTagLiquidation,
  canTab4 = true,
  canTagBorrowed,
  canTabLosses = false,
  canManageLosses = false,
  lossItems = [],
  eligibleNonBillSoas = [],
  canTabGcash = false,
  data,
  todayIso,
  onRefresh,
  onBackToHub,
  search,
  onSearchChange,
  devFilter,
  onDevFilterChange,
  developers,
  sourceFundFilter,
  onSourceFundFilterChange,
  allSourceFunds,
  toPayGroupDue,
  onToggleToPayGroupDue,
  toPayGroupPayee,
  onToggleToPayGroupPayee,
  forRfpGroupPaid,
  onToggleForRfpGroupPaid,
  forRfpGroupPayee,
  onToggleForRfpGroupPayee,
  toPayRows,
  toPayGroups,
  toPayTotals,
  selectedRowIndices,
  onToggleRowSelect,
  onToggleRowsBatchSelect,
  onClearRowSelection,
  consolidatedEntryByRowIndex,
  getEffectivePayByDate,
  onInspectRow,
  onOpenMarkPaidModal,
  forRfpRows,
  forRfpGroups,
  forRfpTotals,
  getRowFeeBreakdown,
  getEffectivePaidPrincipal,
  resolveRowSourceFund,
  daysBetweenIso,
  liqStatusFilter,
  onLiqStatusFilterChange,
  liqSortMode = 'expected_asc',
  onLiqSortModeChange,
  liqGlStatusFilter,
  onLiqGlStatusFilterChange,
  liqGlStatusOptions,
  liqCriticalCount,
  liqGroupExpected,
  onToggleLiqGroupExpected,
  liqExpectedDateGroups,
  onExportLiquidationCsv,
  filteredRfpGroups,
  selectablePendingRfpGroups,
  selectedRfpKeys,
  onToggleRfpSelect,
  onClearRfpSelection,
  tab3Metrics,
  tab3SelectionTotals,
  replenishmentByKey,
  rfpSourceFundMap,
  getGlTimelineForGroup,
  onOpenAllGlHistory,
  onOpenRfpGlHistory,
  onOpenLogGlModal,
  onOpenTagReplenishedModal,
  onRevertReplenished,
  appsScriptUrl,
  deskToken,
  actorName,
  onShowNotice,
}: OnlineDeskMobileViewProps) {
  const allowTagToPay = canTagToPay !== undefined ? canTagToPay : !isReadOnly;
  const allowTagLiquidation = canTagLiquidation !== undefined ? canTagLiquidation : !isReadOnly;
  const allowTagBorrowed = canTagBorrowed !== undefined ? canTagBorrowed : !isReadOnly;
  const [copiedAcctKey, setCopiedAcctKey] = useState<string | null>(null);
  const [previewScale, setPreviewScale] = useState(1);

  useEffect(() => {
    if (!isPreviewFrame) {
      setPreviewScale(1);
      return;
    }
    const recompute = () => {
      const availH = Math.max(480, window.innerHeight - 130);
      setPreviewScale(Math.min(1, Number((availH / 856).toFixed(3))));
    };
    recompute();
    window.addEventListener('resize', recompute);
    return () => window.removeEventListener('resize', recompute);
  }, [isPreviewFrame]);

  // Opt-in expanded sets: ALL 3 mobile tabs ALWAYS start collapsed by default!
  const [expandedToPayKeys, setExpandedToPayKeys] = useState<Set<string>>(() => new Set());
  const [expandedForRfpKeys, setExpandedForRfpKeys] = useState<Set<string>>(() => new Set());
  const [expandedLiqCards, setExpandedLiqCards] = useState<Set<string>>(() => new Set());
  const [expandedLiqGroupKeys, setExpandedLiqGroupKeys] = useState<Set<string>>(() => new Set());

  // Reset to collapsed whenever workspace data reloads or group-by mode changes
  useEffect(() => {
    setExpandedToPayKeys(new Set());
    setExpandedForRfpKeys(new Set());
    setExpandedLiqCards(new Set());
    setExpandedLiqGroupKeys(new Set());
  }, [data]);

  useEffect(() => {
    setExpandedLiqGroupKeys(new Set());
    setExpandedLiqCards(new Set());
  }, [liqGroupExpected]);

  useEffect(() => {
    setExpandedToPayKeys(new Set());
  }, [toPayGroupDue, toPayGroupPayee]);

  useEffect(() => {
    setExpandedForRfpKeys(new Set());
  }, [forRfpGroupPaid, forRfpGroupPayee]);

  const toggleKeyInSet = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    key: string
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandAllFlexibleGroups = (
    groups: MobileDeskFlexibleGroup<OnlinePaymentRecord>[],
    setter: React.Dispatch<React.SetStateAction<Set<string>>>
  ) => {
    const next = new Set<string>();
    groups.forEach((g) => {
      next.add(g.key);
      g.subGroups?.forEach((s) => next.add(s.key));
    });
    setter(next);
  };

  const expandAllLiqCards = () => {
    if (liqGroupExpected) {
      setExpandedLiqGroupKeys(new Set(liqExpectedDateGroups.map((grp) => grp.key)));
    } else {
      setExpandedLiqCards(new Set(filteredRfpGroups.map((g) => g.groupKey)));
    }
  };

  const collapseAllLiqCards = () => {
    setExpandedLiqGroupKeys(new Set());
    setExpandedLiqCards(new Set());
  };

  const urgentToPayCount = toPayRows.filter((r) =>
    isUrgentDueDate(getEffectivePayByDate(r).effectiveDue)
  ).length;

  const overdueRfpCount = filteredRfpGroups.filter((g) => {
    const rep = replenishmentByKey.get(normalizeGlRfpKey(g.groupKey));
    const isRep = Boolean(
      rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus))
    );
    if (isRep || !g.expectedEbanking) return false;
    const od = daysBetweenIso(g.expectedEbanking, todayIso);
    return od !== null && od > 0;
  }).length;

  const handleCopyAccount = async (accountNo: string, rowKey: string) => {
    const clean = (accountNo || '').trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      setCopiedAcctKey(rowKey);
      window.setTimeout(() => {
        setCopiedAcctKey((prev) => (prev === rowKey ? null : prev));
      }, 1500);
    } catch {
      // Fallback ignored silently on restricted clipboard
    }
  };

  const renderToPayCard = (r: OnlinePaymentRecord) => {
    const { effectiveDue, originalDue, cutoffDays } = getEffectivePayByDate(r);
    const urgent = isUrgentDueDate(effectiveDue);
    const checked = selectedRowIndices.has(r.rowIndex);
    const coveredPeriods = r.cells?.CoveredPeriods || '';
    const soaInfo = r.soaId ? data?.soaById[r.soaId.toLowerCase()] : undefined;
    const arrearNum = parseMoneyNumber(soaInfo?.arrear || '') ?? 0;
    const gracePeriod = (soaInfo?.gracePeriod || '').trim();
    const entry = consolidatedEntryByRowIndex.get(r.rowIndex);
    const displayAmount = entry ? entry.consolidatedTotal : parseMoneyNumber(r.totalDue) ?? 0;
    const partial = getPartialPaymentSummary(r, displayAmount);
    const copyId = `tp-${r.rowIndex}`;
    const isCopied = copiedAcctKey === copyId;

    return (
      <article
        key={r.rowIndex}
        className={`rounded-2xl border bg-white p-3 transition-colors dark:bg-slate-900 ${
          checked
            ? 'border-indigo-500 ring-1 ring-indigo-500/30 dark:border-indigo-400'
            : 'border-slate-200 dark:border-slate-800'
        }`}
      >
        <div className="flex items-start gap-2.5">
          {allowTagToPay && (
            <label className="mt-0.5 flex h-8 w-6 shrink-0 cursor-pointer items-start justify-center pt-0.5">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => onToggleRowSelect(r.rowIndex, e.target.checked)}
                aria-label={`Select ${r.payee} ${r.accountNo}`}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
            </label>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="truncate text-[13.5px] font-semibold text-slate-900 dark:text-white">
                  {r.payee || '—'}
                </h3>
                <p className="mt-0.5 truncate font-mono text-xs font-medium text-slate-700 dark:text-slate-300">
                  {r.accountNo}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-[13.5px] font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatPesoDisplay(displayAmount)}
                </div>
                {partial.paidSoFar > 0 && (
                  <div className="mt-0.5 space-y-0.5 font-mono text-[10.5px] tabular-nums">
                    <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                      Paid {formatPesoDisplay(partial.paidSoFar)}
                      {partial.tranches.length > 0 ? ` (${partial.tranches.length} tx)` : ''}
                    </div>
                    <div className="font-bold text-amber-700 dark:text-amber-300">
                      Bal {formatPesoDisplay(partial.remainingBalance)}
                    </div>
                  </div>
                )}
                <div
                  className={`mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] font-semibold tabular-nums ${
                    urgent
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {urgent && <AlertTriangle className="h-3 w-3 shrink-0" />}
                  <span>Due {effectiveDue ? formatDisplayDate(effectiveDue) : '—'}</span>
                </div>
              </div>
            </div>

            {/* Quiet unboxed metadata line */}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span>{r.developer || '—'}</span>
              <span aria-hidden="true">·</span>
              <span>
                {r.month} {r.year}
              </span>
              {soaInfo?.site && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{soaInfo.site}</span>
                </>
              )}
              {!entry?.isMultiMonth && arrearNum > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                    Arrears {formatPesoDisplay(arrearNum)}
                  </span>
                </>
              )}
            </div>

            {/* Compact Multi-Month Breakdown Tags (for stacked consolidated bills) */}
            {entry?.isMultiMonth && entry.priorArrearTags.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {entry.arrearsStatus === 'missing_arrears' ? (
                  <>
                    <span className="inline-flex items-center rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                      {entry.allRows.length} mos stacked
                    </span>
                    {entry.priorArrearTags.map((tag) => (
                      <span
                        key={tag.rowIndex}
                        className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {tag.label} {formatPesoDisplay(tag.amount)}
                      </span>
                    ))}
                    <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      + {formatShortMonthLabel(r.month, r.year, r.year)}{' '}
                      {formatPesoDisplay(entry.latestTotalDue)}
                    </span>
                  </>
                ) : (
                  <>
                    {entry.priorArrearTags.map((tag) => (
                      <span
                        key={tag.rowIndex}
                        className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${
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
                      <span className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                        Diff {entry.arrearsDelta > 0 ? '+' : ''}
                        {formatPesoDisplay(entry.arrearsDelta)}
                      </span>
                    )}
                  </>
                )}
              </div>
            )}

            {(cutoffDays > 0 || gracePeriod || (!entry?.isMultiMonth && coveredPeriods)) && (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                {cutoffDays > 0 && originalDue && (
                  <span className="font-medium text-orange-700 dark:text-orange-400">
                    -2d cutoff (Bill {formatDisplayDate(originalDue)})
                  </span>
                )}
                {gracePeriod && (
                  <span className="font-medium text-emerald-700 dark:text-emerald-400">
                    Grace {formatDisplayDate(gracePeriod)}
                  </span>
                )}
                {!entry?.isMultiMonth && coveredPeriods && (
                  <span className="font-medium text-indigo-700 dark:text-indigo-300">
                    {coveredPeriods}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Full-width compact action bar (evenly sized, zero text wrap) */}
        <div
          className={`mt-2.5 grid gap-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800 ${
            isReadOnly ? 'grid-cols-2' : 'grid-cols-3'
          }`}
        >
          <button
            type="button"
            onClick={() => void handleCopyAccount(r.accountNo, copyId)}
            className="inline-flex h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-1.5 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            {isCopied ? (
              <>
                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span className="text-emerald-700 dark:text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 shrink-0" />
                <span>Copy Acct</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => onInspectRow(r)}
            className="inline-flex h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Eye className="h-3.5 w-3.5 shrink-0" />
            <span>View SOA</span>
          </button>
          {allowTagToPay && (
            <button
              type="button"
              onClick={() => onOpenMarkPaidModal([r])}
              className="inline-flex h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-emerald-600 px-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 active:scale-[0.98]"
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>Mark Paid</span>
            </button>
          )}
        </div>
      </article>
    );
  };

  const renderForRfpCard = (r: OnlinePaymentRecord) => {
    const encoded = parseMoneyNumber(r.totalDue) ?? 0;
    const actual = getEffectivePaidPrincipal(r);
    const hasDiff = Math.abs(actual - encoded) > 0.009;
    const fb = getRowFeeBreakdown
      ? getRowFeeBreakdown(r)
      : {
          txFee: parseMoneyNumber(r.transactionFee) ?? 0,
          trFee: parseMoneyNumber(r.transferFee) ?? 0,
          otherFees: 0,
          totalFees:
            (parseMoneyNumber(r.transactionFee) ?? 0) + (parseMoneyNumber(r.transferFee) ?? 0),
          otherFeeDetails: [] as string[],
        };
    const fees = fb.totalFees;
    const age = daysBetweenIso(r.paymentDate || '', todayIso);
    const sf = resolveRowSourceFund(r);

    return (
      <article
        key={r.rowIndex}
        className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-[13.5px] font-semibold text-slate-900 dark:text-white">
              {r.payee || '—'}
            </h3>
            <p className="mt-0.5 truncate font-mono text-xs text-slate-600 dark:text-slate-300">
              {r.accountNo}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <div className="font-mono text-[13.5px] font-bold tabular-nums text-slate-900 dark:text-white">
              {formatPesoDisplay(actual + fees)}
            </div>
            <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
              {r.paymentDate ? `Paid ${formatDisplayDate(r.paymentDate)}` : 'No Date Paid'}
            </div>
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          <span>{r.developer || '—'}</span>
          <span aria-hidden="true">·</span>
          <span>
            {r.month} {r.year}
          </span>
          {fees > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-700 dark:text-slate-300">
                Fees {formatPesoDisplay(fees)}
                {fb.otherFees > 0 ? ` (${fb.otherFeeDetails.join(', ')})` : ''}
              </span>
            </>
          )}
          {hasDiff && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-amber-700 dark:text-amber-400">
                SOA {formatPesoDisplay(encoded)}
              </span>
            </>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
          <div className="min-w-0 flex-1 text-slate-600 dark:text-slate-300">
            <div className="truncate font-medium">
              {[sf, r.paymentRef, r.paidBy].filter(Boolean).join(' · ') || 'No fund / ref logged'}
            </div>
            {age !== null && (
              <div
                className={`mt-0.5 font-mono text-[10.5px] font-semibold ${
                  age >= 7
                    ? 'text-rose-700 dark:text-rose-400'
                    : age >= 3
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {age}d awaiting RFP
              </div>
            )}
            {r.paymentRemarks && (
              <div className="mt-0.5 truncate text-[10.5px] italic text-amber-800 dark:text-amber-300">
                Note: {r.paymentRemarks}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => onInspectRow(r)}
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Eye className="h-3.5 w-3.5 shrink-0" />
            <span>View SOA</span>
          </button>
        </div>
      </article>
    );
  };

  const renderTab3Card = (g: RfpBatchGroup) => {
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
    const isCardExpanded = expandedLiqCards.has(g.groupKey);
    const resolvedSf =
      rfpSourceFundMap[normalizeGlRfpKey(g.groupKey)] ||
      rfpSourceFundMap[g.groupKey.toLowerCase()] ||
      '';
    const isSelected = selectedRfpKeys.has(g.groupKey);
    const glFlag = classifyGlStatusFlag(latestGl?.glStatus);

    return (
      <article
        key={g.groupKey}
        className={`rounded-2xl border bg-white transition-colors dark:bg-slate-900 ${
          isSelected
            ? 'border-teal-500 ring-1 ring-teal-500/30 dark:border-teal-400'
            : glFlag.isCritical && !isReplenished
              ? 'border-rose-300 dark:border-rose-800/80'
              : 'border-slate-200 dark:border-slate-800'
        }`}
      >
        {/* Compact Collapsible Summary Header */}
        <div className="flex items-start gap-2 p-3">
          {allowTagLiquidation && !isReplenished && (
            <label className="mt-0.5 flex h-7 w-6 shrink-0 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={(e) => onToggleRfpSelect(g.groupKey, e.target.checked)}
                aria-label={`Select ${g.groupKey}`}
                className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
              />
            </label>
          )}
          <button
            type="button"
            onClick={() => toggleKeyInSet(setExpandedLiqCards, g.groupKey)}
            className="flex min-w-0 flex-1 items-start justify-between gap-2 text-left"
          >
            <div className="flex min-w-0 items-start gap-1.5">
              {isCardExpanded ? (
                <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
              ) : (
                <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
              )}
              <div className="min-w-0">
                <h3 className="truncate font-mono text-[13px] font-bold text-slate-900 dark:text-white">
                  {g.groupKey}
                </h3>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-semibold text-teal-800 dark:text-teal-300">
                    Exp: {g.expectedEbanking ? formatDisplayDate(g.expectedEbanking) : '—'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{g.rfpDate ? formatDisplayDate(g.rfpDate) : '—'}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {g.accountCount} bill{g.accountCount === 1 ? '' : 's'}
                  </span>
                  {resolvedSf && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate font-medium text-sky-700 dark:text-sky-300">
                        {resolvedSf}
                      </span>
                    </>
                  )}
                </div>
                {!isCardExpanded && (
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {glFlag.isCritical && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.2 text-[9.5px] font-bold uppercase text-white">
                        <AlertTriangle className="h-2.5 w-2.5" />
                        Critical
                      </span>
                    )}
                    <span
                      className={`truncate text-[10.5px] font-medium ${
                        glFlag.isCritical
                          ? 'text-rose-700 dark:text-rose-300'
                          : 'text-indigo-700 dark:text-indigo-300'
                      }`}
                    >
                      {latestGl ? `GL: ${latestGl.glStatus}` : 'No GL Status'}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="font-mono text-[13px] font-bold tabular-nums text-slate-900 dark:text-white">
                {formatPesoDisplay(g.totalAmount)}
              </div>
              <div
                className={`mt-0.5 text-[10.5px] font-semibold ${
                  isReplenished
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : overdueDays !== null && overdueDays > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {isReplenished
                  ? `Replenished${rep?.dateReplenished ? ` · ${formatDisplayDate(rep.dateReplenished)}` : ''}`
                  : overdueDays !== null && overdueDays > 0
                  ? `Overdue +${overdueDays}d`
                  : 'For Replenishment'}
              </div>
              {isReplenished && rep?.syncSource && (
                <div className="mt-0.5 truncate text-[10px] text-slate-500 dark:text-slate-400">
                  by {rep.syncSource}
                </div>
              )}
            </div>
          </button>
        </div>

        {/* Expanded Card Details */}
        {isCardExpanded && (
          <div className="space-y-2.5 border-t border-slate-100 px-3 pb-3 pt-2.5 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
              <span>Exp: {g.expectedEbanking ? formatDisplayDate(g.expectedEbanking) : '—'}</span>
              {rfpAge !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{rfpAge}d old</span>
                </>
              )}
              {g.cvNumber && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>CV {g.cvNumber}</span>
                </>
              )}
            </div>

            {/* Interactive Latest GL Status Bar */}
            <button
              type="button"
              onClick={() => onOpenRfpGlHistory(g)}
              className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 dark:border-slate-700 dark:bg-slate-800/70"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1">
                  {glFlag.isCritical && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.2 text-[9.5px] font-bold uppercase text-white">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      Critical
                    </span>
                  )}
                  <span
                    className={`truncate text-xs font-semibold ${
                      glFlag.isCritical
                        ? 'text-rose-800 dark:text-rose-200'
                        : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {latestGl ? `GL: ${latestGl.glStatus}` : 'GL: No GL Status'}
                  </span>
                </div>
                {latestGl && (
                  <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                    {latestGl.glDate ? formatDisplayDate(latestGl.glDate) : '—'}
                    {daysSinceCheck !== null ? ` · checked ${daysSinceCheck}d ago` : ''}
                  </div>
                )}
              </div>
              <span className="shrink-0 font-mono text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                {glList.length > 0 ? `${glList.length} log${glList.length === 1 ? '' : 's'} ›` : 'View ›'}
              </span>
            </button>

            {/* Covered SOAs */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-800/40">
              <div className="pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Covered SOAs ({g.rows.length})
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {g.rows.map((row) => (
                  <div
                    key={row.rowIndex}
                    className="flex items-center justify-between gap-2 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {row.accountNo}
                      </div>
                      <div className="truncate text-[10.5px] text-slate-500">
                        {row.biller} · {row.month} {row.year}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                      {formatPesoDisplay(row.rfpAmount)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Cleanly Sized Action Buttons */}
            <div className="space-y-1.5 pt-0.5">
              <div className={`grid gap-1.5 ${allowTagLiquidation ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <button
                  type="button"
                  onClick={() => onOpenRfpGlHistory(g)}
                  className="inline-flex h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <History className="h-3.5 w-3.5 shrink-0" />
                  <span>History{glList.length > 0 ? ` (${glList.length})` : ''}</span>
                </button>
                {allowTagLiquidation && (
                  <button
                    type="button"
                    onClick={() => onOpenLogGlModal(g)}
                    className="inline-flex h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-2 text-[11px] font-semibold text-indigo-700 active:scale-[0.98] dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>Log GL</span>
                  </button>
                )}
              </div>
              {allowTagLiquidation && !isReplenished && (
                <button
                  type="button"
                  onClick={() => onOpenTagReplenishedModal([g])}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-teal-600 px-3 text-xs font-semibold text-white hover:bg-teal-700 active:scale-[0.98]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Tag Replenished</span>
                </button>
              )}
              {allowTagLiquidation && isReplenished && onRevertReplenished && (
                <button
                  type="button"
                  onClick={() => onRevertReplenished(g)}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 active:scale-[0.98] dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  <Undo2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Untag / Revert to Pending</span>
                </button>
              )}
            </div>
          </div>
        )}
      </article>
    );
  };

  const activeBorrowedCount = (data?.borrowedRows || []).filter(
    (b) => (b.status || '').toLowerCase() !== 'returned'
  ).length;
  const tabCount =
    (canTab1 ? 1 : 0) +
    (canTab2 ? 1 : 0) +
    (canTab3 ? 1 : 0) +
    (canTab4 ? 1 : 0) +
    (canTabGcash ? 1 : 0);
  const tabGridCols =
    tabCount >= 5
      ? 'grid-cols-5'
      : tabCount === 4
        ? 'grid-cols-4'
        : tabCount === 3
          ? 'grid-cols-3'
          : tabCount === 2
            ? 'grid-cols-2'
            : 'grid-cols-1';

  const hasFloatingCta =
    (activeTab === 'to_pay' && allowTagToPay && selectedRowIndices.size > 0) ||
    (activeTab === 'liquidation_gl' && allowTagLiquidation && selectedRfpKeys.size > 0);

  const toPayHasGroups = (toPayGroupDue || toPayGroupPayee) && toPayGroups.length > 0;
  const forRfpHasGroups = (forRfpGroupPaid || forRfpGroupPayee) && forRfpGroups.length > 0;

  const contentInner = (
    <div
      className={
        isPreviewFrame
          ? 'relative flex h-[844px] w-[390px] flex-col overflow-hidden bg-slate-50 dark:bg-slate-950'
          : 'relative flex min-h-[calc(100vh-56px)] flex-col bg-slate-50 dark:bg-slate-950'
      }
    >
      {/* Compact Mobile Header (shown inside Preview Frame) */}
      {isPreviewFrame && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0">
            <div className="truncate text-sm font-bold text-slate-900 dark:text-white">
              Online Payment Desk
            </div>
            <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              {data ? `${isEmbedded ? 'User' : 'PIC'}: ${data.pic.picName}` : 'Mobile Preview'}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onBackToHub && (
              <button
                type="button"
                onClick={onBackToHub}
                aria-label="Back to Executive Hub"
                title="Back to Executive Hub"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
              >
                <Home className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh workspace"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Body */}
      <div
        className={`min-h-0 flex-1 space-y-2.5 overflow-y-auto overflow-x-hidden px-3 pt-3 [scrollbar-width:thin] ${
          isPreviewFrame ? 'pb-4' : hasFloatingCta ? 'pb-36' : 'pb-24'
        }`}
      >
        {/* KPI Summary Strip */}
        {activeTab === 'to_pay' && canTab1 && (
          <div className="grid grid-cols-3 divide-x divide-slate-200 rounded-2xl border border-slate-200 bg-white py-2 text-center dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            <div className="px-1.5">
              <div className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
                {toPayRows.length}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">To Pay</div>
            </div>
            <div className="px-1.5">
              <div className="truncate font-mono text-[13px] font-bold tabular-nums text-indigo-700 dark:text-indigo-300">
                {formatPesoDisplay(toPayTotals.visibleTotal)}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Total Due</div>
            </div>
            <div className="px-1.5">
              <div
                className={`font-mono text-base font-bold tabular-nums ${
                  urgentToPayCount > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {urgentToPayCount}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Due ≤ 3d</div>
            </div>
          </div>
        )}

        {activeTab === 'for_rfp' && (
          <div className="grid grid-cols-3 divide-x divide-slate-200 rounded-2xl border border-slate-200 bg-white py-2 text-center dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            <div className="px-1.5">
              <div className="font-mono text-base font-bold tabular-nums text-amber-700 dark:text-amber-300">
                {forRfpRows.length}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Awaiting RFP</div>
            </div>
            <div className="px-1.5">
              <div className="truncate font-mono text-[13px] font-bold tabular-nums text-slate-900 dark:text-white">
                {formatPesoDisplay(forRfpTotals.grandTotal)}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Total Paid</div>
            </div>
            <div className="px-1.5">
              <div className="truncate font-mono text-[13px] font-bold tabular-nums text-slate-700 dark:text-slate-300">
                {formatPesoDisplay(forRfpTotals.fees)}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Total Fees</div>
            </div>
          </div>
        )}

        {activeTab === 'liquidation_gl' && canTab3 && (
          <div
            className={`grid ${isAccountingView ? 'grid-cols-2' : 'grid-cols-3'} divide-x divide-slate-200 rounded-2xl border border-slate-200 bg-white py-2 text-center dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900`}
          >
            {!isAccountingView && (
              <div className="px-1.5">
                <div className="font-mono text-base font-bold tabular-nums text-teal-700 dark:text-teal-300">
                  {tab3Metrics.rfpAwaitingCount}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Pending RFP</div>
              </div>
            )}
            <div className="px-1.5">
              <div className="truncate font-mono text-[13px] font-bold tabular-nums text-slate-900 dark:text-white">
                {formatPesoDisplay(tab3Metrics.totalExposure)}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Exposure</div>
            </div>
            <div className="px-1.5">
              <div
                className={`font-mono text-base font-bold tabular-nums ${
                  overdueRfpCount > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {overdueRfpCount}
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Overdue</div>
            </div>
          </div>
        )}

        {/* Search & Zero-Horizontal-Scroll Mobile Filters */}
        {activeTab !== 'gcash' && activeTab !== 'losses' && activeTab !== 'borrowed' && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search account, payee, RFP No, fund, GL…"
              className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-9 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* TAB 1 FILTER & GROUP CONTROLS (Zero Horizontal Scroll) */}
          {activeTab === 'to_pay' && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-12 gap-1.5">
                <select
                  value={devFilter}
                  onChange={(e) => onDevFilterChange(e.target.value)}
                  aria-label="Filter by developer"
                  className="col-span-5 h-9 w-full min-w-0 truncate rounded-xl border border-slate-200 bg-white px-2 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="ALL">All Developers</option>
                  {developers.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => onToggleToPayGroupDue(!toPayGroupDue)}
                  className={`col-span-4 h-9 truncate rounded-xl border px-2 text-[11px] font-medium transition-colors ${
                    toPayGroupDue
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  Due Date
                </button>
                <button
                  type="button"
                  onClick={() => onToggleToPayGroupPayee(!toPayGroupPayee)}
                  className={`col-span-3 h-9 truncate rounded-xl border px-2 text-[11px] font-medium transition-colors ${
                    toPayGroupPayee
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  Payee
                </button>
              </div>

              {(toPayHasGroups || selectedRowIndices.size > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  {toPayHasGroups ? (
                    <div className="grid flex-1 grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => expandAllFlexibleGroups(toPayGroups, setExpandedToPayKeys)}
                        className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0" />
                        <span>Expand All</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedToPayKeys(new Set())}
                        className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <ChevronsDownUp className="h-3.5 w-3.5 shrink-0" />
                        <span>Collapse All</span>
                      </button>
                    </div>
                  ) : (
                    <div />
                  )}
                  {selectedRowIndices.size > 0 && allowTagToPay && (
                    <button
                      type="button"
                      onClick={onClearRowSelection}
                      className="inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-700 active:scale-[0.98] dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
                    >
                      <X className="h-3 w-3 shrink-0" />
                      <span>Deselect All ({selectedRowIndices.size})</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 2 FILTER & GROUP CONTROLS (Zero Horizontal Scroll, No CSV) */}
          {activeTab === 'for_rfp' && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={devFilter}
                  onChange={(e) => onDevFilterChange(e.target.value)}
                  aria-label="Filter by developer"
                  className="h-9 w-full min-w-0 truncate rounded-xl border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="ALL">All Developers</option>
                  {developers.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <select
                  value={sourceFundFilter}
                  onChange={(e) => onSourceFundFilterChange(e.target.value)}
                  aria-label="Filter by source fund"
                  className="h-9 w-full min-w-0 truncate rounded-xl border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="ALL">All Funds</option>
                  {allSourceFunds.map((sf) => (
                    <option key={sf} value={sf}>
                      {sf}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onToggleForRfpGroupPaid(!forRfpGroupPaid)}
                  className={`h-8 truncate rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                    forRfpGroupPaid
                      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  Group: Date Paid
                </button>
                <button
                  type="button"
                  onClick={() => onToggleForRfpGroupPayee(!forRfpGroupPayee)}
                  className={`h-8 truncate rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                    forRfpGroupPayee
                      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  Group: Payee
                </button>
              </div>

              {forRfpHasGroups && (
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => expandAllFlexibleGroups(forRfpGroups, setExpandedForRfpKeys)}
                    className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <ChevronsUpDown className="h-3.5 w-3.5 shrink-0" />
                    <span>Expand All</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedForRfpKeys(new Set())}
                    className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <ChevronsDownUp className="h-3.5 w-3.5 shrink-0" />
                    <span>Collapse All</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 3 FILTER, STATUS & COLLAPSE/EXPAND CONTROLS (Zero Horizontal Scroll) */}
          {activeTab === 'liquidation_gl' && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={devFilter}
                  onChange={(e) => onDevFilterChange(e.target.value)}
                  aria-label="Filter by developer"
                  className="h-9 w-full min-w-0 truncate rounded-xl border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="ALL">All Developers</option>
                  {developers.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <select
                  value={sourceFundFilter}
                  onChange={(e) => onSourceFundFilterChange(e.target.value)}
                  aria-label="Filter by source fund"
                  className="h-9 w-full min-w-0 truncate rounded-xl border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="ALL">All Funds</option>
                  {allSourceFunds.map((sf) => (
                    <option key={sf} value={sf}>
                      {sf}
                    </option>
                  ))}
                </select>
              </div>

              {!isAccountingView && (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1 dark:bg-slate-800">
                    {(['pending', 'replenished', 'all'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => onLiqStatusFilterChange(st)}
                        className={`min-h-[32px] rounded-lg text-[11.5px] font-semibold capitalize transition-colors ${
                          liqStatusFilter === st
                            ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                  {liqStatusFilter !== 'pending' && onLiqSortModeChange && (
                    <select
                      value={liqSortMode}
                      onChange={(e) =>
                        onLiqSortModeChange(e.target.value as 'expected_asc' | 'date_received_desc')
                      }
                      aria-label="Sort replenished items"
                      className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <option value="date_received_desc">Sort: Date Received (Latest First)</option>
                      <option value="expected_asc">Sort: Expected Date</option>
                    </select>
                  )}
                </div>
              )}

              {/* GL Status Filter & Critical Quick Toggle */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onLiqGlStatusFilterChange(
                      liqGlStatusFilter === '__CRITICAL__' ? 'ALL' : '__CRITICAL__'
                    )
                  }
                  className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors ${
                    liqGlStatusFilter === '__CRITICAL__'
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : liqCriticalCount > 0
                        ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
                        : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Critical ({liqCriticalCount})</span>
                </button>
                <select
                  value={liqGlStatusFilter}
                  onChange={(e) => onLiqGlStatusFilterChange(e.target.value)}
                  aria-label="Filter by GL Status"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-[11.5px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={liqGroupExpected}
                    onChange={(e) => onToggleLiqGroupExpected(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  Group by Expected Date
                </label>
                {onExportLiquidationCsv && (
                  <button
                    type="button"
                    onClick={onExportLiquidationCsv}
                    disabled={filteredRfpGroups.length === 0}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Download className="h-3 w-3" />
                    Export CSV
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={onOpenAllGlHistory}
                  className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-1.5 text-[11px] font-semibold text-indigo-700 active:scale-[0.98] dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                >
                  <History className="h-3.5 w-3.5 shrink-0" />
                  <span>GL ({data?.glTrackerRows?.length ?? 0})</span>
                </button>
                <button
                  type="button"
                  onClick={expandAllLiqCards}
                  disabled={filteredRfpGroups.length === 0}
                  className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-700 disabled:opacity-40 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <ChevronsUpDown className="h-3.5 w-3.5 shrink-0" />
                  <span>Expand All</span>
                </button>
                <button
                  type="button"
                  onClick={collapseAllLiqCards}
                  disabled={expandedLiqCards.size === 0 && expandedLiqGroupKeys.size === 0}
                  className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-700 disabled:opacity-40 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <ChevronsDownUp className="h-3.5 w-3.5 shrink-0" />
                  <span>Collapse All</span>
                </button>
              </div>
            </div>
          )}
        </div>
        )}

        {/* ==================== TAB 1 CARDS ==================== */}
        {activeTab === 'to_pay' && canTab1 && (
          <div className="space-y-2">
            {toPayRows.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                {loading ? 'Loading bills to pay online…' : 'All queued online bills are paid!'}
              </div>
            ) : !toPayGroupDue && !toPayGroupPayee ? (
              toPayRows.map(renderToPayCard)
            ) : (
              toPayGroups.map((grp) => {
                const isExpanded = expandedToPayKeys.has(grp.key);
                const grpRows = grp.rows || grp.subGroups?.flatMap((s) => s.rows) || [];
                const allGrpSelected =
                  grpRows.length > 0 && grpRows.every((x) => selectedRowIndices.has(x.rowIndex));

                return (
                  <section key={grp.key} className="space-y-2">
                    <div className="flex items-center gap-2 rounded-xl bg-slate-200/75 px-3 py-2 dark:bg-slate-800/80">
                      {allowTagToPay && (
                        <input
                          type="checkbox"
                          checked={allGrpSelected}
                          onChange={(e) =>
                            onToggleRowsBatchSelect(
                              grpRows.map((x) => x.rowIndex),
                              e.target.checked
                            )
                          }
                          aria-label={`Select all in ${grp.label}`}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => toggleKeyInSet(setExpandedToPayKeys, grp.key)}
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                          )}
                          <span
                            className={`truncate text-xs font-bold ${
                              grp.isUrgent
                                ? 'text-rose-700 dark:text-rose-300'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {grp.label}
                          </span>
                          <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                            · {grp.count}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                          {formatPesoDisplay(grp.total)}
                        </span>
                      </button>
                    </div>

                    {isExpanded && grp.rows && grp.rows.map(renderToPayCard)}

                    {isExpanded &&
                      grp.subGroups &&
                      grp.subGroups.map((sub) => {
                        const subExpanded = expandedToPayKeys.has(sub.key);
                        return (
                          <Fragment key={sub.key}>
                            <button
                              type="button"
                              onClick={() => toggleKeyInSet(setExpandedToPayKeys, sub.key)}
                              className="flex w-full items-center justify-between rounded-lg bg-indigo-50/70 px-2.5 py-1.5 text-left text-xs font-semibold text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                            >
                              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                {subExpanded ? (
                                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                                )}
                                <span className="truncate">
                                  {sub.label} ({sub.rows.length})
                                </span>
                              </span>
                              <span className="shrink-0 font-mono tabular-nums">
                                {formatPesoDisplay(sub.total)}
                              </span>
                            </button>
                            {subExpanded && sub.rows.map(renderToPayCard)}
                          </Fragment>
                        );
                      })}
                  </section>
                );
              })
            )}
          </div>
        )}

        {/* ==================== TAB 2 CARDS ==================== */}
        {activeTab === 'for_rfp' && (
          <div className="space-y-2">
            {forRfpRows.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                Zero left-behind bills — every paid online SOA already has an active RFP!
              </div>
            ) : !forRfpGroupPaid && !forRfpGroupPayee ? (
              forRfpRows.map(renderForRfpCard)
            ) : (
              forRfpGroups.map((grp) => {
                const isExpanded = expandedForRfpKeys.has(grp.key);
                return (
                  <section key={grp.key} className="space-y-2">
                    <button
                      type="button"
                      onClick={() => toggleKeyInSet(setExpandedForRfpKeys, grp.key)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl bg-amber-100/80 px-3 py-2 text-left dark:bg-amber-950/50"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-amber-800 dark:text-amber-300" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-amber-800 dark:text-amber-300" />
                        )}
                        <span className="truncate text-xs font-bold text-amber-950 dark:text-amber-200">
                          {grp.label}
                        </span>
                        <span className="shrink-0 text-[11px] text-amber-800/80 dark:text-amber-300/80">
                          · {grp.count}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-amber-950 dark:text-amber-100">
                        {formatPesoDisplay(grp.total)}
                      </span>
                    </button>

                    {isExpanded && grp.rows && grp.rows.map(renderForRfpCard)}

                    {isExpanded &&
                      grp.subGroups &&
                      grp.subGroups.map((sub) => {
                        const subExpanded = expandedForRfpKeys.has(sub.key);
                        return (
                          <Fragment key={sub.key}>
                            <button
                              type="button"
                              onClick={() => toggleKeyInSet(setExpandedForRfpKeys, sub.key)}
                              className="flex w-full items-center justify-between rounded-lg bg-slate-100/80 px-2.5 py-1.5 text-left text-xs font-semibold text-slate-700 dark:bg-slate-800/60 dark:text-slate-300"
                            >
                              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                {subExpanded ? (
                                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                                )}
                                <span className="truncate">
                                  {sub.label} ({sub.rows.length})
                                </span>
                              </span>
                              <span className="shrink-0 font-mono tabular-nums">
                                {formatPesoDisplay(sub.total)}
                              </span>
                            </button>
                            {subExpanded && sub.rows.map(renderForRfpCard)}
                          </Fragment>
                        );
                      })}
                  </section>
                );
              })
            )}
          </div>
        )}

        {/* ==================== TAB 3 CARDS ==================== */}
        {activeTab === 'liquidation_gl' && canTab3 && (
          <div className="space-y-2">
            {filteredRfpGroups.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                No Online RFPs match the current filter.
              </div>
            ) : liqGroupExpected ? (
              liqExpectedDateGroups.map((grp) => {
                const isGrpExpanded = expandedLiqGroupKeys.has(grp.key);
                return (
                  <section key={grp.key} className="space-y-2">
                    <button
                      type="button"
                      onClick={() => toggleKeyInSet(setExpandedLiqGroupKeys, grp.key)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl bg-teal-100/80 px-3 py-2 text-left dark:bg-teal-950/50"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isGrpExpanded ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-teal-800 dark:text-teal-300" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-teal-800 dark:text-teal-300" />
                        )}
                        <span className="truncate text-xs font-bold text-teal-950 dark:text-teal-200">
                          {grp.label}
                        </span>
                        <span className="shrink-0 text-[11px] text-teal-800/80 dark:text-teal-300/80">
                          · {grp.count}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-teal-950 dark:text-teal-100">
                        {formatPesoDisplay(grp.total)}
                      </span>
                    </button>
                    {isGrpExpanded && grp.rows.map(renderTab3Card)}
                  </section>
                );
              })
            ) : (
              filteredRfpGroups.map(renderTab3Card)
            )}
          </div>
        )}

        {/* ==================== TAB 4: BORROWED / LOSSES ==================== */}
        {(activeTab === 'borrowed' || activeTab === 'losses') && (canTab4 || canTabLosses) && (
          <div className="space-y-2.5">
            {canTab4 && canTabLosses && (
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-200/70 p-1 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => onSelectTab('borrowed')}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                    activeTab === 'borrowed'
                      ? 'bg-white text-purple-800 shadow-xs dark:bg-slate-700 dark:text-purple-200'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Borrowed ({activeBorrowedCount})
                </button>
                <button
                  type="button"
                  onClick={() => onSelectTab('losses')}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                    activeTab === 'losses'
                      ? 'bg-white text-rose-800 shadow-xs dark:bg-slate-700 dark:text-rose-200'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Losses ({lossItems.length})
                </button>
              </div>
            )}
            {activeTab === 'borrowed' && canTab4 && (
              <OnlineBorrowedPanel
                rows={data?.borrowedRows || []}
                appsScriptUrl={appsScriptUrl}
                token={deskToken}
                actorName={actorName}
                compactMobile
                syncing={loading}
                canEdit={allowTagBorrowed}
                onChanged={onRefresh}
                onNotice={onShowNotice}
              />
            )}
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
                deskToken={isEmbedded ? undefined : deskToken}
                actorUsername={actorName}
                canManage={canManageLosses}
                compactMobile
                losses={lossItems}
                eligibleNonBillSoas={eligibleNonBillSoas}
                syncing={loading}
                onChanged={onRefresh}
                onNotice={onShowNotice}
              />
            )}
          </div>
        )}

        {/* ==================== TAB 5: GCASH (VIEW ONLY) ==================== */}
        {activeTab === 'gcash' && canTabGcash && (
          <GcashLedgerView
            appsScriptUrl={appsScriptUrl}
            mode="desk"
            deskToken={deskToken}
            canManage={false}
            forceMobileLayout
          />
        )}
      </div>

      {/* Floating Multi-Select CTA Bar with Deselect All */}
      {hasFloatingCta && (
        <div
          className={
            isPreviewFrame
              ? 'shrink-0 border-t border-slate-200 bg-white/95 px-3 py-2 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95'
              : 'fixed bottom-[calc(60px+env(safe-area-inset-bottom))] left-0 right-0 z-30 border-t border-slate-200 bg-white/95 px-3 py-2 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95'
          }
        >
          {activeTab === 'to_pay' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClearRowSelection}
                className="inline-flex h-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-[11.5px] font-semibold text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                <span>Deselect All</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onOpenMarkPaidModal(toPayRows.filter((r) => selectedRowIndices.has(r.rowIndex)))
                }
                className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 active:scale-[0.98]"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  Mark {toPayTotals.selectedCount} Paid ·{' '}
                  {formatPesoDisplay(toPayTotals.selectedTotal)}
                </span>
              </button>
            </div>
          )}
          {activeTab === 'liquidation_gl' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClearRfpSelection}
                className="inline-flex h-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-[11.5px] font-semibold text-slate-700 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                <span>Deselect All</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const picked = selectablePendingRfpGroups.filter((g) =>
                    selectedRfpKeys.has(g.groupKey)
                  );
                  if (picked.length > 0) onOpenTagReplenishedModal(picked);
                }}
                className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-3 text-xs font-semibold text-white shadow-sm hover:bg-teal-700 active:scale-[0.98]"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  Tag {tab3SelectionTotals.selectedCount} ·{' '}
                  {formatPesoDisplay(tab3SelectionTotals.selectedTotal)}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Fixed Bottom 3-Tab Thumb Navigation Bar */}
      <nav
        aria-label="Online Payment Desk mobile tabs"
        className={
          isPreviewFrame
            ? `grid shrink-0 ${tabGridCols} h-[60px] border-t border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95`
            : `fixed bottom-0 left-0 right-0 z-30 grid ${tabGridCols} min-h-[60px] border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95`
        }
      >
        {canTab1 && (
          <button
            type="button"
            onClick={() => onSelectTab('to_pay')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold transition-colors ${
              activeTab === 'to_pay'
                ? 'text-indigo-700 dark:text-indigo-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <CreditCard className={tabCount >= 5 ? 'h-4 w-4' : 'h-5 w-5'} />
            <span className="whitespace-nowrap">To Pay ({toPayRows.length})</span>
          </button>
        )}
        {canTab2 && (
          <button
            type="button"
            onClick={() => onSelectTab('for_rfp')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold transition-colors ${
              activeTab === 'for_rfp'
                ? 'text-amber-700 dark:text-amber-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Clock className={tabCount >= 5 ? 'h-4 w-4' : 'h-5 w-5'} />
            <span className="whitespace-nowrap">
              {tabCount >= 5 ? `RFP (${forRfpRows.length})` : `For RFP (${forRfpRows.length})`}
            </span>
          </button>
        )}
        {canTab3 && (
          <button
            type="button"
            onClick={() => onSelectTab('liquidation_gl')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold transition-colors ${
              activeTab === 'liquidation_gl'
                ? 'text-teal-700 dark:text-teal-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Landmark className={tabCount >= 5 ? 'h-4 w-4' : 'h-5 w-5'} />
            <span className="whitespace-nowrap">
              {tabCount >= 5
                ? `Liq (${tab3Metrics.rfpAwaitingCount})`
                : `Liquidation (${tab3Metrics.rfpAwaitingCount})`}
            </span>
          </button>
        )}
        {canTab4 && (
          <button
            type="button"
            onClick={() => onSelectTab('borrowed')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold transition-colors ${
              activeTab === 'borrowed' || activeTab === 'losses'
                ? 'text-purple-700 dark:text-purple-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <HandCoins className="h-4 w-4 sm:h-5 sm:w-5" />
            <span className="whitespace-nowrap">
              {tabCount >= 5
                ? `Brw/L (${activeBorrowedCount + lossItems.length})`
                : canTabLosses
                ? `Brw/Loss (${activeBorrowedCount + lossItems.length})`
                : `Borrowed (${activeBorrowedCount})`}
            </span>
          </button>
        )}
        {canTabGcash && (
          <button
            type="button"
            onClick={() => onSelectTab('gcash')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold transition-colors ${
              activeTab === 'gcash'
                ? 'text-sky-700 dark:text-sky-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Wallet className="h-4 w-4 sm:h-5 sm:w-5" />
            <span className="whitespace-nowrap">GCash</span>
          </button>
        )}
      </nav>
    </div>
  );

  if (isPreviewFrame) {
    const scaledWidth = Math.round(402 * previewScale);
    const scaledHeight = Math.round(856 * previewScale);
    return (
      <div className="flex flex-col items-center px-3 py-2">
        <div className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
          Mobile Preview · 390×844 (9:19.5)
        </div>
        <div style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}>
          <div
            className="origin-top-left overflow-hidden rounded-[36px] border-[6px] border-slate-800 bg-slate-50 shadow-2xl dark:border-slate-700 dark:bg-slate-950"
            style={{
              width: '402px',
              height: '856px',
              transform: `scale(${previewScale})`,
            }}
          >
            {contentInner}
          </div>
        </div>
      </div>
    );
  }

  return contentInner;
}
