import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Download,
  HandCoins,
  Printer,
  RefreshCw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  OnlineBorrowedRecord,
  OnlinePaymentRecord,
  OnlineReplenishmentRecord,
  RfpRecord,
} from '../types/billing';
import {
  buildRfpCompositeKey,
  getPartialPaymentSummary,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  matchesAccountAwareQuery,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import { fetchOnlineBorrowedRecords } from '../services/onlineDeskService';
import { fetchPortalGcashLedger } from '../services/gcashLedgerService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { exportRowsToCsv, formatDisplayDate } from '../utils/billingUi';
import { NumericDateInput } from './NumericDateInput';

interface OnlineReportPanelProps {
  snapshot: BillingWorkspaceSnapshot | null;
  dbConfig: DatabaseConfig;
  loading: boolean;
  onRefresh: () => void;
}

type DateBasis = 'paymentDate' | 'dueDate' | 'dateAdded' | 'rfpDate';
type ReportStatusBucket =
  | 'ALL'
  | 'PENDING'
  | 'FOR_RFP'
  | 'RFP_CREATED'
  | 'REPLENISHED'
  | 'CONTESTED'
  | 'MOVED_TO_CHEQUE'
  | 'CONSOLIDATED';

type VarianceFilter =
  | 'ALL'
  | 'ANY_VARIANCE'
  | 'SOA_NEQ_PAID'
  | 'PAID_NEQ_RFP'
  | 'SOA_NEQ_RFP'
  | 'BEFORE_DUE_MATCH'
  | 'MIGRATED_ONLY';

const EPSILON = 0.01;

function formatNum(value: number): string {
  const safe = Object.is(value, -0) || Math.abs(value) < 0.0005 ? 0 : value;
  const isNeg = safe < 0;
  const formatted = Math.abs(safe).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return isNeg ? `-${formatted}` : formatted;
}

function formatSignedDiff(value: number): string {
  if (Math.abs(value) < EPSILON) return '0.00';
  return value > 0 ? `+${formatNum(value)}` : formatNum(value);
}

function normRfpKey(dev: string, rfpNo: string): string {
  return `${(dev || '').trim().toLowerCase()}-${(rfpNo || '').trim().toLowerCase()}`.replace(
    /\s+/g,
    ''
  );
}

function isNonBillFeeType(txType: string): boolean {
  const low = (txType || '').trim().toLowerCase();
  if (!low || low === 'bills' || low === 'bill' || low === 'advance payment') return false;
  return (
    low.includes('fee') ||
    low.includes('surcharge') ||
    low.includes('penalt') ||
    low.includes('recon') ||
    low.includes('lbc') ||
    low.includes('charge')
  );
}

interface EnrichedOnlineReportRow {
  row: OnlinePaymentRecord;
  site: string;
  periodLabel: string;
  isMigrated: boolean;
  // Stage 1: Original SOA values
  hasLinkedSoa: boolean;
  soaTotalDue: number | null;
  soaBeforeDue: number | null;
  soaDueDateIso: string;
  // Stage 1b: Online_Payment queued/overridden due
  encodedDue: number;
  hasOnlineQueueOverride: boolean;
  // Stage 2: Actual Paid
  actualPaid: number;
  txFee: number;
  trFee: number;
  otherFees: number;
  otherFeeDetails: string[];
  totalPaid: number;
  matchedBeforeDue: boolean;
  // Stage 3: What is in RFP
  hasRfp: boolean;
  rfpBillAmount: number;
  rfpFeeAmount: number;
  rfpTotalAmount: number;
  // Variances
  diffPaidVsSoa: number | null; // actualPaid - soaTotalDue
  diffRfpVsTotalPaid: number | null; // rfpTotalAmount - totalPaid
  diffRfpVsSoa: number | null; // rfpBillAmount - soaTotalDue
  hasSoaPaidVariance: boolean; // ignores exact Before-Due matches
  hasPaidRfpVariance: boolean;
  hasSoaRfpVariance: boolean; // ignores exact Before-Due matches
  hasAnyVariance: boolean;
  hasFeeDoubleCount: boolean; // Actual Paid on Online_Payment already includes Tx/Transfer Fees
  // Metadata
  sourceFund: string;
  paymentDateIso: string;
  dueDateIso: string;
  dateAddedIso: string;
  rfpNo: string;
  rfpDateIso: string;
  cvNo: string;
  cvDateIso: string;
  replenishmentStatus: string;
  dateReplenishedIso: string;
  bucket: Exclude<ReportStatusBucket, 'ALL'>;
  bucketLabel: string;
  isPaid: boolean;
  isReplenished: boolean;
  remarks: string;
}

export function OnlineReportPanel({
  snapshot,
  dbConfig,
  loading,
  onRefresh,
}: OnlineReportPanelProps) {
  const [borrowedRows, setBorrowedRows] = useState<OnlineBorrowedRecord[]>([]);
  const [gcashBalance, setGcashBalance] = useState<{ balance: number; dateIso: string } | null>(null);
  const [dateBasis, setDateBasis] = useState<DateBasis>('paymentDate');

  useEffect(() => {
    if (!dbConfig.appsScriptUrl) return;
    let active = true;
    fetchOnlineBorrowedRecords(dbConfig.appsScriptUrl)
      .then((rows) => {
        if (active) setBorrowedRows(rows);
      })
      .catch(() => {
        // non-blocking if Online_Borrowed is not yet initialized
      });
    fetchPortalGcashLedger(dbConfig.appsScriptUrl)
      .then((ws) => {
        if (active) {
          setGcashBalance({
            balance: ws.currentBalance,
            dateIso: ws.dailySummary.length > 0 ? ws.dailySummary[0].dateIso : '',
          });
        }
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      active = false;
    };
  }, [dbConfig.appsScriptUrl, snapshot?.loadedAt]);

  const borrowedSummary = useMemo(() => {
    let activeCount = 0;
    let returnedCount = 0;
    let totalOutstanding = 0;
    let totalReturned = 0;
    for (const r of borrowedRows) {
      const amt = parseMoneyNumber(r.amount) ?? 0;
      const ret = parseMoneyNumber(r.amountReturned) ?? 0;
      const isRet =
        (r.status || '').trim().toLowerCase() === 'returned' || (amt > 0 && ret >= amt - 0.005);
      if (isRet) {
        returnedCount += 1;
        totalReturned += ret > 0 ? ret : amt;
      } else {
        activeCount += 1;
        totalReturned += ret;
        totalOutstanding += Math.max(0, amt - ret);
      }
    }
    return { activeCount, returnedCount, totalOutstanding, totalReturned };
  }, [borrowedRows]);

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [statusFilter, setStatusFilter] = useState<ReportStatusBucket>('ALL');
  const [varianceFilter, setVarianceFilter] = useState<VarianceFilter>('ALL');
  const [sourceFundFilter, setSourceFundFilter] = useState('ALL');
  const [developerFilter, setDeveloperFilter] = useState('ALL');
  const [payeeFilter, setPayeeFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const enrichedRows = useMemo<EnrichedOnlineReportRow[]>(() => {
    if (!snapshot) return [];

    const soaById = new Map<string, (typeof snapshot.soaAll)[number]>();
    const soaByPeriodAcct = new Map<string, (typeof snapshot.soaAll)[number]>();
    const deskFeeSoasByPeriodAcct = new Map<string, Array<(typeof snapshot.soaAll)[number]>>();
    for (const s of snapshot.soaAll || []) {
      const sIdLow = (s.soaId || '').trim().toLowerCase();
      if (sIdLow) soaById.set(sIdLow, s);
      const pk = `${normalizeAccountKey(s.accountNo)}|${(s.year || '').trim()}|${(s.month || '')
        .trim()
        .toLowerCase()}`;
      if (!s.isCancelled && !s.isLoss && sIdLow.startsWith('soa-fee-') && pk) {
        const list = deskFeeSoasByPeriodAcct.get(pk) || [];
        list.push(s);
        deskFeeSoasByPeriodAcct.set(pk, list);
      } else if (!s.isCancelled && !isNonBillFeeType(s.type) && pk && !soaByPeriodAcct.has(pk)) {
        soaByPeriodAcct.set(pk, s);
      }
    }
    const consumedDeskFeeSoaIds = new Set<string>();

    const opSoaIdSet = new Set<string>(
      (snapshot.onlinePaymentRows || [])
        .map((r) => (r.soaId || '').trim().toLowerCase())
        .filter(Boolean)
    );

    const activeRfps = (snapshot.rfpAll || []).filter((r) => !r.isCancelled);
    const rfpBySoaId = new Map<string, RfpRecord>();
    const rfpByPeriodAcct = new Map<string, RfpRecord>();
    const rfpsByRfpAcctPeriod = new Map<string, RfpRecord[]>();

    for (const r of activeRfps) {
      if (r.requestId) {
        rfpBySoaId.set(r.requestId.trim().toLowerCase(), r);
      }
      const acctKey = normalizeAccountKey(r.accountNo);
      const yr = (r.year || '').trim();
      const mo = (r.month || '').trim().toLowerCase();
      const pk = `${acctKey}|${yr}|${mo}`;
      if (pk && !isNonBillFeeType(r.transactionType) && !rfpByPeriodAcct.has(pk)) {
        rfpByPeriodAcct.set(pk, r);
      }
      if (r.rfpNo) {
        const rapKey = `${buildRfpCompositeKey(r.developer, r.rfpNo)}|${pk}`;
        const list = rfpsByRfpAcctPeriod.get(rapKey) || [];
        list.push(r);
        rfpsByRfpAcctPeriod.set(rapKey, list);
      }
    }

    const replByKey = new Map<string, OnlineReplenishmentRecord>();
    for (const rep of snapshot.onlineReplenishmentRows || []) {
      if (rep.rfpKey) {
        replByKey.set(rep.rfpKey.trim().toLowerCase().replace(/\s+/g, ''), rep);
      }
      if (rep.developer && rep.rfpNo) {
        replByKey.set(normRfpKey(rep.developer, rep.rfpNo), rep);
      }
    }

    const out: EnrichedOnlineReportRow[] = [];
    for (const op of snapshot.onlinePaymentRows || []) {
      const opSoaLow = (op.soaId || '').trim().toLowerCase();
      const pk = `${normalizeAccountKey(op.accountNo)}|${(op.year || '').trim()}|${(op.month || '')
        .trim()
        .toLowerCase()}`;
      const soa = (opSoaLow ? soaById.get(opSoaLow) : undefined) || soaByPeriodAcct.get(pk);
      const rfp = (opSoaLow ? rfpBySoaId.get(opSoaLow) : undefined) || rfpByPeriodAcct.get(pk);

      const repKey = rfp ? normRfpKey(rfp.developer || op.developer, rfp.rfpNo) : '';
      const repl = repKey ? replByKey.get(repKey) : undefined;

      const isMigrated =
        opSoaLow.startsWith('mig-') ||
        (soa?.soaId || '').trim().toLowerCase().startsWith('mig-') ||
        (op.addedBy || '').trim().toLowerCase().includes('cutover');

      const stLow = (op.status || '').trim().toLowerCase();
      const isMovedCheque = isMovedToChequeStatus(op.status);
      const isConsolidated = stLow.includes('consolidated into');
      const isContested = stLow === 'contested' || Boolean(soa?.isContested);
      const isPaid = !isMovedCheque && !isConsolidated && isOnlinePaymentRecordPaid(op);
      const hasRfp = Boolean(rfp && rfp.rfpNo);
      const isReplenished = Boolean(
        repl && (repl.replenishmentStatus || '').trim().toLowerCase() === 'replenished'
      );

      const partialSummary = getPartialPaymentSummary(op, parseMoneyNumber(op.totalDue) ?? 0);
      let bucket: Exclude<ReportStatusBucket, 'ALL'> = 'PENDING';
      let bucketLabel =
        partialSummary.paidSoFar > 0
          ? `Partially Paid (${partialSummary.tranches.length || 1} tx)`
          : 'Pending / To Pay';
      if (isMovedCheque) {
        bucket = 'MOVED_TO_CHEQUE';
        bucketLabel = 'Moved to Cheque';
      } else if (isConsolidated) {
        bucket = 'CONSOLIDATED';
        bucketLabel = 'Consolidated';
      } else if (isContested) {
        bucket = 'CONTESTED';
        bucketLabel = 'Contested';
      } else if (isReplenished) {
        bucket = 'REPLENISHED';
        bucketLabel = 'Replenished';
      } else if (hasRfp) {
        bucket = 'RFP_CREATED';
        bucketLabel = 'RFP Created';
      } else if (isPaid) {
        bucket = 'FOR_RFP';
        bucketLabel = 'Paid Online (For RFP)';
      }

      // Stage 1: Original SOA values
      const hasLinkedSoa = Boolean(soa);
      const soaTotalDue = soa
        ? parseMoneyNumber(soa.totalDue) ?? parseMoneyNumber(soa.currentDue)
        : null;
      const soaBeforeDueRaw = soa ? parseMoneyNumber(soa.amountBeforeDue) : null;
      const soaBeforeDue =
        soaBeforeDueRaw !== null && soaBeforeDueRaw > 0 ? soaBeforeDueRaw : null;
      const soaDueDateIso = soa ? parseSheetDateToIso(soa.dueDate || '') || (soa.dueDate || '') : '';

      // Stage 1b: Online_Payment queued due
      const encodedDue = parseMoneyNumber(op.totalDue) ?? 0;
      const hasOnlineQueueOverride =
        soaTotalDue !== null && Math.abs(encodedDue - soaTotalDue) >= EPSILON;

      // Stage 2: Actual Paid (+ Transaction Fee, Transfer Fee, and Online Desk Other Fees / Penalties)
      const actualPaidRaw = parseMoneyNumber(op.actualAmountPaid);
      const isPartiallyPaidRow = !isPaid && partialSummary.paidSoFar > 0;
      const actualPaid = isPaid
        ? actualPaidRaw !== null && actualPaidRaw > 0
          ? actualPaidRaw
          : encodedDue
        : isPartiallyPaidRow
          ? partialSummary.paidSoFar
          : 0;
      let txFee = isPaid
        ? parseMoneyNumber(op.transactionFee) ?? 0
        : isPartiallyPaidRow
          ? partialSummary.txFeesSoFar
          : 0;
      let trFee = isPaid
        ? parseMoneyNumber(op.transferFee) ?? 0
        : isPartiallyPaidRow
          ? partialSummary.trFeesSoFar
          : 0;
      let otherFees = 0;
      const otherFeeDetails: string[] = [];

      if (isPaid && pk) {
        const linkedDeskFees = deskFeeSoasByPeriodAcct.get(pk) || [];
        for (const feeSoa of linkedDeskFees) {
          const feeIdLow = (feeSoa.soaId || '').trim().toLowerCase();
          if (!feeIdLow || opSoaIdSet.has(feeIdLow) || consumedDeskFeeSoaIds.has(feeIdLow)) {
            continue;
          }
          const feeAmt = parseMoneyNumber(feeSoa.totalDue) ?? parseMoneyNumber(feeSoa.currentDue) ?? 0;
          if (feeAmt <= 0) continue;
          const feeType = (feeSoa.type || '').trim();
          const feeTypeLow = feeType.toLowerCase();
          consumedDeskFeeSoaIds.add(feeIdLow);
          if (feeTypeLow === 'transaction fee') {
            if (txFee <= 0) txFee = feeAmt;
          } else if (feeTypeLow === 'transfer fee') {
            if (trFee <= 0) trFee = feeAmt;
          } else {
            otherFees = Number((otherFees + feeAmt).toFixed(2));
            otherFeeDetails.push(`${feeType || 'Other Fee'}: ${formatNum(feeAmt)}`);
          }
        }
      }
      const totalPaid = Number((actualPaid + txFee + trFee + otherFees).toFixed(2));

      const matchedBeforeDue = Boolean(
        isPaid &&
          soaBeforeDue !== null &&
          soaTotalDue !== null &&
          Math.abs(soaBeforeDue - soaTotalDue) >= EPSILON &&
          Math.abs(actualPaid - soaBeforeDue) < EPSILON
      );

      // Stage 3: What is in RFP (Bill row + connected non-bill fee rows on the same RFP + account + period)
      let rfpBillAmount = 0;
      let rfpFeeAmount = 0;
      if (hasRfp && rfp) {
        rfpBillAmount = parseMoneyNumber(rfp.rfpAmount) ?? 0;
        const rfpPk = `${normalizeAccountKey(rfp.accountNo)}|${(rfp.year || '').trim()}|${(
          rfp.month || ''
        )
          .trim()
          .toLowerCase()}`;
        const rapKey = `${buildRfpCompositeKey(rfp.developer, rfp.rfpNo)}|${rfpPk}`;
        const siblings = rfpsByRfpAcctPeriod.get(rapKey) || [];
        for (const sib of siblings) {
          if (sib.rowIndex === rfp.rowIndex) continue;
          const sibReqLow = (sib.requestId || '').trim().toLowerCase();
          if (sibReqLow && opSoaIdSet.has(sibReqLow)) continue;
          if (isNonBillFeeType(sib.transactionType)) {
            rfpFeeAmount += parseMoneyNumber(sib.rfpAmount) ?? 0;
          }
        }
      }
      const rfpTotalAmount = rfpBillAmount + rfpFeeAmount;

      // Variances
      const diffPaidVsSoa =
        isPaid && soaTotalDue !== null ? Number((actualPaid - soaTotalDue).toFixed(2)) : null;
      const diffRfpVsTotalPaid =
        isPaid && hasRfp ? Number((rfpTotalAmount - totalPaid).toFixed(2)) : null;
      const diffRfpVsSoa =
        hasRfp && soaTotalDue !== null ? Number((rfpBillAmount - soaTotalDue).toFixed(2)) : null;

      const rfpMatchedBeforeDue = Boolean(
        hasRfp &&
          soaBeforeDue !== null &&
          soaTotalDue !== null &&
          Math.abs(soaBeforeDue - soaTotalDue) >= EPSILON &&
          Math.abs(rfpBillAmount - soaBeforeDue) < EPSILON
      );

      const hasSoaPaidVariance = Boolean(
        diffPaidVsSoa !== null && Math.abs(diffPaidVsSoa) >= EPSILON && !matchedBeforeDue
      );
      const hasPaidRfpVariance = Boolean(
        diffRfpVsTotalPaid !== null && Math.abs(diffRfpVsTotalPaid) >= EPSILON
      );
      const hasSoaRfpVariance = Boolean(
        diffRfpVsSoa !== null && Math.abs(diffRfpVsSoa) >= EPSILON && !rfpMatchedBeforeDue
      );
      const hasAnyVariance = hasSoaPaidVariance || hasPaidRfpVariance || hasSoaRfpVariance;
      const feesTotal = Number((txFee + trFee + otherFees).toFixed(2));
      const hasFeeDoubleCount = Boolean(
        isPaid &&
          feesTotal > 0 &&
          ((hasRfp &&
            rfpBillAmount > 0 &&
            Math.abs(actualPaid - (rfpBillAmount + feesTotal)) < EPSILON) ||
            (soaTotalDue !== null &&
              Math.abs(actualPaid - (soaTotalDue + feesTotal)) < EPSILON))
      );

      const sourceFund =
        (op.sourceFund || '').trim() ||
        (op.channelSourceFund || '').trim() ||
        (repl?.sourceFund || '').trim() ||
        '';

      const remarkParts: string[] = [];
      if ((op.paymentRemarks || '').trim()) remarkParts.push((op.paymentRemarks || '').trim());
      const coveredPeriodsRaw = (
        op.cells?.['CoveredPeriods'] ||
        op.cells?.['Covered Periods'] ||
        ''
      ).trim();
      if (coveredPeriodsRaw) {
        remarkParts.push(`Covers: ${coveredPeriodsRaw}`);
      }
      if (soa?.contestReason) remarkParts.push(`Contested: ${soa.contestReason}`);
      if (isConsolidated && !remarkParts.some((p) => p.toLowerCase().includes('consolidated'))) {
        remarkParts.push(op.status);
      }

      out.push({
        row: op,
        site: soa?.site || '',
        periodLabel: `${op.month || ''} ${op.year || ''}`.trim(),
        isMigrated,
        hasLinkedSoa,
        soaTotalDue,
        soaBeforeDue,
        soaDueDateIso,
        encodedDue,
        hasOnlineQueueOverride,
        actualPaid,
        txFee,
        trFee,
        otherFees,
        otherFeeDetails,
        totalPaid,
        matchedBeforeDue,
        hasRfp,
        rfpBillAmount,
        rfpFeeAmount,
        rfpTotalAmount,
        diffPaidVsSoa,
        diffRfpVsTotalPaid,
        diffRfpVsSoa,
        hasSoaPaidVariance,
        hasPaidRfpVariance,
        hasSoaRfpVariance,
        hasAnyVariance,
        hasFeeDoubleCount,
        sourceFund,
        paymentDateIso: parseSheetDateToIso(op.paymentDate || '') || (op.paymentDate || ''),
        dueDateIso: parseSheetDateToIso(op.dueDate || '') || (op.dueDate || ''),
        dateAddedIso: parseSheetDateToIso(op.dateAdded || '') || (op.dateAdded || ''),
        rfpNo: rfp?.rfpNo || '',
        rfpDateIso: parseSheetDateToIso(rfp?.rfpDate || '') || (rfp?.rfpDate || ''),
        cvNo: rfp?.cvNumber || '',
        cvDateIso: parseSheetDateToIso(rfp?.cvDate || '') || (rfp?.cvDate || ''),
        replenishmentStatus:
          repl?.replenishmentStatus ||
          (hasRfp ? 'For Replenishment' : isPaid ? 'Awaiting RFP' : '—'),
        dateReplenishedIso:
          parseSheetDateToIso(repl?.dateReplenished || '') || (repl?.dateReplenished || ''),
        bucket,
        bucketLabel,
        isPaid,
        isReplenished,
        remarks: remarkParts.join(' · '),
      });
    }

    return out.sort((a, b) => {
      const da = a.paymentDateIso || a.dueDateIso || a.dateAddedIso || '';
      const db = b.paymentDateIso || b.dueDateIso || b.dateAddedIso || '';
      return db.localeCompare(da) || b.row.rowIndex - a.row.rowIndex;
    });
  }, [snapshot]);

  const filterOptions = useMemo(() => {
    const funds = new Set<string>();
    const devs = new Set<string>();
    const payees = new Set<string>();
    for (const r of enrichedRows) {
      if (r.sourceFund) funds.add(r.sourceFund);
      if (r.row.developer) devs.add(r.row.developer.trim().toUpperCase());
      if (r.row.payee) payees.add(r.row.payee.trim());
    }
    return {
      funds: Array.from(funds).sort(),
      devs: Array.from(devs).sort(),
      payees: Array.from(payees).sort(),
    };
  }, [enrichedRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedRows.filter((item) => {
      if (statusFilter !== 'ALL' && item.bucket !== statusFilter) return false;
      if (varianceFilter === 'ANY_VARIANCE' && !item.hasAnyVariance) return false;
      if (varianceFilter === 'SOA_NEQ_PAID' && !item.hasSoaPaidVariance) return false;
      if (varianceFilter === 'PAID_NEQ_RFP' && !item.hasPaidRfpVariance) return false;
      if (varianceFilter === 'SOA_NEQ_RFP' && !item.hasSoaRfpVariance) return false;
      if (varianceFilter === 'BEFORE_DUE_MATCH' && !item.matchedBeforeDue) return false;
      if (varianceFilter === 'MIGRATED_ONLY' && !item.isMigrated) return false;

      if (sourceFundFilter !== 'ALL' && item.sourceFund !== sourceFundFilter) return false;
      if (
        developerFilter !== 'ALL' &&
        (item.row.developer || '').trim().toUpperCase() !== developerFilter
      ) {
        return false;
      }
      if (payeeFilter !== 'ALL' && (item.row.payee || '').trim() !== payeeFilter) return false;

      if (fromDate || toDate) {
        const d =
          dateBasis === 'paymentDate'
            ? item.paymentDateIso
            : dateBasis === 'dueDate'
              ? item.dueDateIso
              : dateBasis === 'rfpDate'
                ? item.rfpDateIso
                : item.dateAddedIso;
        if (!d) return false;
        if (fromDate && d < fromDate) return false;
        if (toDate && d > toDate) return false;
      }

      if (q) {
        const hay = [
          item.row.soaId,
          item.row.accountNo,
          item.row.payee,
          item.row.developer,
          item.site,
          item.periodLabel,
          item.sourceFund,
          item.row.paymentRef,
          item.row.paidBy,
          item.rfpNo,
          item.cvNo,
          item.bucketLabel,
          item.remarks,
        ].join(' ');
        if (!matchesAccountAwareQuery(hay, item.row.accountNo, q, snapshot)) return false;
      }

      return true;
    });
  }, [
    enrichedRows,
    snapshot,
    statusFilter,
    varianceFilter,
    sourceFundFilter,
    developerFilter,
    payeeFilter,
    fromDate,
    toDate,
    dateBasis,
    search,
  ]);

  const summary = useMemo(() => {
    let originalSoaTotal = 0;
    let encodedTotal = 0;
    let paidPrincipal = 0;
    let totalFees = 0;
    let grandTotalPaid = 0;
    let rfpTotal = 0;
    let rfpRowCount = 0;
    let paidForRfpComparison = 0;
    let varianceCount = 0;
    let paidRfpVarianceCount = 0;
    let beforeDueMatchCount = 0;
    let replenishedTotal = 0;
    let unreplenishedTotal = 0;
    let toPayTotal = 0;
    let toPayCount = 0;
    let forRfpTotal = 0;
    let forRfpCount = 0;
    let forLiqTotal = 0;
    let forLiqCount = 0;
    for (const r of enrichedRows) {
      if (r.bucket === 'PENDING') {
        const rem = getPartialPaymentSummary(r.row, r.encodedDue).remainingBalance;
        toPayTotal += rem;
        toPayCount += 1;
      } else if (r.bucket === 'FOR_RFP') {
        forRfpTotal += r.totalPaid;
        forRfpCount += 1;
      } else if (r.bucket === 'RFP_CREATED' && !r.isReplenished) {
        forLiqTotal += r.totalPaid;
        forLiqCount += 1;
      }
    }
    const lossSoas = (snapshot?.soaAll || []).filter(
      (s) => !s.isCancelled && Boolean(s.isLoss)
    );
    const totalLossesAmount = lossSoas.reduce(
      (sum, s) => sum + (parseMoneyNumber(s.totalDue) ?? parseMoneyNumber(s.currentDue) ?? 0),
      0
    );

    const byFund = new Map<
      string,
      { paid: number; replenished: number; pending: number; count: number }
    >();

    for (const r of filteredRows) {
      originalSoaTotal += r.soaTotalDue ?? r.encodedDue;
      encodedTotal += r.encodedDue;
      paidPrincipal += r.actualPaid;
      totalFees += r.txFee + r.trFee + r.otherFees;
      grandTotalPaid += r.totalPaid;
      if (r.hasRfp) {
        rfpTotal += r.rfpTotalAmount;
        rfpRowCount += 1;
        if (r.isPaid) paidForRfpComparison += r.totalPaid;
      }
      if (r.hasAnyVariance) varianceCount += 1;
      if (r.hasPaidRfpVariance) paidRfpVarianceCount += 1;
      if (r.matchedBeforeDue) beforeDueMatchCount += 1;

      if (r.isReplenished) {
        replenishedTotal += r.totalPaid;
      } else if (r.isPaid) {
        unreplenishedTotal += r.totalPaid;
      }
      if (r.isPaid) {
        const fk = r.sourceFund || 'Unspecified';
        const cur = byFund.get(fk) || { paid: 0, replenished: 0, pending: 0, count: 0 };
        cur.paid += r.totalPaid;
        cur.count += 1;
        if (r.isReplenished) cur.replenished += r.totalPaid;
        else cur.pending += r.totalPaid;
        byFund.set(fk, cur);
      }
    }

    return {
      originalSoaTotal,
      encodedTotal,
      paidPrincipal,
      totalFees,
      grandTotalPaid,
      rfpTotal,
      rfpRowCount,
      rfpVsPaidNetDiff: Number((rfpTotal - paidForRfpComparison).toFixed(2)),
      varianceCount,
      paidRfpVarianceCount,
      beforeDueMatchCount,
      replenishedTotal,
      unreplenishedTotal,
      toPayTotal,
      toPayCount,
      forRfpTotal,
      forRfpCount,
      forLiqTotal,
      forLiqCount,
      totalLossesAmount,
      totalLossesCount: lossSoas.length,
      byFund: Array.from(byFund.entries()).sort((a, b) => b[1].paid - a[1].paid),
    };
  }, [filteredRows, enrichedRows, snapshot?.soaAll]);

  const handleExportCsv = () => {
    const headers = [
      'SOA ID',
      'Migrated',
      'Status',
      'Payment Date',
      'Due Date',
      'Account No',
      'Period',
      'Payee',
      'Developer',
      'Site',
      'Original SOA Total Due',
      'Original SOA Before Due',
      'Online Queued Due',
      'Actual Paid',
      'Transaction Fee',
      'Transfer Fee',
      'Other Fees / Penalties',
      'Other Fee Breakdown',
      'Total Paid',
      'RFP Bill Amount',
      'RFP Fee Amount',
      'In RFP Total',
      'Diff (Actual Paid - SOA)',
      'Diff (In RFP - Total Paid)',
      'Matched Before Due',
      'Source Fund',
      'Payment Ref / OR',
      'Paid By',
      'RFP No',
      'RFP Date',
      'CV No',
      'CV Date',
      'Replenishment Status',
      'Date Replenished',
      'Remarks',
    ];
    const rows = filteredRows.map((r) => [
      r.row.soaId,
      r.isMigrated ? 'Yes' : 'No',
      r.bucketLabel,
      r.paymentDateIso,
      r.dueDateIso,
      r.row.accountNo,
      r.periodLabel,
      r.row.payee,
      r.row.developer,
      r.site,
      r.soaTotalDue !== null ? r.soaTotalDue.toFixed(2) : '',
      r.soaBeforeDue !== null ? r.soaBeforeDue.toFixed(2) : '',
      r.encodedDue.toFixed(2),
      r.isPaid ? r.actualPaid.toFixed(2) : '',
      r.txFee > 0 ? r.txFee.toFixed(2) : '',
      r.trFee > 0 ? r.trFee.toFixed(2) : '',
      r.otherFees > 0 ? r.otherFees.toFixed(2) : '',
      r.otherFeeDetails.join('; '),
      r.isPaid ? r.totalPaid.toFixed(2) : '',
      r.hasRfp ? r.rfpBillAmount.toFixed(2) : '',
      r.hasRfp && r.rfpFeeAmount > 0 ? r.rfpFeeAmount.toFixed(2) : '',
      r.hasRfp ? r.rfpTotalAmount.toFixed(2) : '',
      r.diffPaidVsSoa !== null ? r.diffPaidVsSoa.toFixed(2) : '',
      r.diffRfpVsTotalPaid !== null ? r.diffRfpVsTotalPaid.toFixed(2) : '',
      r.matchedBeforeDue ? 'Yes' : 'No',
      r.sourceFund,
      r.row.paymentRef || '',
      r.row.paidBy || '',
      r.rfpNo,
      r.rfpDateIso,
      r.cvNo,
      r.cvDateIso,
      r.replenishmentStatus,
      r.dateReplenishedIso,
      r.remarks,
    ]);
    const today = new Date().toISOString().slice(0, 10);
    exportRowsToCsv(`Online_Payment_Report_${today}.csv`, headers, rows);
  };

  const hasActiveFilters = Boolean(
    fromDate ||
      toDate ||
      statusFilter !== 'ALL' ||
      varianceFilter !== 'ALL' ||
      sourceFundFilter !== 'ALL' ||
      developerFilter !== 'ALL' ||
      payeeFilter !== 'ALL' ||
      search
  );

  return (
    <div className="space-y-4">
      {/* Filter Card */}
      <div className="rfp-print-hide rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Online Payment Report — SOA vs. Actual Paid vs. In RFP
            </h2>
            <p className="text-xs text-slate-500">
              Compares Original SOA values (including Before Due), Online Actual Paid (+ Fees), and
              what is recorded in RFP. All amounts are plain numbers (PHP).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Sync
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={filteredRows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredRows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV ({filteredRows.length})
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">Date Basis</label>
            <select
              value={dateBasis}
              onChange={(e) => setDateBasis(e.target.value as DateBasis)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="paymentDate">Payment Date</option>
              <option value="dueDate">Due Date</option>
              <option value="rfpDate">RFP Date</option>
              <option value="dateAdded">Date Added</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">From Date</label>
            <NumericDateInput
              value={fromDate}
              onChange={setFromDate}
              aria-label="From Date"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">To Date</label>
            <NumericDateInput
              value={toDate}
              onChange={setToDate}
              aria-label="To Date"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ReportStatusBucket)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending / To Pay</option>
              <option value="FOR_RFP">Paid Online (For RFP)</option>
              <option value="RFP_CREATED">RFP Created (Awaiting Replenish)</option>
              <option value="REPLENISHED">Replenished</option>
              <option value="CONTESTED">Contested</option>
              <option value="MOVED_TO_CHEQUE">Moved to Cheque</option>
              <option value="CONSOLIDATED">Consolidated</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">
              Amount Match / Audit
            </label>
            <select
              value={varianceFilter}
              onChange={(e) => setVarianceFilter(e.target.value as VarianceFilter)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Rows</option>
              <option value="ANY_VARIANCE">Any Variance (SOA / Paid / RFP)</option>
              <option value="PAID_NEQ_RFP">Actual Paid ≠ In RFP</option>
              <option value="SOA_NEQ_PAID">Original SOA ≠ Actual Paid</option>
              <option value="SOA_NEQ_RFP">Original SOA ≠ In RFP</option>
              <option value="BEFORE_DUE_MATCH">Matched Before Due</option>
              <option value="MIGRATED_ONLY">Migrated Only (MIG-*)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">Source Fund</label>
            <select
              value={sourceFundFilter}
              onChange={(e) => setSourceFundFilter(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Source Funds</option>
              {filterOptions.funds.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">Developer</label>
            <select
              value={developerFilter}
              onChange={(e) => setDeveloperFilter(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Developers</option>
              {filterOptions.devs.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-slate-600">Payee</label>
            <select
              value={payeeFilter}
              onChange={(e) => setPayeeFilter(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Payees</option>
              {filterOptions.payees.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 lg:col-span-3 xl:col-span-3">
            <label className="mb-1 block text-[11px] font-medium text-slate-600">Search</label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Account No, SOA ID, RFP No, CV No, Ref, Paid By..."
                  className="w-full rounded-md border border-slate-300 py-1.5 pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                    setStatusFilter('ALL');
                    setVarianceFilter('ALL');
                    setSourceFundFilter('ALL');
                    setDeveloperFilter('ALL');
                    setPayeeFilter('ALL');
                    setSearch('');
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  <X className="h-3.5 w-3.5" />
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live Revolving-Fund Running Balance KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-indigo-800">
            To Pay (Queued)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-indigo-950">
            {formatNum(summary.toPayTotal)}
          </div>
          <div className="text-[11px] text-indigo-700">
            {summary.toPayCount} bill{summary.toPayCount === 1 ? '' : 's'} remaining
          </div>
        </div>

        <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-blue-800">
            For RFP (Paid)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-blue-950">
            {formatNum(summary.forRfpTotal)}
          </div>
          <div className="text-[11px] text-blue-700">
            {summary.forRfpCount} awaiting RFP
          </div>
        </div>

        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
            For Liquidation
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-amber-950">
            {formatNum(summary.forLiqTotal)}
          </div>
          <div className="text-[11px] text-amber-700">
            {summary.forLiqCount} unreplenished
            {summary.varianceCount > 0 && (
              <>
                {' · '}
                <button
                  type="button"
                  onClick={() =>
                    setVarianceFilter((prev) => (prev === 'ANY_VARIANCE' ? 'ALL' : 'ANY_VARIANCE'))
                  }
                  className="inline-flex items-center gap-0.5 font-semibold text-amber-900 underline decoration-amber-400 underline-offset-2 hover:text-amber-950"
                >
                  <AlertTriangle className="h-3 w-3" />
                  {summary.varianceCount} var
                </button>
              </>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3.5">
          <div className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-rose-800">
            <AlertOctagon className="h-3 w-3" />
            Total Losses
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-rose-950">
            {formatNum(summary.totalLossesAmount)}
          </div>
          <div className="text-[11px] text-rose-700">
            {summary.totalLossesCount} tagged / manual SOA{summary.totalLossesCount === 1 ? '' : 's'}
          </div>
        </div>

        <div className="col-span-2 rounded-xl border border-sky-200 bg-sky-50/70 p-3.5 lg:col-span-1">
          <div className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-sky-800">
            <Wallet className="h-3 w-3" />
            GCash Balance
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-sky-950">
            {gcashBalance ? formatNum(gcashBalance.balance) : '—'}
          </div>
          <div className="text-[11px] text-sky-700">
            {gcashBalance?.dateIso
              ? `As of ${formatDisplayDate(gcashBalance.dateIso)}`
              : 'Live running balance'}
          </div>
        </div>
      </div>

      {/* Source Fund Breakdown */}
      {summary.byFund.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Source Fund Breakdown (PHP)
          </div>
          <div className="flex flex-wrap gap-2">
            {summary.byFund.map(([fund, stat]) => (
              <div
                key={fund}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs"
              >
                <span className="font-semibold text-slate-900">{fund}</span>{' '}
                <span className="text-slate-500">({stat.count})</span>
                <span className="mx-1.5 text-slate-300">|</span>
                <span className="font-mono font-semibold text-slate-800">
                  Paid: {formatNum(stat.paid)}
                </span>
                <span className="mx-1.5 text-slate-300">·</span>
                <span className="font-mono text-emerald-700">
                  Repl: {formatNum(stat.replenished)}
                </span>
                <span className="mx-1.5 text-slate-300">·</span>
                <span className="font-mono text-amber-700">
                  Pend: {formatNum(stat.pending)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Borrowed Funds Summary (Non-SOA Online_Borrowed) */}
      {borrowedRows.length > 0 && (
        <div className="rounded-xl border border-purple-200 bg-purple-50/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-purple-900">
              <HandCoins className="h-3.5 w-3.5 text-purple-700" />
              Non-SOA Borrowed Funds Summary (PHP)
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span>
                <span className="text-purple-700">
                  Outstanding ({borrowedSummary.activeCount}):
                </span>{' '}
                <strong className="font-mono text-amber-900">
                  {formatNum(borrowedSummary.totalOutstanding)}
                </strong>
              </span>
              <span className="text-purple-300">|</span>
              <span>
                <span className="text-purple-700">Returned ({borrowedSummary.returnedCount}):</span>{' '}
                <strong className="font-mono text-emerald-800">
                  {formatNum(borrowedSummary.totalReturned)}
                </strong>
              </span>
              <span className="text-purple-300">|</span>
              <span>
                <span className="text-purple-700">Combined Unreplenished + Borrowed:</span>{' '}
                <strong className="font-mono text-purple-950">
                  {formatNum(summary.unreplenishedTotal + borrowedSummary.totalOutstanding)}
                </strong>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Detailed Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-800 text-[11px] font-semibold uppercase tracking-wide text-white">
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Pay Date</th>
              <th className="px-3 py-2.5">Account / Period</th>
              <th className="px-3 py-2.5">Payee / Dev</th>
              <th className="px-3 py-2.5 text-right">Original SOA</th>
              <th className="px-3 py-2.5 text-right">Actual Paid</th>
              <th className="px-3 py-2.5 text-right">Fees</th>
              <th className="px-3 py-2.5 text-right">Total Paid</th>
              <th className="px-3 py-2.5 text-right">In RFP</th>
              <th className="px-3 py-2.5">Source Fund</th>
              <th className="px-3 py-2.5">RFP / CV</th>
              <th className="px-3 py-2.5">Replenishment</th>
              <th className="px-3 py-2.5">Ref / Remarks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={13} className="px-4 py-10 text-center text-slate-500">
                  No online payment records match the selected filters.
                </td>
              </tr>
            ) : (
              filteredRows.map((r) => (
                <tr
                  key={`${r.row.soaId}-${r.row.rowIndex}`}
                  className={
                    r.hasPaidRfpVariance
                      ? 'bg-amber-50/40 hover:bg-amber-50/70'
                      : 'hover:bg-slate-50/80'
                  }
                >
                  <td className="whitespace-nowrap px-3 py-2">
                    <div className="flex flex-col items-start gap-1">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          r.bucket === 'REPLENISHED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : r.bucket === 'RFP_CREATED'
                              ? 'bg-indigo-100 text-indigo-800'
                              : r.bucket === 'FOR_RFP'
                                ? 'bg-amber-100 text-amber-800'
                                : r.bucket === 'CONTESTED'
                                  ? 'bg-rose-100 text-rose-800'
                                  : r.bucket === 'CONSOLIDATED'
                                    ? 'bg-violet-100 text-violet-800'
                                    : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {r.bucketLabel}
                      </span>
                      {r.isMigrated && (
                        <span className="inline-flex rounded bg-slate-200/80 px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wide text-slate-600">
                          Migrated
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700">
                    <div>{r.paymentDateIso ? formatDisplayDate(r.paymentDateIso) : '—'}</div>
                    {r.dueDateIso && (
                      <div className="text-[10px] text-slate-400">
                        Due {formatDisplayDate(r.dueDateIso)}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <div className="font-mono font-semibold text-slate-900">{r.row.accountNo}</div>
                    <div className="text-[11px] text-slate-500">
                      {r.periodLabel} {r.site ? `· ${r.site}` : ''}
                    </div>
                  </td>
                  <td className="max-w-[200px] px-3 py-2">
                    <div className="truncate font-medium text-slate-800" title={r.row.payee}>
                      {r.row.payee || '—'}
                    </div>
                    <div className="text-[10.5px] text-slate-500">{r.row.developer || '—'}</div>
                  </td>

                  {/* 1. Original SOA Values */}
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                    <div className="font-medium text-slate-800">
                      {r.soaTotalDue !== null ? formatNum(r.soaTotalDue) : formatNum(r.encodedDue)}
                    </div>
                    {r.soaBeforeDue !== null &&
                      r.soaTotalDue !== null &&
                      Math.abs(r.soaBeforeDue - r.soaTotalDue) >= EPSILON && (
                        <div
                          className="text-[10px] text-sky-700"
                          title="Original SOA Amount Before Due"
                        >
                          Before: {formatNum(r.soaBeforeDue)}
                        </div>
                      )}
                    {r.hasOnlineQueueOverride && (
                      <div
                        className="text-[10px] text-amber-700"
                        title="Online_Payment queued Total Due differs from Original SOA"
                      >
                        Queued: {formatNum(r.encodedDue)}
                      </div>
                    )}
                    {!r.hasLinkedSoa && (
                      <div className="text-[10px] text-slate-400">No SOA link</div>
                    )}
                  </td>

                  {/* 2. Actual Paid */}
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                    <div className="font-medium text-slate-900">
                      {r.isPaid ? formatNum(r.actualPaid) : '—'}
                    </div>
                    {r.hasFeeDoubleCount && (
                      <div
                        className="text-[10px] font-sans font-semibold text-rose-700"
                        title="Actual Amount Paid in Online_Payment includes the fee that is also listed in Fees — run Backfill Online RFPs to fix to principal only"
                      >
                        Fee 2× (use Backfill Fix)
                      </div>
                    )}
                    {!r.hasFeeDoubleCount && r.matchedBeforeDue && (
                      <div className="text-[10px] font-sans font-semibold text-sky-700">
                        Before Due
                      </div>
                    )}
                    {!r.hasFeeDoubleCount && r.hasSoaPaidVariance && r.diffPaidVsSoa !== null && (
                      <div
                        className="text-[10px] font-semibold text-amber-700"
                        title="Actual Paid minus Original SOA Total Due"
                      >
                        vs SOA {formatSignedDiff(r.diffPaidVsSoa)}
                      </div>
                    )}
                  </td>

                  {/* Fees (Tx + Transfer + Other Fees / Penalties) */}
                  <td
                    className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-slate-600"
                    title={
                      [
                        r.txFee > 0 ? `Tx Fee: ${formatNum(r.txFee)}` : '',
                        r.trFee > 0 ? `Transfer Fee: ${formatNum(r.trFee)}` : '',
                        ...r.otherFeeDetails,
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined
                    }
                  >
                    {r.txFee + r.trFee + r.otherFees > 0 ? (
                      <>
                        <div>{formatNum(r.txFee + r.trFee + r.otherFees)}</div>
                        {r.otherFees > 0 && (
                          <div className="font-sans text-[10px] text-amber-700">
                            incl. {r.otherFeeDetails.join(', ')}
                          </div>
                        )}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>

                  {/* Total Paid */}
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {r.isPaid ? formatNum(r.totalPaid) : '—'}
                  </td>

                  {/* 3. What is in RFP */}
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                    {r.hasRfp ? (
                      <>
                        <div
                          className={`font-semibold ${
                            r.hasPaidRfpVariance ? 'text-amber-900' : 'text-indigo-900'
                          }`}
                        >
                          {formatNum(r.rfpTotalAmount)}
                        </div>
                        {r.rfpFeeAmount > 0 && (
                          <div
                            className="text-[10px] text-slate-500"
                            title="Bill RFP row + connected Fee RFP rows"
                          >
                            {formatNum(r.rfpBillAmount)} +{formatNum(r.rfpFeeAmount)}
                          </div>
                        )}
                        {r.hasPaidRfpVariance && r.diffRfpVsTotalPaid !== null && (
                          <div
                            className="text-[10px] font-semibold text-rose-700"
                            title="In RFP Total minus Total Paid"
                          >
                            vs Paid {formatSignedDiff(r.diffRfpVsTotalPaid)}
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>

                  <td className="whitespace-nowrap px-3 py-2 text-slate-700">
                    <div>{r.sourceFund || '—'}</div>
                    {r.row.paidBy && (
                      <div className="text-[10px] text-slate-400">by {r.row.paidBy}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-700">
                    <div>{r.rfpNo || '—'}</div>
                    {r.cvNo && <div className="text-[10px] text-emerald-700">CV {r.cvNo}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-[11px]">
                    <div className="font-medium text-slate-800">{r.replenishmentStatus}</div>
                    {r.dateReplenishedIso && (
                      <div className="font-mono text-[10px] text-emerald-700">
                        {formatDisplayDate(r.dateReplenishedIso)}
                      </div>
                    )}
                  </td>
                  <td className="max-w-[200px] px-3 py-2 text-[11px] text-slate-600">
                    {r.row.paymentRef && (
                      <div className="font-mono text-slate-800">{r.row.paymentRef}</div>
                    )}
                    {r.remarks && (
                      <div className="truncate" title={r.remarks}>
                        {r.remarks}
                      </div>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
          {filteredRows.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-slate-300 bg-slate-100 font-mono text-xs font-bold text-slate-900">
                <td colSpan={4} className="px-3 py-2.5 text-right uppercase">
                  Totals ({filteredRows.length} rows)
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {formatNum(summary.originalSoaTotal)}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {formatNum(summary.paidPrincipal)}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {formatNum(summary.totalFees)}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {formatNum(summary.grandTotalPaid)}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums text-indigo-900">
                  {formatNum(summary.rfpTotal)}
                </td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
