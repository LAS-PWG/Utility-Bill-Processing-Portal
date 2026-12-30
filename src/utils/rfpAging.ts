import { RfpBatchGroup } from '../types/billing';
import { parseSheetDateToIso } from '../services/billingService';

export type RfpAgingBucketKey = 'all' | '0-3d' | '4-7d' | '8-14d' | '15d+';
export type ConcreteRfpAgingBucket = Exclude<RfpAgingBucketKey, 'all'>;

export interface RfpGroupAgingInfo {
  days: number | null;
  bucket: ConcreteRfpAgingBucket | null;
  anchorDateIso: string;
  anchorLabel: string;
  isSettled: boolean;
  label: string;
  badgeClass: string;
}

export interface RfpAgingBucketSummary {
  key: ConcreteRfpAgingBucket;
  label: string;
  count: number;
  amount: number;
  barClass: string;
  textClass: string;
  pillClass: string;
}

export interface RfpAgingBreakdown {
  totalCount: number;
  totalAmount: number;
  oldestDays: number;
  buckets: RfpAgingBucketSummary[];
}

export interface RfpAgingDashboardSummary {
  pendingCv: RfpAgingBreakdown;
  awaitingOr: RfpAgingBreakdown;
  allOpen: RfpAgingBreakdown;
  oldestOpen: Array<{
    group: RfpBatchGroup;
    aging: RfpGroupAgingInfo;
  }>;
}

function getTodayMidnightMs(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

export function diffDaysSinceIso(isoDate: string): number | null {
  if (!isoDate) return null;
  const parsed = Date.parse(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, Math.floor((getTodayMidnightMs() - parsed) / 86400000));
}

export function classifyAgingBucket(days: number): ConcreteRfpAgingBucket {
  if (days <= 3) return '0-3d';
  if (days <= 7) return '4-7d';
  if (days <= 14) return '8-14d';
  return '15d+';
}

export function getAgingBadgeClass(bucket: ConcreteRfpAgingBucket): string {
  switch (bucket) {
    case '0-3d':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-700/60 dark:bg-emerald-950/50 dark:text-emerald-300';
    case '4-7d':
      return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-300';
    case '8-14d':
      return 'border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-700/60 dark:bg-orange-950/50 dark:text-orange-300';
    case '15d+':
      return 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700/60 dark:bg-rose-950/50 dark:text-rose-300';
  }
}

/**
 * Computes the operational aging of an RFP batch:
 * - Pending CV: days since RFP Date
 * - Cheque Released (Awaiting OR): days since CV Received Date (fallback CV Date / RFP Date)
 * - Paid / Paid & Liquidated / Cancelled: settled (not aged as open backlog)
 */
export function computeRfpGroupAging(group: RfpBatchGroup): RfpGroupAgingInfo {
  const isSettled =
    group.isCancelled ||
    group.stage === 'Paid' ||
    group.stage === 'Paid & Liquidated';

  if (isSettled) {
    return {
      days: null,
      bucket: null,
      anchorDateIso: '',
      anchorLabel: group.isCancelled ? 'Cancelled' : 'Settled',
      isSettled: true,
      label: group.isCancelled ? 'Cancelled' : 'Settled',
      badgeClass:
        'border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400',
    };
  }

  let anchorDateIso = '';
  let anchorLabel = 'since RFP';

  if (group.stage === 'Cheque Released') {
    anchorDateIso =
      parseSheetDateToIso(group.cvReceivedDate || '') ||
      parseSheetDateToIso(group.cvDate || '') ||
      parseSheetDateToIso(group.rfpDate || '') ||
      '';
    anchorLabel = group.cvReceivedDate
      ? 'since CV Rcvd'
      : group.cvDate
      ? 'since CV Date'
      : 'since RFP';
  } else {
    anchorDateIso = parseSheetDateToIso(group.rfpDate || '') || '';
    anchorLabel = 'since RFP';
  }

  const days = diffDaysSinceIso(anchorDateIso);
  if (days === null) {
    return {
      days: null,
      bucket: null,
      anchorDateIso: '',
      anchorLabel,
      isSettled: false,
      label: 'No Date',
      badgeClass:
        'border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400',
    };
  }

  const bucket = classifyAgingBucket(days);
  return {
    days,
    bucket,
    anchorDateIso,
    anchorLabel,
    isSettled: false,
    label: `${days}d`,
    badgeClass: getAgingBadgeClass(bucket),
  };
}

function buildEmptyBreakdown(): RfpAgingBreakdown {
  return {
    totalCount: 0,
    totalAmount: 0,
    oldestDays: 0,
    buckets: [
      {
        key: '0-3d',
        label: '0–3d',
        count: 0,
        amount: 0,
        barClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400',
        pillClass: getAgingBadgeClass('0-3d'),
      },
      {
        key: '4-7d',
        label: '4–7d',
        count: 0,
        amount: 0,
        barClass: 'bg-amber-400',
        textClass: 'text-amber-700 dark:text-amber-400',
        pillClass: getAgingBadgeClass('4-7d'),
      },
      {
        key: '8-14d',
        label: '8–14d',
        count: 0,
        amount: 0,
        barClass: 'bg-orange-500',
        textClass: 'text-orange-700 dark:text-orange-400',
        pillClass: getAgingBadgeClass('8-14d'),
      },
      {
        key: '15d+',
        label: '15d+',
        count: 0,
        amount: 0,
        barClass: 'bg-rose-600',
        textClass: 'text-rose-700 dark:text-rose-400',
        pillClass: getAgingBadgeClass('15d+'),
      },
    ],
  };
}

function accumulateIntoBreakdown(
  breakdown: RfpAgingBreakdown,
  amount: number,
  days: number
): void {
  const safeAmt = Number.isFinite(amount) ? amount : 0;
  breakdown.totalCount += 1;
  breakdown.totalAmount += safeAmt;
  if (days > breakdown.oldestDays) breakdown.oldestDays = days;
  const bucketKey = classifyAgingBucket(days);
  const b = breakdown.buckets.find((x) => x.key === bucketKey);
  if (b) {
    b.count += 1;
    b.amount += safeAmt;
  }
}

export function buildRfpAgingDashboardSummary(
  groups: RfpBatchGroup[]
): RfpAgingDashboardSummary {
  const pendingCv = buildEmptyBreakdown();
  const awaitingOr = buildEmptyBreakdown();
  const allOpen = buildEmptyBreakdown();
  const openEntries: Array<{ group: RfpBatchGroup; aging: RfpGroupAgingInfo }> = [];

  for (const g of groups) {
    if (g.isCancelled) continue;
    if (g.stage !== 'Pending CV' && g.stage !== 'Cheque Released') continue;
    const aging = computeRfpGroupAging(g);
    const days = aging.days ?? 0;

    accumulateIntoBreakdown(allOpen, g.totalAmount, days);
    if (g.stage === 'Pending CV') {
      accumulateIntoBreakdown(pendingCv, g.totalAmount, days);
    } else if (g.stage === 'Cheque Released') {
      accumulateIntoBreakdown(awaitingOr, g.totalAmount, days);
    }
    openEntries.push({ group: g, aging });
  }

  openEntries.sort(
    (a, b) =>
      (b.aging.days ?? -1) - (a.aging.days ?? -1) ||
      (b.group.totalAmount || 0) - (a.group.totalAmount || 0)
  );

  return {
    pendingCv,
    awaitingOr,
    allOpen,
    oldestOpen: openEntries.slice(0, 5),
  };
}
