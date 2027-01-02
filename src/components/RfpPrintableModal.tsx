import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  FileText,
  Layers,
  Lock,
  Paperclip,
  Printer,
  RotateCcw,
  Save,
  Scissors,
  SlidersHorizontal,
  Square,
  Trash2,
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
  isNonBillConnectedSoaType,
} from '../types/billing';
import {
  buildAccountHistoricalLedger,
  buildRfpCompositeKey,
  fetchDriveFileBase64,
  normalizeAccountKey,
  parseMoneyNumber,
  resolveCancelledRfpRefsForGroup,
  resolveDocumentPreviewUrl,
  resolveEbankingLookup,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate, formatShortMonthDay } from '../utils/billingUi';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';
import { InlineBillQrCode } from './LedgerAttachmentQrStrip';
import { shortenAttachmentUrlForQr } from '../utils/qrCodeSvg';
import { resolveRfpPrintAccountDisplay } from '../utils/specialRulesEngine';
import {
  getCachedRenderedPdfPages,
  renderBase64PdfToPageImages,
} from '../utils/pdfPageRenderer';
import { NumericDateInput } from './NumericDateInput';

export interface DraftRfpControlConfig {
  rfpYear: string;
  rfpMonth: string;
  rfpSeq: string;
  rfpNo: string;
  isFormatValid: boolean;
  isDuplicateRfpNo: boolean;
  canCreateRfp: boolean;
  isSubmitting: boolean;
  isPrintedPendingSave: boolean;
  printedJobLabels: string[];
  missingOnlineReceiptAccountNo?: string;
  onChangeYear: (val: string) => void;
  onChangeMonth: (val: string) => void;
  onChangeSeq: (val: string) => void;
  onBlurMonth: () => void;
  onBlurSeq: () => void;
  onDraftPrinted: (jobLabel: string) => void;
  onRequestCreateRfp: (autoPrintAfterSave?: 'all' | 'rfp') => void;
  onMinimizeKeepLocked: () => void;
  onRequestDiscardPrintedDraft: () => void;
}

interface RfpPrintableModalProps {
  group: RfpBatchGroup;
  snapshot: BillingWorkspaceSnapshot;
  dbConfig?: DatabaseConfig;
  preparedBy: string;
  initialEntryFormatIds?: Record<string, string>;
  fallbackTemplateId?: string;
  isDraftPreview?: boolean;
  draftRfpControl?: DraftRfpControlConfig;
  autoPrintJob?: 'all' | 'rfp' | null;
  onAutoPrintConsumed?: () => void;
  onEntryFormatChange?: (entryFormatKey: string, templateId: string) => void;
  onClose: () => void;
}

type PrintJob =
  | null
  | { kind: 'all' }
  | { kind: 'rfp' }
  | { kind: 'summary_ledger' }
  | { kind: 'all_attachments' }
  | { kind: 'except_rfp' }
  | { kind: 'attachments' }
  | { kind: 'soa_bills' }
  | { kind: 'single_summary' }
  | { kind: 'single_ledger'; accountKey: string }
  | { kind: 'single_bill'; billId: string };

const LETTER_USABLE_HEIGHT_PX = 976; // ~10.17in at 96dpi (leaves safe margin inside 10.5in printable Letter Portrait)
const HALF_LETTER_MAX_PX = 484; // Half-page threshold for deciding if multi-SOA RFP can share Page 1 with Summary
const SMART_PACK_GAP_PX = 18; // ~0.19in cut-guide divider between stacked items

type SmartPrintItem =
  | { id: 'rfp'; kind: 'rfp'; label: string; occupiedPx: number }
  | { id: 'summary'; kind: 'summary'; label: string; occupiedPx: number }
  | { id: string; kind: 'ledger'; label: string; accountKey: string; occupiedPx: number }
  | { id: string; kind: 'soa_bill'; label: string; billId: string; occupiedPx: number };

interface SmartPackedPage {
  pageNo: number;
  mode: 'packed_multi' | 'single_form' | 'full_soa_bill';
  usedPx: number;
  items: SmartPrintItem[];
}

function packItemsIntoLetterPages(
  items: SmartPrintItem[],
  smartEnabled: boolean,
  isMultiAccount: boolean
): SmartPackedPage[] {
  const pages: SmartPackedPage[] = [];
  if (!smartEnabled) {
    for (const item of items) {
      pages.push({
        pageNo: pages.length + 1,
        mode: item.kind === 'soa_bill' ? 'full_soa_bill' : 'single_form',
        usedPx: item.occupiedPx,
        items: [item],
      });
    }
    return pages;
  }

  // Attached SOA bills ALWAYS print last, each on its own solo full Letter Portrait page (never half-page).
  const fullSoaBills = items.filter((i) => i.kind === 'soa_bill');
  const rfpItem = items.find((i) => i.kind === 'rfp') || null;
  const summaryItem = items.find((i) => i.kind === 'summary') || null;
  const ledgerItems = items.filter((i) => i.kind === 'ledger');

  const formBins: Array<{ items: SmartPrintItem[]; usedPx: number }> = [];
  const clampPx = (px: number) => Math.max(120, Math.min(LETTER_USABLE_HEIGHT_PX, Math.ceil(px)));

  const packSequentialLedgers = (ledgers: SmartPrintItem[], seedBin?: { items: SmartPrintItem[]; usedPx: number }) => {
    let currentBin = seedBin || null;
    for (const led of ledgers) {
      const h = clampPx(led.occupiedPx);
      if (currentBin && currentBin.usedPx + SMART_PACK_GAP_PX + h <= LETTER_USABLE_HEIGHT_PX) {
        currentBin.items.push(led);
        currentBin.usedPx += SMART_PACK_GAP_PX + h;
      } else {
        currentBin = { items: [led], usedPx: h };
        formBins.push(currentBin);
      }
    }
  };

  if (!isMultiAccount) {
    // Single-SOA RFP: pack RFP + its 1 Account Ledger together on Page 1 when they fit
    let firstBin: { items: SmartPrintItem[]; usedPx: number } | undefined;
    if (rfpItem) {
      firstBin = { items: [rfpItem], usedPx: clampPx(rfpItem.occupiedPx) };
      formBins.push(firstBin);
    }
    packSequentialLedgers(ledgerItems, firstBin);
  } else {
    // Multi-SOA RFP:
    // - If RFP fits in a half page, Summary may share Page 1 with RFP (when both fit), then Ledgers on next page(s).
    // - Else RFP takes Page 1 solo, Summary starts on Page 2, followed by Ledgers.
    let summaryBin: { items: SmartPrintItem[]; usedPx: number } | undefined;
    if (rfpItem) {
      const rfpH = clampPx(rfpItem.occupiedPx);
      const rfpBin: { items: SmartPrintItem[]; usedPx: number } = { items: [rfpItem], usedPx: rfpH };
      formBins.push(rfpBin);

      if (summaryItem) {
        const sumH = clampPx(summaryItem.occupiedPx);
        if (rfpH <= HALF_LETTER_MAX_PX && rfpH + SMART_PACK_GAP_PX + sumH <= LETTER_USABLE_HEIGHT_PX) {
          rfpBin.items.push(summaryItem);
          rfpBin.usedPx += SMART_PACK_GAP_PX + sumH;
          // Ledgers start cleanly on the next page after RFP + Summary
          summaryBin = undefined;
        } else {
          summaryBin = { items: [summaryItem], usedPx: sumH };
          formBins.push(summaryBin);
        }
      }
    } else if (summaryItem) {
      summaryBin = { items: [summaryItem], usedPx: clampPx(summaryItem.occupiedPx) };
      formBins.push(summaryBin);
    }

    packSequentialLedgers(ledgerItems, summaryBin);
  }

  for (const bin of formBins) {
    pages.push({
      pageNo: pages.length + 1,
      mode: bin.items.length > 1 ? 'packed_multi' : 'single_form',
      usedPx: bin.usedPx,
      items: bin.items,
    });
  }

  for (const billItem of fullSoaBills) {
    pages.push({
      pageNo: pages.length + 1,
      mode: 'full_soa_bill',
      usedPx: LETTER_USABLE_HEIGHT_PX,
      items: [billItem],
    });
  }

  return pages;
}

function estimateRfpOccupiedPx(entries: Array<{ text: string }>): number {
  let visualLines = 0;
  for (const entry of entries) {
    const rawLines = (entry.text || '').split('\n');
    for (const line of rawLines) {
      visualLines += Math.max(1, Math.ceil(line.length / 72));
    }
    visualLines += 1;
  }
  return Math.min(LETTER_USABLE_HEIGHT_PX, Math.round(270 + visualLines * 14));
}

function estimateSummaryOccupiedPx(rowCount: number): number {
  return Math.min(LETTER_USABLE_HEIGHT_PX, Math.round(175 + rowCount * 24));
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
  'THE NEW APEC DEVELOPMENT CORP': 'THE NEW APEC DEVELOPMENT CORPORATION',
  'THE NEW APEC DEVELOPMENT CORP.': 'THE NEW APEC DEVELOPMENT CORPORATION',
  'THE NEW APEC DEVELOPMENT CORPORATION': 'THE NEW APEC DEVELOPMENT CORPORATION',
  CDC: 'CUMBERLAND DEVELOPMENT CORPORATION',
  'CUMBERLAND DEVELOPMENT CORP': 'CUMBERLAND DEVELOPMENT CORPORATION',
  'CUMBERLAND DEVELOPMENT CORP.': 'CUMBERLAND DEVELOPMENT CORPORATION',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'CUMBERLAND DEVELOPMENT CORPORATION',
  ALC: 'AMANALAND CORPORATION',
  'AMANALAND CORP': 'AMANALAND CORPORATION',
  'AMANALAND CORP.': 'AMANALAND CORPORATION',
  'AMANALAND CORPORATION': 'AMANALAND CORPORATION',
};

const DEVELOPER_DISPLAY_NAME_MAP: Record<string, string> = {
  'THE NEW APEC DEVELOPMENT CORPORATION': 'The New Apec Development Corporation',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'Cumberland Development Corporation',
  'AMANALAND CORPORATION': 'Amanaland Corporation',
};

function resolveDeveloperFullName(rawDev: string): string {
  const trimmed = (rawDev || '').trim();
  if (!trimmed) return 'THE NEW APEC DEVELOPMENT CORPORATION';
  return DEVELOPER_FULL_NAME_MAP[trimmed.toUpperCase()] || trimmed.toUpperCase();
}

function resolveDeveloperDisplayName(rawDev: string): string {
  const full = resolveDeveloperFullName(rawDev);
  return DEVELOPER_DISPLAY_NAME_MAP[full] || full;
}

function formatSlashDate(raw: string): string {
  return formatDisplayDate(raw);
}

function formatLedgerDate(raw: string): string {
  return formatDisplayDate(raw);
}

function formatPeso(value: number | string | undefined, withSymbol = true): string {
  const num =
    typeof value === 'number'
      ? value
      : parseMoneyNumber(typeof value === 'string' ? value : '') ?? 0;
  const safeNum = Object.is(num, -0) || Math.abs(num) < 0.0005 ? 0 : num;
  const isNeg = safeNum < 0;
  const formatted = Math.abs(safeNum).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (!withSymbol) return isNeg ? `-${formatted}` : formatted;
  return isNeg ? `-₱${formatted}` : `₱${formatted}`;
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

export interface RfpParticularsAmountsInput {
  billedAmount?: number;
  feeAmount?: number;
  totalAmount?: number;
  feeBreakdown?: Array<{ type: string; amount: number }>;
}

function formatParticularsMoney(value: number, includeSymbol: boolean): string {
  const safe = Number.isFinite(value) ? value : 0;
  const formatted = safe.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return includeSymbol ? `₱${formatted}` : formatted;
}

function resolveSpecificFeeAmount(
  label: string,
  feeTotal: number,
  feeBreakdown: Array<{ type: string; amount: number }>
): number {
  const low = label.toLowerCase();
  const specificPatterns: Array<{ rx: RegExp; match: RegExp }> = [
    { rx: /transfer\s*fee/, match: /transfer/i },
    { rx: /transaction\s*fee/, match: /transaction/i },
    { rx: /recon\s*fee|reconnection/, match: /recon/i },
    { rx: /membership\s*fee/, match: /membership/i },
    { rx: /surcharge/, match: /surcharge/i },
    { rx: /penalt/, match: /penalt/i },
  ];
  for (const p of specificPatterns) {
    if (p.rx.test(low)) {
      const sum = feeBreakdown
        .filter((f) => p.match.test(f.type))
        .reduce((acc, f) => acc + f.amount, 0);
      return Number(sum.toFixed(2));
    }
  }
  return feeTotal;
}

export function renderRfpParticularsFromTemplate(
  template: string,
  lines: Array<{
    site?: string;
    month?: string;
    year?: string;
    accountNo?: string;
    transactionType?: string;
    rfpAmount?: string | number;
    amount?: string | number;
  }>,
  fallbackSite = '',
  amountsOverride?: RfpParticularsAmountsInput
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

  // Resolve Billed Amount, Fee Amount, Total Amount, and Fee Breakdown
  let billedTotal = 0;
  let feeTotal = 0;
  const derivedBreakdown: Array<{ type: string; amount: number }> = [];

  if (amountsOverride) {
    billedTotal = Number((amountsOverride.billedAmount ?? 0).toFixed(2));
    feeTotal = Number((amountsOverride.feeAmount ?? 0).toFixed(2));
    if (amountsOverride.feeBreakdown) {
      for (const f of amountsOverride.feeBreakdown) {
        if (f.amount > 0) derivedBreakdown.push({ type: f.type, amount: Number(f.amount.toFixed(2)) });
      }
    }
  } else {
    for (const r of lines) {
      const amt = parseMoneyNumber(String(r.rfpAmount ?? r.amount ?? '')) ?? 0;
      if (isNonBillConnectedSoaType(r.transactionType)) {
        feeTotal += amt;
        if (amt > 0) {
          derivedBreakdown.push({
            type: (r.transactionType || 'Fee').trim(),
            amount: Number(amt.toFixed(2)),
          });
        }
      } else {
        billedTotal += amt;
      }
    }
    billedTotal = Number(billedTotal.toFixed(2));
    feeTotal = Number(feeTotal.toFixed(2));
  }
  const grandTotal = Number(
    (amountsOverride?.totalAmount ?? billedTotal + feeTotal).toFixed(2)
  );
  const feeBreakdownText =
    derivedBreakdown.length > 0
      ? derivedBreakdown
          .map((f) => `${f.type} ${formatParticularsMoney(f.amount, true)}`)
          .join(', ')
      : formatParticularsMoney(0, true);
  const feeDisplayWithLabel =
    feeTotal > 0 && derivedBreakdown.length > 0
      ? `${formatParticularsMoney(feeTotal, true)} (${derivedBreakdown
          .map((f) =>
            derivedBreakdown.length > 1
              ? `${f.type}: ${formatParticularsMoney(f.amount, true)}`
              : f.type
          )
          .join(', ')})`
      : formatParticularsMoney(feeTotal, true);

  let filledBilledInTemplate = false;
  let filledFeeInTemplate = false;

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

      // Bracketed Billed Amount placeholder
      out = out.replace(
        /(PHP\s*|₱\s*)?\[\s*(?:BILLED|BILL|PRINCIPAL)\s*(?:_|\s)*(?:AMOUNT|AMT)?\s*\]/gi,
        (_m, prefix) => {
          filledBilledInTemplate = true;
          const p = prefix ? String(prefix) : '';
          return `${p}${formatParticularsMoney(billedTotal, !p)}`;
        }
      );

      // Bracketed Fee Breakdown placeholder
      out = out.replace(/\[\s*FEE\s*(?:BREAKDOWN|DETAILS|LIST)\s*\]/gi, () => {
        filledFeeInTemplate = true;
        return feeBreakdownText;
      });

      // Bracketed Fee placeholder (generic or specific fee type)
      out = out.replace(
        /(PHP\s*|₱\s*)?\[\s*(?:(?:TOTAL|ADDITIONAL|OTHER|CONVENIENCE|TRANSFER|TRANSACTION|RECON|MEMBERSHIP|SERVICE)\s*)?(?:FEES?(?:\s*AMOUNT)?|SURCHARGE|PENALT(?:Y|IES))\s*\]/gi,
        (match, prefix) => {
          filledFeeInTemplate = true;
          const p = prefix ? String(prefix) : '';
          const amt = resolveSpecificFeeAmount(match, feeTotal, derivedBreakdown);
          return `${p}${formatParticularsMoney(amt, !p)}`;
        }
      );

      // Bracketed Total Amount placeholder
      out = out.replace(
        /(PHP\s*|₱\s*)?\[\s*(?:TOTAL|RFP)\s*(?:_|\s)*AMOUNT\s*\]|\[\s*TOTAL\s*\]/gi,
        (_m, prefix) => {
          const p = prefix ? String(prefix) : '';
          return `${p}${formatParticularsMoney(grandTotal, !p)}`;
        }
      );

      // Contextual [AMOUNT] placeholder when line explicitly says Billed Amount or Fee
      if (/\[\s*AMOUNT\s*\]/i.test(out)) {
        if (/BILLED|BILL\s*AMOUNT|PRINCIPAL/i.test(out)) {
          out = out.replace(/(PHP\s*|₱\s*)?\[\s*AMOUNT\s*\]/gi, (_m, prefix) => {
            filledBilledInTemplate = true;
            const p = prefix ? String(prefix) : '';
            return `${p}${formatParticularsMoney(billedTotal, !p)}`;
          });
        } else if (/\bFEE|SURCHARGE|PENALT/i.test(out)) {
          out = out.replace(/(PHP\s*|₱\s*)?\[\s*AMOUNT\s*\]/gi, (_m, prefix) => {
            filledFeeInTemplate = true;
            const p = prefix ? String(prefix) : '';
            const amt = resolveSpecificFeeAmount(out, feeTotal, derivedBreakdown);
            return `${p}${formatParticularsMoney(amt, !p)}`;
          });
        } else {
          out = out.replace(/(PHP\s*|₱\s*)?\[\s*AMOUNT\s*\]/gi, (_m, prefix) => {
            const p = prefix ? String(prefix) : '';
            return `${p}${formatParticularsMoney(grandTotal, !p)}`;
          });
        }
      }

      if (/\bAT\s*$/i.test(out)) {
        out = `${out.trim()} ${siteText}`;
      }
      if (/ACCOUNT\s*NUMBER\s*:\s*$/i.test(out)) {
        out = `${out.trim()} ${accountText}`;
      }

      // Trailing-colon / blank-placeholder lines (matches LUT_Dropdown convention like `BILLED AMOUNT:` / `FEE:`)
      const billedColonMatch = /^(.*(?:BILLED\s*AMOUNT|BILL\s*AMOUNT|AMOUNT\s*BILLED)\s*:\s*)(PHP|₱)?\s*(?:_+)?\s*$/i.exec(
        out
      );
      if (billedColonMatch) {
        filledBilledInTemplate = true;
        const curr = billedColonMatch[2] ? `${billedColonMatch[2]} ` : '';
        out = `${billedColonMatch[1].trim()} ${curr}${formatParticularsMoney(billedTotal, !curr)}`.replace(
          /\s{2,}/g,
          ' '
        );
      }

      const feeColonMatch = /^(.*(?:(?:TRANSFER|TRANSACTION|RECON|MEMBERSHIP|CONVENIENCE|SERVICE|ADDITIONAL|OTHER|TOTAL)\s*)?(?:FEES?|SURCHARGE|PENALT(?:Y|IES))\s*:\s*)(PHP|₱)?\s*(?:_+)?\s*$/i.exec(
        out
      );
      if (feeColonMatch) {
        filledFeeInTemplate = true;
        const curr = feeColonMatch[2] ? `${feeColonMatch[2]} ` : '';
        const isSpecific = /transfer|transaction|recon|membership|surcharge|penalt/i.test(
          feeColonMatch[1]
        );
        if (isSpecific) {
          const amt = resolveSpecificFeeAmount(feeColonMatch[1], feeTotal, derivedBreakdown);
          out = `${feeColonMatch[1].trim()} ${curr}${formatParticularsMoney(amt, !curr)}`.replace(
            /\s{2,}/g,
            ' '
          );
        } else {
          const valText = curr
            ? `${curr}${formatParticularsMoney(feeTotal, false)}${
                feeTotal > 0 && derivedBreakdown.length > 0
                  ? ` (${derivedBreakdown.map((f) => f.type).join(', ')})`
                  : ''
              }`
            : feeDisplayWithLabel;
          out = `${feeColonMatch[1].trim()} ${valText}`.replace(/\s{2,}/g, ' ');
        }
      }

      const totalColonMatch = /^(.*(?:TOTAL\s*AMOUNT|RFP\s*AMOUNT|TOTAL)\s*:\s*)(PHP|₱)?\s*(?:_+)?\s*$/i.exec(
        out
      );
      if (totalColonMatch) {
        const curr = totalColonMatch[2] ? `${totalColonMatch[2]} ` : '';
        out = `${totalColonMatch[1].trim()} ${curr}${formatParticularsMoney(grandTotal, !curr)}`.replace(
          /\s{2,}/g,
          ' '
        );
      }

      return out;
    })
    .filter(Boolean);

  // If this entry has attached fees and the chosen template did not already include Billed Amount / Fee lines, append them cleanly
  if (feeTotal > 0) {
    if (!filledBilledInTemplate && billedTotal > 0) {
      rendered.push(`BILLED AMOUNT: ${formatParticularsMoney(billedTotal, true)}`);
    }
    if (!filledFeeInTemplate) {
      rendered.push(`FEE: ${feeDisplayWithLabel}`);
    }
  }

  return rendered.join('\n');
}

function normalizeLedgerStatusLabel(rawStatus: string, isCurrentTarget?: boolean): string {
  const s = (rawStatus || '').trim();
  if (!s) return isCurrentTarget ? 'PROCESSED' : '';
  const low = s.toLowerCase();
  if (low.includes('settled via advance') || low.includes('adv. settled')) return 'ADV. SETTLED';
  if (low.includes('credit carryover') || low.includes('credit bal')) return 'CREDIT BAL.';
  if (low.includes('zero bill')) return 'ZERO BILL';
  if (low.includes('paid') && low.includes('liquidat')) return 'PAID / LIQ.';
  if (low === 'paid' || low.includes('paid')) return 'PAID';
  if (low.includes('cheque') || low.includes('check')) return 'CHEQUE REL.';
  if (low.includes('processing') || low.includes('pending')) return 'PROCESSED';
  return s.toUpperCase();
}

export const RfpPrintableModal: React.FC<RfpPrintableModalProps> = ({
  group,
  snapshot,
  dbConfig,
  preparedBy,
  initialEntryFormatIds,
  fallbackTemplateId,
  isDraftPreview = false,
  draftRfpControl,
  autoPrintJob = null,
  onAutoPrintConsumed,
  onEntryFormatChange,
  onClose,
}) => {
  const [showPrintOptions, setShowPrintOptions] = useState(false);
  const [printJob, setPrintJob] = useState<PrintJob>(null);
  const [smartPrintEnabled, setSmartPrintEnabled] = useState(true);
  const [showCutGuide, setShowCutGuide] = useState(true);
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
  const [hasPrintedLocallyInDraft, setHasPrintedLocallyInDraft] = useState(false);
  const [rfpRequiredPrompt, setRfpRequiredPrompt] = useState<string | null>(null);
  const [showUnsavedCloseGuard, setShowUnsavedCloseGuard] = useState(false);
  const [liveSnapshot, setLiveSnapshot] = useState<BillingWorkspaceSnapshot>(snapshot);
  useEffect(() => {
    setLiveSnapshot((prev) => {
      if (
        (prev.migratedAll?.length || 0) > 0 &&
        (snapshot.migratedAll?.length || 0) === 0
      ) {
        return {
          ...snapshot,
          migratedAll: prev.migratedAll,
          migratedCancelledRfpGroups: prev.migratedCancelledRfpGroups,
        };
      }
      return snapshot;
    });
  }, [snapshot]);
  useEffect(() => {
    return subscribeBillingSnapshotUpdates((updated) => {
      setLiveSnapshot((prev) => {
        if (
          (prev.migratedAll?.length || 0) > 0 &&
          (updated.migratedAll?.length || 0) === 0
        ) {
          return {
            ...updated,
            migratedAll: prev.migratedAll,
            migratedCancelledRfpGroups: prev.migratedCancelledRfpGroups,
          };
        }
        return updated;
      });
    });
  }, []);

  const detectedCancelledRfpNos = useMemo(() => {
    if (group.isCancelled) return [];
    const fromGroup = group.replacedCancelledRfpNos || [];
    const fromLive = resolveCancelledRfpRefsForGroup(
      group,
      liveSnapshot.rfpAll || [],
      liveSnapshot.migratedAll,
      liveSnapshot.accountEquivalenceMap
    );
    if (fromGroup.length === 0) return fromLive;
    if (fromLive.length === 0) return fromGroup;
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const n of [...fromGroup, ...fromLive]) {
      const k = n.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      merged.push(n.trim());
    }
    return merged;
  }, [group, liveSnapshot.rfpAll, liveSnapshot.migratedAll, liveSnapshot.accountEquivalenceMap]);
  const defaultCancelledRfpTopText = useMemo(
    () =>
      detectedCancelledRfpNos.length > 0
        ? `Cancelled RFP: ${detectedCancelledRfpNos.join(', ')}`
        : '',
    [detectedCancelledRfpNos]
  );
  const [cancelledRfpTopText, setCancelledRfpTopText] = useState<string>(
    () => defaultCancelledRfpTopText
  );
  useEffect(() => {
    setCancelledRfpTopText(defaultCancelledRfpTopText);
  }, [group.groupKey, defaultCancelledRfpTopText]);

  const draftRfpSeqInputRef = useRef<HTMLInputElement | null>(null);
  const rfpTopRef = useRef<HTMLDivElement | null>(null);
  const rfpSigRef = useRef<HTMLTableElement | null>(null);
  const summarySlotRef = useRef<HTMLDivElement | null>(null);
  const ledgerSlotRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const hasValidDraftRfpNo = Boolean(
    draftRfpControl?.isFormatValid && !draftRfpControl?.isDuplicateRfpNo
  );
  const isRfpNumberMissingInDraft = Boolean(isDraftPreview && draftRfpControl && !hasValidDraftRfpNo);
  const isPrintedPendingSave = Boolean(
    isDraftPreview && (hasPrintedLocallyInDraft || draftRfpControl?.isPrintedPendingSave)
  );
  // Hardened: ANY open Pre-RFP Draft Print View locks closing until official RFP # is saved, kept locked, or explicitly cancelled
  const isDraftCloseLocked = Boolean(isDraftPreview && draftRfpControl);

  // Clear prompts automatically once draft becomes saved or RFP number becomes valid
  useEffect(() => {
    if (!isDraftPreview || hasValidDraftRfpNo) {
      setRfpRequiredPrompt(null);
    }
    if (!isDraftPreview) {
      setShowUnsavedCloseGuard(false);
      setHasPrintedLocallyInDraft(false);
    }
  }, [isDraftPreview, hasValidDraftRfpNo]);

  // Auto-focus RFP # field whenever opening/resuming a locked pre-RFP print window without a valid RFP #
  useEffect(() => {
    if (isDraftCloseLocked && !hasValidDraftRfpNo) {
      const id = window.requestAnimationFrame(() => {
        draftRfpSeqInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(id);
    }
  }, [isDraftCloseLocked, hasValidDraftRfpNo]);

  // Automatically trigger requested RFP Slip / Full Packet print immediately after saving the RFP
  useEffect(() => {
    if (!isDraftPreview && autoPrintJob) {
      setPrintJob({ kind: autoPrintJob });
      onAutoPrintConsumed?.();
    }
  }, [isDraftPreview, autoPrintJob, onAutoPrintConsumed]);

  const focusDraftRfpSeqInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      draftRfpSeqInputRef.current?.focus();
      draftRfpSeqInputRef.current?.select();
    });
  }, []);

  const describePrintJobLabel = (job: NonNullable<PrintJob>): string => {
    switch (job.kind) {
      case 'summary_ledger':
        return 'Summary & Ledgers';
      case 'all_attachments':
        return 'Bill Scans';
      case 'except_rfp':
        return 'Attachments (No RFP Slip)';
      case 'attachments':
        return 'Attachments';
      case 'soa_bills':
        return 'Selected Bill Scans';
      case 'single_summary':
        return 'Multi-Account Summary';
      case 'single_ledger':
        return 'Account Ledger';
      case 'single_bill':
        return 'Bill Scan';
      case 'rfp':
        return 'RFP Slip';
      case 'all':
        return 'Full Packet';
    }
  };

  const triggerPrintJob = useCallback(
    (job: NonNullable<PrintJob>) => {
      const includesRfpCoverSlip = job.kind === 'all' || job.kind === 'rfp';
      if (includesRfpCoverSlip && isDraftPreview && draftRfpControl) {
        if (!hasValidDraftRfpNo) {
          setRfpRequiredPrompt(
            draftRfpControl.isDuplicateRfpNo
              ? `RFP ${draftRfpControl.rfpNo} already exists in active RFP_Request for ${group.developer || 'this developer'}. Enter a unique official RFP Number for this developer before saving and printing the RFP Slip.`
              : 'Enter the actual RFP Number (YYYY-MM-NNNNNNN) from your RFP system below before printing the RFP Slip or full packet. You can already print Summary, Ledgers, and Bill Scans now.'
          );
          focusDraftRfpSeqInput();
          return;
        }
        if (draftRfpControl.missingOnlineReceiptAccountNo) {
          setRfpRequiredPrompt(
            `Online receipt details are required for account ${draftRfpControl.missingOnlineReceiptAccountNo} before saving and printing the RFP Slip.`
          );
          return;
        }
        if (!draftRfpControl.canCreateRfp) {
          setRfpRequiredPrompt(
            'Your account does not have Create RFP permission to save and issue an official RFP Slip.'
          );
          return;
        }
        // Always save to RFP_Request BEFORE printing the official RFP Cover Slip so it can never be printed and forgotten!
        setRfpRequiredPrompt(null);
        draftRfpControl.onRequestCreateRfp(job.kind);
        return;
      }
      setRfpRequiredPrompt(null);
      if (isDraftPreview) {
        setHasPrintedLocallyInDraft(true);
        draftRfpControl?.onDraftPrinted(describePrintJobLabel(job));
      }
      setPrintJob(job);
    },
    [isDraftPreview, draftRfpControl, hasValidDraftRfpNo, focusDraftRfpSeqInput]
  );

  const handleRequestClose = useCallback(() => {
    if (isDraftCloseLocked && draftRfpControl) {
      setShowUnsavedCloseGuard(true);
      focusDraftRfpSeqInput();
      return;
    }
    onClose();
  }, [isDraftCloseLocked, draftRfpControl, focusDraftRfpSeqInput, onClose]);

  // Mark body while Print Window modal is open so @media print hides underlying app chrome cleanly (no duplicated pages)
  useEffect(() => {
    document.body.classList.add('rfp-modal-print-active');
    return () => {
      document.body.classList.remove('rfp-modal-print-active');
    };
  }, []);

  // Close print window on Escape key (when no print job is active)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !printJob) {
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRequestClose, printJob]);

  // Note: window.print() trigger lives below multi-page PDF state so it waits for all PDF pages to finish rendering.

  // Quick lookup map from snapshot.accountLookups (LUT_Accnts + LUT_AccntUsage)
  const accountLookupByNorm = useMemo(() => {
    const map = new Map<string, AccountLookupEntry>();
    for (const entry of snapshot.accountLookups || []) {
      const k = normalizeAccountKey(entry.accountNo);
      if (k) map.set(k, entry);
      if (entry.accountNoAlt) {
        const kAlt = normalizeAccountKey(entry.accountNoAlt);
        if (kAlt && !map.has(kAlt)) map.set(kAlt, entry);
      }
    }
    return map;
  }, [snapshot.accountLookups]);

  // Special Rules resolver (e.g. Bocaue Water District -> use LUT_Accnts.AccountNoAlt on all RFP print files)
  const resolvePrintAccount = useCallback(
    (accountNo: string, biller?: string) => {
      const lookup = accountLookupByNorm.get(normalizeAccountKey(accountNo));
      return resolveRfpPrintAccountDisplay({
        accountNo,
        biller: biller || group.billerSummary,
        lookup,
        masterAccounts: snapshot.masterAccounts,
        specialRules: snapshot.specialRules,
        billers: snapshot.billers,
      });
    },
    [
      accountLookupByNorm,
      group.billerSummary,
      snapshot.masterAccounts,
      snapshot.specialRules,
      snapshot.billers,
    ]
  );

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
      printAccountNo: string;
      usedAltAccount: boolean;
      missingAltWarning: boolean;
      matchedRuleName: string;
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
      const resolvedPrint = resolvePrintAccount(r.accountNo, biller);
      list.push({
        accountKey: key,
        accountNo: r.accountNo,
        printAccountNo: resolvedPrint.displayAccountNo || r.accountNo,
        usedAltAccount: resolvedPrint.usedAltAccount,
        missingAltWarning: resolvedPrint.missingAltWarning,
        matchedRuleName: resolvedPrint.matchedRule?.ruleName || '',
        biller,
        site: r.site || lookup?.site || '',
        developer: r.developer || group.developer || lookup?.developer || '',
        year: r.year || String(new Date().getFullYear()),
        lookup,
        categoryInfo: inferAccountCategoryInfo(biller, lookup, r.rfpCategory),
      });
    }
    return list;
  }, [group, accountLookupByNorm, resolvePrintAccount]);

  const specialRulePrintSummary = useMemo(() => {
    const matched = uniqueAccounts.filter((a) => Boolean(a.matchedRuleName));
    if (matched.length === 0) return null;
    const substitutedCount = matched.filter((a) => a.usedAltAccount).length;
    const missingAltAccounts = matched.filter((a) => a.missingAltWarning).map((a) => a.accountNo);
    const ruleNames = Array.from(new Set(matched.map((a) => a.matchedRuleName).filter(Boolean)));
    return {
      ruleNames,
      matchedCount: matched.length,
      substitutedCount,
      missingAltAccounts,
    };
  }, [uniqueAccounts]);

  // Consolidate primary bill + connected non-bill fee rows sharing the same (Account No + Year + Month)
  // so RFP Cover Slip Particulars and Multi-Account Summary display ONE combined total per bill while
  // feeding exact Billed Amount + Fee Breakdown into the RFP Format template.
  const consolidatedBillGroups = useMemo(() => {
    interface ConsolidatedEntry {
      key: string;
      primaryRow: (typeof group.rows)[number];
      allRows: Array<(typeof group.rows)[number]>;
      feeRows: Array<(typeof group.rows)[number]>;
      billedAmount: number;
      feeAmount: number;
      totalAmount: number;
      feeBreakdown: Array<{ type: string; amount: number }>;
    }

    const byAcctPeriod = new Map<string, Array<(typeof group.rows)[number]>>();
    const order: string[] = [];

    for (const r of group.rows) {
      const acctNorm = normalizeAccountKey(r.accountNo);
      const yr = (r.year || '').trim();
      const mo = (r.month || '').trim().toLowerCase();
      const groupKey = acctNorm ? `${acctNorm}|${yr}|${mo}` : `row-${r.rowIndex}`;
      if (!byAcctPeriod.has(groupKey)) {
        byAcctPeriod.set(groupKey, []);
        order.push(groupKey);
      }
      byAcctPeriod.get(groupKey)!.push(r);
    }

    const entries: ConsolidatedEntry[] = [];
    for (const key of order) {
      const rowsInBucket = byAcctPeriod.get(key) || [];
      const billRows = rowsInBucket.filter((r) => !isNonBillConnectedSoaType(r.transactionType));
      const feeRows = rowsInBucket.filter((r) => isNonBillConnectedSoaType(r.transactionType));

      if (billRows.length === 1 && feeRows.length >= 0) {
        const primaryRow = billRows[0];
        const billedAmount = Number((parseMoneyNumber(primaryRow.rfpAmount) ?? 0).toFixed(2));
        const feeBreakdown = feeRows
          .map((fr) => ({
            type: (fr.transactionType || 'Fee').trim(),
            amount: Number((parseMoneyNumber(fr.rfpAmount) ?? 0).toFixed(2)),
          }))
          .filter((f) => f.amount > 0);
        const feeAmount = Number(
          feeBreakdown.reduce((sum, f) => sum + f.amount, 0).toFixed(2)
        );
        entries.push({
          key,
          primaryRow,
          allRows: rowsInBucket,
          feeRows,
          billedAmount,
          feeAmount,
          totalAmount: Number((billedAmount + feeAmount).toFixed(2)),
          feeBreakdown,
        });
      } else if (billRows.length > 1) {
        // Multiple distinct non-fee rows for the same account+period (e.g., Bills + Advance Payment):
        // attach fees to the first Bills row and keep other non-fee rows separate.
        const primaryIdx = Math.max(
          0,
          billRows.findIndex((r) => (r.transactionType || '').trim().toLowerCase() === 'bills')
        );
        billRows.forEach((br, idx) => {
          const attachedFees = idx === primaryIdx ? feeRows : [];
          const billedAmount = Number((parseMoneyNumber(br.rfpAmount) ?? 0).toFixed(2));
          const feeBreakdown = attachedFees
            .map((fr) => ({
              type: (fr.transactionType || 'Fee').trim(),
              amount: Number((parseMoneyNumber(fr.rfpAmount) ?? 0).toFixed(2)),
            }))
            .filter((f) => f.amount > 0);
          const feeAmount = Number(
            feeBreakdown.reduce((sum, f) => sum + f.amount, 0).toFixed(2)
          );
          entries.push({
            key: `${key}#${idx}`,
            primaryRow: br,
            allRows: [br, ...attachedFees],
            feeRows: attachedFees,
            billedAmount,
            feeAmount,
            totalAmount: Number((billedAmount + feeAmount).toFixed(2)),
            feeBreakdown,
          });
        });
      } else {
        // Fee-only RFP entry (no parent bill row in this RFP)
        const primaryRow = feeRows[0] || rowsInBucket[0];
        const feeBreakdown = feeRows
          .map((fr) => ({
            type: (fr.transactionType || 'Fee').trim(),
            amount: Number((parseMoneyNumber(fr.rfpAmount) ?? 0).toFixed(2)),
          }))
          .filter((f) => f.amount > 0);
        const feeAmount = Number(
          feeBreakdown.reduce((sum, f) => sum + f.amount, 0).toFixed(2)
        );
        entries.push({
          key,
          primaryRow,
          allRows: rowsInBucket,
          feeRows,
          billedAmount: 0,
          feeAmount,
          totalAmount: feeAmount,
          feeBreakdown,
        });
      }
    }
    return entries;
  }, [group.rows]);

  const isEffectiveMultiEntry = consolidatedBillGroups.length > 1;

  // Attached SOA Bills (deduplicated when a connected fee SOA shares the exact same Drive link as its parent bill)
  const attachedSoaBills = useMemo(() => {
    const list: Array<{
      billId: string;
      soaId: string;
      accountNo: string;
      biller: string;
      site: string;
      month: string;
      year: string;
      amount: string;
      rawLink: string;
      preview: ReturnType<typeof resolveDocumentPreviewUrl>;
      driveFileId: string | null;
      printableImageUrl: string;
      hasLink: boolean;
    }> = [];

    consolidatedBillGroups.forEach((cg, cgIdx) => {
      const seenLinks = new Set<string>();
      cg.allRows.forEach((r, rowSubIdx) => {
        const matchedSoa = r.requestId
          ? soaByIdMap.get(r.requestId.trim().toLowerCase())
          : undefined;
        const rawLink = (r.link || matchedSoa?.link || '').trim();
        const normLink = rawLink.toLowerCase();
        // Skip duplicate attachment if a connected fee row points to the exact same link (or has no link while primary bill already exists)
        if (rowSubIdx > 0 && (!normLink || seenLinks.has(normLink))) {
          return;
        }
        if (normLink) seenLinks.add(normLink);
        const preview = resolveDocumentPreviewUrl(rawLink);
        const driveFileId = extractDriveFileId(rawLink);
        const printableImageUrl =
          preview.kind === 'direct_image'
            ? preview.embedUrl
            : driveFileId
            ? `https://drive.google.com/thumbnail?id=${driveFileId}&sz=w2000`
            : '';
        const isPrimary = rowSubIdx === 0;
        const resolvedPrint = resolvePrintAccount(
          r.accountNo || '',
          r.biller || matchedSoa?.payee || group.billerSummary
        );
        list.push({
          billId: `bill-${r.rowIndex}-${cgIdx}-${rowSubIdx}`,
          soaId: r.requestId || matchedSoa?.soaId || `Line #${cgIdx + 1}`,
          accountNo: resolvedPrint.displayAccountNo || r.accountNo || '—',
          biller: r.biller || matchedSoa?.payee || group.billerSummary,
          site: r.site || matchedSoa?.site || '—',
          month: r.month || matchedSoa?.month || '',
          year: r.year || matchedSoa?.year || '',
          amount: isPrimary ? String(cg.totalAmount) : r.rfpAmount || matchedSoa?.totalDue || '',
          rawLink,
          preview,
          driveFileId,
          printableImageUrl,
          hasLink: preview.kind !== 'none',
        });
      });
    });
    return list;
  }, [consolidatedBillGroups, group.billerSummary, soaByIdMap, resolvePrintAccount]);

  // Attachment selection checkboxes
  const [includeSummary, setIncludeSummary] = useState(isEffectiveMultiEntry);
  const [includeNonBillLedger, setIncludeNonBillLedger] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('ubpp_print_include_non_bill_ledger_v1') === 'true';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'ubpp_print_include_non_bill_ledger_v1',
        includeNonBillLedger ? 'true' : 'false'
      );
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }, [includeNonBillLedger]);
  const [includeAttachmentQr, setIncludeAttachmentQr] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('ubpp_print_include_attachment_qr_v1');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'ubpp_print_include_attachment_qr_v1',
        includeAttachmentQr ? 'true' : 'false'
      );
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }, [includeAttachmentQr]);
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
    for (const cg of consolidatedBillGroups) {
      const fKey = buildRfpEntryFormatKey(cg.primaryRow);
      init[fKey] = resolveDefaultFormatIdForRow(cg.primaryRow);
    }
    return init;
  });

  // Consolidated Particulars entry per bill (+ connected fees) using THAT entry's own chosen RFP Format
  const generatedEntries = useMemo(
    () =>
      consolidatedBillGroups.map((cg, idx) => {
        const r = cg.primaryRow;
        const formatKey = buildRfpEntryFormatKey(r);
        const chosenId = entryFormatIds[formatKey] || availableTemplates[0]?.id || 'default';
        const tpl =
          availableTemplates.find((t) => t.id === chosenId) || availableTemplates[0];
        const printRows = cg.allRows.map((row) => ({
          ...row,
          accountNo:
            resolvePrintAccount(row.accountNo, row.biller || group.billerSummary)
              .displayAccountNo || row.accountNo,
        }));
        const primaryPrintAccountNo =
          resolvePrintAccount(r.accountNo, r.biller || group.billerSummary).displayAccountNo ||
          r.accountNo;
        return {
          entryKey: `entry-${r.rowIndex}-${idx}`,
          formatKey,
          templateId: tpl.id,
          templateLabel: tpl.label,
          row: r,
          printAccountNo: primaryPrintAccountNo,
          billedAmount: cg.billedAmount,
          feeAmount: cg.feeAmount,
          feeBreakdown: cg.feeBreakdown,
          text: renderRfpParticularsFromTemplate(
            tpl.template,
            printRows,
            group.developer,
            {
              billedAmount: cg.billedAmount,
              feeAmount: cg.feeAmount,
              totalAmount: cg.totalAmount,
              feeBreakdown: cg.feeBreakdown,
            }
          ),
          amount: cg.totalAmount,
        };
      }),
    [availableTemplates, entryFormatIds, consolidatedBillGroups, group.developer, group.billerSummary, resolvePrintAccount]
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
  // Persistent Checked By remembered in localStorage across Ledgers, Summary & RFP Cover Slip
  const [checkedBy, setCheckedBy] = useState(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem('ubpp_print_checked_by_v1') || '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem('ubpp_print_checked_by_v1', checkedBy);
    } catch {
      // ignore storage write failures
    }
  }, [checkedBy]);
  const [approvedBy, setApprovedBy] = useState('');

  // Multi-page PDF rendering state for Google Drive attachments (via Code.gs v2.12.0 + pdfjs-dist)
  const [multiPageImagesByBillId, setMultiPageImagesByBillId] = useState<
    Record<string, string[]>
  >({});
  const [loadingPdfBillIds, setLoadingPdfBillIds] = useState<Record<string, boolean>>({});
  const [pdfNoticeByBillId, setPdfNoticeByBillId] = useState<Record<string, string>>({});
  const attemptedPdfBillIdsRef = useRef<Set<string>>(new Set());

  const hasPendingPrintPdfLoads = useMemo(() => {
    if (!printJob) return false;
    const includesBills =
      printJob.kind === 'all' ||
      printJob.kind === 'all_attachments' ||
      printJob.kind === 'soa_bills' ||
      printJob.kind === 'single_bill';
    if (!includesBills) return false;
    return attachedSoaBills.some((b) => {
      if (!b.driveFileId) return false;
      const targetMatch =
        printJob.kind === 'single_bill'
          ? printJob.billId === b.billId
          : printJob.kind === 'all_attachments'
          ? true
          : Boolean(selectedBillIds[b.billId]);
      if (!targetMatch) return false;
      if (loadingPdfBillIds[b.billId]) return true;
      if (
        dbConfig?.mode === 'apps_script' &&
        dbConfig?.appsScriptUrl &&
        !multiPageImagesByBillId[b.billId] &&
        !pdfNoticeByBillId[b.billId] &&
        !attemptedPdfBillIdsRef.current.has(b.billId)
      ) {
        return true;
      }
      return false;
    });
  }, [
    printJob,
    attachedSoaBills,
    selectedBillIds,
    loadingPdfBillIds,
    multiPageImagesByBillId,
    pdfNoticeByBillId,
    dbConfig,
  ]);

  useEffect(() => {
    if (!dbConfig || dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) return;
    let cancelled = false;
    const driveBills = attachedSoaBills.filter((b) => {
      if (!b.driveFileId) return false;
      const neededForJob =
        printJob?.kind === 'all_attachments' ||
        (printJob?.kind === 'single_bill' && printJob.billId === b.billId);
      if (!selectedBillIds[b.billId] && !neededForJob) return false;
      if (multiPageImagesByBillId[b.billId]?.length) return false;
      if (attemptedPdfBillIdsRef.current.has(b.billId)) return false;
      return true;
    });
    if (driveBills.length === 0) return;

    const loadAllPages = async () => {
      for (const bill of driveBills) {
        if (cancelled || !bill.driveFileId) break;
        const cached = getCachedRenderedPdfPages(bill.driveFileId);
        if (cached && cached.length > 0) {
          attemptedPdfBillIdsRef.current.add(bill.billId);
          setMultiPageImagesByBillId((prev) =>
            prev[bill.billId] ? prev : { ...prev, [bill.billId]: cached }
          );
          continue;
        }
        setLoadingPdfBillIds((prev) => ({ ...prev, [bill.billId]: true }));
        try {
          const payload = await fetchDriveFileBase64(dbConfig, bill.driveFileId);
          if (cancelled) break;
          const mime = String(payload?.mimeType || '').toLowerCase();
          const b64 = String(payload?.base64 || '');
          const isPdf = mime.includes('pdf') || b64.startsWith('JVBERi');
          if (isPdf && b64) {
            const pages = await renderBase64PdfToPageImages(bill.driveFileId, b64);
            if (!cancelled && pages.length > 0) {
              attemptedPdfBillIdsRef.current.add(bill.billId);
              setMultiPageImagesByBillId((prev) => ({ ...prev, [bill.billId]: pages }));
              setPdfNoticeByBillId((prev) => {
                const next = { ...prev };
                delete next[bill.billId];
                return next;
              });
            }
          } else if (mime.startsWith('image/') && b64) {
            const dataUrl = `data:${mime};base64,${b64}`;
            if (!cancelled) {
              attemptedPdfBillIdsRef.current.add(bill.billId);
              setMultiPageImagesByBillId((prev) => ({ ...prev, [bill.billId]: [dataUrl] }));
            }
          } else if (!cancelled) {
            attemptedPdfBillIdsRef.current.add(bill.billId);
          }
        } catch (err) {
          console.warn('[RFP Print] Multi-page PDF load failed for', bill.driveFileId, err);
          if (!cancelled) {
            attemptedPdfBillIdsRef.current.add(bill.billId);
            const msg = err instanceof Error ? err.message : '';
            const shortReason = msg ? msg.slice(0, 80) : '';
            setPdfNoticeByBillId((prev) => ({
              ...prev,
              [bill.billId]: msg.includes('Unsupported action')
                ? 'Page 1 preview (deploy Code.gs v2.12.0+ to load all PDF pages)'
                : shortReason
                ? `Page 1 preview (${shortReason})`
                : 'Showing Page 1 preview',
            }));
          }
        } finally {
          if (!cancelled) {
            setLoadingPdfBillIds((prev) => ({ ...prev, [bill.billId]: false }));
          }
        }
      }
    };

    void loadAllPages();
    return () => {
      cancelled = true;
    };
  }, [dbConfig, attachedSoaBills, selectedBillIds, printJob, multiPageImagesByBillId]);

  // Trigger window.print() cleanly once printJob state AND any needed multi-page PDFs have rendered into the DOM
  useEffect(() => {
    if (!printJob || hasPendingPrintPdfLoads) return;
    let cleaned = false;
    let fallbackTimer = 0;
    const reset = () => {
      if (cleaned) return;
      cleaned = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      setPrintJob(null);
    };
    window.addEventListener('afterprint', reset);
    const mediaQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    const onMediaChange = (e: MediaQueryListEvent) => {
      if (!e.matches) reset();
    };
    mediaQuery?.addEventListener?.('change', onMediaChange);

    let raf1 = 0;
    let raf2 = 0;
    const timer = window.setTimeout(() => {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          window.print();
          // Only trigger fallback reset if the browser is no longer in print mode (protects non-blocking print previews)
          fallbackTimer = window.setTimeout(() => {
            if (!mediaQuery?.matches) {
              reset();
            }
          }, 1200);
        });
      });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      window.removeEventListener('afterprint', reset);
      mediaQuery?.removeEventListener?.('change', onMediaChange);
    };
  }, [printJob, hasPendingPrintPdfLoads]);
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

  // Pre-index CV_OR once across all accounts in this RFP by (Developer + RFP No) for O(1) ledger lookup
  const cvOrByRfpMap = useMemo(() => {
    const map = new Map<string, CvOrRecord[]>();
    for (const rec of snapshot.cvOrAll || []) {
      if (!rec.rfpNo) continue;
      const k = buildRfpCompositeKey(rec.developer, rec.rfpNo);
      const list = map.get(k) || [];
      list.push(rec);
      map.set(k, list);
    }
    return map;
  }, [snapshot.cvOrAll]);

  // Build 12-month Jan-Dec ledger sheets for each account in the RFP (preserving same-month advance deposits and separating Non-Bill SOAs)
  const accountLedgers = useMemo(
    () =>
      uniqueAccounts.map((acct) => {
        const allHistory = buildAccountHistoricalLedger(
          acct.accountNo,
          liveSnapshot,
          group.rfpNo,
          cvOrByRfpMap
        );
        const targetYear = acct.year || String(new Date().getFullYear());

        const byMonthList = new Map<string, Array<(typeof allHistory)[number]>>();
        const nonBillEntries: Array<(typeof allHistory)[number]> = [];

        for (const row of allHistory) {
          if (row.year && row.year !== targetYear) continue;

          // Keep Non-Bill SOA entries (Transfer Fee, Transaction Fee, Recon Fee, Membership Fee, Surcharge, Penalties, etc.) in their own dedicated section
          if (isNonBillConnectedSoaType(row.transactionType)) {
            nonBillEntries.push(row);
            continue;
          }

          const mKey = (row.month || '').trim().toLowerCase();
          if (!mKey) continue;
          const existing = byMonthList.get(mKey) || [];
          // Keep advance deposits alongside regular bills in the same month; deduplicate duplicate regular entries preferring current target / RFP_Request
          if (row.billingTreatment === 'advance_deposit') {
            existing.push(row);
          } else {
            const nonAdvIdx = existing.findIndex((r) => r.billingTreatment !== 'advance_deposit');
            if (nonAdvIdx === -1) {
              existing.push(row);
            } else if (
              row.isCurrentTarget ||
              (row.source === 'RFP_Request' && !existing[nonAdvIdx].isCurrentTarget)
            ) {
              existing[nonAdvIdx] = row;
            }
          }
          byMonthList.set(mKey, existing);
        }

        const twelveMonths: Array<{
          rowKey: string;
          monthName: string;
          year: string;
          entry: (typeof allHistory)[number] | null;
        }> = [];

        for (const monthName of SOA_MONTH_OPTIONS) {
          const matches = byMonthList.get(monthName.toLowerCase()) || [];
          if (matches.length === 0) {
            twelveMonths.push({
              rowKey: `${targetYear}-${monthName}-empty`,
              monthName,
              year: targetYear,
              entry: null,
            });
          } else {
            matches.forEach((entry, idx) => {
              twelveMonths.push({
                rowKey: `${targetYear}-${monthName}-${entry.id}-${idx}`,
                monthName,
                year: targetYear,
                entry,
              });
            });
          }
        }

        const subDates = [
          ...twelveMonths.map((m) => m.entry?.siteSubDate || ''),
          ...nonBillEntries.map((n) => n.siteSubDate || ''),
        ]
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
          .sort();
        const lastSubmission = subDates.length > 0 ? subDates[subDates.length - 1] : '';

        let totalBillRequested = 0;
        let totalBillPaid = 0;
        let totalBillAmount = 0;
        let totalNonBillRequested = 0;
        let totalNonBillPaid = 0;
        let totalNonBillAmount = 0;

        for (const m of twelveMonths) {
          if (!m.entry || m.entry.isCancelled) continue;
          const amt = parseMoneyNumber(m.entry.amount) ?? 0;
          totalBillAmount += amt;
          const stLow = (m.entry.status || '').toLowerCase();
          if (m.entry.isCurrentTarget) {
            totalBillRequested += amt;
          } else if (stLow.includes('paid') || Boolean(m.entry.paymentDate)) {
            totalBillPaid += amt;
          }
        }

        for (const nb of nonBillEntries) {
          if (nb.isCancelled) continue;
          const amt = parseMoneyNumber(nb.amount) ?? 0;
          totalNonBillAmount += amt;
          const stLow = (nb.status || '').toLowerCase();
          if (nb.isCurrentTarget) {
            totalNonBillRequested += amt;
          } else if (stLow.includes('paid') || Boolean(nb.paymentDate)) {
            totalNonBillPaid += amt;
          }
        }

        const totalRequested = totalBillRequested + totalNonBillRequested;
        const totalPaid = totalBillPaid + totalNonBillPaid;
        const totalCombinedAmount = totalBillAmount + totalNonBillAmount;

        return {
          ...acct,
          targetYear,
          lastSubmission,
          twelveMonths,
          nonBillEntries,
          totalBillRequested,
          totalBillPaid,
          totalRequested,
          totalPaid,
          totalBillAmount,
          totalNonBillAmount,
          totalCombinedAmount,
        };
      }),
    [uniqueAccounts, liveSnapshot, group.rfpNo, cvOrByRfpMap]
  );

  const totalNonBillEntryCount = useMemo(
    () => accountLedgers.reduce((sum, a) => sum + a.nonBillEntries.length, 0),
    [accountLedgers]
  );

  const totalSummaryConsumption = useMemo(
    () => group.rows.reduce((sum, r) => sum + parseNumericConsumption(r.consumption), 0),
    [group.rows]
  );

  const selectedLedgerCount = accountLedgers.filter((a) => selectedLedgerKeys[a.accountKey]).length;
  const selectedBillCount = attachedSoaBills.filter((b) => selectedBillIds[b.billId]).length;
  const totalLinkableBillCount = attachedSoaBills.filter((b) => b.hasLink).length;
  const summaryLedgerCount =
    (isEffectiveMultiEntry && includeSummary ? 1 : 0) + selectedLedgerCount;
  const selectedAttachmentsTotal = summaryLedgerCount + selectedBillCount;

  // Dynamic occupied-height measurement (px) for RFP, Multi-Account Summary, and each Account Ledger
  const [rfpOccupiedPx, setRfpOccupiedPx] = useState<number>(
    () =>
      estimateRfpOccupiedPx(effectiveEntries) +
      (!group.isCancelled && cancelledRfpTopText.trim() ? 22 : 0)
  );
  const [summaryOccupiedPx, setSummaryOccupiedPx] = useState<number>(() =>
    estimateSummaryOccupiedPx(consolidatedBillGroups.length)
  );
  const [ledgerHeightsPx, setLedgerHeightsPx] = useState<Record<string, number>>({});

  useLayoutEffect(() => {
    const topEl = rfpTopRef.current;
    const sigEl = rfpSigRef.current;
    if (topEl && sigEl) {
      const measured = Math.min(
        LETTER_USABLE_HEIGHT_PX,
        Math.ceil(topEl.scrollHeight + sigEl.offsetHeight + 24)
      );
      setRfpOccupiedPx((prev) => (Math.abs(prev - measured) > 6 ? measured : prev));
    }
    const sumEl = summarySlotRef.current;
    if (sumEl) {
      const measuredSum = Math.min(LETTER_USABLE_HEIGHT_PX, Math.ceil(sumEl.scrollHeight + 8));
      setSummaryOccupiedPx((prev) => (Math.abs(prev - measuredSum) > 6 ? measuredSum : prev));
    }
    const nextLedgerHeights: Record<string, number> = {};
    let ledgerChanged = false;
    for (const acct of accountLedgers) {
      const el = ledgerSlotRefs.current[acct.accountKey];
      if (!el) continue;
      const measuredLed = Math.min(LETTER_USABLE_HEIGHT_PX, Math.ceil(el.scrollHeight + 8));
      nextLedgerHeights[acct.accountKey] = measuredLed;
      if (Math.abs((ledgerHeightsPx[acct.accountKey] || 455) - measuredLed) > 6) {
        ledgerChanged = true;
      }
    }
    if (ledgerChanged) {
      setLedgerHeightsPx((prev) => ({ ...prev, ...nextLedgerHeights }));
    }
  }, [
    effectiveEntries,
    rfpPrintType,
    selectedEbankingAccountName,
    group.cvNumber,
    group.rows.length,
    dateNeeded,
    accountLedgers,
    includeSummary,
    includeNonBillLedger,
    includeAttachmentQr,
    selectedLedgerKeys,
  ]);

  const rfpFitsHalf = rfpOccupiedPx <= Math.floor((LETTER_USABLE_HEIGHT_PX - SMART_PACK_GAP_PX) / 2);

  // Print inclusion helpers (for selective & batch window.print() jobs)
  const shouldPrintCover =
    printJob === null || printJob.kind === 'all' || printJob.kind === 'rfp';
  const shouldPrintSummary =
    isEffectiveMultiEntry &&
    (printJob === null
      ? includeSummary
      : printJob.kind === 'single_summary' ||
        ((printJob.kind === 'all' ||
          printJob.kind === 'summary_ledger' ||
          printJob.kind === 'except_rfp' ||
          printJob.kind === 'attachments') &&
          includeSummary));

  const shouldPrintLedger = (accountKey: string): boolean => {
    const checked = Boolean(selectedLedgerKeys[accountKey]);
    if (printJob === null) return checked;
    if (printJob.kind === 'single_ledger') return printJob.accountKey === accountKey;
    if (
      printJob.kind === 'all' ||
      printJob.kind === 'summary_ledger' ||
      printJob.kind === 'except_rfp' ||
      printJob.kind === 'attachments'
    ) {
      return checked;
    }
    return false;
  };

  const shouldPrintBill = (billId: string): boolean => {
    const checked = Boolean(selectedBillIds[billId]);
    if (printJob === null) return checked;
    if (printJob.kind === 'single_bill') return printJob.billId === billId;
    if (printJob.kind === 'all_attachments') return true;
    if (
      printJob.kind === 'all' ||
      printJob.kind === 'except_rfp' ||
      printJob.kind === 'attachments' ||
      printJob.kind === 'soa_bills'
    ) {
      return checked;
    }
    return false;
  };

  // Build ordered active items for current preview OR active printJob and pack onto Letter Portrait pages
  const activePrintItems = useMemo<SmartPrintItem[]>(() => {
    const list: SmartPrintItem[] = [];
    if (shouldPrintCover) {
      const pct = Math.min(100, Math.round((rfpOccupiedPx / LETTER_USABLE_HEIGHT_PX) * 100));
      list.push({
        id: 'rfp',
        kind: 'rfp',
        label: `RFP Cover Slip (${pct}%)`,
        occupiedPx: rfpOccupiedPx,
      });
    }
    if (shouldPrintSummary) {
      const pct = Math.min(100, Math.round((summaryOccupiedPx / LETTER_USABLE_HEIGHT_PX) * 100));
      list.push({
        id: 'summary',
        kind: 'summary',
        label: `Multi-Account Summary (${pct}%)`,
        occupiedPx: summaryOccupiedPx,
      });
    }
    for (const acct of accountLedgers) {
      if (shouldPrintLedger(acct.accountKey)) {
        const h = ledgerHeightsPx[acct.accountKey] || 455;
        list.push({
          id: `ledger-${acct.accountKey}`,
          kind: 'ledger',
          label: `12-Month Ledger (${acct.printAccountNo})`,
          accountKey: acct.accountKey,
          occupiedPx: h,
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
          occupiedPx: LETTER_USABLE_HEIGHT_PX,
        });
      }
    }
    return list;
  }, [
    shouldPrintCover,
    shouldPrintSummary,
    rfpOccupiedPx,
    summaryOccupiedPx,
    ledgerHeightsPx,
    accountLedgers,
    attachedSoaBills,
    printJob,
    selectedLedgerKeys,
    selectedBillIds,
  ]);

  const packedPages = useMemo(
    () => packItemsIntoLetterPages(activePrintItems, smartPrintEnabled, isEffectiveMultiEntry),
    [activePrintItems, smartPrintEnabled, isEffectiveMultiEntry]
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
    if (isEffectiveMultiEntry) setIncludeSummary(checked);
    const nextLedgers: Record<string, boolean> = {};
    for (const a of uniqueAccounts) nextLedgers[a.accountKey] = checked;
    setSelectedLedgerKeys(nextLedgers);
    const nextBills: Record<string, boolean> = {};
    for (const b of attachedSoaBills) nextBills[b.billId] = checked && b.hasLink;
    setSelectedBillIds(nextBills);
  };

  const modalNode = (
    <div className="rfp-print-modal-shell fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-[1px] flex flex-col overflow-hidden p-3 sm:p-4">
      <div className="rfp-print-modal-card w-full max-w-[1440px] mx-auto flex flex-col h-full bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden">
        {/* ==================== TOP PRINT WINDOW BAR (SCREEN ONLY) ==================== */}
        <div className="rfp-print-hide px-4 py-3 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                Print Window — {group.rfpNo || 'Pending RFP Number'}
              </h2>
              {isDraftPreview ? (
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase inline-flex items-center gap-1 ${
                    isPrintedPendingSave
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {isPrintedPendingSave && <Lock className="w-3 h-3" />}
                  {isPrintedPendingSave
                    ? 'RFP # Required (Printed)'
                    : hasValidDraftRfpNo
                      ? 'Unsaved Draft'
                      : 'Pre-RFP Draft'}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold uppercase">
                  Saved RFP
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
              title="Automatically packs forms (RFP, Summary, Ledgers) onto Letter Portrait pages based on actual paper height occupied while keeping attached SOA bills clean full-page"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-semibold whitespace-nowrap transition-colors ${
                smartPrintEnabled
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Smart Print: {smartPrintEnabled ? 'ON' : 'OFF'}
            </button>

            {/* Batch 1: Print All */}
            <button
              type="button"
              onClick={() => triggerPrintJob({ kind: 'all' })}
              title={
                isRfpNumberMissingInDraft
                  ? 'Enter the actual RFP Number below before saving and printing the full packet'
                  : isDraftPreview
                    ? 'Saves this RFP to RFP_Request first, then prints the full packet'
                    : 'Print full packet including RFP Slip and selected attachments'
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                isRfpNumberMissingInDraft
                  ? 'bg-blue-700/60 text-white hover:bg-blue-700/80'
                  : 'bg-blue-700 text-white hover:bg-blue-800'
              }`}
            >
              {isRfpNumberMissingInDraft ? (
                <Lock className="w-3.5 h-3.5" />
              ) : (
                <Printer className="w-3.5 h-3.5" />
              )}
              {isDraftPreview && hasValidDraftRfpNo
                ? `Save & Print Everything (${packedPages.length}p)`
                : `Print Everything (${packedPages.length}p)`}
            </button>

            {/* Batch 2: Print Summary + Ledger */}
            <button
              type="button"
              disabled={summaryLedgerCount === 0}
              onClick={() => triggerPrintJob({ kind: 'summary_ledger' })}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              Print Summary &amp; Ledgers ({summaryLedgerCount})
            </button>

            {/* Batch 3: Print All Attachments (All SOA Bills) */}
            <button
              type="button"
              disabled={totalLinkableBillCount === 0}
              onClick={() => triggerPrintJob({ kind: 'all_attachments' })}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <Paperclip className="w-3.5 h-3.5" />
              Print Bill Scans Only ({totalLinkableBillCount})
            </button>

            {/* Batch 4: Print All Except RFP */}
            <button
              type="button"
              disabled={selectedAttachmentsTotal === 0}
              onClick={() => triggerPrintJob({ kind: 'except_rfp' })}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Without RFP Slip ({selectedAttachmentsTotal})
            </button>

            {/* Single: Print RFP Only */}
            <button
              type="button"
              onClick={() => triggerPrintJob({ kind: 'rfp' })}
              title={
                isRfpNumberMissingInDraft
                  ? 'Enter the actual RFP Number below before saving and printing the RFP Slip'
                  : isDraftPreview
                    ? 'Saves this RFP to RFP_Request first, then prints the RFP Cover Slip'
                    : 'Print RFP Cover Slip only'
              }
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs font-semibold whitespace-nowrap transition-colors ${
                isRfpNumberMissingInDraft
                  ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                  : 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100'
              }`}
            >
              {isRfpNumberMissingInDraft && <Lock className="w-3 h-3" />}
              {isDraftPreview && hasValidDraftRfpNo
                ? 'Save & Print RFP Slip'
                : 'Print RFP Slip Only'}
            </button>

            <button
              type="button"
              onClick={() => setShowPrintOptions((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showPrintOptions ? 'Hide Fields' : 'Customize Fields'}
            </button>

            <button
              type="button"
              onClick={handleRequestClose}
              title={
                isDraftCloseLocked
                  ? 'Locked — enter and save the official RFP Number (or confirm no RFP was created) before closing'
                  : 'Close print window'
              }
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-md border text-xs font-semibold transition-colors ${
                isDraftCloseLocked
                  ? 'border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
              aria-label={isDraftCloseLocked ? 'Print window locked until RFP Number is saved' : 'Close print window'}
            >
              {isDraftCloseLocked ? (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Save RFP # First</span>
                </>
              ) : (
                <X className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        {/* ==================== LIVE OFFICIAL RFP NUMBER & SAVE BAR (DRAFT MODE, SCREEN ONLY) ==================== */}
        {isDraftPreview && draftRfpControl && (
          <div
            className={`rfp-print-hide px-4 py-2.5 border-b shrink-0 space-y-2 ${
              isPrintedPendingSave && !hasValidDraftRfpNo
                ? 'border-rose-300 bg-rose-50/90'
                : rfpRequiredPrompt || draftRfpControl.isDuplicateRfpNo
                  ? 'border-amber-300 bg-amber-50'
                  : hasValidDraftRfpNo
                    ? 'border-emerald-200 bg-emerald-50/70'
                    : 'border-slate-200 bg-slate-50'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={`inline-flex items-center gap-1 text-xs font-bold whitespace-nowrap ${
                    isPrintedPendingSave && !hasValidDraftRfpNo
                      ? 'text-rose-900'
                      : 'text-slate-800'
                  }`}
                >
                  {isPrintedPendingSave && !hasValidDraftRfpNo && (
                    <Lock className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                  )}
                  Actual RFP No. *
                </span>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={draftRfpControl.rfpYear}
                    onChange={(e) =>
                      draftRfpControl.onChangeYear(e.target.value.replace(/\D/g, '').slice(0, 4))
                    }
                    aria-label="Draft Print RFP Year"
                    placeholder="YYYY"
                    className="w-[64px] px-2 py-1 rounded border border-slate-300 bg-white font-mono text-xs text-center tabular-nums focus:outline-none focus:border-blue-600"
                  />
                  <span className="font-mono font-bold text-slate-400">-</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={2}
                    value={draftRfpControl.rfpMonth}
                    onChange={(e) =>
                      draftRfpControl.onChangeMonth(e.target.value.replace(/\D/g, '').slice(0, 2))
                    }
                    onBlur={draftRfpControl.onBlurMonth}
                    aria-label="Draft Print RFP Month"
                    placeholder="MM"
                    className="w-[46px] px-2 py-1 rounded border border-slate-300 bg-white font-mono text-xs text-center tabular-nums focus:outline-none focus:border-blue-600"
                  />
                  <span className="font-mono font-bold text-slate-400">-</span>
                  <input
                    ref={draftRfpSeqInputRef}
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    value={draftRfpControl.rfpSeq}
                    onChange={(e) =>
                      draftRfpControl.onChangeSeq(e.target.value.replace(/\D/g, '').slice(0, 7))
                    }
                    onBlur={draftRfpControl.onBlurSeq}
                    aria-label="Draft Print RFP 7-digit number"
                    placeholder="0000123"
                    className={`w-[118px] px-2.5 py-1 rounded border bg-white font-mono text-xs tabular-nums focus:outline-none focus:ring-2 ${
                      isPrintedPendingSave && !hasValidDraftRfpNo
                        ? 'border-rose-500 ring-rose-200 focus:border-rose-600'
                        : rfpRequiredPrompt || draftRfpControl.isDuplicateRfpNo
                          ? 'border-amber-500 ring-amber-200 focus:border-amber-600'
                          : hasValidDraftRfpNo
                            ? 'border-emerald-500 ring-emerald-100 focus:border-emerald-600'
                            : 'border-slate-300 focus:border-blue-600 focus:ring-blue-100'
                    }`}
                  />
                </div>

                {draftRfpControl.isDuplicateRfpNo ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    {draftRfpControl.rfpNo} already exists for {group.developer || 'this developer'}
                  </span>
                ) : hasValidDraftRfpNo ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    Ready ({draftRfpControl.rfpNo}) — save now to lock in RFP_Request &amp; print the RFP Slip
                  </span>
                ) : isPrintedPendingSave ? (
                  <span className="text-[11px] font-semibold text-rose-900">
                    REQUIRED: Printed{' '}
                    {draftRfpControl.printedJobLabels.length > 0
                      ? draftRfpControl.printedJobLabels.join(', ')
                      : 'attachments'}{' '}
                    — window is locked until you enter &amp; save the official RFP #.
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-600">
                    Print Summary, Ledgers &amp; Bill Scans first; once printed, entering &amp; saving the official RFP # is required before closing.
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {draftRfpControl.missingOnlineReceiptAccountNo && (
                  <span className="text-[11px] text-amber-800">
                    Receipt required for {draftRfpControl.missingOnlineReceiptAccountNo}
                  </span>
                )}
                <button
                  type="button"
                  disabled={
                    !draftRfpControl.canCreateRfp ||
                    draftRfpControl.isSubmitting ||
                    !hasValidDraftRfpNo ||
                    Boolean(draftRfpControl.missingOnlineReceiptAccountNo)
                  }
                  onClick={() => draftRfpControl.onRequestCreateRfp()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-700 text-xs font-semibold text-white hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  {draftRfpControl.isSubmitting
                    ? 'Saving RFP…'
                    : hasValidDraftRfpNo
                      ? `Save & Create RFP ${draftRfpControl.rfpNo}`
                      : 'Enter RFP # to Save'}
                </button>
              </div>
            </div>

            {rfpRequiredPrompt && (
              <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-white px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>{rfpRequiredPrompt}</span>
              </div>
            )}

            {showUnsavedCloseGuard && isDraftCloseLocked && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-300 bg-white px-3 py-2 text-xs text-rose-950">
                <div className="flex items-start gap-2 max-w-2xl">
                  <Lock className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                  <span>
                    <strong>Close locked — Official RFP Number required:</strong>{' '}
                    {isPrintedPendingSave
                      ? 'You already printed attachments for this packet.'
                      : 'You opened this RFP Print View (and may have created this RFP in the external generator).'}{' '}
                    Enter the saved RFP # above and click <strong>Save &amp; Create RFP</strong> so
                    it is never forgotten. Portal navigation &amp; new RFP creation stay locked
                    until resolved.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {hasValidDraftRfpNo ? (
                    <button
                      type="button"
                      disabled={
                        !draftRfpControl.canCreateRfp ||
                        draftRfpControl.isSubmitting ||
                        Boolean(draftRfpControl.missingOnlineReceiptAccountNo)
                      }
                      onClick={() => draftRfpControl.onRequestCreateRfp()}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-emerald-700 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save RFP {draftRfpControl.rfpNo} Now
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setShowUnsavedCloseGuard(false);
                        focusDraftRfpSeqInput();
                      }}
                      className="px-3 py-1 rounded bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                    >
                      Enter RFP # Now
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowUnsavedCloseGuard(false);
                      draftRfpControl.onMinimizeKeepLocked();
                    }}
                    className="px-2.5 py-1 rounded border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                  >
                    Back to RFP Form (Stays Locked)
                  </button>
                  <button
                    type="button"
                    onClick={draftRfpControl.onRequestDiscardPrintedDraft}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-300 bg-rose-50 text-xs font-semibold text-rose-800 hover:bg-rose-100 whitespace-nowrap"
                  >
                    <Trash2 className="w-3 h-3" />
                    No RFP Created — Cancel Draft…
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Screen-Only Active Special Rule Banner (never printed) */}
        {specialRulePrintSummary && (
          <div className="rfp-print-hide px-4 py-2 border-b border-indigo-200 bg-indigo-50/90 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-950 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded bg-indigo-700 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                Special Rule Active
              </span>
              <span className="font-semibold">
                {specialRulePrintSummary.ruleNames.join(' · ')}
              </span>
              <span className="text-indigo-800">
                — Using Alt Account No. on {specialRulePrintSummary.substitutedCount} of{' '}
                {specialRulePrintSummary.matchedCount} account
                {specialRulePrintSummary.matchedCount === 1 ? '' : 's'} across all print files.
              </span>
            </div>
            {specialRulePrintSummary.missingAltAccounts.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                No Alt Account No. in LUT_Accnts for:{' '}
                <span className="font-mono">
                  {specialRulePrintSummary.missingAltAccounts.join(', ')}
                </span>{' '}
                (using primary)
              </span>
            )}
          </div>
        )}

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

              {!group.isCancelled && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10.5px] font-semibold text-slate-600">
                      Top Header Reference (Cancelled RFP)
                    </label>
                    {defaultCancelledRfpTopText &&
                      cancelledRfpTopText !== defaultCancelledRfpTopText && (
                        <button
                          type="button"
                          onClick={() => setCancelledRfpTopText(defaultCancelledRfpTopText)}
                          className="text-[10px] font-semibold text-blue-700 hover:underline"
                        >
                          Reset Auto
                        </button>
                      )}
                  </div>
                  <input
                    type="text"
                    value={cancelledRfpTopText}
                    onChange={(e) => setCancelledRfpTopText(e.target.value)}
                    placeholder="e.g. Cancelled RFP: 2026-04-0001234 (auto-filled when replacing)"
                    className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-mono text-[11px] text-slate-800 focus:border-blue-600 focus:outline-none"
                  />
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
                        #{idx + 1} · {entry.printAccountNo} ({formatPeso(entry.amount, true)})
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
                <NumericDateInput
                  value={dateNeeded}
                  onChange={setDateNeeded}
                  className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-mono text-xs tabular-nums"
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
              <div className="pt-1 border-t border-slate-200">
                <label className="flex items-start gap-2 rounded border border-slate-200 bg-white px-2 py-1.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={includeNonBillLedger}
                    onChange={(e) => setIncludeNonBillLedger(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-semibold text-slate-800">
                        Include Non-Bill Ledger
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {totalNonBillEntryCount > 0
                          ? `${totalNonBillEntryCount} ${totalNonBillEntryCount === 1 ? 'entry' : 'entries'}`
                          : 'None'}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-500 leading-tight mt-0.5">
                      Optional Fees, Surcharges &amp; Penalties section below each 12-month ledger
                    </p>
                  </div>
                </label>
                <label className="mt-1.5 flex items-start gap-2 rounded border border-slate-200 bg-white px-2 py-1.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={includeAttachmentQr}
                    onChange={(e) => setIncludeAttachmentQr(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-semibold text-slate-800">
                        Include Bill QR (Current Bill)
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-500 leading-tight mt-0.5">
                      Inline QR column only on the bill row being processed (keeps Half-Letter fit)
                    </p>
                  </div>
                </label>
              </div>
            </div>
          </div>
        )}

        {/* ==================== BODY: LEFT ATTACHMENTS PANEL + RIGHT LIVE PREVIEW ==================== */}
        <div className="rfp-print-modal-body flex-1 flex flex-col lg:flex-row overflow-hidden">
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

                {isEffectiveMultiEntry && (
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
                      onClick={() => triggerPrintJob({ kind: 'single_summary' })}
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
                            Ledger · {acct.printAccountNo}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {acct.site || '—'} · 12-Month ({acct.targetYear})
                            {acct.usedAltAccount && (
                              <span className="ml-1 text-indigo-700 font-medium">
                                · Alt (Ref: {acct.accountNo})
                              </span>
                            )}
                          </div>
                        </div>
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          triggerPrintJob({ kind: 'single_ledger', accountKey: acct.accountKey })
                        }
                        title={`Print 12-Month Ledger for ${acct.printAccountNo} immediately`}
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
                                  triggerPrintJob({ kind: 'single_bill', billId: bill.billId })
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
                    onClick={() => triggerPrintJob({ kind: 'soa_bills' })}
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
          <div className="rfp-print-scroll-pane flex-1 overflow-y-auto bg-slate-300/80 p-4 sm:p-5">
            <div className="rfp-print-root flex flex-col items-center space-y-6">
              {packedPages.map((page) => {
                const renderFormItem = (item: SmartPrintItem) => {
                  if (item.kind === 'rfp') {
                    return (
                      <div
                        key={item.id}
                        className="smart-slot-natural px-3 py-2 justify-between gap-3 text-[10.5px] leading-snug text-neutral-950 bg-white"
                      >
                        <div ref={rfpTopRef} className="space-y-2">
                          {!group.isCancelled && cancelledRfpTopText.trim() && (
                            <div className="border-b border-neutral-800 pb-1 text-left text-[10px] font-bold tracking-wide text-neutral-950 font-mono">
                              {cancelledRfpTopText.trim()}
                            </div>
                          )}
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
                              {group.rfpNo ? (
                                <span className="font-bold text-[11.5px] tracking-wide ml-1.5">
                                  {group.rfpNo}
                                </span>
                              ) : (
                                <span className="font-mono font-semibold text-[11px] tracking-wide ml-1.5 text-amber-700">
                                  [PENDING ACTUAL RFP NO.]
                                </span>
                              )}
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
                    return (
                      <div
                        key={item.id}
                        ref={summarySlotRef}
                        className="smart-slot-natural px-3 py-2 justify-between gap-2 text-[10px] leading-snug text-neutral-950 bg-white"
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
                                    {group.rfpNo ? (
                                      group.rfpNo
                                    ) : (
                                      <span className="rfp-print-hide text-[10px] font-semibold text-amber-700">
                                        [Pending RFP #]
                                      </span>
                                    )}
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
                              {consolidatedBillGroups.map((cg, idx) => {
                                const r = cg.primaryRow;
                                const lookup = accountLookupByNorm.get(
                                  normalizeAccountKey(r.accountNo)
                                );
                                const cat = inferAccountCategoryInfo(
                                  r.biller,
                                  lookup,
                                  r.rfpCategory
                                );
                                const resolvedSummaryPrint = resolvePrintAccount(
                                  r.accountNo,
                                  r.biller || group.billerSummary
                                );
                                const consNum = parseNumericConsumption(r.consumption);
                                return (
                                  <tr
                                    key={`${cg.key}-${idx}`}
                                    className="border-b border-neutral-200"
                                  >
                                    <td className="px-1.5 py-1 text-center tabular-nums">
                                      {idx + 1}
                                    </td>
                                    <td className="px-1.5 py-1 text-center font-mono font-medium">
                                      {resolvedSummaryPrint.displayAccountNo || r.accountNo || '—'}
                                    </td>
                                    <td className="px-1.5 py-1 text-center tabular-nums">
                                      {r.year || '—'}
                                    </td>
                                    <td className="px-1.5 py-1 text-center">{r.month || '—'}</td>
                                    <td className="px-1.5 py-1 text-center font-medium">
                                      {r.site || '—'}
                                    </td>
                                    <td className="px-1.5 py-1 text-center">
                                      <div>{cat.smeType}</div>
                                      {cg.feeAmount > 0 && (
                                        <div className="text-[8.5px] text-neutral-600">
                                          Bill {formatPeso(cg.billedAmount, true)} + Fee{' '}
                                          {formatPeso(cg.feeAmount, true)}
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-1.5 py-1 text-center tabular-nums">
                                      {r.consumption
                                        ? consNum.toLocaleString('en-PH', {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })
                                        : '0.00'}
                                    </td>
                                    <td className="px-1.5 py-1 text-right font-medium tabular-nums whitespace-nowrap">
                                      {formatPeso(cg.totalAmount, true)}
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
                            {consolidatedBillGroups.length} Account{consolidatedBillGroups.length === 1 ? '' : 's'} · CV: {group.cvNumber || 'Pending'}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  if (item.kind === 'ledger') {
                    const acct = ledgerByAccountKey.get(item.accountKey);
                    if (!acct) return null;
                    const showBillQrCol =
                      includeAttachmentQr &&
                      acct.twelveMonths.some(
                        (row) =>
                          Boolean(row.entry?.isCurrentTarget) &&
                          Boolean(shortenAttachmentUrlForQr(row.entry?.link))
                      );
                    const showNonBillQrCol =
                      includeAttachmentQr &&
                      includeNonBillLedger &&
                      acct.nonBillEntries.some(
                        (nb) =>
                          Boolean(nb.isCurrentTarget) &&
                          Boolean(shortenAttachmentUrlForQr(nb.link))
                      );
                    return (
                      <div
                        key={item.id}
                        ref={(el) => {
                          ledgerSlotRefs.current[item.accountKey] = el;
                        }}
                        className="smart-slot-natural px-2.5 py-1.5 justify-between gap-1 text-[9px] leading-tight text-neutral-950 bg-white"
                      >
                        <div className="space-y-1">
                          {/* Top-left corner stays clear for stapling; Year + Last Submission right-aligned */}
                          <div className="flex items-center justify-end gap-2.5 text-[9px] px-0.5">
                            <span className="rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[8px] font-bold tracking-wide text-white">
                              {acct.targetYear} ACCOUNT LEDGER
                            </span>
                            <div className="font-semibold text-neutral-800">
                              Last Submission:{' '}
                              <span className="ml-1 font-mono font-bold text-neutral-950">
                                {formatLedgerDate(acct.lastSubmission) || '—'}
                              </span>
                            </div>
                          </div>

                          <table className="w-full table-fixed border-collapse border border-neutral-800 text-center text-[9px]">
                            <colgroup>
                              <col style={{ width: '14%' }} />
                              <col style={{ width: '24%' }} />
                              <col style={{ width: '24%' }} />
                              <col style={{ width: '15%' }} />
                              <col style={{ width: '23%' }} />
                            </colgroup>
                            <tbody>
                              <tr className="bg-neutral-800 text-white font-semibold text-[8px]">
                                <td colSpan={2} className="border border-neutral-700 py-0.5 px-2">
                                  Account Name
                                </td>
                                <td className="border border-neutral-700 py-0.5 px-2">
                                  Account No.
                                </td>
                                <td colSpan={2} className="border border-neutral-700 py-0.5 px-2">
                                  Provider
                                </td>
                              </tr>
                              <tr className="bg-white font-semibold text-neutral-900">
                                <td colSpan={2} className="border border-neutral-800 py-0.5 px-2">
                                  {resolveDeveloperDisplayName(acct.developer)}
                                </td>
                                <td className="border border-neutral-800 bg-neutral-50 py-0.5 px-2 font-mono text-[10px] font-extrabold tracking-wide text-neutral-950">
                                  {acct.printAccountNo}
                                </td>
                                <td colSpan={2} className="border border-neutral-800 py-0.5 px-2">
                                  {acct.biller || '—'}
                                </td>
                              </tr>
                              <tr className="bg-neutral-800 text-white font-semibold text-[8px]">
                                <td className="border border-neutral-700 py-0.5 px-2">Category</td>
                                <td className="border border-neutral-700 py-0.5 px-2">SME Type</td>
                                <td className="border border-neutral-700 py-0.5 px-2">
                                  Service Rate
                                </td>
                                <td colSpan={2} className="border border-neutral-700 py-0.5 px-2">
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
                                <td colSpan={2} className="border border-neutral-800 py-0.5 px-2">
                                  {acct.categoryInfo.usedFor}
                                </td>
                              </tr>
                            </tbody>
                          </table>

                          <table className="w-full border-collapse text-[8px]">
                            <thead>
                              <tr className="bg-neutral-800 text-white font-semibold">
                                <th className="py-0.5 px-1 text-left">Mo</th>
                                <th className="py-0.5 px-1 text-center">From</th>
                                <th className="py-0.5 px-1 text-center">To</th>
                                <th className="py-0.5 px-1 text-center">Due Date</th>
                                <th className="py-0.5 px-1 text-center">Sub Date</th>
                                <th className="py-0.5 px-1 text-center">Cons.</th>
                                <th className="py-0.5 pl-1 pr-2.5 text-right">Amount</th>
                                <th className="py-0.5 pl-1.5 pr-1 text-left">RFP No.</th>
                                <th className="py-0.5 px-1 text-left">CV No.</th>
                                <th className="py-0.5 px-1 text-center">Paid</th>
                                <th className="py-0.5 px-1 text-center">Status</th>
                                {showBillQrCol && (
                                  <th className="py-0.5 px-1 text-center">QR</th>
                                )}
                              </tr>
                            </thead>
                            <tbody>
                              {acct.twelveMonths.map((row) => {
                                const e = row.entry;
                                const isTarget = Boolean(e?.isCurrentTarget);
                                return (
                                  <tr
                                    key={row.rowKey}
                                    className={`border-b border-neutral-200 ${
                                      isTarget ? 'bg-neutral-100 font-semibold' : ''
                                    }`}
                                  >
                                    <td className="py-0.5 px-1 text-left font-bold text-neutral-900 whitespace-nowrap">
                                      {row.monthName.slice(0, 3)}
                                      {e?.billingTreatment === 'advance_deposit' && (
                                        <span className="ml-0.5 text-[7px] font-semibold text-neutral-600">
                                          (Adv)
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-0.5 px-1 text-center font-mono tabular-nums whitespace-nowrap">
                                      {e ? formatShortMonthDay(e.cycleFrom) : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-center font-mono tabular-nums whitespace-nowrap">
                                      {e ? formatShortMonthDay(e.cycleTo) : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                                      {e ? formatLedgerDate(e.dueDate) : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                                      {e ? formatLedgerDate(e.siteSubDate) : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-center font-mono tabular-nums">
                                      {e && e.consumption && e.consumption !== '—'
                                        ? e.consumption
                                        : ''}
                                    </td>
                                    <td className="py-0.5 pl-1 pr-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                                      {e && e.amount ? formatPeso(e.amount, false) : ''}
                                    </td>
                                    <td className="py-0.5 pl-1.5 pr-1 text-left font-mono text-[7.2px] tracking-tight tabular-nums whitespace-nowrap">
                                      {e?.rfpNo && e.rfpNo !== '—' ? e.rfpNo : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-left font-mono text-[7.2px] tracking-tight tabular-nums whitespace-nowrap">
                                      {e?.cvNo && e.cvNo !== '—' ? e.cvNo : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-center font-mono tabular-nums whitespace-nowrap">
                                      {e ? formatShortMonthDay(e.paymentDate) : ''}
                                    </td>
                                    <td className="py-0.5 px-1 text-center uppercase whitespace-nowrap font-medium">
                                      {e ? normalizeLedgerStatusLabel(e.status, isTarget) : ''}
                                    </td>
                                    {showBillQrCol && (
                                      <td className="py-0.5 px-1 text-center align-middle">
                                        {isTarget && e?.link ? (
                                          <InlineBillQrCode
                                            rawUrl={e.link}
                                            size={40}
                                            label={`${row.monthName} ${row.year}`}
                                          />
                                        ) : null}
                                      </td>
                                    )}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>

                          {includeNonBillLedger && acct.nonBillEntries.length > 0 && (
                            <div className="mt-1.5 border border-neutral-400">
                              <div className="bg-neutral-200 text-neutral-900 px-1.5 py-0.5 flex items-center justify-between text-[8px] font-bold uppercase tracking-wide border-b border-neutral-400">
                                <span>Non-Bill SOA Entries (Fees, Surcharges &amp; Other Charges)</span>
                                <span className="tabular-nums font-semibold">
                                  {acct.nonBillEntries.length}{' '}
                                  {acct.nonBillEntries.length === 1 ? 'entry' : 'entries'}
                                </span>
                              </div>
                              <table className="w-full border-collapse text-[8px]">
                                <thead>
                                  <tr className="bg-neutral-700 text-white font-semibold">
                                    <th className="py-0.5 px-1.5 text-left">Month</th>
                                    <th className="py-0.5 px-1 text-center">Year</th>
                                    <th className="py-0.5 px-1.5 text-left">Type</th>
                                    <th className="py-0.5 px-1 text-center">Due Date</th>
                                    <th className="py-0.5 px-1 text-center">Site Sub Date</th>
                                    <th className="py-0.5 px-1 text-left">RFP No</th>
                                    <th className="py-0.5 px-1.5 text-right">Amount</th>
                                    <th className="py-0.5 px-1 text-center">Payment</th>
                                    <th className="py-0.5 px-1.5 text-center">Status</th>
                                    {showNonBillQrCol && (
                                      <th className="py-0.5 px-1 text-center">Bill QR</th>
                                    )}
                                  </tr>
                                </thead>
                                <tbody>
                                  {acct.nonBillEntries.map((nb, nbIdx) => {
                                    const isTarget = Boolean(nb.isCurrentTarget);
                                    return (
                                      <tr
                                        key={`nb-${nb.id}-${nbIdx}`}
                                        className={`border-b border-neutral-200 ${
                                          isTarget ? 'bg-neutral-100 font-semibold' : ''
                                        }`}
                                      >
                                        <td className="py-0.5 px-1.5 text-left font-medium text-neutral-900 whitespace-nowrap">
                                          {nb.month || '—'}
                                        </td>
                                        <td className="py-0.5 px-1 text-center tabular-nums text-neutral-800">
                                          {nb.year || acct.targetYear}
                                        </td>
                                        <td className="py-0.5 px-1.5 text-left font-medium text-neutral-900 whitespace-nowrap">
                                          {nb.transactionType || 'Fee'}
                                        </td>
                                        <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                                          {formatLedgerDate(nb.dueDate)}
                                        </td>
                                        <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                                          {formatLedgerDate(nb.siteSubDate)}
                                        </td>
                                        <td className="py-0.5 px-1 text-left font-mono whitespace-nowrap">
                                          {nb.rfpNo && nb.rfpNo !== '—' ? nb.rfpNo : ''}
                                        </td>
                                        <td className="py-0.5 px-1.5 text-right tabular-nums whitespace-nowrap">
                                          {nb.amount ? formatPeso(nb.amount, false) : ''}
                                        </td>
                                        <td className="py-0.5 px-1 text-center tabular-nums whitespace-nowrap">
                                          {formatLedgerDate(nb.paymentDate)}
                                        </td>
                                        <td className="py-0.5 px-1.5 text-center uppercase whitespace-nowrap font-medium">
                                          {normalizeLedgerStatusLabel(nb.status, isTarget)}
                                        </td>
                                        {showNonBillQrCol && (
                                          <td className="py-0.5 px-1 text-center align-middle">
                                            {isTarget && nb.link ? (
                                              <InlineBillQrCode
                                                rawUrl={nb.link}
                                                size={42}
                                                label={`${nb.month || 'Fee'} ${nb.year || acct.targetYear}`}
                                              />
                                            ) : null}
                                          </td>
                                        )}
                                      </tr>
                                    );
                                  })}
                                  <tr className="bg-neutral-100 font-bold text-neutral-900">
                                    <td colSpan={6} className="py-0.5 px-1.5 text-right uppercase">
                                      Non-Bill SOA Subtotal
                                    </td>
                                    <td className="py-0.5 px-1.5 text-right tabular-nums whitespace-nowrap">
                                      {formatPeso(acct.totalNonBillAmount, false)}
                                    </td>
                                    <td colSpan={showNonBillQrCol ? 3 : 2} />
                                  </tr>
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>

                        <div className="bg-neutral-800 text-white px-2.5 py-1 mt-1 flex flex-wrap items-center justify-between gap-2 text-[9px] font-bold">
                          <div className="flex items-center gap-2">
                            <span>Total Requested</span>
                            <span className="tabular-nums">
                              {formatPeso(
                                includeNonBillLedger ? acct.totalRequested : acct.totalBillRequested,
                                false
                              )}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span>Total Paid</span>
                            <span className="tabular-nums">
                              {formatPeso(
                                includeNonBillLedger ? acct.totalPaid : acct.totalBillPaid,
                                false
                              )}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span>
                              {includeNonBillLedger && acct.nonBillEntries.length > 0
                                ? 'Total Bills'
                                : 'Total Bill Amount'}
                            </span>
                            <span className="tabular-nums">
                              {formatPeso(acct.totalBillAmount, false)}
                            </span>
                          </div>
                          {includeNonBillLedger && acct.nonBillEntries.length > 0 && (
                            <>
                              <div className="flex items-center gap-2">
                                <span>Non-Bill SOAs</span>
                                <span className="tabular-nums">
                                  {formatPeso(acct.totalNonBillAmount, false)}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span>Grand Total</span>
                                <span className="tabular-nums">
                                  {formatPeso(acct.totalCombinedAmount, false)}
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return null;
                };

                // ATTACHED SOA BILL PAGE — PRINT CLEANLY AS ATTACHED (FULL PAGE ONLY, ALL PAGES FOR MULTI-PAGE PDFs)
                if (page.mode === 'full_soa_bill') {
                  const billItem = page.items[0];
                  const bill =
                    billItem && billItem.kind === 'soa_bill'
                      ? billByIdMap.get(billItem.billId)
                      : undefined;
                  if (!bill) return null;
                  const thumbFailed = Boolean(failedThumbIds[bill.billId]);
                  const renderedPages = multiPageImagesByBillId[bill.billId];
                  const isLoadingPdf = Boolean(loadingPdfBillIds[bill.billId]);
                  const pdfNotice = pdfNoticeByBillId[bill.billId];
                  const pageImageList =
                    renderedPages && renderedPages.length > 0
                      ? renderedPages
                      : bill.printableImageUrl && !thumbFailed
                      ? [bill.printableImageUrl]
                      : [];

                  return (
                    <React.Fragment key={`page-${page.pageNo}-${bill.billId}`}>
                      {pageImageList.length > 0 ? (
                        pageImageList.map((imgSrc, imgIdx) => (
                          <div
                            key={`page-${page.pageNo}-${bill.billId}-p${imgIdx + 1}`}
                            className="letter-print-page-wrap w-full max-w-[8.5in] space-y-1.5"
                          >
                            {/* Screen-only page label & quick actions (never printed!) */}
                            <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-2 px-1">
                              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                                <Paperclip className="w-3.5 h-3.5 text-slate-700" />
                                Page {page.pageNo}
                                {pageImageList.length > 1
                                  ? ` (Attachment p.${imgIdx + 1}/${pageImageList.length})`
                                  : ''}{' '}
                                of {packedPages.length} · Attached SOA Bill — {bill.accountNo} ({bill.month}{' '}
                                {bill.year})
                                {isLoadingPdf && imgIdx === 0 && (
                                  <span className="ml-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                                    Loading all PDF pages…
                                  </span>
                                )}
                                {!isLoadingPdf && pdfNotice && imgIdx === 0 && (
                                  <span className="ml-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                                    {pdfNotice}
                                  </span>
                                )}
                              </div>
                              {imgIdx === 0 && (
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
                                      triggerPrintJob({ kind: 'single_bill', billId: bill.billId })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900 text-[10.5px] font-semibold text-white hover:bg-slate-800"
                                  >
                                    <Printer className="w-3 h-3" />
                                    Print File Now
                                  </button>
                                </div>
                              )}
                            </div>

                            {/* PURE FULL-PAGE ATTACHED BILL — NOTHING ELSE ADDED */}
                            <section className="letter-print-page letter-print-page-clean border border-neutral-400 shadow-md items-center justify-center bg-white">
                              <img
                                src={imgSrc}
                                alt=""
                                onError={() => {
                                  if (!renderedPages) {
                                    setFailedThumbIds((prev) => ({ ...prev, [bill.billId]: true }));
                                  }
                                }}
                                className="soa-bill-clean-img"
                              />
                            </section>
                          </div>
                        ))
                      ) : (
                        <div className="letter-print-page-wrap w-full max-w-[8.5in] space-y-1.5">
                          <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-2 px-1">
                            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                              <Paperclip className="w-3.5 h-3.5 text-slate-700" />
                              Page {page.pageNo} of {packedPages.length} · Attached SOA Bill —{' '}
                              {bill.accountNo} ({bill.month} {bill.year})
                            </div>
                            <a
                              href={bill.rawLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-[10.5px] font-semibold text-blue-700 hover:bg-blue-50"
                            >
                              <ExternalLink className="w-3 h-3" />
                              Open Link
                            </a>
                          </div>
                          <section className="letter-print-page letter-print-page-clean border border-neutral-400 shadow-md items-center justify-center bg-white">
                            {bill.preview.kind === 'drive_file' ||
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
                                  {isLoadingPdf
                                    ? 'Loading PDF pages from Google Drive…'
                                    : 'Preview unavailable — open original link to print this attachment.'}
                                </p>
                              </div>
                            )}
                          </section>
                        </div>
                      )}
                    </React.Fragment>
                  );
                }

                // FORM PAGE (SMART-PACKED BY OCCUPIED PAPER HEIGHT ON LETTER PORTRAIT)
                const hasRfpOnPage = page.items.some((i) => i.kind === 'rfp');
                const occupiedPct = Math.min(
                  100,
                  Math.round((page.usedPx / LETTER_USABLE_HEIGHT_PX) * 100)
                );
                const modeBadge =
                  page.mode === 'packed_multi'
                    ? `Smart Packed (${page.items.length} items · ${occupiedPct}% page)`
                    : `Single Form (${occupiedPct}% page)`;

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
                            page.mode === 'packed_multi'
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
                          onClick={() => triggerPrintJob({ kind: 'rfp' })}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 text-[11px] font-semibold text-white hover:bg-blue-800"
                        >
                          <Printer className="w-3 h-3" />
                          Print RFP Slip Only
                        </button>
                      )}
                    </div>

                    <section className="letter-print-page border border-neutral-400 shadow-md bg-white">
                      {page.items.map((pageItem, idx) => (
                        <div key={pageItem.id} className="w-full">
                          {idx > 0 && (
                            <div className="smart-cut-divider">
                              {showCutGuide && (
                                <div className="w-full border-t border-dashed border-neutral-300" />
                              )}
                            </div>
                          )}
                          {renderFormItem(pageItem)}
                        </div>
                      ))}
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

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
