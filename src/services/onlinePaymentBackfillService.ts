/**
 * TEMPORARY BACKFILL UTILITY SERVICE
 *
 * Scans historical `Online_Payment` rows that already have an active linked RFP
 * in `RFP_Request` and prepares safe, non-destructive backfill patches for any
 * blank native payment fields (`Payment Date`, `Actual Amount Paid`, `Payment Ref / OR`,
 * `Transaction Fee`, `Transfer Fee`, `Status`, and optionally `Paid By`).
 *
 * Safe to remove once historical Online_Payment rows have been backfilled.
 */

import {
  BillingWorkspaceSnapshot,
  CvOrRecord,
  OPERATIONAL_BILLING_TABS,
  OnlinePaymentOverride,
  OnlinePaymentRecord,
  RfpRecord,
  SoaRecord,
} from '../types/billing';
import {
  buildOnlinePaymentPatchRecord,
  buildRfpCompositeKey,
  isConsolidatedOnlinePaymentStatus,
  isMigratedSoaId,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  isOnlinePaymentRecordPaidOrConsolidated,
  mergeOnlinePaymentHeadersWithNative,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseConsolidatedTargetPeriod,
  parseCoveredPeriodsList,
  parseMoneyNumber,
  parseSheetDateToIso,
  updateOnlinePaymentRecord,
} from './billingService';
import { onlinePeriodSortKey } from '../utils/onlineMultiMonth';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';

export type BackfillDateSource = 'cv_or' | 'rfp_payment_date' | 'rfp_date' | 'none';

export interface OnlinePaymentBackfillCandidate {
  id: string;
  opRow: OnlinePaymentRecord;
  rfpRow: RfpRecord;
  isMigrated: boolean;
  /** Existing values already on Online_Payment (locked — never overwritten) */
  existingPaymentDate: string;
  existingActualAmountPaid: string;
  existingPaymentRef: string;
  existingTransactionFee: string;
  existingTransferFee: string;
  existingPaidBy: string;
  existingStatus: string;
  /** Proposed backfill values for currently blank fields only */
  proposedPaymentDate: string; // YYYY-MM-DD or ''
  paymentDateSource: BackfillDateSource;
  proposedActualAmountPaid: string;
  proposedPaymentRef: string;
  proposedTransactionFee: string;
  proposedTransferFee: string;
  proposedStatus: string;
  /** Helpful diagnostics */
  matchedCvOrCount: number;
  rfpNo: string;
  rfpDate: string;
  cvNumber: string;
  missingPaymentDate: boolean;
  /** True when existing Actual Amount Paid was previously saved with fees included (RFP Principal + Fees) while Fees are also populated */
  hasFeeDoubleCount: boolean;
}

export interface OnlinePaymentBackfillScanReport {
  scannedAt: string;
  totalOnlineRowsWithActiveRfp: number;
  alreadyCompleteCount: number;
  candidates: OnlinePaymentBackfillCandidate[];
  missingPaymentDateCount: number;
  feeDoubleCountCount: number;
  fromCvOrDateCount: number;
  fromRfpPaymentDateCount: number;
  fromRfpDateFallbackCount: number;
}

export interface OnlinePaymentBackfillDraftRow {
  candidate: OnlinePaymentBackfillCandidate;
  paymentDate: string;
  actualAmountPaid: string;
  paymentRef: string;
  includeStatusSync: boolean;
  includeFees: boolean;
}

function isFeeTxType(txType: string | undefined): boolean {
  return /(transaction\s*fee|transfer\s*fee|convenience\s*fee|service\s*fee|bank\s*fee)/i.test(
    txType || ''
  );
}

function hasRfpOrLiquidatedStatus(status: string | undefined): boolean {
  const low = (status || '').trim().toLowerCase();
  return low.includes('rfp created') || low.includes('liquidat') || low.includes('replenish');
}

function makeAcctPeriodKey(accountNo: string, year: string, month: string): string {
  const acct = normalizeAccountKey(accountNo);
  const yr = normalizeYearValue(year);
  const mo = normalizeMonthName(month).trim().toLowerCase();
  if (!acct || !yr || !mo) return '';
  return `${acct}|${yr}|${mo}`;
}

/**
 * Pure, instant client-side scan of `Online_Payment` rows that already have
 * an active (non-cancelled) RFP in `RFP_Request`, identifying any blank native
 * payment columns that can be backfilled from `CV_OR` and `RFP_Request`.
 */
export function scanOnlinePaymentRfpBackfillCandidates(
  snapshot: BillingWorkspaceSnapshot
): OnlinePaymentBackfillScanReport {
  const activeRfps = (snapshot.rfpAll || []).filter((r) => !r.isCancelled && Boolean(r.rfpNo?.trim()));

  const rfpBySoaId = new Map<string, RfpRecord>();
  const rfpByAcctPeriod = new Map<string, RfpRecord[]>();
  const rfpRowsByNo = new Map<string, RfpRecord[]>();

  for (const r of activeRfps) {
    const rfpNoKey = buildRfpCompositeKey(r.developer, r.rfpNo);
    const batchList = rfpRowsByNo.get(rfpNoKey) || [];
    batchList.push(r);
    rfpRowsByNo.set(rfpNoKey, batchList);

    const reqIdKey = (r.requestId || '').trim().toLowerCase();
    if (reqIdKey) {
      const prev = rfpBySoaId.get(reqIdKey);
      if (!prev || (!prev.isOnlineLiquidation && r.isOnlineLiquidation)) {
        rfpBySoaId.set(reqIdKey, r);
      }
    }

    if (!isFeeTxType(r.transactionType)) {
      const apKey = makeAcctPeriodKey(r.accountNo, r.year, r.month);
      if (apKey) {
        const list = rfpByAcctPeriod.get(apKey) || [];
        list.push(r);
        rfpByAcctPeriod.set(apKey, list);
      }
    }
  }

  const cvOrByRfpNo = new Map<string, CvOrRecord[]>();
  for (const cv of snapshot.cvOrAll || []) {
    if (!(cv.rfpNo || '').trim()) continue;
    const key = buildRfpCompositeKey(cv.developer, cv.rfpNo);
    const list = cvOrByRfpNo.get(key) || [];
    list.push(cv);
    cvOrByRfpNo.set(key, list);
  }

  let totalOnlineRowsWithActiveRfp = 0;
  let alreadyCompleteCount = 0;
  let missingPaymentDateCount = 0;
  let feeDoubleCountCount = 0;
  let fromCvOrDateCount = 0;
  let fromRfpPaymentDateCount = 0;
  let fromRfpDateFallbackCount = 0;

  const candidates: OnlinePaymentBackfillCandidate[] = [];

  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const stLow = (op.status || '').trim().toLowerCase();
    if (stLow.includes('consolidated into') || stLow.includes('cancel')) continue;

    // 1. Match active RFP (by SOA ID first, then Account + Year + Month fallback)
    let matchedRfp: RfpRecord | undefined;
    const soaKey = (op.soaId || '').trim().toLowerCase();
    if (soaKey) {
      matchedRfp = rfpBySoaId.get(soaKey);
    }
    if (!matchedRfp) {
      const apKey = makeAcctPeriodKey(op.accountNo, op.year, op.month);
      const list = apKey ? rfpByAcctPeriod.get(apKey) : undefined;
      if (list && list.length > 0) {
        matchedRfp =
          list.find((r) => r.isOnlineLiquidation) ||
          list.find(
            (r) =>
              op.type &&
              r.transactionType.trim().toLowerCase() === op.type.trim().toLowerCase()
          ) ||
          list[0];
      }
    }

    if (!matchedRfp) continue;
    totalOnlineRowsWithActiveRfp++;

    const rfpNoKey = buildRfpCompositeKey(matchedRfp.developer, matchedRfp.rfpNo);
    const siblingRfpRows = rfpRowsByNo.get(rfpNoKey) || [matchedRfp];
    const nonFeeSiblingCount = siblingRfpRows.filter((r) => !isFeeTxType(r.transactionType)).length;
    const opAcctNorm = normalizeAccountKey(op.accountNo);

    // 2. Match CV_OR receipts for this (Developer + RFP No) & account (with developer-less legacy fallback)
    const exactDevCvOrs = cvOrByRfpNo.get(rfpNoKey) || [];
    const legacyNoDevCvOrs = matchedRfp.developer?.trim()
      ? cvOrByRfpNo.get(buildRfpCompositeKey('', matchedRfp.rfpNo)) || []
      : [];
    const allCvOrs =
      legacyNoDevCvOrs.length > 0 ? [...exactDevCvOrs, ...legacyNoDevCvOrs] : exactDevCvOrs;
    const exactAcctCvOrs = opAcctNorm
      ? allCvOrs.filter(
          (cv) => cv.accountNo && normalizeAccountKey(cv.accountNo) === opAcctNorm
        )
      : [];

    let matchedCvOr: CvOrRecord | undefined;
    let isExactAccountCvOr = false;
    if (exactAcctCvOrs.length > 0) {
      isExactAccountCvOr = true;
      matchedCvOr =
        exactAcctCvOrs.find((cv) => Boolean(parseSheetDateToIso(cv.receiptDate) || cv.receiptNo?.trim())) ||
        exactAcctCvOrs[0];
    } else if (allCvOrs.length > 0) {
      const noAcctCvOrs = allCvOrs.filter((cv) => !cv.accountNo?.trim());
      if (nonFeeSiblingCount <= 1) {
        matchedCvOr =
          allCvOrs.find((cv) => Boolean(parseSheetDateToIso(cv.receiptDate) || cv.receiptNo?.trim())) ||
          allCvOrs[0];
      } else if (noAcctCvOrs.length > 0) {
        // Multi-account RFP with legacy account-less CV_OR rows: only share date if all share one date
        const distinctDates = Array.from(
          new Set(
            noAcctCvOrs
              .map((cv) => parseSheetDateToIso(cv.receiptDate))
              .filter(Boolean)
          )
        );
        if (distinctDates.length === 1) {
          matchedCvOr = noAcctCvOrs.find((cv) => parseSheetDateToIso(cv.receiptDate) === distinctDates[0]);
        }
      }
    }

    // 3. Existing values (never overwritten)
    const existingPaymentDate = parseSheetDateToIso(op.paymentDate) || (op.paymentDate || '').trim();
    const existingActualAmountPaid = (op.actualAmountPaid || '').trim();
    const existingPaymentRef = (op.paymentRef || '').trim();
    const existingTransactionFee = (op.transactionFee || '').trim();
    const existingTransferFee = (op.transferFee || '').trim();
    const existingPaidBy = (op.paidBy || '').trim();
    const existingStatus = (op.status || '').trim();

    // 4. Propose backfill values for blank fields only
    let proposedPaymentDate = '';
    let paymentDateSource: BackfillDateSource = 'none';
    if (!existingPaymentDate) {
      const cvDateIso = matchedCvOr ? parseSheetDateToIso(matchedCvOr.receiptDate) : '';
      const rfpPayDateIso = parseSheetDateToIso(matchedRfp.paymentDate);
      const rfpDateIso = parseSheetDateToIso(matchedRfp.rfpDate);
      if (cvDateIso) {
        proposedPaymentDate = cvDateIso;
        paymentDateSource = 'cv_or';
      } else if (rfpPayDateIso) {
        proposedPaymentDate = rfpPayDateIso;
        paymentDateSource = 'rfp_payment_date';
      } else if (rfpDateIso) {
        proposedPaymentDate = rfpDateIso;
        paymentDateSource = 'rfp_date';
      }
    }

    // Compute sibling RFP fees first so Actual Amount Paid stays strictly principal-only (never double-counting fees)
    const siblingTxSum = opAcctNorm
      ? siblingRfpRows
          .filter(
            (r) =>
              normalizeAccountKey(r.accountNo) === opAcctNorm &&
              /transaction\s*fee/i.test(r.transactionType || '')
          )
          .reduce((acc, r) => acc + (parseMoneyNumber(r.rfpAmount) ?? 0), 0)
      : 0;
    const siblingTrSum = opAcctNorm
      ? siblingRfpRows
          .filter(
            (r) =>
              normalizeAccountKey(r.accountNo) === opAcctNorm &&
              /transfer\s*fee/i.test(r.transactionType || '')
          )
          .reduce((acc, r) => acc + (parseMoneyNumber(r.rfpAmount) ?? 0), 0)
      : 0;
    const siblingOtherFeeSum = opAcctNorm
      ? siblingRfpRows
          .filter(
            (r) =>
              r.rowIndex !== matchedRfp.rowIndex &&
              normalizeAccountKey(r.accountNo) === opAcctNorm &&
              isFeeTxType(r.transactionType) &&
              !/transaction\s*fee|transfer\s*fee/i.test(r.transactionType || '')
          )
          .reduce((acc, r) => acc + (parseMoneyNumber(r.rfpAmount) ?? 0), 0)
      : 0;

    // Check whether another Online_Payment row for the same account in this same RFP
    // already carries the Transaction Fee or Transfer Fee (prevents multi-month fee double-counting!)
    const siblingAcctSoaIds = new Set<string>(
      siblingRfpRows
        .filter(
          (r) =>
            !isFeeTxType(r.transactionType) &&
            normalizeAccountKey(r.accountNo) === opAcctNorm &&
            r.requestId
        )
        .map((r) => r.requestId.trim().toLowerCase())
    );
    const anotherSiblingHasTxFee = (snapshot.onlinePaymentRows || []).some(
      (other) =>
        other.rowIndex !== op.rowIndex &&
        !isMovedToChequeStatus(other.status) &&
        normalizeAccountKey(other.accountNo) === opAcctNorm &&
        (siblingAcctSoaIds.has((other.soaId || '').trim().toLowerCase()) ||
          (other.status || '').toLowerCase().includes(matchedRfp.rfpNo.trim().toLowerCase())) &&
        (parseMoneyNumber(other.transactionFee) ?? 0) > 0.005
    );
    const anotherSiblingHasTrFee = (snapshot.onlinePaymentRows || []).some(
      (other) =>
        other.rowIndex !== op.rowIndex &&
        !isMovedToChequeStatus(other.status) &&
        normalizeAccountKey(other.accountNo) === opAcctNorm &&
        (siblingAcctSoaIds.has((other.soaId || '').trim().toLowerCase()) ||
          (other.status || '').toLowerCase().includes(matchedRfp.rfpNo.trim().toLowerCase())) &&
        (parseMoneyNumber(other.transferFee) ?? 0) > 0.005
    );

    let proposedTransactionFee = '';
    if (!existingTransactionFee && siblingTxSum > 0 && !anotherSiblingHasTxFee) {
      proposedTransactionFee = siblingTxSum.toFixed(2);
    }

    let proposedTransferFee = '';
    if (!existingTransferFee && siblingTrSum > 0 && !anotherSiblingHasTrFee) {
      proposedTransferFee = siblingTrSum.toFixed(2);
    }

    const effectiveTxFee = parseMoneyNumber(existingTransactionFee || proposedTransactionFee) ?? 0;
    const effectiveTrFee = parseMoneyNumber(existingTransferFee || proposedTransferFee) ?? 0;
    const effectiveFeeSum = Number((effectiveTxFee + effectiveTrFee).toFixed(2));
    const allSiblingFeeSum = Number((siblingTxSum + siblingTrSum + siblingOtherFeeSum).toFixed(2));

    const rfpAmt = parseMoneyNumber(matchedRfp.rfpAmount);
    const cvAmt = isExactAccountCvOr && matchedCvOr ? parseMoneyNumber(matchedCvOr.amount) : null;
    const opAmt = parseMoneyNumber(op.totalDue) ?? parseMoneyNumber(op.amountBeforeDue);
    const existingActualNum = parseMoneyNumber(existingActualAmountPaid);

    // Detect prior bug where Actual Amount Paid was saved as (RFP Principal + Fees) while Fees are also stored separately
    let hasFeeDoubleCount = false;
    let proposedActualAmountPaid = '';
    if (!existingActualAmountPaid) {
      if (rfpAmt !== null && rfpAmt > 0) {
        // Always prefer matchedRfp.rfpAmount (bill principal) over CV_OR combined receipt amount
        proposedActualAmountPaid = rfpAmt.toFixed(2);
      } else if (cvAmt !== null && cvAmt > 0) {
        const feeDeduct = effectiveFeeSum > 0 ? effectiveFeeSum : allSiblingFeeSum;
        const principalFromCv =
          feeDeduct > 0 && cvAmt > feeDeduct ? cvAmt - feeDeduct : cvAmt;
        proposedActualAmountPaid = principalFromCv.toFixed(2);
      } else if (opAmt !== null && opAmt > 0) {
        proposedActualAmountPaid = opAmt.toFixed(2);
      }
    } else if (
      existingActualNum !== null &&
      rfpAmt !== null &&
      rfpAmt > 0 &&
      effectiveFeeSum > 0 &&
      Math.abs(existingActualNum - (rfpAmt + effectiveFeeSum)) < 0.01
    ) {
      hasFeeDoubleCount = true;
      proposedActualAmountPaid = rfpAmt.toFixed(2);
    }

    let proposedPaymentRef = '';
    if (!existingPaymentRef && matchedCvOr && (isExactAccountCvOr || nonFeeSiblingCount <= 1)) {
      const refCandidate = (matchedCvOr.receiptNo || '').trim();
      if (refCandidate) {
        proposedPaymentRef = refCandidate;
      }
    }

    let proposedStatus = '';
    if (!hasRfpOrLiquidatedStatus(existingStatus)) {
      proposedStatus =
        matchedRfp.isOnlineLiquidation && matchedRfp.cvNumber.trim()
          ? 'Paid & Liquidated'
          : 'RFP Created';
    }

    const missingPaymentDate = !existingPaymentDate;
    const hasAnyProposedBackfill = Boolean(
      proposedPaymentDate ||
        proposedActualAmountPaid ||
        proposedPaymentRef ||
        proposedTransactionFee ||
        proposedTransferFee ||
        proposedStatus ||
        missingPaymentDate ||
        hasFeeDoubleCount
    );

    if (!hasAnyProposedBackfill) {
      alreadyCompleteCount++;
      continue;
    }

    if (missingPaymentDate) missingPaymentDateCount++;
    if (hasFeeDoubleCount) feeDoubleCountCount++;
    if (paymentDateSource === 'cv_or') fromCvOrDateCount++;
    else if (paymentDateSource === 'rfp_payment_date') fromRfpPaymentDateCount++;
    else if (paymentDateSource === 'rfp_date') fromRfpDateFallbackCount++;

    candidates.push({
      id: `backfill:${op.rowIndex}:${op.soaId || op.accountNo}`,
      opRow: op,
      rfpRow: matchedRfp,
      isMigrated: isMigratedSoaId(op.soaId),
      existingPaymentDate,
      existingActualAmountPaid,
      existingPaymentRef,
      existingTransactionFee,
      existingTransferFee,
      existingPaidBy,
      existingStatus,
      proposedPaymentDate,
      paymentDateSource,
      proposedActualAmountPaid,
      proposedPaymentRef,
      proposedTransactionFee,
      proposedTransferFee,
      proposedStatus,
      matchedCvOrCount: isExactAccountCvOr ? exactAcctCvOrs.length : matchedCvOr ? 1 : 0,
      rfpNo: matchedRfp.rfpNo.trim(),
      rfpDate: parseSheetDateToIso(matchedRfp.rfpDate) || matchedRfp.rfpDate || '',
      cvNumber: (matchedRfp.cvNumber || '').trim(),
      missingPaymentDate,
      hasFeeDoubleCount,
    });
  }

  // Sort: fee double-count fixes & missing Payment Date first, then newest RFP date / RFP No
  candidates.sort((a, b) => {
    if (a.hasFeeDoubleCount !== b.hasFeeDoubleCount) {
      return a.hasFeeDoubleCount ? -1 : 1;
    }
    if (a.missingPaymentDate !== b.missingPaymentDate) {
      return a.missingPaymentDate ? -1 : 1;
    }
    const rfpCmp = b.rfpDate.localeCompare(a.rfpDate);
    if (rfpCmp !== 0) return rfpCmp;
    return a.rfpNo.localeCompare(b.rfpNo);
  });

  return {
    scannedAt: new Date().toISOString(),
    totalOnlineRowsWithActiveRfp,
    alreadyCompleteCount,
    candidates,
    missingPaymentDateCount,
    feeDoubleCountCount,
    fromCvOrDateCount,
    fromRfpPaymentDateCount,
    fromRfpDateFallbackCount,
  };
}

/**
 * Applies selected backfill drafts to `Online_Payment` in chunked batches.
 * Auto-syncs any missing native columns (`Payment Date`, `Actual Amount Paid`, etc.)
 * via `headers: mergeOnlinePaymentHeadersWithNative(...)` — no Code.gs changes required.
 */
export async function applyOnlinePaymentRfpBackfill(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  draftRows: OnlinePaymentBackfillDraftRow[],
  actorUsername: string,
  options?: {
    fillBlankPaidBy?: boolean;
    onProgress?: (completed: number, total: number) => void;
  }
): Promise<{ updatedCount: number; skippedCount: number }> {
  const opHeadersWithNative = mergeOnlinePaymentHeadersWithNative(snapshot.onlinePaymentHeaders);
  const preparedUpdates: Array<{
    opRow: OnlinePaymentRecord;
    override: OnlinePaymentOverride;
    patch: Record<string, string | number>;
    summary: string;
  }> = [];

  for (const draft of draftRows) {
    const c = draft.candidate;
    const override: OnlinePaymentOverride = {};
    const changedLabels: string[] = [];

    if (!c.existingPaymentDate && draft.paymentDate.trim()) {
      override.paymentDate = draft.paymentDate.trim();
      changedLabels.push(`Payment Date=${draft.paymentDate.trim()}`);
    }
    if ((!c.existingActualAmountPaid || c.hasFeeDoubleCount) && draft.actualAmountPaid.trim()) {
      override.actualAmountPaid = draft.actualAmountPaid.trim();
      changedLabels.push(
        c.hasFeeDoubleCount
          ? `Fixed Actual Paid (excl. fee): ${c.existingActualAmountPaid} → ${draft.actualAmountPaid.trim()}`
          : `Actual Paid=${draft.actualAmountPaid.trim()}`
      );
    }
    if (!c.existingPaymentRef && draft.paymentRef.trim()) {
      override.paymentRef = draft.paymentRef.trim();
      changedLabels.push(`Ref=${draft.paymentRef.trim()}`);
    }
    if (draft.includeFees) {
      if (!c.existingTransactionFee && c.proposedTransactionFee) {
        override.transactionFee = c.proposedTransactionFee;
        changedLabels.push(`TxFee=${c.proposedTransactionFee}`);
      }
      if (!c.existingTransferFee && c.proposedTransferFee) {
        override.transferFee = c.proposedTransferFee;
        changedLabels.push(`TrFee=${c.proposedTransferFee}`);
      }
    }
    if (draft.includeStatusSync && c.proposedStatus) {
      override.status = c.proposedStatus;
      changedLabels.push(`Status=${c.proposedStatus}`);
    }
    if (options?.fillBlankPaidBy && !c.existingPaidBy && actorUsername.trim()) {
      override.paidBy = actorUsername.trim();
      changedLabels.push(`Paid By=${actorUsername.trim()}`);
    }

    if (changedLabels.length === 0) continue;

    const patch = buildOnlinePaymentPatchRecord(override, opHeadersWithNative);
    if (Object.keys(patch).length === 0) continue;

    preparedUpdates.push({
      opRow: c.opRow,
      override,
      patch,
      summary: `Backfilled Online_Payment ${c.opRow.soaId || c.opRow.accountNo} (RFP ${c.rfpNo}): ${changedLabels.join(', ')}`,
    });
  }

  const skippedCount = draftRows.length - preparedUpdates.length;
  if (preparedUpdates.length === 0) {
    return { updatedCount: 0, skippedCount };
  }

  const total = preparedUpdates.length;

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const CHUNK_SIZE = 75;
    let completed = 0;

    for (let i = 0; i < preparedUpdates.length; i += CHUNK_SIZE) {
      const chunk = preparedUpdates.slice(i, i + CHUNK_SIZE);
      const res = await fetch(dbConfig.appsScriptUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'opsBatchUpdateRows',
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headers: opHeadersWithNative,
          updates: chunk.map((item) => ({
            rowIndex: item.opRow.rowIndex,
            record: item.patch,
            recordKey: item.opRow.soaId || item.opRow.accountNo,
            expectedKeyColumn: item.opRow.soaId ? 'SOA ID' : '',
            expectedKeyValue: item.opRow.soaId || '',
            summary: item.summary,
          })),
          auditMeta: {
            actorUsername,
            moduleSource: 'Online Payment RFP Backfill (Temp)',
            actionType: 'UPDATE',
            recordKey: `BACKFILL-${chunk.length}`,
            summary: `Backfilled ${chunk.length} historical Online_Payment row(s) with existing RFPs`,
          },
        }),
      });
      const json = await res.json();
      if (!json?.ok) {
        throw new Error(json?.error || 'Failed to backfill Online_Payment rows.');
      }
      completed += chunk.length;
      options?.onProgress?.(completed, total);
    }

    return { updatedCount: completed, skippedCount };
  }

  // OAuth fallback
  let completed = 0;
  for (const item of preparedUpdates) {
    await updateOnlinePaymentRecord(
      dbConfig,
      item.opRow,
      item.override,
      opHeadersWithNative,
      DEFAULT_OPERATIONAL_SPREADSHEET_ID
    );
    completed++;
    options?.onProgress?.(completed, total);
  }

  return { updatedCount: completed, skippedCount };
}

/* ======================= STACKED / CONSOLIDATED ONLINE BACKFILL ======================= */

export type StackedOnlineBackfillMatchKind =
  | 'legacy_consolidated_upgrade'
  | 'covered_periods_untagged'
  | 'older_pending_under_paid_latest';

export type StackedOnlineArrearsHint =
  | 'exact_arrear'
  | 'paid_includes_older'
  | 'has_arrear'
  | 'none';

export type StackedParentLifecycleTier = 'Paid Online' | 'RFP Created' | 'Paid & Liquidated';

export interface StackedOnlineBackfillCandidate {
  id: string;
  childOp: OnlinePaymentRecord;
  parentOp: OnlinePaymentRecord;
  matchKind: StackedOnlineBackfillMatchKind;
  confidence: 'high' | 'review';
  parentTier: StackedParentLifecycleTier;
  parentPeriodLabel: string;
  parentRfpNo: string;
  parentCvNumber: string;
  existingStatus: string;
  proposedStatus: string;
  existingPaymentDate: string;
  proposedPaymentDate: string;
  existingSourceFund: string;
  proposedSourceFund: string;
  existingPaymentRef: string;
  proposedPaymentRef: string;
  existingPaidBy: string;
  proposedPaidBy: string;
  /** True when the parent row's CoveredPeriods cell is missing this child's Month Year */
  parentNeedsCoveredPeriodAdd: boolean;
  /** True when child and parent are linked via an Alt Account Number rather than identical Account No */
  isEquivalentAccountLink: boolean;
  /** Helpful financial diagnostics for reviewable older pending rows */
  childTotalDue: number;
  parentActualPaid: number | null;
  parentTotalDue: number;
  parentEncodedArrear: number;
  arrearsHint: StackedOnlineArrearsHint;
}

export interface StackedOnlineBackfillScanReport {
  scannedAt: string;
  totalPaidParents: number;
  alreadySyncedCount: number;
  candidates: StackedOnlineBackfillCandidate[];
  highConfidenceCount: number;
  legacyUpgradeCount: number;
  coveredPeriodsUntaggedCount: number;
  olderPendingReviewCount: number;
  arrearsMatchedReviewCount: number;
}

function getCanonicalEquivAccountGroupKey(
  accountNo: string,
  accountEquivalenceMap?: Map<string, Set<string>>
): string {
  const norm = normalizeAccountKey(accountNo);
  if (!norm) return '';
  const equiv = accountEquivalenceMap?.get(norm);
  if (!equiv || equiv.size <= 1) return norm;
  return Array.from(equiv).sort()[0] || norm;
}

function resolveOnlineRowSourceFund(row: OnlinePaymentRecord): string {
  return (
    (row.sourceFund || '').trim() ||
    (row.cells?.['Source Fund'] || '').trim() ||
    (row.cells?.['Channel / Source Fund'] || '').trim() ||
    (row.cells?.['Payment Channel'] || '').trim()
  );
}

function makeNormPeriodKey(year: string, month: string): string {
  const yr = normalizeYearValue(year);
  const mo = normalizeMonthName(month).trim().toLowerCase();
  if (!yr || !mo) return '';
  return `${yr}|${mo}`;
}

function formatNormPeriodLabel(month: string, year: string): string {
  const mo = normalizeMonthName(month).trim();
  const yr = normalizeYearValue(year).trim();
  return `${mo} ${yr}`.trim();
}

/**
 * Pure client-side scan of `Online_Payment` for historical stacked / multi-month rows:
 *  1. `legacy_consolidated_upgrade` (high confidence): already tagged `"Consolidated into ..."`
 *     or `"Paid Online (Consolidated into ...)"`, needs status upgrade to match parent's current tier
 *     (`Paid Online` / `RFP Created` / `Paid & Liquidated`) or missing payment metadata
 *     (`Payment Date`, `Source Fund`, `Payment Ref / OR`, `Paid By`) or parent `CoveredPeriods` sync.
 *  2. `covered_periods_untagged` (high confidence): currently unpaid/queued row whose `(month, year)`
 *     is explicitly listed in a newer paid parent's `CoveredPeriods` column.
 *  3. `older_pending_under_paid_latest` (review): older unpaid/queued row on the same/equivalent account
 *     that sits under a newer paid/RFP/liquidated `Online_Payment` row without `CoveredPeriods` recorded yet.
 */
export function scanStackedOnlineBackfillCandidates(
  snapshot: BillingWorkspaceSnapshot
): StackedOnlineBackfillScanReport {
  const equivMap = snapshot.accountEquivalenceMap;

  // 1. Index active RFPs by SOA ID & canonical-account + period
  const activeRfps = (snapshot.rfpAll || []).filter(
    (r) => !r.isCancelled && Boolean(r.rfpNo?.trim())
  );
  const rfpBySoaId = new Map<string, RfpRecord>();
  const rfpByGroupPeriod = new Map<string, RfpRecord[]>();

  for (const r of activeRfps) {
    const reqKey = (r.requestId || '').trim().toLowerCase();
    if (reqKey) {
      const prev = rfpBySoaId.get(reqKey);
      if (!prev || (!prev.isOnlineLiquidation && r.isOnlineLiquidation)) {
        rfpBySoaId.set(reqKey, r);
      }
    }
    if (!isFeeTxType(r.transactionType)) {
      const grp = getCanonicalEquivAccountGroupKey(r.accountNo, equivMap);
      const pKey = makeNormPeriodKey(r.year, r.month);
      if (grp && pKey) {
        const gpKey = `${grp}|${pKey}`;
        const list = rfpByGroupPeriod.get(gpKey) || [];
        list.push(r);
        rfpByGroupPeriod.set(gpKey, list);
      }
    }
  }

  const findDirectActiveRfp = (op: OnlinePaymentRecord): RfpRecord | undefined => {
    const soaKey = (op.soaId || '').trim().toLowerCase();
    if (soaKey) {
      const byId = rfpBySoaId.get(soaKey);
      if (byId) return byId;
    }
    const grp = getCanonicalEquivAccountGroupKey(op.accountNo, equivMap);
    const pKey = makeNormPeriodKey(op.year, op.month);
    if (!grp || !pKey) return undefined;
    const list = rfpByGroupPeriod.get(`${grp}|${pKey}`);
    if (!list || list.length === 0) return undefined;
    return list.find((r) => r.isOnlineLiquidation) || list[0];
  };

  // 2. Index SOA records so we can inspect parent SOA Arrear & Current Due diagnostics
  const soaById = new Map<string, SoaRecord>();
  const soaByGroupPeriod = new Map<string, SoaRecord>();
  for (const s of snapshot.soaAll || []) {
    if (s.isCancelled) continue;
    const sid = (s.soaId || '').trim().toLowerCase();
    if (sid && !soaById.has(sid)) soaById.set(sid, s);
    const grp = getCanonicalEquivAccountGroupKey(s.accountNo, equivMap);
    const pKey = makeNormPeriodKey(s.year, s.month);
    if (grp && pKey && !soaByGroupPeriod.has(`${grp}|${pKey}`)) {
      soaByGroupPeriod.set(`${grp}|${pKey}`, s);
    }
  }

  const findSoaForOp = (op: OnlinePaymentRecord): SoaRecord | undefined => {
    const sid = (op.soaId || '').trim().toLowerCase();
    if (sid && soaById.has(sid)) return soaById.get(sid);
    const grp = getCanonicalEquivAccountGroupKey(op.accountNo, equivMap);
    const pKey = makeNormPeriodKey(op.year, op.month);
    return grp && pKey ? soaByGroupPeriod.get(`${grp}|${pKey}`) : undefined;
  };

  // 3. Group active Online_Payment rows by canonical equivalent account key
  const rowsByGroup = new Map<string, OnlinePaymentRecord[]>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const stLow = (op.status || '').trim().toLowerCase();
    if (stLow.includes('cancel')) continue;
    const grp = getCanonicalEquivAccountGroupKey(op.accountNo, equivMap);
    if (!grp) continue;
    const list = rowsByGroup.get(grp) || [];
    list.push(op);
    rowsByGroup.set(grp, list);
  }

  interface PaidParentMeta {
    op: OnlinePaymentRecord;
    rfp?: RfpRecord;
    soa?: SoaRecord;
    periodKey: number;
    normPeriodKey: string;
    periodLabel: string;
    tier: StackedParentLifecycleTier;
    coveredSet: Set<string>;
    paymentDate: string;
    sourceFund: string;
    paymentRef: string;
    paidBy: string;
    actualPaid: number | null;
    totalDue: number;
    encodedArrear: number;
    currentDue: number;
  }

  let totalPaidParents = 0;
  let alreadySyncedCount = 0;
  let highConfidenceCount = 0;
  let legacyUpgradeCount = 0;
  let coveredPeriodsUntaggedCount = 0;
  let olderPendingReviewCount = 0;
  let arrearsMatchedReviewCount = 0;
  const candidates: StackedOnlineBackfillCandidate[] = [];

  for (const groupRows of rowsByGroup.values()) {
    if (groupRows.length < 2) continue;

    // Identify paid/settled parent rows in this account group
    const parents: PaidParentMeta[] = [];
    for (const op of groupRows) {
      if (isConsolidatedOnlinePaymentStatus(op.status)) continue;
      const matchedRfp = findDirectActiveRfp(op);
      const isPaid = isOnlinePaymentRecordPaid(op) || Boolean(matchedRfp);
      if (!isPaid) continue;
      const periodKey = onlinePeriodSortKey(op.year, op.month);
      const normPeriodKey = makeNormPeriodKey(op.year, op.month);
      const periodLabel = formatNormPeriodLabel(op.month, op.year);
      if (!periodKey || !normPeriodKey || !periodLabel) continue;

      const stLow = (op.status || '').trim().toLowerCase();
      const rfpStatusLow = (matchedRfp?.rfpStatus || '').trim().toLowerCase();
      let tier: StackedParentLifecycleTier = 'Paid Online';
      if (
        stLow.includes('liquidat') ||
        Boolean(matchedRfp?.cvNumber?.trim()) ||
        rfpStatusLow.includes('liquidat')
      ) {
        tier = 'Paid & Liquidated';
      } else if (stLow.includes('rfp created') || Boolean(matchedRfp)) {
        tier = 'RFP Created';
      }

      const soa = findSoaForOp(op);
      const totalDue = parseMoneyNumber(op.totalDue) ?? parseMoneyNumber(soa?.totalDue) ?? 0;
      const encodedArrear = parseMoneyNumber(soa?.arrear) ?? 0;
      const parsedCurr = parseMoneyNumber(soa?.currentDue);
      const currentDue =
        parsedCurr !== null && parsedCurr >= 0
          ? parsedCurr
          : Math.max(0, Number((totalDue - encodedArrear).toFixed(2)));
      const actualPaid = parseMoneyNumber(op.actualAmountPaid);

      const coveredSet = new Set(
        parseCoveredPeriodsList(op.cells?.CoveredPeriods).map(
          (p) => `${p.year}|${p.month.toLowerCase()}`
        )
      );

      parents.push({
        op,
        rfp: matchedRfp,
        soa,
        periodKey,
        normPeriodKey,
        periodLabel,
        tier,
        coveredSet,
        paymentDate: parseSheetDateToIso(op.paymentDate) || (op.paymentDate || '').trim(),
        sourceFund: resolveOnlineRowSourceFund(op),
        paymentRef: (op.paymentRef || '').trim(),
        paidBy: (op.paidBy || '').trim(),
        actualPaid,
        totalDue: Number(totalDue.toFixed(2)),
        encodedArrear: Number(encodedArrear.toFixed(2)),
        currentDue: Number(currentDue.toFixed(2)),
      });
    }

    if (parents.length === 0) continue;
    totalPaidParents += parents.length;
    parents.sort((a, b) => a.periodKey - b.periodKey || a.op.rowIndex - b.op.rowIndex);
    const parentRowSet = new Set(parents.map((p) => p.op.rowIndex));

    // Precompute older unpaid rows for sum-matching arrears diagnostics
    const unpaidRows = groupRows.filter(
      (r) =>
        !parentRowSet.has(r.rowIndex) &&
        !isConsolidatedOnlinePaymentStatus(r.status) &&
        !isOnlinePaymentRecordPaidOrConsolidated(r) &&
        !findDirectActiveRfp(r)
    );

    const buildCandidate = (
      child: OnlinePaymentRecord,
      parent: PaidParentMeta,
      matchKind: StackedOnlineBackfillMatchKind
    ): StackedOnlineBackfillCandidate | null => {
      const existingStatus = (child.status || '').trim();
      const proposedStatus = `${parent.tier} (Consolidated into ${parent.periodLabel})`;
      const existingPaymentDate =
        parseSheetDateToIso(child.paymentDate) || (child.paymentDate || '').trim();
      const existingSourceFund = resolveOnlineRowSourceFund(child);
      const existingPaymentRef = (child.paymentRef || '').trim();
      const existingPaidBy = (child.paidBy || '').trim();

      const proposedPaymentDate = !existingPaymentDate && parent.paymentDate ? parent.paymentDate : '';
      const proposedSourceFund = !existingSourceFund && parent.sourceFund ? parent.sourceFund : '';
      const proposedPaymentRef = !existingPaymentRef && parent.paymentRef ? parent.paymentRef : '';
      const proposedPaidBy = !existingPaidBy && parent.paidBy ? parent.paidBy : '';

      const childNormPeriodKey = makeNormPeriodKey(child.year, child.month);
      const parentNeedsCoveredPeriodAdd = Boolean(
        childNormPeriodKey && !parent.coveredSet.has(childNormPeriodKey)
      );

      const needsStatusChange = existingStatus !== proposedStatus;
      const needsAnyMetadata = Boolean(
        proposedPaymentDate || proposedSourceFund || proposedPaymentRef || proposedPaidBy
      );

      if (!needsStatusChange && !needsAnyMetadata && !parentNeedsCoveredPeriodAdd) {
        alreadySyncedCount++;
        return null;
      }

      const childSoa = findSoaForOp(child);
      const childTotalDue = Number(
        (parseMoneyNumber(child.totalDue) ?? parseMoneyNumber(childSoa?.totalDue) ?? 0).toFixed(2)
      );

      // Compute arrears / paid match hint for older pending rows
      let arrearsHint: StackedOnlineArrearsHint = 'none';
      const olderPendingBeforeParentSum = Number(
        unpaidRows
          .filter((u) => onlinePeriodSortKey(u.year, u.month) < parent.periodKey)
          .reduce((acc, u) => acc + (parseMoneyNumber(u.totalDue) ?? 0), 0)
          .toFixed(2)
      );

      if (parent.encodedArrear > 0.01) {
        const matchesChild =
          childTotalDue > 0 && Math.abs(parent.encodedArrear - childTotalDue) <= 1.0;
        const matchesSum =
          olderPendingBeforeParentSum > 0 &&
          Math.abs(parent.encodedArrear - olderPendingBeforeParentSum) <= 1.0;
        if (matchesChild || matchesSum) {
          arrearsHint = 'exact_arrear';
        } else {
          arrearsHint = 'has_arrear';
        }
      }

      if (
        arrearsHint !== 'exact_arrear' &&
        parent.actualPaid !== null &&
        parent.actualPaid > parent.currentDue + 0.01 &&
        parent.currentDue > 0
      ) {
        const paidExcess = Number((parent.actualPaid - parent.currentDue).toFixed(2));
        const matchesChild = childTotalDue > 0 && Math.abs(paidExcess - childTotalDue) <= 1.0;
        const matchesSum =
          olderPendingBeforeParentSum > 0 &&
          Math.abs(paidExcess - olderPendingBeforeParentSum) <= 1.0;
        if (matchesChild || matchesSum) {
          arrearsHint = 'paid_includes_older';
        }
      }

      const isEquivalentAccountLink =
        normalizeAccountKey(child.accountNo) !== normalizeAccountKey(parent.op.accountNo);

      return {
        id: `stacked:${child.rowIndex}:${child.soaId || child.accountNo}->${parent.op.rowIndex}`,
        childOp: child,
        parentOp: parent.op,
        matchKind,
        confidence: matchKind === 'older_pending_under_paid_latest' ? 'review' : 'high',
        parentTier: parent.tier,
        parentPeriodLabel: parent.periodLabel,
        parentRfpNo: (parent.rfp?.rfpNo || '').trim(),
        parentCvNumber: (parent.rfp?.cvNumber || '').trim(),
        existingStatus,
        proposedStatus,
        existingPaymentDate,
        proposedPaymentDate,
        existingSourceFund,
        proposedSourceFund,
        existingPaymentRef,
        proposedPaymentRef,
        existingPaidBy,
        proposedPaidBy,
        parentNeedsCoveredPeriodAdd,
        isEquivalentAccountLink,
        childTotalDue,
        parentActualPaid: parent.actualPaid,
        parentTotalDue: parent.totalDue,
        parentEncodedArrear: parent.encodedArrear,
        arrearsHint,
      };
    };

    for (const child of groupRows) {
      if (parentRowSet.has(child.rowIndex)) continue;
      // Never consolidate a row that has its own direct active RFP
      if (findDirectActiveRfp(child)) continue;

      const childPeriodKey = onlinePeriodSortKey(child.year, child.month);
      const childNormPeriodKey = makeNormPeriodKey(child.year, child.month);

      // CASE A: Already tagged Consolidated (legacy or earlier tier) -> upgrade status / backfill metadata
      if (isConsolidatedOnlinePaymentStatus(child.status)) {
        const target = parseConsolidatedTargetPeriod(child.status);
        let matchedParent: PaidParentMeta | undefined;
        if (target) {
          const targetNormKey = makeNormPeriodKey(target.year, target.month);
          matchedParent = parents.find((p) => p.normPeriodKey === targetNormKey);
        }
        if (!matchedParent && childNormPeriodKey) {
          matchedParent = parents.find((p) => p.coveredSet.has(childNormPeriodKey));
        }
        if (!matchedParent && childPeriodKey > 0) {
          const newerParents = parents.filter((p) => p.periodKey > childPeriodKey);
          matchedParent = newerParents[newerParents.length - 1];
        }
        if (!matchedParent) continue;

        const cand = buildCandidate(child, matchedParent, 'legacy_consolidated_upgrade');
        if (cand) {
          candidates.push(cand);
          highConfidenceCount++;
          legacyUpgradeCount++;
        }
        continue;
      }

      // Skip rows that are independently paid (not consolidated)
      if (isOnlinePaymentRecordPaid(child)) continue;
      if (!childPeriodKey || !childNormPeriodKey) continue;

      const newerParents = parents.filter((p) => p.periodKey > childPeriodKey);
      if (newerParents.length === 0) continue;

      // CASE B: Newer paid parent explicitly lists this older month in CoveredPeriods
      const coveredParent = newerParents.find((p) => p.coveredSet.has(childNormPeriodKey));
      if (coveredParent) {
        const cand = buildCandidate(child, coveredParent, 'covered_periods_untagged');
        if (cand) {
          candidates.push(cand);
          highConfidenceCount++;
          coveredPeriodsUntaggedCount++;
        }
        continue;
      }

      // CASE C: Older pending/queued row sitting under a newer paid parent without CoveredPeriods
      // Prefer a newer parent whose encoded Arrear or excess Actual Paid matches this child,
      // otherwise anchor to the latest paid parent (matching Online Desk's stack-to-latest rule).
      const childDue = parseMoneyNumber(child.totalDue) ?? 0;
      const bestParent =
        newerParents.find(
          (p) =>
            childDue > 0 &&
            ((p.encodedArrear > 0.01 && Math.abs(p.encodedArrear - childDue) <= 1.0) ||
              (p.actualPaid !== null &&
                p.currentDue > 0 &&
                Math.abs(p.actualPaid - p.currentDue - childDue) <= 1.0))
        ) || newerParents[newerParents.length - 1];

      const cand = buildCandidate(child, bestParent, 'older_pending_under_paid_latest');
      if (cand) {
        candidates.push(cand);
        olderPendingReviewCount++;
        if (cand.arrearsHint === 'exact_arrear' || cand.arrearsHint === 'paid_includes_older') {
          arrearsMatchedReviewCount++;
        }
      }
    }
  }

  // Sort: High confidence first (legacy upgrades, covered periods), then arrears-matched review rows, then others
  const rankCandidate = (c: StackedOnlineBackfillCandidate): number => {
    if (c.matchKind === 'covered_periods_untagged') return 0;
    if (c.matchKind === 'legacy_consolidated_upgrade') return 1;
    if (c.arrearsHint === 'exact_arrear' || c.arrearsHint === 'paid_includes_older') return 2;
    if (c.arrearsHint === 'has_arrear') return 3;
    return 4;
  };

  candidates.sort((a, b) => {
    const rDiff = rankCandidate(a) - rankCandidate(b);
    if (rDiff !== 0) return rDiff;
    const acctCmp = a.childOp.accountNo.localeCompare(b.childOp.accountNo);
    if (acctCmp !== 0) return acctCmp;
    return (
      onlinePeriodSortKey(a.childOp.year, a.childOp.month) -
      onlinePeriodSortKey(b.childOp.year, b.childOp.month)
    );
  });

  return {
    scannedAt: new Date().toISOString(),
    totalPaidParents,
    alreadySyncedCount,
    candidates,
    highConfidenceCount,
    legacyUpgradeCount,
    coveredPeriodsUntaggedCount,
    olderPendingReviewCount,
    arrearsMatchedReviewCount,
  };
}

/**
 * Applies selected stacked/consolidated backfill candidates to `Online_Payment` in chunked batches.
 * - Updates older stacked rows' `Status` to `<Parent Tier> (Consolidated into <Parent Month Year>)`
 *   and fills ONLY blank `Payment Date`, `Source Fund`, `Payment Ref / OR`, `Paid By` from the parent.
 * - Never writes `Actual Amount Paid`, `Transaction Fee`, or `Transfer Fee` on consolidated child rows
 *   (preventing any double-counting in totals/RFPs).
 * - Optionally appends newly linked older periods onto the parent row's `CoveredPeriods` column.
 */
export async function applyStackedOnlineBackfill(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  selectedCandidates: StackedOnlineBackfillCandidate[],
  actorUsername: string,
  options?: {
    syncParentCoveredPeriods?: boolean;
    onProgress?: (completed: number, total: number) => void;
  }
): Promise<{ updatedChildCount: number; updatedParentCount: number; skippedCount: number }> {
  const syncParents = options?.syncParentCoveredPeriods !== false;
  const opHeadersWithNative = mergeOnlinePaymentHeadersWithNative(snapshot.onlinePaymentHeaders);

  const preparedUpdates: Array<{
    opRow: OnlinePaymentRecord;
    override: OnlinePaymentOverride;
    patch: Record<string, string | number>;
    summary: string;
    isParentSync: boolean;
  }> = [];

  // Track newly linked periods per parent row so we can merge Parent.CoveredPeriods once cleanly
  const parentPeriodsMap = new Map<
    number,
    { parentOp: OnlinePaymentRecord; addedPeriods: Array<{ month: string; year: string }> }
  >();

  let childUpdateCount = 0;

  for (const c of selectedCandidates) {
    const override: OnlinePaymentOverride = {};
    const changedLabels: string[] = [];

    if (c.existingStatus !== c.proposedStatus) {
      override.status = c.proposedStatus;
      changedLabels.push(`Status=${c.proposedStatus}`);
    }
    if (!c.existingPaymentDate && c.proposedPaymentDate) {
      override.paymentDate = c.proposedPaymentDate;
      changedLabels.push(`Payment Date=${c.proposedPaymentDate}`);
    }
    if (!c.existingSourceFund && c.proposedSourceFund) {
      override.sourceFund = c.proposedSourceFund;
      changedLabels.push(`Source Fund=${c.proposedSourceFund}`);
    }
    if (!c.existingPaymentRef && c.proposedPaymentRef) {
      override.paymentRef = c.proposedPaymentRef;
      changedLabels.push(`Ref=${c.proposedPaymentRef}`);
    }
    if (!c.existingPaidBy && c.proposedPaidBy) {
      override.paidBy = c.proposedPaidBy;
      changedLabels.push(`Paid By=${c.proposedPaidBy}`);
    }

    if (changedLabels.length > 0) {
      const patch = buildOnlinePaymentPatchRecord(override, opHeadersWithNative);
      if (Object.keys(patch).length > 0) {
        preparedUpdates.push({
          opRow: c.childOp,
          override,
          patch,
          summary: `Stacked backfill ${c.childOp.soaId || c.childOp.accountNo} (${c.childOp.month} ${c.childOp.year} → ${c.parentPeriodLabel}): ${changedLabels.join(', ')}`,
          isParentSync: false,
        });
        childUpdateCount++;
      }
    }

    if (syncParents && c.parentNeedsCoveredPeriodAdd) {
      const entry = parentPeriodsMap.get(c.parentOp.rowIndex) || {
        parentOp: c.parentOp,
        addedPeriods: [],
      };
      entry.addedPeriods.push({
        month: normalizeMonthName(c.childOp.month),
        year: normalizeYearValue(c.childOp.year),
      });
      parentPeriodsMap.set(c.parentOp.rowIndex, entry);
    }
  }

  let parentUpdateCount = 0;
  if (syncParents) {
    for (const { parentOp, addedPeriods } of parentPeriodsMap.values()) {
      const existingList = parseCoveredPeriodsList(parentOp.cells?.CoveredPeriods);
      const mergedMap = new Map<string, { month: string; year: string }>();

      const addItem = (month: string, year: string) => {
        const mo = normalizeMonthName(month);
        const yr = normalizeYearValue(year);
        if (!mo || !yr) return;
        const k = `${yr}|${mo.toLowerCase()}`;
        if (!mergedMap.has(k)) mergedMap.set(k, { month: mo, year: yr });
      };

      for (const p of existingList) addItem(p.month, p.year);
      for (const p of addedPeriods) addItem(p.month, p.year);
      addItem(parentOp.month, parentOp.year);

      const sortedLabels = Array.from(mergedMap.values())
        .sort((a, b) => onlinePeriodSortKey(a.year, a.month) - onlinePeriodSortKey(b.year, b.month))
        .map((p) => `${p.month} ${p.year}`);

      const newCoveredStr = sortedLabels.join(', ');
      const curCoveredStr = (parentOp.cells?.CoveredPeriods || '').trim();
      if (newCoveredStr && newCoveredStr !== curCoveredStr) {
        const override: OnlinePaymentOverride = { coveredPeriods: sortedLabels };
        const patch = buildOnlinePaymentPatchRecord(override, opHeadersWithNative);
        if (Object.keys(patch).length > 0) {
          preparedUpdates.push({
            opRow: parentOp,
            override,
            patch,
            summary: `Synced CoveredPeriods on parent ${parentOp.soaId || parentOp.accountNo} (${parentOp.month} ${parentOp.year}): ${newCoveredStr}`,
            isParentSync: true,
          });
          parentUpdateCount++;
        }
      }
    }
  }

  const skippedCount = Math.max(0, selectedCandidates.length - childUpdateCount);
  if (preparedUpdates.length === 0) {
    return { updatedChildCount: 0, updatedParentCount: 0, skippedCount };
  }

  const total = preparedUpdates.length;

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const CHUNK_SIZE = 75;
    let completed = 0;

    for (let i = 0; i < preparedUpdates.length; i += CHUNK_SIZE) {
      const chunk = preparedUpdates.slice(i, i + CHUNK_SIZE);
      const res = await fetch(dbConfig.appsScriptUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'opsBatchUpdateRows',
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headers: opHeadersWithNative,
          updates: chunk.map((item) => ({
            rowIndex: item.opRow.rowIndex,
            record: item.patch,
            recordKey: item.opRow.soaId || item.opRow.accountNo,
            expectedKeyColumn: item.opRow.soaId ? 'SOA ID' : '',
            expectedKeyValue: item.opRow.soaId || '',
            summary: item.summary,
          })),
          auditMeta: {
            actorUsername,
            moduleSource: 'Online Payment Stacked Backfill',
            actionType: 'UPDATE',
            recordKey: `STACKED-BACKFILL-${chunk.length}`,
            summary: `Backfilled ${chunk.length} stacked/consolidated Online_Payment row(s)`,
          },
        }),
      });
      const json = await res.json();
      if (!json?.ok) {
        throw new Error(json?.error || 'Failed to backfill stacked Online_Payment rows.');
      }
      completed += chunk.length;
      options?.onProgress?.(completed, total);
    }

    return {
      updatedChildCount: childUpdateCount,
      updatedParentCount: parentUpdateCount,
      skippedCount,
    };
  }

  // OAuth fallback
  let completed = 0;
  for (const item of preparedUpdates) {
    await updateOnlinePaymentRecord(
      dbConfig,
      item.opRow,
      item.override,
      opHeadersWithNative,
      DEFAULT_OPERATIONAL_SPREADSHEET_ID
    );
    completed++;
    options?.onProgress?.(completed, total);
  }

  return {
    updatedChildCount: childUpdateCount,
    updatedParentCount: parentUpdateCount,
    skippedCount,
  };
}

