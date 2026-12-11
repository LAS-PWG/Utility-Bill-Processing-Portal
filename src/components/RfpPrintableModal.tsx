import React, { useMemo, useState } from 'react';
import { Printer, X } from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  RfpBatchGroup,
} from '../types/billing';
import {
  buildAccountHistoricalLedger,
  formatPesoDisplay,
  parseMoneyNumber,
} from '../services/billingService';

interface RfpPrintableModalProps {
  group: RfpBatchGroup;
  snapshot: BillingWorkspaceSnapshot;
  preparedBy: string;
  onClose: () => void;
}

type PrintScope = 'all' | 'summary' | 'ledgers';

function formatShortDate(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    return `${m[2]}/${m[3]}/${m[1].slice(-2)}`;
  }
  return s;
}

function formatPesoPlain(raw: string | number | undefined): string {
  if (typeof raw === 'number') {
    return `₱${raw.toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return formatPesoDisplay(raw);
}

export const RfpPrintableModal: React.FC<RfpPrintableModalProps> = ({
  group,
  snapshot,
  preparedBy,
  onClose,
}) => {
  const [printScope, setPrintScope] = useState<PrintScope>('all');

  // Unique accounts in this RFP (preserving row order)
  const uniqueAccounts = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      accountNo: string;
      biller: string;
      site: string;
      developer: string;
    }> = [];
    for (const r of group.rows) {
      const key = (r.accountNo || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push({
        accountNo: r.accountNo,
        biller: r.biller,
        site: r.site,
        developer: r.developer || group.developer,
      });
    }
    return list;
  }, [group]);

  const accountLedgers = useMemo(
    () =>
      uniqueAccounts.map((acct) => ({
        ...acct,
        rows: buildAccountHistoricalLedger(acct.accountNo, snapshot, group.rfpNo),
      })),
    [uniqueAccounts, snapshot, group.rfpNo]
  );

  const showSummarySheet =
    group.isMultiAccount && (printScope === 'all' || printScope === 'summary');
  const showLedgerSheets = printScope === 'all' || printScope === 'ledgers';

  const totalSheets =
    (showSummarySheet ? 1 : 0) + (showLedgerSheets ? accountLedgers.length : 0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex flex-col items-center overflow-y-auto p-4 sm:p-6">
      {/* Screen-only toolbar */}
      <div className="rfp-print-hide w-full max-w-[8.8in] bg-white rounded-t-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 sticky top-0 z-20 shadow-sm">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            Half-Letter Printable Packet — {group.rfpNo}
          </h2>
          <p className="text-[11px] text-slate-500">
            Sized for 8.5&quot; × 5.5&quot; half-letter · {totalSheets} sheet
            {totalSheets !== 1 ? 's' : ''}{' '}
            {group.isMultiAccount
              ? '(Includes separate Multi-Account Current Summary + Account Ledgers)'
              : '(Historical Account Ledger)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {group.isMultiAccount && (
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {(
                [
                  ['all', 'All Sheets'],
                  ['summary', 'Summary Only'],
                  ['ledgers', 'Ledgers Only'],
                ] as Array<[PrintScope, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPrintScope(key)}
                  className={`px-2.5 py-1 rounded font-semibold transition-colors whitespace-nowrap ${
                    printScope === key
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Half-Letter
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
            aria-label="Close print preview"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Printable container */}
      <div className="rfp-print-root w-full max-w-[8.8in] bg-slate-200/80 p-4 sm:p-5 rounded-b-xl space-y-5 flex flex-col items-center">
        {/* SHEET 1: Separate Current Account Summary (Multi-Account RFPs Only) */}
        {showSummarySheet && (
          <section className="half-letter-sheet border border-slate-300 shadow-md p-5 flex flex-col justify-between text-[10px] leading-tight text-slate-900 bg-white">
            <div className="space-y-2.5">
              {/* Compact Header */}
              <div className="flex items-start justify-between border-b-2 border-slate-900 pb-2">
                <div>
                  <div className="text-[9px] font-bold uppercase tracking-widest text-slate-600">
                    Utility Bills Processing · Multi-Account Payment Summary
                  </div>
                  <h3 className="text-sm font-bold text-slate-950 mt-0.5">
                    {group.isOnlineLiquidation
                      ? 'ONLINE LIQUIDATION RFP — CURRENT ACCOUNT SUMMARY'
                      : 'REQUEST FOR PAYMENT — CURRENT ACCOUNT SUMMARY'}
                  </h3>
                  <div className="text-[10px] text-slate-700 mt-0.5">
                    Developer: <strong className="text-slate-950">{group.developer || '—'}</strong> ·
                    Pay Type: <strong className="text-slate-950">{group.payType || '—'}</strong> ·
                    Accounts: <strong className="text-slate-950">{group.accountCount}</strong>
                  </div>
                </div>
                <div className="text-right font-mono text-[10px]">
                  <div className="font-bold text-xs text-slate-950">{group.rfpNo}</div>
                  <div>RFP Date: {formatShortDate(group.rfpDate)}</div>
                  <div>
                    CV: {group.cvNumber || 'Pending'}{' '}
                    {group.cvDate ? `(${formatShortDate(group.cvDate)})` : ''}
                  </div>
                  <div className="font-semibold text-slate-800">{group.stage}</div>
                </div>
              </div>

              {/* Current Accounts Breakdown Table */}
              <table className="w-full border-collapse border border-slate-400 text-[9.5px]">
                <thead>
                  <tr className="bg-slate-100 text-slate-900">
                    <th className="border border-slate-400 px-1.5 py-1 text-center w-6">#</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-left">Account No</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-left">Site</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-left">Biller / Payee</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-left">Period / Cycle</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-right">Cons.</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-center">Due Date</th>
                    <th className="border border-slate-400 px-1.5 py-1 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((r, idx) => (
                    <tr key={`${r.rowIndex}-${idx}`}>
                      <td className="border border-slate-300 px-1.5 py-1 text-center tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="border border-slate-300 px-1.5 py-1 font-mono font-semibold">
                        {r.accountNo || '—'}
                      </td>
                      <td className="border border-slate-300 px-1.5 py-1">{r.site || '—'}</td>
                      <td className="border border-slate-300 px-1.5 py-1">{r.biller || '—'}</td>
                      <td className="border border-slate-300 px-1.5 py-1 whitespace-nowrap">
                        {r.month} {r.year}
                        {r.dateFrom || r.dateTo
                          ? ` (${formatShortDate(r.dateFrom)}–${formatShortDate(r.dateTo)})`
                          : ''}
                      </td>
                      <td className="border border-slate-300 px-1.5 py-1 text-right tabular-nums">
                        {r.consumption || '—'}
                      </td>
                      <td className="border border-slate-300 px-1.5 py-1 text-center tabular-nums whitespace-nowrap">
                        {formatShortDate(r.dueDate)}
                      </td>
                      <td className="border border-slate-300 px-1.5 py-1 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatPesoPlain(r.rfpAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-100 font-bold">
                    <td
                      colSpan={7}
                      className="border border-slate-400 px-2 py-1 text-right uppercase tracking-wide"
                    >
                      Total RFP Payable ({group.rows.length} Accounts)
                    </td>
                    <td className="border border-slate-400 px-1.5 py-1 text-right font-mono text-[10.5px] tabular-nums whitespace-nowrap">
                      {formatPesoPlain(group.totalAmount)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Compact Half-Letter Sign-off Footer */}
            <div className="pt-3 mt-3 border-t border-slate-300 grid grid-cols-3 gap-4 text-[9px]">
              <div>
                <div className="text-slate-500">Prepared By:</div>
                <div className="mt-4 border-t border-slate-500 pt-0.5 font-semibold">
                  {preparedBy}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Verified / Checked By:</div>
                <div className="mt-4 border-t border-slate-500 pt-0.5 text-slate-600">
                  Supervisor / Billing Officer
                </div>
              </div>
              <div>
                <div className="text-slate-500">Approved / Released By:</div>
                <div className="mt-4 border-t border-slate-500 pt-0.5 text-slate-600">
                  Accounting / Treasury
                </div>
              </div>
            </div>
          </section>
        )}

        {/* HISTORICAL ACCOUNT LEDGER SHEETS (1 half-letter sheet per account in the RFP) */}
        {showLedgerSheets &&
          accountLedgers.map((acct, sheetIdx) => {
            // Keep up to the 12 most recent historical cycles so it cleanly fits a half-letter sheet
            const displayRows = acct.rows.slice(-12);
            const totalHistorical = displayRows.reduce(
              (sum, row) => sum + (parseMoneyNumber(row.amount) ?? 0),
              0
            );
            return (
              <section
                key={`${acct.accountNo}-${sheetIdx}`}
                className="half-letter-sheet border border-slate-300 shadow-md p-5 flex flex-col justify-between text-[10px] leading-tight text-slate-900 bg-white"
              >
                <div className="space-y-2.5">
                  {/* Ledger Header */}
                  <div className="flex items-start justify-between border-b-2 border-slate-900 pb-2">
                    <div>
                      <div className="text-[9px] font-bold uppercase tracking-widest text-slate-600">
                        Utility Account Historical Consumption &amp; Payment Ledger
                      </div>
                      <h3 className="text-sm font-bold text-slate-950 mt-0.5">
                        Account: <span className="font-mono">{acct.accountNo}</span> ·{' '}
                        {acct.biller || 'Utility Provider'}
                      </h3>
                      <div className="text-[10px] text-slate-700 mt-0.5">
                        Site: <strong>{acct.site || '—'}</strong> · Developer:{' '}
                        <strong>{acct.developer || '—'}</strong> · Attached to RFP:{' '}
                        <strong className="font-mono">{group.rfpNo}</strong>
                      </div>
                    </div>
                    <div className="text-right font-mono text-[9.5px]">
                      <div className="font-bold text-slate-950">
                        Ledger {sheetIdx + 1} / {accountLedgers.length}
                      </div>
                      <div>RFP Date: {formatShortDate(group.rfpDate)}</div>
                      <div>CV: {group.cvNumber || 'Pending'}</div>
                      <div>Printed: {new Date().toLocaleDateString('en-PH')}</div>
                    </div>
                  </div>

                  {/* Historical Ledger Table */}
                  <table className="w-full border-collapse border border-slate-400 text-[9px]">
                    <thead>
                      <tr className="bg-slate-100 text-slate-900">
                        <th className="border border-slate-400 px-1.5 py-1 text-left">Period</th>
                        <th className="border border-slate-400 px-1.5 py-1 text-left">
                          Billing Cycle
                        </th>
                        <th className="border border-slate-400 px-1.5 py-1 text-right">
                          Consumption
                        </th>
                        <th className="border border-slate-400 px-1.5 py-1 text-right">Amount</th>
                        <th className="border border-slate-400 px-1.5 py-1 text-left">RFP No</th>
                        <th className="border border-slate-400 px-1.5 py-1 text-left">CV No</th>
                        <th className="border border-slate-400 px-1.5 py-1 text-left">
                          Status / OR
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="border border-slate-300 px-2 py-4 text-center text-slate-500"
                          >
                            No historical cycles recorded for this account yet.
                          </td>
                        </tr>
                      ) : (
                        displayRows.map((row) => (
                          <tr
                            key={row.id}
                            className={row.isCurrentTarget ? 'bg-blue-50 font-semibold' : ''}
                          >
                            <td className="border border-slate-300 px-1.5 py-1 whitespace-nowrap">
                              {row.periodLabel}
                              {row.isCurrentTarget ? ' ★' : ''}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 whitespace-nowrap tabular-nums">
                              {row.cycleFrom || row.cycleTo
                                ? `${formatShortDate(row.cycleFrom)}–${formatShortDate(row.cycleTo)}`
                                : '—'}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 text-right tabular-nums">
                              {row.consumption || '—'}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums whitespace-nowrap">
                              {formatPesoPlain(row.amount)}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 font-mono whitespace-nowrap">
                              {row.rfpNo || '—'}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 font-mono whitespace-nowrap">
                              {row.cvNo || '—'}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 truncate max-w-[140px]">
                              {row.orSummary || row.status || '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-100 font-bold">
                        <td colSpan={3} className="border border-slate-400 px-1.5 py-1 text-right">
                          Shown Cycles Total ({displayRows.length}
                          {acct.rows.length > 12 ? ` of ${acct.rows.length}` : ''})
                        </td>
                        <td className="border border-slate-400 px-1.5 py-1 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatPesoPlain(totalHistorical)}
                        </td>
                        <td colSpan={3} className="border border-slate-400 px-1.5 py-1 text-[8.5px] font-normal text-slate-600">
                          ★ = Current RFP billing entry
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Compact Footer */}
                <div className="pt-2 mt-2 border-t border-slate-300 flex items-center justify-between text-[8.5px] text-slate-600">
                  <span>Prepared by: {preparedBy}</span>
                  <span>
                    Utility Bills Processing Portal · Half-Letter Ledger (8.5&quot; × 5.5&quot;)
                  </span>
                </div>
              </section>
            );
          })}
      </div>
    </div>
  );
};
