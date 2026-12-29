import { OnlinePaymentRecord, SOA_MONTH_OPTIONS } from '../types/billing';
import { normalizeAccountKey, parseMoneyNumber } from '../services/billingService';

export interface MultiMonthSoaInfo {
  arrear?: string;
  currentDue?: string;
  totalDue?: string;
}

export interface PriorArrearTag {
  rowIndex: number;
  soaId: string;
  month: string;
  shortMonth: string;
  year: string;
  /** Compact tag label, e.g. "Oct" (or "Oct '25" when year differs from latest) */
  label: string;
  /** Non-double-counted portion attributable to this prior month */
  amount: number;
  /** Raw totalDue of that prior row */
  rawTotalDue: number;
  /** Whether this prior month's amount is accounted for in the latest SOA's encoded arrears */
  matchedInLatestArrear: boolean;
}

export type ArrearsMatchStatus =
  | 'single'
  | 'matched'
  | 'missing_arrears'
  | 'variance';

export interface ConsolidatedOnlineEntry {
  key: string;
  latestRow: OnlinePaymentRecord;
  /** Chronologically sorted oldest -> newest */
  allRows: OnlinePaymentRecord[];
  /** All rows strictly earlier than latestRow (chronologically sorted) */
  olderRows: OnlinePaymentRecord[];
  isMultiMonth: boolean;
  coveredPeriodsStr: string;
  latestTotalDue: number;
  latestEncodedArrear: number;
  latestCurrentDue: number;
  /** Non-double-counted total of olderRows after backtracking cumulative arrears chains */
  backtrackedPriorTotal: number;
  /**
   * Authoritative consolidated payable amount:
   * - If single month: latestTotalDue
   * - If latest SOA has encoded arrears matching (or including) prior months: latestTotalDue (already includes arrears)
   * - If latest SOA has ₱0 encoded arrears while prior unpaid months exist: latestTotalDue + backtrackedPriorTotal
   */
  consolidatedTotal: number;
  arrearsStatus: ArrearsMatchStatus;
  /** latestEncodedArrear - backtrackedPriorTotal */
  arrearsDelta: number;
  priorArrearTags: PriorArrearTag[];
}

const MONTH_INDEX_MAP: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const SHORT_MONTH_LABELS: Record<number, string> = {
  1: 'Jan',
  2: 'Feb',
  3: 'Mar',
  4: 'Apr',
  5: 'May',
  6: 'Jun',
  7: 'Jul',
  8: 'Aug',
  9: 'Sep',
  10: 'Oct',
  11: 'Nov',
  12: 'Dec',
};

export function onlinePeriodSortKey(year: string, month: string): number {
  const y = Number((year || '').trim()) || 0;
  const mLow = (month || '').trim().toLowerCase();
  let m = MONTH_INDEX_MAP[mLow] || 0;
  if (!m) {
    const idx = SOA_MONTH_OPTIONS.findIndex((opt) => opt.toLowerCase() === mLow);
    if (idx >= 0) m = idx + 1;
  }
  return y * 100 + m;
}

export function formatShortMonthLabel(month: string, year: string, referenceYear: string): string {
  const mLow = (month || '').trim().toLowerCase();
  const mNum = MONTH_INDEX_MAP[mLow] || 0;
  const shortMonth = mNum ? SHORT_MONTH_LABELS[mNum] : (month || '').trim().slice(0, 3) || 'Prev';
  const yTrim = (year || '').trim();
  const refYTrim = (referenceYear || '').trim();
  if (yTrim && refYTrim && yTrim !== refYTrim) {
    return `${shortMonth} '${yTrim.slice(-2)}`;
  }
  return shortMonth;
}

interface RowNumbers {
  row: OnlinePaymentRecord;
  totalDue: number;
  arrear: number;
  currentDue: number;
}

function extractRowNumbers(
  row: OnlinePaymentRecord,
  getSoaInfo: (row: OnlinePaymentRecord) => MultiMonthSoaInfo | undefined
): RowNumbers {
  const soa = getSoaInfo(row);
  const totalDue = parseMoneyNumber(row.totalDue) ?? parseMoneyNumber(soa?.totalDue) ?? 0;
  const arrear = parseMoneyNumber(soa?.arrear) ?? 0;
  const parsedCurrent = parseMoneyNumber(soa?.currentDue);
  const currentDue =
    parsedCurrent !== null && parsedCurrent >= 0
      ? parsedCurrent
      : Math.max(0, Number((totalDue - arrear).toFixed(2)));
  return { row, totalDue, arrear, currentDue };
}

/**
 * Backtracks a chronologically sorted list of older unpaid rows (oldest -> newest)
 * to compute:
 *  - each month's own non-double-counted charge (when a newer month's encoded Arrear
 *    already rolls up the preceding month's Total Due, the newer month's tag shows its
 *    own currentDue instead of double-counting the earlier month)
 *  - the exact non-double-counted prior balance across all older rows
 */
function backtrackOlderRows(
  olderNums: RowNumbers[],
  latestYear: string
): {
  backtrackedTotal: number;
  tags: Array<Omit<PriorArrearTag, 'matchedInLatestArrear'>>;
} {
  if (olderNums.length === 0) {
    return { backtrackedTotal: 0, tags: [] };
  }

  // Track which older rows are already rolled up into the next older row's Arrear
  const rolledIntoNext = new Array<boolean>(olderNums.length).fill(false);
  const ownPortion = olderNums.map((item) => item.totalDue);

  for (let i = olderNums.length - 1; i >= 1; i--) {
    const curr = olderNums[i];
    const prev = olderNums[i - 1];
    // If curr.arrear matches prev.totalDue (cumulative utility statement chain),
    // then prev is already inside curr.totalDue — split curr's display portion to its currentDue.
    if (curr.arrear > 0 && Math.abs(curr.arrear - prev.totalDue) <= 0.015) {
      rolledIntoNext[i - 1] = true;
      ownPortion[i] = curr.currentDue > 0 ? curr.currentDue : Math.max(0, curr.totalDue - curr.arrear);
    } else if (curr.arrear > 0 && i >= 2) {
      // Also check if curr.arrear matches sum of all preceding un-rolled totalDues
      let sumPreceding = 0;
      for (let j = 0; j < i; j++) {
        sumPreceding += ownPortion[j];
      }
      if (Math.abs(curr.arrear - sumPreceding) <= 0.015) {
        for (let j = 0; j < i; j++) rolledIntoNext[j] = true;
        ownPortion[i] =
          curr.currentDue > 0 ? curr.currentDue : Math.max(0, curr.totalDue - curr.arrear);
      }
    }
  }

  // Non-double-counted total: sum only rows NOT already rolled into a later older row's totalDue
  let backtrackedTotal = 0;
  for (let i = 0; i < olderNums.length; i++) {
    if (!rolledIntoNext[i]) {
      backtrackedTotal += olderNums[i].totalDue;
    }
  }
  backtrackedTotal = Number(backtrackedTotal.toFixed(2));

  const tags = olderNums.map((item, idx) => {
    const mLow = (item.row.month || '').trim().toLowerCase();
    const mNum = MONTH_INDEX_MAP[mLow] || 0;
    const shortMonth = mNum
      ? SHORT_MONTH_LABELS[mNum]
      : (item.row.month || '').trim().slice(0, 3) || 'Prev';
    return {
      rowIndex: item.row.rowIndex,
      soaId: item.row.soaId,
      month: item.row.month,
      shortMonth,
      year: item.row.year,
      label: formatShortMonthLabel(item.row.month, item.row.year, latestYear),
      amount: Number((ownPortion[idx] ?? item.totalDue).toFixed(2)),
      rawTotalDue: Number(item.totalDue.toFixed(2)),
    };
  });

  return { backtrackedTotal, tags };
}

/**
 * Evaluates a single account's unpaid online rows (1 or more months) into a
 * single ConsolidatedOnlineEntry anchored on the most current (latest) month.
 */
export function buildConsolidatedOnlineEntry(
  accountRows: OnlinePaymentRecord[],
  getSoaInfo: (row: OnlinePaymentRecord) => MultiMonthSoaInfo | undefined
): ConsolidatedOnlineEntry {
  const sorted = [...accountRows].sort((a, b) => {
    const pDiff = onlinePeriodSortKey(a.year, a.month) - onlinePeriodSortKey(b.year, b.month);
    if (pDiff !== 0) return pDiff;
    return a.rowIndex - b.rowIndex;
  });

  const latestRow = sorted[sorted.length - 1];
  const olderRows = sorted.slice(0, -1);
  const latestNum = extractRowNumbers(latestRow, getSoaInfo);
  const olderNums = olderRows.map((r) => extractRowNumbers(r, getSoaInfo));
  const normAcct = normalizeAccountKey(latestRow.accountNo);
  const key = normAcct || `row-${latestRow.rowIndex}`;
  const coveredPeriodsStr = sorted
    .map((r) => `${r.month} ${r.year}`.trim())
    .filter(Boolean)
    .join(', ');

  if (olderRows.length === 0) {
    return {
      key,
      latestRow,
      allRows: sorted,
      olderRows: [],
      isMultiMonth: false,
      coveredPeriodsStr,
      latestTotalDue: Number(latestNum.totalDue.toFixed(2)),
      latestEncodedArrear: Number(latestNum.arrear.toFixed(2)),
      latestCurrentDue: Number(latestNum.currentDue.toFixed(2)),
      backtrackedPriorTotal: 0,
      consolidatedTotal: Number(latestNum.totalDue.toFixed(2)),
      arrearsStatus: 'single',
      arrearsDelta: 0,
      priorArrearTags: [],
    };
  }

  const { backtrackedTotal, tags } = backtrackOlderRows(olderNums, latestRow.year);
  const latestArrear = Number(latestNum.arrear.toFixed(2));
  const latestTotal = Number(latestNum.totalDue.toFixed(2));
  const delta = Number((latestArrear - backtrackedTotal).toFixed(2));

  // Determine match status by backtracking latest SOA's encoded arrears against older months
  let arrearsStatus: ArrearsMatchStatus;
  let consolidatedTotal: number;
  const matchedFlags = new Array<boolean>(tags.length).fill(false);

  if (latestArrear <= 0.009) {
    // Latest SOA does NOT have arrears encoded yet -> add backtracked prior balance so payer doesn't underpay
    arrearsStatus = 'missing_arrears';
    consolidatedTotal = Number((latestTotal + backtrackedTotal).toFixed(2));
  } else if (Math.abs(delta) <= 0.015) {
    // Exact match: latest SOA's encoded arrears equals the backtracked prior month(s)!
    // Latest Total Due ALREADY includes the arrears.
    arrearsStatus = 'matched';
    consolidatedTotal = latestTotal;
    matchedFlags.fill(true);
  } else {
    // Latest SOA has arrears > 0, check if it matches a trailing subset (e.g. immediately preceding month)
    const immPrev = olderNums[olderNums.length - 1];
    if (immPrev && Math.abs(latestArrear - immPrev.totalDue) <= 0.015) {
      matchedFlags[tags.length - 1] = true;
    } else {
      // Walk backward accumulating own portions to mark any matched prefix/suffix
      let running = 0;
      for (let i = tags.length - 1; i >= 0; i--) {
        running = Number((running + tags[i].amount).toFixed(2));
        if (Math.abs(latestArrear - running) <= 0.015) {
          for (let j = i; j < tags.length; j++) matchedFlags[j] = true;
          break;
        }
      }
    }
    arrearsStatus = 'variance';
    // Keep latestTotal as default payable because biller statement already carries an arrears figure
    // (e.g. penalty/interest or partial prior credit), while surfacing the exact delta warning.
    consolidatedTotal = latestTotal;
  }

  const priorArrearTags: PriorArrearTag[] = tags.map((t, idx) => ({
    ...t,
    matchedInLatestArrear: matchedFlags[idx],
  }));

  return {
    key,
    latestRow,
    allRows: sorted,
    olderRows,
    isMultiMonth: true,
    coveredPeriodsStr,
    latestTotalDue: latestTotal,
    latestEncodedArrear: latestArrear,
    latestCurrentDue: Number(latestNum.currentDue.toFixed(2)),
    backtrackedPriorTotal: backtrackedTotal,
    consolidatedTotal,
    arrearsStatus,
    arrearsDelta: delta,
    priorArrearTags,
  };
}

/**
 * Consolidates a list of queued unpaid Online_Payment rows by normalized Account No
 * (or canonical equivalent account key when provided), returning one ConsolidatedOnlineEntry
 * per account anchored on its latest billing month.
 */
export function consolidateOnlineRowsToLatest(
  rows: OnlinePaymentRecord[],
  getSoaInfo: (row: OnlinePaymentRecord) => MultiMonthSoaInfo | undefined,
  getAccountGroupKey?: (row: OnlinePaymentRecord) => string
): ConsolidatedOnlineEntry[] {
  const byAccount = new Map<string, OnlinePaymentRecord[]>();
  for (const r of rows) {
    const customKey = getAccountGroupKey ? getAccountGroupKey(r) : '';
    const k = customKey || normalizeAccountKey(r.accountNo) || `row-${r.rowIndex}`;
    const list = byAccount.get(k) || [];
    list.push(r);
    byAccount.set(k, list);
  }
  const entries: ConsolidatedOnlineEntry[] = [];
  for (const list of byAccount.values()) {
    entries.push(buildConsolidatedOnlineEntry(list, getSoaInfo));
  }
  return entries;
}

/**
 * Smart multi-month arrears-backtracking helper for raw SOA arrays
 * (used by OnlinePaymentWorkbench's Inspect -> Consolidate button).
 */
export function computeConsolidatedSoaTotal(
  siblingSoas: Array<{
    month: string;
    year: string;
    arrear?: string;
    currentDue?: string;
    totalDue?: string;
  }>
): {
  latestIndex: number;
  sorted: Array<{
    month: string;
    year: string;
    arrear?: string;
    currentDue?: string;
    totalDue?: string;
  }>;
  consolidatedTotal: number;
  backtrackedPriorTotal: number;
  latestEncodedArrear: number;
  arrearsStatus: ArrearsMatchStatus;
} {
  const sorted = [...siblingSoas].sort(
    (a, b) => onlinePeriodSortKey(a.year, a.month) - onlinePeriodSortKey(b.year, b.month)
  );
  if (sorted.length === 0) {
    return {
      latestIndex: -1,
      sorted,
      consolidatedTotal: 0,
      backtrackedPriorTotal: 0,
      latestEncodedArrear: 0,
      arrearsStatus: 'single',
    };
  }
  const fakeRows: OnlinePaymentRecord[] = sorted.map((s, idx) => ({
    rowIndex: idx + 1,
    soaId: `tmp-${idx}`,
    type: 'Bills',
    year: s.year,
    month: s.month,
    accountNo: 'SAME',
    payee: '',
    developer: '',
    dueDate: '',
    amountBeforeDue: '',
    totalDue: s.totalDue || '',
    payType: 'Online',
    status: 'Pending',
    link: '',
    dateAdded: '',
    addedBy: '',
    cells: {},
  }));
  const entry = buildConsolidatedOnlineEntry(fakeRows, (r) => sorted[r.rowIndex - 1]);
  return {
    latestIndex: sorted.length - 1,
    sorted,
    consolidatedTotal: entry.consolidatedTotal,
    backtrackedPriorTotal: entry.backtrackedPriorTotal,
    latestEncodedArrear: entry.latestEncodedArrear,
    arrearsStatus: entry.arrearsStatus,
  };
}
