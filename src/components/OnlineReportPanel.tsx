import { useEffect, useMemo, useState } from 'react';
import { Download, HandCoins, Printer, RefreshCw, Search, X } from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  OnlineBorrowedRecord,
  OnlinePaymentRecord,
  OnlineReplenishmentRecord,
  RfpRecord,
} from '../types/billing';
import {
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import { fetchOnlineBorrowedRecords } from '../services/onlineDeskService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { exportRowsToCsv, formatDisplayDate } from '../utils/billingUi';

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

function formatNum(value: number): string {
  const safe = Object.is(value, -0) || Math.abs(value) < 0.0005 ? 0 : value;
  const isNeg = safe < 0;
  const formatted = Math.abs(safe).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return isNeg ? `-${formatted}` : formatted;
}

function normRfpKey(dev: string, rfpNo: string): string {
  return `${(dev || '').trim().toLowerCase()}-${(rfpNo || '').trim().toLowerCase()}`.replace(
    /\s+/g,
    ''
  );
}

interface EnrichedOnlineReportRow {
  row: OnlinePaymentRecord;
  site: string;
  periodLabel: string;
  encodedDue: number;
  actualPaid: number;
  txFee: number;
  trFee: number;
  totalPaid: number;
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
      const isRet = (r.status || '').trim().toLowerCase() === 'returned' || (amt > 0 && ret >= amt - 0.005);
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
  const [sourceFundFilter, setSourceFundFilter] = useState('ALL');
  const [developerFilter, setDeveloperFilter] = useState('ALL');
  const [payeeFilter, setPayeeFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const enrichedRows = useMemo<EnrichedOnlineReportRow[]>(() => {
    if (!snapshot) return [];

    const soaById = new Map<string, (typeof snapshot.soaAll)[number]>();
    for (const s of snapshot.soaAll || []) {
      if (s.soaId) soaById.set(s.soaId.trim().toLowerCase(), s);
    }

    const rfpBySoaId = new Map<string, RfpRecord>();
    const rfpByPeriodAcct = new Map<string, RfpRecord>();
    for (const r of snapshot.rfpAll || []) {
      if (r.isCancelled) continue;
      if (r.requestId) {
        rfpBySoaId.set(r.requestId.trim().toLowerCase(), r);
      }
      const pk = `${normalizeAccountKey(r.accountNo)}|${(r.year || '').trim()}|${(r.month || '')
        .trim()
        .toLowerCase()}`;
      if (pk && !rfpByPeriodAcct.has(pk)) {
        rfpByPeriodAcct.set(pk, r);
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
      const soa = op.soaId ? soaById.get(op.soaId.trim().toLowerCase()) : undefined;
      const pk = `${normalizeAccountKey(op.accountNo)}|${(op.year || '').trim()}|${(op.month || '')
        .trim()
        .toLowerCase()}`;
      const rfp =
        (op.soaId ? rfpBySoaId.get(op.soaId.trim().toLowerCase()) : undefined) ||
        rfpByPeriodAcct.get(pk);

      const repKey = rfp ? normRfpKey(rfp.developer || op.developer, rfp.rfpNo) : '';
      const repl = repKey ? replByKey.get(repKey) : undefined;

      const stLow = (op.status || '').trim().toLowerCase();
      const isMovedCheque = isMovedToChequeStatus(op.status);
      const isConsolidated = stLow.includes('consolidated into');
      const isContested = stLow === 'contested' || Boolean(soa?.isContested);
      const isPaid = !isMovedCheque && !isConsolidated && isOnlinePaymentRecordPaid(op);
      const hasRfp = Boolean(rfp && rfp.rfpNo);
      const isReplenished = Boolean(
        repl && (repl.replenishmentStatus || '').trim().toLowerCase() === 'replenished'
      );

      let bucket: Exclude<ReportStatusBucket, 'ALL'> = 'PENDING';
      let bucketLabel = 'Pending / To Pay';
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

      const encodedDue = parseMoneyNumber(op.totalDue) ?? 0;
      const actualPaidRaw = parseMoneyNumber(op.actualAmountPaid);
      const actualPaid = isPaid ? (actualPaidRaw !== null && actualPaidRaw > 0 ? actualPaidRaw : encodedDue) : 0;
      const txFee = isPaid ? parseMoneyNumber(op.transactionFee) ?? 0 : 0;
      const trFee = isPaid ? parseMoneyNumber(op.transferFee) ?? 0 : 0;
      const totalPaid = actualPaid + txFee + trFee;

      const sourceFund =
        (op.sourceFund || '').trim() ||
        (op.channelSourceFund || '').trim() ||
        (repl?.sourceFund || '').trim() ||
        '';

      out.push({
        row: op,
        site: soa?.site || '',
        periodLabel: `${op.month || ''} ${op.year || ''}`.trim(),
        encodedDue,
        actualPaid,
        txFee,
        trFee,
        totalPaid,
        sourceFund,
        paymentDateIso: parseSheetDateToIso(op.paymentDate || '') || (op.paymentDate || ''),
        dueDateIso: parseSheetDateToIso(op.dueDate || '') || (op.dueDate || ''),
        dateAddedIso: parseSheetDateToIso(op.dateAdded || '') || (op.dateAdded || ''),
        rfpNo: rfp?.rfpNo || '',
        rfpDateIso: parseSheetDateToIso(rfp?.rfpDate || '') || (rfp?.rfpDate || ''),
        cvNo: rfp?.cvNumber || '',
        cvDateIso: parseSheetDateToIso(rfp?.cvDate || '') || (rfp?.cvDate || ''),
        replenishmentStatus:
          repl?.replenishmentStatus || (hasRfp ? 'For Replenishment' : isPaid ? 'Awaiting RFP' : '—'),
        dateReplenishedIso:
          parseSheetDateToIso(repl?.dateReplenished || '') || (repl?.dateReplenished || ''),
        bucket,
        bucketLabel,
        isPaid,
        isReplenished,
        remarks:
          (op.paymentRemarks || '').trim() ||
          (soa?.contestReason ? `Contested: ${soa.contestReason}` : '') ||
          (isConsolidated ? op.status : ''),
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
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    enrichedRows,
    statusFilter,
    sourceFundFilter,
    developerFilter,
    payeeFilter,
    fromDate,
    toDate,
    dateBasis,
    search,
  ]);

  const summary = useMemo(() => {
    let encodedTotal = 0;
    let paidPrincipal = 0;
    let totalFees = 0;
    let grandTotalPaid = 0;
    let replenishedTotal = 0;
    let unreplenishedTotal = 0;
    const byFund = new Map<string, { paid: number; replenished: number; pending: number; count: number }>();

    for (const r of filteredRows) {
      encodedTotal += r.encodedDue;
      paidPrincipal += r.actualPaid;
      totalFees += r.txFee + r.trFee;
      grandTotalPaid += r.totalPaid;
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
      encodedTotal,
      paidPrincipal,
      totalFees,
      grandTotalPaid,
      replenishedTotal,
      unreplenishedTotal,
      byFund: Array.from(byFund.entries()).sort((a, b) => b[1].paid - a[1].paid),
    };
  }, [filteredRows]);

  const handleExportCsv = () => {
    const headers = [
      'SOA ID',
      'Status',
      'Payment Date',
      'Due Date',
      'Account No',
      'Period',
      'Payee',
      'Developer',
      'Site',
      'Encoded Due',
      'Actual Paid',
      'Transaction Fee',
      'Transfer Fee',
      'Total Paid',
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
      r.bucketLabel,
      r.paymentDateIso,
      r.dueDateIso,
      r.row.accountNo,
      r.periodLabel,
      r.row.payee,
      r.row.developer,
      r.site,
      r.encodedDue.toFixed(2),
      r.isPaid ? r.actualPaid.toFixed(2) : '',
      r.txFee > 0 ? r.txFee.toFixed(2) : '',
      r.trFee > 0 ? r.trFee.toFixed(2) : '',
      r.isPaid ? r.totalPaid.toFixed(2) : '',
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

  return (
    <div className="space-y-4">
      {/* Filter Card */}
      <div className="rfp-print-hide rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Online Payment Report Filters
            </h2>
            <p className="text-xs text-slate-500">
              All amounts are displayed and exported as plain numbers (PHP).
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
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">To Date</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800"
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

          <div className="sm:col-span-2 lg:col-span-2 xl:col-span-4">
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
              {(fromDate ||
                toDate ||
                statusFilter !== 'ALL' ||
                sourceFundFilter !== 'ALL' ||
                developerFilter !== 'ALL' ||
                payeeFilter !== 'ALL' ||
                search) && (
                <button
                  type="button"
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                    setStatusFilter('ALL');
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

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Paid Principal (PHP)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900">
            {formatNum(summary.paidPrincipal)}
          </div>
          <div className="text-[11px] text-slate-500">{filteredRows.length} rows shown</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Total Fees (PHP)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900">
            {formatNum(summary.totalFees)}
          </div>
          <div className="text-[11px] text-slate-500">Tx + Transfer Fees</div>
        </div>
        <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-blue-800">
            Grand Total Paid (PHP)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-blue-950">
            {formatNum(summary.grandTotalPaid)}
          </div>
          <div className="text-[11px] text-blue-700">Principal + Fees</div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
            Replenished (PHP)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-emerald-950">
            {formatNum(summary.replenishedTotal)}
          </div>
          <div className="text-[11px] text-emerald-700">Credited back to fund</div>
        </div>
        <div className="col-span-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 lg:col-span-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
            Unreplenished (PHP)
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-amber-950">
            {formatNum(summary.unreplenishedTotal)}
          </div>
          <div className="text-[11px] text-amber-700">Paid, awaiting replenish</div>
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
                <span className="text-purple-700">Outstanding ({borrowedSummary.activeCount}):</span>{' '}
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
              <th className="px-3 py-2.5 text-right">Encoded Due</th>
              <th className="px-3 py-2.5 text-right">Actual Paid</th>
              <th className="px-3 py-2.5 text-right">Fees</th>
              <th className="px-3 py-2.5 text-right">Total Paid</th>
              <th className="px-3 py-2.5">Source Fund</th>
              <th className="px-3 py-2.5">RFP / CV</th>
              <th className="px-3 py-2.5">Replenishment</th>
              <th className="px-3 py-2.5">Ref / Remarks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={12} className="px-4 py-10 text-center text-slate-500">
                  No online payment records match the selected filters.
                </td>
              </tr>
            ) : (
              filteredRows.map((r) => (
                <tr key={`${r.row.soaId}-${r.row.rowIndex}`} className="hover:bg-slate-50/80">
                  <td className="whitespace-nowrap px-3 py-2">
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
                  <td className="max-w-[210px] px-3 py-2">
                    <div className="truncate font-medium text-slate-800" title={r.row.payee}>
                      {r.row.payee || '—'}
                    </div>
                    <div className="text-[10.5px] text-slate-500">{r.row.developer || '—'}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                    {formatNum(r.encodedDue)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                    {r.isPaid ? formatNum(r.actualPaid) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                    {r.txFee + r.trFee > 0 ? formatNum(r.txFee + r.trFee) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {r.isPaid ? formatNum(r.totalPaid) : '—'}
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
                    {r.remarks && <div className="truncate" title={r.remarks}>{r.remarks}</div>}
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
                  {formatNum(summary.encodedTotal)}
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
                <td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
