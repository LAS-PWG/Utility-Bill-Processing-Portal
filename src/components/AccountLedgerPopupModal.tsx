import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Printer, X } from 'lucide-react';
import {
  AccountLedgerRow,
  BillingWorkspaceSnapshot,
  SOA_MONTH_OPTIONS,
  isNonBillConnectedSoaType,
} from '../types/billing';
import {
  buildAccountHistoricalLedger,
  normalizeAccountKey,
  parseMoneyNumber,
} from '../services/billingService';
import { formatDisplayDate } from '../utils/billingUi';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';

const DEVELOPER_DISPLAY_MAP: Record<string, string> = {
  TNADC: 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORP': 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORP.': 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORPORATION': 'The New Apec Development Corporation',
  CDC: 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORP': 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORP.': 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'Cumberland Development Corporation',
  ALC: 'Amanaland Corporation',
  'AMANALAND CORP': 'Amanaland Corporation',
  'AMANALAND CORP.': 'Amanaland Corporation',
  'AMANALAND CORPORATION': 'Amanaland Corporation',
};

function resolveDeveloperDisplay(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '—';
  return DEVELOPER_DISPLAY_MAP[s.toUpperCase()] || s;
}

function formatNum(value: number | string | undefined): string {
  const num =
    typeof value === 'number'
      ? value
      : parseMoneyNumber(typeof value === 'string' ? value : '') ?? 0;
  const safe = Object.is(num, -0) || Math.abs(num) < 0.0005 ? 0 : num;
  const isNeg = safe < 0;
  const formatted = Math.abs(safe).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return isNeg ? `-${formatted}` : formatted;
}

function normalizeLedgerStatus(raw: string, isTarget: boolean): string {
  const s = (raw || '').trim();
  if (!s) return isTarget ? 'REQUESTED' : '';
  const low = s.toLowerCase();
  if (low === 'paid' || low.includes('paid & liquidated')) return 'PAID';
  if (low.includes('replenished')) return 'REPLENISHED';
  if (low.includes('cheque') || low.includes('check')) return 'CHEQUE REL.';
  if (low.includes('contested')) return 'CONTESTED';
  if (low.includes('cancel')) return 'CANCELLED';
  if (low.includes('rfp')) return isTarget ? 'REQUESTED' : 'RFP PROC.';
  if (low.includes('queued online') || low.includes('online')) return 'ONLINE';
  if (low.includes('advance')) return 'ADVANCE';
  if (low.includes('zero')) return 'ZERO BILL';
  if (low === 'no rfp') return isTarget ? 'REQUESTED' : 'NO RFP';
  return s.toUpperCase();
}

export interface AccountLedgerPopupTarget {
  accountNo: string;
  developer?: string;
  biller?: string;
  year?: string;
  highlightRfpNo?: string;
  highlightMonth?: string;
}

interface AccountLedgerPopupModalProps {
  target: AccountLedgerPopupTarget | null;
  snapshot: BillingWorkspaceSnapshot | null;
  onClose: () => void;
}

export function AccountLedgerPopupModal({
  target,
  snapshot,
  onClose,
}: AccountLedgerPopupModalProps) {
  const defaultYear = target?.year || String(new Date().getFullYear());
  const [selectedYear, setSelectedYear] = useState<string>(defaultYear);
  const [includeNonBill, setIncludeNonBill] = useState<boolean>(false);
  const [liveSnapshot, setLiveSnapshot] = useState<BillingWorkspaceSnapshot | null>(snapshot);

  useEffect(() => {
    setLiveSnapshot((prev) => {
      if (!snapshot) return prev;
      if (prev && (prev.migratedAll?.length || 0) > 0 && (snapshot.migratedAll?.length || 0) === 0) {
        return { ...snapshot, migratedAll: prev.migratedAll };
      }
      return snapshot;
    });
  }, [snapshot]);

  useEffect(() => {
    return subscribeBillingSnapshotUpdates((updated) => {
      setLiveSnapshot(updated);
    });
  }, []);

  const effectiveSnapshot = liveSnapshot || snapshot;

  const ledgerData = useMemo(() => {
    if (!target || !effectiveSnapshot) return null;

    const allHistory = buildAccountHistoricalLedger(
      target.accountNo,
      effectiveSnapshot,
      target.highlightRfpNo
    );

    const yearsSet = new Set<string>([defaultYear]);
    for (const r of allHistory) {
      if (r.year && /^\d{4}$/.test(r.year.trim())) yearsSet.add(r.year.trim());
    }
    const availableYears = Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
    const activeYear = availableYears.includes(selectedYear) ? selectedYear : availableYears[0];

    const byMonthList = new Map<string, AccountLedgerRow[]>();
    const nonBillEntries: AccountLedgerRow[] = [];

    for (const row of allHistory) {
      if (row.year && row.year !== activeYear) continue;
      if (isNonBillConnectedSoaType(row.transactionType)) {
        nonBillEntries.push(row);
        continue;
      }
      const mKey = (row.month || '').trim().toLowerCase();
      if (!mKey) continue;
      const list = byMonthList.get(mKey) || [];
      list.push(row);
      byMonthList.set(mKey, list);
    }

    const twelveMonths: Array<{
      rowKey: string;
      monthName: string;
      year: string;
      entry: AccountLedgerRow | null;
    }> = [];

    for (const mName of SOA_MONTH_OPTIONS) {
      const mEntries = byMonthList.get(mName.toLowerCase()) || [];
      if (mEntries.length === 0) {
        twelveMonths.push({
          rowKey: `${mName}-empty`,
          monthName: mName,
          year: activeYear,
          entry: null,
        });
      } else {
        mEntries.forEach((entry, idx) => {
          twelveMonths.push({
            rowKey: `${mName}-${entry.id || idx}`,
            monthName: mName,
            year: entry.year || activeYear,
            entry,
          });
        });
      }
    }

    let totalBillAmount = 0;
    let totalBillRequested = 0;
    let totalBillPaid = 0;
    let lastSubmission = '';

    for (const row of twelveMonths) {
      const e = row.entry;
      if (!e) continue;
      const amt = parseMoneyNumber(e.amount) ?? 0;
      totalBillAmount += amt;
      const stLow = (e.status || '').toLowerCase();
      if (e.rfpNo && e.rfpNo !== '—') totalBillRequested += amt;
      if (stLow === 'paid' || stLow.includes('paid') || stLow.includes('replenished') || e.paymentDate) {
        totalBillPaid += amt;
      }
      if (e.siteSubDate && (!lastSubmission || e.siteSubDate > lastSubmission)) {
        lastSubmission = e.siteSubDate;
      }
    }

    let totalNonBillAmount = 0;
    let totalNonBillRequested = 0;
    let totalNonBillPaid = 0;
    for (const nb of nonBillEntries) {
      const amt = parseMoneyNumber(nb.amount) ?? 0;
      totalNonBillAmount += amt;
      const stLow = (nb.status || '').toLowerCase();
      if (nb.rfpNo && nb.rfpNo !== '—') totalNonBillRequested += amt;
      if (stLow === 'paid' || stLow.includes('paid') || stLow.includes('replenished') || nb.paymentDate) {
        totalNonBillPaid += amt;
      }
    }

    const normKey = normalizeAccountKey(target.accountNo);
    const lookup = (effectiveSnapshot.accountLookups || []).find((a) => {
      if (normalizeAccountKey(a.accountNo) === normKey) return true;
      if (a.accountNoAlt && normalizeAccountKey(a.accountNoAlt) === normKey) return true;
      return (a.linkedAccountNos || []).some((l) => normalizeAccountKey(l) === normKey);
    });

    const resolvedDeveloper = target.developer || lookup?.developer || '';
    const resolvedBiller = target.biller || lookup?.payee || '';

    return {
      activeYear,
      availableYears,
      twelveMonths,
      nonBillEntries,
      lastSubmission,
      developer: resolvedDeveloper,
      biller: resolvedBiller,
      category: lookup?.accountType || '—',
      smeType: lookup?.group || '—',
      serviceRate: lookup?.serviceRate || '—',
      usedFor: lookup?.usedFor || '—',
      totalBillAmount,
      totalBillRequested,
      totalBillPaid,
      totalNonBillAmount,
      totalRequested: totalBillRequested + totalNonBillRequested,
      totalPaid: totalBillPaid + totalNonBillPaid,
      totalCombinedAmount: totalBillAmount + totalNonBillAmount,
    };
  }, [target, effectiveSnapshot, selectedYear, defaultYear]);

  if (!target || !ledgerData) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 dark:bg-slate-950/75 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl">
        {/* Modal Header (Screen only) */}
        <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-blue-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Account Ledger · <span className="font-mono">{target.accountNo}</span>
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs">
              {ledgerData.availableYears.map((yr) => (
                <button
                  key={yr}
                  type="button"
                  onClick={() => setSelectedYear(yr)}
                  className={`rounded px-2 py-0.5 font-mono font-semibold transition-colors ${
                    ledgerData.activeYear === yr
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {yr}
                </button>
              ))}
            </div>

            {ledgerData.nonBillEntries.length > 0 && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={includeNonBill}
                  onChange={(e) => setIncludeNonBill(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                />
                Non-Bill ({ledgerData.nonBillEntries.length})
              </label>
            )}

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-700"
              aria-label="Close ledger"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Printable Ledger Body (Exact Printable Ledger Style) */}
        <div className="account-ledger-popup-sheet flex-1 overflow-y-auto bg-white p-4 text-[11px] leading-tight text-neutral-950 dark:bg-slate-900 dark:text-slate-100">
          <div className="space-y-2">
            <div className="flex items-baseline justify-between px-0.5 text-xs">
              <div className="font-mono text-sm font-bold text-neutral-900 dark:text-slate-100">
                {target.accountNo}
              </div>
              <div className="font-semibold text-neutral-800 dark:text-slate-200">
                Last Submission{' '}
                <span className="ml-2 font-mono font-bold">
                  {ledgerData.lastSubmission ? formatDisplayDate(ledgerData.lastSubmission) : '—'}
                </span>
              </div>
            </div>

            <table className="w-full border-collapse border border-neutral-800 text-center text-[11px] dark:border-slate-600">
              <tbody>
                <tr className="bg-neutral-800 font-semibold text-white dark:bg-slate-800">
                  <td colSpan={2} className="w-[50%] border border-neutral-700 px-2 py-1 dark:border-slate-600">
                    Account Name
                  </td>
                  <td colSpan={2} className="w-[50%] border border-neutral-700 px-2 py-1 dark:border-slate-600">
                    Provider
                  </td>
                </tr>
                <tr className="bg-white font-semibold text-neutral-900 dark:bg-slate-900 dark:text-slate-100">
                  <td colSpan={2} className="border border-neutral-800 px-2 py-1 dark:border-slate-600">
                    {resolveDeveloperDisplay(ledgerData.developer)}
                  </td>
                  <td colSpan={2} className="border border-neutral-800 px-2 py-1 dark:border-slate-600">
                    {ledgerData.biller || '—'}
                  </td>
                </tr>
                <tr className="bg-neutral-800 font-semibold text-white dark:bg-slate-800">
                  <td className="w-[15%] border border-neutral-700 px-2 py-1 dark:border-slate-600">Category</td>
                  <td className="w-[25%] border border-neutral-700 px-2 py-1 dark:border-slate-600">SME Type</td>
                  <td className="w-[15%] border border-neutral-700 px-2 py-1 dark:border-slate-600">Service Rate</td>
                  <td className="w-[45%] border border-neutral-700 px-2 py-1 dark:border-slate-600">Used for</td>
                </tr>
                <tr className="bg-white font-medium text-neutral-900 dark:bg-slate-900 dark:text-slate-100">
                  <td className="border border-neutral-800 px-2 py-1 uppercase dark:border-slate-600">
                    {ledgerData.category}
                  </td>
                  <td className="border border-neutral-800 px-2 py-1 dark:border-slate-600">{ledgerData.smeType}</td>
                  <td className="border border-neutral-800 px-2 py-1 dark:border-slate-600">{ledgerData.serviceRate}</td>
                  <td className="border border-neutral-800 px-2 py-1 dark:border-slate-600">{ledgerData.usedFor}</td>
                </tr>
              </tbody>
            </table>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="bg-neutral-800 font-semibold text-white dark:bg-slate-800">
                    <th className="px-2 py-1 text-left">Month</th>
                    <th className="px-1.5 py-1 text-center">Year</th>
                    <th className="px-1.5 py-1 text-center">From</th>
                    <th className="px-1.5 py-1 text-center">To</th>
                    <th className="px-1.5 py-1 text-center">Due Date</th>
                    <th className="px-1.5 py-1 text-center">Site Sub Date</th>
                    <th className="px-1.5 py-1 text-center">Consumption</th>
                    <th className="px-2 py-1 text-right">Amount</th>
                    <th className="px-1.5 py-1 text-center">Payment</th>
                    <th className="px-2 py-1 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="text-neutral-950 dark:text-slate-100">
                  {ledgerData.twelveMonths.map((row) => {
                    const e = row.entry;
                    const isTarget =
                      Boolean(e?.isCurrentTarget) ||
                      Boolean(
                        target.highlightMonth &&
                          row.monthName.toLowerCase() === target.highlightMonth.toLowerCase()
                      );
                    return (
                      <tr
                        key={row.rowKey}
                        className={`border-b border-neutral-200 dark:border-slate-700 ${
                          isTarget ? 'bg-blue-50/70 font-semibold dark:bg-blue-950/40' : ''
                        }`}
                      >
                        <td className="whitespace-nowrap px-2 py-1 text-left font-medium text-neutral-900 dark:text-slate-100">
                          {row.monthName}
                          {e?.billingTreatment === 'advance_deposit' && (
                            <span className="ml-1 text-[9.5px] font-semibold text-neutral-600 dark:text-slate-400">
                              (Adv)
                            </span>
                          )}
                        </td>
                        <td className="px-1.5 py-1 text-center tabular-nums text-neutral-800 dark:text-slate-300">
                          {row.year}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {e?.cycleFrom ? formatDisplayDate(e.cycleFrom) : ''}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {e?.cycleTo ? formatDisplayDate(e.cycleTo) : ''}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {e?.dueDate ? formatDisplayDate(e.dueDate) : ''}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {e?.siteSubDate ? formatDisplayDate(e.siteSubDate) : ''}
                        </td>
                        <td className="px-1.5 py-1 text-center tabular-nums">
                          {e && e.consumption && e.consumption !== '—' ? e.consumption : ''}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-right font-mono tabular-nums">
                          {e && e.amount ? formatNum(e.amount) : ''}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {e?.paymentDate ? formatDisplayDate(e.paymentDate) : ''}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-center font-medium uppercase">
                          {e ? normalizeLedgerStatus(e.status, isTarget) : ''}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {includeNonBill && ledgerData.nonBillEntries.length > 0 && (
              <div className="mt-2 border border-neutral-400 dark:border-slate-600">
                <div className="flex items-center justify-between border-b border-neutral-400 bg-neutral-200 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-neutral-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                  <span>Non-Bill SOA Entries (Fees, Surcharges &amp; Other Charges)</span>
                  <span className="font-semibold tabular-nums">
                    {ledgerData.nonBillEntries.length}{' '}
                    {ledgerData.nonBillEntries.length === 1 ? 'entry' : 'entries'}
                  </span>
                </div>
                <table className="w-full border-collapse text-[10.5px]">
                  <thead>
                    <tr className="bg-neutral-700 font-semibold text-white dark:bg-slate-700">
                      <th className="px-2 py-1 text-left">Month</th>
                      <th className="px-1.5 py-1 text-center">Year</th>
                      <th className="px-2 py-1 text-left">Type</th>
                      <th className="px-1.5 py-1 text-center">Due Date</th>
                      <th className="px-1.5 py-1 text-left">RFP No</th>
                      <th className="px-2 py-1 text-right">Amount</th>
                      <th className="px-1.5 py-1 text-center">Payment</th>
                      <th className="px-2 py-1 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="text-neutral-950 dark:text-slate-100">
                    {ledgerData.nonBillEntries.map((nb, idx) => (
                      <tr key={`nb-${nb.id}-${idx}`} className="border-b border-neutral-200 dark:border-slate-700">
                        <td className="whitespace-nowrap px-2 py-1 font-medium">
                          {nb.month || '—'}
                        </td>
                        <td className="px-1.5 py-1 text-center tabular-nums">
                          {nb.year || ledgerData.activeYear}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 font-medium">
                          {nb.transactionType || 'Fee'}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {nb.dueDate ? formatDisplayDate(nb.dueDate) : ''}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 font-mono">
                          {nb.rfpNo && nb.rfpNo !== '—' ? nb.rfpNo : ''}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-right font-mono tabular-nums">
                          {nb.amount ? formatNum(nb.amount) : ''}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 text-center tabular-nums">
                          {nb.paymentDate ? formatDisplayDate(nb.paymentDate) : ''}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-center font-medium uppercase">
                          {normalizeLedgerStatus(nb.status, Boolean(nb.isCurrentTarget))}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-neutral-100 font-bold text-neutral-900 dark:bg-slate-800/80 dark:text-slate-100">
                      <td colSpan={5} className="px-2 py-1 text-right uppercase">
                        Non-Bill SOA Subtotal
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right font-mono tabular-nums">
                        {formatNum(ledgerData.totalNonBillAmount)}
                      </td>
                      <td colSpan={2} />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}

            <div className="mt-2 flex flex-wrap items-center justify-between gap-3 bg-neutral-800 px-3 py-1.5 text-xs font-bold text-white">
              <div className="flex items-center gap-2">
                <span>Total Requested</span>
                <span className="font-mono tabular-nums">
                  {formatNum(
                    includeNonBill ? ledgerData.totalRequested : ledgerData.totalBillRequested
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span>Total Paid</span>
                <span className="font-mono tabular-nums">
                  {formatNum(includeNonBill ? ledgerData.totalPaid : ledgerData.totalBillPaid)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span>Total Bill Amount</span>
                <span className="font-mono tabular-nums">
                  {formatNum(ledgerData.totalBillAmount)}
                </span>
              </div>
              {includeNonBill && ledgerData.nonBillEntries.length > 0 && (
                <div className="flex items-center gap-2">
                  <span>Grand Total</span>
                  <span className="font-mono tabular-nums">
                    {formatNum(ledgerData.totalCombinedAmount)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
