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
} from '../types/billing';
import {
  buildOnlinePaymentPatchRecord,
  buildRfpCompositeKey,
  isMigratedSoaId,
  isMovedToChequeStatus,
  mergeOnlinePaymentHeadersWithNative,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parseSheetDateToIso,
  updateOnlinePaymentRecord,
} from './billingService';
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
