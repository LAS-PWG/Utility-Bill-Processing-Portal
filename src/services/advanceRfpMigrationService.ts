/**
 * TEMPORARY UTILITY SERVICE — Pending Advance RFP Scanner & Processor
 *
 * Scans all active RFPs currently pending CV (`Pending CV`) or pending OR (`Cheque Released`)
 * for references containing `ADV` or `advance` (RFP No, Pay Type, Transaction Type, CV No,
 * RFP Status, Category, E-Banking remarks, or Request ID), and transitions selected rows
 * cleanly into standard Advance Payment Processing (`RFP_Request` → `-ADV` RFP & CV,
 * `Pay Type = ADVANCE`, `RFP Status = Paid`, dates populated; `CV_OR` → `Receipt Type = ADVANCE`;
 * plus linked `Online_Payment` status sync if applicable).
 *
 * Tracked in `monitoredNonPrimaryCodeForRemoval` — safe to remove once legacy/pending
 * ADV RFPs have been migrated.
 */

import {
  BillingWorkspaceSnapshot,
  DEFAULT_CV_OR_HEADERS,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  DEFAULT_RFP_HEADERS,
  OPERATIONAL_BILLING_TABS,
  RfpBatchGroup,
  RfpRecord,
  SOA_SHEET_HEADERS,
  SoaRecord,
} from '../types/billing';
import { buildAuditMeta } from './auditLogService';
import {
  appsScriptPost,
  buildDuplicateKey,
  buildOnlinePaymentPatchRecord,
  buildRfpCompositeKey,
  ensureDateReceivedHeader,
  formatIsoDateForSheet,
  formatOptionalNumericForSheet,
  generateNextAdvanceRfpAndCvNumbers,
  invalidateBillingSnapshotCache,
  isMovedToChequeStatus,
  mapCanonicalFieldsToLiveHeaders,
  normalizeAccountKey,
  parseMoneyString,
  parseSheetDateToIso,
  todayIsoDate,
} from './billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';

export type AdvanceMatchField =
  | 'RFP No'
  | 'Pay Type'
  | 'Transaction Type'
  | 'CV No'
  | 'RFP Status'
  | 'Category'
  | 'Remarks'
  | 'Request ID';

export type AdvanceDateSource = 'soa_due_date' | 'rfp_due_date' | 'rfp_date' | 'today';

export interface PendingAdvanceRfpCandidate {
  /** Stable unique ID per RFP_Request row */
  id: string;
  group: RfpBatchGroup;
  row: RfpRecord;
  matchedSoa: SoaRecord | null;
  /** Pending stage before processing */
  pendingStage: 'Pending CV' | 'Pending OR';
  /** Which fields matched ADV / advance */
  matchFields: AdvanceMatchField[];
  matchedRfpNo: boolean;
  /** True when matched ONLY via Transaction Type (e.g. Advance Payment deposit) with regular RFP No & non-advance Pay Type */
  isAdvanceDepositOnly: boolean;
  /** True when existing RFP No already follows canonical YYYY-MM-NNNNNNN-ADV format */
  isAlreadyCanonicalAdvRfpNo: boolean;
  /** Whether an ADVANCE CV_OR receipt already exists for this (Developer + RFP No + Account) */
  hasExistingAdvanceCvOr: boolean;
  /** Default settlement date (YYYY-MM-DD) & provenance */
  defaultSettlementDate: string;
  dateSource: AdvanceDateSource;
}

export interface PendingAdvanceRfpScanReport {
  scannedAt: string;
  totalPendingCvOrGroups: number;
  totalPendingCvOrRows: number;
  matchedGroupCount: number;
  matchedRowCount: number;
  pendingCvRowCount: number;
  pendingOrRowCount: number;
  rfpNoMatchCount: number;
  otherFieldMatchCount: number;
  depositVerifyCount: number;
  candidates: PendingAdvanceRfpCandidate[];
}

export interface PendingAdvanceRfpTargetPreview {
  targetRfpNo: string;
  targetCvNumber: string;
  targetRfpDate: string;
  settlementDate: string;
  rfpNoWillChange: boolean;
  cvWillChange: boolean;
  willAppendCvOr: boolean;
}

export interface PendingAdvanceRfpDraft {
  candidate: PendingAdvanceRfpCandidate;
  settlementDate: string;
  targetRfpNo: string;
  targetCvNumber: string;
  targetRfpDate: string;
  willAppendCvOr: boolean;
}

export interface MovePendingRfpsToAdvanceResult {
  movedCount: number;
  cvOrCreatedCount: number;
  onlineUpdatedCount: number;
  movedRfpNos: string[];
}

export interface ForceRfpsToZeroBillResult {
  cancelledRfpCount: number;
  zeroedSoaCount: number;
  closedOnlineCount: number;
  processedRfpNos: string[];
}

const CANONICAL_ADV_RFP_RX = /^\d{4}-\d{2}-\d+-ADV$/i;
const GENERIC_ADV_PLACEHOLDER_RX = /^(adv|advance|advance\s*payment|cv-?adv|cv-?advance)$/i;
const FIELD_ADV_WORD_RX = /(\badv\b|\badv[-_\d]|[-_\d]adv\b|advance)/i;

function matchesRfpNoAdv(rfpNo: string | undefined): boolean {
  const val = (rfpNo || '').trim();
  if (!val) return false;
  return /adv/i.test(val);
}

function matchesFieldAdv(raw: string | undefined): boolean {
  const val = (raw || '').trim();
  if (!val) return false;
  return FIELD_ADV_WORD_RX.test(val);
}

function isAdvanceDepositTxType(txType: string | undefined): boolean {
  const low = (txType || '').trim().toLowerCase();
  return low === 'advance payment' || low === 'advance deposit';
}

/**
 * Pure client-side scanner: checks ALL active RFPs currently pending CV (`Pending CV`)
 * or pending OR (`Cheque Released`) for the word `ADV` or `advance`.
 */
export function scanPendingAdvanceRfpCandidates(
  snapshot: BillingWorkspaceSnapshot
): PendingAdvanceRfpScanReport {
  const soaById = new Map<string, SoaRecord>();
  const soaByCombo = new Map<string, SoaRecord>();
  for (const soa of snapshot.soaAll || []) {
    if (soa.isCancelled) continue;
    if (soa.soaId) soaById.set(soa.soaId.trim().toLowerCase(), soa);
    const ck = buildDuplicateKey(soa.accountNo, soa.year, soa.month, soa.type);
    if (ck && !soaByCombo.has(ck)) soaByCombo.set(ck, soa);
  }

  const pendingGroups = (snapshot.rfpGroups || []).filter(
    (g) => !g.isCancelled && (g.stage === 'Pending CV' || g.stage === 'Cheque Released')
  );

  let totalPendingCvOrRows = 0;
  let pendingCvRowCount = 0;
  let pendingOrRowCount = 0;
  let rfpNoMatchCount = 0;
  let otherFieldMatchCount = 0;
  let depositVerifyCount = 0;
  const matchedGroupKeys = new Set<string>();
  const candidates: PendingAdvanceRfpCandidate[] = [];

  for (const group of pendingGroups) {
    const pendingStage: 'Pending CV' | 'Pending OR' =
      group.stage === 'Pending CV' ? 'Pending CV' : 'Pending OR';

    for (const row of group.rows) {
      if (row.isCancelled) continue;
      totalPendingCvOrRows += 1;

      const matchFields: AdvanceMatchField[] = [];
      if (matchesRfpNoAdv(row.rfpNo || group.rfpNo)) matchFields.push('RFP No');
      if (matchesFieldAdv(row.payType || group.payType)) matchFields.push('Pay Type');
      if (matchesFieldAdv(row.transactionType)) matchFields.push('Transaction Type');
      if (matchesFieldAdv(row.cvNumber || group.cvNumber)) matchFields.push('CV No');
      if (matchesFieldAdv(row.rfpStatus)) matchFields.push('RFP Status');
      if (matchesFieldAdv(row.rfpCategory)) matchFields.push('Category');
      if (matchesFieldAdv(row.expectedEbanking || group.expectedEbanking)) {
        matchFields.push('Remarks');
      }
      if (matchesFieldAdv(row.requestId)) matchFields.push('Request ID');

      if (matchFields.length === 0) continue;

      const reqKey = (row.requestId || '').trim().toLowerCase();
      const comboKey = buildDuplicateKey(
        row.accountNo,
        row.year,
        row.month,
        row.transactionType
      );
      const matchedSoa =
        (reqKey ? soaById.get(reqKey) : undefined) ||
        (comboKey ? soaByCombo.get(comboKey) : undefined) ||
        null;

      const matchedRfpNo = matchFields.includes('RFP No');
      const isAdvanceDepositOnly =
        matchFields.length === 1 &&
        matchFields[0] === 'Transaction Type' &&
        isAdvanceDepositTxType(row.transactionType) &&
        !matchedRfpNo &&
        matchedSoa?.billingTreatment !== 'full_advance' &&
        matchedSoa?.billingTreatment !== 'overpayment_credit';

      const soaDueIso = parseSheetDateToIso(matchedSoa?.dueDate);
      const rfpDueIso = parseSheetDateToIso(row.dueDate);
      const rfpDateIso = parseSheetDateToIso(row.rfpDate || group.rfpDate);

      let defaultSettlementDate = todayIsoDate();
      let dateSource: AdvanceDateSource = 'today';
      if (soaDueIso) {
        defaultSettlementDate = soaDueIso;
        dateSource = 'soa_due_date';
      } else if (rfpDueIso) {
        defaultSettlementDate = rfpDueIso;
        dateSource = 'rfp_due_date';
      } else if (rfpDateIso) {
        defaultSettlementDate = rfpDateIso;
        dateSource = 'rfp_date';
      }

      const normAcc = normalizeAccountKey(row.accountNo);
      const hasExistingAdvanceCvOr = (group.orReceipts || []).some((cv) => {
        const isAdvType = (cv.receiptType || '').trim().toUpperCase().includes('ADVANCE');
        if (!isAdvType) return false;
        const cvAcc = normalizeAccountKey(cv.accountNo);
        return !cvAcc || !normAcc || cvAcc === normAcc;
      });

      const effectiveRfpNo = (row.rfpNo || group.rfpNo || '').trim();
      const isAlreadyCanonicalAdvRfpNo = CANONICAL_ADV_RFP_RX.test(effectiveRfpNo);

      matchedGroupKeys.add(group.groupKey);
      if (pendingStage === 'Pending CV') pendingCvRowCount += 1;
      else pendingOrRowCount += 1;
      if (matchedRfpNo) rfpNoMatchCount += 1;
      else otherFieldMatchCount += 1;
      if (isAdvanceDepositOnly) depositVerifyCount += 1;

      candidates.push({
        id: `adv-rfp-row-${row.rowIndex}`,
        group,
        row,
        matchedSoa,
        pendingStage,
        matchFields,
        matchedRfpNo,
        isAdvanceDepositOnly,
        isAlreadyCanonicalAdvRfpNo,
        hasExistingAdvanceCvOr,
        defaultSettlementDate,
        dateSource,
      });
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    totalPendingCvOrGroups: pendingGroups.length,
    totalPendingCvOrRows,
    matchedGroupCount: matchedGroupKeys.size,
    matchedRowCount: candidates.length,
    pendingCvRowCount,
    pendingOrRowCount,
    rfpNoMatchCount,
    otherFieldMatchCount,
    depositVerifyCount,
    candidates,
  };
}

/**
 * TEMPORARY UTILITY HELPER — Converts any user-selected Pending CV / Pending OR
 * `RfpBatchGroup[]` into `PendingAdvanceRfpCandidate[]` so the user can force them
 * through either Advance Payment Processing or Zero Bill Processing regardless of
 * whether they contain the word `ADV`.
 */
export function buildPendingAdvanceCandidatesFromGroups(
  snapshot: BillingWorkspaceSnapshot,
  groups: RfpBatchGroup[]
): PendingAdvanceRfpCandidate[] {
  const soaById = new Map<string, SoaRecord>();
  const soaByCombo = new Map<string, SoaRecord>();
  for (const soa of snapshot.soaAll || []) {
    if (soa.isCancelled) continue;
    if (soa.soaId) soaById.set(soa.soaId.trim().toLowerCase(), soa);
    const ck = buildDuplicateKey(soa.accountNo, soa.year, soa.month, soa.type);
    if (ck && !soaByCombo.has(ck)) soaByCombo.set(ck, soa);
  }

  const candidates: PendingAdvanceRfpCandidate[] = [];
  for (const group of groups) {
    if (group.isCancelled) continue;
    const pendingStage: 'Pending CV' | 'Pending OR' =
      group.stage === 'Pending CV' ? 'Pending CV' : 'Pending OR';

    for (const row of group.rows) {
      if (row.isCancelled) continue;

      const reqKey = (row.requestId || '').trim().toLowerCase();
      const comboKey = buildDuplicateKey(
        row.accountNo,
        row.year,
        row.month,
        row.transactionType
      );
      const matchedSoa =
        (reqKey ? soaById.get(reqKey) : undefined) ||
        (comboKey ? soaByCombo.get(comboKey) : undefined) ||
        null;

      const soaDueIso = parseSheetDateToIso(matchedSoa?.dueDate);
      const rfpDueIso = parseSheetDateToIso(row.dueDate);
      const rfpDateIso = parseSheetDateToIso(row.rfpDate || group.rfpDate);

      let defaultSettlementDate = todayIsoDate();
      let dateSource: AdvanceDateSource = 'today';
      if (soaDueIso) {
        defaultSettlementDate = soaDueIso;
        dateSource = 'soa_due_date';
      } else if (rfpDueIso) {
        defaultSettlementDate = rfpDueIso;
        dateSource = 'rfp_due_date';
      } else if (rfpDateIso) {
        defaultSettlementDate = rfpDateIso;
        dateSource = 'rfp_date';
      }

      const normAcc = normalizeAccountKey(row.accountNo);
      const hasExistingAdvanceCvOr = (group.orReceipts || []).some((cv) => {
        const isAdvType = (cv.receiptType || '').trim().toUpperCase().includes('ADVANCE');
        if (!isAdvType) return false;
        const cvAcc = normalizeAccountKey(cv.accountNo);
        return !cvAcc || !normAcc || cvAcc === normAcc;
      });

      const effectiveRfpNo = (row.rfpNo || group.rfpNo || '').trim();
      const isAlreadyCanonicalAdvRfpNo = CANONICAL_ADV_RFP_RX.test(effectiveRfpNo);

      candidates.push({
        id: `force-rfp-row-${row.rowIndex}`,
        group,
        row,
        matchedSoa,
        pendingStage,
        matchFields: [],
        matchedRfpNo: matchesRfpNoAdv(effectiveRfpNo),
        isAdvanceDepositOnly: false,
        isAlreadyCanonicalAdvRfpNo,
        hasExistingAdvanceCvOr,
        defaultSettlementDate,
        dateSource,
      });
    }
  }

  return candidates;
}

/**
 * Computes deterministic, non-colliding preview target RFP No, CV No, Dates, and CV_OR action
 * for every candidate row based on the user's mode (`keepExistingRfpNo`) and per-row settlement date.
 */
export function buildAdvanceTargetPreviews(
  snapshot: BillingWorkspaceSnapshot,
  candidates: PendingAdvanceRfpCandidate[],
  settlementDatesById: Record<string, string>,
  keepExistingRfpNo: boolean
): Record<string, PendingAdvanceRfpTargetPreview> {
  const previews: Record<string, PendingAdvanceRfpTargetPreview> = {};
  const reservedRfpNos = new Set<string>();
  const reservedCvNos = new Set<string>();
  const existingCvsUpper = new Set<string>();
  for (const r of snapshot.rfpAll || []) {
    if (r.cvNumber) existingCvsUpper.add(r.cvNumber.trim().toUpperCase());
  }
  for (const c of snapshot.cvOrAll || []) {
    if (c.cvNo) existingCvsUpper.add(c.cvNo.trim().toUpperCase());
  }

  // When keeping existing RFP No on a multi-row group, share the generated CV across rows of the same group
  const sharedCvByGroupKey = new Map<string, string>();

  for (const c of candidates) {
    const settlementDate =
      parseSheetDateToIso(settlementDatesById[c.id]) ||
      settlementDatesById[c.id]?.trim() ||
      c.defaultSettlementDate;

    const currentRfpNo = (c.row.rfpNo || c.group.rfpNo || '').trim();
    const currentCvNo = (c.row.cvNumber || c.group.cvNumber || '').trim();
    const currentRfpDate = parseSheetDateToIso(c.row.rfpDate || c.group.rfpDate);
    const hasRealExistingCv = Boolean(currentCvNo && !GENERIC_ADV_PLACEHOLDER_RX.test(currentCvNo));

    let targetRfpNo = currentRfpNo;
    let targetCvNumber = currentCvNo;
    let targetRfpDate = currentRfpDate || settlementDate;

    if (keepExistingRfpNo && currentRfpNo) {
      targetRfpNo = currentRfpNo;
      if (hasRealExistingCv) {
        targetCvNumber = currentCvNo;
      } else {
        const cached = sharedCvByGroupKey.get(c.group.groupKey);
        if (cached) {
          targetCvNumber = cached;
        } else {
          const gen = generateNextAdvanceRfpAndCvNumbers(
            snapshot,
            settlementDate,
            reservedRfpNos,
            reservedCvNos
          );
          targetCvNumber = gen.cvNumber;
          sharedCvByGroupKey.set(c.group.groupKey, targetCvNumber);
        }
      }
      targetRfpDate = currentRfpDate || settlementDate;
    } else if (c.isAlreadyCanonicalAdvRfpNo && c.group.rows.length === 1) {
      // Single-row RFP already has a canonical YYYY-MM-NNNNNNN-ADV number -> preserve it and derive CV
      targetRfpNo = currentRfpNo;
      reservedRfpNos.add(targetRfpNo.toUpperCase());
      if (hasRealExistingCv) {
        targetCvNumber = currentCvNo;
      } else {
        const derivedCv = `CV-${currentRfpNo}`;
        if (
          !existingCvsUpper.has(derivedCv.toUpperCase()) &&
          !reservedCvNos.has(derivedCv.toUpperCase())
        ) {
          targetCvNumber = derivedCv;
          reservedCvNos.add(derivedCv.toUpperCase());
        } else {
          const gen = generateNextAdvanceRfpAndCvNumbers(
            snapshot,
            settlementDate,
            reservedRfpNos,
            reservedCvNos
          );
          targetCvNumber = gen.cvNumber;
        }
      }
      targetRfpDate = currentRfpDate || settlementDate;
    } else {
      // Standard Auto-Advance numbering: unique YYYY-MM-NNNNNNN-ADV & CV-YYYY-MM-NNNNNNN-ADV
      const gen = generateNextAdvanceRfpAndCvNumbers(
        snapshot,
        settlementDate,
        reservedRfpNos,
        reservedCvNos
      );
      targetRfpNo = gen.rfpNo;
      targetCvNumber = gen.cvNumber;
      targetRfpDate = settlementDate;
    }

    const rfpNoWillChange = targetRfpNo.trim().toLowerCase() !== currentRfpNo.trim().toLowerCase();
    const cvWillChange = targetCvNumber.trim().toLowerCase() !== currentCvNo.trim().toLowerCase();
    const willAppendCvOr = rfpNoWillChange || !c.hasExistingAdvanceCvOr;

    previews[c.id] = {
      targetRfpNo,
      targetCvNumber,
      targetRfpDate,
      settlementDate,
      rfpNoWillChange,
      cvWillChange,
      willAppendCvOr,
    };
  }

  return previews;
}

/**
 * Atomically transitions selected pending ADV RFPs into full Advance Payment Processing:
 * 1. Updates `RFP_Request` rows (`RFP No`, `Pay Type = ADVANCE`, `RFP Date`, `RFP Status = Paid`,
 *    `CV Number`, `CV Date`, `Date Received`, `Payment Date`) with row-identity guard.
 * 2. Appends matching `ADVANCE` receipt rows to `CV_OR`.
 * 3. If any row has an active linked `Online_Payment` row, syncs it to `Paid & Liquidated`.
 */
export async function movePendingRfpsToAdvanceProcessing(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  drafts: PendingAdvanceRfpDraft[],
  actorUsername: string,
  options?: {
    spreadsheetId?: string;
    moduleSource?: string;
    onProgress?: (done: number, total: number) => void;
  }
): Promise<MovePendingRfpsToAdvanceResult> {
  if (drafts.length === 0) {
    return { movedCount: 0, cvOrCreatedCount: 0, onlineUpdatedCount: 0, movedRfpNos: [] };
  }
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Moving RFPs to Advance Payment Processing requires Apps Script Bridge mode.');
  }

  const spreadsheetId = options?.spreadsheetId || DEFAULT_OPERATIONAL_SPREADSHEET_ID;
  const auditModuleSource = options?.moduleSource || 'Advance RFP Migration Tool';
  const rfpHeaders = ensureDateReceivedHeader(
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS)
  );
  const cvOrHeaders =
    snapshot.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);
  const opHeaders =
    snapshot.onlinePaymentHeaders && snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);

  // Pre-index active Online_Payment rows by SOA ID
  const onlineBySoaId = new Map<string, (typeof snapshot.onlinePaymentRows)[number]>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const stLow = (op.status || '').trim().toLowerCase();
    if (stLow.includes('consolidated into') || stLow.includes('cancel')) continue;
    const key = (op.soaId || '').trim().toLowerCase();
    if (key && !onlineBySoaId.has(key)) onlineBySoaId.set(key, op);
  }

  const CHUNK_SIZE = 35;
  let movedCount = 0;
  let cvOrCreatedCount = 0;
  let onlineUpdatedCount = 0;
  const movedRfpNos: string[] = [];

  for (let offset = 0; offset < drafts.length; offset += CHUNK_SIZE) {
    const chunk = drafts.slice(offset, offset + CHUNK_SIZE);

    const rfpUpdates: Array<{
      rowIndex: number;
      record: Record<string, string | number>;
      recordKey: string;
      expectedKeyColumn: string;
      expectedKeyValue: string;
      summary: string;
    }> = [];
    const cvOrRecords: Array<Record<string, string | number>> = [];
    const onlineUpdates: Array<{
      rowIndex: number;
      record: Record<string, string | number>;
      recordKey: string;
      expectedKeyColumn: string;
      expectedKeyValue: string;
      summary: string;
    }> = [];
    const seenOnlineRowIndexes = new Set<number>();

    for (const draft of chunk) {
      const { candidate } = draft;
      const row = candidate.row;
      const settlementIso = parseSheetDateToIso(draft.settlementDate) || candidate.defaultSettlementDate;
      const settlementSheet = formatIsoDateForSheet(settlementIso) || settlementIso;
      const targetRfpDateIso = parseSheetDateToIso(draft.targetRfpDate) || settlementIso;
      const targetRfpDateSheet = formatIsoDateForSheet(targetRfpDateIso) || settlementSheet;

      const rfpPatch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
        { aliases: ['Pay Type', 'Payment Type'], value: 'ADVANCE' },
        { aliases: ['RFP No', 'RFP ID'], value: draft.targetRfpNo },
        { aliases: ['RFP Date'], value: targetRfpDateSheet },
        { aliases: ['RFP Status', 'Status'], value: 'Paid' },
        { aliases: ['CV Number', 'CV No', 'CV_No'], value: draft.targetCvNumber },
        { aliases: ['CV Date'], value: settlementSheet },
        {
          aliases: ['Date Received', 'CV Date Received', 'CV Received Date', 'Received Date'],
          value: settlementSheet,
        },
        { aliases: ['Payment Date'], value: settlementSheet },
      ]);

      const prevRfpLabel = row.rfpNo || `Row #${row.rowIndex}`;
      rfpUpdates.push({
        rowIndex: row.rowIndex,
        record: rfpPatch,
        recordKey: `${draft.targetRfpNo} / ${row.accountNo}`,
        expectedKeyColumn: row.rfpNo ? 'RFP No' : '',
        expectedKeyValue: row.rfpNo || '',
        summary: `Moved pending RFP ${prevRfpLabel} (${row.accountNo}) to Advance Payment Processing -> ${draft.targetRfpNo} / ${draft.targetCvNumber} (Paid, ${settlementIso})`,
      });

      if (draft.willAppendCvOr) {
        const parsedAmountStr = parseMoneyString(row.rfpAmount) || '0.00';
        const sheetAmountVal = formatOptionalNumericForSheet(parsedAmountStr);
        cvOrRecords.push(
          mapCanonicalFieldsToLiveHeaders(cvOrHeaders, [
            { aliases: ['Developer', 'Company'], value: row.developer || candidate.group.developer },
            { aliases: ['RFP No', 'RFP_No', 'RFP ID'], value: draft.targetRfpNo },
            { aliases: ['CV No', 'CV Number', 'CV_No'], value: draft.targetCvNumber },
            { aliases: ['CV Date'], value: settlementSheet },
            { aliases: ['Receipt Type', 'OR Type', 'Receipt'], value: 'ADVANCE' },
            { aliases: ['Receipt Date', 'OR Date', 'Payment Date'], value: settlementSheet },
            { aliases: ['Account No', 'Account_No', 'AccountNo'], value: row.accountNo.trim() },
            { aliases: ['Receipt No', 'OR Number', 'Reference No'], value: draft.targetCvNumber },
            { aliases: ['Amount', 'Receipt Amount'], value: sheetAmountVal },
          ])
        );
      }

      // Sync any linked Online_Payment row so it does not stay stuck in Online Payment queue
      const reqIdKey = (row.requestId || '').trim().toLowerCase();
      if (reqIdKey) {
        const linkedOp = onlineBySoaId.get(reqIdKey);
        if (linkedOp && !seenOnlineRowIndexes.has(linkedOp.rowIndex)) {
          const isAlreadyLiquidated =
            (linkedOp.status || '').trim().toLowerCase() === 'paid & liquidated';
          if (!isAlreadyLiquidated || !linkedOp.paymentDate) {
            seenOnlineRowIndexes.add(linkedOp.rowIndex);
            const opPatch = buildOnlinePaymentPatchRecord(
              {
                status: 'Paid & Liquidated',
                ...(linkedOp.paymentDate ? {} : { paymentDate: settlementIso }),
              },
              opHeaders
            );
            onlineUpdates.push({
              rowIndex: linkedOp.rowIndex,
              record: opPatch,
              recordKey: linkedOp.soaId || linkedOp.accountNo,
              expectedKeyColumn: linkedOp.soaId ? 'SOA ID' : '',
              expectedKeyValue: linkedOp.soaId || '',
              summary: `Synced Online_Payment ${linkedOp.soaId || linkedOp.accountNo} to Paid & Liquidated after moving ${draft.targetRfpNo} to Advance Payment Processing`,
            });
          }
        }
      }

      movedRfpNos.push(draft.targetRfpNo);
    }

    const rfpAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource: auditModuleSource,
      recordKey:
        chunk.length === 1
          ? chunk[0].targetRfpNo
          : `${chunk.length} Pending ADV RFPs`,
      summary: `Moved ${chunk.length} pending RFP line(s) to Advance Payment Processing (ADVANCE / Paid)`,
    });
    const cvOrAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource: auditModuleSource,
      recordKey:
        chunk.length === 1
          ? `${chunk[0].targetRfpNo} / ${chunk[0].targetCvNumber}`
          : `${cvOrRecords.length} Advance ORs`,
      summary: `Generated ${cvOrRecords.length} ADVANCE receipt row(s) in CV_OR`,
    });
    const opAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource: auditModuleSource,
      recordKey: `${onlineUpdates.length} Online Rows`,
      summary: `Synced ${onlineUpdates.length} linked Online_Payment row(s) to Paid & Liquidated`,
    });

    const operations: Array<Record<string, unknown>> = [
      {
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headerRowIndex: 1,
        headers: rfpHeaders,
        updates: rfpUpdates,
        auditMeta: rfpAuditMeta,
      },
    ];
    if (cvOrRecords.length > 0) {
      operations.push({
        op: 'batchAppend',
        sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
        headerRowIndex: 1,
        records: cvOrRecords,
        headers: cvOrHeaders,
        createIfMissing: true,
        auditMeta: cvOrAuditMeta,
      });
    }
    if (onlineUpdates.length > 0) {
      operations.push({
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        updates: onlineUpdates,
        auditMeta: opAuditMeta,
      });
    }

    try {
      await appsScriptPost(
        dbConfig.appsScriptUrl,
        {
          action: 'opsMultiWrite',
          spreadsheetId,
          auditMeta: rfpAuditMeta,
          operations,
        },
        45000
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('Unsupported operational action: opsMultiWrite')) {
        throw err;
      }
      // Graceful fallback for older deployments without opsMultiWrite
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchUpdateRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headers: rfpHeaders,
        updates: rfpUpdates,
        auditMeta: rfpAuditMeta,
      });
      if (cvOrRecords.length > 0) {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsBatchAppendRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
          records: cvOrRecords,
          headers: cvOrHeaders,
          createIfMissing: true,
          auditMeta: cvOrAuditMeta,
        });
      }
      if (onlineUpdates.length > 0) {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsBatchUpdateRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          updates: onlineUpdates,
          auditMeta: opAuditMeta,
        });
      }
    }

    movedCount += chunk.length;
    cvOrCreatedCount += cvOrRecords.length;
    onlineUpdatedCount += onlineUpdates.length;
    options?.onProgress?.(movedCount, drafts.length);
  }

  invalidateBillingSnapshotCache();
  return {
    movedCount,
    cvOrCreatedCount,
    onlineUpdatedCount,
    movedRfpNos: Array.from(new Set(movedRfpNos)),
  };
}

/**
 * TEMPORARY UTILITY — Atomically forces selected Pending CV / Pending OR RFP rows
 * into the portal's Zero Bill process:
 * 1. Cancels each selected `RFP_Request` row (`RFP Status = Cancelled`, `RFP Cancel = Zero Bill ...`)
 *    so it exits Pending CV / Pending OR with full audit history.
 * 2. Updates each linked active `SOA` row to `Arrear = 0.00`, `Current Due = 0.00`,
 *    `Amount Before Due = ''`, `Total Due = 0.00` (when `zeroOutLinkedSoas !== false`)
 *    so it auto-closes at SOA as `Zero Bill` and skips all payment/RFP queues.
 * 3. Closes any linked active `Online_Payment` row as `Cancelled (Zero Bill)` (`Total Due = 0.00`).
 */
export async function forceRfpsToZeroBill(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  candidates: PendingAdvanceRfpCandidate[],
  actorUsername: string,
  options?: {
    spreadsheetId?: string;
    zeroOutLinkedSoas?: boolean;
    reasonNote?: string;
    onProgress?: (done: number, total: number) => void;
  }
): Promise<ForceRfpsToZeroBillResult> {
  if (candidates.length === 0) {
    return {
      cancelledRfpCount: 0,
      zeroedSoaCount: 0,
      closedOnlineCount: 0,
      processedRfpNos: [],
    };
  }
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Forcing RFPs to Zero Bill requires Apps Script Bridge mode.');
  }

  const spreadsheetId = options?.spreadsheetId || DEFAULT_OPERATIONAL_SPREADSHEET_ID;
  const zeroOutLinkedSoas = options?.zeroOutLinkedSoas !== false;
  const todayIso = todayIsoDate();
  const extraReason = (options?.reasonNote || '').trim();
  const cancelStamp = extraReason
    ? `Zero Bill (${extraReason}) — ${todayIso} by ${actorUsername}`
    : `Zero Bill — Forced Zero Bill (${todayIso} by ${actorUsername})`;

  const rfpHeaders = ensureDateReceivedHeader(
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS)
  );
  const soaHeaders =
    snapshot.soaHeaders && snapshot.soaHeaders.length > 0
      ? snapshot.soaHeaders
      : Array.from(SOA_SHEET_HEADERS);
  const opHeaders =
    snapshot.onlinePaymentHeaders && snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);

  const onlineBySoaId = new Map<string, (typeof snapshot.onlinePaymentRows)[number]>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const stLow = (op.status || '').trim().toLowerCase();
    if (stLow.includes('consolidated into') || stLow.includes('cancel')) continue;
    const key = (op.soaId || '').trim().toLowerCase();
    if (key && !onlineBySoaId.has(key)) onlineBySoaId.set(key, op);
  }

  const CHUNK_SIZE = 35;
  let cancelledRfpCount = 0;
  let zeroedSoaCount = 0;
  let closedOnlineCount = 0;
  const processedRfpNos: string[] = [];

  const seenSoaRows = new Set<number>();
  const seenOnlineRows = new Set<number>();

  for (let offset = 0; offset < candidates.length; offset += CHUNK_SIZE) {
    const chunk = candidates.slice(offset, offset + CHUNK_SIZE);

    const rfpUpdates: Array<{
      rowIndex: number;
      record: Record<string, string | number>;
      recordKey: string;
      expectedKeyColumn: string;
      expectedKeyValue: string;
      summary: string;
    }> = [];
    const soaUpdates: Array<{
      rowIndex: number;
      record: Record<string, string | number>;
      recordKey: string;
      expectedKeyColumn: string;
      expectedKeyValue: string;
      summary: string;
    }> = [];
    const onlineUpdates: Array<{
      rowIndex: number;
      record: Record<string, string | number>;
      recordKey: string;
      expectedKeyColumn: string;
      expectedKeyValue: string;
      summary: string;
    }> = [];

    for (const c of chunk) {
      const row = c.row;
      const rfpLabel = (row.rfpNo || c.group.rfpNo || `Row #${row.rowIndex}`).trim();

      rfpUpdates.push({
        rowIndex: row.rowIndex,
        record: mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
          { aliases: ['RFP Cancel', 'Cancel', 'Cancelled'], value: cancelStamp },
          { aliases: ['RFP Status', 'Status'], value: 'Cancelled' },
        ]),
        recordKey: `${rfpLabel} / ${row.accountNo}`,
        expectedKeyColumn: row.rfpNo ? 'RFP No' : '',
        expectedKeyValue: row.rfpNo || '',
        summary: `Cancelled RFP ${rfpLabel} (${row.accountNo}) via Forced Zero Bill Processing`,
      });
      processedRfpNos.push(rfpLabel);

      if (zeroOutLinkedSoas && c.matchedSoa && !seenSoaRows.has(c.matchedSoa.rowIndex)) {
        seenSoaRows.add(c.matchedSoa.rowIndex);
        soaUpdates.push({
          rowIndex: c.matchedSoa.rowIndex,
          record: mapCanonicalFieldsToLiveHeaders(soaHeaders, [
            { aliases: ['Arrear', 'Arrears'], value: formatOptionalNumericForSheet('0.00') },
            { aliases: ['Current Due', 'Current Amount'], value: formatOptionalNumericForSheet('0.00') },
            { aliases: ['Amount Before Due'], value: '' },
            { aliases: ['Total Due', 'Total Amount'], value: formatOptionalNumericForSheet('0.00') },
          ]),
          recordKey: c.matchedSoa.soaId || c.matchedSoa.accountNo,
          expectedKeyColumn: c.matchedSoa.soaId ? 'SOA ID' : '',
          expectedKeyValue: c.matchedSoa.soaId || '',
          summary: `Zeroed SOA ${c.matchedSoa.soaId || c.matchedSoa.accountNo} to ₱0.00 (Zero Bill auto-close from ${rfpLabel})`,
        });
      }

      const reqIdKey = (row.requestId || c.matchedSoa?.soaId || '').trim().toLowerCase();
      if (reqIdKey) {
        const linkedOp = onlineBySoaId.get(reqIdKey);
        if (linkedOp && !seenOnlineRows.has(linkedOp.rowIndex)) {
          seenOnlineRows.add(linkedOp.rowIndex);
          const opPatch = {
            ...buildOnlinePaymentPatchRecord(
              {
                status: 'Cancelled (Zero Bill)',
                totalDue: '0.00',
                amountBeforeDue: '',
              },
              opHeaders
            ),
            ...mapCanonicalFieldsToLiveHeaders(opHeaders, [
              { aliases: ['Payment Remarks', 'Remarks'], value: cancelStamp },
            ]),
          };
          onlineUpdates.push({
            rowIndex: linkedOp.rowIndex,
            record: opPatch,
            recordKey: linkedOp.soaId || linkedOp.accountNo,
            expectedKeyColumn: linkedOp.soaId ? 'SOA ID' : '',
            expectedKeyValue: linkedOp.soaId || '',
            summary: `Closed linked Online_Payment ${linkedOp.soaId || linkedOp.accountNo} as Cancelled (Zero Bill)`,
          });
        }
      }
    }

    const moduleSource = 'Force ADV / Zero Bill Tool [TEMP]';
    const rfpAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource,
      recordKey:
        chunk.length === 1
          ? chunk[0].row.rfpNo || chunk[0].group.rfpNo
          : `${chunk.length} Forced Zero Bill RFPs`,
      summary: `Forced ${chunk.length} RFP line(s) into Zero Bill Process (RFP Cancelled${
        soaUpdates.length > 0 ? `, ${soaUpdates.length} SOA zeroed` : ''
      })`,
    });
    const soaAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource,
      recordKey: `${soaUpdates.length} Zero Bill SOAs`,
      summary: `Updated ${soaUpdates.length} linked SOA row(s) to ₱0.00 (Zero Bill auto-close)`,
    });
    const opAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource,
      recordKey: `${onlineUpdates.length} Online Rows`,
      summary: `Closed ${onlineUpdates.length} linked Online_Payment row(s) as Cancelled (Zero Bill)`,
    });

    const operations: Array<Record<string, unknown>> = [
      {
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headerRowIndex: 1,
        headers: rfpHeaders,
        updates: rfpUpdates,
        auditMeta: rfpAuditMeta,
      },
    ];
    if (soaUpdates.length > 0) {
      operations.push({
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headerRowIndex: 1,
        updates: soaUpdates,
        auditMeta: soaAuditMeta,
      });
    }
    if (onlineUpdates.length > 0) {
      operations.push({
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        updates: onlineUpdates,
        auditMeta: opAuditMeta,
      });
    }

    try {
      await appsScriptPost(
        dbConfig.appsScriptUrl,
        {
          action: 'opsMultiWrite',
          spreadsheetId,
          auditMeta: rfpAuditMeta,
          operations,
        },
        45000
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('Unsupported operational action: opsMultiWrite')) {
        throw err;
      }
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchUpdateRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headerRowIndex: 1,
        headers: rfpHeaders,
        updates: rfpUpdates,
        auditMeta: rfpAuditMeta,
      });
      if (soaUpdates.length > 0) {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsBatchUpdateRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.SOA,
          headerRowIndex: 1,
          updates: soaUpdates,
          auditMeta: soaAuditMeta,
        });
      }
      if (onlineUpdates.length > 0) {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsBatchUpdateRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headerRowIndex: 1,
          updates: onlineUpdates,
          auditMeta: opAuditMeta,
        });
      }
    }

    cancelledRfpCount += chunk.length;
    zeroedSoaCount += soaUpdates.length;
    closedOnlineCount += onlineUpdates.length;
    options?.onProgress?.(cancelledRfpCount, candidates.length);
  }

  invalidateBillingSnapshotCache();
  return {
    cancelledRfpCount,
    zeroedSoaCount,
    closedOnlineCount,
    processedRfpNos: Array.from(new Set(processedRfpNos)),
  };
}

/** Re-export composite key helper for modal grouping/display */
export { buildRfpCompositeKey };
