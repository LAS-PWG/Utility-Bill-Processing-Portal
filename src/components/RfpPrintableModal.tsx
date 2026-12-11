import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  ExternalLink,
  FileText,
  Layers,
  Paperclip,
  Printer,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import {
  AccountLookupEntry,
  BillingWorkspaceSnapshot,
  CvOrRecord,
  EBankingLookupEntry,
  RfpBatchGroup,
  RfpFormatTemplate,
  SOA_MONTH_OPTIONS,
} from '../types/billing';
import {
  buildAccountHistoricalLedger,
  normalizeAccountKey,
  parseMoneyNumber,
  resolveDocumentPreviewUrl,
  resolveEbankingLookup,
} from '../services/billingService';

interface RfpPrintableModalProps {
  group: RfpBatchGroup;
  snapshot: BillingWorkspaceSnapshot;
  preparedBy: string;
  initialEntryFormatIds?: Record<string, string>;
  fallbackTemplateId?: string;
  isDraftPreview?: boolean;
  onEntryFormatChange?: (entryFormatKey: string, templateId: string) => void;
  onClose: () => void;
}

type PrintJob =
  | null
  | { kind: 'all' }
  | { kind: 'rfp' }
  | { kind: 'attachments' }
  | { kind: 'soa_bills' }
  | { kind: 'single_summary' }
  | { kind: 'single_ledger'; accountKey: string }
  | { kind: 'single_bill'; billId: string };

type SmartPrintItem =
  | { id: 'rfp'; kind: 'rfp'; label: string; size: 'half' | 'full' }
  | { id: 'summary'; kind: 'summary'; label: string; size: 'half' | 'full' }
  | { id: string; kind: 'ledger'; label: string; accountKey: string; size: 'half' }
  | { id: string; kind: 'soa_bill'; label: string; billId: string; size: 'full' };

interface SmartPackedPage {
  pageNo: number;
  mode: 'paired_half' | 'single_half' | 'full_form' | 'full_soa_bill';
  items: SmartPrintItem[];
}

function packItemsIntoLetterPages(
  items: SmartPrintItem[],
  smartEnabled: boolean
): SmartPackedPage[] {
  const pages: SmartPackedPage[] = [];
  if (!smartEnabled) {
    for (const item of items) {
      pages.push({
        pageNo: pages.length + 1,
        mode:
          item.kind === 'soa_bill'
            ? 'full_soa_bill'
            : item.size === 'half'
            ? 'single_half'
            : 'full_form',
        items: [item],
      });
    }
    return pages;
  }

  let pendingHalf: SmartPrintItem | null = null;
  const deferredFull: SmartPrintItem[] = [];

  for (const item of items) {
    if (item.kind === 'soa_bill') {
      // Attached SOA bills ALWAYS print on their own clean full Letter Portrait pages
      deferredFull.push(item);
      continue;
    }
    if (item.size === 'full') {
      if (pendingHalf) {
        deferredFull.push(item);
        continue;
      }
      pages.push({
        pageNo: pages.length + 1,
        mode: 'full_form',
        items: [item],
      });
      continue;
    }
    // Half-page item (RFP when it fits half, Summary, or 12-Month Ledger)
    if (!pendingHalf) {
      pendingHalf = item;
    } else {
      pages.push({
        pageNo: pages.length + 1,
        mode: 'paired_half',
        items: [pendingHalf, item],
      });
      pendingHalf = null;
    }
  }

  if (pendingHalf) {
    pages.push({
      pageNo: pages.length + 1,
      mode: 'single_half',
      items: [pendingHalf],
    });
  }

  for (const fullItem of deferredFull) {
    pages.push({
      pageNo: pages.length + 1,
      mode: fullItem.kind === 'soa_bill' ? 'full_soa_bill' : 'full_form',
      items: [fullItem],
    });
  }

  return pages;
}

function estimateRfpFitsHalf(entries: Array<{ text: string }>): boolean {
  if (entries.length > 4) return false;
  let visualLines = 0;
  for (const entry of entries) {
    const rawLines = (entry.text || '').split('\n');
    for (const line of rawLines) {
      visualLines += Math.max(1, Math.ceil(line.length / 72));
    }
    visualLines += 1; // row padding / divider
  }
  return 260 + visualLines * 13.5 <= 475;
}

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

function formatSlashDate(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    return `${Number(m[2])}/${Number(m[3])}/${m[1]}`;
  }
  return s;
}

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

function extractDriveFileId(rawUrl: string): string | null {
  const url = (rawUrl || '').trim();
  if (!url) return null;
  const m1 = /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i.exec(url);
  if (m1) return m1[1];
  const m2 = /drive\.google\.com\/(?:open|uc)\?.*[?&]?id=([a-zA-Z0-9_-]+)/i.exec(url);
  if (m2) return m2[1];
  return null;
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

export function buildRfpEntryFormatKey(entry: {
  requestId?: string;
  soaId?: string;
  accountNo?: string;
  year?: string;
  month?: string;
}): string {
  const id = (entry.requestId || entry.soaId || '').trim().toLowerCase();
  const acct = normalizeAccountKey(entry.accountNo || '');
  if (id) return `${id}|${acct}`;
  const yr = (entry.year || '').trim();
  const mo = (entry.month || '').trim().toLowerCase();
  return `${acct}|${yr}|${mo}`;
}

export function renderRfpParticularsFromTemplate(
  template: string,
  lines: Array<{ site?: string; month?: string; year?: string; accountNo?: string }>,
  fallbackSite = ''
): string {
  const sites = Array.from(new Set(lines.map((r) => (r.site || '').trim()).filter(Boolean)));
  const months = Array.from(
    new Set(lines.map((r) => (r.month || '').trim().toUpperCase()).filter(Boolean))
  );
  const years = Array.from(new Set(lines.map((r) => (r.year || '').trim()).filter(Boolean)));
  const accounts = Array.from(
    new Set(lines.map((r) => (r.accountNo || '').trim()).filter(Boolean))
  );

  const siteText = sites.length > 0 ? sites.join(', ') : fallbackSite || 'SITE';
  const monthText = months.length > 0 ? months.join(' / ') : '';
  const yearText = years.length > 0 ? years.join(' / ') : String(new Date().getFullYear());
  const accountText =
    accounts.length <= 3
      ? accounts.join(', ')
      : `${accounts.slice(0, 2).join(', ')} (+${accounts.length - 2} MORE — SEE ATTACHED SUMMARY)`;

  const splitLines = (template || '').replace(/\r\n/g, '\n').split('\n');
  const rendered = splitLines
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

      if (/\bAT\s*$/i.test(out)) {
        out = `${out.trim()} ${siteText}`;
      }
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
  initialEntryFormatIds,
  fallbackTemplateId,
  isDraftPreview = false,
  onEntryFormatChange,
  onClose,
}) => {
  const [showPrintOptions, setShowPrintOptions] = useState(false);
  const [printJob, setPrintJob] = useState<PrintJob>(null);
  const [smartPrintEnabled, setSmartPrintEnabled] = useState(true);
  const [showCutGuide, setShowCutGuide] = useState(true);
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
  const rfpTopRef = useRef<HTMLDivElement | null>(null);
  const rfpSigRef = useRef<HTMLTableElement | null>(null);

  // Close print window on Escape key (when no print job is active)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !printJob) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, printJob]);

  // Trigger window.print() cleanly once printJob state has rendered into the DOM
  useEffect(() => {
    if (!printJob) return;
    let cleaned = false;
    const reset = () => {
      if (cleaned) return;
      cleaned = true;
      setPrintJob(null);
    };
    window.addEventListener('afterprint', reset);
    const timer = window.setTimeout(() => {
      window.print();
      // Fallback cleanup in environments where afterprint does not fire reliably
      window.setTimeout(reset, 500);
    }, 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', reset);
    };
  }, [printJob]);

  // Quick lookup map from snapshot.accountLookups (LUT_Accnts + LUT_AccntUsage)
  const accountLookupByNorm = useMemo(() => {
    const map = new Map<string, AccountLookupEntry>();
    for (const entry of snapshot.accountLookups || []) {
      const k = normalizeAccountKey(entry.accountNo);
      if (k) map.set(k, entry);
    }
    return map;
  }, [snapshot.accountLookups]);

  // Quick SOA lookup for resolving Drive links when RFP row's link is blank
  const soaByIdMap = useMemo(() => {
    const map = new Map<string, (typeof snapshot.soaAll)[number]>();
    for (const s of snapshot.soaAll || []) {
      if (s.soaId) map.set(s.soaId.trim().toLowerCase(), s);
    }
    return map;
  }, [snapshot.soaAll]);

  // Unique accounts in this RFP (preserving row order)
  const uniqueAccounts = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      accountKey: string;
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
        accountKey: key,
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

  // Attached SOA Bills (1 entry per RFP line, enriched with Drive/file preview info)
  const attachedSoaBills = useMemo(() => {
    return group.rows.map((r, idx) => {
      const matchedSoa = r.requestId
        ? soaByIdMap.get(r.requestId.trim().toLowerCase())
        : undefined;
      const rawLink = (r.link || matchedSoa?.link || '').trim();
      const preview = resolveDocumentPreviewUrl(rawLink);
      const driveFileId = extractDriveFileId(rawLink);
      const printableImageUrl =
        preview.kind === 'direct_image'
          ? preview.embedUrl
          : driveFileId
          ? `https://drive.google.com/thumbnail?id=${driveFileId}&sz=w2000`
          : '';
      return {
        billId: `bill-${r.rowIndex}-${idx}`,
        soaId: r.requestId || matchedSoa?.soaId || `Line #${idx + 1}`,
        accountNo: r.accountNo || '—',
        biller: r.biller || matchedSoa?.payee || group.billerSummary,
        site: r.site || matchedSoa?.site || '—',
        month: r.month || matchedSoa?.month || '',
        year: r.year || matchedSoa?.year || '',
        amount: r.rfpAmount || matchedSoa?.totalDue || '',
        rawLink,
        preview,
        driveFileId,
        printableImageUrl,
        hasLink: preview.kind !== 'none',
      };
    });
  }, [group.rows, group.billerSummary, soaByIdMap]);

  // Attachment selection checkboxes
  const [includeSummary, setIncludeSummary] = useState(group.isMultiAccount);
  const [selectedLedgerKeys, setSelectedLedgerKeys] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const a of uniqueAccounts) init[a.accountKey] = true;
    return init;
  });
  const [selectedBillIds, setSelectedBillIds] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const b of attachedSoaBills) {
      init[b.billId] = b.hasLink;
    }
    return init;
  });

  // Per-entry LUT_Dropdown `RFP Format` selection (never generalized across entries)
  const availableTemplates = useMemo<RfpFormatTemplate[]>(() => {
    if (snapshot.rfpFormatTemplates && snapshot.rfpFormatTemplates.length > 0) {
      return snapshot.rfpFormatTemplates;
    }
    return [
      {
        id: 'default',
        label: 'SME Company Use Electricity Expense',
        categoryHint: 'electricity' as const,
        template:
          'PAYMENT FOR: SME COMPANY USE ELECTRICITY EXPENSE AT \nFOR: [YEAR][MONTH]\nACCOUNT NUMBER:',
      },
    ];
  }, [snapshot.rfpFormatTemplates]);

  const resolveDefaultFormatIdForRow = (r: (typeof group.rows)[number]): string => {
    const formatKey = buildRfpEntryFormatKey(r);
    const savedId = initialEntryFormatIds?.[formatKey];
    if (savedId && availableTemplates.some((t) => t.id === savedId)) {
      return savedId;
    }
    if (fallbackTemplateId && availableTemplates.some((t) => t.id === fallbackTemplateId)) {
      return fallbackTemplateId;
    }
    const lookup = accountLookupByNorm.get(normalizeAccountKey(r.accountNo));
    const cat = inferAccountCategoryInfo(r.biller || lookup?.payee || '', lookup, r.rfpCategory);
    const matched =
      availableTemplates.find((t) => t.categoryHint === cat.formatHint) || availableTemplates[0];
    return matched?.id || 'default';
  };

  const [entryFormatIds, setEntryFormatIds] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const r of group.rows) {
      const fKey = buildRfpEntryFormatKey(r);
      init[fKey] = resolveDefaultFormatIdForRow(r);
    }
    return init;
  });

  // Separate Particulars entry per RFP row using THAT entry's own chosen RFP Format
  const generatedEntries = useMemo(
    () =>
      group.rows.map((r, idx) => {
        const formatKey = buildRfpEntryFormatKey(r);
        const chosenId = entryFormatIds[formatKey] || availableTemplates[0]?.id || 'default';
        const tpl =
          availableTemplates.find((t) => t.id === chosenId) || availableTemplates[0];
        return {
          entryKey: `entry-${r.rowIndex}-${idx}`,
          formatKey,
          templateId: tpl.id,
          templateLabel: tpl.label,
          row: r,
          text: renderRfpParticularsFromTemplate(tpl.template, [r], group.developer),
          amount: parseMoneyNumber(r.rfpAmount) ?? 0,
        };
      }),
    [availableTemplates, entryFormatIds, group.rows, group.developer]
  );
  const [customEntryTexts, setCustomEntryTexts] = useState<Record<string, string>>({});
  const effectiveEntries = useMemo(
    () =>
      generatedEntries.map((item) => ({
        ...item,
        text:
          customEntryTexts[item.entryKey] !== undefined
            ? customEntryTexts[item.entryKey]
            : item.text,
      })),
    [generatedEntries, customEntryTexts]
  );
  const hasCustomEntries = Object.keys(customEntryTexts).length > 0;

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
  // Keep Checked By & Approved By blank by default for manual sign-off
  const [checkedBy, setCheckedBy] = useState('');
  const [approvedBy, setApprovedBy] = useState('');
  const [selectedEbankingAccountName, setSelectedEbankingAccountName] = useState(() => {
    const resolved = resolveEbankingLookup(snapshot.ebankingLookups, group.expectedEbanking);
    return (
      resolved?.accountName ||
      snapshot.ebankingLookups?.[0]?.accountName ||
      group.expectedEbanking ||
      ''
    );
  });

  const matchedEbanking: EBankingLookupEntry | undefined = useMemo(() => {
    if (rfpPrintType !== 'E-Banking' || !selectedEbankingAccountName) return undefined;
    return resolveEbankingLookup(snapshot.ebankingLookups, selectedEbankingAccountName);
  }, [rfpPrintType, snapshot.ebankingLookups, selectedEbankingAccountName]);

  // Pre-index CV_OR once across all accounts in this RFP for O(1) ledger lookup
  const cvOrByRfpMap = useMemo(() => {
    const map = new Map<string, CvOrRecord[]>();
    for (const rec of snapshot.cvOrAll || []) {
      if (!rec.rfpNo) continue;
      const k = rec.rfpNo.trim().toLowerCase();
      const list = map.get(k) || [];
      list.push(rec);
      map.set(k, list);
    }
    return map;
  }, [snapshot.cvOrAll]);

  // Build 12-month Jan-Dec ledger sheets for each account in the RFP
  const accountLedgers = useMemo(
    () =>
      uniqueAccounts.map((acct) => {
        const allHistory = buildAccountHistoricalLedger(
          acct.accountNo,
          snapshot,
          group.rfpNo,
          cvOrByRfpMap
        );
        const targetYear = acct.year || String(new Date().getFullYear());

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

        const subDates = twelveMonths
          .map((m) => m.entry?.siteSubDate || '')
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
          .sort();
        const lastSubmission = subDates.length > 0 ? subDates[subDates.length - 1] : '';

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
    [uniqueAccounts, snapshot, group.rfpNo, cvOrByRfpMap]
  );

  const totalSummaryConsumption = useMemo(
    () => group.rows.reduce((sum, r) => sum + parseNumericConsumption(r.consumption), 0),
    [group.rows]
  );

  const selectedLedgerCount = accountLedgers.filter((a) => selectedLedgerKeys[a.accountKey]).length;
  const selectedBillCount = attachedSoaBills.filter((b) => selectedBillIds[b.billId]).length;
  const selectedAttachmentsTotal =
    (group.isMultiAccount && includeSummary ? 1 : 0) + selectedLedgerCount + selectedBillCount;

  // Variable RFP auto-sizing: fits to half-page when content fits, expands to full Letter when taller
  const [rfpFitsHalf, setRfpFitsHalf] = useState<boolean>(() =>
    estimateRfpFitsHalf(effectiveEntries)
  );

  useLayoutEffect(() => {
    const topEl = rfpTopRef.current;
    const sigEl = rfpSigRef.current;
    if (!topEl || !sigEl) return;
    // Half-letter slot is 5.14in (~493px at 96dpi); reserve 28px for slot padding & breathing room
    const naturalHeight = topEl.scrollHeight + sigEl.offsetHeight + 28;
    const fits = naturalHeight <= 482;
    setRfpFitsHalf((prev) => (prev === fits ? prev : fits));
  }, [effectiveEntries, rfpPrintType, selectedEbankingAccountName, group.cvNumber, dateNeeded]);

  // Multi-Account Summary fits to half-page (unless unusually large > 11 accounts)
  const summaryFitsHalf = group.rows.length <= 11;

  // Print inclusion helpers (for selective window.print() jobs)
  const shouldPrintCover =
    printJob === null || printJob.kind === 'all' || printJob.kind === 'rfp';
  const shouldPrintSummary =
    group.isMultiAccount &&
    (printJob === null
      ? includeSummary
      : printJob.kind === 'single_summary' ||
        ((printJob.kind === 'all' || printJob.kind === 'attachments') && includeSummary));

  const shouldPrintLedger = (accountKey: string): boolean => {
    const checked = Boolean(selectedLedgerKeys[accountKey]);
    if (printJob === null) return checked;
    if (printJob.kind === 'single_ledger') return printJob.accountKey === accountKey;
    if (printJob.kind === 'all' || printJob.kind === 'attachments') return checked;
    return false;
  };

  const shouldPrintBill = (billId: string): boolean => {
    const checked = Boolean(selectedBillIds[billId]);
    if (printJob === null) return checked;
    if (printJob.kind === 'single_bill') return printJob.billId === billId;
    if (printJob.kind === 'all' || printJob.kind === 'attachments' || printJob.kind === 'soa_bills') {
      return checked;
    }
    return false;
  };

  // Build ordered active items for current preview OR active printJob and pack onto Letter Portrait pages
  const activePrintItems = useMemo<SmartPrintItem[]>(() => {
    const list: SmartPrintItem[] = [];
    if (shouldPrintCover) {
      list.push({
        id: 'rfp',
        kind: 'rfp',
        label: `RFP Cover Slip (${rfpFitsHalf ? 'Half' : 'Full'})`,
        size: rfpFitsHalf ? 'half' : 'full',
      });
    }
    if (shouldPrintSummary) {
      list.push({
        id: 'summary',
        kind: 'summary',
        label: 'Multi-Account Summary',
        size: summaryFitsHalf ? 'half' : 'full',
      });
    }
    for (const acct of accountLedgers) {
      if (shouldPrintLedger(acct.accountKey)) {
        list.push({
          id: `ledger-${acct.accountKey}`,
          kind: 'ledger',
          label: `12-Month Ledger (${acct.accountNo})`,
          accountKey: acct.accountKey,
          size: 'half',
        });
      }
    }
    for (const bill of attachedSoaBills) {
      if (bill.hasLink && shouldPrintBill(bill.billId)) {
        list.push({
          id: `bill-${bill.billId}`,
          kind: 'soa_bill',
          label: `SOA Bill (${bill.accountNo} · ${bill.month} ${bill.year})`,
          billId: bill.billId,
          size: 'full',
        });
      }
    }
    return list;
  }, [
    shouldPrintCover,
    shouldPrintSummary,
    rfpFitsHalf,
    summaryFitsHalf,
    accountLedgers,
    attachedSoaBills,
    printJob,
    selectedLedgerKeys,
    selectedBillIds,
  ]);

  const packedPages = useMemo(
    () => packItemsIntoLetterPages(activePrintItems, smartPrintEnabled),
    [activePrintItems, smartPrintEnabled]
  );

  const pagesSavedBySmartPrint = Math.max(0, activePrintItems.length - packedPages.length);

  const ledgerByAccountKey = useMemo(() => {
    const map = new Map<string, (typeof accountLedgers)[number]>();
    for (const acct of accountLedgers) map.set(acct.accountKey, acct);
    return map;
  }, [accountLedgers]);

  const billByIdMap = useMemo(() => {
    const map = new Map<string, (typeof attachedSoaBills)[number]>();
    for (const b of attachedSoaBills) map.set(b.billId, b);
    return map;
  }, [attachedSoaBills]);

  const isEbankingSlip = rfpPrintType === 'E-Banking';
  // Payee Name is ALWAYS the Biller / Payee (even for E-Banking)
  const coverPayeeName = (group.billerSummary || '—').toUpperCase();
  const coverModeOfPayment = isEbankingSlip ? 'E-Banking' : 'Check';
  // E-Banking Account Name (actual full name) & Account Number replace "Check Payable To"
  const ebankingFullName = (
    matchedEbanking?.accountName ||
    selectedEbankingAccountName ||
    '—'
  ).toUpperCase();
  const ebankingAccountNo = matchedEbanking?.accountNo || '—';

  const selectAllAttachments = (checked: boolean) => {
    if (group.isMultiAccount) setIncludeSummary(checked);
    const nextLedgers: Record<string, boolean> = {};
    for (const a of uniqueAccounts) nextLedgers[a.accountKey] = checked;
    setSelectedLedgerKeys(nextLedgers);
    const nextBills: Record<string, boolean> = {};
    for (const b of attachedSoaBills) nextBills[b.billId] = checked && b.hasLink;
    setSelectedBillIds(nextBills);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-[1px] flex flex-col overflow-hidden p-3 sm:p-4">
      <div className="w-full max-w-[1440px] mx-auto flex flex-col h-full bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden">
        {/* ==================== TOP PRINT WINDOW BAR (SCREEN ONLY) ==================== */}
        <div className="rfp-print-hide px-4 py-3 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                Print Window — {group.rfpNo}
              </h2>
              {isDraftPreview && (
                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold uppercase">
                  Draft Preview
                </span>
              )}
              {group.isCancelled && (
                <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold uppercase">
                  Cancelled Copy
                </span>
              )}
              {smartPrintEnabled && pagesSavedBySmartPrint > 0 && (
                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                  Smart Print saved {pagesSavedBySmartPrint} sheet
                  {pagesSavedBySmartPrint === 1 ? '' : 's'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500">
              {group.developer || '—'} · {group.billerSummary} · Letter Portrait (8.5&quot; × 11&quot;) ·{' '}
              <strong>
                {packedPages.length} Page{packedPages.length === 1 ? '' : 's'}
              </strong>{' '}
              (RFP: {rfpFitsHalf ? 'Half Page' : 'Full Page'} + {selectedAttachmentsTotal}{' '}
              Attachment{selectedAttachmentsTotal === 1 ? '' : 's'})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Smart Print Toggle */}
            <button
              type="button"
              onClick={() => setSmartPrintEnabled((v) => !v)}
              title="Automatically pack half-page forms (RFP + Summary/Ledgers) 2-up onto Letter Portrait pages while keeping attached SOA bills clean full-page"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-semibold whitespace-nowrap transition-colors ${
                smartPrintEnabled
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Smart Print: {smartPrintEnabled ? 'ON' : 'OFF'}
            </button>

            {/* Print RFP Only */}
            <button
              type="button"
              onClick={() => setPrintJob({ kind: 'rfp' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print RFP
            </button>

            {/* Separate Print Attachments Button */}
            <button
              type="button"
              disabled={selectedAttachmentsTotal === 0}
              onClick={() => setPrintJob({ kind: 'attachments' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Paperclip className="w-3.5 h-3.5" />
              Print Attachments ({selectedAttachmentsTotal})
            </button>

            {/* Print All */}
            <button
              type="button"
              onClick={() => setPrintJob({ kind: 'all' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print All ({packedPages.length}p)
            </button>

            <button
              type="button"
              onClick={() => setShowPrintOptions((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showPrintOptions ? 'Hide Fields' : 'Edit Fields'}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              aria-label="Close print window"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Collapsible Print Fields Editor */}
        {showPrintOptions && (
          <div className="rfp-print-hide px-4 py-3 border-b border-slate-200 bg-slate-50/90 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs shrink-0">
            <div className="md:col-span-4 space-y-2">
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
                      if (next === 'E-Banking' && !selectedEbankingAccountName) {
                        setSelectedEbankingAccountName(
                          snapshot.ebankingLookups?.[0]?.accountName || ''
                        );
                      }
                    }}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs font-semibold"
                  >
                    <option value="Cheque">Cheque</option>
                    <option value="E-Banking">E-Banking</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                    Payee Name (Biller)
                  </label>
                  <div className="px-2 py-1.5 rounded border border-slate-200 bg-slate-100 text-[11px] font-semibold text-slate-700 truncate">
                    {group.billerSummary || '—'}
                  </div>
                </div>
              </div>

              {rfpPrintType === 'E-Banking' ? (
                <div className="space-y-1.5">
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      Account Name (Full Name) &amp; Account Number
                    </label>
                    <select
                      value={matchedEbanking?.accountName || selectedEbankingAccountName}
                      onChange={(e) => setSelectedEbankingAccountName(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                    >
                      {(snapshot.ebankingLookups || []).map((eb) => (
                        <option key={`${eb.accountName}-${eb.accountNo}`} value={eb.accountName}>
                          {eb.accountName} ({eb.accountNo})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="rounded border border-slate-200 bg-white px-2 py-1 text-[10.5px] text-slate-700 flex items-center justify-between gap-2">
                    <span className="truncate font-semibold">{ebankingFullName}</span>
                    <span className="font-mono text-slate-600 shrink-0">{ebankingAccountNo}</span>
                  </div>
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

            <div className="md:col-span-5">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10.5px] font-semibold text-slate-600">
                  RFP Format &amp; Particulars per Entry ({effectiveEntries.length}{' '}
                  {effectiveEntries.length === 1 ? 'Entry' : 'Separate Entries'})
                </label>
                {hasCustomEntries && (
                  <button
                    type="button"
                    onClick={() => setCustomEntryTexts({})}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-blue-700 hover:underline"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset All Text
                  </button>
                )}
              </div>
              <div className="space-y-2 max-h-40 overflow-y-auto pr-0.5">
                {effectiveEntries.map((entry, idx) => (
                  <div
                    key={entry.entryKey}
                    className="rounded border border-slate-200 bg-white p-2 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[10px] font-semibold text-slate-600 font-mono">
                        #{idx + 1} · {entry.row.accountNo} ({formatPeso(entry.amount, true)})
                      </span>
                      <select
                        value={entry.templateId}
                        onChange={(e) => {
                          const nextTplId = e.target.value;
                          setEntryFormatIds((prev) => ({
                            ...prev,
                            [entry.formatKey]: nextTplId,
                          }));
                          setCustomEntryTexts((prev) => {
                            if (prev[entry.entryKey] === undefined) return prev;
                            const next = { ...prev };
                            delete next[entry.entryKey];
                            return next;
                          });
                          onEntryFormatChange?.(entry.formatKey, nextTplId);
                        }}
                        aria-label={`RFP Format for entry ${idx + 1}`}
                        className="px-2 py-0.5 rounded border border-slate-300 bg-slate-50 text-[10.5px] font-medium text-slate-800 max-w-[240px]"
                      >
                        {availableTemplates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <textarea
                      rows={effectiveEntries.length > 1 ? 2 : 3}
                      value={entry.text}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCustomEntryTexts((prev) => ({ ...prev, [entry.entryKey]: val }));
                      }}
                      className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-mono text-[10.5px] leading-snug"
                    />
                  </div>
                ))}
              </div>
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
                    placeholder="Blank"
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
                    placeholder="Blank"
                    className="w-full px-1.5 py-1 rounded border border-slate-300 bg-white text-[11px]"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== BODY: LEFT ATTACHMENTS PANEL + RIGHT LIVE PREVIEW ==================== */}
        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
          {/* LEFT SIDEBAR: Attachments Checklist & Attached SOA Bills List (Screen Only) */}
          <aside className="rfp-print-hide w-full lg:w-[340px] xl:w-[360px] border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/70 flex flex-col shrink-0 overflow-y-auto">
            {/* Checklist Header */}
            <div className="px-4 py-3 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                <Paperclip className="w-3.5 h-3.5 text-blue-700" />
                Select Attachments to Print
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => selectAllAttachments(true)}
                  className="font-semibold text-blue-700 hover:underline"
                >
                  All
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => selectAllAttachments(false)}
                  className="font-semibold text-slate-500 hover:text-slate-800"
                >
                  None
                </button>
              </div>
            </div>

            <div className="p-3.5 space-y-4 text-xs flex-1">
              {/* Smart Print Layout Rules Summary */}
              <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 inline-flex items-center gap-1">
                    <Layers className="w-3.5 h-3.5 text-emerald-700" />
                    Smart Print (Letter Portrait)
                  </span>
                  <span className="font-mono font-bold text-slate-900">
                    {packedPages.length}p
                  </span>
                </div>
                <div className="space-y-0.5 text-[10.5px] text-slate-600">
                  <div className="flex justify-between gap-2">
                    <span>RFP Cover Slip:</span>
                    <span className="font-semibold text-slate-900">
                      {rfpFitsHalf ? 'Half Page (Auto-Fit)' : 'Full Page (Expanded)'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Ledger &amp; Summary:</span>
                    <span className="font-semibold text-slate-900">Half Page</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Attached SOA Bills:</span>
                    <span className="font-semibold text-slate-900">Full Page (Clean Only)</span>
                  </div>
                </div>
                {smartPrintEnabled && (
                  <label className="pt-1 border-t border-slate-100 flex items-center gap-1.5 text-[10.5px] text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showCutGuide}
                      onChange={(e) => setShowCutGuide(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <Scissors className="w-3 h-3 text-slate-400" />
                    Show dashed cut line on 2-up pages
                  </label>
                )}
              </div>

              {/* Group 1: Generated Ledger & Summary Attachments */}
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  RFP Summary &amp; Account Ledgers
                </div>

                {group.isMultiAccount && (
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={includeSummary}
                        onChange={(e) => setIncludeSummary(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      <span className="font-semibold text-slate-800 truncate">
                        Multi-Account RFP Summary
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setPrintJob({ kind: 'single_summary' })}
                      title="Print Multi-Account Summary immediately"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-[10.5px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700 shrink-0"
                    >
                      <Printer className="w-3 h-3" />
                      Print
                    </button>
                  </div>
                )}

                {accountLedgers.map((acct) => {
                  const isChecked = Boolean(selectedLedgerKeys[acct.accountKey]);
                  return (
                    <div
                      key={`chk-ledger-${acct.accountKey}`}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 flex items-center justify-between gap-2"
                    >
                      <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) =>
                            setSelectedLedgerKeys((prev) => ({
                              ...prev,
                              [acct.accountKey]: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300"
                        />
                        <div className="min-w-0">
                          <div className="font-mono font-semibold text-slate-900 truncate">
                            Ledger · {acct.accountNo}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {acct.site || '—'} · 12-Month ({acct.targetYear})
                          </div>
                        </div>
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setPrintJob({ kind: 'single_ledger', accountKey: acct.accountKey })
                        }
                        title={`Print 12-Month Ledger for ${acct.accountNo} immediately`}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-[10.5px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700 shrink-0"
                      >
                        <Printer className="w-3 h-3" />
                        Print
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Group 2: Attached SOA Bills List */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Attached SOA Bills ({attachedSoaBills.length})
                  </span>
                  <div className="flex items-center gap-1.5 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => {
                        const next: Record<string, boolean> = {};
                        for (const b of attachedSoaBills) next[b.billId] = b.hasLink;
                        setSelectedBillIds(next);
                      }}
                      className="text-blue-700 font-semibold hover:underline inline-flex items-center gap-0.5"
                    >
                      <CheckSquare className="w-3 h-3" />
                      All Bills
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedBillIds({})}
                      className="text-slate-500 font-semibold hover:text-slate-800 inline-flex items-center gap-0.5"
                    >
                      <Square className="w-3 h-3" />
                      Clear
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  {attachedSoaBills.map((bill) => {
                    const isChecked = Boolean(selectedBillIds[bill.billId]);
                    return (
                      <div
                        key={bill.billId}
                        className={`rounded-lg border p-2.5 space-y-2 transition-colors ${
                          isChecked
                            ? 'border-blue-300 bg-blue-50/40'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!bill.hasLink}
                            onChange={(e) =>
                              setSelectedBillIds((prev) => ({
                                ...prev,
                                [bill.billId]: e.target.checked,
                              }))
                            }
                            title={
                              bill.hasLink
                                ? 'Include this SOA bill attachment when printing attachments'
                                : 'No attached bill link on this SOA'
                            }
                            className="rounded border-slate-300 mt-0.5"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-bold text-slate-900 truncate">
                                {bill.accountNo}
                              </span>
                              <span className="font-mono font-semibold text-slate-800 tabular-nums shrink-0">
                                {formatPeso(bill.amount, true)}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-slate-600 truncate">
                              {bill.month} {bill.year} · {bill.site} · {bill.soaId}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pl-5">
                          {bill.hasLink ? (
                            <>
                              <a
                                href={bill.rawLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[10.5px] font-semibold text-blue-700 hover:border-blue-400 hover:bg-blue-50"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Open Link
                              </a>
                              <button
                                type="button"
                                onClick={() =>
                                  setPrintJob({ kind: 'single_bill', billId: bill.billId })
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 text-[10.5px] font-semibold text-white hover:bg-slate-900"
                              >
                                <Printer className="w-3 h-3" />
                                Print File Now
                              </button>
                            </>
                          ) : (
                            <span className="text-[10.5px] text-slate-400 italic">
                              No scanned bill link attached
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {selectedBillCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setPrintJob({ kind: 'soa_bills' })}
                    className="w-full py-2 rounded-md border border-blue-300 bg-blue-50 text-[11px] font-bold text-blue-800 hover:bg-blue-100 inline-flex items-center justify-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print Selected SOA Bills ({selectedBillCount})
                  </button>
                )}
              </div>
            </div>
          </aside>

          {/* RIGHT PANE: SMART-PACKED LETTER PORTRAIT PREVIEW & PRINT ROOT */}
          <div className="flex-1 overflow-y-auto bg-slate-300/80 p-4 sm:p-5">
            <div className="rfp-print-root flex flex-col items-center space-y-6">
              {packedPages.map((page) => {
                const renderFormItem = (item: SmartPrintItem) => {
                  if (item.kind === 'rfp') {
                    const isHalf = item.size === 'half';
                    return (
                      <div
                        key={item.id}
                        className={`${
                          isHalf ? 'smart-slot-half px-3 py-2' : 'smart-slot-full px-3 py-3'
                        } justify-between text-[10.5px] leading-snug text-neutral-950 bg-white`}
                      >
                        <div ref={rfpTopRef} className="space-y-2">
                          <div className="relative text-center">
                            {group.isCancelled && (
                              <div className="absolute left-0 top-0 px-2 py-0.5 border border-red-700 text-red-700 font-bold text-[8.5px] uppercase tracking-wider">
                                CANCELLED COPY
                              </div>
                            )}
                            <div className="text-[12.5px] font-bold tracking-wide text-neutral-950 uppercase">
                              {resolveDeveloperFullName(group.developer)}
                            </div>
                            <div className="text-[11.5px] font-bold tracking-wide text-neutral-950 uppercase mt-0.5">
                              REQUEST FOR PAYMENT
                            </div>
                            <div className="absolute right-0 top-0 text-[9px] text-neutral-700">
                              Page 1 of 1
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-[10.5px]">
                            <div>
                              <span className="text-neutral-700">RFP No. :</span>{' '}
                              <span className="font-bold text-[11.5px] tracking-wide ml-1.5">
                                {group.rfpNo}
                              </span>
                            </div>
                            <div>
                              <span className="text-neutral-700">RFP Date :</span>{' '}
                              <span className="font-semibold ml-1.5 tabular-nums">
                                {formatSlashDate(group.rfpDate) || '—'}
                              </span>
                            </div>
                          </div>

                          <div className="border border-neutral-800 px-2.5 py-2 grid grid-cols-12 gap-2">
                            <div className="col-span-8 space-y-0.5">
                              <div className="grid grid-cols-12 items-baseline">
                                <span className="col-span-4 text-neutral-800">Payee Name :</span>
                                <span className="col-span-8 font-bold uppercase text-neutral-950">
                                  {coverPayeeName}
                                </span>
                              </div>
                              <div className="grid grid-cols-12 items-baseline">
                                <span className="col-span-4 text-neutral-800">Payment For :</span>
                                <span className="col-span-8 font-bold uppercase text-neutral-950">
                                  {group.isOnlineLiquidation
                                    ? 'ONLINE LIQUIDATION (RFP)'
                                    : 'OTHERS (RFP)'}
                                </span>
                              </div>
                              <div className="grid grid-cols-12 items-baseline">
                                <span className="col-span-4 text-neutral-800">
                                  Mode of Payment :
                                </span>
                                <span className="col-span-8 font-bold text-neutral-950">
                                  {coverModeOfPayment}
                                </span>
                              </div>
                              {isEbankingSlip ? (
                                <>
                                  <div className="grid grid-cols-12 items-baseline pt-1">
                                    <span className="col-span-4 text-neutral-800">
                                      Account Name :
                                    </span>
                                    <span className="col-span-8 font-bold uppercase text-neutral-950">
                                      {ebankingFullName}
                                    </span>
                                  </div>
                                  <div className="grid grid-cols-12 items-baseline">
                                    <span className="col-span-4 text-neutral-800">
                                      Account Number :
                                    </span>
                                    <span className="col-span-8 font-bold font-mono text-neutral-950">
                                      {ebankingAccountNo}
                                    </span>
                                  </div>
                                </>
                              ) : (
                                <div className="grid grid-cols-12 items-baseline pt-1.5">
                                  <span className="col-span-4 text-neutral-800">
                                    Check Payable To :
                                  </span>
                                  <span className="col-span-8 font-bold uppercase text-neutral-950">
                                    {coverPayeeName}
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="col-span-4 flex flex-col justify-center space-y-1 text-[10px]">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="text-neutral-800 whitespace-nowrap">
                                  Date Needed :
                                </span>
                                <span className="font-semibold tabular-nums">
                                  {formatSlashDate(dateNeeded) || '—'}
                                </span>
                              </div>
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="text-neutral-800 whitespace-nowrap">Amount :</span>
                                <span className="font-bold text-[11.5px] tabular-nums">
                                  {formatPeso(group.totalAmount, false)}
                                </span>
                              </div>
                              {group.cvNumber && (
                                <div className="flex items-baseline justify-between gap-2 pt-0.5 text-[9px] text-neutral-700">
                                  <span>CV No. :</span>
                                  <span className="font-mono font-semibold">{group.cvNumber}</span>
                                </div>
                              )}
                            </div>
                          </div>

                          <table className="w-full border-collapse border border-neutral-800 text-[9.5px]">
                            <thead>
                              <tr>
                                <th className="border border-neutral-800 px-2 py-0.5 text-left font-bold w-[82%]">
                                  Particulars
                                </th>
                                <th className="border border-neutral-800 px-2 py-0.5 text-center font-bold w-[18%]">
                                  Amount
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {effectiveEntries.map((entry) => (
                                <tr key={entry.entryKey}>
                                  <td
                                    className={`border border-neutral-800 px-2 align-top whitespace-pre-line font-medium leading-snug ${
                                      effectiveEntries.length === 1
                                        ? 'py-2 min-h-[62px] h-[66px]'
                                        : 'py-1'
                                    }`}
                                  >
                                    {entry.text}
                                  </td>
                                  <td
                                    className={`border border-neutral-800 px-2 align-top text-right font-bold tabular-nums whitespace-nowrap ${
                                      effectiveEntries.length === 1 ? 'py-2' : 'py-1'
                                    }`}
                                  >
                                    {formatPeso(entry.amount, false)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            {effectiveEntries.length > 1 && (
                              <tfoot>
                                <tr className="bg-neutral-50">
                                  <td className="border border-neutral-800 px-2 py-0.5 text-right font-bold uppercase tracking-wide">
                                    Total ({effectiveEntries.length} Entries)
                                  </td>
                                  <td className="border border-neutral-800 px-2 py-0.5 text-right font-bold tabular-nums whitespace-nowrap">
                                    {formatPeso(group.totalAmount, false)}
                                  </td>
                                </tr>
                              </tfoot>
                            )}
                          </table>
                        </div>

                        <table
                          ref={rfpSigRef}
                          className="w-full border-collapse border border-neutral-800 text-[10px] mt-2"
                        >
                          <tbody>
                            <tr>
                              <td className="border border-neutral-800 px-2 py-1.5 w-[16%] text-neutral-800">
                                Prepared By :
                              </td>
                              <td className="border border-neutral-800 px-2 py-1.5 w-[34%] font-semibold">
                                {preparedBy}
                              </td>
                              <td className="border border-neutral-800 px-2 py-1.5 w-[16%] text-neutral-800">
                                Approved By :
                              </td>
                              <td className="border border-neutral-800 px-2 py-1.5 w-[34%] font-bold uppercase text-center">
                                {approvedBy || '\u00A0'}
                              </td>
                            </tr>
                            <tr>
                              <td className="border border-neutral-800 px-2 py-1.5 text-neutral-800">
                                Checked By :
                              </td>
                              <td className="border border-neutral-800 px-2 py-1.5 font-medium">
                                {checkedBy || '\u00A0'}
                              </td>
                              <td className="border border-neutral-800 px-2 py-1.5 text-neutral-800">
                                Received By :
                              </td>
                              <td className="border border-neutral-800 px-2 py-1.5">&nbsp;</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    );
                  }

                  if (item.kind === 'summary') {
                    const isHalf = item.size === 'half';
                    return (
                      <div
                        key={item.id}
                        className={`${
                          isHalf ? 'smart-slot-half px-3 py-2' : 'smart-slot-full px-3 py-3'
                        } justify-between text-[10px] leading-snug text-neutral-950 bg-white`}
                      >
                        <div className="space-y-2.5">
                          <div>
                            <div className="h-3 bg-neutral-800 w-full" />
                            <table className="w-full border-collapse border border-neutral-800 text-[10.5px]">
                              <tbody>
                                <tr>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-semibold w-[16%]">
                                    RFP No:
                                  </td>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-bold font-mono text-[11px] w-[38%]">
                                    {group.rfpNo}
                                  </td>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-semibold text-center w-[28%]">
                                    Total Consumption
                                  </td>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-bold text-center tabular-nums w-[18%]">
                                    {totalSummaryConsumption > 0
                                      ? totalSummaryConsumption.toLocaleString('en-PH', {
                                          maximumFractionDigits: 2,
                                        })
                                      : '0'}
                                  </td>
                                </tr>
                                <tr>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-semibold">
                                    Developer:
                                  </td>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-bold text-center">
                                    {group.developer || '—'}
                                  </td>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-semibold text-center">
                                    Total Amount
                                  </td>
                                  <td className="border border-neutral-800 px-2.5 py-1 font-bold text-center tabular-nums">
                                    {formatPeso(group.totalAmount, true)}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>

                          <div className="flex items-center justify-between px-3 pt-1 text-[10.5px]">
                            <div>
                              <span className="font-bold text-neutral-900">Prepared By</span>
                              <span className="ml-2.5 font-semibold text-neutral-950">
                                {preparedBy}
                              </span>
                            </div>
                            <div className="flex items-baseline">
                              <span className="font-bold text-neutral-900">Checked By</span>
                              <span className="ml-2.5 font-semibold text-neutral-950 inline-block min-w-[140px] border-b border-neutral-400">
                                {checkedBy || '\u00A0'}
                              </span>
                            </div>
                          </div>

                          <table className="w-full border-collapse text-[10px]">
                            <thead>
                              <tr className="bg-neutral-800 text-white">
                                <th className="px-1.5 py-1 text-center font-semibold w-8">No</th>
                                <th className="px-1.5 py-1 text-center font-semibold">
                                  Account Number
                                </th>
                                <th className="px-1.5 py-1 text-center font-semibold w-12">Year</th>
                                <th className="px-1.5 py-1 text-center font-semibold w-18">Month</th>
                                <th className="px-1.5 py-1 text-center font-semibold w-14">Site</th>
                                <th className="px-1.5 py-1 text-center font-semibold">Type</th>
                                <th className="px-1.5 py-1 text-center font-semibold w-20">
                                  Consumption
                                </th>
                                <th className="px-1.5 py-1 text-right font-semibold w-22">
                                  RFP Amount
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {group.rows.map((r, idx) => {
                                const lookup = accountLookupByNorm.get(
                                  normalizeAccountKey(r.accountNo)
                                );
                                const cat = inferAccountCategoryInfo(
                                  r.biller,
                                  lookup,
                                  r.rfpCategory
                                );
                                const consNum = parseNumericConsumption(r.consumption);
                                return (
                                  <tr
                                    key={`${r.rowIndex}-${idx}`}
                                    className="border-b border-neutral-200"
                                  >
                                    <td className="px-1.5 py-1 text-center tabular-nums">
                                      {idx + 1}
                                    </td>
                                    <td className="px-1.5 py-1 text-center font-mono font-medium">
                                      {r.accountNo || '—'}
                                    </td>
                                    <td className="px-1.5 py-1 text-center tabular-nums">
                                      {r.year || '—'}
                                    </td>
                                    <td className="px-1.5 py-1 text-center">{r.month || '—'}</td>
                                    <td className="px-1.5 py-1 text-center font-medium">
                                      {r.site || '—'}
                                    </td>
                                    <td className="px-1.5 py-1 text-center">{cat.smeType}</td>
                                    <td className="px-1.5 py-1 text-center tabular-nums">
                                      {r.consumption
                                        ? consNum.toLocaleString('en-PH', {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })
                                        : '0.00'}
                                    </td>
                                    <td className="px-1.5 py-1 text-right font-medium tabular-nums whitespace-nowrap">
                                      {formatPeso(r.rfpAmount, true)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        <div className="pt-1.5 border-t border-neutral-200 flex items-center justify-between text-[8.5px] text-neutral-600">
                          <span>
                            {isEbankingSlip
                              ? `E-Banking · Payee: ${group.billerSummary} · Account Name: ${ebankingFullName} · Account No: ${ebankingAccountNo}`
                              : `Cheque Payable To: ${group.billerSummary}`}
                          </span>
                          <span>
                            {group.rows.length} Accounts · CV: {group.cvNumber || 'Pending'}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  if (item.kind === 'ledger') {
                    const acct = ledgerByAccountKey.get(item.accountKey);
                    if (!acct) return null;
                    return (
                      <div
                        key={item.id}
                        className="smart-slot-half px-2.5 py-2 justify-between text-[9px] leading-tight text-neutral-950 bg-white"
                      >
                        <div className="space-y-1">
                          <div className="flex items-baseline justify-between text-[10px] px-0.5">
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

                          <table className="w-full border-collapse border border-neutral-800 text-center text-[9px]">
                            <tbody>
                              <tr className="bg-neutral-800 text-white font-semibold">
                                <td
                                  colSpan={2}
                                  className="border border-neutral-700 py-0.5 px-2 w-[50%]"
                                >
                                  Account Name
                                </td>
                                <td
                                  colSpan={2}
                                  className="border border-neutral-700 py-0.5 px-2 w-[50%]"
                                >
                                  Provider
                                </td>
                              </tr>
                              <tr className="bg-white font-semibold text-neutral-900">
                                <td colSpan={2} className="border border-neutral-800 py-0.5 px-2">
                                  {resolveDeveloperDisplayName(acct.developer)}
                                </td>
                                <td colSpan={2} className="border border-neutral-800 py-0.5 px-2">
                                  {acct.biller || '—'}
                                </td>
                              </tr>
                              <tr className="bg-neutral-800 text-white font-semibold">
                                <td className="border border-neutral-700 py-0.5 px-2 w-[15%]">
                                  Category
                                </td>
                                <td className="border border-neutral-700 py-0.5 px-2 w-[25%]">
                                  SME Type
                                </td>
                                <td className="border border-neutral-700 py-0.5 px-2 w-[15%]">
                                  Service Rate
                                </td>
                                <td className="border border-neutral-700 py-0.5 px-2 w-[45%]">
                                  Used for
                                </td>
                              </tr>
                              <tr className="bg-white font-medium text-neutral-900">
                                <td className="border border-neutral-800 py-0.5 px-2 uppercase">
                                  {acct.categoryInfo.category}
                                </td>
                                <td className="border border-neutral-800 py-0.5 px-2">
                                  {acct.categoryInfo.smeType}
                                </td>
                                <td className="border border-neutral-800 py-0.5 px-2">
                                  {acct.categoryInfo.serviceRate}
                                </td>
                                <td className="border border-neutral-800 py-0.5 px-2">
                                  {acct.categoryInfo.usedFor}
                                </td>
                              </tr>
                            </tbody>
                          </table>

                          <table className="w-full border-collapse text-[8.5px]">
                            <thead>
                              <tr className="bg-neutral-800 text-white font-semibold">
                                <th className="py-0.5 px-1.5 text-left">Month</th>
                                <th className="py-0.5 px-1 text-center">Year</th>
                                <th className="py-0.5 px-1 text-center">From</th>
                                <th className="py-0.5 px-1 text-center">To</th>
                                <th className="py-0.5 px-1 text-center">Due Date</th>
                                <th className="py-0.5 px-1 text-center">Site Sub Date</th>
                                <th className="py-0.5 px-1 text-center">Consumption</th>
                                <th className="py-0.5 px-1.5 text-right">Amount</th>
                                <th className="py-0.5 px-1 text-center">Payment</th>
                                <th className="py-0.5 px-1.5 text-center">Status</th>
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
                                      {e && e.consumption && e.consumption !== '—'
                                        ? e.consumption
                                        : ''}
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

                        <div className="bg-neutral-800 text-white px-2.5 py-1 mt-1 flex items-center justify-between text-[9.5px] font-bold">
                          <div className="flex items-center gap-3">
                            <span>Total Requested</span>
                            <span className="tabular-nums">
                              {formatPeso(acct.totalRequested, true)}
                            </span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span>Total Paid</span>
                            <span className="tabular-nums">
                              {formatPeso(acct.totalPaid, true)}
                            </span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span>Total Bill Amount</span>
                            <span className="tabular-nums">
                              {formatPeso(acct.totalBillAmount, true)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  return null;
                };

                // ATTACHED SOA BILL PAGE — PRINT CLEANLY AS ATTACHED (FULL PAGE ONLY, NOTHING ADDED)
                if (page.mode === 'full_soa_bill') {
                  const billItem = page.items[0];
                  const bill =
                    billItem && billItem.kind === 'soa_bill'
                      ? billByIdMap.get(billItem.billId)
                      : undefined;
                  if (!bill) return null;
                  const thumbFailed = Boolean(failedThumbIds[bill.billId]);

                  return (
                    <div
                      key={`page-${page.pageNo}-${bill.billId}`}
                      className="letter-print-page-wrap w-full max-w-[8.5in] space-y-1.5"
                    >
                      {/* Screen-only page label & quick actions (never printed!) */}
                      <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-2 px-1">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                          <Paperclip className="w-3.5 h-3.5 text-slate-700" />
                          Page {page.pageNo} of {packedPages.length} · Attached SOA Bill (Full Page
                          Clean) — {bill.accountNo} ({bill.month} {bill.year})
                        </div>
                        <div className="flex items-center gap-1.5">
                          <a
                            href={bill.rawLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-[10.5px] font-semibold text-blue-700 hover:bg-blue-50"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Open Link
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              setPrintJob({ kind: 'single_bill', billId: bill.billId })
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900 text-[10.5px] font-semibold text-white hover:bg-slate-800"
                          >
                            <Printer className="w-3 h-3" />
                            Print File Now
                          </button>
                        </div>
                      </div>

                      {/* PURE FULL-PAGE ATTACHED BILL — NOTHING ELSE ADDED */}
                      <section className="letter-print-page letter-print-page-clean border border-neutral-400 shadow-md items-center justify-center bg-white">
                        {bill.printableImageUrl && !thumbFailed ? (
                          <img
                            src={bill.printableImageUrl}
                            alt=""
                            onError={() =>
                              setFailedThumbIds((prev) => ({ ...prev, [bill.billId]: true }))
                            }
                            className="soa-bill-clean-img"
                          />
                        ) : bill.preview.kind === 'drive_file' ||
                          bill.preview.kind === 'drive_folder' ||
                          bill.preview.kind === 'direct_pdf' ? (
                          <iframe
                            src={bill.preview.embedUrl}
                            title={`SOA Bill ${bill.accountNo}`}
                            className="w-full h-full border-0 bg-white"
                          />
                        ) : (
                          <div className="rfp-print-hide p-6 text-center space-y-2 text-xs text-slate-600">
                            <p className="font-semibold text-slate-800">
                              Preview unavailable — open original link to print this attachment.
                            </p>
                            <a
                              href={bill.rawLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-blue-700 font-semibold hover:underline"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Open Attached File
                            </a>
                          </div>
                        )}
                      </section>
                    </div>
                  );
                }

                // FORM PAGE (PAIRED 2-UP HALF, SINGLE HALF, OR FULL FORM ON LETTER PORTRAIT)
                const hasRfpOnPage = page.items.some((i) => i.kind === 'rfp');
                const modeBadge =
                  page.mode === 'paired_half'
                    ? 'Smart Packed (2-Up Half)'
                    : page.mode === 'single_half'
                    ? 'Half Page on Letter'
                    : 'Full Page (Auto-Expanded)';

                return (
                  <div
                    key={`page-${page.pageNo}-${page.items.map((i) => i.id).join('+')}`}
                    className="letter-print-page-wrap w-full max-w-[8.5in] space-y-1.5"
                  >
                    {/* Screen-only Letter Page Header */}
                    <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-2 px-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-800">
                        <FileText className="w-3.5 h-3.5 text-blue-700" />
                        <span>
                          Page {page.pageNo} of {packedPages.length}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            page.mode === 'paired_half'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {modeBadge}
                        </span>
                        <span className="font-normal text-slate-600">
                          {page.items.map((i) => i.label).join(' + ')}
                        </span>
                      </div>

                      {hasRfpOnPage && (
                        <button
                          type="button"
                          onClick={() => setPrintJob({ kind: 'rfp' })}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 text-[11px] font-semibold text-white hover:bg-blue-800"
                        >
                          <Printer className="w-3 h-3" />
                          Print RFP Only
                        </button>
                      )}
                    </div>

                    <section
                      className={`letter-print-page ${
                        page.mode === 'full_form' ? '' : 'letter-print-page-fixed'
                      } border border-neutral-400 shadow-md bg-white`}
                    >
                      {renderFormItem(page.items[0])}

                      {page.mode === 'paired_half' && page.items[1] && (
                        <>
                          <div className="smart-cut-divider">
                            {showCutGuide && (
                              <div className="w-full border-t border-dashed border-neutral-300" />
                            )}
                          </div>
                          {renderFormItem(page.items[1])}
                        </>
                      )}
                    </section>
                  </div>
                );
              })}

              {packedPages.length === 0 && (
                <div className="rfp-print-hide rounded-xl border border-slate-300 bg-white px-8 py-12 text-center text-xs text-slate-500">
                  No sheets selected for printing. Check attachments on the left or click{' '}
                  <strong>Print RFP</strong>.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
