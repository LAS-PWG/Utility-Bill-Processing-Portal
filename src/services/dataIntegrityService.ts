import {
  BillingWorkspaceSnapshot,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  DEFAULT_RFP_HEADERS,
  OPERATIONAL_BILLING_TABS,
  OnlinePaymentRecord,
  OutboundFreezeInfo,
  RfpRecord,
  SOA_SHEET_HEADERS,
  SoaRecord,
  isAdvancePaymentType,
} from '../types/billing';
import {
  ExternalOutboundFeedRow,
  buildExternalOutboundFeedPayload,
  fetchExternalOutboundRows,
  inspectAccountPriorMonths,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaidOrConsolidated,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parseSheetDateToIso,
} from './billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';

export type IntegrityCategory =
  | 'soa_arrear_advance'
  | 'rfp_batch_disparity'
  | 'soa_online_mismatch'
  | 'soa_rfp_mismatch'
  | 'orphaned_record'
  | 'duplicate_active'
  | 'unregistered_oneoff'
  | 'outbound_feed';

export type OutboundIssueKind =
  | 'false_paid_or_stale_status'
  | 'period_or_account_mismatch'
  | 'ghost_active_row'
  | 'duplicate_active_helper'
  | 'missing_from_outbound'
  | 'metadata_drift';

export interface ExternalOutboundCheckItem {
  id: string;
  kind: OutboundIssueKind;
  severity: 'high' | 'medium';
  requestId: string;
  accountNo: string;
  outboundRowIndex?: number;
  outboundSummary: string;
  expectedSummary: string;
  reason: string;
  changedFields: string[];
}

export interface ExternalOutboundIntegrityReport {
  scannedAt: string;
  sheetName: string;
  spreadsheetId: string;
  outboundTotalRows: number;
  expectedTotalRows: number;
  highRiskCount: number;
  missingCount: number;
  driftCount: number;
  inSyncCount: number;
  isUpdateOnlyFrozen: boolean;
  freezeState?: OutboundFreezeInfo;
  skippedNewCount: number;
  issues: ExternalOutboundCheckItem[];
}

export type SoaArrearAdvanceBackfillKind =
  | 'positive_arrear_in_total'
  | 'legacy_combined_rfp'
  | 'leftover_positive_arrear'
  | 'missing_negative_arrear';

export interface SoaArrearAdvanceFieldUpdate {
  field: 'Total Due' | 'Arrear';
  aliases: string[];
  value: string;
  fromDisplay: string;
  toDisplay: string;
}

export interface SoaArrearAdvanceBackfillItem {
  id: string;
  kind: SoaArrearAdvanceBackfillKind;
  rowIndex: number;
  soaId: string;
  accountNo: string;
  payee: string;
  developer: string;
  period: string;
  txType: string;
  currentArrear: string;
  currentDue: string;
  currentTotalDue: string;
  proposedUpdates: SoaArrearAdvanceFieldUpdate[];
  reason: string;
  isLinkedToDisbursement: boolean;
  disbursementNote: string;
  priorMonthNote?: string;
  priorMonthState?: 'paid_or_inflight' | 'unpaid_soa' | 'missing';
  isInformational?: boolean;
  safeByDefault: boolean;
}

export interface RfpBatchDisparityItem {
  id: string;
  rfpNo: string;
  fieldLabel: 'RFP Date' | 'Pay Type' | 'Developer' | 'CV Number' | 'CV Date';
  sheetColumnAliases: string[];
  distinctValues: Array<{ value: string; count: number; rowIndices: number[] }>;
  suggestedCanonicalValue: string;
  allRowIndices: number[];
  outlierRowIndices: number[];
  affectedAccounts: string[];
}

export interface CrossSheetMismatchItem {
  id: string;
  targetSheet: 'Online_Payment' | 'RFP_Request';
  targetRowIndex: number;
  soaId: string;
  rfpNo?: string;
  accountNo: string;
  period: string;
  diffs: Array<{
    fieldLabel: string;
    sheetAliases: string[];
    soaValue: string;
    targetValue: string;
    sheetWriteValue: string;
  }>;
}

export interface OrphanedRecordItem {
  id: string;
  sheetName: 'Online_Payment' | 'RFP_Request' | 'CV_OR';
  rowIndex: number;
  referenceId: string;
  accountNo: string;
  period: string;
  reason: string;
}

export interface DuplicateActiveItem {
  id: string;
  sheetName: 'SOA' | 'RFP_Request';
  duplicateKey: string;
  accountNo: string;
  period: string;
  txType: string;
  rowIndices: number[];
  references: string[];
}

export interface UnregisteredOneOffItem {
  id: string;
  accountNo: string;
  biller: string;
  site: string;
  developer: string;
  soaCount: number;
  rfpCount: number;
  latestPeriod: string;
}

export interface DataIntegrityReport {
  scannedAt: string;
  soaArrearAdvanceBackfills: SoaArrearAdvanceBackfillItem[];
  rfpBatchDisparities: RfpBatchDisparityItem[];
  soaOnlineMismatches: CrossSheetMismatchItem[];
  soaRfpMismatches: CrossSheetMismatchItem[];
  orphanedRecords: OrphanedRecordItem[];
  duplicateActiveRecords: DuplicateActiveItem[];
  unregisteredOneOffAccounts: UnregisteredOneOffItem[];
  totalActionableIssues: number;
}

function normVal(v: string | undefined): string {
  return (v || '').trim().toLowerCase();
}

function normDateVal(v: string | undefined): string {
  const iso = parseSheetDateToIso(v || '');
  return iso || (v || '').trim();
}

function formatIsoForSheet(isoOrRaw: string): string {
  const iso = parseSheetDateToIso(isoOrRaw);
  if (!iso) return isoOrRaw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}/${Number(m[3])}/${m[1]}`;
}

function findLiveHeaderName(headers: string[], aliases: string[]): string | null {
  const lowerMap = new Map<string, string>();
  for (const h of headers) {
    lowerMap.set(h.trim().toLowerCase(), h);
  }
  for (const alias of aliases) {
    const found = lowerMap.get(alias.trim().toLowerCase());
    if (found) return found;
  }
  return null;
}

/**
 * Pure, instant (< 50 ms) client-side integrity & mismatch scan across all live operational tables.
 */
export function runDataIntegrityScan(snapshot: BillingWorkspaceSnapshot): DataIntegrityReport {
  const soaArrearAdvanceBackfills: SoaArrearAdvanceBackfillItem[] = [];
  const rfpBatchDisparities: RfpBatchDisparityItem[] = [];
  const soaOnlineMismatches: CrossSheetMismatchItem[] = [];
  const soaRfpMismatches: CrossSheetMismatchItem[] = [];
  const orphanedRecords: OrphanedRecordItem[] = [];
  const duplicateActiveRecords: DuplicateActiveItem[] = [];
  const unregisteredOneOffAccounts: UnregisteredOneOffItem[] = [];

  const soaById = new Map<string, SoaRecord>();
  for (const s of snapshot.soaAll || []) {
    if (s.soaId) soaById.set(s.soaId.trim().toLowerCase(), s);
  }

  // 0. SOA Arrears & Advances Backfill Scan (aligned with v1.28.0+ Arrears, Credit & Discount/Penalty rules)
  //    (A1) Positive arrear summed into Total Due -> restore Total Due = Current Due AND clear positive Arrear
  //    (A2) Legacy combined disbursement (linked RFP/Online already paid the combined Total Due) -> informational (excluded from actionable badge; optional manual Clear Arrear Only)
  //    (A3) Leftover positive Arrear on SOA where Total Due does not include it -> clear positive Arrear (positive arrears belong on prior month's own SOA)
  //    (B) Implicit partial/full advance (Total Due < Current Due, not explained by Amount Before Due discount) with blank/zero Arrear -> backfill negative Arrear credit
  const activeOnlineBySoaId = new Map<string, OnlinePaymentRecord>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const key = (op.soaId || '').trim().toLowerCase();
    if (key) activeOnlineBySoaId.set(key, op);
  }
  const activeRfpBySoaId = new Map<string, RfpRecord>();
  for (const r of snapshot.rfpAll || []) {
    if (r.isCancelled) continue;
    const key = (r.requestId || '').trim().toLowerCase();
    if (key && r.rfpNo) activeRfpBySoaId.set(key, r);
  }

  for (const s of snapshot.soaAll || []) {
    if (s.isCancelled) continue;
    if (isAdvancePaymentType(s.type)) continue;

    const arrearNum = parseMoneyNumber(s.arrear) ?? 0;
    const currentNum = parseMoneyNumber(s.currentDue);
    const totalNum = parseMoneyNumber(s.totalDue);
    const beforeDueNum = parseMoneyNumber(s.amountBeforeDue);
    if (currentNum === null || totalNum === null) continue;

    const soaKey = (s.soaId || '').trim().toLowerCase();
    const linkedRfp = soaKey ? activeRfpBySoaId.get(soaKey) : undefined;
    const linkedRfpNo = linkedRfp?.rfpNo?.trim() || '';
    const linkedRfpAmount = linkedRfp ? parseMoneyNumber(linkedRfp.rfpAmount) : null;
    const linkedOp = soaKey ? activeOnlineBySoaId.get(soaKey) : undefined;
    const isPaidOnline = linkedOp ? isOnlinePaymentRecordPaidOrConsolidated(linkedOp) : false;
    const linkedOpPaidAmount =
      linkedOp && isPaidOnline
        ? parseMoneyNumber(linkedOp.actualAmountPaid) ?? parseMoneyNumber(linkedOp.totalDue)
        : null;
    const isLinkedToDisbursement = Boolean(s.hasRfp || linkedRfpNo || isPaidOnline);
    const disbursementNote = linkedRfpNo
      ? `Linked to RFP ${linkedRfpNo}${
          linkedRfpAmount !== null ? ` (₱${linkedRfpAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : ''
        }`
      : isPaidOnline
      ? `Paid Online (${linkedOp?.status || 'Paid'}${
          linkedOpPaidAmount !== null ? ` · ₱${linkedOpPaidAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''
        })`
      : linkedOp
      ? `In Online Queue (${linkedOp.status || 'Pending'})`
      : 'Unlinked SOA';

    // Helper to inspect the immediate prior month's SOA/payment status (for positive-arrear rows)
    const getPriorMonthMeta = () => {
      const inspection = inspectAccountPriorMonths(snapshot, {
        accountNo: s.accountNo,
        year: s.year,
        month: s.month,
      });
      const prev = inspection.immediatePrev;
      if (!prev) return { priorMonthNote: undefined, priorMonthState: undefined };
      const label = `${prev.month} ${prev.year}: ${prev.statusLabel}${prev.amount ? ` (${prev.amount})` : ''}`;
      return { priorMonthNote: label, priorMonthState: prev.state };
    };

    // Case A1 & A2: Positive Arrear was summed into Total Due (Total Due ≈ Current Due + Arrear)
    if (arrearNum > 0.005 && currentNum >= 0 && Math.abs(totalNum - (currentNum + arrearNum)) <= 0.05) {
      const { priorMonthNote, priorMonthState } = getPriorMonthMeta();
      const disbursedMatchesCombined =
        (linkedRfpAmount !== null && Math.abs(linkedRfpAmount - totalNum) <= 0.05) ||
        (linkedOpPaidAmount !== null && Math.abs(linkedOpPaidAmount - totalNum) <= 0.05);
      const disbursedMatchesCurrent =
        (linkedRfpAmount !== null && Math.abs(linkedRfpAmount - currentNum) <= 0.05) ||
        (linkedOpPaidAmount !== null && Math.abs(linkedOpPaidAmount - currentNum) <= 0.05);

      if (isLinkedToDisbursement && disbursedMatchesCombined) {
        // Case A2: Legacy combined RFP/Online payment actually disbursed the combined Total Due.
        // Do NOT alter Total Due (would break RFP parity); mark informational and offer Clear Arrear Only if desired.
        soaArrearAdvanceBackfills.push({
          id: `soa-arrear-legacy-${s.rowIndex}`,
          kind: 'legacy_combined_rfp',
          rowIndex: s.rowIndex,
          soaId: s.soaId || `Row #${s.rowIndex}`,
          accountNo: s.accountNo,
          payee: s.payee || '—',
          developer: s.developer || '—',
          period: `${s.month} ${s.year}`.trim(),
          txType: s.type || 'Bills',
          currentArrear: arrearNum.toFixed(2),
          currentDue: currentNum.toFixed(2),
          currentTotalDue: totalNum.toFixed(2),
          proposedUpdates: [
            {
              field: 'Arrear',
              aliases: ['Arrear', 'Arrears'],
              value: '',
              fromDisplay: arrearNum.toFixed(2),
              toDisplay: '0.00 (blank)',
            },
          ],
          reason: `Legacy combined disbursement: linked RFP/Online payment already matches ₱${totalNum.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Total Due is preserved for RFP parity; you may optionally clear the positive Arrear field only.`,
          isLinkedToDisbursement,
          disbursementNote,
          priorMonthNote,
          priorMonthState,
          isInformational: true,
          safeByDefault: false,
        });
        continue;
      }

      // Case A1: Positive Arrear in Total Due -> restore Total Due = Current Due AND clear positive Arrear
      soaArrearAdvanceBackfills.push({
        id: `soa-arrear-pos-${s.rowIndex}`,
        kind: 'positive_arrear_in_total',
        rowIndex: s.rowIndex,
        soaId: s.soaId || `Row #${s.rowIndex}`,
        accountNo: s.accountNo,
        payee: s.payee || '—',
        developer: s.developer || '—',
        period: `${s.month} ${s.year}`.trim(),
        txType: s.type || 'Bills',
        currentArrear: arrearNum.toFixed(2),
        currentDue: currentNum.toFixed(2),
        currentTotalDue: totalNum.toFixed(2),
        proposedUpdates: [
          {
            field: 'Total Due',
            aliases: ['Total Due', 'Total Amount'],
            value: currentNum.toFixed(2),
            fromDisplay: totalNum.toFixed(2),
            toDisplay: currentNum.toFixed(2),
          },
          {
            field: 'Arrear',
            aliases: ['Arrear', 'Arrears'],
            value: '',
            fromDisplay: arrearNum.toFixed(2),
            toDisplay: '0.00 (blank)',
          },
        ],
        reason: disbursedMatchesCurrent
          ? `Positive Arrear (${arrearNum.toFixed(2)}) was added into SOA Total Due, while the linked RFP/Online payment already used Current Due (${currentNum.toFixed(2)}). Restoring Total Due and clearing positive Arrear brings SOA into full v1.28 parity.`
          : `Positive Arrear (${arrearNum.toFixed(2)}) was added into Total Due. Per the new arrears rule, positive arrears belong on the prior month's own SOA — clears Arrear and restores Total Due to Current Due.`,
        isLinkedToDisbursement,
        disbursementNote,
        priorMonthNote,
        priorMonthState,
        safeByDefault: !isLinkedToDisbursement || disbursedMatchesCurrent,
      });
      continue;
    }

    // Case A3: Leftover Positive Arrear on SOA where Total Due does NOT include it
    // (e.g., Total Due already equals Current Due, but positive Arrear is still sitting in SOA.Arrear)
    if (arrearNum > 0.005) {
      const { priorMonthNote, priorMonthState } = getPriorMonthMeta();
      soaArrearAdvanceBackfills.push({
        id: `soa-arrear-leftover-${s.rowIndex}`,
        kind: 'leftover_positive_arrear',
        rowIndex: s.rowIndex,
        soaId: s.soaId || `Row #${s.rowIndex}`,
        accountNo: s.accountNo,
        payee: s.payee || '—',
        developer: s.developer || '—',
        period: `${s.month} ${s.year}`.trim(),
        txType: s.type || 'Bills',
        currentArrear: arrearNum.toFixed(2),
        currentDue: currentNum.toFixed(2),
        currentTotalDue: totalNum.toFixed(2),
        proposedUpdates: [
          {
            field: 'Arrear',
            aliases: ['Arrear', 'Arrears'],
            value: '',
            fromDisplay: arrearNum.toFixed(2),
            toDisplay: '0.00 (blank)',
          },
        ],
        reason: `Leftover positive Arrear (${arrearNum.toFixed(2)}) is still stored in SOA.Arrear even though Total Due (${totalNum.toFixed(2)}) already excludes it. Per the new arrears rule, SOA.Arrear is only for negative advance credits — clears Arrear without changing Total Due.`,
        isLinkedToDisbursement,
        disbursementNote,
        priorMonthNote,
        priorMonthState,
        safeByDefault: true,
      });
      continue;
    }

    // Case B: Implicit Advance Credit missing negative Arrear (Total Due < Current Due with blank/zero Arrear)
    const explainedByBeforeDue =
      beforeDueNum !== null && Math.abs(totalNum - beforeDueNum) <= 0.05;
    if (
      Math.abs(arrearNum) <= 0.005 &&
      currentNum > 0.005 &&
      totalNum < currentNum - 0.05 &&
      !explainedByBeforeDue
    ) {
      const creditArrear = Number((totalNum - currentNum).toFixed(2));
      soaArrearAdvanceBackfills.push({
        id: `soa-adv-credit-${s.rowIndex}`,
        kind: 'missing_negative_arrear',
        rowIndex: s.rowIndex,
        soaId: s.soaId || `Row #${s.rowIndex}`,
        accountNo: s.accountNo,
        payee: s.payee || '—',
        developer: s.developer || '—',
        period: `${s.month} ${s.year}`.trim(),
        txType: s.type || 'Bills',
        currentArrear: s.arrear?.trim() || '0.00',
        currentDue: currentNum.toFixed(2),
        currentTotalDue: totalNum.toFixed(2),
        proposedUpdates: [
          {
            field: 'Arrear',
            aliases: ['Arrear', 'Arrears'],
            value: creditArrear.toFixed(2),
            fromDisplay: s.arrear?.trim() || '0.00',
            toDisplay: creditArrear.toFixed(2),
          },
        ],
        reason: `Total Due (${totalNum.toFixed(2)}) is lower than Current Due (${currentNum.toFixed(2)}) with blank/0 Arrear. Backfills negative credit Arrear (${creditArrear.toFixed(2)}) without changing Total Due.`,
        isLinkedToDisbursement,
        disbursementNote,
        safeByDefault: true,
      });
    }
  }

  // 1. RFP Batch Consistency Discrepancies (keyed by Developer + RFP No so different developers sharing an RFP No don't collide)
  const activeRfpsByNo = new Map<string, RfpRecord[]>();
  const activeRfpNoOnlySet = new Set<string>();
  for (const r of snapshot.rfpAll || []) {
    if (r.isCancelled) continue;
    const rNo = (r.rfpNo || '').trim();
    if (!rNo) continue;
    const rNoLower = rNo.toLowerCase();
    activeRfpNoOnlySet.add(rNoLower);
    const devKey = (r.developer || '').trim().toUpperCase();
    const key = `${devKey}|${rNoLower}`;
    const list = activeRfpsByNo.get(key) || [];
    list.push(r);
    activeRfpsByNo.set(key, list);
  }

  const batchFields: Array<{
    fieldLabel: RfpBatchDisparityItem['fieldLabel'];
    sheetColumnAliases: string[];
    extract: (r: RfpRecord) => string;
    isDate?: boolean;
  }> = [
    {
      fieldLabel: 'RFP Date',
      sheetColumnAliases: ['RFP Date'],
      extract: (r) => normDateVal(r.rfpDate),
      isDate: true,
    },
    {
      fieldLabel: 'Pay Type',
      sheetColumnAliases: ['Pay Type', 'Payment Type'],
      extract: (r) => (r.payType || '').trim(),
    },
    {
      fieldLabel: 'Developer',
      sheetColumnAliases: ['Developer', 'Company'],
      extract: (r) => (r.developer || '').trim().toUpperCase(),
    },
    {
      fieldLabel: 'CV Number',
      sheetColumnAliases: ['CV Number', 'CV No'],
      extract: (r) => (r.cvNumber || '').trim(),
    },
    {
      fieldLabel: 'CV Date',
      sheetColumnAliases: ['CV Date'],
      extract: (r) => normDateVal(r.cvDate),
      isDate: true,
    },
  ];

  for (const [, rows] of activeRfpsByNo.entries()) {
    if (rows.length < 2) continue;
    const displayRfpNo = rows[0].rfpNo.trim();
    const affectedAccounts = Array.from(new Set(rows.map((r) => r.accountNo).filter(Boolean)));

    for (const bf of batchFields) {
      const valueBuckets = new Map<string, { display: string; rowIndices: number[] }>();
      for (const r of rows) {
        const val = bf.extract(r);
        const k = val.toLowerCase();
        const entry = valueBuckets.get(k) || { display: val || '(Blank)', rowIndices: [] };
        entry.rowIndices.push(r.rowIndex);
        valueBuckets.set(k, entry);
      }
      if (valueBuckets.size <= 1) continue;

      // Choose canonical value: highest count non-blank value (tie-breaker: earliest row)
      const sortedBuckets = Array.from(valueBuckets.entries())
        .map(([k, b]) => ({ key: k, value: b.display, count: b.rowIndices.length, rowIndices: b.rowIndices }))
        .sort((a, b) => {
          const aBlank = a.key === '' ? 1 : 0;
          const bBlank = b.key === '' ? 1 : 0;
          if (aBlank !== bBlank) return aBlank - bBlank;
          if (b.count !== a.count) return b.count - a.count;
          return a.rowIndices[0] - b.rowIndices[0];
        });

      const canonical = sortedBuckets[0];
      if (!canonical || canonical.key === '') continue;

      const outlierRowIndices = sortedBuckets
        .slice(1)
        .flatMap((b) => b.rowIndices);

      rfpBatchDisparities.push({
        id: `rfp-disp-${displayRfpNo}-${bf.fieldLabel}`,
        rfpNo: displayRfpNo,
        fieldLabel: bf.fieldLabel,
        sheetColumnAliases: bf.sheetColumnAliases,
        distinctValues: sortedBuckets.map((b) => ({
          value: b.value,
          count: b.count,
          rowIndices: b.rowIndices,
        })),
        suggestedCanonicalValue: canonical.value,
        allRowIndices: rows.map((r) => r.rowIndex),
        outlierRowIndices,
        affectedAccounts,
      });
    }
  }

  // 2. SOA <-> Online_Payment Mismatches (excluding intentional Total Due / Due Date / Amount Before Due / Pay Type overrides)
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const soaKey = (op.soaId || '').trim().toLowerCase();
    if (!soaKey) continue;
    const soa = soaById.get(soaKey);
    if (!soa) {
      orphanedRecords.push({
        id: `orphan-op-${op.rowIndex}`,
        sheetName: 'Online_Payment',
        rowIndex: op.rowIndex,
        referenceId: op.soaId,
        accountNo: op.accountNo,
        period: `${op.month} ${op.year}`.trim(),
        reason: `Linked SOA ID "${op.soaId}" does not exist in SOA sheet.`,
      });
      continue;
    }
    if (soa.isCancelled) {
      orphanedRecords.push({
        id: `orphan-op-canc-${op.rowIndex}`,
        sheetName: 'Online_Payment',
        rowIndex: op.rowIndex,
        referenceId: op.soaId,
        accountNo: op.accountNo,
        period: `${op.month} ${op.year}`.trim(),
        reason: `Linked SOA "${op.soaId}" is Cancelled, but Online_Payment row is still active (${op.status || 'Pending'}).`,
      });
      continue;
    }

    const diffs: CrossSheetMismatchItem['diffs'] = [];
    if (normalizeAccountKey(soa.accountNo) !== normalizeAccountKey(op.accountNo)) {
      diffs.push({
        fieldLabel: 'Account No',
        sheetAliases: ['Account No', 'Account_No', 'AccountNo'],
        soaValue: soa.accountNo,
        targetValue: op.accountNo || '—',
        sheetWriteValue: soa.accountNo,
      });
    }
    const soaM = normalizeMonthName(soa.month);
    const opM = normalizeMonthName(op.month);
    if (soaM && normVal(soaM) !== normVal(opM)) {
      diffs.push({
        fieldLabel: 'Month',
        sheetAliases: ['Month', 'Billing Month'],
        soaValue: soaM,
        targetValue: opM || '—',
        sheetWriteValue: soaM,
      });
    }
    const soaY = normalizeYearValue(soa.year);
    const opY = normalizeYearValue(op.year);
    if (soaY && soaY !== opY) {
      diffs.push({
        fieldLabel: 'Year',
        sheetAliases: ['Year', 'Billing Year'],
        soaValue: soaY,
        targetValue: opY || '—',
        sheetWriteValue: soaY,
      });
    }
    if (soa.developer && normVal(soa.developer) !== normVal(op.developer)) {
      diffs.push({
        fieldLabel: 'Developer',
        sheetAliases: ['Developer', 'Company'],
        soaValue: soa.developer,
        targetValue: op.developer || '—',
        sheetWriteValue: soa.developer,
      });
    }
    if (soa.payee && normVal(soa.payee) !== normVal(op.payee)) {
      diffs.push({
        fieldLabel: 'Payee',
        sheetAliases: ['Payee', 'Biller'],
        soaValue: soa.payee,
        targetValue: op.payee || '—',
        sheetWriteValue: soa.payee,
      });
    }
    if (soa.link && normVal(soa.link) !== normVal(op.link)) {
      diffs.push({
        fieldLabel: 'Link',
        sheetAliases: ['Link', 'Drive Folder Link'],
        soaValue: soa.link,
        targetValue: op.link || '—',
        sheetWriteValue: soa.link,
      });
    }

    if (diffs.length > 0) {
      soaOnlineMismatches.push({
        id: `mis-op-${op.rowIndex}`,
        targetSheet: 'Online_Payment',
        targetRowIndex: op.rowIndex,
        soaId: soa.soaId,
        accountNo: soa.accountNo,
        period: `${soa.month} ${soa.year}`.trim(),
        diffs,
      });
    }
  }

  // 3. SOA <-> RFP_Request Mismatches & Orphaned RFPs
  for (const rfp of snapshot.rfpAll || []) {
    if (rfp.isCancelled) continue;
    const soaKey = (rfp.requestId || '').trim().toLowerCase();
    if (!soaKey) continue;
    const soa = soaById.get(soaKey);
    if (!soa) {
      orphanedRecords.push({
        id: `orphan-rfp-${rfp.rowIndex}`,
        sheetName: 'RFP_Request',
        rowIndex: rfp.rowIndex,
        referenceId: `${rfp.rfpNo} (${rfp.requestId})`,
        accountNo: rfp.accountNo,
        period: `${rfp.month} ${rfp.year}`.trim(),
        reason: `Linked SOA ID "${rfp.requestId}" was not found in SOA sheet.`,
      });
      continue;
    }
    if (soa.isCancelled) {
      orphanedRecords.push({
        id: `orphan-rfp-canc-${rfp.rowIndex}`,
        sheetName: 'RFP_Request',
        rowIndex: rfp.rowIndex,
        referenceId: `${rfp.rfpNo} (${rfp.requestId})`,
        accountNo: rfp.accountNo,
        period: `${rfp.month} ${rfp.year}`.trim(),
        reason: `Linked SOA "${rfp.requestId}" is Cancelled, but active RFP ${rfp.rfpNo} still references it.`,
      });
      continue;
    }

    const diffs: CrossSheetMismatchItem['diffs'] = [];
    if (normalizeAccountKey(soa.accountNo) !== normalizeAccountKey(rfp.accountNo)) {
      diffs.push({
        fieldLabel: 'Account No',
        sheetAliases: ['Account_No', 'Account No', 'AccountNo'],
        soaValue: soa.accountNo,
        targetValue: rfp.accountNo || '—',
        sheetWriteValue: soa.accountNo,
      });
    }
    const soaM = normalizeMonthName(soa.month);
    const rfpM = normalizeMonthName(rfp.month);
    if (soaM && normVal(soaM) !== normVal(rfpM)) {
      diffs.push({
        fieldLabel: 'Month',
        sheetAliases: ['Month', 'Billing Month'],
        soaValue: soaM,
        targetValue: rfpM || '—',
        sheetWriteValue: soaM,
      });
    }
    const soaY = normalizeYearValue(soa.year);
    const rfpY = normalizeYearValue(rfp.year);
    if (soaY && soaY !== rfpY) {
      diffs.push({
        fieldLabel: 'Year',
        sheetAliases: ['Year', 'Billing Year'],
        soaValue: soaY,
        targetValue: rfpY || '—',
        sheetWriteValue: soaY,
      });
    }
    if (soa.developer && normVal(soa.developer) !== normVal(rfp.developer)) {
      diffs.push({
        fieldLabel: 'Developer',
        sheetAliases: ['Developer', 'Company'],
        soaValue: soa.developer,
        targetValue: rfp.developer || '—',
        sheetWriteValue: soa.developer,
      });
    }
    if (soa.site && normVal(soa.site) !== normVal(rfp.site)) {
      diffs.push({
        fieldLabel: 'Site',
        sheetAliases: ['Site', 'Site Code'],
        soaValue: soa.site,
        targetValue: rfp.site || '—',
        sheetWriteValue: soa.site,
      });
    }
    if (soa.dueDate && normDateVal(soa.dueDate) !== normDateVal(rfp.dueDate)) {
      diffs.push({
        fieldLabel: 'Due Date',
        sheetAliases: ['Due Date'],
        soaValue: normDateVal(soa.dueDate),
        targetValue: normDateVal(rfp.dueDate) || '—',
        sheetWriteValue: formatIsoForSheet(soa.dueDate),
      });
    }
    if (soa.link && normVal(soa.link) !== normVal(rfp.link)) {
      diffs.push({
        fieldLabel: 'Link',
        sheetAliases: ['Link', 'Drive Folder Link'],
        soaValue: soa.link,
        targetValue: rfp.link || '—',
        sheetWriteValue: soa.link,
      });
    }

    if (diffs.length > 0) {
      soaRfpMismatches.push({
        id: `mis-rfp-${rfp.rowIndex}`,
        targetSheet: 'RFP_Request',
        targetRowIndex: rfp.rowIndex,
        soaId: soa.soaId,
        rfpNo: rfp.rfpNo,
        accountNo: soa.accountNo,
        period: `${soa.month} ${soa.year}`.trim(),
        diffs,
      });
    }
  }

  // 4. Orphaned CV_OR records (pointing to missing or cancelled RFP No)
  for (const cv of snapshot.cvOrAll || []) {
    const rNo = (cv.rfpNo || '').trim().toLowerCase();
    if (!rNo) continue;
    const devKey = (cv.developer || '').trim().toUpperCase();
    const isMatched = devKey
      ? activeRfpsByNo.has(`${devKey}|${rNo}`)
      : activeRfpNoOnlySet.has(rNo);
    if (!isMatched) {
      orphanedRecords.push({
        id: `orphan-cvor-${cv.rowIndex}`,
        sheetName: 'CV_OR',
        rowIndex: cv.rowIndex,
        referenceId: `${cv.rfpNo} · ${cv.cvNo || 'No CV'}`,
        accountNo: cv.accountNo || '—',
        period: cv.receiptDate || cv.cvDate || '—',
        reason: `CV_OR row references RFP "${cv.rfpNo}", which is not an active RFP in RFP_Request (may be cancelled or typo).`,
      });
    }
  }

  // 5. Duplicate Active Records (Account No + Year + Month + Type)
  const soaDupMap = new Map<string, SoaRecord[]>();
  for (const s of snapshot.soaAll || []) {
    if (s.isCancelled) continue;
    const k = `${normalizeAccountKey(s.accountNo)}|${normalizeYearValue(s.year)}|${normalizeMonthName(s.month).toLowerCase()}|${normVal(s.type || 'Bills')}`;
    if (!normalizeAccountKey(s.accountNo) || !normalizeYearValue(s.year) || !normalizeMonthName(s.month)) continue;
    const list = soaDupMap.get(k) || [];
    list.push(s);
    soaDupMap.set(k, list);
  }
  for (const [k, list] of soaDupMap.entries()) {
    if (list.length > 1) {
      duplicateActiveRecords.push({
        id: `dup-soa-${k}`,
        sheetName: 'SOA',
        duplicateKey: k,
        accountNo: list[0].accountNo,
        period: `${list[0].month} ${list[0].year}`.trim(),
        txType: list[0].type || 'Bills',
        rowIndices: list.map((s) => s.rowIndex),
        references: list.map((s) => s.soaId || `Row #${s.rowIndex}`),
      });
    }
  }

  const rfpDupMap = new Map<string, RfpRecord[]>();
  for (const r of snapshot.rfpAll || []) {
    if (r.isCancelled) continue;
    const k = `${normalizeAccountKey(r.accountNo)}|${normalizeYearValue(r.year)}|${normalizeMonthName(r.month).toLowerCase()}|${normVal(r.transactionType || 'Bills')}`;
    if (!normalizeAccountKey(r.accountNo) || !normalizeYearValue(r.year) || !normalizeMonthName(r.month)) continue;
    const list = rfpDupMap.get(k) || [];
    list.push(r);
    rfpDupMap.set(k, list);
  }
  for (const [k, list] of rfpDupMap.entries()) {
    if (list.length > 1) {
      duplicateActiveRecords.push({
        id: `dup-rfp-${k}`,
        sheetName: 'RFP_Request',
        duplicateKey: k,
        accountNo: list[0].accountNo,
        period: `${list[0].month} ${list[0].year}`.trim(),
        txType: list[0].transactionType || 'Bills',
        rowIndices: list.map((r) => r.rowIndex),
        references: list.map((r) => `${r.rfpNo || 'No RFP'} (Row #${r.rowIndex})`),
      });
    }
  }

  // 6. Unregistered / One-Off Accounts (Info-only monitoring — never forces registration)
  const registeredNormKeys = new Set<string>();
  for (const acct of snapshot.masterAccounts || []) {
    for (const raw of [
      acct.currentAccountNo,
      acct.currentAccountNoAlt,
      ...(acct.linkedAccountNos || []),
    ]) {
      const k = normalizeAccountKey(raw || '');
      if (k) registeredNormKeys.add(k);
    }
  }
  const oneOffMap = new Map<string, UnregisteredOneOffItem>();
  for (const s of snapshot.soaAll || []) {
    if (s.isCancelled) continue;
    const k = normalizeAccountKey(s.accountNo);
    if (!k || registeredNormKeys.has(k)) continue;
    const existing = oneOffMap.get(k) || {
      id: `oneoff-${k}`,
      accountNo: s.accountNo,
      biller: s.payee || '—',
      site: s.site || '—',
      developer: s.developer || '—',
      soaCount: 0,
      rfpCount: 0,
      latestPeriod: `${s.month} ${s.year}`.trim(),
    };
    existing.soaCount += 1;
    if (s.payee && existing.biller === '—') existing.biller = s.payee;
    if (s.site && existing.site === '—') existing.site = s.site;
    if (s.developer && existing.developer === '—') existing.developer = s.developer;
    oneOffMap.set(k, existing);
  }
  for (const r of snapshot.rfpAll || []) {
    if (r.isCancelled) continue;
    const k = normalizeAccountKey(r.accountNo);
    if (!k || registeredNormKeys.has(k)) continue;
    const existing = oneOffMap.get(k) || {
      id: `oneoff-${k}`,
      accountNo: r.accountNo,
      biller: r.biller || '—',
      site: r.site || '—',
      developer: r.developer || '—',
      soaCount: 0,
      rfpCount: 0,
      latestPeriod: `${r.month} ${r.year}`.trim(),
    };
    existing.rfpCount += 1;
    oneOffMap.set(k, existing);
  }
  for (const item of oneOffMap.values()) {
    unregisteredOneOffAccounts.push(item);
  }

  const actionableArrearBackfillsCount = soaArrearAdvanceBackfills.filter(
    (it) => !it.isInformational
  ).length;

  const totalActionableIssues =
    actionableArrearBackfillsCount +
    rfpBatchDisparities.length +
    soaOnlineMismatches.length +
    soaRfpMismatches.length +
    orphanedRecords.length +
    duplicateActiveRecords.length;

  return {
    scannedAt: new Date().toISOString(),
    soaArrearAdvanceBackfills,
    rfpBatchDisparities,
    soaOnlineMismatches,
    soaRfpMismatches,
    orphanedRecords,
    duplicateActiveRecords,
    unregisteredOneOffAccounts,
    totalActionableIssues,
  };
}

async function postAppsScriptBatchUpdate(
  dbConfig: DatabaseConfig,
  sheetName: string,
  updates: Array<Record<string, unknown>>,
  summary: string,
  actorUsername: string,
  recordKey: string
): Promise<void> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Data Integrity repairs require Apps Script Bridge mode.');
  }
  const res = await fetch(dbConfig.appsScriptUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'opsBatchUpdateRows',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName,
      updates,
      auditMeta: {
        actorUsername,
        moduleSource: 'Data Integrity Checker',
        actionType: 'UPDATE',
        recordKey,
        summary,
      },
    }),
  });
  const json = await res.json();
  if (!json?.ok) {
    throw new Error(json?.error || `Failed to repair ${sheetName}.`);
  }
}

/**
 * Unifies an RFP batch disparity (e.g., two different RFP Dates on the same RFP No)
 * by updating all outlier rows in RFP_Request to the chosen canonical value.
 */
export async function repairRfpBatchDisparity(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  item: RfpBatchDisparityItem,
  chosenValue: string,
  actorUsername: string
): Promise<void> {
  const headers =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const colName = findLiveHeaderName(headers, item.sheetColumnAliases);
  if (!colName) {
    throw new Error(`Column "${item.fieldLabel}" not found in RFP_Request headers.`);
  }
  const isDateField = item.fieldLabel === 'RFP Date' || item.fieldLabel === 'CV Date';
  const writeValue = isDateField ? formatIsoForSheet(chosenValue) : chosenValue.trim();

  const updates = item.allRowIndices.map((rowIndex) => ({
    rowIndex,
    record: { [colName]: writeValue },
    recordKey: item.rfpNo,
    expectedKeyColumn: 'RFP No',
    expectedKeyValue: item.rfpNo,
    summary: `Unified ${item.fieldLabel} to "${writeValue}" across RFP ${item.rfpNo}`,
  }));

  await postAppsScriptBatchUpdate(
    dbConfig,
    OPERATIONAL_BILLING_TABS.RFP_REQUEST,
    updates,
    `Unified ${item.fieldLabel} to "${writeValue}" on RFP ${item.rfpNo} (${updates.length} rows)`,
    actorUsername,
    item.rfpNo
  );
}

/**
 * Syncs mismatched fields on a single Online_Payment or RFP_Request row directly from its authoritative SOA.
 */
export async function repairCrossSheetMismatch(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  item: CrossSheetMismatchItem,
  actorUsername: string
): Promise<void> {
  const isOp = item.targetSheet === 'Online_Payment';
  const headers = isOp
    ? snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS)
    : snapshot.rfpHeaders.length > 0
    ? snapshot.rfpHeaders
    : Array.from(DEFAULT_RFP_HEADERS);

  const record: Record<string, string> = {};
  for (const d of item.diffs) {
    const colName = findLiveHeaderName(headers, d.sheetAliases);
    if (colName) record[colName] = d.sheetWriteValue;
  }
  if (Object.keys(record).length === 0) {
    throw new Error(`No matching target columns found on ${item.targetSheet}.`);
  }

  await postAppsScriptBatchUpdate(
    dbConfig,
    isOp ? OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT : OPERATIONAL_BILLING_TABS.RFP_REQUEST,
    [
      {
        rowIndex: item.targetRowIndex,
        record,
        recordKey: item.rfpNo || item.soaId,
        expectedKeyColumn: isOp ? 'SOA ID' : 'Request ID',
        expectedKeyValue: item.soaId,
        summary: `Synced ${item.diffs.map((d) => d.fieldLabel).join(', ')} on ${item.targetSheet} Row #${item.targetRowIndex} from SOA ${item.soaId}`,
      },
    ],
    `Synced ${item.targetSheet} Row #${item.targetRowIndex} from authoritative SOA ${item.soaId}`,
    actorUsername,
    item.rfpNo || item.soaId
  );
}

/**
 * Batch-backfills selected SOA rows for Arrears & Advances intake parity:
 * - `positive_arrear_in_total`: sets Total Due = Current Due (excluding positive arrears)
 * - `missing_negative_arrear`: fills blank/zero Arrear with negative credit (Total Due - Current Due)
 * Uses existing `opsBatchUpdateRows` on SOA (no Code.gs changes required).
 */
export async function backfillSoaArrearsAndAdvances(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  items: SoaArrearAdvanceBackfillItem[],
  actorUsername: string
): Promise<{ updatedCount: number }> {
  if (items.length === 0) return { updatedCount: 0 };

  const headers: string[] =
    snapshot.soaHeaders && snapshot.soaHeaders.length > 0
      ? snapshot.soaHeaders
      : Array.from(SOA_SHEET_HEADERS);

  const updates: Array<Record<string, unknown>> = [];
  for (const it of items) {
    const record: Record<string, string> = {};
    const changeSummaries: string[] = [];
    for (const u of it.proposedUpdates) {
      const colName = findLiveHeaderName(headers, u.aliases);
      if (!colName) {
        throw new Error(`Column "${u.field}" not found in SOA headers.`);
      }
      record[colName] = u.value;
      changeSummaries.push(`${u.field}: ${u.fromDisplay} → ${u.toDisplay}`);
    }
    if (Object.keys(record).length === 0) continue;
    updates.push({
      rowIndex: it.rowIndex,
      record,
      recordKey: it.soaId,
      expectedKeyColumn: it.soaId && !it.soaId.startsWith('Row #') ? 'SOA ID' : '',
      expectedKeyValue: it.soaId && !it.soaId.startsWith('Row #') ? it.soaId : '',
      summary: `Backfilled SOA ${it.soaId} (${changeSummaries.join(', ')})`,
    });
  }

  const CHUNK_SIZE = 75;
  for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
    const chunk = updates.slice(i, i + CHUNK_SIZE);
    await postAppsScriptBatchUpdate(
      dbConfig,
      OPERATIONAL_BILLING_TABS.SOA,
      chunk,
      `Backfilled ${chunk.length} SOA row(s) for Arrears & Advances intake parity`,
      actorUsername,
      `SOA-ARREAR-ADV-${chunk.length}`
    );
  }

  return { updatedCount: updates.length };
}

function isOutboundRetiredStatus(status: string): boolean {
  const s = (status || '').trim().toLowerCase();
  return s === 'removed' || s === 'cancelled' || s === 'canceled';
}

function isOutboundPaidOrProcessingStatus(status: string): boolean {
  const s = (status || '').trim().toLowerCase();
  return (
    s.includes('paid') ||
    s.includes('liquidated') ||
    s.includes('rfp') ||
    s.includes('cheque') ||
    s.includes('released') ||
    s.includes('advance')
  );
}

/**
 * On-demand External Outbound (`Request_Status_Feed`) Integrity Scan.
 * Performs 1 single bulk read of `Request_Status_Feed` and compares every row
 * against the live portal's expected payload (`buildExternalOutboundFeedPayload`)
 * so the Bill Submission System never sees a false "Paid" or wrong-month status.
 */
export async function runExternalOutboundIntegrityScan(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot
): Promise<ExternalOutboundIntegrityReport> {
  const readRes = await fetchExternalOutboundRows(dbConfig);
  const expectedPayload = buildExternalOutboundFeedPayload(snapshot);
  const expectedRows = expectedPayload.rows;
  const outboundRows: ExternalOutboundFeedRow[] = readRes.rows || [];

  const outByReqAndRfp = new Map<string, ExternalOutboundFeedRow>();
  const outByReq = new Map<string, ExternalOutboundFeedRow[]>();
  const outByHelperTxAndRfp = new Map<string, ExternalOutboundFeedRow>();
  const outByHelperTx = new Map<string, ExternalOutboundFeedRow[]>();
  const activeByHelperTx = new Map<string, ExternalOutboundFeedRow[]>();

  for (const row of outboundRows) {
    const req = String(row['Request ID'] || '').trim().toLowerCase();
    const helper = String(row.Helper || '').trim().toLowerCase();
    const tx = String(row['Transaction Type'] || 'Bills').trim().toLowerCase();
    const rfp = String(row['RFP Number'] || '').trim().toLowerCase();
    const status = String(row.Status || '').trim();
    const hTx = `${helper}|${tx}`;

    if (req) {
      if (rfp && !outByReqAndRfp.has(`${req}|${rfp}`)) {
        outByReqAndRfp.set(`${req}|${rfp}`, row);
      }
      const list = outByReq.get(req) || [];
      list.push(row);
      outByReq.set(req, list);
    }
    if (helper) {
      if (rfp && !outByHelperTxAndRfp.has(`${hTx}|${rfp}`)) {
        outByHelperTxAndRfp.set(`${hTx}|${rfp}`, row);
      }
      const hList = outByHelperTx.get(hTx) || [];
      hList.push(row);
      outByHelperTx.set(hTx, hList);

      if (!isOutboundRetiredStatus(status)) {
        const actList = activeByHelperTx.get(hTx) || [];
        actList.push(row);
        activeByHelperTx.set(hTx, actList);
      }
    }
  }

  const issues: ExternalOutboundCheckItem[] = [];
  const matchedOutboundRowIndices = new Set<number>();
  const isUpdateOnlyFrozen = Boolean(readRes.freezeState?.frozen);
  let inSyncCount = 0;
  let skippedNewCount = 0;

  // 1. Duplicate active Helpers in Request_Status_Feed (can break XLOOKUP in Submission System)
  activeByHelperTx.forEach((rows, hTx) => {
    if (rows.length < 2) return;
    const sample = rows[0];
    issues.push({
      id: `out-dup-${hTx}`,
      kind: 'duplicate_active_helper',
      severity: 'high',
      requestId: rows.map((r) => String(r['Request ID'] || `Row #${r.rowIndex}`)).join(', '),
      accountNo: String(sample['Account No'] || ''),
      outboundRowIndex: sample.rowIndex,
      outboundSummary: `${rows.length} active rows for ${sample.Month} ${sample.Year} (Rows #${rows.map((r) => r.rowIndex).join(', #')})`,
      expectedSummary: '1 active row per Account + Month + Year + Type',
      reason: `Duplicate active Helper "${sample.Helper}" in Request_Status_Feed — Submission System XLOOKUP may read the wrong status.`,
      changedFields: ['Helper'],
    });
  });

  // 2. Compare every expected live portal row against Request_Status_Feed
  for (let i = 0; i < expectedRows.length; i++) {
    const exp = expectedRows[i];
    const req = String(exp['Request ID'] || '').trim();
    const reqLow = req.toLowerCase();
    const helper = String(exp.Helper || '').trim();
    const helperLow = helper.toLowerCase();
    const tx = String(exp['Transaction Type'] || 'Bills').trim();
    const txLow = tx.toLowerCase();
    const rfp = String(exp['RFP Number'] || '').trim();
    const rfpLow = rfp.toLowerCase();
    const hTx = `${helperLow}|${txLow}`;

    let match: ExternalOutboundFeedRow | undefined;
    if (reqLow && rfpLow) {
      const candidate = outByReqAndRfp.get(`${reqLow}|${rfpLow}`);
      if (candidate && !matchedOutboundRowIndices.has(candidate.rowIndex)) match = candidate;
    }
    if (!match && reqLow) {
      const candidates = outByReq.get(reqLow) || [];
      match =
        candidates.find((c) => !matchedOutboundRowIndices.has(c.rowIndex) && !isOutboundRetiredStatus(String(c.Status || ''))) ||
        candidates.find((c) => !matchedOutboundRowIndices.has(c.rowIndex));
    }
    if (!match && helperLow && rfpLow) {
      const candidate = outByHelperTxAndRfp.get(`${hTx}|${rfpLow}`);
      if (candidate && !matchedOutboundRowIndices.has(candidate.rowIndex)) match = candidate;
    }
    if (!match && helperLow) {
      const candidates = outByHelperTx.get(hTx) || [];
      match =
        candidates.find((c) => !matchedOutboundRowIndices.has(c.rowIndex) && !isOutboundRetiredStatus(String(c.Status || ''))) ||
        candidates.find((c) => !matchedOutboundRowIndices.has(c.rowIndex));
    }

    const expPeriod = `${exp.Month || ''} ${exp.Year || ''}`.trim();
    const expSummary = `${expPeriod} · ${exp.Status || 'Encoded'}${exp['RFP Number'] ? ` · RFP ${exp['RFP Number']}` : ''}${exp['Pay Date'] ? ` · Paid ${exp['Pay Date']}` : ''}`;

    if (!match) {
      if (isOutboundRetiredStatus(String(exp.Status || ''))) {
        inSyncCount++;
        continue;
      }
      if (isUpdateOnlyFrozen) {
        skippedNewCount++;
        continue;
      }
      issues.push({
        id: `out-miss-${reqLow || hTx}-${i}`,
        kind: 'missing_from_outbound',
        severity: 'medium',
        requestId: req || helper,
        accountNo: String(exp['Account No'] || ''),
        outboundSummary: 'Not present in Request_Status_Feed',
        expectedSummary: expSummary,
        reason: 'Live portal request is missing from Request_Status_Feed — Submission System cannot see its current status yet.',
        changedFields: ['Missing Row'],
      });
      continue;
    }

    matchedOutboundRowIndices.add(match.rowIndex);

    const outPeriod = `${match.Month || ''} ${match.Year || ''}`.trim();
    const outStatus = String(match.Status || '').trim();
    const expStatus = String(exp.Status || '').trim();
    const outSummary = `${outPeriod} · ${outStatus || '—'}${match['RFP Number'] ? ` · RFP ${match['RFP Number']}` : ''}${match['Pay Date'] ? ` · Paid ${match['Pay Date']}` : ''}`;

    const changedFields: string[] = [];
    const periodOrAccChanged =
      normVal(String(match.Month || '')) !== normVal(String(exp.Month || '')) ||
      normalizeYearValue(String(match.Year || '')) !== normalizeYearValue(String(exp.Year || '')) ||
      normalizeAccountKey(String(match['Account No'] || '')) !== normalizeAccountKey(String(exp['Account No'] || '')) ||
      normVal(String(match.Helper || '')) !== normVal(helper);

    if (normVal(String(match.Month || '')) !== normVal(String(exp.Month || ''))) changedFields.push('Month');
    if (normalizeYearValue(String(match.Year || '')) !== normalizeYearValue(String(exp.Year || ''))) changedFields.push('Year');
    if (normalizeAccountKey(String(match['Account No'] || '')) !== normalizeAccountKey(String(exp['Account No'] || ''))) changedFields.push('Account No');
    if (normVal(outStatus) !== normVal(expStatus)) changedFields.push('Status');
    if (normVal(String(match['RFP Number'] || '')) !== normVal(rfp)) changedFields.push('RFP Number');
    if (normDateVal(String(match['RFP Date'] || '')) !== normDateVal(String(exp['RFP Date'] || ''))) changedFields.push('RFP Date');
    if (normVal(String(match['CV Number'] || '')) !== normVal(String(exp['CV Number'] || ''))) changedFields.push('CV Number');
    if (normDateVal(String(match['CV Date'] || '')) !== normDateVal(String(exp['CV Date'] || ''))) changedFields.push('CV Date');
    if (normVal(String(match['Pay Type'] || '')) !== normVal(String(exp['Pay Type'] || ''))) changedFields.push('Pay Type');
    if (normDateVal(String(match['Pay Date'] || '')) !== normDateVal(String(exp['Pay Date'] || ''))) changedFields.push('Pay Date');

    if (changedFields.length === 0) {
      inSyncCount++;
      continue;
    }

    const isFalsePaidRisk =
      isOutboundPaidOrProcessingStatus(outStatus) &&
      (isOutboundRetiredStatus(expStatus) || !isOutboundPaidOrProcessingStatus(expStatus));

    if (periodOrAccChanged) {
      issues.push({
        id: `out-period-${match.rowIndex}`,
        kind: 'period_or_account_mismatch',
        severity: 'high',
        requestId: req || String(match['Request ID'] || `Row #${match.rowIndex}`),
        accountNo: String(exp['Account No'] || match['Account No'] || ''),
        outboundRowIndex: match.rowIndex,
        outboundSummary: outSummary,
        expectedSummary: expSummary,
        reason: `Request_Status_Feed shows "${outPeriod}" (Row #${match.rowIndex}), while live portal has "${expPeriod}". Submission System may think ${outPeriod} is already processed.`,
        changedFields,
      });
    } else if (isFalsePaidRisk || normVal(outStatus) !== normVal(expStatus)) {
      issues.push({
        id: `out-status-${match.rowIndex}`,
        kind: 'false_paid_or_stale_status',
        severity: isFalsePaidRisk ? 'high' : 'medium',
        requestId: req || String(match['Request ID'] || `Row #${match.rowIndex}`),
        accountNo: String(exp['Account No'] || match['Account No'] || ''),
        outboundRowIndex: match.rowIndex,
        outboundSummary: outSummary,
        expectedSummary: expSummary,
        reason: isFalsePaidRisk
          ? `HIGH RISK: Request_Status_Feed tells Submission System "${outStatus}", but live portal status is "${expStatus}".`
          : `Status drift: Request_Status_Feed shows "${outStatus || '—'}" vs live portal "${expStatus || '—'}".`,
        changedFields,
      });
    } else {
      issues.push({
        id: `out-meta-${match.rowIndex}`,
        kind: 'metadata_drift',
        severity: 'medium',
        requestId: req || String(match['Request ID'] || `Row #${match.rowIndex}`),
        accountNo: String(exp['Account No'] || match['Account No'] || ''),
        outboundRowIndex: match.rowIndex,
        outboundSummary: outSummary,
        expectedSummary: expSummary,
        reason: `Outbound fields behind live portal (${changedFields.join(', ')}).`,
        changedFields,
      });
    }
  }

  // 3. Remaining unmatched ACTIVE rows in Request_Status_Feed are Ghost rows
  for (const row of outboundRows) {
    if (matchedOutboundRowIndices.has(row.rowIndex)) continue;
    const status = String(row.Status || '').trim();
    if (isOutboundRetiredStatus(status)) continue;
    const outPeriod = `${row.Month || ''} ${row.Year || ''}`.trim();
    issues.push({
      id: `out-ghost-${row.rowIndex}`,
      kind: 'ghost_active_row',
      severity: 'high',
      requestId: String(row['Request ID'] || `Row #${row.rowIndex}`),
      accountNo: String(row['Account No'] || ''),
      outboundRowIndex: row.rowIndex,
      outboundSummary: `${outPeriod} · ${status || 'Active'} (Row #${row.rowIndex})`,
      expectedSummary: 'Should be Retired / Removed',
      reason: `Ghost active row in Request_Status_Feed (no longer exists in live portal). Submission System may falsely treat ${outPeriod} as already processed.`,
      changedFields: ['Status → Removed'],
    });
  }

  issues.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
    return (a.outboundRowIndex ?? 999999) - (b.outboundRowIndex ?? 999999);
  });

  const highRiskCount = issues.filter((it) => it.severity === 'high').length;
  const missingCount = issues.filter((it) => it.kind === 'missing_from_outbound').length;
  const driftCount = issues.length - highRiskCount - missingCount;

  return {
    scannedAt: new Date().toISOString(),
    sheetName: readRes.sheetName,
    spreadsheetId: readRes.spreadsheetId,
    outboundTotalRows: outboundRows.length,
    expectedTotalRows: expectedRows.length,
    highRiskCount,
    missingCount,
    driftCount,
    inSyncCount,
    isUpdateOnlyFrozen,
    freezeState: readRes.freezeState,
    skippedNewCount,
    issues,
  };
}
