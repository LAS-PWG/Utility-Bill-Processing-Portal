import React, { useMemo, useState } from 'react';
import { Printer, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import {
  AccountLookupEntry,
  BillingWorkspaceSnapshot,
  EBankingLookupEntry,
  RfpBatchGroup,
  RfpFormatTemplate,
  SOA_MONTH_OPTIONS,
} from '../types/billing';
import {
  buildAccountHistoricalLedger,
  normalizeAccountKey,
  parseMoneyNumber,
} from '../services/billingService';

interface RfpPrintableModalProps {
  group: RfpBatchGroup;
  snapshot: BillingWorkspaceSnapshot;
  preparedBy: string;
  onClose: () => void;
}

type PrintScope = 'all' | 'cover' | 'summary' | 'ledgers';

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const DEVELOPER_FULL_NAME_MAP: Record<string, string> = {
  TNADC: 'THE NEW APEC DEVELOPMENT CORPORATION',
  'THE NEW APEC DEVELOPMENT CORPORATION': 'THE NEW APEC DEVELOPMENT CORPORATION',
  ALC: 'APEC LAND CORPORATION (ALC)',
  CDC: 'CDC',
};

function resolveDeveloperFullName(rawDev: string): string {
  const trimmed = (rawDev || '').trim();
  if (!trimmed) return 'THE NEW APEC DEVELOPMENT CORPORATION';
  return DEVELOPER_FULL_NAME_MAP[trimmed.toUpperCase()] || trimmed.toUpperCase();
}

function resolveDeveloperDisplayName(rawDev: string): string {
  const full = resolveDeveloperFullName(rawDev);
  if (full === 'THE NEW APEC DEVELOPMENT CORPORATION') {
    return 'The New Apec Development Corporation';
  }
  return full;
}

/** Formats YYYY-MM-DD as M/D/YYYY (matching Photo 3 RFP Cover Slip: 10/26/2026, 11/4/2026) */
function formatSlashDate(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    return `${Number(m[2])}/${Number(m[3])}/${m[1]}`;
  }
  return s;
}

/** Formats YYYY-MM-DD as YYYY-MMM-DD (matching Photo 1 12-Month Ledger: 2026-Oct-26) */
function formatLedgerDate(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const mon = MONTH_SHORT[Number(m[2]) - 1];
    if (mon) return `${m[1]}-${mon}-${m[3]}`;
  }
  return s;
}

function formatPeso(value: number | string | undefined, withSymbol = true): string {
  const num =
    typeof value === 'number'
      ? value
      : parseMoneyNumber(typeof value === 'string' ? value : '') ?? 0;
  const formatted = num.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return withSymbol ? `₱${formatted}` : formatted;
}

function parseNumericConsumption(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, '').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function subtractDaysIso(isoDate: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate || '').trim());
  if (!m) return isoDate;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  dt.setDate(dt.getDate() - days);
  const y = dt.getFullYear();
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

function inferAccountCategoryInfo(
  biller: string,
  lookup?: AccountLookupEntry,
  rfpType?: string
): {
  category: string;
  smeType: string;
  serviceRate: string;
  usedFor: string;
  formatHint: RfpFormatTemplate['categoryHint'];
} {
  const hay = `${lookup?.accountType || ''} ${lookup?.group || ''} ${lookup?.usedFor || ''} ${biller || ''} ${rfpType || ''}`.toLowerCase();

  if (hay.includes('streetlight') || hay.includes('street light')) {
    return {
      category: 'ELECTRIC',
      smeType: lookup?.group || 'Streetlights',
      serviceRate: lookup?.serviceRate || 'Commercial',
      usedFor: lookup?.usedFor || lookup?.site || '—',
      formatHint: 'streetlights',
    };
  }
  if (
    hay.includes('water') ||
    hay.includes('maynilad') ||
    hay.includes('manila water') ||
    hay.includes('primewater') ||
    hay.includes('laguna water') ||
    hay.includes('wd')
  ) {
    return {
      category: 'WATER',
      smeType: lookup?.group || 'Company Use Water',
      serviceRate: lookup?.serviceRate || 'Residential',
      usedFor: lookup?.usedFor || lookup?.site || '—',
      formatHint: 'water',
    };
  }
  return {
    category: lookup?.accountType ? lookup.accountType.toUpperCase() : 'ELECTRIC',
    smeType: lookup?.group || 'Company Use Electricity',
    serviceRate: lookup?.serviceRate || 'Residential',
    usedFor: lookup?.usedFor || lookup?.site || '—',
    formatHint: 'electricity',
  };
}

/**
 * Substitutes LUT_Dropdown `RFP Format` template lines with live Site(s), Year, Month, and Account No(s).
 * Matches LUT_Dropdown Col K format:
 *   PAYMENT FOR: SME COMPANY USE ELECTRICITY EXPENSE AT [SITE]
 *   FOR: [YEAR][MONTH]
 *   ACCOUNT NUMBER: [ACCOUNT_NO]
 */
function renderParticularsFromTemplate(
  template: string,
  group: RfpBatchGroup
): string {
  const sites = Array.from(new Set(group.rows.map((r) => (r.site || '').trim()).filter(Boolean)));
  const months = Array.from(new Set(group.rows.map((r) => (r.month || '').trim().toUpperCase()).filter(Boolean)));
  const years = Array.from(new Set(group.rows.map((r) => (r.year || '').trim()).filter(Boolean)));
  const accounts = Array.from(
    new Set(group.rows.map((r) => (r.accountNo || '').trim()).filter(Boolean))
  );

  const siteText = sites.length > 0 ? sites.join(', ') : group.developer || 'SITE';
  const monthText = months.length > 0 ? months.join(' / ') : '';
  const yearText = years.length > 0 ? years.join(' / ') : String(new Date().getFullYear());
  const accountText =
    accounts.length <= 3
      ? accounts.join(', ')
      : `${accounts.slice(0, 2).join(', ')} (+${accounts.length - 2} MORE — SEE ATTACHED SUMMARY)`;

  const lines = (template || '').replace(/\r\n/g, '\n').split('\n');
  const rendered = lines
    .map((rawLine) => {
      const line = rawLine.trim();
      if (!line) return '';

      let out = line
        .replace(/\[YEAR\]\s*\[MONTH\]/gi, `${monthText} ${yearText}`.trim())
        .replace(/\[MONTH\]\s*\[YEAR\]/gi, `${monthText} ${yearText}`.trim())
        .replace(/\[YEAR\]/gi, yearText)
        .replace(/\[MONTH\]/gi, monthText)
        .replace(/\[SITE\]/gi, siteText)
        .replace(/\[ACCOUNT\s*(?:NO|NUMBER)?\]/gi, accountText);

      // Append Site after "... AT" if no [SITE] token was present
      if (/\bAT\s*$/i.test(out)) {
        out = `${out.trim()} ${siteText}`;
      }
      // Append Account Number(s) after "ACCOUNT NUMBER:" if no token was present
      if (/ACCOUNT\s*NUMBER\s*:\s*$/i.test(out)) {
        out = `${out.trim()} ${accountText}`;
      }
      return out;
    })
    .filter(Boolean);

  return rendered.join('\n');
}

function normalizeLedgerStatusLabel(rawStatus: string, isCurrentTarget?: boolean): string {
  const s = (rawStatus || '').trim();
  if (!s) return isCurrentTarget ? 'PROCESSED' : '';
  const low = s.toLowerCase();
  if (low.includes('paid') && low.includes('liquidat')) return 'PAID / LIQ.';
  if (low === 'paid' || low.includes('paid')) return 'PAID';
  if (low.includes('cheque') || low.includes('check')) return 'CHEQUE REL.';
  if (low.includes('processing') || low.includes('pending')) return 'PROCESSED';
  return s.toUpperCase();
}

export const RfpPrintableModal: React.FC<RfpPrintableModalProps> = ({
  group,
  snapshot,
  preparedBy,
  onClose,
}) => {
  const [printScope, setPrintScope] = useState<PrintScope>('all');
  const [showPrintOptions, setShowPrintOptions] = useState(true);

  // Build quick account lookup map from snapshot.accountLookups (LUT_Accnts + LUT_AccntUsage)
  const accountLookupByNorm = useMemo(() => {
    const map = new Map<string, AccountLookupEntry>();
    for (const entry of snapshot.accountLookups || []) {
      const k = normalizeAccountKey(entry.accountNo);
      if (k) map.set(k, entry);
    }
    return map;
  }, [snapshot.accountLookups]);

  // Unique accounts in this RFP (preserving row order)
  const uniqueAccounts = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      accountNo: string;
      biller: string;
      site: string;
      developer: string;
      year: string;
      lookup?: AccountLookupEntry;
      categoryInfo: ReturnType<typeof inferAccountCategoryInfo>;
    }> = [];
    for (const r of group.rows) {
      const key = normalizeAccountKey(r.accountNo);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const lookup = accountLookupByNorm.get(key);
      const biller = r.biller || lookup?.payee || '';
      list.push({
        accountNo: r.accountNo,
        biller,
        site: r.site || lookup?.site || '',
        developer: r.developer || group.developer || lookup?.developer || '',
        year: r.year || String(new Date().getFullYear()),
        lookup,
        categoryInfo: inferAccountCategoryInfo(biller, lookup, r.rfpCategory),
      });
    }
    return list;
  }, [group, accountLookupByNorm]);

  // Pick best default LUT_Dropdown `RFP Format` template based on primary account category
  const availableTemplates = snapshot.rfpFormatTemplates || [];
  const defaultTemplateId = useMemo(() => {
    const hint = uniqueAccounts[0]?.categoryInfo.formatHint || 'electricity';
    const match =
      availableTemplates.find((t) => t.categoryHint === hint) || availableTemplates[0];
    return match?.id || '';
  }, [availableTemplates, uniqueAccounts]);

  const [selectedTemplateId, setSelectedTemplateId] = useState(defaultTemplateId);
  const activeTemplate = useMemo(
    () =>
      availableTemplates.find((t) => t.id === selectedTemplateId) ||
      availableTemplates[0] || {
        id: 'default',
        label: 'SME Company Use Electricity Expense',
        categoryHint: 'electricity' as const,
        template:
          'PAYMENT FOR: SME COMPANY USE ELECTRICITY EXPENSE AT \nFOR: [YEAR][MONTH]\nACCOUNT NUMBER:',
      },
    [availableTemplates, selectedTemplateId]
  );

  const generatedParticulars = useMemo(
    () => renderParticularsFromTemplate(activeTemplate.template, group),
    [activeTemplate.template, group]
  );
  const [customParticulars, setCustomParticulars] = useState<string | null>(null);
  const effectiveParticulars = customParticulars ?? generatedParticulars;

  // Earliest Due Date minus 1 day (matching Photo 3: Due Nov 5 -> Date Needed 11/4/2026)
  const defaultDateNeeded = useMemo(() => {
    const dueDates = group.rows
      .map((r) => (r.dueDate || '').trim())
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    if (dueDates.length > 0) {
      return subtractDaysIso(dueDates[0], 1);
    }
    return group.rfpDate || new Date().toISOString().slice(0, 10);
  }, [group]);

  const initialIsEbanking = useMemo(() => {
    const pt = (group.payType || '').toLowerCase();
    return (
      pt.includes('ebanking') ||
      pt.includes('e-banking') ||
      Boolean((group.expectedEbanking || '').trim()) ||
      group.isOnlineLiquidation
    );
  }, [group.payType, group.expectedEbanking, group.isOnlineLiquidation]);

  const [rfpPrintType, setRfpPrintType] = useState<'Cheque' | 'E-Banking'>(
    initialIsEbanking ? 'E-Banking' : 'Cheque'
  );
  const [dateNeeded, setDateNeeded] = useState(defaultDateNeeded);
  const [checkedBy, setCheckedBy] = useState('Engr Louie Sarmiento');
  const [approvedBy, setApprovedBy] = useState('LOUIE A. SARMIENTO');
  const [selectedEbankingRemark, setSelectedEbankingRemark] = useState(
    group.expectedEbanking || snapshot.ebankingLookups?.[0]?.remark || ''
  );

  const matchedEbanking: EBankingLookupEntry | undefined = useMemo(() => {
    if (rfpPrintType !== 'E-Banking' || !selectedEbankingRemark) return undefined;
    return (snapshot.ebankingLookups || []).find(
      (e) => e.remark.trim().toLowerCase() === selectedEbankingRemark.trim().toLowerCase()
    );
  }, [rfpPrintType, snapshot.ebankingLookups, selectedEbankingRemark]);

  // Build 12-month Jan-Dec ledger sheets for each account in the RFP
  const accountLedgers = useMemo(
    () =>
      uniqueAccounts.map((acct) => {
        const allHistory = buildAccountHistoricalLedger(acct.accountNo, snapshot, group.rfpNo);
        const targetYear = acct.year || String(new Date().getFullYear());

        // Map month name -> best entry for targetYear
        const byMonth = new Map<string, (typeof allHistory)[number]>();
        for (const row of allHistory) {
          if (row.year && row.year !== targetYear) continue;
          const mKey = (row.month || '').trim().toLowerCase();
          if (!mKey) continue;
          const existing = byMonth.get(mKey);
          if (!existing || row.isCurrentTarget || row.source === 'RFP_Request') {
            byMonth.set(mKey, row);
          }
        }

        const twelveMonths = SOA_MONTH_OPTIONS.map((monthName) => ({
          monthName,
          year: targetYear,
          entry: byMonth.get(monthName.toLowerCase()) || null,
        }));

        // Latest submission date for header ("Last Submission 2026-Oct-26")
        const subDates = twelveMonths
          .map((m) => m.entry?.siteSubDate || '')
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
          .sort();
        const lastSubmission = subDates.length > 0 ? subDates[subDates.length - 1] : '';

        // Totals bar matching Photo 1: Total Requested | Total Paid | Total Bill Amount
        let totalRequested = 0;
        let totalPaid = 0;
        let totalBillAmount = 0;

        for (const m of twelveMonths) {
          if (!m.entry) continue;
          const amt = parseMoneyNumber(m.entry.amount) ?? 0;
          totalBillAmount += amt;
          const stLow = (m.entry.status || '').toLowerCase();
          if (m.entry.isCurrentTarget) {
            totalRequested += amt;
          } else if (stLow.includes('paid') || Boolean(m.entry.paymentDate)) {
            totalPaid += amt;
          }
        }

        return {
          ...acct,
          targetYear,
          lastSubmission,
          twelveMonths,
          totalRequested,
          totalPaid,
          totalBillAmount,
        };
      }),
    [uniqueAccounts, snapshot, group.rfpNo]
  );

  // Total consumption for Multi-Account Summary (Photo 2)
  const totalSummaryConsumption = useMemo(
    () => group.rows.reduce((sum, r) => sum + parseNumericConsumption(r.consumption), 0),
    [group.rows]
  );

  const showCoverSheet = printScope === 'all' || printScope === 'cover';
  const showSummarySheet =
    group.isMultiAccount && (printScope === 'all' || printScope === 'summary');
  const showLedgerSheets = printScope === 'all' || printScope === 'ledgers';

  const totalSheets =
    (showCoverSheet ? 1 : 0) +
    (showSummarySheet ? 1 : 0) +
    (showLedgerSheets ? accountLedgers.length : 0);

  // Payee / Mode of Payment lines for Cover Slip:
  // - Cheque: Check Payable To = Payee (Biller)
  // - E-Banking: Remark resolves Payee Name (Ebanking Name) & Account No (EBanking Account)
  const isEbankingSlip = rfpPrintType === 'E-Banking';
  const coverPayeeName = isEbankingSlip
    ? (matchedEbanking?.accountName || selectedEbankingRemark || group.billerSummary || '—').toUpperCase()
    : (group.billerSummary || '—').toUpperCase();
  const coverModeOfPayment = isEbankingSlip
    ? matchedEbanking?.remark
      ? `E-Banking (${matchedEbanking.remark})`
      : 'E-Banking'
    : 'Check';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-[1px] flex flex-col items-center overflow-y-auto p-4 sm:p-6">
      {/* Screen-only toolbar */}
      <div className="rfp-print-hide w-full max-w-[8.8in] bg-white rounded-t-xl border border-slate-200 shadow-sm sticky top-0 z-20">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Half-Letter Corporate Print Packet — {group.rfpNo}
            </h2>
            <p className="text-[11px] text-slate-500">
              8.5&quot; × 5.5&quot; Half-Letter · {totalSheets} sheet
              {totalSheets !== 1 ? 's' : ''}{' '}
              {group.isMultiAccount
                ? '(RFP Cover Slip + Multi-Account Summary + 12-Month Account Ledgers)'
                : '(RFP Cover Slip + 12-Month Account Ledger)'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {(
                [
                  ['all', 'All Sheets'],
                  ['cover', 'RFP Slip'],
                  ...(group.isMultiAccount ? ([['summary', 'Summary']] as Array<[PrintScope, string]>) : []),
                  ['ledgers', '12-Mo Ledgers'],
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

            <button
              type="button"
              onClick={() => setShowPrintOptions((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showPrintOptions ? 'Hide Fields' : 'Edit Print Fields'}
            </button>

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

        {/* Collapsible screen-only print customization bar (LUT_Dropdown K:O powered) */}
        {showPrintOptions && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/80 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className="md:col-span-4 space-y-2">
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                  RFP Particulars Format (LUT_Dropdown)
                </label>
                <select
                  value={activeTemplate.id}
                  onChange={(e) => {
                    setSelectedTemplateId(e.target.value);
                    setCustomParticulars(null);
                  }}
                  className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                >
                  {availableTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                    RFP Type
                  </label>
                  <select
                    value={rfpPrintType}
                    onChange={(e) => {
                      const next = e.target.value as 'Cheque' | 'E-Banking';
                      setRfpPrintType(next);
                      if (next === 'E-Banking' && !selectedEbankingRemark) {
                        setSelectedEbankingRemark(snapshot.ebankingLookups?.[0]?.remark || '');
                      }
                    }}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs font-semibold"
                  >
                    <option value="Cheque">Cheque</option>
                    <option value="E-Banking">E-Banking</option>
                  </select>
                </div>

                {rfpPrintType === 'E-Banking' ? (
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      E-Banking Remark
                    </label>
                    <select
                      value={selectedEbankingRemark}
                      onChange={(e) => setSelectedEbankingRemark(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                    >
                      {(snapshot.ebankingLookups || []).map((eb) => (
                        <option key={`${eb.remark}-${eb.accountNo}`} value={eb.remark}>
                          {eb.remark} ({eb.accountName})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      Check Payable To
                    </label>
                    <div className="px-2 py-1.5 rounded border border-slate-200 bg-slate-100 text-[11px] font-semibold text-slate-700 truncate">
                      {group.billerSummary || '—'}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="md:col-span-5">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10.5px] font-semibold text-slate-600">
                  Particulars Text (Live Preview)
                </label>
                {customParticulars !== null && (
                  <button
                    type="button"
                    onClick={() => setCustomParticulars(null)}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-blue-700 hover:underline"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset Template
                  </button>
                )}
              </div>
              <textarea
                rows={3}
                value={effectiveParticulars}
                onChange={(e) => setCustomParticulars(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white font-mono text-[11px] leading-snug"
              />
            </div>

            <div className="md:col-span-3 space-y-2">
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                  Date Needed
                </label>
                <input
                  type="date"
                  value={dateNeeded}
                  onChange={(e) => setDateNeeded(e.target.value)}
                  className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                    Checked By
                  </label>
                  <input
                    type="text"
                    value={checkedBy}
                    onChange={(e) => setCheckedBy(e.target.value)}
                    className="w-full px-1.5 py-1 rounded border border-slate-300 bg-white text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                    Approved By
                  </label>
                  <input
                    type="text"
                    value={approvedBy}
                    onChange={(e) => setApprovedBy(e.target.value)}
                    className="w-full px-1.5 py-1 rounded border border-slate-300 bg-white text-[11px]"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Printable container */}
      <div className="rfp-print-root w-full max-w-[8.8in] bg-slate-300/80 p-4 sm:p-5 rounded-b-xl space-y-6 flex flex-col items-center">
        {/* ===================================================================== */}
        {/* SHEET 1: CORPORATE REQUEST FOR PAYMENT COVER SLIP (Matches Photo 3)   */}
        {/* ===================================================================== */}
        {showCoverSheet && (
          <section className="half-letter-sheet border border-neutral-400 shadow-md px-6 py-5 flex flex-col justify-between text-[11px] leading-snug text-neutral-950 bg-white">
            <div className="space-y-3">
              {/* Top Company Header + Page Indicator */}
              <div className="relative text-center">
                {group.isCancelled && (
                  <div className="absolute left-0 top-0 px-2 py-0.5 border border-red-700 text-red-700 font-bold text-[9px] uppercase tracking-wider">
                    CANCELLED COPY
                  </div>
                )}
                <div className="text-[13px] font-bold tracking-wide text-neutral-950 uppercase">
                  {resolveDeveloperFullName(group.developer)}
                </div>
                <div className="text-[12.5px] font-bold tracking-wide text-neutral-950 uppercase mt-1.5">
                  REQUEST FOR PAYMENT
                </div>
                <div className="absolute right-0 top-0 text-[9.5px] text-neutral-700">
                  Page 1 of 1
                </div>
              </div>

              {/* RFP No. & RFP Date Row */}
              <div className="flex items-center justify-between text-[11px] pt-1">
                <div>
                  <span className="text-neutral-700">RFP No. :</span>{' '}
                  <span className="font-bold text-[12px] tracking-wide ml-2">
                    {group.rfpNo}
                  </span>
                </div>
                <div>
                  <span className="text-neutral-700">RFP Date :</span>{' '}
                  <span className="font-semibold ml-2 tabular-nums">
                    {formatSlashDate(group.rfpDate) || '—'}
                  </span>
                </div>
              </div>

              {/* Boxed Payee / Mode / Date Needed / Amount Block */}
              <div className="border border-neutral-800 px-3 py-2.5 grid grid-cols-12 gap-2">
                <div className="col-span-8 space-y-1">
                  <div className="grid grid-cols-12 items-baseline">
                    <span className="col-span-4 text-neutral-800">Payee Name :</span>
                    <span className="col-span-8 font-bold uppercase text-neutral-950">
                      {coverPayeeName}
                    </span>
                  </div>
                  <div className="grid grid-cols-12 items-baseline">
                    <span className="col-span-4 text-neutral-800">Payment For :</span>
                    <span className="col-span-8 font-bold uppercase text-neutral-950">
                      {group.isOnlineLiquidation ? 'ONLINE LIQUIDATION (RFP)' : 'OTHERS (RFP)'}
                    </span>
                  </div>
                  <div className="grid grid-cols-12 items-baseline">
                    <span className="col-span-4 text-neutral-800">Mode of Payment :</span>
                    <span className="col-span-8 font-bold text-neutral-950">
                      {coverModeOfPayment}
                    </span>
                  </div>
                  <div className="grid grid-cols-12 items-baseline pt-2">
                    <span className="col-span-4 text-neutral-800">
                      {isEbankingSlip ? 'E-Banking Account :' : 'Check Payable To :'}
                    </span>
                    <span className="col-span-8 font-bold text-neutral-950">
                      {isEbankingSlip
                        ? `${matchedEbanking?.accountNo || '—'} (${matchedEbanking?.remark || ''})`
                        : coverPayeeName}
                    </span>
                  </div>
                </div>

                <div className="col-span-4 flex flex-col justify-center space-y-1.5 text-[10.5px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-neutral-800 whitespace-nowrap">Date Needed :</span>
                    <span className="font-semibold tabular-nums">
                      {formatSlashDate(dateNeeded) || '—'}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-neutral-800 whitespace-nowrap">Amount :</span>
                    <span className="font-bold text-[12px] tabular-nums">
                      {formatPeso(group.totalAmount, false)}
                    </span>
                  </div>
                  {group.cvNumber && (
                    <div className="flex items-baseline justify-between gap-2 pt-1 text-[9.5px] text-neutral-700">
                      <span>CV No. :</span>
                      <span className="font-mono font-semibold">{group.cvNumber}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Boxed Particulars | Amount Table */}
              <table className="w-full border-collapse border border-neutral-800 text-[10.5px]">
                <thead>
                  <tr>
                    <th className="border border-neutral-800 px-2.5 py-1 text-left font-bold w-[82%]">
                      Particulars
                    </th>
                    <th className="border border-neutral-800 px-2.5 py-1 text-center font-bold w-[18%]">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="border border-neutral-800 px-2.5 py-2.5 align-top whitespace-pre-line font-medium leading-relaxed min-h-[78px] h-[82px]">
                      {effectiveParticulars}
                    </td>
                    <td className="border border-neutral-800 px-2.5 py-2.5 align-top text-right font-bold tabular-nums">
                      {formatPeso(group.totalAmount, false)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Bottom 4-Cell Sign-Off Grid (Matches Photo 3) */}
            <table className="w-full border-collapse border border-neutral-800 text-[10.5px] mt-5">
              <tbody>
                <tr>
                  <td className="border border-neutral-800 px-2.5 py-2 w-[16%] text-neutral-800">
                    Prepared By :
                  </td>
                  <td className="border border-neutral-800 px-2.5 py-2 w-[34%] font-semibold">
                    {preparedBy}
                  </td>
                  <td className="border border-neutral-800 px-2.5 py-2 w-[16%] text-neutral-800">
                    Approved By :
                  </td>
                  <td className="border border-neutral-800 px-2.5 py-2 w-[34%] font-bold uppercase text-center">
                    {approvedBy}
                  </td>
                </tr>
                <tr>
                  <td className="border border-neutral-800 px-2.5 py-2 text-neutral-800">
                    Checked By :
                  </td>
                  <td className="border border-neutral-800 px-2.5 py-2 font-medium">
                    {checkedBy}
                  </td>
                  <td className="border border-neutral-800 px-2.5 py-2 text-neutral-800">
                    Received By :
                  </td>
                  <td className="border border-neutral-800 px-2.5 py-2">&nbsp;</td>
                </tr>
              </tbody>
            </table>
          </section>
        )}

        {/* ===================================================================== */}
        {/* SHEET 2: MULTI-ACCOUNT RFP SUMMARY (Matches Photo 2 — Multi-Account)  */}
        {/* ===================================================================== */}
        {showSummarySheet && (
          <section className="half-letter-sheet border border-neutral-400 shadow-md px-5 py-5 flex flex-col justify-between text-[10.5px] leading-snug text-neutral-950 bg-white">
            <div className="space-y-4">
              {/* Top Charcoal Bar + 2-Row Summary Grid */}
              <div>
                <div className="h-3.5 bg-neutral-800 w-full" />
                <table className="w-full border-collapse border border-neutral-800 text-[11px]">
                  <tbody>
                    <tr>
                      <td className="border border-neutral-800 px-3 py-1.5 font-semibold w-[16%]">
                        RFP No:
                      </td>
                      <td className="border border-neutral-800 px-3 py-1.5 font-bold font-mono text-[12px] w-[38%]">
                        {group.rfpNo}
                      </td>
                      <td className="border border-neutral-800 px-3 py-1.5 font-semibold text-center w-[28%]">
                        Total Consumption
                      </td>
                      <td className="border border-neutral-800 px-3 py-1.5 font-bold text-center tabular-nums w-[18%]">
                        {totalSummaryConsumption > 0
                          ? totalSummaryConsumption.toLocaleString('en-PH', {
                              maximumFractionDigits: 2,
                            })
                          : '0'}
                      </td>
                    </tr>
                    <tr>
                      <td className="border border-neutral-800 px-3 py-1.5 font-semibold">
                        Developer:
                      </td>
                      <td className="border border-neutral-800 px-3 py-1.5 font-bold text-center">
                        {group.developer || '—'}
                      </td>
                      <td className="border border-neutral-800 px-3 py-1.5 font-semibold text-center">
                        Total Amount
                      </td>
                      <td className="border border-neutral-800 px-3 py-1.5 font-bold text-center tabular-nums">
                        {formatPeso(group.totalAmount, true)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Inline Signatories Above Breakdown Table (Matches Photo 2) */}
              <div className="flex items-center justify-between px-4 pt-3 text-[11px]">
                <div>
                  <span className="font-bold text-neutral-900">Prepared By</span>
                  <span className="ml-3 font-semibold text-neutral-950">{preparedBy}</span>
                </div>
                <div>
                  <span className="font-bold text-neutral-900">Checked By</span>
                  <span className="ml-3 font-semibold text-neutral-950">{checkedBy}</span>
                </div>
              </div>

              {/* 8-Column Breakdown Table with Dark Charcoal Header */}
              <table className="w-full border-collapse text-[10.5px]">
                <thead>
                  <tr className="bg-neutral-800 text-white">
                    <th className="px-2 py-1.5 text-center font-semibold w-8">No</th>
                    <th className="px-2 py-1.5 text-center font-semibold">Account Number</th>
                    <th className="px-2 py-1.5 text-center font-semibold w-14">Year</th>
                    <th className="px-2 py-1.5 text-center font-semibold w-20">Month</th>
                    <th className="px-2 py-1.5 text-center font-semibold w-16">Site</th>
                    <th className="px-2 py-1.5 text-center font-semibold">Type</th>
                    <th className="px-2 py-1.5 text-center font-semibold w-22">Consumption</th>
                    <th className="px-2 py-1.5 text-right font-semibold w-24">RFP Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((r, idx) => {
                    const lookup = accountLookupByNorm.get(normalizeAccountKey(r.accountNo));
                    const cat = inferAccountCategoryInfo(r.biller, lookup, r.rfpCategory);
                    const consNum = parseNumericConsumption(r.consumption);
                    return (
                      <tr
                        key={`${r.rowIndex}-${idx}`}
                        className="border-b border-neutral-200"
                      >
                        <td className="px-2 py-1.5 text-center tabular-nums">{idx + 1}</td>
                        <td className="px-2 py-1.5 text-center font-mono font-medium">
                          {r.accountNo || '—'}
                        </td>
                        <td className="px-2 py-1.5 text-center tabular-nums">{r.year || '—'}</td>
                        <td className="px-2 py-1.5 text-center">{r.month || '—'}</td>
                        <td className="px-2 py-1.5 text-center font-medium">{r.site || '—'}</td>
                        <td className="px-2 py-1.5 text-center">{cat.smeType}</td>
                        <td className="px-2 py-1.5 text-center tabular-nums">
                          {r.consumption
                            ? consNum.toLocaleString('en-PH', {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })
                            : '0.00'}
                        </td>
                        <td className="px-2 py-1.5 text-right font-medium tabular-nums whitespace-nowrap">
                          {formatPeso(r.rfpAmount, true)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pt-2 border-t border-neutral-200 flex items-center justify-between text-[9px] text-neutral-600">
              <span>
                {group.isOnlineLiquidation
                  ? `Online Liquidation${matchedEbanking ? ` · ${matchedEbanking.remark} (${matchedEbanking.accountNo})` : ''}`
                  : `Regular Cheque Payment · ${group.billerSummary}`}
              </span>
              <span>
                {group.rows.length} Accounts · CV: {group.cvNumber || 'Pending'}
              </span>
            </div>
          </section>
        )}

        {/* ===================================================================== */}
        {/* SHEET 3+: 12-MONTH HISTORICAL ACCOUNT LEDGERS (Matches Photo 1)       */}
        {/* ===================================================================== */}
        {showLedgerSheets &&
          accountLedgers.map((acct, sheetIdx) => (
            <section
              key={`${acct.accountNo}-${sheetIdx}`}
              className="half-letter-sheet border border-neutral-400 shadow-md px-5 py-4 flex flex-col justify-between text-[9.5px] leading-tight text-neutral-950 bg-white"
            >
              <div className="space-y-1.5">
                {/* Top Account No & Last Submission Row */}
                <div className="flex items-baseline justify-between text-[10.5px] px-1">
                  <div className="font-mono font-bold text-neutral-900">
                    {acct.accountNo}
                  </div>
                  <div className="font-semibold text-neutral-800">
                    Last Submission{' '}
                    <span className="ml-2 font-mono font-bold">
                      {formatLedgerDate(acct.lastSubmission) || '—'}
                    </span>
                  </div>
                </div>

                {/* 2-Tier Metadata Box (Matches Photo 1) */}
                <table className="w-full border-collapse border border-neutral-800 text-center text-[9.5px]">
                  <tbody>
                    <tr className="bg-neutral-800 text-white font-semibold">
                      <td colSpan={2} className="border border-neutral-700 py-0.5 px-2 w-[50%]">
                        Account Name
                      </td>
                      <td colSpan={2} className="border border-neutral-700 py-0.5 px-2 w-[50%]">
                        Provider
                      </td>
                    </tr>
                    <tr className="bg-white font-semibold text-neutral-900">
                      <td colSpan={2} className="border border-neutral-800 py-1 px-2">
                        {resolveDeveloperDisplayName(acct.developer)}
                      </td>
                      <td colSpan={2} className="border border-neutral-800 py-1 px-2">
                        {acct.biller || '—'}
                      </td>
                    </tr>
                    <tr className="bg-neutral-800 text-white font-semibold">
                      <td className="border border-neutral-700 py-0.5 px-2 w-[15%]">Category</td>
                      <td className="border border-neutral-700 py-0.5 px-2 w-[25%]">SME Type</td>
                      <td className="border border-neutral-700 py-0.5 px-2 w-[15%]">
                        Service Rate
                      </td>
                      <td className="border border-neutral-700 py-0.5 px-2 w-[45%]">Used for</td>
                    </tr>
                    <tr className="bg-white font-medium text-neutral-900">
                      <td className="border border-neutral-800 py-1 px-2 uppercase">
                        {acct.categoryInfo.category}
                      </td>
                      <td className="border border-neutral-800 py-1 px-2">
                        {acct.categoryInfo.smeType}
                      </td>
                      <td className="border border-neutral-800 py-1 px-2">
                        {acct.categoryInfo.serviceRate}
                      </td>
                      <td className="border border-neutral-800 py-1 px-2">
                        {acct.categoryInfo.usedFor}
                      </td>
                    </tr>
                  </tbody>
                </table>

                {/* Fixed 12-Month Jan-Dec Table (Matches Photo 1) */}
                <table className="w-full border-collapse text-[9px]">
                  <thead>
                    <tr className="bg-neutral-800 text-white font-semibold">
                      <th className="py-1 px-1.5 text-left">Month</th>
                      <th className="py-1 px-1 text-center">Year</th>
                      <th className="py-1 px-1 text-center">From</th>
                      <th className="py-1 px-1 text-center">To</th>
                      <th className="py-1 px-1 text-center">Due Date</th>
                      <th className="py-1 px-1 text-center">Site Sub Date</th>
                      <th className="py-1 px-1 text-center">Consumption</th>
                      <th className="py-1 px-1.5 text-right">Amount</th>
                      <th className="py-1 px-1 text-center">Payment</th>
                      <th className="py-1 px-1.5 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {acct.twelveMonths.map((row) => {
                      const e = row.entry;
                      const isTarget = Boolean(e?.isCurrentTarget);
                      return (
                        <tr
                          key={row.monthName}
                          className={`border-b border-neutral-200 ${
                            isTarget ? 'bg-neutral-100 font-semibold' : ''
                          }`}
                        >
                          <td className="py-0.5 px-1.5 text-left font-medium text-neutral-900">
                            {row.monthName}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums text-neutral-800">
                            {row.year}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                            {e ? formatLedgerDate(e.cycleFrom) : ''}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                            {e ? formatLedgerDate(e.cycleTo) : ''}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                            {e ? formatLedgerDate(e.dueDate) : ''}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                            {e ? formatLedgerDate(e.siteSubDate) : ''}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums">
                            {e && e.consumption && e.consumption !== '—' ? e.consumption : ''}
                          </td>
                          <td className="py-0.5 px-1.5 text-right tabular-nums whitespace-nowrap">
                            {e && e.amount ? formatPeso(e.amount, true) : ''}
                          </td>
                          <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                            {e ? formatLedgerDate(e.paymentDate) : ''}
                          </td>
                          <td className="py-0.5 px-1.5 text-center uppercase whitespace-nowrap font-medium">
                            {e ? normalizeLedgerStatusLabel(e.status, isTarget) : ''}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Charcoal Footer Totals Bar (Matches Photo 1) */}
              <div className="bg-neutral-800 text-white px-3 py-1.5 mt-1.5 flex items-center justify-between text-[10px] font-bold">
                <div className="flex items-center gap-4">
                  <span>Total Requested</span>
                  <span className="tabular-nums">{formatPeso(acct.totalRequested, true)}</span>
                </div>
                <div className="flex items-center gap-4">
                  <span>Total Paid</span>
                  <span className="tabular-nums">{formatPeso(acct.totalPaid, true)}</span>
                </div>
                <div className="flex items-center gap-4">
                  <span>Total Bill Amount</span>
                  <span className="tabular-nums">{formatPeso(acct.totalBillAmount, true)}</span>
                </div>
              </div>
            </section>
          ))}
      </div>
    </div>
  );
};
